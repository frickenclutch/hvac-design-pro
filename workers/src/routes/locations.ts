import { Hono } from 'hono';
import { generateId } from '../utils/id';
import { setAudit } from '../middleware/audit';
import {
  resolveLocations,
  applyLocationsPatch,
  mergeLocationsIntoSettings,
  nearestStore,
  storeForOrg,
  storeFromOrg,
  type OrgLocations,
  type StoreLocation,
} from '../utils/locations';
import { locatePlace, locatePlaceCached, type Point } from '../utils/geocode';
import { fetchWeather, type WeatherNow } from '../utils/weather';

interface Env {
  DB: D1Database;
  /** Identifies this app to api.weather.gov (their API asks for one). */
  WEATHER_USER_AGENT?: string;
}

// Mounted at /api/org/locations (behind authMiddleware). Presentation only —
// see utils/locations.ts: the store a member is shown is a label, never an
// authorization decision.
//
// The store list belongs to the tenant's TOP-LEVEL organisation. A subdivision
// reads its parent's list (it is the group's own branch directory) but cannot
// write it. Both ids come from the session's organisation, never the client.
export const locationRoutes = new Hono<{ Bindings: Env }>();

/** Bounds the outbound calls one save can make. Rows past the cap simply stay
 *  unlocated and are picked up by the next save. */
const MAX_GEOCODES_PER_SAVE = 30;
const GEOCODE_BATCH = 5;
/** Lookups made while answering `/here` must not hold the response up. */
const READ_GEOCODE_TIMEOUT_MS = 4000;

/** Fill in coordinates for stores that have an address (or just a ZIP) but no
 *  position. */
async function locateStores(stores: StoreLocation[]): Promise<StoreLocation[]> {
  const todo = stores
    .filter((s) => (s.lat === null || s.lng === null) && (s.address || s.zip))
    .slice(0, MAX_GEOCODES_PER_SAVE);
  if (todo.length === 0) return stores;

  const found = new Map<string, Point>();
  for (let i = 0; i < todo.length; i += GEOCODE_BATCH) {
    const batch = todo.slice(i, i + GEOCODE_BATCH);
    const results = await Promise.all(batch.map((s) => locatePlace(s)));
    results.forEach((r, j) => { if (r) found.set(batch[j].id, r); });
  }
  return stores.map((s) => (found.has(s.id) ? { ...s, ...found.get(s.id)! } : s));
}

interface OrgRow {
  id: string;
  name: unknown;
  settings: unknown;
  parent_org_id: unknown;
  address_line1: unknown;
  city: unknown;
  state: unknown;
  zip: unknown;
}

async function loadOrg(db: D1Database, orgId: string) {
  return await db.prepare(
    `SELECT id, name, settings, parent_org_id, address_line1, city, state, zip
       FROM organisations WHERE id = ?`
  ).bind(orgId).first() as OrgRow | null;
}

/** The caller's organisation and the tenant's top-level one (the same row
 *  unless the caller is signed into a subdivision). */
async function loadTenant(db: D1Database, orgId: string): Promise<{ self: OrgRow; root: OrgRow; isSubdivision: boolean } | null> {
  const self = await loadOrg(db, orgId);
  if (!self) return null;
  const parentId = typeof self.parent_org_id === 'string' && self.parent_org_id ? self.parent_org_id : null;
  const parent = parentId ? await loadOrg(db, parentId) : null;
  return parent ? { self, root: parent, isSubdivision: true } : { self, root: self, isSubdivision: false };
}

interface SubdivisionRow { id: string; name: string; address: string | null; city: string | null; state: string | null; zip: string | null }

async function loadSubdivisions(db: D1Database, rootId: string): Promise<SubdivisionRow[]> {
  const { results } = await db.prepare(
    `SELECT id, name, address_line1, city, state, zip
       FROM organisations WHERE parent_org_id = ? ORDER BY name COLLATE NOCASE ASC`
  ).bind(rootId).all();
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return results.map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    address: text(r.address_line1),
    city: text(r.city),
    state: text(r.state),
    zip: text(r.zip),
  }));
}

const textOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Where an organisation is, from the address on its own record. */
function orgPlace(org: OrgRow) {
  return { address: textOf(org.address_line1), city: textOf(org.city), state: textOf(org.state), zip: textOf(org.zip) };
}

// Any member reads the tenant's store list — it is what the "my store" picker
// in the shell lists. An admin of the top-level organisation also gets the
// subdivisions, to link stores to them.
locationRoutes.get('/', async (c) => {
  const user = c.get('user');
  const tenant = await loadTenant(c.env.DB, user.orgId);
  if (!tenant) return c.json({ error: 'Organisation not found' }, 404);
  const canEdit = !tenant.isSubdivision && (user.role === 'admin' || !!user.isPlatformAdmin);
  return c.json({
    locations: resolveLocations(tenant.root.settings),
    canEdit,
    subdivisions: canEdit ? await loadSubdivisions(c.env.DB, tenant.root.id) : [],
    managedBy: tenant.isSubdivision ? String(tenant.root.name ?? '') : null,
  });
});

// Tenant admin (or L0) replaces the store list and/or flips the tagline
// switch. Stores submitted without coordinates are located from their address.
locationRoutes.put('/', async (c) => {
  const user = c.get('user');
  if (user.role !== 'admin' && !user.isPlatformAdmin) {
    return c.json({ error: 'Only the tenant admin or platform owner can change store locations' }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const tenant = await loadTenant(c.env.DB, user.orgId);
  if (!tenant) return c.json({ error: 'Organisation not found' }, 404);
  if (tenant.isSubdivision) {
    return c.json({ error: `Store locations are managed by ${String(tenant.root.name ?? 'the parent organisation')}.` }, 403);
  }
  const org = tenant.root;

  const subdivisions = await loadSubdivisions(c.env.DB, org.id);
  const before = resolveLocations(org.settings);
  const { next, changed, invalid } = applyLocationsPatch(before, body, generateId, new Set(subdivisions.map((s) => s.id)));
  if (invalid.length > 0) return c.json({ error: invalid.join('. ') + '.' }, 400);
  if (changed.length === 0) {
    return c.json({ error: 'No location fields to update. Expected stores and/or showInTagline.' }, 400);
  }

  const saved: OrgLocations = { ...next, stores: await locateStores(next.stores) };
  await c.env.DB.prepare(
    `UPDATE organisations SET settings = ? WHERE id = ?`
  ).bind(mergeLocationsIntoSettings(org.settings, saved), org.id).run();

  const unlocated = saved.stores.filter((s) => s.lat === null || s.lng === null).map((s) => s.id);

  setAudit(c, {
    action: 'org.locations.update',
    entityType: 'organisation',
    entityId: org.id,
    entityLabel: String(org.name ?? ''),
    beforeValue: before as unknown as Record<string, unknown>,
    afterValue: saved as unknown as Record<string, unknown>,
    detail: {
      fieldsChanged: changed,
      storeCount: saved.stores.length,
      unlocatedCount: unlocated.length,
      linkedSubdivisionCount: saved.stores.filter((s) => s.orgId).length,
    },
  });

  return c.json({ locations: saved, canEdit: true, subdivisions, managedBy: null, unlocated });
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
// weather there. In order:
//   1. the member's own pick                                   → 'picked'
//   2. the subdivision they are signed into — that IS their store → 'assigned'
//   3. the store nearest the organisation's own address          → 'auto'
//   4. the store nearest their network's location                → 'auto'
// Where someone is signed in for work beats where their network appears to
// be: an IP-level guess is routinely a city or two out, which is the wrong
// branch and the wrong weather.
//   ?store=<id>  the member's own pick (or their device's precise match, which
//                the browser resolves locally so coordinates never leave it)
//   ?auto=0      nothing automatic (the device has already said "no store near
//                here" — don't let a coarser answer override it)
//   ?weather=0   skip the weather lookup (member has the orb switched off)
// The caller's network location is used for one comparison and is neither
// stored nor returned — only the matched store and a city-level label are.
locationRoutes.get('/here', async (c) => {
  const user = c.get('user');
  const tenant = await loadTenant(c.env.DB, user.orgId);
  if (!tenant) return c.json({ error: 'Organisation not found' }, 404);
  const { self, root, isSubdivision } = tenant;
  const locations = resolveLocations(root.settings);

  const auto = c.req.query('auto') !== '0';
  const pick = c.req.query('store');
  let store: StoreLocation | null = null;
  let match: 'picked' | 'assigned' | 'auto' | 'none' = 'none';

  if (pick) {
    store = locations.stores.find((s) => s.id === pick) ?? null;
    if (store) match = 'picked';
  }

  // Looked up at most once, and only when something below needs it.
  let home: Point | null | undefined;
  const homeOf = async () => {
    if (home === undefined) home = await locatePlaceCached(orgPlace(self), { timeoutMs: READ_GEOCODE_TIMEOUT_MS });
    return home;
  };

  if (!store && auto && isSubdivision) {
    store = storeForOrg(locations.stores, self.id) ?? storeFromOrg(self);
    if (store) {
      match = 'assigned';
      // Not placed in the store list (yet): place it from its own address.
      if (store.lat === null || store.lng === null) {
        const at = await homeOf();
        if (at) store = { ...store, ...at };
      }
    }
  }

  const edge = edgeLocation(c.req.raw);
  if (!store && auto) {
    const anchor = (await homeOf()) ?? edge;
    const near = anchor ? nearestStore(locations.stores, anchor) : null;
    if (near) { store = near.store; match = 'auto'; }
  }

  // The weather is for the store when it has a position; else for the
  // organisation's own address; else — last — the network's location,
  // coarsened to ~7 miles before it goes upstream.
  let at: Point | null = store && store.lat !== null && store.lng !== null ? { lat: store.lat, lng: store.lng } : null;
  let place: string | null = store ? [store.city, store.state].filter(Boolean).join(', ') || null : null;
  if (!at && auto) {
    const orgAt = await homeOf();
    if (orgAt) {
      at = orgAt;
      place = place ?? ([textOf(self.city), textOf(self.state)].filter(Boolean).join(', ') || null);
    }
  }
  if (!at && edge) {
    at = { lat: Math.round(edge.lat * 10) / 10, lng: Math.round(edge.lng * 10) / 10 };
    place = place ?? edge.label;
  }

  const weather: WeatherNow | null = at && c.req.query('weather') !== '0'
    ? await fetchWeather(at.lat, at.lng, { userAgent: c.env.WEATHER_USER_AGENT })
    : null;

  // Per-member and time-sensitive: never let an intermediary keep it.
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    store,
    match,
    place,
    weather,
    showInTagline: locations.showInTagline,
    storeCount: locations.stores.length,
  });
});
