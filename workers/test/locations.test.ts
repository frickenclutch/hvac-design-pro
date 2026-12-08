/**
 * TENANT STORE LOCATIONS + WEATHER — validation, nearest-store matching,
 * weather parsing, role gating, tenant isolation.
 *
 * The store list is tenant-owned state an admin can write, and `PUT /api/org`
 * can write the raw settings blob beside it, so the coercion is tested against
 * hostile input. The route tests never touch the network: stores are saved
 * WITH coordinates (no geocoding), the seeded organisations have no address on
 * file (nothing to look up), and `/here` is called with `weather=0`.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import { applyMigrations, seedTenant, callJson, type SeededTenant } from './helpers/harness';
import {
  coerceLocations,
  applyLocationsPatch,
  defaultLocations,
  resolveLocations,
  mergeLocationsIntoSettings,
  nearestStore,
  distanceMiles,
  geocodeQuery,
  storeForOrg,
  storeFromOrg,
  type StoreLocation,
} from '../src/utils/locations';
import { streetQuery, usZip, geocodeZip, locatePlace, locatePlaceCached, clearGeocodeCache } from '../src/utils/geocode';
import { classifyCondition, parseHourly, fetchWeather, clearWeatherCache } from '../src/utils/weather';

const db = () => (env as unknown as { DB: D1Database }).DB;

const store = (over: Partial<StoreLocation>): StoreLocation => ({
  id: 's1', number: null, name: 'Store', address: null, city: null, state: null, zip: null, lat: null, lng: null, orgId: null, ...over,
});

describe('locations — pure validation', () => {
  it('degrades malformed input to the default', () => {
    expect(coerceLocations(null)).toEqual(defaultLocations());
    expect(coerceLocations({ stores: 'nope', showInTagline: 'yes' })).toEqual(defaultLocations());
    expect(resolveLocations('not json')).toEqual(defaultLocations());
  });

  it('drops rows with markup, bad ids and duplicates; normalises the rest', () => {
    const l = coerceLocations({
      showInTagline: true,
      stores: [
        { id: 'a', number: ' 12 ', name: ' Main St ', state: 'ny', zip: '13669', lat: '44.69451234', lng: -75.4863 },
        { id: 'a', name: 'Duplicate id' },
        { id: '../x', name: 'Bad id' },
        { id: 'b', name: '<b>Markup</b>' },
        { id: 'c', name: 'Half a coordinate', lat: 44.1 },
        { id: 'd', name: 'Off the globe', lat: 144, lng: -75 },
      ],
    });
    expect(l.showInTagline).toBe(true);
    expect(l.stores.map((s) => s.id)).toEqual(['a', 'c', 'd']);
    expect(l.stores[0]).toEqual({
      id: 'a', number: '12', name: 'Main St', address: null, city: null, state: 'NY', zip: '13669', lat: 44.69451, lng: -75.4863, orgId: null,
    });
    expect(l.stores[1].lat).toBeNull();
    expect(l.stores[2].lat).toBeNull();
    expect(l.stores[2].lng).toBeNull();
  });

  it('patch replaces the list, keeps known ids, and never trusts a client id', () => {
    const before = coerceLocations({ stores: [{ id: 'keep', name: 'Old name' }] });
    let n = 0;
    const { next, changed, invalid } = applyLocationsPatch(
      before,
      { stores: [{ id: 'keep', name: 'New name' }, { id: 'chosen-by-client', name: 'Second' }, { name: 'Third' }] },
      () => `gen-${++n}`,
    );
    expect(invalid).toEqual([]);
    expect(changed).toEqual(['stores']);
    expect(next.stores.map((s) => [s.id, s.name])).toEqual([['keep', 'New name'], ['gen-1', 'Second'], ['gen-2', 'Third']]);
  });

  it('patch reports a nameless row and leaves untouched parts alone', () => {
    const before = coerceLocations({ showInTagline: true, stores: [{ id: 'keep', name: 'Old' }] });
    expect(applyLocationsPatch(before, { stores: [{ number: '4' }] }, () => 'x').invalid).toHaveLength(1);
    const flag = applyLocationsPatch(before, { showInTagline: false }, () => 'x');
    expect(flag.changed).toEqual(['showInTagline']);
    expect(flag.next.stores).toEqual(before.stores);
    expect(applyLocationsPatch(before, { unrelated: 1 }, () => 'x').changed).toEqual([]);
  });

  it('preserves other settings keys on merge', () => {
    const merged = JSON.parse(mergeLocationsIntoSettings('{"branding":{"displayName":"Howland Pump"}}', defaultLocations()));
    expect(merged.branding).toEqual({ displayName: 'Howland Pump' });
    expect(merged.locations).toEqual(defaultLocations());
  });

  it('builds a geocode query only when there is enough address', () => {
    expect(geocodeQuery(store({ address: '1 Main St', city: 'Albany', state: 'NY', zip: '12207' }))).toBe('1 Main St, Albany, NY 12207');
    expect(geocodeQuery(store({ address: '1 Main St', zip: '12207' }))).toBe('1 Main St, 12207');
    expect(geocodeQuery(store({ address: '1 Main St', city: 'Albany' }))).toBeNull();
    expect(geocodeQuery(store({ city: 'Albany', state: 'NY', zip: '12207' }))).toBeNull();
  });
});

describe('locations — nearest store', () => {
  const albany = store({ id: 'alb', name: 'Albany', lat: 42.65, lng: -73.75 });
  const burlington = store({ id: 'btv', name: 'Burlington', lat: 44.48, lng: -73.21 });
  const unlocated = store({ id: 'nowhere', name: 'No coordinates' });

  it('measures great-circle distance', () => {
    const miles = distanceMiles({ lat: 42.65, lng: -73.75 }, { lat: 44.48, lng: -73.21 });
    expect(miles).toBeGreaterThan(125);
    expect(miles).toBeLessThan(132);
  });

  it('picks the closest located store and skips unlocated ones', () => {
    const hit = nearestStore([unlocated, albany, burlington], { lat: 44.3, lng: -73.2 });
    expect(hit?.store.id).toBe('btv');
  });

  it('returns nothing when every store is too far away', () => {
    expect(nearestStore([albany, burlington], { lat: 34.05, lng: -118.24 })).toBeNull();
    expect(nearestStore([unlocated], { lat: 42.65, lng: -73.75 })).toBeNull();
  });
});

describe('weather — parsing', () => {
  it('classifies NWS short forecasts', () => {
    expect(classifyCondition('Sunny')).toBe('clear');
    expect(classifyCondition('Partly Sunny')).toBe('partly');
    expect(classifyCondition('Mostly Cloudy')).toBe('cloudy');
    expect(classifyCondition('Chance Rain Showers')).toBe('rain');
    expect(classifyCondition('Slight Chance Snow Showers')).toBe('snow');
    expect(classifyCondition('Rain And Snow')).toBe('sleet');
    expect(classifyCondition('Showers And Thunderstorms')).toBe('storm');
    expect(classifyCondition('Patchy Fog')).toBe('fog');
  });

  const hourly = {
    properties: {
      periods: [
        { startTime: '2026-12-08T08:00:00-05:00', endTime: '2026-12-08T09:00:00-05:00', isDaytime: true, temperature: 33, temperatureUnit: 'F', windSpeed: '9 mph', relativeHumidity: { value: 85 }, shortForecast: 'Partly Sunny' },
        { startTime: '2026-12-08T09:00:00-05:00', endTime: '2026-12-08T10:00:00-05:00', isDaytime: true, temperature: 35, temperatureUnit: 'F', windSpeed: '5 to 10 mph', relativeHumidity: { value: 80 }, shortForecast: 'Light Snow' },
      ],
    },
  };

  it('picks the period covering "now"', () => {
    expect(parseHourly(hourly, new Date('2026-12-08T13:20:00Z'))).toMatchObject({
      tempF: 33, condition: 'Partly Sunny', kind: 'partly', isDaytime: true, windMph: 9, humidity: 85, source: 'NWS',
    });
    expect(parseHourly(hourly, new Date('2026-12-08T14:20:00Z'))).toMatchObject({ tempF: 35, kind: 'snow', windMph: 10 });
  });

  it('returns null for an unexpected body', () => {
    expect(parseHourly(null)).toBeNull();
    expect(parseHourly({ properties: { periods: [] } })).toBeNull();
    expect(parseHourly({ properties: { periods: [{ shortForecast: 'Sunny' }] } })).toBeNull();
  });

  describe('fetchWeather', () => {
    beforeEach(() => clearWeatherCache());

    const now = new Date('2026-12-08T13:20:00Z');
    const pointBody = { properties: { forecastHourly: 'https://api.weather.gov/gridpoints/ALY/72,63/forecast/hourly' } };

    it('looks up the grid, then the forecast, and caches both', async () => {
      const calls: string[] = [];
      const fetcher = (async (url: string) => {
        calls.push(url);
        return new Response(JSON.stringify(url.includes('/points/') ? pointBody : hourly), { status: 200 });
      }) as unknown as typeof fetch;

      const first = await fetchWeather(42.6512, -73.7549, { fetcher, now });
      expect(first?.tempF).toBe(33);
      expect(calls).toEqual([
        'https://api.weather.gov/points/42.65,-73.75',
        'https://api.weather.gov/gridpoints/ALY/72,63/forecast/hourly',
      ]);
      await fetchWeather(42.6512, -73.7549, { fetcher, now });
      expect(calls).toHaveLength(2);
    });

    it('refuses a forecast URL that leaves the NWS API, and never throws', async () => {
      const evil = (async () => new Response(JSON.stringify({ properties: { forecastHourly: 'https://attacker.test/x' } }), { status: 200 })) as unknown as typeof fetch;
      expect(await fetchWeather(42.65, -73.75, { fetcher: evil, now })).toBeNull();

      const down = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
      expect(await fetchWeather(42.65, -73.75, { fetcher: down, now })).toBeNull();

      const outsideUs = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
      expect(await fetchWeather(45.5, -73.57, { fetcher: outsideUs, now })).toBeNull();
      expect(await fetchWeather(Number.NaN, 0, { fetcher: down, now })).toBeNull();
    });
  });
});

describe('locations — subdivisions as stores', () => {
  it('links a store only to one of the tenant\'s own subdivisions, one store each', () => {
    const mine = new Set(['sub-1', 'sub-2']);
    let n = 0;
    const id = () => `new-${++n}`;

    const ok = applyLocationsPatch(defaultLocations(), {
      stores: [{ name: 'Albany', orgId: 'sub-1' }, { name: 'Troy', orgId: null }, { name: 'Utica', orgId: '' }],
    }, id, mine);
    expect(ok.invalid).toEqual([]);
    expect(ok.next.stores.map((s) => s.orgId)).toEqual(['sub-1', null, null]);

    const foreign = applyLocationsPatch(defaultLocations(), { stores: [{ name: 'Albany', orgId: 'someone-elses' }] }, id, mine);
    expect(foreign.invalid).toHaveLength(1);

    const twice = applyLocationsPatch(defaultLocations(), {
      stores: [{ name: 'Albany', orgId: 'sub-1' }, { name: 'Troy', orgId: 'sub-1' }],
    }, id, mine);
    expect(twice.invalid).toHaveLength(1);

    // No subdivisions passed (the default) → nothing can be linked.
    expect(applyLocationsPatch(defaultLocations(), { stores: [{ name: 'Albany', orgId: 'sub-1' }] }, id).invalid).toHaveLength(1);
  });

  it('a stored duplicate link is dropped on read; storeForOrg finds the linked store', () => {
    const l = coerceLocations({ stores: [
      { id: 'a', name: 'Albany', orgId: 'sub-1' },
      { id: 'b', name: 'Troy', orgId: 'sub-1' },
      { id: 'c', name: 'Utica', orgId: '<bad>' },
    ] });
    expect(l.stores.map((s) => s.orgId)).toEqual(['sub-1', null, null]);
    expect(storeForOrg(l.stores, 'sub-1')?.id).toBe('a');
    expect(storeForOrg(l.stores, 'sub-9')).toBeNull();
  });

  it('stands a store up from a subdivision\'s own record', () => {
    const s = storeFromOrg({ id: 'abc-123', name: '  Burlington Branch ', address_line1: '1 Pine St', city: 'Burlington', state: 'vt', zip: '05401' });
    expect(s).toMatchObject({ id: 'org-abc-123', name: 'Burlington Branch', city: 'Burlington', state: 'VT', zip: '05401', lat: null, lng: null, orgId: 'abc-123' });
    expect(storeFromOrg({ id: 'x', name: '<script>' })).toBeNull();
    expect(storeFromOrg({ id: 'x', name: null })).toBeNull();
    expect(storeFromOrg({ id: 'x', name: 'N'.repeat(200) })?.name).toHaveLength(60);
  });
});

describe('geocode — street address, then ZIP', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  beforeEach(() => clearGeocodeCache());

  it('builds queries only from enough to go on', () => {
    expect(streetQuery({ address: '1 Main St', zip: '12207' })).toBe('1 Main St, 12207');
    expect(streetQuery({ address: '1 Main St', city: 'Albany' })).toBeNull();
    expect(streetQuery({ city: 'Albany', state: 'NY', zip: '12207' })).toBeNull();
    expect(usZip('12207')).toBe('12207');
    expect(usZip(' 12207-1234 ')).toBe('12207');
    expect(usZip('K1A 0B1')).toBeNull();
    expect(usZip("1' OR '1'='1")).toBeNull();
    expect(usZip(null)).toBeNull();
  });

  it('falls back to the ZIP when the street address is not found', async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      if (url.includes('geocoding.geo.census.gov')) return json({ result: { addressMatches: [] } });
      return json({ features: [{ attributes: { INTPTLAT: '+42.6500000', INTPTLON: '-073.7500000' } }] });
    }) as unknown as typeof fetch;

    expect(await locatePlace({ address: 'RR 2 Box 9', city: 'Albany', state: 'NY', zip: '12207' }, { fetcher })).toEqual({ lat: 42.65, lng: -73.75 });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain(encodeURIComponent("ZCTA5='12207'"));

    // A ZIP alone goes straight to the ZIP lookup.
    calls.length = 0;
    expect(await locatePlace({ city: 'Albany', state: 'NY', zip: '12207' }, { fetcher })).toEqual({ lat: 42.65, lng: -73.75 });
    expect(calls).toHaveLength(1);
  });

  it('never throws, never calls out for nothing, and remembers its answers', async () => {
    const down = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await locatePlace({ address: '1 Main St', zip: '12207' }, { fetcher: down })).toBeNull();
    expect(await geocodeZip('not a zip', { fetcher: down })).toBeNull();

    let n = 0;
    const counting = (async () => { n++; return json({ features: [{ attributes: { INTPTLAT: '42.65', INTPTLON: '-73.75' } }] }); }) as unknown as typeof fetch;
    expect(await locatePlaceCached({}, { fetcher: counting })).toBeNull();
    expect(n).toBe(0);
    expect(await locatePlaceCached({ zip: '12207' }, { fetcher: counting, now: 1000 })).toEqual({ lat: 42.65, lng: -73.75 });
    expect(await locatePlaceCached({ zip: '12207' }, { fetcher: counting, now: 2000 })).toEqual({ lat: 42.65, lng: -73.75 });
    expect(n).toBe(1);

    // A miss is remembered for an hour, not for good.
    let misses = 0;
    const empty = (async () => { misses++; return json({ features: [] }); }) as unknown as typeof fetch;
    expect(await locatePlaceCached({ zip: '99999' }, { fetcher: empty, now: 0 })).toBeNull();
    expect(await locatePlaceCached({ zip: '99999' }, { fetcher: empty, now: 30 * 60 * 1000 })).toBeNull();
    expect(misses).toBe(1);
    expect(await locatePlaceCached({ zip: '99999' }, { fetcher: empty, now: 2 * 60 * 60 * 1000 })).toBeNull();
    expect(misses).toBe(2);
  });
});

describe('locations — routes', () => {
  let admin: SeededTenant;
  let other: SeededTenant;
  let viewer: SeededTenant;

  beforeAll(async () => {
    await applyMigrations(db());
    admin = await seedTenant(db(), { slug: 'loc-a', name: 'Loc A', email: 'admin@loc-a.test', role: 'admin' });
    other = await seedTenant(db(), { slug: 'loc-b', name: 'Loc B', email: 'admin@loc-b.test', role: 'admin' });
    viewer = await seedTenant(db(), { slug: 'loc-v', name: 'Loc V', email: 'viewer@loc-v.test', role: 'viewer' });
  });

  it('requires auth', async () => {
    expect((await callJson('GET', '/api/org/locations')).status).toBe(401);
    expect((await callJson('GET', '/api/org/locations/here')).status).toBe(401);
  });

  it('members read the default; only admins write', async () => {
    const get = await callJson('GET', '/api/org/locations', { token: viewer.token });
    expect(get.status).toBe(200);
    expect(get.json.locations).toEqual(defaultLocations());
    expect(get.json.canEdit).toBe(false);
    expect((await callJson('PUT', '/api/org/locations', { token: viewer.token, body: { showInTagline: true } })).status).toBe(403);
  });

  it('admin saves; another tenant is unaffected; bad bodies are 400s', async () => {
    const put = await callJson('PUT', '/api/org/locations', {
      token: admin.token,
      body: {
        showInTagline: true,
        stores: [
          { number: '12', name: 'Albany', city: 'Albany', state: 'NY', lat: 42.65, lng: -73.75 },
          { number: '14', name: 'No coordinates yet' },
        ],
      },
    });
    expect(put.status).toBe(200);
    expect(put.json.locations.showInTagline).toBe(true);
    expect(put.json.locations.stores).toHaveLength(2);
    expect(put.json.unlocated).toEqual([put.json.locations.stores[1].id]);

    const theirs = await callJson('GET', '/api/org/locations', { token: other.token });
    expect(theirs.json.locations).toEqual(defaultLocations());

    expect((await callJson('PUT', '/api/org/locations', { token: admin.token, body: {} })).status).toBe(400);
    expect((await callJson('PUT', '/api/org/locations', { token: admin.token, body: { stores: [{ number: '9' }] } })).status).toBe(400);
  });

  it('/here returns the picked store, ignores an unknown or foreign pick', async () => {
    const mine = await callJson('GET', '/api/org/locations', { token: admin.token });
    const albanyId = mine.json.locations.stores[0].id;

    const picked = await callJson('GET', `/api/org/locations/here?weather=0&store=${albanyId}`, { token: admin.token });
    expect(picked.status).toBe(200);
    expect(picked.json).toMatchObject({ match: 'picked', place: 'Albany, NY', weather: null, showInTagline: true, storeCount: 2 });
    expect(picked.json.store.number).toBe('12');

    // No edge location in the test runtime, so an unknown pick matches nothing.
    const unknown = await callJson('GET', '/api/org/locations/here?weather=0&store=nope', { token: admin.token });
    expect(unknown.json).toMatchObject({ store: null, match: 'none' });

    // Another tenant cannot read this tenant's store by id.
    const foreign = await callJson('GET', `/api/org/locations/here?weather=0&store=${albanyId}`, { token: other.token });
    expect(foreign.json).toMatchObject({ store: null, match: 'none', storeCount: 0 });
  });

  it('a later branding write does not clobber the stores', async () => {
    await callJson('PUT', '/api/org/branding', { token: admin.token, body: { displayName: 'Loc A Co' } });
    const mine = await callJson('GET', '/api/org/locations', { token: admin.token });
    expect(mine.json.locations.stores).toHaveLength(2);
  });

  describe('subdivisions', () => {
    let rootAdmin: SeededTenant;
    let branch: SeededTenant;
    let unlisted: SeededTenant;
    let stranger: SeededTenant;
    let branchStoreId: string;

    beforeAll(async () => {
      rootAdmin = await seedTenant(db(), { slug: 'grp', name: 'Group', email: 'admin@grp.test', role: 'admin' });
      branch = await seedTenant(db(), { slug: 'grp-troy', name: 'Group — Troy', email: 'admin@troy.test', role: 'admin' });
      unlisted = await seedTenant(db(), { slug: 'grp-utica', name: 'Group — Utica', email: 'tech@utica.test', role: 'tech' });
      stranger = await seedTenant(db(), { slug: 'elsewhere', name: 'Elsewhere', email: 'admin@elsewhere.test', role: 'admin' });
      await db().prepare(`UPDATE organisations SET parent_org_id = ? WHERE id IN (?, ?)`)
        .bind(rootAdmin.orgId, branch.orgId, unlisted.orgId).run();
    });

    it('the top-level admin sees the subdivisions and can link stores to them — only to their own', async () => {
      const get = await callJson('GET', '/api/org/locations', { token: rootAdmin.token });
      expect(get.json.canEdit).toBe(true);
      expect(get.json.managedBy).toBeNull();
      expect(get.json.subdivisions.map((s: { id: string }) => s.id).sort()).toEqual([branch.orgId, unlisted.orgId].sort());

      const foreign = await callJson('PUT', '/api/org/locations', {
        token: rootAdmin.token,
        body: { stores: [{ name: 'Not ours', orgId: stranger.orgId }] },
      });
      expect(foreign.status).toBe(400);

      const put = await callJson('PUT', '/api/org/locations', {
        token: rootAdmin.token,
        body: {
          showInTagline: true,
          stores: [
            { number: '1', name: 'Head office', city: 'Albany', state: 'NY', lat: 42.65, lng: -73.75 },
            { number: '7', name: 'Troy', city: 'Troy', state: 'NY', lat: 42.73, lng: -73.69, orgId: branch.orgId },
          ],
        },
      });
      expect(put.status).toBe(200);
      expect(put.json.locations.stores[1].orgId).toBe(branch.orgId);
      branchStoreId = put.json.locations.stores[1].id;
    });

    it('a subdivision reads the parent\'s list but cannot write it', async () => {
      const get = await callJson('GET', '/api/org/locations', { token: branch.token });
      expect(get.json.locations.stores).toHaveLength(2);
      expect(get.json).toMatchObject({ canEdit: false, managedBy: 'Group', subdivisions: [] });

      const put = await callJson('PUT', '/api/org/locations', { token: branch.token, body: { showInTagline: false } });
      expect(put.status).toBe(403);
      const still = await callJson('GET', '/api/org/locations', { token: rootAdmin.token });
      expect(still.json.locations.showInTagline).toBe(true);
    });

    it('someone signed into a subdivision is at that subdivision\'s store', async () => {
      const here = await callJson('GET', '/api/org/locations/here?weather=0', { token: branch.token });
      expect(here.json).toMatchObject({ match: 'assigned', place: 'Troy, NY', showInTagline: true, storeCount: 2 });
      expect(here.json.store.id).toBe(branchStoreId);

      // Their own pick still wins…
      const all = await callJson('GET', '/api/org/locations', { token: branch.token });
      const headOffice = all.json.locations.stores[0].id;
      const picked = await callJson('GET', `/api/org/locations/here?weather=0&store=${headOffice}`, { token: branch.token });
      expect(picked.json).toMatchObject({ match: 'picked', place: 'Albany, NY' });

      // …and "nothing automatic" means nothing automatic.
      const off = await callJson('GET', '/api/org/locations/here?weather=0&auto=0', { token: branch.token });
      expect(off.json).toMatchObject({ store: null, match: 'none' });
    });

    it('a subdivision with no store entered yet still shows as itself', async () => {
      const here = await callJson('GET', '/api/org/locations/here?weather=0', { token: unlisted.token });
      expect(here.json.match).toBe('assigned');
      expect(here.json.store).toMatchObject({ name: 'Group — Utica', orgId: unlisted.orgId, lat: null, lng: null });
    });

    it('the top-level organisation and outsiders are not assigned a subdivision\'s store', async () => {
      const root = await callJson('GET', '/api/org/locations/here?weather=0', { token: rootAdmin.token });
      expect(root.json).toMatchObject({ store: null, match: 'none', storeCount: 2 });
      const out = await callJson('GET', `/api/org/locations/here?weather=0&store=${branchStoreId}`, { token: stranger.token });
      expect(out.json).toMatchObject({ store: null, match: 'none', storeCount: 0 });
    });
  });
});
