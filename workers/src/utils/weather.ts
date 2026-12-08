/**
 * Current conditions for a point, from the US National Weather Service
 * (api.weather.gov) — public-domain data, no API key, US coverage only.
 *
 * Two upstream calls per cold lookup:
 *   1. /points/{lat},{lng}        → the forecast grid cell for that point
 *   2. …/forecast/hourly          → hourly periods; the one covering "now"
 * The hourly forecast is used rather than a station observation because it is
 * always populated and always for the exact point (station observations are
 * frequently null and can be an airport 40 miles away).
 *
 * Caching is in-isolate memory: the Cache API is a no-op on `*.workers.dev`
 * (where this API is served), so a module-level map is what actually holds.
 * It is best-effort — a cold isolate simply looks the weather up again — and
 * the frontend only asks every 15 minutes anyway.
 *
 * Never throws: weather is decoration, and must not be able to fail the
 * request that carries it. Every failure path returns null.
 */

export type WeatherKind =
  | 'clear' | 'partly' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'sleet' | 'storm' | 'wind';

export interface WeatherNow {
  tempF: number;
  /** NWS short forecast, e.g. "Partly Sunny". */
  condition: string;
  kind: WeatherKind;
  isDaytime: boolean;
  windMph: number | null;
  humidity: number | null;
  /** ISO start of the forecast hour this describes. */
  asOf: string;
  source: 'NWS';
}

const NWS = 'https://api.weather.gov';
const WEATHER_TTL_MS = 15 * 60 * 1000;
const GRID_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 5000;
const MAX_CACHE_ENTRIES = 500;

export const DEFAULT_WEATHER_USER_AGENT = 'HVACDesignPro/1.0 (+https://hvac-design-pro.pages.dev)';

/** Map an NWS short forecast onto the handful of icons the orb can draw.
 *  Order matters: "Rain And Snow" is sleet, "Thunderstorms" beats "Rain". */
export function classifyCondition(shortForecast: string): WeatherKind {
  const s = shortForecast.toLowerCase();
  if (/thunder|t-storm|tstorm/.test(s)) return 'storm';
  if (/sleet|freezing|ice|wintry|hail|rain and snow|snow and rain|rain\/snow|snow\/rain/.test(s)) return 'sleet';
  if (/snow|flurr|blizzard/.test(s)) return 'snow';
  if (/rain|shower|drizzle/.test(s)) return 'rain';
  if (/fog|haze|smoke|mist|dust/.test(s)) return 'fog';
  if (/partly|mostly sunny|mostly clear/.test(s)) return 'partly';
  if (/cloud|overcast/.test(s)) return 'cloudy';
  if (/wind|breez|blust/.test(s)) return 'wind';
  return 'clear';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** "9 mph" / "5 to 10 mph" → the (upper) number. */
function parseWind(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const all = v.match(/\d+(\.\d+)?/g);
  if (!all) return null;
  return Math.max(...all.map(Number));
}

/** Pick the hourly period covering `now` out of an NWS hourly-forecast body
 *  and shape it. Returns null when the body is not what was expected. */
export function parseHourly(body: unknown, now: Date = new Date()): WeatherNow | null {
  const periods = (body as { properties?: { periods?: unknown } } | null)?.properties?.periods;
  if (!Array.isArray(periods) || periods.length === 0) return null;
  const t = now.getTime();
  const rows = periods as Record<string, unknown>[];
  const covering = rows.find((p) => {
    const start = Date.parse(String(p.startTime ?? ''));
    const end = Date.parse(String(p.endTime ?? ''));
    return Number.isFinite(start) && Number.isFinite(end) && start <= t && t < end;
  });
  const upcoming = rows.find((p) => Date.parse(String(p.endTime ?? '')) > t);
  const p = covering ?? upcoming ?? rows[0];

  let temp = num(p.temperature);
  if (temp === null) return null;
  if (p.temperatureUnit === 'C') temp = (temp * 9) / 5 + 32;
  const condition = typeof p.shortForecast === 'string' ? p.shortForecast.trim().slice(0, 60) : '';
  const humidity = num((p.relativeHumidity as { value?: unknown } | undefined)?.value);
  return {
    tempF: Math.round(temp),
    condition,
    kind: classifyCondition(condition),
    isDaytime: p.isDaytime !== false,
    windMph: parseWind(p.windSpeed),
    humidity: humidity === null ? null : Math.round(humidity),
    asOf: typeof p.startTime === 'string' ? p.startTime : now.toISOString(),
    source: 'NWS',
  };
}

interface CacheEntry<T> { value: T; expires: number }
const gridCache = new Map<string, CacheEntry<string>>();
const hourlyCache = new Map<string, CacheEntry<unknown>>();

function cacheGet<T>(map: Map<string, CacheEntry<T>>, key: string, now: number): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (hit.expires <= now) { map.delete(key); return undefined; }
  return hit.value;
}

function cacheSet<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttl: number, now: number) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { value, expires: now + ttl });
}

export interface WeatherOptions {
  userAgent?: string;
  /** Injected in tests. */
  fetcher?: typeof fetch;
  now?: Date;
}

async function getJson(url: string, fetcher: typeof fetch, userAgent: string): Promise<unknown | null> {
  try {
    const res = await fetcher(url, {
      headers: { 'User-Agent': userAgent, Accept: 'application/geo+json' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Only ever follow a forecast URL that points back at the NWS API. */
function isNwsUrl(v: unknown): v is string {
  return typeof v === 'string' && v.startsWith(`${NWS}/gridpoints/`);
}

/** Weather for a point, or null (outside US coverage, upstream down, bad
 *  input). Coordinates are rounded to ~1 km before anything is requested. */
export async function fetchWeather(lat: number, lng: number, opts: WeatherOptions = {}): Promise<WeatherNow | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const fetcher = opts.fetcher ?? fetch;
  const userAgent = opts.userAgent || DEFAULT_WEATHER_USER_AGENT;
  const now = opts.now ?? new Date();
  const t = now.getTime();
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;

  let hourly = cacheGet(hourlyCache, key, t);
  if (hourly === undefined) {
    let hourlyUrl = cacheGet(gridCache, key, t);
    if (!hourlyUrl) {
      const point = await getJson(`${NWS}/points/${key}`, fetcher, userAgent);
      const url = (point as { properties?: { forecastHourly?: unknown } } | null)?.properties?.forecastHourly;
      if (!isNwsUrl(url)) return null;
      hourlyUrl = url;
      cacheSet(gridCache, key, hourlyUrl, GRID_TTL_MS, t);
    }
    hourly = await getJson(hourlyUrl, fetcher, userAgent);
    if (!hourly) return null;
    cacheSet(hourlyCache, key, hourly, WEATHER_TTL_MS, t);
  }
  return parseHourly(hourly, now);
}

/** Test hook: drop everything cached in this isolate. */
export function clearWeatherCache() {
  gridCache.clear();
  hourlyCache.clear();
}
