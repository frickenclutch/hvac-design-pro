/**
 * Address → coordinates, from two public US Census Bureau services (no key):
 *
 *   • a street address  → the Census geocoder (rooftop-ish)
 *   • a ZIP on its own  → the centre of that ZIP's tabulation area (TIGERweb)
 *
 * The second is what lets an organisation that only has "Ogdensburg, NY 13669"
 * on file still be placed in the right city. Never throws: anything that goes
 * wrong is a `null`, and the caller falls back to something coarser.
 */

export interface Point { lat: number; lng: number }

export interface PlaceParts {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

const GEOCODER = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const ZCTA = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/PUMA_TAD_TAZ_UGA_ZCTA/MapServer/1/query';

const round5 = (n: number) => Math.round(n * 1e5) / 1e5;

function point(lat: unknown, lng: unknown): Point | null {
  const a = typeof lat === 'number' ? lat : typeof lat === 'string' && lat.trim() ? Number(lat) : NaN;
  const o = typeof lng === 'number' ? lng : typeof lng === 'string' && lng.trim() ? Number(lng) : NaN;
  if (!Number.isFinite(a) || !Number.isFinite(o) || Math.abs(a) > 90 || Math.abs(o) > 180) return null;
  if (a === 0 && o === 0) return null;
  return { lat: round5(a), lng: round5(o) };
}

const clean = (v: string | null | undefined) => (typeof v === 'string' ? v.trim() : '');

/** The one-line street address to geocode, or null when there is not enough to
 *  go on (a street line plus either a ZIP or a city + state). */
export function streetQuery(p: PlaceParts): string | null {
  const address = clean(p.address);
  const city = clean(p.city);
  const state = clean(p.state);
  const zip = clean(p.zip);
  if (!address) return null;
  if (!zip && !(city && state)) return null;
  return [address, city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

/** The five-digit US ZIP in `zip` ("13669", "13669-1234"), or null. */
export function usZip(zip: string | null | undefined): string | null {
  const m = /^(\d{5})(?:[- ]?\d{4})?$/.exec(clean(zip));
  return m ? m[1] : null;
}

export interface GeocodeOptions {
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

/** Street address → coordinates via the Census geocoder. */
export async function geocodeAddress(query: string, opts: GeocodeOptions = {}): Promise<Point | null> {
  const fetcher = opts.fetcher ?? fetch;
  try {
    const url = `${GEOCODER}?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&format=json`;
    const res = await fetcher(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) });
    if (!res.ok) return null;
    const body = await res.json() as { result?: { addressMatches?: { coordinates?: { x?: unknown; y?: unknown } }[] } };
    const c = body.result?.addressMatches?.[0]?.coordinates;
    return point(c?.y, c?.x);
  } catch {
    return null;
  }
}

/** ZIP → the internal point of its Census ZIP Code Tabulation Area. */
export async function geocodeZip(zip: string, opts: GeocodeOptions = {}): Promise<Point | null> {
  const five = usZip(zip);
  if (!five) return null;
  const fetcher = opts.fetcher ?? fetch;
  try {
    const where = encodeURIComponent(`ZCTA5='${five}'`);
    const url = `${ZCTA}?where=${where}&outFields=INTPTLAT,INTPTLON&returnGeometry=false&f=json`;
    const res = await fetcher(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) });
    if (!res.ok) return null;
    const body = await res.json() as { features?: { attributes?: { INTPTLAT?: unknown; INTPTLON?: unknown } }[] };
    const a = body.features?.[0]?.attributes;
    return point(a?.INTPTLAT, a?.INTPTLON);
  } catch {
    return null;
  }
}

/** Best available position for a place: its street address when that can be
 *  found, else the centre of its ZIP. Null when neither is on file or found. */
export async function locatePlace(p: PlaceParts, opts: GeocodeOptions = {}): Promise<Point | null> {
  const street = streetQuery(p);
  if (street) {
    const found = await geocodeAddress(street, opts);
    if (found) return found;
  }
  const zip = usZip(p.zip);
  return zip ? await geocodeZip(zip, opts) : null;
}

// ── Read-path cache ─────────────────────────────────────────────────────────
// Per-isolate and best-effort (the Cache API does nothing on *.workers.dev).
// An address that cannot be found is remembered too, for a shorter while, so
// it is not looked up again on every request.

const HIT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 500;
const cache = new Map<string, { at: number; point: Point | null }>();

export function clearGeocodeCache(): void {
  cache.clear();
}

/** `locatePlace`, remembered. For lookups made while answering a request. */
export async function locatePlaceCached(
  p: PlaceParts,
  opts: GeocodeOptions & { now?: number } = {},
): Promise<Point | null> {
  const key = (streetQuery(p) ?? '') + '|' + (usZip(p.zip) ?? '');
  if (key === '|') return null;
  const now = opts.now ?? Date.now();
  const hit = cache.get(key.toLowerCase());
  if (hit && now - hit.at < (hit.point ? HIT_TTL_MS : MISS_TTL_MS)) return hit.point;
  const found = await locatePlace(p, opts);
  if (cache.size >= MAX_ENTRIES) cache.clear();
  cache.set(key.toLowerCase(), { at: now, point: found });
  return found;
}
