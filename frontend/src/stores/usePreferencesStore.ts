import { create } from 'zustand';
import { tenantAccentRgb } from '../lib/tenantTheme';
import { scopedKey } from '../utils/storage';

export type ThemeMode = 'dark' | 'midnight' | 'light';
export type UIDensity = 'compact' | 'comfortable' | 'spacious';
export type UnitSystem = 'imperial' | 'metric';
export type AccentColor = 'emerald' | 'sky' | 'violet' | 'amber' | 'rose';
/** Metallic finish for the Creation Portal + portal-styled surfaces (Settings).
 *  Each finish re-tints the brushed plate AND re-inks the engraved text so it
 *  stays legible to human and machine vision (contrast-picked per finish). */
export type MetalFinish = 'steel' | 'aluminum' | 'brass' | 'bronze' | 'galvanized' | 'copper' | 'cast-iron';
/** Manual J calculation engine selector.
 *  'legacy'   — production default, per-room aggregated math (`engines/manualJ.ts`).
 *  'manualJ8' — cert-grade Form J1 whole-house engine. Beta — opt-in. */
export type EngineVersion = 'legacy' | 'manualJ8';

export interface ToolboxPosition {
  x: number;   // px from left edge of viewport
  y: number;   // px from top edge of viewport
}

export interface PanelSizes {
  propertiesWidth: number;   // px — right-side property inspector
  propertiesScale: number;   // 0.7–1.25 scale factor for properties panel
  propertiesPos: ToolboxPosition | null; // null = docked right rail; set = free-floating island
  layersWidth: number;       // px — bottom-right layer manager
  layersScale: number;       // 0.7–1.25 scale factor for layers panel
  layersPos: ToolboxPosition | null;     // null = docked bottom-right; set = free-floating island
  toolboxScale: number;      // 0.75–1.25 scale factor for tool buttons
  toolboxPos: ToolboxPosition; // last floating position of the toolbox
  floorsPos: ToolboxPosition | null; // floors bar position — null = docked top-center
}

export const DEFAULT_PANEL_SIZES: PanelSizes = {
  propertiesWidth: 320,
  propertiesScale: 1,
  propertiesPos: null,
  layersWidth: 320,
  layersScale: 1,
  layersPos: null,
  toolboxScale: 1,
  toolboxPos: { x: 24, y: -1 },  // y=-1 signals "auto-center vertically"
  floorsPos: null,
};

export type StoreMode = 'auto' | 'precise' | 'picked';

export interface UserPreferences {
  theme: ThemeMode;
  density: UIDensity;
  units: UnitSystem;
  accent: AccentColor;
  /** Finish for the Creation Portal + portal-styled Settings surfaces. */
  metalFinish: MetalFinish;
  /** Mason's free-floating position (the assistant panel's top-left). `null` →
   *  docked at the default bottom-center spot; a set `{x,y}` → the user dragged
   *  him there (persisted so he stays put). "Reset position" in Settings clears
   *  it. Mirrors the CAD panels' `propertiesPos`/`layersPos` float pattern. */
  masonPos: ToolboxPosition | null;
  /** Titles of Settings sections the user has collapsed (persisted so the
   *  workbench stays how they left it). */
  settingsCollapsed: string[];
  /** Last-open Settings category id — re-entry lands where you left off. */
  settingsLastCategory: string;
  /** Custom Settings category order (category ids, top→bottom). null = the
   *  registry's default order. Set from the Settings rail's arrange mode.
   *  Mirrors the CAD toolbox's `toolboxOrder`. */
  settingsNavOrder: string[] | null;
  /** Settings categories hidden from the rail (ids). Still reachable via
   *  search and deep-links — hiding declutters the rail, it never disables a
   *  category. Mirrors the CAD toolbox's `toolboxHidden`. */
  settingsNavHidden: string[];

  // ── L0 Platform Admin panel (mirrors the Settings rail contract) ──────────
  /** Auto-refresh interval (ms) for the admin panel's live telemetry sections.
   *  0 = manual only. Persisted so the operator's console stays how they left
   *  it — same "my workbench" rule as the Settings prefs. */
  adminAutoRefreshMs: number;
  /** Custom admin category order (ids, top→bottom). null = registry default.
   *  Set from the admin rail's arrange mode. Mirrors `settingsNavOrder`. */
  adminNavOrder: string[] | null;
  /** Admin categories hidden from the rail (ids). Still search-reachable —
   *  hiding declutters, never disables. Mirrors `settingsNavHidden`. */
  adminNavHidden: string[];
  /** Last-open admin category id — re-entry lands where you left off. */
  adminLastCategory: string;

  // ── Team panel (mirrors the Settings rail contract) ───────────────────────
  /** Custom Team category order (ids, top→bottom). null = registry default.
   *  Set from the Team rail's arrange mode. Mirrors `settingsNavOrder`. */
  teamNavOrder: string[] | null;
  /** Team categories hidden from the rail (ids). Still search-reachable —
   *  hiding declutters, never disables. Mirrors `settingsNavHidden`. */
  teamNavHidden: string[];
  /** Last-open Team category id — re-entry lands where you left off. */
  teamLastCategory: string;

  // ── Permits queue (mirrors the Settings rail contract) ────────────────────
  /** Auto-refresh interval (ms) for the Permits queue's live submission list.
   *  0 = manual only. Persisted so the officer's console stays how they left
   *  it — same "my workbench" rule as the admin/settings prefs. Mirrors
   *  `adminAutoRefreshMs`. */
  permitsAutoRefreshMs: number;
  /** Custom Permits folder order (ids, top→bottom). null = registry default.
   *  Set from the Permits rail's arrange mode. Mirrors `settingsNavOrder`. */
  permitsNavOrder: string[] | null;
  /** Permits folders hidden from the rail (ids). Still search-reachable —
   *  hiding declutters, never disables. Mirrors `settingsNavHidden`. */
  permitsNavHidden: string[];
  /** Last-open Permits folder id — re-entry lands where you left off. */
  permitsLastCategory: string;

  sidebarCollapsed: boolean;
  /** Show the weather orb beside the brand mark. */
  weatherOrb: boolean;
  /** How "my store" is chosen for the tagline line and the weather:
   *  `auto` = the network's location (no prompt), `precise` = this device's
   *  location (browser permission), `picked` = the store in `storePickId`. */
  storeMode: StoreMode;
  /** The store the member picked as theirs (a tenant store-location id). */
  storePickId: string | null;
  gridSnap: boolean;
  gridSpacing: number;       // px per foot
  defaultCeilingHeight: number;
  defaultWallRValue: number;
  defaultWindowUValue: number;
  showTooltips: boolean;
  autosave: boolean;
  animationsEnabled: boolean;

  // CAD panel sizing
  panelSizes: PanelSizes;

  /** Custom toolbox tool order (rail ids, top→bottom). null = default
   *  grouped layout. Set from the toolbox's arrange mode. */
  toolboxOrder: string[] | null;
  /** Tools removed from the rail (still available in arrange mode's hidden
   *  tray, and via keyboard shortcuts — hiding declutters, never disables). */
  toolboxHidden: string[];

  // PDF & Print Customization
  pdfIncludeDrawing: boolean;
  pdfIncludeRoomSchedule: boolean;
  pdfIncludeOpeningSchedule: boolean;
  pdfIncludeLoadSummary: boolean;
  pdfIncludeNotes: boolean;
  pdfWatermarkText: string;
  pdfPageSize: 'letter' | 'a4' | 'tabloid';
  pdfOrientation: 'landscape' | 'portrait';

  // User avatar — a base64 data URL that represents this user throughout the
  // platform (avatar menu, sidebar, Creation Portal). Same storage contract as
  // the firm/PE stamps below: per-user scoped, quota-managed. Editable before
  // upload with the platform's own annotation tool (FeedbackAnnotator).
  avatarDataUrl: string;

  // Firm / Notary Stamps
  firmStampDataUrl: string;
  firmStampPosition: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  notaryStampDataUrl: string;

  // Professional Engineer (PE) attestation — drives the PE-stamp
  // attestation/signature page on combined reports. The attestation page
  // renders ONLY when peName + peSignatureDataUrl are both populated.
  peName: string;                 // e.g. "John A. Smith, PE"
  peLicenseNumber: string;        // e.g. "M-12345"
  peJurisdiction: string;         // e.g. "Maryland"
  peSignatureDataUrl: string;     // Base64 signature image (same upload pattern as firmStampDataUrl)

  // Calculation engine (Manual J)
  engineVersion: EngineVersion;
  /** When true, the calculator runs the Manual J 8 engine alongside legacy
   *  on every calc and logs `[engine drift]` to console. Display still
   *  uses `engineVersion`. Phase-1 telemetry; safe to leave on. */
  shadowRunManualJ8: boolean;
}

const STORAGE_KEY = 'hvac_preferences';
const MIGRATION_FLAG = 'hvac_preferences_migrated_v2';

const defaults: UserPreferences = {
  theme: 'midnight',
  density: 'comfortable',
  units: 'imperial',
  accent: 'emerald',
  metalFinish: 'steel',
  masonPos: null,
  settingsCollapsed: [],
  settingsLastCategory: '',
  settingsNavOrder: null,
  settingsNavHidden: [],
  adminAutoRefreshMs: 0,
  adminNavOrder: null,
  adminNavHidden: [],
  adminLastCategory: '',
  teamNavOrder: null,
  teamNavHidden: [],
  teamLastCategory: '',
  permitsAutoRefreshMs: 0,
  permitsNavOrder: null,
  permitsNavHidden: [],
  permitsLastCategory: '',
  sidebarCollapsed: false,
  weatherOrb: true,
  storeMode: 'auto',
  storePickId: null,
  gridSnap: true,
  gridSpacing: 40,
  defaultCeilingHeight: 9,
  defaultWallRValue: 13,
  defaultWindowUValue: 0.5,
  showTooltips: true,
  autosave: true,
  animationsEnabled: true,
  panelSizes: { ...DEFAULT_PANEL_SIZES },
  toolboxOrder: null,
  toolboxHidden: [],
  pdfIncludeDrawing: true,
  pdfIncludeRoomSchedule: true,
  pdfIncludeOpeningSchedule: true,
  pdfIncludeLoadSummary: true,
  pdfIncludeNotes: true,
  pdfWatermarkText: 'GENERATED BY HVAC DESIGNPRO',
  pdfPageSize: 'letter',
  pdfOrientation: 'landscape',
  avatarDataUrl: '',
  firmStampDataUrl: '',
  firmStampPosition: 'bottom-right',
  notaryStampDataUrl: '',
  peName: '',
  peLicenseNumber: '',
  peJurisdiction: '',
  peSignatureDataUrl: '',
  engineVersion: 'legacy',
  shadowRunManualJ8: true,
};

/** The canonical default preferences, exported so the Settings "non-default
 *  only" filter can compare each live pref against its shipped default. */
export { defaults as preferenceDefaults };

/** Device-level hint: the theme last painted on this machine. Not user data —
 *  it only lets the pre-paint script in index.html and the signed-out pages
 *  keep the look the last session used instead of flashing Midnight. */
const BOOT_THEME_KEY = 'hvac_boot_theme';
const THEMES: readonly ThemeMode[] = ['dark', 'midnight', 'light'];

function bootTheme(): ThemeMode | null {
  try {
    const t = localStorage.getItem(BOOT_THEME_KEY);
    return THEMES.includes(t as ThemeMode) ? (t as ThemeMode) : null;
  } catch {
    return null;
  }
}

/** Defaults for someone with nothing stored. A signed-out visitor keeps the
 *  device's last theme; a signed-in user with no saved preferences gets the
 *  shipped defaults. */
function fallbackPrefs(): UserPreferences {
  const guest = scopedKey(STORAGE_KEY) === STORAGE_KEY;
  const hint = guest ? bootTheme() : null;
  return hint ? { ...defaults, theme: hint } : defaults;
}

function load(): UserPreferences {
  migrateUnscopedOrphan();
  try {
    const raw = localStorage.getItem(scopedKey(STORAGE_KEY));
    if (!raw) return fallbackPrefs();
    const parsed = JSON.parse(raw);
    // Deep-merge panelSizes so new fields (e.g. toolboxPos) get defaults
    const panelSizes = { ...DEFAULT_PANEL_SIZES, ...(parsed.panelSizes ?? {}) };
    return { ...defaults, ...parsed, panelSizes };
  } catch {
    return defaults;
  }
}

/**
 * One-shot recovery for orphan unscoped `hvac_preferences` keys created
 * during the boot-window race (architecturally fixed in storage.ts via
 * synchronous session-user seed). On real-user machines an orphan can
 * already exist — most painfully a multi-megabyte one carrying stamp
 * data URLs uploaded during the race window — so this sweep merges what
 * it can rescue and frees the quota.
 *
 * Behaviour:
 *  - Guest (scopedKey returns the bare base key) → no-op; nothing to
 *    rescue and no flag namespace to mark.
 *  - Already migrated (per-user flag set) → no-op.
 *  - Orphan absent → just set the flag.
 *  - Orphan present, scoped absent → promote orphan to scoped key.
 *  - Both present → preserve scoped, but rescue stamp data URLs from
 *    the orphan into scoped only when scoped lacks them.
 *  - Always remove the orphan after processing.
 *
 * Bounded to a single run per user via `hvac_preferences_migrated_v2`.
 */
function migrateUnscopedOrphan(): void {
  try {
    const scoped = scopedKey(STORAGE_KEY);
    if (scoped === STORAGE_KEY) return; // guest — nothing to migrate

    const flagKey = scopedKey(MIGRATION_FLAG);
    if (localStorage.getItem(flagKey) === '1') return;

    const orphanRaw = localStorage.getItem(STORAGE_KEY);
    if (orphanRaw === null) {
      localStorage.setItem(flagKey, '1');
      return;
    }

    const scopedRaw = localStorage.getItem(scoped);
    if (scopedRaw === null) {
      // No scoped value yet — promote orphan as-is.
      try {
        localStorage.setItem(scoped, orphanRaw);
      } catch {
        // Quota — falling through to remove the orphan still frees space;
        // the user keeps in-memory defaults, which the next persist will
        // re-seed minus the heavy stamp blobs.
      }
    } else {
      // Both exist — preserve scoped, rescue stamps when missing.
      try {
        const orphan = JSON.parse(orphanRaw);
        const scopedObj = JSON.parse(scopedRaw);
        let changed = false;
        if (!scopedObj.firmStampDataUrl && orphan.firmStampDataUrl) {
          scopedObj.firmStampDataUrl = orphan.firmStampDataUrl;
          changed = true;
        }
        if (!scopedObj.notaryStampDataUrl && orphan.notaryStampDataUrl) {
          scopedObj.notaryStampDataUrl = orphan.notaryStampDataUrl;
          changed = true;
        }
        if (!scopedObj.peSignatureDataUrl && orphan.peSignatureDataUrl) {
          scopedObj.peSignatureDataUrl = orphan.peSignatureDataUrl;
          changed = true;
        }
        if (changed) {
          try {
            localStorage.setItem(scoped, JSON.stringify(scopedObj));
          } catch {
            // Merged blob exceeds quota — leave scoped untouched.
            // Removing the orphan below still frees the bulk of the space.
          }
        }
      } catch { /* corrupt orphan — drop it via removal below */ }
    }

    localStorage.removeItem(STORAGE_KEY);
    localStorage.setItem(flagKey, '1');
  } catch {
    // Best-effort migration — never block boot. If localStorage is
    // unavailable or throws, the boot-time seed in storage.ts still
    // routes future reads/writes correctly.
  }
}

function persist(prefs: UserPreferences) {
  // Apply theme regardless of persistence outcome — the in-memory state must
  // always reflect what the user just clicked, even if writing to localStorage
  // fails (e.g. quota exceeded from stamp data URLs).
  applyTheme(prefs);
  try {
    localStorage.setItem(scopedKey(STORAGE_KEY), JSON.stringify(prefs));
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22)) {
      // Retry without the heaviest fields (stamp data URLs are typically 1-3 MB
      // each as base64). User keeps the in-memory toggle they just made; the
      // stamps are dropped from persistence so future clicks don't re-throw.
      try {
        const slim: UserPreferences = { ...prefs, avatarDataUrl: '', firmStampDataUrl: '', notaryStampDataUrl: '', peSignatureDataUrl: '' };
        localStorage.setItem(scopedKey(STORAGE_KEY), JSON.stringify(slim));
        // eslint-disable-next-line no-console
        console.warn('[preferences] localStorage quota exceeded — dropped stamp images from persisted prefs.');
      } catch {
        // eslint-disable-next-line no-console
        console.warn('[preferences] localStorage quota exceeded and slim retry failed — preferences will not persist this session.');
      }
    } else {
      // eslint-disable-next-line no-console
      console.warn('[preferences] failed to persist:', err);
    }
  }
}

function applyTheme(prefs: UserPreferences) {
  const root = document.documentElement;

  // Accent color CSS vars
  const accents: Record<AccentColor, string> = {
    emerald: '16 185 129',
    sky: '14 165 233',
    violet: '139 92 246',
    amber: '245 158 11',
    rose: '244 63 94',
  };
  // A tenant brand colour, when one is applied, outranks the personal accent
  // (see lib/tenantTheme.ts) — the member keeps theme mode, density, a11y.
  root.style.setProperty('--accent-rgb', tenantAccentRgb() ?? accents[prefs.accent]);

  // Density
  const densityScale: Record<UIDensity, string> = {
    compact: '0.85',
    comfortable: '1',
    spacious: '1.15',
  };
  root.style.setProperty('--density-scale', densityScale[prefs.density]);

  // Theme class
  const theme: ThemeMode = THEMES.includes(prefs.theme) ? prefs.theme : defaults.theme;
  root.classList.remove('theme-dark', 'theme-midnight', 'theme-light');
  root.classList.add(`theme-${theme}`);

  // Browser / PWA chrome follows the page colour of the active theme (the
  // static value in index.html is only the pre-boot default).
  // On a CAD route <body> is a dark island even in Light, so the chrome follows
  // the island, not the theme. (The boot hint below always stores the theme.)
  const island = document.body?.classList.contains('theme-scope-dark');
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', island ? THEME_PAGE_COLOR.midnight : THEME_PAGE_COLOR[theme]);
  try { localStorage.setItem(BOOT_THEME_KEY, theme); } catch { /* quota — degrade silently */ }

  // Metal finish — drives the portal-plate tint + engraved-ink CSS variables
  // (see index.css [data-metal="…"]). Text ink is contrast-picked per finish.
  root.dataset.metal = prefs.metalFinish ?? 'steel';

  // Animations
  if (!prefs.animationsEnabled) {
    root.classList.add('reduce-motion');
  } else {
    root.classList.remove('reduce-motion');
  }
}

/** Page background per theme — mirrors --color-slate-950 in index.css. */
const THEME_PAGE_COLOR: Record<ThemeMode, string> = {
  midnight: '#020617',
  dark: '#17181b',
  light: '#f1f5f9',
};

interface PreferencesStore extends UserPreferences {
  update: (patch: Partial<UserPreferences>) => void;
  reset: () => void;
}

export const usePreferencesStore = create<PreferencesStore>((set) => {
  const initial = load();
  // Apply on first load
  setTimeout(() => applyTheme(initial), 0);

  return {
    ...initial,
    update: (patch) =>
      set((state) => {
        const next = { ...state, ...patch };
        persist(next);
        return next;
      }),
    reset: () =>
      set(() => {
        persist(defaults);
        return { ...defaults };
      }),
  };
});

/** Preferences are stored per user (`{userId}__hvac_preferences`) but this
 *  store is created once, at module load. Without a re-read, whoever signs in
 *  during the session keeps wearing the previous key's theme, density and
 *  accent until a hard reload. Called by the branding store's auth
 *  subscription whenever the signed-in user changes. Nothing is persisted. */
export function reloadPreferencesForCurrentUser() {
  const next = load();
  usePreferencesStore.setState(next);
  applyTheme(next);
}

/** Re-assert the current preferences on <html>. Called by the branding store
 *  after it applies or removes a tenant palette. */
export function reapplyTheme() {
  applyTheme(usePreferencesStore.getState());
}
