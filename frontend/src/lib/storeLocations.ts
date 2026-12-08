// Tenant store locations + local weather — pure logic shared by the app shell
// (tagline line, weather orb) and the admin editor. The SERVER stores and
// validates the store list (workers/src/utils/locations.ts) and resolves the
// weather (workers/src/utils/weather.ts); this file is the frontend's view of
// those shapes plus the formatting that turns them into what is drawn.
//
// PRESENTATION ONLY. The store a member is shown is a label — never read it as
// an access decision.

export interface StoreLocation {
  id: string;
  number: string | null;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  lat: number | null;
  lng: number | null;
  /** The subdivision this store is, if any — members signed into that
   *  subdivision are at this store. */
  orgId: string | null;
}

/** One of the tenant's subdivisions, as the store editor sees it. */
export interface StoreSubdivision {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
}

export interface OrgLocations {
  showInTagline: boolean;
  stores: StoreLocation[];
}

export type WeatherKind =
  | 'clear' | 'partly' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'sleet' | 'storm' | 'wind';

const WEATHER_KINDS: readonly WeatherKind[] = ['clear', 'partly', 'cloudy', 'fog', 'rain', 'snow', 'sleet', 'storm', 'wind'];

export interface WeatherNow {
  tempF: number;
  condition: string;
  kind: WeatherKind;
  isDaytime: boolean;
  windMph: number | null;
  humidity: number | null;
  asOf: string;
}

/** How the server arrived at `store`: the member's own pick, the subdivision
 *  they are signed into, the automatic nearest-store match, or nothing. */
export type StoreMatch = 'picked' | 'assigned' | 'auto' | 'none';

export interface LocalContext {
  store: StoreLocation | null;
  match: StoreMatch;
  /** City-level label for where the weather is for. */
  place: string | null;
  weather: WeatherNow | null;
  showInTagline: boolean;
  storeCount: number;
  /** Client clock (ms) when this was fetched. */
  fetchedAt: number;
}

export function defaultLocations(): OrgLocations {
  return { showInTagline: false, stores: [] };
}

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null;

const coord = (v: unknown, limit: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : null;

/** Never trust a cached or fetched row blindly. */
export function coerceStore(raw: unknown): StoreLocation | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = text(r.id, 64);
  const name = text(r.name, 60);
  if (!id || !name) return null;
  const lat = coord(r.lat, 90);
  const lng = coord(r.lng, 180);
  const located = lat !== null && lng !== null;
  return {
    id,
    number: text(r.number, 12),
    name,
    address: text(r.address, 120),
    city: text(r.city, 60),
    state: text(r.state, 2),
    zip: text(r.zip, 10),
    lat: located ? lat : null,
    lng: located ? lng : null,
    orgId: text(r.orgId, 64),
  };
}

export function coerceSubdivisions(raw: unknown): StoreSubdivision[] {
  if (!Array.isArray(raw)) return [];
  const out: StoreSubdivision[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const id = text(r.id, 64);
    const name = text(r.name, 200);
    if (!id || !name) continue;
    out.push({ id, name, address: text(r.address, 120), city: text(r.city, 60), state: text(r.state, 2), zip: text(r.zip, 10) });
  }
  return out;
}

export function coerceLocations(raw: unknown): OrgLocations {
  if (!raw || typeof raw !== 'object') return defaultLocations();
  const r = raw as Record<string, unknown>;
  const stores = Array.isArray(r.stores)
    ? r.stores.map(coerceStore).filter((s): s is StoreLocation => s !== null)
    : [];
  return { showInTagline: r.showInTagline === true, stores };
}

export function coerceWeather(raw: unknown): WeatherNow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.tempF !== 'number' || !Number.isFinite(r.tempF)) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    tempF: r.tempF,
    condition: text(r.condition, 60) ?? '',
    kind: WEATHER_KINDS.includes(r.kind as WeatherKind) ? (r.kind as WeatherKind) : 'clear',
    isDaytime: r.isDaytime !== false,
    windMph: num(r.windMph),
    humidity: num(r.humidity),
    asOf: typeof r.asOf === 'string' ? r.asOf : '',
  };
}

export function coerceLocalContext(raw: unknown, fetchedAt: number): LocalContext | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const store = coerceStore(r.store);
  const match: StoreMatch = store && (r.match === 'picked' || r.match === 'assigned' || r.match === 'auto') ? r.match : 'none';
  return {
    store,
    match,
    place: text(r.place, 80),
    weather: coerceWeather(r.weather),
    showInTagline: r.showInTagline === true,
    storeCount: typeof r.storeCount === 'number' && r.storeCount > 0 ? Math.floor(r.storeCount) : 0,
    fetchedAt: typeof r.fetchedAt === 'number' ? r.fetchedAt : fetchedAt,
  };
}

/** A store's full label: "Store #12 · Ogdensburg". A number that already reads
 *  as a label ("HQ", "Branch 4") is used as written. */
export function formatStoreLine(store: Pick<StoreLocation, 'number' | 'name'>): string {
  const number = store.number?.trim();
  if (!number) return store.name;
  const label = /^\d/.test(number) ? `Store #${number}` : number;
  return `${label} · ${store.name}`;
}

/** The same, cut down for the tagline slot under the brand name, which is only
 *  a couple of dozen small characters wide: "#12 · Ogdensburg". */
export function formatStoreTag(store: Pick<StoreLocation, 'number' | 'name'>): string {
  const number = store.number?.trim();
  if (!number) return store.name;
  return `${/^\d/.test(number) ? `#${number}` : number} · ${store.name}`;
}

/** "7611 NY-68, Ogdensburg, NY 13669" — whatever parts are on file. */
export function formatStoreAddress(store: StoreLocation): string {
  return [store.address, store.city, [store.state, store.zip].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');
}

/** A place in a branch directory the editor can copy an address from. */
export interface DirectoryPlace {
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  lat: number;
  lng: number;
}

const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** The directory entry a subdivision's name plainly refers to, or null. An
 *  exact name wins; then a name that contains the other; then a name that
 *  mentions exactly one entry's city. Anything ambiguous is left alone — the
 *  admin types the address rather than have the wrong one filled in. */
export function matchDirectoryPlace<T extends DirectoryPlace>(name: string, directory: readonly T[]): T | null {
  const n = words(name);
  if (!n.trim()) return null;
  const exact = directory.filter((d) => words(d.name) === n);
  if (exact.length === 1) return exact[0];
  const within = directory.filter((d) => { const dn = words(d.name); return dn.includes(n) || n.includes(dn); });
  if (within.length === 1) return within[0];
  const byCity = directory.filter((d) => d.city.trim() && n.includes(words(d.city)));
  return byCity.length === 1 ? byCity[0] : null;
}

/** Great-circle distance in miles. */
export function distanceMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Matches the server's cut-off (workers/src/utils/locations.ts). */
export const AUTO_MATCH_MAX_MILES = 100;

/** The located store nearest `point` within `maxMiles`, or null. Used for the
 *  "this device's location" mode, so coordinates are compared on the device
 *  and never sent anywhere. */
export function nearestStore(
  stores: StoreLocation[],
  point: { lat: number; lng: number },
  maxMiles: number = AUTO_MATCH_MAX_MILES,
): StoreLocation | null {
  let best: StoreLocation | null = null;
  let bestMiles = Infinity;
  for (const store of stores) {
    if (store.lat === null || store.lng === null) continue;
    const miles = distanceMiles(point, { lat: store.lat, lng: store.lng });
    if (miles <= maxMiles && miles < bestMiles) { best = store; bestMiles = miles; }
  }
  return best;
}

/** Whole-degree temperature in the member's unit system: "34°". */
export function formatTemp(tempF: number, units: 'imperial' | 'metric'): string {
  const value = units === 'metric' ? ((tempF - 32) * 5) / 9 : tempF;
  return `${Math.round(value)}°`;
}

/** Wind in the member's unit system: "9 mph" / "14 km/h". */
export function formatWind(windMph: number, units: 'imperial' | 'metric'): string {
  return units === 'metric' ? `${Math.round(windMph * 1.609)} km/h` : `${Math.round(windMph)} mph`;
}

/** Outdoor temperature bands — they tint the orb the way the brand mark's
 *  thermostat ambience runs cold → hot. */
export type ThermalBand = 'frigid' | 'cold' | 'mild' | 'warm' | 'hot';

export function thermalBand(tempF: number): ThermalBand {
  if (tempF <= 20) return 'frigid';
  if (tempF <= 45) return 'cold';
  if (tempF <= 68) return 'mild';
  if (tempF <= 85) return 'warm';
  return 'hot';
}

/** Weather older than this is refetched; older than `STALE_MS` it is no longer
 *  shown as current. */
export const REFRESH_MS = 15 * 60 * 1000;
export const STALE_MS = 90 * 60 * 1000;
