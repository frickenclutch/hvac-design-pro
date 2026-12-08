import { describe, it, expect } from 'vitest';
import {
  coerceLocalContext,
  coerceLocations,
  coerceStore,
  coerceSubdivisions,
  defaultLocations,
  formatStoreAddress,
  formatStoreLine,
  formatStoreTag,
  formatTemp,
  formatWind,
  matchDirectoryPlace,
  nearestStore,
  thermalBand,
  type DirectoryPlace,
  type StoreLocation,
} from '../storeLocations';

const store = (over: Partial<StoreLocation>): StoreLocation => ({
  id: 's1', number: null, name: 'Store', address: null, city: null, state: null, zip: null, lat: null, lng: null, orgId: null, ...over,
});

describe('storeLocations.formatStoreLine', () => {
  it('reads "Store #12 · Name" for a numeric store number', () => {
    expect(formatStoreLine({ number: '12', name: 'Ogdensburg' })).toBe('Store #12 · Ogdensburg');
    expect(formatStoreLine({ number: '007', name: 'Potsdam' })).toBe('Store #007 · Potsdam');
  });

  it('uses a worded number as written, and the bare name when there is none', () => {
    expect(formatStoreLine({ number: 'HQ', name: 'Ogdensburg' })).toBe('HQ · Ogdensburg');
    expect(formatStoreLine({ number: null, name: 'Ogdensburg' })).toBe('Ogdensburg');
    expect(formatStoreLine({ number: '  ', name: 'Ogdensburg' })).toBe('Ogdensburg');
  });

  it('has a compact form for the tagline slot', () => {
    expect(formatStoreTag({ number: '12', name: 'Ogdensburg' })).toBe('#12 · Ogdensburg');
    expect(formatStoreTag({ number: 'HQ', name: 'Ogdensburg' })).toBe('HQ · Ogdensburg');
    expect(formatStoreTag({ number: null, name: 'Ogdensburg' })).toBe('Ogdensburg');
  });

  it('joins whatever address parts are on file', () => {
    expect(formatStoreAddress(store({ address: '1 Main St', city: 'Albany', state: 'NY', zip: '12207' }))).toBe('1 Main St, Albany, NY 12207');
    expect(formatStoreAddress(store({ city: 'Albany', state: 'NY' }))).toBe('Albany, NY');
    expect(formatStoreAddress(store({}))).toBe('');
  });
});

describe('storeLocations.coerce', () => {
  it('rejects rows without an id or a name, and half a coordinate pair', () => {
    expect(coerceStore(null)).toBeNull();
    expect(coerceStore({ id: 'a' })).toBeNull();
    expect(coerceStore({ name: 'No id' })).toBeNull();
    expect(coerceStore({ id: 'a', name: 'Half', lat: 44.1 })).toMatchObject({ lat: null, lng: null });
    expect(coerceStore({ id: 'a', name: 'Whole', lat: 44.1, lng: -75.4 })).toMatchObject({ lat: 44.1, lng: -75.4 });
  });

  it('degrades a malformed list to the default', () => {
    expect(coerceLocations('nope')).toEqual(defaultLocations());
    expect(coerceLocations({ stores: [{ id: 'a', name: 'Keep' }, { bad: true }], showInTagline: 1 })).toEqual({
      showInTagline: false,
      stores: [store({ id: 'a', name: 'Keep' })],
    });
  });

  it('shapes a /here answer and never reports a match without a store', () => {
    const ctx = coerceLocalContext({
      store: { id: 'a', number: '12', name: 'Albany' },
      match: 'auto',
      place: 'Albany, NY',
      weather: { tempF: 33, condition: 'Partly Sunny', kind: 'partly', isDaytime: true, windMph: 9, humidity: 85, asOf: 'x' },
      showInTagline: true,
      storeCount: 2,
    }, 1000);
    expect(ctx).toMatchObject({ match: 'auto', place: 'Albany, NY', showInTagline: true, storeCount: 2, fetchedAt: 1000 });
    expect(ctx!.weather).toMatchObject({ tempF: 33, kind: 'partly' });

    const none = coerceLocalContext({ store: null, match: 'auto', weather: { tempF: 'hot' } }, 5);
    expect(none).toMatchObject({ store: null, match: 'none', weather: null, storeCount: 0 });
    expect(coerceLocalContext({ weather: { tempF: 70, kind: 'tornado' } }, 5)!.weather!.kind).toBe('clear');
    expect(coerceLocalContext(null, 5)).toBeNull();
  });
});

describe('storeLocations.nearestStore', () => {
  const albany = store({ id: 'alb', lat: 42.65, lng: -73.75 });
  const burlington = store({ id: 'btv', lat: 44.48, lng: -73.21 });

  it('picks the closest located store', () => {
    expect(nearestStore([store({ id: 'unlocated' }), albany, burlington], { lat: 44.3, lng: -73.2 })?.id).toBe('btv');
    expect(nearestStore([albany, burlington], { lat: 42.7, lng: -73.8 })?.id).toBe('alb');
  });

  it('matches nothing beyond the cut-off', () => {
    expect(nearestStore([albany, burlington], { lat: 34.05, lng: -118.24 })).toBeNull();
    expect(nearestStore([], { lat: 42.65, lng: -73.75 })).toBeNull();
  });
});

describe('storeLocations — weather formatting', () => {
  it('formats temperature and wind in the member’s units', () => {
    expect(formatTemp(33, 'imperial')).toBe('33°');
    expect(formatTemp(32, 'metric')).toBe('0°');
    expect(formatTemp(-4, 'metric')).toBe('-20°');
    expect(formatWind(10, 'imperial')).toBe('10 mph');
    expect(formatWind(10, 'metric')).toBe('16 km/h');
  });

  it('bands the temperature cold → hot', () => {
    expect([-10, 20, 21, 45, 46, 68, 69, 85, 86, 110].map(thermalBand)).toEqual(
      ['frigid', 'frigid', 'cold', 'cold', 'mild', 'mild', 'warm', 'warm', 'hot', 'hot'],
    );
  });
});

describe('storeLocations — subdivisions', () => {
  it('keeps the subdivision link on a store, and reads "assigned" as a match', () => {
    expect(coerceStore({ id: 'a', name: 'Troy', orgId: 'sub-1' })?.orgId).toBe('sub-1');
    expect(coerceStore({ id: 'a', name: 'Troy', orgId: 42 })?.orgId).toBeNull();
    const ctx = coerceLocalContext({ store: { id: 'a', name: 'Troy', orgId: 'sub-1' }, match: 'assigned' }, 5);
    expect(ctx?.match).toBe('assigned');
    expect(coerceLocalContext({ store: null, match: 'assigned' }, 5)?.match).toBe('none');
  });

  it('coerces the subdivision list, dropping rows without an id or a name', () => {
    expect(coerceSubdivisions('nope')).toEqual([]);
    expect(coerceSubdivisions([
      { id: 's1', name: ' North Branch ', city: 'Troy', state: 'NY', zip: '12180' },
      { id: 's2' },
      null,
    ])).toEqual([{ id: 's1', name: 'North Branch', address: null, city: 'Troy', state: 'NY', zip: '12180' }]);
  });

  const place = (name: string, city: string): DirectoryPlace => ({ name, address: '1 Main St', city, state: 'NY', zip: '12000', lat: 42, lng: -73 });
  const directory = [
    place('Acme Supply — Albany (HQ)', 'Albany'),
    place('Riverside Plumbing Supply', 'Troy'),
    place('Riverside Plumbing Supply — Utica Division', 'Utica'),
    place('Lakeside Supply — Saratoga Springs', 'Saratoga Springs'),
  ];

  it('matches a subdivision to a directory entry only when it is unambiguous', () => {
    expect(matchDirectoryPlace('Riverside Plumbing Supply', directory)?.city).toBe('Troy');
    expect(matchDirectoryPlace('riverside plumbing supply - utica division', directory)?.city).toBe('Utica');
    expect(matchDirectoryPlace('Acme Supply', directory)?.city).toBe('Albany');
    expect(matchDirectoryPlace('Saratoga Springs', directory)?.city).toBe('Saratoga Springs');
    expect(matchDirectoryPlace('Store 4 (Utica)', directory)?.city).toBe('Utica');
    // Two candidates, or none: leave it for the admin.
    expect(matchDirectoryPlace('Troy and Utica counter', directory)).toBeNull();
    expect(matchDirectoryPlace('Supply', directory)).toBeNull();
    expect(matchDirectoryPlace('Buffalo', directory)).toBeNull();
    expect(matchDirectoryPlace('  ', directory)).toBeNull();
  });
});
