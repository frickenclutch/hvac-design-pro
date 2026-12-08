/**
 * Per-tenant store locations.
 *
 * A tenant with more than one branch lists its stores here (number, name,
 * address, coordinates). The app shell then shows each member their store in
 * the tagline slot, and the weather for that store.
 *
 * WHICH store is decided by where the member is signed in, not by where their
 * network appears to be: a store can be linked to one of the tenant's
 * subdivisions (`orgId`), and everyone signed into that subdivision is at that
 * store. The list lives on the tenant's top-level organisation and its
 * subdivisions read it from there.
 *
 * Storage: organisations.settings JSON under `locations`, alongside
 * branding / navLayout / accessPolicy. Other keys are preserved on write. No
 * migration needed.
 *
 * PRESENTATION ONLY. Which store a member is shown is a label, never an
 * authorization fact — nothing may gate access on it.
 *
 * PRIVACY — the member's location is never stored. When a nearest-store match
 * is needed it runs per request, and only the matched store (the tenant's own
 * public branch record) is returned.
 *
 * Everything is validated on READ as well as on write, because `PUT /api/org`
 * lets an admin write the raw settings blob beside it.
 */

export interface StoreLocation {
  /** Stable id (server-assigned). What a member's "my store" pick refers to. */
  id: string;
  /** The tenant's own store / branch number. Free text: "12", "012", "HQ". */
  number: string | null;
  name: string;
  address: string | null;
  city: string | null;
  /** Two-letter state / province code, upper-case. */
  state: string | null;
  zip: string | null;
  /** Decimal degrees. Both null = not located (cannot be auto-matched). */
  lat: number | null;
  lng: number | null;
  /** The subdivision (child organisation) this store is, if any. Members
   *  signed into that subdivision are at this store. */
  orgId: string | null;
}

export interface OrgLocations {
  /** Show each member's store in the tagline slot of the app shell. */
  showInTagline: boolean;
  stores: StoreLocation[];
}

export const MAX_STORES = 200;
export const STORE_NUMBER_MAX = 12;
export const STORE_NAME_MAX = 60;
export const STORE_ADDRESS_MAX = 120;
export const STORE_CITY_MAX = 60;

/** A member further than this from every store is treated as "no store". An
 *  IP-level guess is only good to tens of miles, so the cut-off is generous —
 *  but a member three states away must not be pegged to a branch. */
export const AUTO_MATCH_MAX_MILES = 100;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ORG_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const STATE_RE = /^[A-Za-z]{2}$/;
const ZIP_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{2,9}$/;

export function defaultLocations(): OrgLocations {
  return { showInTagline: false, stores: [] };
}

function parseSettings(settings: unknown): Record<string, unknown> {
  if (typeof settings === 'string' && settings.trim()) {
    try { return JSON.parse(settings) as Record<string, unknown>; } catch { return {}; }
  }
  if (settings && typeof settings === 'object') return settings as Record<string, unknown>;
  return {};
}

/** Plain text only: trimmed, length-capped, no angle brackets / control chars. */
function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > max) return null;
  // eslint-disable-next-line no-control-regex
  if (/[<>\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

function cleanCoord(v: unknown, limit: number): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || Math.abs(n) > limit) return null;
  return Math.round(n * 1e5) / 1e5;
}

/** One stored / submitted row → a validated store, or null when it has no
 *  usable id or name. A half-given coordinate pair is dropped whole. */
export function coerceStore(raw: unknown): StoreLocation | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return null;
  const name = cleanText(r.name, STORE_NAME_MAX);
  if (!name) return null;
  const lat = cleanCoord(r.lat, 90);
  const lng = cleanCoord(r.lng, 180);
  const located = lat !== null && lng !== null;
  const state = typeof r.state === 'string' && STATE_RE.test(r.state.trim()) ? r.state.trim().toUpperCase() : null;
  const zip = typeof r.zip === 'string' && ZIP_RE.test(r.zip.trim()) ? r.zip.trim().toUpperCase() : null;
  return {
    id: r.id,
    number: cleanText(r.number, STORE_NUMBER_MAX),
    name,
    address: cleanText(r.address, STORE_ADDRESS_MAX),
    city: cleanText(r.city, STORE_CITY_MAX),
    state,
    zip,
    lat: located ? lat : null,
    lng: located ? lng : null,
    orgId: typeof r.orgId === 'string' && ORG_ID_RE.test(r.orgId) ? r.orgId : null,
  };
}

/** Never throws; malformed input degrades to the default. */
export function coerceLocations(raw: unknown): OrgLocations {
  if (!raw || typeof raw !== 'object') return defaultLocations();
  const r = raw as Record<string, unknown>;
  const stores: StoreLocation[] = [];
  if (Array.isArray(r.stores)) {
    const seen = new Set<string>();
    const linked = new Set<string>();
    for (const row of r.stores) {
      const s = coerceStore(row);
      if (!s || seen.has(s.id)) continue;
      seen.add(s.id);
      // One store per subdivision: a second claim on the same one is unlinked.
      if (s.orgId) {
        if (linked.has(s.orgId)) s.orgId = null;
        else linked.add(s.orgId);
      }
      stores.push(s);
      if (stores.length >= MAX_STORES) break;
    }
  }
  return { showInTagline: r.showInTagline === true, stores };
}

export function resolveLocations(settings: unknown): OrgLocations {
  return coerceLocations(parseSettings(settings).locations);
}

export interface LocationsPatchResult {
  next: OrgLocations;
  changed: string[];
  /** Human-readable reasons rows were rejected — surfaced as a 400. */
  invalid: string[];
}

/** Apply a PUT body. `stores`, when present, REPLACES the list (the editor
 *  sends the whole table). A row with no id is new and gets one from `makeId`;
 *  a row naming an id that does not exist yet is treated as new too, so a
 *  client can never choose its own ids. A row may only be linked (`orgId`) to
 *  one of `subdivisionIds` — the tenant's own subdivisions, which the caller
 *  reads from the database — and each subdivision to one store. */
export function applyLocationsPatch(
  before: OrgLocations,
  body: unknown,
  makeId: () => string,
  subdivisionIds: ReadonlySet<string> = new Set(),
): LocationsPatchResult {
  const next: OrgLocations = { showInTagline: before.showInTagline, stores: before.stores };
  const changed: string[] = [];
  const invalid: string[] = [];
  if (!body || typeof body !== 'object') return { next, changed, invalid };
  const b = body as Record<string, unknown>;

  if ('showInTagline' in b) {
    if (typeof b.showInTagline === 'boolean') { next.showInTagline = b.showInTagline; changed.push('showInTagline'); }
    else invalid.push('showInTagline must be true or false');
  }

  if ('stores' in b) {
    if (!Array.isArray(b.stores)) {
      invalid.push('stores must be a list');
    } else if (b.stores.length > MAX_STORES) {
      invalid.push(`At most ${MAX_STORES} stores`);
    } else {
      const known = new Set(before.stores.map((s) => s.id));
      const used = new Set<string>();
      const linked = new Set<string>();
      const stores: StoreLocation[] = [];
      b.stores.forEach((row, i) => {
        const r = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
        const keepId = typeof r.id === 'string' && known.has(r.id) && !used.has(r.id);
        const id = keepId ? (r.id as string) : makeId();
        const store = coerceStore({ ...r, id });
        if (!store) { invalid.push(`Store ${i + 1} needs a name (plain text, up to ${STORE_NAME_MAX} characters)`); return; }
        if (r.orgId !== undefined && r.orgId !== null && r.orgId !== '') {
          if (!store.orgId || !subdivisionIds.has(store.orgId)) {
            invalid.push(`Store ${i + 1} is linked to a subdivision that is not one of yours`); return;
          }
          if (linked.has(store.orgId)) {
            invalid.push(`Store ${i + 1} is linked to a subdivision another store already has`); return;
          }
          linked.add(store.orgId);
        }
        used.add(id);
        stores.push(store);
      });
      next.stores = stores;
      changed.push('stores');
    }
  }
  return { next, changed, invalid };
}

/** Merge back into a settings JSON, preserving every other settings key. */
export function mergeLocationsIntoSettings(existingSettings: unknown, locations: OrgLocations): string {
  const parsed = parseSettings(existingSettings);
  parsed.locations = locations;
  return JSON.stringify(parsed);
}

// ── Nearest store ───────────────────────────────────────────────────────────

export interface Point { lat: number; lng: number }

/** Great-circle distance in miles. */
export function distanceMiles(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** The located store nearest `point`, or null when there is none within
 *  `maxMiles`. Stores without coordinates are skipped. */
export function nearestStore(
  stores: StoreLocation[],
  point: Point,
  maxMiles: number = AUTO_MATCH_MAX_MILES,
): { store: StoreLocation; miles: number } | null {
  let best: { store: StoreLocation; miles: number } | null = null;
  for (const store of stores) {
    if (store.lat === null || store.lng === null) continue;
    const miles = distanceMiles(point, { lat: store.lat, lng: store.lng });
    if (miles <= maxMiles && (!best || miles < best.miles)) best = { store, miles };
  }
  return best;
}

/** The one-line address to geocode, or null when there is not enough to go on
 *  (a street line plus either a ZIP or a city + state). */
export function geocodeQuery(store: StoreLocation): string | null {
  if (!store.address) return null;
  if (!store.zip && !(store.city && store.state)) return null;
  return [store.address, store.city, [store.state, store.zip].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');
}

// ── Subdivisions as stores ──────────────────────────────────────────────────

/** The store linked to subdivision `orgId`, or null. */
export function storeForOrg(stores: StoreLocation[], orgId: string): StoreLocation | null {
  return stores.find((s) => s.orgId === orgId) ?? null;
}

export interface OrgPlace {
  id: string;
  name: unknown;
  address_line1?: unknown;
  city?: unknown;
  state?: unknown;
  zip?: unknown;
}

/** A subdivision that has not been entered in the store list is still a store
 *  to the people signed into it: stand one up from its organisation record
 *  (its name, and whatever address it has on file). Not located — the caller
 *  places it. Null when the organisation's name is not usable as a label. */
export function storeFromOrg(org: OrgPlace): StoreLocation | null {
  const name = typeof org.name === 'string' ? org.name.trim().slice(0, STORE_NAME_MAX).trim() : '';
  return coerceStore({
    id: `org-${org.id}`.slice(0, 64),
    name,
    address: org.address_line1,
    city: org.city,
    state: org.state,
    zip: org.zip,
    orgId: org.id,
  });
}
