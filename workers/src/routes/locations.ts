import { Hono } from 'hono';
import { generateId } from '../utils/id';
import { setAudit } from '../middleware/audit';
import {
  resolveLocations,
  applyLocationsPatch,
  mergeLocationsIntoSettings,
  nearestStore,
  geocodeQuery,
  type OrgLocations,
  type StoreLocation,
} from '../utils/locations';
import { fetchWeather, type WeatherNow } from '../utils/weather';

interface Env {
  DB: D1Database;
  /** Identifies this app to api.weather.gov (their API asks for one). */
  WEATHER_USER_AGENT?: string;
}

// Mounted at /api/org/locations (behind authMiddleware). Presentation only —
// see utils/locations.ts: the store a member is shown is a label, never an
// authorization decision.
export const locationRoutes = new Hono<{ Bindings: Env }>();

const GEOCODER = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
/** Bounds the outbound calls one save can make. Rows past the cap simply stay
 *  unlocated and are picked up by the next save. */
const MAX_GEOCODES_PER_SAVE = 30;
const GEOCODE_BATCH = 5;

/** Street address → coordinates via the US Census geocoder (public, no key).
 *  Null on no match / any failure — the admin can enter coordinates by hand. */
async function geocode(query: string): Promise<{ lat: number; lng: number } | null> {
  try {
    const url = `${GEOCODER}?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&format=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const body = await res.json() as { result?: { addressMatches?: { coordinates?: { x?: unknown; y?: unknown } }[] } };
    const c = body.result?.addressMatches?.[0]?.coordinates;
    const lat = typeof c?.y === 'number' ? c.y : NaN;
    const lng = typeof c?.x === 'number' ? c.x : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 };
  } catch {
    return null;
  }
}

/** Fill in coordinates for stores that have an address but no position. */
async function locateStores(stores: StoreLocation[]): Promise<StoreLocation[]> {
  const todo = stores
    .filter((s) => s.lat === null || s.lng === null)
    .map((s) => ({ id: s.id, query: geocodeQuery(s) }))
    .filter((t): t is { id: string; query: string } => !!t.query)
    .slice(0, MAX_GEOCODES_PER_SAVE);
  if (todo.length === 0) return stores;

  const found = new Map<string, { lat: number; lng: number }>();
  for (let i = 0; i < todo.length; i += GEOCODE_BATCH) {
    const batch = todo.slice(i, i + GEOCODE_BATCH);
    const results = await Promise.all(batch.map((t) => geocode(t.query)));
    results.forEach((r, j) => { if (r) found.set(batch[j].id, r); });
  }
  return stores.map((s) => (found.has(s.id) ? { ...s, ...found.get(s.id)! } : s));
}

async function loadOrg(db: D1Database, orgId: string) {
  return await db.prepare(
    `SELECT settings, name FROM organisations WHERE id = ?`
  ).bind(orgId).first() as { settings: unknown; name: unknown } | null;
}

// Any member reads their org's store list — it is what the "my store" picker
// in the shell lists. It is the tenant's own branch directory.
locationRoutes.get('/', async (c) => {
  const user = c.get('user');
  const org = await loadOrg(c.env.DB, user.orgId);
  if (!org) return c.json({ error: 'Organisation not found' }, 404);
  return c.json({
    locations: resolveLocations(org.settings),
    canEdit: user.role === 'admin' || !!user.isPlatformAdmin,
  });
});

// Tenant admin (or L0) replaces the store list and/or flips the tagline
// switch. Stores submitted without coordinates are geocoded from their address.
locationRoutes.put('/', async (c) => {
  const user = c.get('user');
  if (user.role !== 'admin' && !user.isPlatformAdmin) {
    return c.json({ error: 'Only the tenant admin or platform owner can change store locations' }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const org = await loadOrg(c.env.DB, user.orgId);
  if (!org) return c.json({ error: 'Organisation not found' }, 404);

  const before = resolveLocations(org.settings);
  const { next, changed, invalid } = applyLocationsPatch(before, body, generateId);
  if (invalid.length > 0) return c.json({ error: invalid.join('. ') + '.' }, 400);
  if (changed.length === 0) {
    return c.json({ error: 'No location fields to update. Expected stores and/or showInTagline.' }, 400);
  }

  const saved: OrgLocations = { ...next, stores: await locateStores(next.stores) };
  await c.env.DB.prepare(
    `UPDATE organisations SET settings = ? WHERE id = ?`
  ).bind(mergeLocationsIntoSettings(org.settings, saved), user.orgId).run();

  const unlocated = saved.stores.filter((s) => s.lat === null || s.lng === null).map((s) => s.id);

  setAudit(c, {
    action: 'org.locations.update',
    entityType: 'organisation',
    entityId: user.orgId,
    entityLabel: String(org.name ?? ''),
    beforeValue: before as unknown as Record<string, unknown>,
    afterValue: saved as unknown as Record<string, unknown>,
    detail: { fieldsChanged: changed, storeCount: saved.stores.length, unlocatedCount: unlocated.length },
  });

  return c.json({ locations: saved, canEdit: true, unlocated });
});

type CfGeo = { latitude?: unknown; longitude?: unknown; city?: unknown; regionCode?: unknown };

/** Cloudflare's edge geolocation of the caller — an IP-level guess, good to a
 *  city or so. Absent in local dev and for some networks. */
function edgeLocation(req: Request): { lat: number; lng: number; label: string | null } | null {
  const cf = (req as Request & { cf?: CfGeo }).cf;
  if (!cf) return null;
  const lat = Number(cf.latitude);
  const lng = Number(cf.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  const city = typeof cf.city === 'string' ? cf.city.slice(0, 60) : '';
  const region = typeof cf.regionCode === 'string' ? cf.regionCode.slice(0, 8) : '';
  return { lat, lng, label: [city, region].filter(Boolean).join(', ') || null };
}

// "Where am I, and what's it like outside?" — the member's store and the
// weather there.
//   ?store=<id>  the member's own pick (or their device's precise match, which
//                the browser resolves locally so coordinates never leave it)
//   ?auto=0      no fallback to the edge match (the device has already said
//                "no store near here" — don't let a coarser guess override it)
//   ?weather=0   skip the weather lookup (member has the orb switched off)
// With no pick, the nearest store to the caller's edge location is used. The
// caller's location is used for this one comparison and is neither stored nor
// returned — only the matched store and a city-level label come back.
locationRoutes.get('/here', async (c) => {
  const user = c.get('user');
  const org = await loadOrg(c.env.DB, user.orgId);
  if (!org) return c.json({ error: 'Organisation not found' }, 404);
  const locations = resolveLocations(org.settings);

  const edge = edgeLocation(c.req.raw);
  const pick = c.req.query('store');
  let store: StoreLocation | null = null;
  let match: 'picked' | 'auto' | 'none' = 'none';

  if (pick) {
    store = locations.stores.find((s) => s.id === pick) ?? null;
    if (store) match = 'picked';
  }
  if (!store && edge && c.req.query('auto') !== '0') {
    const near = nearestStore(locations.stores, edge);
    if (near) { store = near.store; match = 'auto'; }
  }

  let weather: WeatherNow | null = null;
  if (c.req.query('weather') !== '0') {
    // The store's own coordinates when there is one. Otherwise the caller's
    // edge location, coarsened to ~7 miles before it goes upstream.
    const at = store && store.lat !== null && store.lng !== null
      ? { lat: store.lat, lng: store.lng }
      : edge
        ? { lat: Math.round(edge.lat * 10) / 10, lng: Math.round(edge.lng * 10) / 10 }
        : null;
    if (at) weather = await fetchWeather(at.lat, at.lng, { userAgent: c.env.WEATHER_USER_AGENT });
  }

  // Per-member and time-sensitive: never let an intermediary keep it.
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    store,
    match,
    place: store
      ? [store.city, store.state].filter(Boolean).join(', ') || null
      : edge?.label ?? null,
    weather,
    showInTagline: locations.showInTagline,
    storeCount: locations.stores.length,
  });
});
