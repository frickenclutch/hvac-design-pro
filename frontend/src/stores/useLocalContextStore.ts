// Local context — "which of the tenant's stores am I at, and what's the weather
// there". Feeds the tagline line under the brand name and the weather orb.
//
// The SERVER resolves it (workers/src/routes/locations.ts): the member's own
// pick when they have made one, else the store nearest the network's location.
// This store keeps the last answer per org + user in localStorage
// (`hvac_localctx_<orgId>_<userId>`) so the line and the orb are right on the
// first frame after a reload, and refetches at most every 15 minutes.
//
// The member's coordinates never leave the device: in "this device's location"
// mode the nearest store is worked out HERE, against the tenant's store list,
// and only that store's id is sent.
//
// Decoration only. Every failure keeps the last-good answer and stays silent.

import { create } from 'zustand';
import { api } from '../lib/api';
import { useAuthStore } from '../features/auth/store/useAuthStore';
import { usePreferencesStore } from './usePreferencesStore';
import { getUserLocation } from '../features/retailer/utils/geolocation';
import {
  coerceLocalContext,
  coerceLocations,
  coerceSubdivisions,
  defaultLocations,
  nearestStore,
  REFRESH_MS,
  STALE_MS,
  type LocalContext,
  type OrgLocations,
  type StoreSubdivision,
} from '../lib/storeLocations';

const cacheKey = (orgId: string, userId: string) => `hvac_localctx_${orgId}_${userId}`;

function ids(): { orgId: string; userId: string } | null {
  const { organisation, user } = useAuthStore.getState();
  return organisation?.id && user?.id ? { orgId: organisation.id, userId: user.id } : null;
}

/** Weather that has outlived its usefulness is dropped rather than shown as
 *  current; the store match is kept (a branch does not go stale). */
function dropStaleWeather(ctx: LocalContext | null, now: number): LocalContext | null {
  if (!ctx || !ctx.weather) return ctx;
  return now - ctx.fetchedAt > STALE_MS ? { ...ctx, weather: null } : ctx;
}

function loadCache(): LocalContext | null {
  const who = ids();
  if (!who) return null;
  try {
    const raw = localStorage.getItem(cacheKey(who.orgId, who.userId));
    return raw ? dropStaleWeather(coerceLocalContext(JSON.parse(raw), 0), Date.now()) : null;
  } catch {
    return null;
  }
}

function saveCache(ctx: LocalContext) {
  const who = ids();
  if (!who) return;
  try { localStorage.setItem(cacheKey(who.orgId, who.userId), JSON.stringify(ctx)); } catch { /* quota — degrade silently */ }
}

interface LocalContextStore {
  context: LocalContext | null;
  /** The tenant's store list — loaded on demand (picker, editor, precise mode). */
  locations: OrgLocations;
  locationsLoaded: boolean;
  canEdit: boolean;
  /** The tenant's subdivisions, for whoever can edit the list. */
  subdivisions: StoreSubdivision[];
  /** When this organisation is a subdivision: the parent that owns the list. */
  managedBy: string | null;
  /** Why "this device's location" could not be used, when it could not. */
  preciseError: string | null;
  refreshing: boolean;
  /** Re-resolve store + weather. No-op while the last answer is fresh, unless forced. */
  refresh: (force?: boolean) => Promise<void>;
  loadLocations: () => Promise<void>;
  /** Adopt a store list the server just returned from a write. */
  adoptLocations: (locations: OrgLocations) => void;
}

let inFlight: Promise<void> | null = null;
/** The last attempt did not reach the server — try again at the next
 *  heartbeat instead of waiting out the 15 minutes. */
let retry = false;
let locationsInFlight: Promise<void> | null = null;

export const useLocalContextStore = create<LocalContextStore>((set, get) => ({
  context: loadCache(),
  locations: defaultLocations(),
  locationsLoaded: false,
  canEdit: false,
  subdivisions: [],
  managedBy: null,
  preciseError: null,
  refreshing: false,

  refresh: async (force = false) => {
    if (inFlight) return inFlight;
    const who = ids();
    if (!who) return;
    const current = get().context;
    if (!force && !retry && current && Date.now() - current.fetchedAt < REFRESH_MS) return;

    inFlight = (async () => {
      set({ refreshing: true });
      try {
        const prefs = usePreferencesStore.getState();
        let storeId: string | null = null;
        let auto = true;
        let preciseError: string | null = null;

        if (prefs.storeMode === 'picked') {
          storeId = prefs.storePickId;
        } else if (prefs.storeMode === 'precise') {
          try {
            if (!get().locationsLoaded) await get().loadLocations();
            const here = await getUserLocation(8000);
            // The device's own answer stands, even when it is "no store near
            // here" — don't let the network's coarser guess override it.
            storeId = nearestStore(get().locations.stores, here)?.id ?? null;
            auto = false;
          } catch (e) {
            preciseError = e instanceof Error ? e.message : 'Location is unavailable.';
          }
        }

        const raw = await api.getLocalContext({ storeId, auto, weather: prefs.weatherOrb });
        retry = raw === undefined;
        const now = ids();
        // The org / user may have changed (logout, impersonation) in flight.
        if (!now || now.orgId !== who.orgId || now.userId !== who.userId) return;
        const next = raw === undefined ? null : coerceLocalContext(raw, Date.now());
        if (next) {
          saveCache(next);
          set({ context: next, preciseError });
        } else {
          // Unreachable: keep the last-good answer, minus weather gone stale.
          set({ context: dropStaleWeather(get().context, Date.now()), preciseError });
        }
      } finally {
        inFlight = null;
        set({ refreshing: false });
      }
    })();
    return inFlight;
  },

  loadLocations: async () => {
    if (locationsInFlight) return locationsInFlight;
    const who = ids();
    if (!who) return;
    locationsInFlight = (async () => {
      try {
        const res = await api.getLocations();
        if (ids()?.orgId !== who.orgId) return;
        set({
          locations: coerceLocations(res.locations),
          canEdit: res.canEdit,
          subdivisions: coerceSubdivisions(res.subdivisions),
          managedBy: typeof res.managedBy === 'string' && res.managedBy.trim() ? res.managedBy.trim() : null,
          locationsLoaded: true,
        });
      } catch {
        /* keep whatever list is already loaded */
      } finally {
        locationsInFlight = null;
      }
    })();
    return locationsInFlight;
  },

  adoptLocations: (incoming) => {
    set({ locations: coerceLocations(incoming), locationsLoaded: true });
    void get().refresh(true);
  },
}));

// Follow the org + user: login, logout, and L0 impersonation all change them.
let lastWho = JSON.stringify(ids());
useAuthStore.subscribe(() => {
  const who = JSON.stringify(ids());
  if (who === lastWho) return;
  lastWho = who;
  inFlight = null;
  retry = false;
  locationsInFlight = null;
  useLocalContextStore.setState({
    context: loadCache(),
    locations: defaultLocations(),
    locationsLoaded: false,
    canEdit: false,
    subdivisions: [],
    managedBy: null,
    preciseError: null,
  });
  if (ids()) void useLocalContextStore.getState().refresh(true);
});

// Follow the member's own choices: switching the orb on, or changing how their
// store is chosen, takes effect at once rather than at the next refresh.
let lastChoice = '';
const choiceOf = (p: { weatherOrb: boolean; storeMode: string; storePickId: string | null }) =>
  `${p.weatherOrb}|${p.storeMode}|${p.storePickId ?? ''}`;
lastChoice = choiceOf(usePreferencesStore.getState());
usePreferencesStore.subscribe((prefs) => {
  const choice = choiceOf(prefs);
  if (choice === lastChoice) return;
  lastChoice = choice;
  if (ids()) void useLocalContextStore.getState().refresh(true);
});
