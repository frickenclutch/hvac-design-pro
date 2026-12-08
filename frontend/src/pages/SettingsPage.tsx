import { useRef, useState, useEffect, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { usePreferencesStore, preferenceDefaults, type ThemeMode, type UIDensity, type UnitSystem, type EngineVersion, type MetalFinish, type UserPreferences } from '../stores/usePreferencesStore';
import { Palette, Ruler, Grid3X3, Monitor, RotateCcw, Accessibility, FileText, Stamp, Upload, Trash2, Image, Building2, User, Save, BadgeCheck, ShieldCheck, Lock, Copy, Check, KeyRound, AlertCircle, Pencil, HardDrive, ChevronDown, ChevronUp, Search, X, ArrowUpDown, GripVertical, Minus, Plus, ListFilter, Tag, Webhook, Bell, MapPin, LocateFixed, Network } from 'lucide-react';
import { api, type PricingSourceRow } from '../lib/api';
import A11yPanel from '../components/accessibility/A11yPanel';
import TotpQr from '../components/TotpQr';
import FeedbackAnnotator from '../components/FeedbackAnnotator';
import cadPortalBlackhole from '../assets/brand/cad-portal-blackhole.png';
import { useAuthStore } from '../features/auth/store/useAuthStore';
import { useAccessPolicyStore } from '../stores/useAccessPolicyStore';
import { useNotificationStore, NOTIFICATION_KIND_META, resolveDelivery, type NotificationPolicy, type PolicyMode } from '../stores/useNotificationStore';
import { toast } from '../stores/useToastStore';
import { avatarUrl, downscaleImage } from '../utils/avatar';
import { useBrandingStore, orgLogoUrl, PLATFORM_NAME, useProductName } from '../stores/useBrandingStore';
import { buildPalette, normalizeHex, SHADES } from '../lib/tenantTheme';
import { LOGO_UPLOAD_TYPES, MAX_GIF_LOGO_BYTES } from '../lib/logoPixels';
import { useLogoSrc } from '../lib/useLogoSrc';
import { useNavLayoutStore } from '../stores/useNavLayoutStore';
import { useLocalContextStore } from '../stores/useLocalContextStore';
import { formatStoreLine, matchDirectoryPlace, type DirectoryPlace, type OrgLocations, type StoreLocation, type StoreSubdivision } from '../lib/storeLocations';
import { PREFERRED_RETAILERS } from '../features/retailer/data/retailers';
import { getUserLocation } from '../features/retailer/utils/geolocation';
import { effectiveRail, resolveSidebar, defaultNavLayout, NAV_LABEL_MAX, PINNED_NAV_ID, type ResolvedNavItem, type RailName, type RailMode } from '../lib/navLayout';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

export default function SettingsPage() {
  const { user, organisation, token } = useAuthStore();
  const settingsLastCategory = usePreferencesStore((s) => s.settingsLastCategory);
  // Personal arrangement, laid over the tenant's default for this rail (which
  // the tenant admin may also lock — see lib/navLayout.ts effectiveRail).
  const personalNavOrder = usePreferencesStore((s) => s.settingsNavOrder);
  const personalNavHidden = usePreferencesStore((s) => s.settingsNavHidden);
  const orgRail = useNavLayoutStore((s) => s.layout.rails.settings);
  const { order: navOrder, hidden: navHidden, locked: railLocked } = useMemo(
    () => effectiveRail(personalNavOrder, personalNavHidden, orgRail),
    [personalNavOrder, personalNavHidden, orgRail],
  );
  const updatePrefs = usePreferencesStore((s) => s.update);
  // Whole-prefs snapshot for the "changed only" filter — re-renders as the
  // user edits a setting so the filtered list stays live.
  const prefs = usePreferencesStore();

  // Registry → only categories with at least one section visible to this
  // viewer. This is the DEFAULT (registry) order.
  const baseCategories = useMemo(
    () => buildSettingsCategories({ user, organisation, token })
      .map((c) => ({ ...c, sections: c.sections.filter((s) => s.visible) }))
      .filter((c) => c.sections.length > 0),
    [user, organisation, token],
  );

  // Apply the user's custom order (Phase 3). Forward-compatible: any category
  // shipped since they last arranged appends in registry order — same rule as
  // the CAD toolbox rail.
  const categories = useMemo(() => {
    if (!navOrder) return baseCategories;
    const byId = new Map(baseCategories.map((c) => [c.id, c]));
    const known = navOrder.map((id) => byId.get(id)).filter((c): c is SettingsCategoryEntry => !!c);
    const missing = baseCategories.filter((c) => !navOrder.includes(c.id));
    return [...known, ...missing];
  }, [baseCategories, navOrder]);

  // The rail shows ordered categories minus the hidden set; search and
  // deep-links still reach hidden ones (hiding declutters, never disables).
  const railCategories = useMemo(
    () => categories.filter((c) => !navHidden.includes(c.id)),
    [categories, navHidden],
  );

  // Active category: URL hash → last-open pref → first visible.
  const [active, setActive] = useState<string>(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash.replace('#', '') : '';
    return hash || settingsLastCategory || '';
  });
  const [query, setQuery] = useState('');
  const [arrangeMode, setArrangeMode] = useState(false);
  const [changedOnly, setChangedOnly] = useState(false);

  // Active resolves against the full ordered set (so a deep-linked / last-open
  // category that's hidden from the rail still renders), but a fresh visit
  // falls back to the first VISIBLE category.
  const activeCat = categories.find((c) => c.id === active) ?? railCategories[0] ?? categories[0];
  useEffect(() => {
    if (activeCat && activeCat.id !== active) setActive(activeCat.id);
  }, [activeCat, active]);

  // Follow deep-links (Cmd+K jumps, back/forward). useLocation catches
  // react-router navigations (pushState) that a window 'hashchange' listener
  // would miss; fresh loads read the hash in the initial state above.
  const location = useLocation();
  useEffect(() => {
    const h = location.hash.replace('#', '');
    if (h) { setActive(h); setQuery(''); setChangedOnly(false); }
  }, [location.hash]);

  const selectCategory = (id: string) => {
    setActive(id);
    updatePrefs({ settingsLastCategory: id });
    if (typeof window !== 'undefined') window.history.replaceState(null, '', `#${id}`);
  };
  const pickCategory = (id: string) => { setQuery(''); setChangedOnly(false); selectCategory(id); };

  // ── Detail filters: live search (Phase 2) ∪ "non-default only" (Phase 3) ──
  // Both collapse the detail pane into one flat, category-grouped list over the
  // registry. Search reaches every viewer-visible category (including ones
  // hidden from the rail); "changed only" keeps pref-backed sections whose live
  // value differs from its shipped default.
  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const filterActive = searching || changedOnly;
  const filteredList = useMemo(() => {
    if (!filterActive) return [] as { category: SettingsCategoryEntry; section: SettingsSectionEntry }[];
    const out: { category: SettingsCategoryEntry; section: SettingsSectionEntry }[] = [];
    for (const c of categories) {
      for (const s of c.sections) {
        if (q && !`${s.title} ${s.keywords.join(' ')} ${c.title}`.toLowerCase().includes(q)) continue;
        if (changedOnly && !sectionChanged(s, prefs)) continue;
        out.push({ category: c, section: s });
      }
    }
    return out;
  }, [filterActive, q, changedOnly, categories, prefs]);

  const enterArrange = () => { setArrangeMode(true); setQuery(''); setChangedOnly(false); };

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto px-4 py-6 pt-8 pb-24 md:p-8 md:pt-12 md:pb-24">
        {/* Portal-reflected hero — stepping into Settings is stepping through
            the Creation Portal: the same black-hole emblem, brushed-steel
            plate, and engraved ink. */}
        <header className="mb-8">
          <div className="portal-plate theme-scope-dark portal-menu-emerge relative overflow-hidden rounded-2xl border border-slate-700/70 p-5 sm:p-6 flex items-center gap-4 sm:gap-5 shadow-[0_16px_50px_rgba(0,0,0,0.6)]">
            <span aria-hidden className="portal-menu-sheen absolute inset-0 pointer-events-none" />
            {/* Spinning black-hole emblem — the portal trigger, at rest */}
            <div className="portal-button-metallic relative w-16 h-16 rounded-2xl overflow-hidden flex items-center justify-center shrink-0">
              <span aria-hidden className="portal-ring-metallic absolute inset-[-50%]" />
              <span aria-hidden className="absolute inset-[2px] rounded-[14px] bg-slate-950/95" />
              <img src={cadPortalBlackhole} alt="" aria-hidden className="absolute inset-[2px] z-10 rounded-[14px] object-cover" />
            </div>
            <div className="relative z-10 min-w-0">
              <p className="metal-ink-soft text-[10px] font-mono font-bold uppercase tracking-[0.25em]">Creation Portal</p>
              <h2 className="metal-ink text-2xl sm:text-3xl font-extrabold leading-tight">Settings</h2>
              <p className="metal-ink-soft text-xs sm:text-sm font-semibold">Your workbench — you and your tenant, all in one place.</p>
            </div>
          </div>
        </header>

        <div className="flex flex-col md:flex-row gap-6">
          {/* Search + category rail — registry-driven; only categories with a
              section visible to this viewer appear. Horizontal-scroll rail on
              mobile, sticky vertical list on desktop. Phase 3 adds an arrange
              mode (reorder + hide) and a "changed only" filter. */}
          <nav className="md:w-56 md:shrink-0 md:sticky md:top-4 self-start w-full" aria-label="Settings categories">
            {!arrangeMode && (
              <div className="relative mb-2">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 pointer-events-none" />
                <input
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); if (e.target.value) setChangedOnly(false); }}
                  placeholder="Search settings…"
                  aria-label="Search settings"
                  className="w-full bg-slate-900/70 border border-slate-700/50 rounded-xl pl-9 pr-8 py-2.5 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 min-h-[44px]"
                />
                {query && (
                  <button onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-300">
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}

            {/* Rail toolbar — Arrange (reorder/hide) and Changed-only filter.
                Compact + muted so they stay out of the way of everyday use. */}
            <div className="flex items-center gap-1.5 mb-3">
              {railLocked && (
                <span className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500" title="Your organisation's admin has set this arrangement for everyone">
                  <Lock className="w-3.5 h-3.5" aria-hidden /> Set by your org
                </span>
              )}
              <button
                hidden={railLocked}
                onClick={() => (arrangeMode ? setArrangeMode(false) : enterArrange())}
                aria-pressed={arrangeMode}
                title={arrangeMode ? 'Done arranging' : 'Arrange categories — drag to reorder, hide what you don’t use'}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-colors min-h-[36px] ${arrangeMode ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800/50 border border-transparent'}`}
              >
                {arrangeMode ? <Check className="w-3.5 h-3.5" /> : <ArrowUpDown className="w-3.5 h-3.5" />}
                {arrangeMode ? 'Done' : 'Arrange'}
              </button>
              {!arrangeMode && (
                <button
                  onClick={() => { setChangedOnly((v) => !v); setQuery(''); }}
                  aria-pressed={changedOnly}
                  title="Show only preferences changed from their defaults"
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-colors min-h-[36px] ${changedOnly ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30' : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800/50 border border-transparent'}`}
                >
                  <ListFilter className="w-3.5 h-3.5" /> Changed
                </button>
              )}
            </div>

            {arrangeMode ? (
              <SettingsArrangeRail
                categories={categories}
                hidden={navHidden}
                defaultOrder={baseCategories.map((c) => c.id)}
                onChange={updatePrefs}
              />
            ) : (
              <SettingsRail categories={railCategories} active={filterActive ? '' : (activeCat?.id ?? '')} onSelect={pickCategory} />
            )}
          </nav>

          {/* Detail pane — while arranging, an instructional card; otherwise the
              filtered flat list (search / changed-only) or the active category's
              sections. Each keeps its collapsible card; #id anchors make sections
              deep-linkable. */}
          <div className="flex-1 min-w-0 space-y-6">
            {arrangeMode ? (
              <ArrangeHint />
            ) : filterActive ? (
              filteredList.length === 0 ? (
                <p className="text-sm text-slate-500 py-10 text-center">
                  {searching ? <>No settings match “{query}”.</> : 'No preferences differ from their defaults.'}
                </p>
              ) : (
                filteredList.map(({ category, section }) => (
                  <div key={section.id} id={section.id} className="scroll-mt-24">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-1.5 ml-1">{category.title}</p>
                    {section.node}
                  </div>
                ))
              )
            ) : (
              activeCat?.sections.map((s) => (
                <div key={s.id} id={s.id} className="scroll-mt-24">{s.node}</div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// SETTINGS REGISTRY — single source of truth for structure / nav / (later) search
// Each preference-only section is extracted into its own component (reads prefs
// itself) so the registry can render it; the standalone sections (Org, MFA, …)
// are referenced directly. See docs/SETTINGS_REORG_SPEC_2026-07-21.md.
// ══════════════════════════════════════════════════════════════════════════

function AppearanceSection() {
  const prefs = usePreferencesStore();
  return (
    <Section icon={<Palette className="w-5 h-5 text-violet-400" />} title="Appearance">
      <OptionGroup label="Theme">
        <ToggleRow
          options={[
            { value: 'midnight', label: 'Midnight' },
            { value: 'dark', label: 'Dark' },
            { value: 'light', label: 'Light' },
          ]}
          value={prefs.theme}
          onChange={(v) => prefs.update({ theme: v as ThemeMode })}
        />
      </OptionGroup>
      <OptionGroup label="UI Density">
        <ToggleRow
          options={[
            { value: 'compact', label: 'Compact' },
            { value: 'comfortable', label: 'Comfortable' },
            { value: 'spacious', label: 'Spacious' },
          ]}
          value={prefs.density}
          onChange={(v) => prefs.update({ density: v as UIDensity })}
        />
      </OptionGroup>
      <SwitchOption label="Animations" description="Smooth transitions and motion effects" checked={prefs.animationsEnabled} onChange={(v) => prefs.update({ animationsEnabled: v })} />
      <SwitchOption label="Tooltips" description="Show helpful tooltips on hover" checked={prefs.showTooltips} onChange={(v) => prefs.update({ showTooltips: v })} />
      <SwitchOption label="Weather orb" description="Current outdoor conditions and temperature beside the brand mark" checked={prefs.weatherOrb} onChange={(v) => prefs.update({ weatherOrb: v })} />
      <div className="pt-4 border-t border-slate-800/60">
        <MetalFinishPicker />
      </div>
    </Section>
  );
}

function UnitsSection() {
  const prefs = usePreferencesStore();
  return (
    <Section icon={<Ruler className="w-5 h-5 text-sky-400" />} title="Units & Defaults">
      <OptionGroup label="Unit System">
        <ToggleRow
          options={[
            { value: 'imperial', label: 'Imperial (ft, °F)' },
            { value: 'metric', label: 'Metric (m, °C)' },
          ]}
          value={prefs.units}
          onChange={(v) => prefs.update({ units: v as UnitSystem })}
        />
      </OptionGroup>
      <NumberOption label="Default Ceiling Height" suffix={prefs.units === 'imperial' ? 'ft' : 'm'} value={prefs.defaultCeilingHeight} onChange={(v) => prefs.update({ defaultCeilingHeight: v })} />
      <NumberOption label="Default Wall R-Value" value={prefs.defaultWallRValue} onChange={(v) => prefs.update({ defaultWallRValue: v })} />
      <NumberOption label="Default Window U-Value" value={prefs.defaultWindowUValue} onChange={(v) => prefs.update({ defaultWindowUValue: v })} step={0.1} />
    </Section>
  );
}

function CadWorkspaceSection() {
  const prefs = usePreferencesStore();
  return (
    <Section icon={<Grid3X3 className="w-5 h-5 text-emerald-400" />} title="CAD Workspace">
      <SwitchOption label="Grid Snap" description="Snap drawing endpoints to the grid" checked={prefs.gridSnap} onChange={(v) => prefs.update({ gridSnap: v })} />
      <NumberOption label="Grid Spacing" suffix="px/ft" value={prefs.gridSpacing} onChange={(v) => prefs.update({ gridSpacing: v })} />
      <SwitchOption label="Autosave" description="Automatically save your work periodically" checked={prefs.autosave} onChange={(v) => prefs.update({ autosave: v })} />
    </Section>
  );
}

function AccessibilitySection() {
  return (
    <Section icon={<Accessibility className="w-5 h-5 text-cyan-400" />} title="Accessibility">
      <A11yPanel />
    </Section>
  );
}

function PdfSection() {
  const prefs = usePreferencesStore();
  return (
    <Section icon={<FileText className="w-5 h-5 text-orange-400" />} title="PDF & Print Settings">
      <p className="text-xs text-slate-500 mb-4">Choose which sections to include when exporting PDF reports and blueprints.</p>
      <SwitchOption label="Floor Plan Drawing" description="Canvas plot on cover page" checked={prefs.pdfIncludeDrawing} onChange={(v) => prefs.update({ pdfIncludeDrawing: v })} />
      <SwitchOption label="Room & Wall Schedules" description="Room areas, wall lengths, R-values" checked={prefs.pdfIncludeRoomSchedule} onChange={(v) => prefs.update({ pdfIncludeRoomSchedule: v })} />
      <SwitchOption label="Opening & HVAC Schedules" description="Windows, doors, equipment tables" checked={prefs.pdfIncludeOpeningSchedule} onChange={(v) => prefs.update({ pdfIncludeOpeningSchedule: v })} />
      <SwitchOption label="Manual J Load Summary" description="Heating/cooling calculations (if available)" checked={prefs.pdfIncludeLoadSummary} onChange={(v) => prefs.update({ pdfIncludeLoadSummary: v })} />
      <SwitchOption label="Notes & Codes Page" description="Standard disclaimers and code references" checked={prefs.pdfIncludeNotes} onChange={(v) => prefs.update({ pdfIncludeNotes: v })} />
      <OptionGroup label="Page Size">
        <ToggleRow
          options={[
            { value: 'letter', label: 'Letter' },
            { value: 'a4', label: 'A4' },
            { value: 'tabloid', label: 'Tabloid' },
          ]}
          value={prefs.pdfPageSize}
          onChange={(v) => prefs.update({ pdfPageSize: v as 'letter' | 'a4' | 'tabloid' })}
        />
      </OptionGroup>
      <OptionGroup label="Orientation">
        <ToggleRow
          options={[
            { value: 'landscape', label: 'Landscape' },
            { value: 'portrait', label: 'Portrait' },
          ]}
          value={prefs.pdfOrientation}
          onChange={(v) => prefs.update({ pdfOrientation: v as 'landscape' | 'portrait' })}
        />
      </OptionGroup>
      <OptionGroup label="Watermark Text">
        <input
          type="text"
          value={prefs.pdfWatermarkText}
          onChange={(e) => prefs.update({ pdfWatermarkText: e.target.value })}
          placeholder="Custom watermark text"
          className="w-full bg-slate-800/60 border border-slate-700/50 rounded-xl px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
        />
      </OptionGroup>
    </Section>
  );
}

function BlueprintStampsSection() {
  const prefs = usePreferencesStore();
  return (
    <Section icon={<Stamp className="w-5 h-5 text-pink-400" />} title="Blueprint Stamps">
      <p className="text-xs text-slate-500 mb-4">Upload your firm's PE seal or notary stamp to automatically include on exported blueprints.</p>
      <StampUpload
        label="Firm / PE Seal"
        dataUrl={prefs.firmStampDataUrl}
        onUpload={(url) => prefs.update({ firmStampDataUrl: url })}
        onClear={() => prefs.update({ firmStampDataUrl: '' })}
      />
      {prefs.firmStampDataUrl && (
        <OptionGroup label="Stamp Position">
          <ToggleRow
            options={[
              { value: 'top-left', label: 'Top Left' },
              { value: 'top-right', label: 'Top Right' },
              { value: 'bottom-left', label: 'Bottom Left' },
              { value: 'bottom-right', label: 'Bottom Right' },
            ]}
            value={prefs.firmStampPosition}
            onChange={(v) => prefs.update({ firmStampPosition: v as 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' })}
          />
        </OptionGroup>
      )}
      <div className="my-3 border-t border-slate-800/40" />
      <StampUpload
        label="Notary Stamp"
        dataUrl={prefs.notaryStampDataUrl}
        onUpload={(url) => prefs.update({ notaryStampDataUrl: url })}
        onClear={() => prefs.update({ notaryStampDataUrl: '' })}
      />
    </Section>
  );
}

function PeStampSection() {
  const prefs = usePreferencesStore();
  return (
    <Section icon={<BadgeCheck className="w-5 h-5 text-amber-400" />} title="PE Stamp & Attestation">
      <p className="text-xs text-slate-500 mb-4">
        Configure your Professional Engineer credentials and signature for the PE-stamp attestation page on
        combined reports. The attestation page appears <span className="font-semibold text-slate-400">only</span> when
        both your name and a signature image are set — otherwise combined reports export exactly as before. These outputs
        remain a calculation aid requiring your independent professional review; you sign as the responsible engineer of record.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <ProfileInput label="Engineer Name" value={prefs.peName} onChange={(v) => prefs.update({ peName: v })} placeholder="John A. Smith, PE" />
        <ProfileInput label="PE License Number" value={prefs.peLicenseNumber} onChange={(v) => prefs.update({ peLicenseNumber: v })} placeholder="M-12345" />
        <ProfileInput label="Jurisdiction" value={prefs.peJurisdiction} onChange={(v) => prefs.update({ peJurisdiction: v })} placeholder="Maryland" />
      </div>
      <div className="my-3 border-t border-slate-800/40" />
      <StampUpload
        label="PE Signature Image"
        dataUrl={prefs.peSignatureDataUrl}
        onUpload={(url) => prefs.update({ peSignatureDataUrl: url })}
        onClear={() => prefs.update({ peSignatureDataUrl: '' })}
      />
      {prefs.peName && prefs.peLicenseNumber && prefs.peSignatureDataUrl ? (
        <div className="flex items-start gap-2 px-3 py-2 mt-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300">
          <BadgeCheck className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>Attestation page is active. Combined reports will include a signed PE attestation with a SHA-256 content hash for tamper-evidence.</span>
        </div>
      ) : (
        <div className="flex items-start gap-2 px-3 py-2 mt-3 rounded-lg bg-slate-800/40 border border-slate-700/40 text-xs text-slate-400">
          <BadgeCheck className="w-4 h-4 text-slate-500 flex-shrink-0 mt-0.5" />
          <span>Set an engineer name, PE license number, and a signature image to enable the attestation page. Until then, combined reports stay unchanged.</span>
        </div>
      )}
    </Section>
  );
}

function EngineSection() {
  const prefs = usePreferencesStore();
  return (
    <Section icon={<BadgeCheck className="w-5 h-5 text-amber-400" />} title="Calculation Engine (Beta)">
      <p className="text-xs text-slate-500 mb-4">
        Whole-house Manual J 8th Ed v2.50 engine — currently shadow-running alongside the legacy engine in production. Gated to platform admins while we collect drift telemetry from real projects. See <a href="/guide" className="text-amber-400 hover:underline">User Guide → Validated Manual J Engine</a> for the full rollout plan.
      </p>
      <OptionGroup label="Active Engine">
        <ToggleRow
          options={[
            { value: 'legacy', label: 'Legacy (per-room)' },
            { value: 'manualJ8', label: 'Cert-grade (whole-house)' },
          ]}
          value={prefs.engineVersion}
          onChange={(v) => prefs.update({ engineVersion: v as EngineVersion })}
        />
      </OptionGroup>
      <SwitchOption
        label="Shadow-run cert engine on every calc"
        description="Runs the cert-grade engine alongside legacy and logs [engine drift] to console. Off by default for non-admins; on for telemetry collection."
        checked={prefs.shadowRunManualJ8}
        onChange={(v) => prefs.update({ shadowRunManualJ8: v })}
      />
      {prefs.engineVersion === 'manualJ8' && (
        <div className="flex items-start gap-2 px-3 py-2 mt-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-300">
          <span className="font-bold uppercase tracking-wider text-[10px] flex-shrink-0">Heads up</span>
          <span>Cert-grade engine selected, but the display flip is not shipped: Manual J still shows, prints, stores and stamps legacy-engine results. This setting currently changes nothing a user sees.</span>
        </div>
      )}
    </Section>
  );
}

function SystemSection() {
  const product = useProductName();
  const prefs = usePreferencesStore();
  return (
    <Section icon={<Monitor className="w-5 h-5 text-amber-400" />} title="System">
      <div className="flex items-center justify-between py-3">
        <div>
          <p className="text-sm font-semibold text-white">App Version</p>
          <p className="text-xs text-slate-500">{product} PWA</p>
        </div>
        <span className="text-xs font-mono text-slate-400 bg-slate-800 px-3 py-1 rounded-lg">v1.0.0</span>
      </div>
      <div className="flex items-center justify-between py-3">
        <div>
          <p className="text-sm font-semibold text-white">Storage Used</p>
          <p className="text-xs text-slate-500">Projects, preferences, and cached assets</p>
        </div>
        <button
          onClick={() => { if (confirm('Clear all local data?')) { localStorage.clear(); location.reload(); } }}
          className="text-xs font-bold text-red-400 hover:text-red-300 transition-colors"
        >
          Clear Data
        </button>
      </div>
      <button
        onClick={prefs.reset}
        className="mt-4 w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-slate-800/50 border border-slate-700/30 text-slate-400 hover:text-white hover:border-slate-600 transition-all text-sm font-semibold"
      >
        <RotateCcw className="w-4 h-4" /> Reset All Preferences
      </button>
    </Section>
  );
}

export interface SettingsSectionEntry {
  id: string;
  title: string;
  icon: React.ReactNode;
  keywords: string[];
  visible: boolean;
  node: React.ReactNode;
  /** Preference keys this section owns — drives the "non-default only" filter.
   *  Omit for server- or localStorage-backed sections (Org profile, MFA,
   *  Access Policy, Authority, Synology backup, System): their state doesn't
   *  live in usePreferencesStore, so there's no default to diff against. */
  prefKeys?: (keyof UserPreferences)[];
}
export interface SettingsCategoryEntry {
  id: string;
  title: string;
  icon: React.ReactNode;
  sections: SettingsSectionEntry[];
}
interface RegistryCtx {
  user: ReturnType<typeof useAuthStore.getState>['user'];
  organisation: ReturnType<typeof useAuthStore.getState>['organisation'];
  token: string | null;
}

function buildSettingsCategories(ctx: RegistryCtx): SettingsCategoryEntry[] {
  const isAdmin = ctx.user?.role === 'admin';
  const isL0 = !!ctx.user?.isPlatformAdmin;
  return [
    { id: 'account', title: 'Account', icon: <User className="w-4 h-4" />, sections: [
      { id: 'user-profile', title: 'User Profile', icon: <User className="w-5 h-5 text-sky-400" />, keywords: ['name', 'avatar', 'photo', 'phone', 'email', 'profile'], visible: !!ctx.user, prefKeys: ['avatarDataUrl'], node: <UserProfileSection token={ctx.token} user={ctx.user} /> },
    ] },
    { id: 'security', title: 'Security', icon: <ShieldCheck className="w-4 h-4" />, sections: [
      { id: 'two-factor', title: 'Two-Factor Authentication', icon: <ShieldCheck className="w-5 h-5 text-emerald-400" />, keywords: ['2fa', 'totp', 'mfa', 'authenticator', 'otp', 'security', 'two factor'], visible: !!ctx.user, node: <MfaSection requiredForRole={isAdmin || isL0} /> },
      { id: 'access-policy', title: 'Access Policy', icon: <Lock className="w-5 h-5 text-amber-400" />, keywords: ['access', 'audit', 'version history', 'roles', 'permissions', 'policy'], visible: isAdmin || isL0, node: <AccessPolicySection /> },
    ] },
    { id: 'appearance', title: 'Appearance', icon: <Palette className="w-4 h-4" />, sections: [
      { id: 'appearance', title: 'Appearance', icon: <Palette className="w-5 h-5 text-violet-400" />, keywords: ['theme', 'dark', 'light', 'midnight', 'density', 'metal', 'finish', 'animation', 'tooltip', 'color', 'weather', 'orb', 'temperature'], visible: true, prefKeys: ['theme', 'density', 'animationsEnabled', 'showTooltips', 'metalFinish', 'weatherOrb'], node: <AppearanceSection /> },
    ] },
    { id: 'notifications', title: 'Notifications', icon: <Bell className="w-4 h-4" />, sections: [
      { id: 'notification-preferences', title: 'Notification Preferences', icon: <Bell className="w-5 h-5 text-cyan-400" />, keywords: ['notification', 'notifications', 'alerts', 'bell', 'mute', 'do not disturb', 'dnd', 'calc', 'permit', 'team', 'community', 'security', 'system'], visible: !!ctx.user, node: <NotificationPreferencesSection /> },
      { id: 'notification-policy', title: 'Organization Notification Policy', icon: <ShieldCheck className="w-5 h-5 text-amber-400" />, keywords: ['notification', 'policy', 'org', 'organization', 'admin', 'force', 'require', 'mandate', 'governance', 'alerts'], visible: isAdmin || isL0, node: <NotificationPolicySection /> },
    ] },
    { id: 'workspace', title: 'Workspace', icon: <Grid3X3 className="w-4 h-4" />, sections: [
      { id: 'units', title: 'Units & Defaults', icon: <Ruler className="w-5 h-5 text-sky-400" />, keywords: ['units', 'imperial', 'metric', 'ceiling', 'r-value', 'u-value', 'defaults'], visible: true, prefKeys: ['units', 'defaultCeilingHeight', 'defaultWallRValue', 'defaultWindowUValue'], node: <UnitsSection /> },
      { id: 'cad', title: 'CAD Workspace', icon: <Grid3X3 className="w-5 h-5 text-emerald-400" />, keywords: ['grid', 'snap', 'spacing', 'autosave', 'cad'], visible: true, prefKeys: ['gridSnap', 'gridSpacing', 'autosave'], node: <CadWorkspaceSection /> },
    ] },
    { id: 'accessibility', title: 'Accessibility', icon: <Accessibility className="w-4 h-4" />, sections: [
      { id: 'accessibility', title: 'Accessibility', icon: <Accessibility className="w-5 h-5 text-cyan-400" />, keywords: ['motion', 'contrast', 'focus', 'text size', 'font', 'neural', 'prosthetic', 'haptic', 'a11y'], visible: true, node: <AccessibilitySection /> },
    ] },
    { id: 'reports', title: 'Reports & Output', icon: <FileText className="w-4 h-4" />, sections: [
      { id: 'pdf', title: 'PDF & Print Settings', icon: <FileText className="w-5 h-5 text-orange-400" />, keywords: ['pdf', 'print', 'export', 'page size', 'orientation', 'watermark'], visible: true, prefKeys: ['pdfIncludeDrawing', 'pdfIncludeRoomSchedule', 'pdfIncludeOpeningSchedule', 'pdfIncludeLoadSummary', 'pdfIncludeNotes', 'pdfPageSize', 'pdfOrientation', 'pdfWatermarkText'], node: <PdfSection /> },
      { id: 'stamps', title: 'Blueprint Stamps', icon: <Stamp className="w-5 h-5 text-pink-400" />, keywords: ['stamp', 'seal', 'pe seal', 'notary', 'firm'], visible: true, prefKeys: ['firmStampDataUrl', 'firmStampPosition', 'notaryStampDataUrl'], node: <BlueprintStampsSection /> },
      { id: 'pe-stamp', title: 'PE Stamp & Attestation', icon: <BadgeCheck className="w-5 h-5 text-amber-400" />, keywords: ['pe', 'engineer', 'attestation', 'signature', 'license', 'jurisdiction'], visible: true, prefKeys: ['peName', 'peLicenseNumber', 'peJurisdiction', 'peSignatureDataUrl'], node: <PeStampSection /> },
    ] },
    { id: 'engine', title: 'Calculation Engine', icon: <BadgeCheck className="w-4 h-4" />, sections: [
      { id: 'engine', title: 'Calculation Engine (Beta)', icon: <BadgeCheck className="w-5 h-5 text-amber-400" />, keywords: ['engine', 'manual j', 'cert', 'shadow', 'legacy', 'calculation'], visible: isL0, prefKeys: ['engineVersion', 'shadowRunManualJ8'], node: <EngineSection /> },
    ] },
    { id: 'organization', title: 'Organization', icon: <Building2 className="w-4 h-4" />, sections: [
      { id: 'org-profile', title: 'Organisation Profile', icon: <Building2 className="w-5 h-5 text-emerald-400" />, keywords: ['organisation', 'organization', 'company', 'tenant', 'profile'], visible: true, node: <OrgProfileSection token={ctx.token} orgId={ctx.organisation?.id} /> },
      { id: 'tenant-branding', title: 'Tenant Branding', icon: <Palette className="w-5 h-5 text-emerald-400" />, keywords: ['brand', 'branding', 'logo', 'theme', 'color', 'colour', 'white label', 'white-label', 'tenant', 'company name', 'customize'], visible: isAdmin || isL0, node: <TenantBrandingSection orgId={ctx.organisation?.id} orgName={ctx.organisation?.name} orgSlug={ctx.organisation?.slug} /> },
      { id: 'store-locations', title: 'Store Locations', icon: <MapPin className="w-5 h-5 text-emerald-400" />, keywords: ['store', 'stores', 'location', 'locations', 'branch', 'branches', 'store number', 'tagline', 'weather', 'temperature', 'forecast', 'nearest', 'address', 'tenant'], visible: isAdmin || isL0, node: <StoreLocationsSection orgName={ctx.organisation?.name} /> },
      { id: 'navigation-layout', title: 'Navigation Layout', icon: <ArrowUpDown className="w-5 h-5 text-emerald-400" />, keywords: ['navigation', 'nav', 'layout', 'sidebar', 'menu', 'reorder', 'rename', 'hide', 'landing', 'home page', 'default', 'lock', 'customize', 'tenant'], visible: isAdmin || isL0, node: <NavigationLayoutSection orgName={ctx.organisation?.name} /> },
      { id: 'backup', title: 'Legacy Archive & Backup', icon: <HardDrive className="w-5 h-5 text-amber-400" />, keywords: ['backup', 'archive', 'synology', 'nas', 'webhook'], visible: isAdmin, node: <SynologyBackupSection orgId={ctx.organisation?.id} /> },
      { id: 'authority', title: 'Authority Profile', icon: <ShieldCheck className="w-5 h-5 text-amber-400" />, keywords: ['authority', 'permit', 'jurisdiction', 'inspector', 'reviewer'], visible: isAdmin, node: <AuthorityProfileSection /> },
    ] },
    { id: 'pricing', title: 'Pricing Engine', icon: <Tag className="w-4 h-4" />, sections: [
      { id: 'pricing-engine', title: 'Pricing Engine', icon: <Tag className="w-5 h-5 text-amber-400" />, keywords: ['pricing', 'price', 'cost', 'csv', 'webhook', 'api', 'supplier', 'distributor', 'estimate', 'integration', 'inventory', 'retailer', 'oracle'], visible: isAdmin, node: <PricingEngineSection /> },
    ] },
    { id: 'system', title: 'System', icon: <Monitor className="w-4 h-4" />, sections: [
      { id: 'system', title: 'System', icon: <Monitor className="w-5 h-5 text-amber-400" />, keywords: ['version', 'storage', 'clear data', 'reset', 'about', 'system'], visible: true, node: <SystemSection /> },
    ] },
  ];
}

function SettingsRail({ categories, active, onSelect }: { categories: SettingsCategoryEntry[]; active: string; onSelect: (id: string) => void }) {
  return (
    <div className="flex md:flex-col gap-1 overflow-x-auto md:overflow-visible pb-2 md:pb-0 -mx-1 px-1 md:mx-0 md:px-0">
      {categories.map((c) => {
        const isActive = c.id === active;
        return (
          <button
            key={c.id}
            onClick={() => onSelect(c.id)}
            aria-current={isActive ? 'page' : undefined}
            className={`shrink-0 md:w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-all min-h-[44px] whitespace-nowrap ${isActive ? 'bg-slate-800/80 text-white border border-slate-700/60 shadow-inner' : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent'}`}
          >
            <span className={isActive ? 'text-emerald-400' : 'text-slate-500'}>{c.icon}</span>
            {c.title}
          </button>
        );
      })}
    </div>
  );
}

// ── "Non-default only" filter (Phase 3) ─────────────────────────────────────
// A section surfaces under the filter when any preference it owns differs from
// its shipped default. Primitives compare by value; the rare object/array pref
// falls back to a structural compare.
function prefDiffers(key: keyof UserPreferences, prefs: UserPreferences): boolean {
  const a = prefs[key];
  const b = preferenceDefaults[key];
  if (a !== null && typeof a === 'object') return JSON.stringify(a) !== JSON.stringify(b);
  return a !== b;
}
function sectionChanged(section: SettingsSectionEntry, prefs: UserPreferences): boolean {
  return !!section.prefKeys?.some((k) => prefDiffers(k, prefs));
}

// ── Arrange mode (Phase 3) ───────────────────────────────────────────────────
// Reorder + hide categories, mirroring the CAD toolbox's arrange mode
// (prefs.toolboxOrder / toolboxHidden). Rows become draggable; the − button
// sends a category to the hidden tray; hidden categories stay reachable from
// search and the Cmd+K palette. Reset restores the registry's default order and
// the full set. Vertical drag math works on both the desktop rail and the
// full-width mobile rail (both render this list as a column).
function SettingsArrangeRail({ categories, hidden, defaultOrder, onChange }: {
  categories: SettingsCategoryEntry[];   // full viewer-visible set, current order
  hidden: string[];
  defaultOrder: string[];                // registry order of viewer-visible ids
  onChange: (patch: Partial<UserPreferences>) => void;
}) {
  const meta = new Map(categories.map((c) => [c.id, c]));
  const ids = categories.map((c) => c.id);
  const visibleIds = ids.filter((id) => !hidden.includes(id));
  const hiddenIds = ids.filter((id) => hidden.includes(id));

  const [dragId, setDragId] = useState<string | null>(null);
  const [liveOrder, setLiveOrder] = useState<string[] | null>(null);
  const liveOrderRef = useRef<string[] | null>(null);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const dragInfo = useRef<{ id: string; startY: number; startIndex: number; rowH: number; order: string[] } | null>(null);

  const renderIds = liveOrder ?? visibleIds;

  const commit = (finalVisible: string[]) => {
    // Persist the reordered VISIBLE ids, keeping hidden ids after them so an
    // unhide later drops the category back at a sensible spot. Matching the
    // registry order exactly reverts to null (default order, no divergence).
    const full = [...finalVisible, ...hiddenIds];
    const isDefault = full.length === defaultOrder.length && full.every((x, i) => x === defaultOrder[i]);
    onChange({ settingsNavOrder: isDefault ? null : full });
  };

  const onDragStart = (e: React.PointerEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    const order = [...renderIds];
    const el = itemRefs.current[id];
    const rowH = Math.max(20, el ? el.getBoundingClientRect().height + 4 : 48);
    dragInfo.current = { id, startY: e.clientY, startIndex: order.indexOf(id), rowH, order };
    setDragId(id);
    liveOrderRef.current = order;
    setLiveOrder(order);

    const onMove = (me: PointerEvent) => {
      const d = dragInfo.current;
      if (!d) return;
      const delta = Math.round((me.clientY - d.startY) / d.rowH);
      const target = Math.max(0, Math.min(d.order.length - 1, d.startIndex + delta));
      const next = d.order.filter((x) => x !== d.id);
      next.splice(target, 0, d.id);
      liveOrderRef.current = next;
      setLiveOrder(next);
    };
    const onUp = () => {
      const d = dragInfo.current;
      dragInfo.current = null;
      const final = liveOrderRef.current ?? (d ? d.order : null);
      setDragId(null);
      setLiveOrder(null);
      liveOrderRef.current = null;
      if (final) commit(final);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const hideCat = (id: string) => onChange({ settingsNavHidden: [...hidden.filter((h) => h !== id), id] });
  const restoreCat = (id: string) => onChange({ settingsNavHidden: hidden.filter((h) => h !== id) });
  const reset = () => onChange({ settingsNavOrder: null, settingsNavHidden: [] });

  return (
    <div className="flex flex-col gap-1">
      {renderIds.map((id) => {
        const c = meta.get(id);
        if (!c) return null;
        return (
          <div
            key={id}
            ref={(el) => { itemRefs.current[id] = el; }}
            onPointerDown={(e) => onDragStart(e, id)}
            className={`relative flex items-center gap-2 px-2.5 py-2.5 rounded-xl text-sm font-semibold cursor-grab active:cursor-grabbing transition-shadow min-h-[44px] ${dragId === id ? 'ring-2 ring-emerald-400/70 bg-slate-800/80 z-10' : 'ring-1 ring-slate-700/60 hover:ring-slate-500/70 bg-slate-900/40'}`}
          >
            <GripVertical className="w-3.5 h-3.5 text-slate-600 shrink-0" />
            <span className="text-slate-500 shrink-0">{c.icon}</span>
            <span className="text-slate-200 truncate">{c.title}</span>
            <button
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); hideCat(id); }}
              title={`Hide ${c.title} from the rail`}
              aria-label={`Hide ${c.title} from the rail`}
              className="ml-auto shrink-0 w-6 h-6 rounded-full bg-slate-800 border border-slate-600 text-slate-400 hover:text-red-300 hover:border-red-400/70 flex items-center justify-center transition-colors"
            >
              <Minus className="w-3 h-3" />
            </button>
          </div>
        );
      })}

      {hiddenIds.length > 0 && (
        <>
          <div className="mt-2 mb-0.5 px-1 text-[9px] font-mono font-bold uppercase tracking-widest text-slate-500 select-none">Hidden</div>
          {hiddenIds.map((id) => {
            const c = meta.get(id);
            if (!c) return null;
            return (
              <div key={id} className="relative flex items-center gap-2 px-2.5 py-2 rounded-xl ring-1 ring-slate-800/80 bg-slate-900/30 opacity-60 hover:opacity-90 transition-opacity min-h-[40px]">
                <span className="text-slate-600 shrink-0">{c.icon}</span>
                <span className="text-slate-400 truncate text-sm">{c.title}</span>
                <button
                  onClick={() => restoreCat(id)}
                  title={`Show ${c.title} in the rail`}
                  aria-label={`Show ${c.title} in the rail`}
                  className="ml-auto shrink-0 w-6 h-6 rounded-full bg-slate-800 border border-slate-600 text-slate-400 hover:text-emerald-300 hover:border-emerald-400/70 flex items-center justify-center transition-colors"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </>
      )}

      <button
        onClick={reset}
        title="Reset to the default order with every category shown"
        className="mt-2 flex items-center justify-center gap-1.5 py-2 rounded-lg text-[11px] font-bold uppercase tracking-wider text-slate-500 hover:text-amber-300 hover:bg-slate-800/60 transition-colors min-h-[36px]"
      >
        <RotateCcw className="w-3.5 h-3.5" /> Reset order
      </button>
    </div>
  );
}

function ArrangeHint() {
  return (
    <div className="rounded-2xl border border-slate-700/60 bg-slate-900/40 p-6 text-sm text-slate-400 leading-relaxed">
      <div className="flex items-center gap-2 mb-2 text-slate-200 font-semibold">
        <ArrowUpDown className="w-4 h-4 text-emerald-400" /> Arranging categories
      </div>
      <p>
        Drag the rows on the left to reorder your Settings categories. Use the
        <span className="inline-flex items-center justify-center align-middle mx-1 w-4 h-4 rounded-full bg-slate-800 border border-slate-600"><Minus className="w-2.5 h-2.5" /></span>
        on a row to hide a category from the rail — it stays reachable from search and the ⌘K palette.
        Click <span className="text-emerald-300 font-semibold">Done</span> when you're finished; your layout saves automatically to this workbench.
      </p>
    </div>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  const collapsed = usePreferencesStore(s => s.settingsCollapsed);
  const update = usePreferencesStore(s => s.update);
  const isOpen = !collapsed.includes(title);
  const toggle = () => {
    const set = new Set(collapsed);
    if (set.has(title)) set.delete(title); else set.add(title);
    update({ settingsCollapsed: [...set] });
  };

  return (
    <section className="rounded-2xl border border-slate-700/60 overflow-hidden shadow-[0_10px_36px_rgba(0,0,0,0.45)]">
      {/* Machined header strip — the same brushed-steel plate, sheen, enamel
          icon chip, and engraved ink as the Creation Portal menu. Doubles as
          the collapse toggle; the ink follows the selected metal finish. */}
      <button
        type="button"
        onClick={toggle}
        aria-expanded={isOpen}
        className="portal-plate theme-scope-dark relative w-full px-5 py-3.5 flex items-center gap-3 text-left"
      >
        <span aria-hidden className="portal-menu-sheen absolute inset-0 pointer-events-none" />
        <span className="relative z-10 w-9 h-9 rounded-xl bg-slate-900 border-2 border-slate-950/60 flex items-center justify-center shrink-0 shadow-[inset_0_1px_2px_rgba(255,255,255,0.3),0_2px_5px_rgba(0,0,0,0.5)]">
          {icon}
        </span>
        <h3 className="metal-ink relative z-10 text-sm font-bold uppercase tracking-widest">{title}</h3>
        <ChevronDown className={`metal-ink relative z-10 ml-auto w-4 h-4 shrink-0 transition-transform ${isOpen ? '' : '-rotate-90'}`} />
      </button>
      {/* Dark body keeps the form controls legible below the metal header. */}
      {isOpen && (
        <div className="bg-slate-900/60 backdrop-blur-xl p-6 space-y-5 border-t border-slate-950/50">{children}</div>
      )}
    </section>
  );
}

// ── MFA (TOTP) management ─────────────────────────────────────────────────────
// The authed enrollment/management surface for the SESSION user's OWN factor.
// All calls go through api.mfa* (Bearer + 401-refresh handled by lib/api.ts).
// Disabled → "Enable" → show secret + otpauth URI + 6-digit verify → show backup
// codes once → enabled. Enabled → status + "Disable" (prompts for a current
// TOTP/backup code).
type MfaPhase = 'idle' | 'enrolling' | 'backup' | 'disabling';

function MfaSection({ requiredForRole }: { requiredForRole: boolean }) {
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [backupRemaining, setBackupRemaining] = useState(0);
  const [phase, setPhase] = useState<MfaPhase>('idle');
  const [secret, setSecret] = useState('');
  const [otpauthUri, setOtpauthUri] = useState('');
  const [code, setCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<'secret' | 'backup' | null>(null);

  const refresh = async () => {
    try {
      const s = await api.mfaStatus();
      setEnabled(s.enabled);
      setBackupRemaining(s.backupCodesRemaining);
    } catch { /* toast already shown by api client */ }
    finally { setLoading(false); }
  };

  useEffect(() => { void refresh(); }, []);

  const startEnroll = async () => {
    setBusy(true);
    try {
      const r = await api.mfaEnrollStart();
      setSecret(r.secret);
      setOtpauthUri(r.otpauthUri);
      setCode('');
      setPhase('enrolling');
    } catch { /* api toast */ }
    finally { setBusy(false); }
  };

  const confirmEnroll = async () => {
    if (code.length !== 6) return;
    setBusy(true);
    try {
      const r = await api.mfaConfirm(code);
      setBackupCodes(r.backupCodes);
      setCode('');
      setPhase('backup');
      setEnabled(true);
      toast.success('Two-factor authentication enabled.');
    } catch { /* api toast */ }
    finally { setBusy(false); }
  };

  const confirmDisable = async () => {
    if (!code) return;
    setBusy(true);
    try {
      await api.mfaDisable(code);
      setEnabled(false);
      setBackupRemaining(0);
      setCode('');
      setPhase('idle');
      toast.success('Two-factor authentication disabled.');
    } catch { /* api toast */ }
    finally { setBusy(false); }
  };

  const copy = async (text: string, which: 'secret' | 'backup') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(null), 1500);
    } catch { /* clipboard unavailable */ }
  };

  return (
    <Section icon={<ShieldCheck className="w-5 h-5 text-emerald-400" />} title="Two-Factor Authentication">
      {requiredForRole && !enabled && phase === 'idle' && (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-amber-300 font-medium">
            Your role requires two-factor authentication. Enable it now — you'll be prompted to set it up on your next sign-in otherwise.
          </p>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-6">
          <div className="w-6 h-6 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : phase === 'idle' && !enabled ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-400 leading-relaxed">
            Add an authenticator app (Google Authenticator, Authy, 1Password) as a second factor. You'll enter a 6-digit code at sign-in.
          </p>
          <button
            onClick={startEnroll}
            disabled={busy}
            className="flex items-center justify-center gap-2 bg-emerald-500 text-slate-950 py-3 px-6 rounded-xl font-bold hover:bg-emerald-400 transition-all disabled:opacity-50 min-h-[44px]"
          >
            <Lock className="w-4 h-4" /> Enable Authenticator
          </button>
        </div>
      ) : phase === 'idle' && enabled ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
            <ShieldCheck className="w-5 h-5 text-emerald-400 flex-shrink-0" />
            <div>
              <p className="text-sm text-emerald-300 font-bold">Authenticator app enabled</p>
              <p className="text-xs text-slate-400 mt-0.5">{backupRemaining} backup code{backupRemaining === 1 ? '' : 's'} remaining</p>
            </div>
          </div>
          <button
            onClick={() => { setCode(''); setPhase('disabling'); }}
            className="flex items-center justify-center gap-2 border border-red-500/30 text-red-300 py-3 px-6 rounded-xl font-bold hover:bg-red-500/10 transition-all min-h-[44px]"
          >
            Disable
          </button>
        </div>
      ) : phase === 'enrolling' ? (
        <div className="space-y-5">
          <div>
            <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-3 block text-center">Scan with your authenticator app</label>
            <TotpQr uri={otpauthUri} />
          </div>
          <div>
            <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2 block">Can't scan? Enter this secret manually</label>
            <div className="flex items-center gap-2">
              <code className="flex-1 bg-slate-900/80 border border-slate-700/60 rounded-xl py-3 px-4 text-emerald-300 font-mono text-sm break-all">{secret}</code>
              <button
                type="button"
                onClick={() => copy(secret, 'secret')}
                className="p-3 rounded-xl border border-slate-700/60 bg-slate-800/50 text-slate-400 hover:text-emerald-400 hover:border-emerald-500/40 transition-all min-w-[44px] min-h-[44px] flex items-center justify-center"
                aria-label="Copy secret"
              >
                {copied === 'secret' ? <Check className="w-5 h-5 text-emerald-400" /> : <Copy className="w-5 h-5" />}
              </button>
            </div>
          </div>
          <div>
            <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2 block">Enter the 6-digit code</label>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              className="w-full bg-slate-900/80 border border-slate-700/60 rounded-xl py-4 px-6 text-white text-center text-2xl font-mono tracking-[0.4em] placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/30 transition-all"
            />
          </div>
          <div className="flex gap-3">
            <button
              onClick={confirmEnroll}
              disabled={busy || code.length !== 6}
              className="flex-1 flex items-center justify-center gap-2 bg-emerald-500 text-slate-950 py-3 rounded-xl font-bold hover:bg-emerald-400 transition-all disabled:opacity-50 min-h-[44px]"
            >
              {busy ? <div className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin" /> : 'Verify & Enable'}
            </button>
            <button
              onClick={() => { setPhase('idle'); setCode(''); }}
              className="px-5 border border-slate-700/60 text-slate-400 rounded-xl font-bold hover:bg-slate-800/50 transition-all min-h-[44px]"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : phase === 'backup' ? (
        <div className="space-y-5">
          <div className="p-5 rounded-2xl bg-amber-500/10 border border-amber-500/20">
            <div className="flex items-center gap-2 mb-4">
              <KeyRound className="w-4 h-4 text-amber-400" />
              <span className="text-[10px] font-bold uppercase tracking-widest text-amber-300">One-time backup codes</span>
            </div>
            <p className="text-xs text-slate-400 mb-4">Save these somewhere safe. Each works once if you lose your device.</p>
            <div className="grid grid-cols-2 gap-2 font-mono text-sm text-amber-200">
              {backupCodes.map((bc) => (
                <div key={bc} className="bg-slate-900/60 rounded-lg py-2 px-3 text-center tracking-wider">{bc}</div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => copy(backupCodes.join('\n'), 'backup')}
              className="mt-4 w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-amber-500/30 text-amber-300 font-bold text-sm hover:bg-amber-500/10 transition-all min-h-[44px]"
            >
              {copied === 'backup' ? <><Check className="w-4 h-4" /> Copied</> : <><Copy className="w-4 h-4" /> Copy all codes</>}
            </button>
          </div>
          <button
            onClick={() => { setBackupCodes([]); setPhase('idle'); void refresh(); }}
            className="w-full bg-emerald-500 text-slate-950 py-3 rounded-xl font-bold hover:bg-emerald-400 transition-all min-h-[44px]"
          >
            Done
          </button>
        </div>
      ) : phase === 'disabling' ? (
        <div className="space-y-5">
          <p className="text-sm text-slate-400 leading-relaxed">
            Enter a current 6-digit code from your authenticator app, or one of your backup codes, to disable two-factor authentication.
          </p>
          <input
            type="text"
            autoComplete="one-time-code"
            value={code}
            onChange={e => setCode(e.target.value.trim())}
            placeholder="Code or backup code"
            className="w-full bg-slate-900/80 border border-slate-700/60 rounded-xl py-4 px-6 text-white text-center text-xl font-mono tracking-[0.2em] placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-red-500/50 focus:border-red-500/30 transition-all"
          />
          <div className="flex gap-3">
            <button
              onClick={confirmDisable}
              disabled={busy || !code}
              className="flex-1 flex items-center justify-center gap-2 bg-red-500 text-white py-3 rounded-xl font-bold hover:bg-red-600 transition-all disabled:opacity-50 min-h-[44px]"
            >
              {busy ? <div className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin" /> : 'Disable 2FA'}
            </button>
            <button
              onClick={() => { setPhase('idle'); setCode(''); }}
              className="px-5 border border-slate-700/60 text-slate-400 rounded-xl font-bold hover:bg-slate-800/50 transition-all min-h-[44px]"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function OptionGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">{label}</label>
      {children}
    </div>
  );
}

function ToggleRow({ options, value, onChange }: { options: { value: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex bg-slate-900/80 rounded-xl p-1 border border-slate-800/40">
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => onChange(opt.value)}
          className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-bold transition-all ${value === opt.value ? 'bg-slate-700/80 text-white shadow-md' : 'text-slate-500 hover:text-slate-300'}`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function SwitchOption({ label, description, checked, onChange }: { label: string; description: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between py-2">
      <div>
        <p className="text-sm font-semibold text-white">{label}</p>
        <p className="text-xs text-slate-500">{description}</p>
      </div>
      <button
        onClick={() => onChange(!checked)}
        className={`w-11 h-6 rounded-full transition-all relative ${checked ? 'bg-emerald-500' : 'bg-slate-600'}`}
      >
        <div className={`w-4.5 h-4.5 rounded-full bg-white shadow-md absolute top-0.5 transition-all ${checked ? 'left-5.5' : 'left-0.5'}`} />
      </button>
    </div>
  );
}

function StampUpload({ label, dataUrl, onUpload, onClear }: { label: string; dataUrl: string; onUpload: (url: string) => void; onClear: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      alert('File must be under 2MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') onUpload(reader.result);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <div>
      <p className="text-sm font-semibold text-white mb-2">{label}</p>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={handleFile} className="hidden" />
      {dataUrl ? (
        <div className="flex items-center gap-4">
          <div className="w-20 h-20 rounded-xl border border-slate-700/50 bg-white overflow-hidden flex items-center justify-center p-1">
            <img src={dataUrl} alt={label} className="max-w-full max-h-full object-contain" />
          </div>
          <div className="flex flex-col gap-2">
            <button onClick={() => fileRef.current?.click()} className="text-xs font-bold text-sky-400 hover:text-sky-300 flex items-center gap-1.5"><Upload className="w-3 h-3" /> Replace</button>
            <button onClick={onClear} className="text-xs font-bold text-red-400 hover:text-red-300 flex items-center gap-1.5"><Trash2 className="w-3 h-3" /> Remove</button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => fileRef.current?.click()}
          className="w-full py-6 rounded-xl border-2 border-dashed border-slate-700/50 bg-slate-800/20 hover:border-emerald-500/30 hover:bg-emerald-500/5 transition-all flex flex-col items-center gap-2 text-slate-500 hover:text-slate-300"
        >
          <Image className="w-6 h-6" />
          <span className="text-xs font-semibold">Click to upload {label.toLowerCase()}</span>
          <span className="text-[10px] text-slate-500">PNG, JPG — Max 2MB</span>
        </button>
      )}
    </div>
  );
}

// Avatar that represents the user everywhere (menu, sidebar, Creation Portal,
// and the community thread). Upload → optionally mark it up with the platform's
// own drawing tool (FeedbackAnnotator) → it's downscaled and stored SERVER-SIDE
// on the user row (migration 0019), so it persists across reloads and follows
// the user to every device. Served publicly by GET /avatars/:id; the auth-store
// avatarKey is the source of truth (rendered via avatarUrl()).
function AvatarField({ initials }: { initials: string }) {
  const user = useAuthStore(s => s.user);
  const setAvatarKey = useAuthStore(s => s.setAvatarKey);
  const fileRef = useRef<HTMLInputElement>(null);
  // The image currently open in the annotator (null = closed).
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const src = user ? avatarUrl(user.id, user.avatarKey) : null;

  const pickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // Generous ceiling on the SOURCE — we downscale to a 256px webp before
    // upload, so the stored/served avatar is a few KB regardless.
    if (file.size > 8 * 1024 * 1024) { toast.error('Image must be under 8MB.'); return; }
    const reader = new FileReader();
    reader.onload = () => { if (typeof reader.result === 'string') setEditing(reader.result); };
    reader.onerror = () => toast.error('Could not read that image.');
    reader.readAsDataURL(file);
  };

  // Re-open the saved avatar in the annotator. The server image is fetched to a
  // data URL first (the annotator works on data URLs); /avatars is CORS-enabled.
  const editCurrent = async () => {
    if (!src) return;
    try {
      const res = await fetch(src);
      const blob = await res.blob();
      const reader = new FileReader();
      reader.onload = () => { if (typeof reader.result === 'string') setEditing(reader.result); };
      reader.onerror = () => toast.error('Could not open the avatar for editing.');
      reader.readAsDataURL(blob);
    } catch {
      toast.error('Could not open the avatar for editing.');
    }
  };

  // Annotator "done" → downscale to a small square, upload to the server, then
  // point the session user at the returned key (setAvatarKey re-persists it, so
  // a reload shows it without waiting for the next /me).
  const handleDone = async (file: File) => {
    setEditing(null);
    setBusy(true);
    try {
      const blob = await downscaleImage(file, 256, 'image/webp');
      const upload = new File([blob], 'avatar.webp', { type: 'image/webp' });
      const { avatarKey } = await api.uploadAvatar(upload);
      setAvatarKey(avatarKey);
      toast.success('Avatar updated.');
    } catch {
      // api.request already surfaced the error toast; just release the busy state.
    } finally {
      setBusy(false);
    }
  };

  const removeAvatar = async () => {
    setBusy(true);
    try {
      await api.deleteAvatar();
      setAvatarKey(null);
      toast.success('Avatar removed.');
    } catch {
      /* api.request already surfaced the error toast */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-5 pb-5 mb-5 border-b border-slate-800/60">
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={pickFile} className="hidden" />
      <div className="w-20 h-20 rounded-full overflow-hidden border-2 border-emerald-500/30 bg-emerald-500/10 flex items-center justify-center shrink-0 shadow-[0_0_20px_rgb(var(--accent-glow-strong-rgb)/0.15)]">
        {src
          ? <img src={src} alt="Your avatar" className="w-full h-full object-cover" />
          : <span className="text-2xl font-bold text-emerald-400 select-none">{initials}</span>}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-white">Profile photo</p>
        <p className="text-xs text-slate-500 mb-3">Represents you across the platform and in the community. Add a few marks with the drawing tool before you save.</p>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} onClick={() => fileRef.current?.click()} className="flex items-center gap-1.5 text-xs font-bold text-sky-400 hover:text-sky-300 bg-sky-500/10 border border-sky-500/30 px-3 py-2 rounded-lg transition-colors disabled:opacity-50">
            <Upload className="w-3.5 h-3.5" /> {src ? 'Replace' : 'Upload'}
          </button>
          {src && (
            <>
              <button disabled={busy} onClick={editCurrent} className="flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-white bg-slate-700/40 border border-slate-600/40 px-3 py-2 rounded-lg transition-colors disabled:opacity-50">
                <Pencil className="w-3.5 h-3.5" /> Edit
              </button>
              <button disabled={busy} onClick={removeAvatar} className="flex items-center gap-1.5 text-xs font-bold text-red-400 hover:text-red-300 bg-red-500/5 border border-red-500/20 px-3 py-2 rounded-lg transition-colors disabled:opacity-50">
                <Trash2 className="w-3.5 h-3.5" /> Remove
              </button>
            </>
          )}
        </div>
        <p className="text-[10px] text-slate-500 mt-2">PNG, JPG, WebP, or GIF. Saved to your account — synced across your devices.</p>
      </div>
      {editing && (
        <FeedbackAnnotator imageDataUrl={editing} onDone={handleDone} onCancel={() => setEditing(null)} />
      )}
    </div>
  );
}

// ── Legacy Archive & Backup (Synology NAS) ─────────────────────────────────
// Tenant-admin surface for routing permit-grade records + drawings to the
// org's own Synology NAS — the same appliance C4 Technologies runs for its
// MSP clients. Two integration shapes: a WEBHOOK the platform POSTs archive
// events to, or the org's Synology API endpoint. No credentials are ever held
// here (CLAUDE.md §2 — no secrets in the frontend); this panel captures the
// POLICY. The server-side delivery worker (fires on the selected events and
// authenticates against the NAS with a server-held secret) is the follow-up
// unit — the config is stored so that worker has something to read.
interface BackupConfig {
  enabled: boolean;
  mode: 'webhook' | 'api';
  endpointUrl: string;
  sharePath: string;
  events: { projects: boolean; calculations: boolean; cadDrawings: boolean; permits: boolean; exports: boolean };
}

const DEFAULT_BACKUP_CONFIG: BackupConfig = {
  enabled: false,
  mode: 'webhook',
  endpointUrl: '',
  sharePath: '/hvac-design-pro',
  events: { projects: true, calculations: true, cadDrawings: true, permits: true, exports: false },
};

function backupKey(orgId?: string) { return `hvac_synology_backup_${orgId || 'org'}`; }

function loadBackupConfig(orgId?: string): BackupConfig {
  try {
    const raw = localStorage.getItem(backupKey(orgId));
    if (!raw) return DEFAULT_BACKUP_CONFIG;
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_BACKUP_CONFIG, ...parsed, events: { ...DEFAULT_BACKUP_CONFIG.events, ...(parsed.events ?? {}) } };
  } catch { return DEFAULT_BACKUP_CONFIG; }
}

function SynologyBackupSection({ orgId }: { orgId?: string }) {
  const [config, setConfig] = useState<BackupConfig>(() => loadBackupConfig(orgId));
  const [saving, setSaving] = useState(false);
  useEffect(() => { setConfig(loadBackupConfig(orgId)); }, [orgId]);

  const patch = (p: Partial<BackupConfig>) => setConfig(c => ({ ...c, ...p }));
  const patchEvent = (k: keyof BackupConfig['events'], v: boolean) =>
    setConfig(c => ({ ...c, events: { ...c.events, [k]: v } }));

  const save = () => {
    setSaving(true);
    try {
      const clean: BackupConfig = { ...config, endpointUrl: config.endpointUrl.trim(), sharePath: config.sharePath.trim() };
      if (clean.enabled && !clean.endpointUrl) {
        toast.error('Enter your NAS endpoint before enabling backup.');
        setSaving(false); return;
      }
      if (clean.endpointUrl && !/^https?:\/\//i.test(clean.endpointUrl)) {
        toast.error('Endpoint must start with http:// or https://');
        setSaving(false); return;
      }
      localStorage.setItem(backupKey(orgId), JSON.stringify(clean));
      setConfig(clean);
      toast.success('Backup policy saved.');
    } catch {
      toast.error('Could not save backup policy.');
    }
    setSaving(false);
  };

  return (
    <Section icon={<HardDrive className="w-5 h-5 text-amber-400" />} title="Legacy Archive & Backup">
      <div className="flex gap-2.5 items-start mb-5 p-3 rounded-xl border border-amber-500/25 bg-amber-500/5 text-xs text-amber-200/90">
        <HardDrive className="w-4 h-4 shrink-0 mt-0.5" />
        <span>
          Archive permit-grade records and drawings to your own <strong>Synology NAS</strong> — the same
          appliance C4&nbsp;Technologies runs for its MSP clients. Included on <strong>Professional</strong> and
          <strong> Enterprise</strong> plans; your workspace plan governs activation.
        </span>
      </div>

      <SwitchOption
        label="Enable NAS archiving"
        description="Push a copy of the selected records to your Synology appliance"
        checked={config.enabled}
        onChange={v => patch({ enabled: v })}
      />

      <div className={config.enabled ? '' : 'opacity-50 pointer-events-none select-none'}>
        <OptionGroup label="Integration">
          <ToggleRow
            options={[
              { value: 'webhook', label: 'Webhook (we POST to you)' },
              { value: 'api', label: 'Synology API' },
            ]}
            value={config.mode}
            onChange={(v) => patch({ mode: v as BackupConfig['mode'] })}
          />
        </OptionGroup>

        <ProfileInput
          label={config.mode === 'webhook' ? 'Webhook URL' : 'Synology API endpoint'}
          value={config.endpointUrl}
          onChange={v => patch({ endpointUrl: v })}
          placeholder={config.mode === 'webhook' ? 'https://nas.yourfirm.com/webhook/hvac' : 'https://nas.yourfirm.com:5001/webapi'}
        />
        <div className="mt-4">
          <ProfileInput
            label="Destination share / folder"
            value={config.sharePath}
            onChange={v => patch({ sharePath: v })}
            placeholder="/hvac-design-pro"
          />
        </div>

        <div className="mt-5">
          <p className="text-sm font-semibold text-white mb-1">Archive these events</p>
          <p className="text-xs text-slate-500 mb-2">Each selected event pushes a copy to the NAS when it happens.</p>
          <SwitchOption label="Projects" description="Project records and metadata" checked={config.events.projects} onChange={v => patchEvent('projects', v)} />
          <SwitchOption label="Calculations" description="Manual J / D / S results (append-only snapshots)" checked={config.events.calculations} onChange={v => patchEvent('calculations', v)} />
          <SwitchOption label="CAD drawings" description="Saved drawings and version history" checked={config.events.cadDrawings} onChange={v => patchEvent('cadDrawings', v)} />
          <SwitchOption label="Permit submissions" description="Submittal packets and lifecycle records" checked={config.events.permits} onChange={v => patchEvent('permits', v)} />
          <SwitchOption label="PDF exports" description="Generated plots and reports" checked={config.events.exports} onChange={v => patchEvent('exports', v)} />
        </div>

        <div className="flex gap-2.5 items-start mt-5 p-3 rounded-xl border border-slate-700/40 bg-slate-800/30 text-[11px] text-slate-400">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400/70" />
          <span>
            Credentials are never entered or stored here. Configure NAS authentication on your appliance
            (webhook secret) or in the platform's server-side secret store. This panel sets the policy;
            the platform delivers the archives to it.
          </span>
        </div>
      </div>

      <div className="mt-5 flex justify-end">
        <button onClick={save} disabled={saving}
          className="flex items-center gap-2 bg-amber-500/10 text-amber-300 border border-amber-500/30 px-5 py-2.5 rounded-xl text-sm font-bold hover:bg-amber-500/20 transition-all disabled:opacity-50">
          <Save className="w-4 h-4" /> {saving ? 'Saving...' : 'Save Backup Policy'}
        </button>
      </div>
    </Section>
  );
}

// Metal-finish picker (Appearance). Each swatch previews its finish live by
// scoping the same CSS variables the global [data-metal] rules set, and the
// engraved label re-inks per finish so the contrast is visible before you pick.
// The values here mirror index.css :root[data-metal='…'] — index.css is the
// source of truth for what actually applies platform-wide.
const METAL_FINISHES: { value: MetalFinish; label: string; tint: string; ink: string; inkShadow: string }[] = [
  { value: 'steel',      label: 'Steel',            tint: 'transparent',           ink: '#0a0f1a', inkShadow: 'rgba(255,255,255,0.5)' },
  { value: 'aluminum',   label: 'Aluminum',         tint: 'rgba(224,230,236,0.4)',  ink: '#111827', inkShadow: 'rgba(255,255,255,0.6)' },
  { value: 'brass',      label: 'Brass',            tint: 'rgba(201,161,58,0.52)',  ink: '#20180a', inkShadow: 'rgba(255,244,214,0.55)' },
  { value: 'bronze',     label: 'Bronze',           tint: 'rgba(74,46,24,0.75)',    ink: '#f5ead9', inkShadow: 'rgba(0,0,0,0.5)' },
  { value: 'galvanized', label: 'Galvanized Steel', tint: 'rgba(150,165,180,0.42)', ink: '#0b1220', inkShadow: 'rgba(255,255,255,0.5)' },
  { value: 'copper',     label: 'Copper',           tint: 'rgba(183,79,45,0.6)',    ink: '#2a1006', inkShadow: 'rgba(255,235,215,0.5)' },
  { value: 'cast-iron',  label: 'Cast Iron',        tint: 'rgba(34,36,40,0.78)',    ink: '#e8eaed', inkShadow: 'rgba(0,0,0,0.55)' },
];

function MetalFinishPicker() {
  const metalFinish = usePreferencesStore(s => s.metalFinish);
  const update = usePreferencesStore(s => s.update);

  return (
    <div>
      <div className="flex items-center gap-2.5 mb-1">
        <Palette className="w-4 h-4 text-slate-400" />
        <span className="text-sm text-slate-200 font-medium">Metal finish</span>
      </div>
      <p className="text-xs text-slate-500 mb-3">
        The Creation Portal and Settings plates take on this finish. The engraved text re-inks
        itself for strong contrast on each finish — legible to human and machine vision.
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
        {METAL_FINISHES.map(f => {
          const active = metalFinish === f.value;
          return (
            <button
              key={f.value}
              type="button"
              onClick={() => update({ metalFinish: f.value })}
              aria-pressed={active}
              title={f.label}
              style={{ '--metal-tint': f.tint, '--metal-ink': f.ink, '--metal-ink-shadow': f.inkShadow } as React.CSSProperties}
              className={`portal-plate relative overflow-hidden rounded-xl border h-14 px-3 flex items-center justify-center gap-1.5 transition-all ${active ? 'border-emerald-400 ring-2 ring-emerald-400/50' : 'border-slate-600/60 hover:border-slate-400/70'}`}
            >
              <span aria-hidden className="portal-menu-sheen absolute inset-0 pointer-events-none" />
              <span className="metal-ink relative z-10 text-[11px] font-bold uppercase tracking-wider text-center leading-tight">{f.label}</span>
              {active && <Check className="metal-ink relative z-10 w-3.5 h-3.5 shrink-0" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function NumberOption({ label, suffix, value, onChange, step = 1 }: { label: string; suffix?: string; value: number; onChange: (v: number) => void; step?: number }) {
  return (
    <div className="flex items-center justify-between py-2">
      <p className="text-sm font-semibold text-white">{label}</p>
      <div className="flex items-center gap-2">
        <input
          type="number"
          value={value}
          step={step}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-20 bg-slate-900/80 border border-slate-700/50 rounded-lg py-1.5 px-3 text-white text-sm font-mono text-right focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
        />
        {suffix && <span className="text-xs text-slate-500 font-mono w-8">{suffix}</span>}
      </div>
    </div>
  );
}

function ProfileInput({ label, value, onChange, placeholder, readOnly }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; readOnly?: boolean }) {
  return (
    <div>
      <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">{label}</label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        readOnly={readOnly}
        className={`w-full bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 ${readOnly ? 'opacity-60 cursor-not-allowed' : ''}`}
      />
    </div>
  );
}

function OrgProfileSection({ token, orgId }: { token: string | null; orgId?: string }) {
  const [orgData, setOrgData] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!token || !orgId) return;
    fetch(`${API_BASE}/api/org`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(data => {
        if (data.organisation) {
          setOrgData(data.organisation);
          setLoaded(true);
        }
      })
      .catch(() => { toast.error('Failed to load organisation profile.'); });
  }, [token, orgId]);

  const saveOrg = async () => {
    if (!token) return;
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/org`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(orgData),
      });
      if (!res.ok) throw new Error();
      toast.success('Organisation profile saved.');
    } catch {
      toast.error('Failed to save organisation profile.');
    }
    setSaving(false);
  };

  const update = (key: string, value: string) => setOrgData(prev => ({ ...prev, [key]: value }));

  if (!loaded) return null;

  return (
    <Section icon={<Building2 className="w-5 h-5 text-emerald-400" />} title="Organisation Profile">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <ProfileInput label="Organisation Name" value={orgData.name || ''} onChange={v => update('name', v)} />
        <div>
          <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Type</label>
          <select
            value={orgData.orgType || 'individual'}
            onChange={e => update('orgType', e.target.value)}
            className="w-full bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
          >
            <option value="individual">Individual</option>
            <option value="company">Company</option>
            <option value="municipality">Municipality</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Region / Standard</label>
          <select
            value={orgData.regionCode || 'NA_ASHRAE'}
            onChange={e => update('regionCode', e.target.value)}
            className="w-full bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
          >
            <option value="NA_ASHRAE">North America (ACCA/ASHRAE)</option>
            <option value="EU_EN">Europe (EN 12831)</option>
            <option value="UK_CIBSE">UK (CIBSE)</option>
            <option value="CA_CSA">Canada (CSA F280)</option>
            <option value="AU_NZS">Australia/NZ (AS/NZS)</option>
          </select>
        </div>
        <ProfileInput label="Phone" value={orgData.phone || ''} onChange={v => update('phone', v)} placeholder="(555) 123-4567" />
      </div>
      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <ProfileInput label="Address" value={orgData.addressLine1 || ''} onChange={v => update('addressLine1', v)} placeholder="123 Main St" />
        <ProfileInput label="City" value={orgData.city || ''} onChange={v => update('city', v)} placeholder="Chicago" />
        <ProfileInput label="State" value={orgData.state || ''} onChange={v => update('state', v)} placeholder="IL" />
        <ProfileInput label="ZIP" value={orgData.zip || ''} onChange={v => update('zip', v)} placeholder="60601" />
      </div>
      <div className="mt-5 flex justify-end">
        <button onClick={saveOrg} disabled={saving}
          className="flex items-center gap-2 bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-5 py-2.5 rounded-xl text-sm font-bold hover:bg-emerald-500/20 transition-all disabled:opacity-50">
          <Save className="w-4 h-4" /> {saving ? 'Saving...' : 'Save Organisation'}
        </button>
      </div>
    </Section>
  );
}

function UserProfileSection({ token, user }: { token: string | null; user: { id: string; firstName: string; lastName: string; email: string } | null }) {
  const [profile, setProfile] = useState({ firstName: user?.firstName || '', lastName: user?.lastName || '', phone: '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!token) return;
    fetch(`${API_BASE}/api/org/profile`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(data => {
        if (data.user) {
          setProfile({ firstName: data.user.firstName || '', lastName: data.user.lastName || '', phone: data.user.phone || '' });
        }
      })
      .catch(() => { toast.error('Failed to load user profile.'); });
  }, [token]);

  const saveProfile = async () => {
    if (!token) return;
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/org/profile`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(profile),
      });
      if (!res.ok) throw new Error();
      toast.success('User profile saved.');
    } catch {
      toast.error('Failed to save user profile.');
    }
    setSaving(false);
  };

  if (!user) return null;

  const initials = `${user.firstName?.[0] ?? ''}${user.lastName?.[0] ?? ''}`.toUpperCase() || '?';

  return (
    <Section icon={<User className="w-5 h-5 text-sky-400" />} title="User Profile">
      <AvatarField initials={initials} />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <ProfileInput label="First Name" value={profile.firstName} onChange={v => setProfile(p => ({ ...p, firstName: v }))} />
        <ProfileInput label="Last Name" value={profile.lastName} onChange={v => setProfile(p => ({ ...p, lastName: v }))} />
        <ProfileInput label="Email" value={user.email} onChange={() => {}} readOnly />
        <ProfileInput label="Phone" value={profile.phone} onChange={v => setProfile(p => ({ ...p, phone: v }))} placeholder="(555) 123-4567" />
      </div>
      <div className="mt-5 flex justify-end">
        <button onClick={saveProfile} disabled={saving}
          className="flex items-center gap-2 bg-sky-500/10 text-sky-400 border border-sky-500/30 px-5 py-2.5 rounded-xl text-sm font-bold hover:bg-sky-500/20 transition-all disabled:opacity-50">
          <Save className="w-4 h-4" /> {saving ? 'Saving...' : 'Save Profile'}
        </button>
      </div>
    </Section>
  );
}

// ── Tenant Branding (admin / L0) ───────────────────────────────────────────
// The tenant's own name, tagline, colour and logo, applied to every member's
// session. One brand colour in; the full accent palette is derived from it
// (lib/tenantTheme.ts), so the result always stays readable on the dark shell.
// The server validates and stores it (organisations.settings.branding).
function TenantBrandingSection({ orgId, orgName, orgSlug }: { orgId?: string; orgName?: string; orgSlug?: string }) {
  const branding = useBrandingStore((s) => s.branding);
  const canWhiteLabel = useBrandingStore((s) => s.canWhiteLabel);
  const refresh = useBrandingStore((s) => s.refresh);
  const adopt = useBrandingStore((s) => s.adopt);
  const preview = useBrandingStore((s) => s.preview);
  const repaint = useBrandingStore((s) => s.repaint);

  const [displayName, setDisplayName] = useState(branding.displayName ?? '');
  const [tagline, setTagline] = useState(branding.tagline ?? '');
  const [color, setColor] = useState(branding.primaryColor ?? '');
  const [whiteLabel, setWhiteLabel] = useState(branding.whiteLabel);
  const [saving, setSaving] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Load the server copy once, then seed the form from it. Leaving the page
  // drops any unsaved colour preview.
  useEffect(() => {
    let cancelled = false;
    void refresh().then(() => {
      if (cancelled) return;
      const b = useBrandingStore.getState().branding;
      setDisplayName(b.displayName ?? '');
      setTagline(b.tagline ?? '');
      setColor(b.primaryColor ?? '');
      setWhiteLabel(b.whiteLabel);
    });
    return () => { cancelled = true; repaint(); };
  }, [refresh, repaint]);

  const validColor = normalizeHex(color);
  const colorInvalid = color.trim() !== '' && !validColor;
  const palette = buildPalette(validColor);

  const changeColor = (v: string) => {
    setColor(v);
    const hex = normalizeHex(v);
    // Live preview across the whole app; an empty field previews the default.
    if (hex || v.trim() === '') preview(hex);
  };

  const save = async () => {
    if (colorInvalid) { toast.error('Brand colour must be a 6-digit hex value, like #0b5fa5.'); return; }
    setSaving(true);
    try {
      const res = await api.setBranding({
        displayName: displayName.trim() || null,
        tagline: tagline.trim() || null,
        primaryColor: validColor,
        // Only send the entitlement-gated flag when this caller may set it.
        ...(canWhiteLabel ? { whiteLabel } : {}),
      });
      adopt(res.branding);
      toast.success('Branding saved — your team will see it within a minute.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save branding');
    } finally {
      setSaving(false);
    }
  };

  const onLogoPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    if (!LOGO_UPLOAD_TYPES.includes(picked.type)) {
      toast.error('Logo must be a PNG, JPEG, WebP, or GIF image.');
      return;
    }
    const isGif = picked.type === 'image/gif';
    if (isGif && picked.size > MAX_GIF_LOGO_BYTES) {
      toast.error('GIF logos must be 2 MB or smaller. Try fewer frames or smaller dimensions.');
      return;
    }
    setLogoBusy(true);
    try {
      // A GIF goes up untouched: re-encoding it through a canvas would keep
      // only its first frame. Everything else is downscaled to PNG, which
      // keeps transparency; 512px is plenty for the shell and report headers.
      const upload = isGif
        ? picked
        : new File([await downscaleImage(picked, 512, 'image/png', 1)], 'logo.png', { type: 'image/png' });
      const res = await api.uploadOrgLogo(upload);
      adopt(res.branding);
      toast.success('Logo updated.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to upload logo');
    } finally {
      setLogoBusy(false);
    }
  };

  const removeLogo = async () => {
    setLogoBusy(true);
    try {
      const res = await api.deleteOrgLogo();
      adopt(res.branding);
      toast.success('Logo removed.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove logo');
    } finally {
      setLogoBusy(false);
    }
  };

  const logo = useLogoSrc(orgLogoUrl(orgId, branding.logoKey), branding.logoKey);

  return (
    <Section icon={<Palette className="w-5 h-5 text-emerald-400" />} title="Tenant Branding">
      <p className="text-xs text-slate-500 mb-5">
        Give {orgName || 'your organisation'} its own look. Everyone signed in to this organisation sees the name, logo
        and colour you set here. Members keep their own theme mode, density and accessibility settings.
      </p>

      <div className="flex items-center gap-4 mb-5">
        <div className="w-16 h-16 rounded-xl border border-slate-700/60 bg-slate-900/80 flex items-center justify-center overflow-hidden flex-shrink-0">
          {logo
            ? <img src={logo} alt={`${displayName || orgName || 'Organisation'} logo`} className="max-w-full max-h-full object-contain" />
            : <Image className="w-6 h-6 text-slate-600" aria-hidden />}
        </div>
        <div className="flex flex-wrap gap-2">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={onLogoPicked} className="hidden" aria-label="Choose logo image" />
          <button onClick={() => fileRef.current?.click()} disabled={logoBusy}
            className="flex items-center gap-2 bg-slate-800/60 text-slate-200 border border-slate-700/60 px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-slate-800 transition-all disabled:opacity-50 min-h-[44px]">
            <Upload className="w-4 h-4" /> {logoBusy ? 'Working…' : logo ? 'Replace logo' : 'Upload logo'}
          </button>
          {logo && (
            <button onClick={removeLogo} disabled={logoBusy}
              className="flex items-center gap-2 text-slate-400 border border-slate-700/60 px-4 py-2.5 rounded-xl text-sm font-semibold hover:text-red-400 hover:border-red-500/40 transition-all disabled:opacity-50 min-h-[44px]">
              <Trash2 className="w-4 h-4" /> Remove
            </button>
          )}
          <p className="basis-full text-[11px] text-slate-500">
            PNG, JPEG, WebP or GIF. A transparent PNG on a dark background works best. An animated GIF (up to 2 MB)
            plays in the app; it shows as a still image on PDF reports, in some email apps, and for members who have
            reduced motion switched on.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <ProfileInput label="Display name" value={displayName} onChange={(v) => setDisplayName(v.slice(0, 60))} placeholder={orgName || 'Your company'} />
        <ProfileInput label="Tagline" value={tagline} onChange={(v) => setTagline(v.slice(0, 60))} placeholder="Shown under the name when white-labelled" />
      </div>

      <div className="mt-4">
        <label htmlFor="tenant-brand-color" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Brand colour</label>
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="color"
            aria-label="Pick brand colour"
            value={validColor ?? '#10b981'}
            onChange={(e) => changeColor(e.target.value)}
            className="w-11 h-11 rounded-xl border border-slate-700/60 bg-slate-900/80 cursor-pointer p-1"
          />
          <input
            id="tenant-brand-color"
            type="text"
            value={color}
            onChange={(e) => changeColor(e.target.value)}
            placeholder="#0b5fa5"
            spellCheck={false}
            aria-invalid={colorInvalid}
            className={`w-32 bg-slate-900/80 border rounded-xl px-3 py-2.5 text-sm font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 min-h-[44px] ${colorInvalid ? 'border-red-500/60' : 'border-slate-700/50'}`}
          />
          {color && (
            <button onClick={() => changeColor('')}
              className="flex items-center gap-2 text-slate-400 border border-slate-700/60 px-4 py-2.5 rounded-xl text-sm font-semibold hover:text-slate-200 transition-all min-h-[44px]">
              <RotateCcw className="w-4 h-4" /> Platform default
            </button>
          )}
        </div>
        {colorInvalid && <p className="text-[11px] text-red-400 mt-1.5">Enter a 6-digit hex colour, like #0b5fa5.</p>}
        {palette && (
          <div className="mt-3 flex rounded-lg overflow-hidden border border-slate-700/60 w-full max-w-md" aria-hidden>
            {SHADES.map((shade) => (
              <svg key={shade} viewBox="0 0 1 1" preserveAspectRatio="none" className="h-6 flex-1">
                <rect width="1" height="1" fill={palette[shade]} />
              </svg>
            ))}
          </div>
        )}
        <p className="text-[11px] text-slate-500 mt-1.5">
          The app builds a full palette from this one colour and keeps it readable on the dark shell. The change
          previews live; it applies to your team once you save.
        </p>
      </div>

      <div className="mt-5 flex items-start gap-3">
        <input
          id="tenant-white-label"
          type="checkbox"
          checked={whiteLabel}
          disabled={!canWhiteLabel}
          onChange={(e) => setWhiteLabel(e.target.checked)}
          className="mt-1 w-5 h-5 rounded accent-emerald-500 disabled:opacity-40"
        />
        <label htmlFor="tenant-white-label" className="text-sm text-slate-300">
          White-label — remove the “Powered by {PLATFORM_NAME}” line
          <span className="block text-[11px] text-slate-500 mt-0.5">
            {canWhiteLabel
              ? 'Your tagline is shown in its place, and the browser tab carries your name.'
              : 'Available on the Enterprise plan, or when enabled for your organisation by the platform owner.'}
          </span>
        </label>
      </div>

      {orgSlug && (
        <div className="mt-5">
          <p className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Your sign-in link</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-0 truncate bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-xs text-slate-300 min-h-[44px] flex items-center">
              {`${window.location.origin}/login?org=${orgSlug}`}
            </code>
            <button
              onClick={() => {
                void navigator.clipboard.writeText(`${window.location.origin}/login?org=${orgSlug}`)
                  .then(() => toast.success('Sign-in link copied.'))
                  .catch(() => toast.error('Could not copy — select the link and copy it manually.'));
              }}
              className="flex items-center gap-2 bg-slate-800/60 text-slate-200 border border-slate-700/60 px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-slate-800 transition-all min-h-[44px]">
              <Copy className="w-4 h-4" /> Copy
            </button>
          </div>
          <p className="text-[11px] text-slate-500 mt-1.5">
            Share this with your team. The sign-in page opens in your branding, and a device remembers it after the
            first sign-in. Your name, colour and logo are publicly visible on that page.
          </p>
        </div>
      )}

      <div className="flex justify-end pt-4">
        <button onClick={save} disabled={saving}
          className="flex items-center gap-2 bg-emerald-500/10 text-emerald-400 px-5 py-2.5 rounded-xl text-sm font-semibold hover:bg-emerald-500/20 border border-emerald-500/30 transition-all disabled:opacity-50 min-h-[44px]">
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save branding'}
        </button>
      </div>
    </Section>
  );
}

// ── Store Locations (admin / L0) ───────────────────────────────────────────
// The tenant's branches. With the switch on, the tagline slot under the brand
// name shows each member the store nearest to them, and the weather orb shows
// the weather at that store. Stored and validated by the server
// (organisations.settings.locations); a row saved without coordinates is
// located from its address there. PRESENTATION ONLY — a member's store is a
// label, never an access decision.
interface StoreRow {
  key: string;
  id?: string;
  number: string;
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  lat: string;
  lng: string;
  /** The subdivision this store is ('' = none). */
  orgId: string;
}

const MAX_STORE_ROWS = 200;
let storeRowSeq = 0;
const newStoreRow = (): StoreRow => ({ key: `new-${++storeRowSeq}`, number: '', name: '', address: '', city: '', state: '', zip: '', lat: '', lng: '', orgId: '' });
const toStoreRow = (s: StoreLocation): StoreRow => ({
  key: s.id, id: s.id, number: s.number ?? '', name: s.name, address: s.address ?? '', city: s.city ?? '',
  state: s.state ?? '', zip: s.zip ?? '', lat: s.lat === null ? '' : String(s.lat), lng: s.lng === null ? '' : String(s.lng),
  orgId: s.orgId ?? '',
});

/** The branch directory the retailer finder already carries — an address to
 *  copy from when a subdivision is plainly one of those branches. */
const BRANCH_DIRECTORY: DirectoryPlace[] = PREFERRED_RETAILERS.map((r) => ({
  name: r.name, address: r.address.line1, city: r.address.city, state: r.address.state, zip: r.address.zip,
  lat: r.coordinates.lat, lng: r.coordinates.lng,
}));

/** A new store row for a subdivision: its own address when it has one on
 *  file, else the matching branch-directory entry, else just its name. */
function storeRowForSubdivision(sub: StoreSubdivision): StoreRow {
  const row = { ...newStoreRow(), name: sub.name.slice(0, 60), orgId: sub.id };
  if (sub.address || sub.zip || (sub.city && sub.state)) {
    return { ...row, address: sub.address ?? '', city: sub.city ?? '', state: sub.state ?? '', zip: sub.zip ?? '' };
  }
  const found = matchDirectoryPlace(sub.name, BRANCH_DIRECTORY);
  return found
    ? { ...row, address: found.address, city: found.city, state: found.state, zip: found.zip, lat: String(found.lat), lng: String(found.lng) }
    : row;
}

/** '' → null (look it up); a number in range → that number; anything else → NaN. */
function parseCoord(v: string, limit: number): number | null {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : NaN;
}

function StoreLocationsSection({ orgName }: { orgName?: string }) {
  const loadLocations = useLocalContextStore((s) => s.loadLocations);
  const adoptLocations = useLocalContextStore((s) => s.adoptLocations);
  const subdivisions = useLocalContextStore((s) => s.subdivisions);
  const managedBy = useLocalContextStore((s) => s.managedBy);
  const whiteLabel = useBrandingStore((s) => s.branding.whiteLabel);

  const [rows, setRows] = useState<StoreRow[]>([]);
  const [showInTagline, setShowInTagline] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locatingKey, setLocatingKey] = useState<string | null>(null);

  const seed = (l: OrgLocations) => {
    setRows(l.stores.map(toStoreRow));
    setShowInTagline(l.showInTagline);
  };

  // Load the server copy once, then seed the form from it.
  useEffect(() => {
    let cancelled = false;
    void loadLocations().then(() => {
      if (!cancelled) seed(useLocalContextStore.getState().locations);
    });
    return () => { cancelled = true; };
  }, [loadLocations]);

  const patchRow = (key: string, patch: Partial<StoreRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  // Changing where a store is invalidates where it was found.
  const patchAddress = (key: string, patch: Partial<StoreRow>) => patchRow(key, { ...patch, lat: '', lng: '' });

  const locateRow = async (key: string) => {
    setLocatingKey(key);
    try {
      const here = await getUserLocation();
      patchRow(key, { lat: here.lat.toFixed(5), lng: here.lng.toFixed(5) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not read this device’s location.');
    } finally {
      setLocatingKey(null);
    }
  };

  // Subdivisions that are not a store in the table yet.
  const unlisted = subdivisions.filter((sub) => !rows.some((r) => r.orgId === sub.id));
  const addSubdivisions = () =>
    setRows((rs) => [
      ...rs,
      ...subdivisions.filter((sub) => !rs.some((r) => r.orgId === sub.id)).map(storeRowForSubdivision),
    ].slice(0, MAX_STORE_ROWS));

  const save = async () => {
    const stores = [];
    for (const [i, r] of rows.entries()) {
      const label = r.name.trim() || `Store ${i + 1}`;
      if (!r.name.trim()) { toast.error(`Store ${i + 1} needs a name.`); return; }
      const lat = parseCoord(r.lat, 90);
      const lng = parseCoord(r.lng, 180);
      if (Number.isNaN(lat) || Number.isNaN(lng) || (lat === null) !== (lng === null)) {
        toast.error(`${label}: enter both a latitude and a longitude (like 44.6945 and -75.4863), or leave both blank.`);
        return;
      }
      stores.push({
        ...(r.id ? { id: r.id } : {}),
        number: r.number.trim() || null,
        name: r.name.trim(),
        address: r.address.trim() || null,
        city: r.city.trim() || null,
        state: r.state.trim().toUpperCase() || null,
        zip: r.zip.trim() || null,
        lat,
        lng,
        orgId: r.orgId || null,
      });
    }
    setSaving(true);
    try {
      const res = await api.setLocations({ showInTagline, stores });
      adoptLocations(res.locations);
      seed(useLocalContextStore.getState().locations);
      if (res.unlocated.length > 0) {
        toast.info(`Saved. ${res.unlocated.length} ${res.unlocated.length === 1 ? 'store has' : 'stores have'} no coordinates yet — the address could not be located. Add coordinates so members can be matched to ${res.unlocated.length === 1 ? 'it' : 'them'}.`);
      } else {
        toast.success('Store locations saved — your team will see them within a few minutes.');
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save store locations');
    } finally {
      setSaving(false);
    }
  };

  // A subdivision reads its parent's list; only the parent edits it.
  if (managedBy) {
    return (
      <Section icon={<MapPin className="w-5 h-5 text-emerald-400" />} title="Store Locations">
        <p className="text-sm text-slate-300">
          {orgName || 'This organisation'} is a subdivision of {managedBy}, which keeps the store list for the whole group.
        </p>
        <p className="text-xs text-slate-500 mt-2">
          Everyone signed into {orgName || 'this subdivision'} is shown as being at this store, with the weather for it.
          To change its store number or address, ask an admin at {managedBy}.
        </p>
      </Section>
    );
  }

  return (
    <Section icon={<MapPin className="w-5 h-5 text-emerald-400" />} title="Store Locations">
      <p className="text-xs text-slate-500 mb-4">
        List {orgName || 'your organisation'}’s stores. A store can be one of your subdivisions: everyone signed into that
        subdivision is at that store, and the weather orb beside your name shows the weather there. People signed into{' '}
        {orgName || 'the main organisation'} itself get the store nearest its address on file. From the orb a member can
        pick a different store, or use their device’s location instead. Member locations are never stored.
      </p>

      {unlisted.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 mb-5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
          <Network className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden />
          <p className="text-sm text-slate-200 flex-1 min-w-[12rem]">
            {unlisted.length === 1
              ? `Your subdivision “${unlisted[0].name}” isn’t a store yet.`
              : `${unlisted.length} of your subdivisions aren’t stores yet.`}
            <span className="block text-[11px] text-slate-400 mt-0.5">
              Adding them fills in any address already on file. Check each one, then save.
            </span>
          </p>
          <button onClick={addSubdivisions} disabled={rows.length >= MAX_STORE_ROWS}
            className="flex items-center gap-2 bg-emerald-500/10 text-emerald-400 px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-emerald-500/20 border border-emerald-500/30 transition-all disabled:opacity-50 min-h-[44px]">
            <Plus className="w-4 h-4" /> {unlisted.length === 1 ? 'Add it as a store' : 'Add them as stores'}
          </button>
        </div>
      )}

      <div className="flex items-start gap-3 mb-5">
        <input
          id="store-tagline"
          type="checkbox"
          checked={showInTagline}
          onChange={(e) => setShowInTagline(e.target.checked)}
          className="mt-1 w-5 h-5 rounded accent-emerald-500"
        />
        <label htmlFor="store-tagline" className="text-sm text-slate-300">
          Show each member’s store in place of the tagline
          <span className="block text-[11px] text-slate-500 mt-0.5">
            {whiteLabel
              ? 'Members see a line like “#12 · Ogdensburg” under your name. Your tagline shows when no store is near them.'
              : 'The tagline line appears on white-labelled organisations. Until then, a member’s store is shown in the weather orb’s panel.'}
          </span>
        </label>
      </div>

      <div className="space-y-3">
        {rows.length === 0 && (
          <p className="text-sm text-slate-500 border border-dashed border-slate-700/60 rounded-xl px-4 py-5 text-center">
            No stores yet. Add your first one below.
          </p>
        )}
        {rows.map((r, i) => {
          const located = r.lat.trim() !== '' && r.lng.trim() !== '';
          const canLookUp = !!r.zip.trim() || (!!r.address.trim() && !!r.city.trim() && !!r.state.trim());
          const linkable = subdivisions.filter((sub) => sub.id === r.orgId || !rows.some((x) => x.orgId === sub.id));
          const title = r.name.trim() ? formatStoreLine({ number: r.number.trim() || null, name: r.name.trim() }) : `Store ${i + 1}`;
          return (
            <fieldset key={r.key} className="rounded-xl border border-slate-700/60 bg-slate-900/40 p-4">
              <legend className="sr-only">{title}</legend>
              <div className="flex items-center gap-2 mb-3">
                <MapPin className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden />
                <p className="text-sm font-semibold text-slate-200 truncate flex-1">{title}</p>
                {!located && (
                  <span className="text-[11px] font-semibold text-amber-400 border border-amber-500/30 bg-amber-500/10 rounded-full px-2 py-0.5 shrink-0">
                    {canLookUp ? 'Looked up on save' : 'Needs an address or coordinates'}
                  </span>
                )}
                <button onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label={`Remove ${title}`}
                  className="flex items-center justify-center text-slate-400 hover:text-red-400 hover:bg-red-500/10 rounded-xl min-w-[44px] min-h-[44px] transition-colors">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
                <div className="col-span-1 sm:col-span-2">
                  <ProfileInput label="Store #" value={r.number} onChange={(v) => patchRow(r.key, { number: v.slice(0, 12) })} placeholder="12" />
                </div>
                <div className="col-span-1 sm:col-span-4">
                  <ProfileInput label="Name" value={r.name} onChange={(v) => patchRow(r.key, { name: v.slice(0, 60) })} placeholder="Ogdensburg" />
                </div>
                {subdivisions.length > 0 && (
                  <div className="col-span-2 sm:col-span-6">
                    <label htmlFor={`store-sub-${r.key}`} className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Subdivision</label>
                    <select
                      id={`store-sub-${r.key}`}
                      value={r.orgId}
                      onChange={(e) => patchRow(r.key, { orgId: e.target.value })}
                      className="w-full bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 min-h-[44px]"
                    >
                      <option value="">Not a subdivision</option>
                      {linkable.map((sub) => <option key={sub.id} value={sub.id}>{sub.name}</option>)}
                    </select>
                  </div>
                )}
                <div className="col-span-2 sm:col-span-6">
                  <ProfileInput label="Street address" value={r.address} onChange={(v) => patchAddress(r.key, { address: v.slice(0, 120) })} placeholder="123 Main St" />
                </div>
                <div className="col-span-2 sm:col-span-3">
                  <ProfileInput label="City" value={r.city} onChange={(v) => patchAddress(r.key, { city: v.slice(0, 60) })} />
                </div>
                <div className="col-span-1 sm:col-span-1">
                  <ProfileInput label="State" value={r.state} onChange={(v) => patchAddress(r.key, { state: v.slice(0, 2).toUpperCase() })} placeholder="NY" />
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <ProfileInput label="ZIP" value={r.zip} onChange={(v) => patchAddress(r.key, { zip: v.slice(0, 10) })} />
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <ProfileInput label="Latitude" value={r.lat} onChange={(v) => patchRow(r.key, { lat: v.slice(0, 12) })} placeholder="From address" />
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <ProfileInput label="Longitude" value={r.lng} onChange={(v) => patchRow(r.key, { lng: v.slice(0, 12) })} placeholder="From address" />
                </div>
                <div className="col-span-2 sm:col-span-2 flex items-end">
                  <button onClick={() => void locateRow(r.key)} disabled={locatingKey !== null}
                    className="flex w-full items-center justify-center gap-2 text-slate-300 border border-slate-700/60 px-3 py-2.5 rounded-xl text-xs font-semibold hover:bg-slate-800 transition-all disabled:opacity-50 min-h-[44px]">
                    <LocateFixed className="w-4 h-4" /> {locatingKey === r.key ? 'Locating…' : 'I’m at this store'}
                  </button>
                </div>
              </div>
            </fieldset>
          );
        })}
      </div>

      <p className="text-[11px] text-slate-500 mt-3">
        Leave the coordinates blank and the address is looked up with the US Census Bureau when you save: the street
        address if it can be found, otherwise the centre of the ZIP code. If neither works, enter the coordinates, or
        stand in the store and use “I’m at this store”. Weather comes from the US National Weather Service, so it
        covers US locations.
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
        <button onClick={() => setRows((rs) => [...rs, newStoreRow()])} disabled={rows.length >= MAX_STORE_ROWS}
          className="flex items-center gap-2 bg-slate-800/60 text-slate-200 border border-slate-700/60 px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-slate-800 transition-all disabled:opacity-50 min-h-[44px]">
          <Plus className="w-4 h-4" /> Add store
        </button>
        <button onClick={save} disabled={saving}
          className="flex items-center gap-2 bg-emerald-500/10 text-emerald-400 px-5 py-2.5 rounded-xl text-sm font-semibold hover:bg-emerald-500/20 border border-emerald-500/30 transition-all disabled:opacity-50 min-h-[44px]">
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save stores'}
        </button>
      </div>
    </Section>
  );
}

// ── Navigation Layout (admin / L0) ─────────────────────────────────────────
// The tenant's main-navigation arrangement, landing page, and the default
// arrangement of the Settings / Team / Permits rails. Stored and validated by
// the server (organisations.settings.navLayout). PRESENTATION ONLY: hiding an
// item removes the link, not the capability — the copy below says so, because
// an admin must not mistake this for the Access Policy.
const RAIL_META: { name: RailName; title: string; orderKey: 'settingsNavOrder' | 'teamNavOrder' | 'permitsNavOrder'; hiddenKey: 'settingsNavHidden' | 'teamNavHidden' | 'permitsNavHidden' }[] = [
  { name: 'settings', title: 'Settings categories', orderKey: 'settingsNavOrder', hiddenKey: 'settingsNavHidden' },
  { name: 'team', title: 'Team categories', orderKey: 'teamNavOrder', hiddenKey: 'teamNavHidden' },
  { name: 'permits', title: 'Permit folders', orderKey: 'permitsNavOrder', hiddenKey: 'permitsNavHidden' },
];
const RAIL_MODE_OPTIONS = [
  { value: 'user_choice', label: 'Members choose' },
  { value: 'locked', label: 'Locked' },
];

function NavigationLayoutSection({ orgName }: { orgName?: string }) {
  const refresh = useNavLayoutStore((s) => s.refresh);
  const adopt = useNavLayoutStore((s) => s.adopt);
  const prefs = usePreferencesStore();

  const [rows, setRows] = useState<ResolvedNavItem[]>(() => resolveSidebar(useNavLayoutStore.getState().layout));
  const [landing, setLanding] = useState<string>(useNavLayoutStore.getState().layout.landing ?? '');
  const [rails, setRails] = useState(useNavLayoutStore.getState().layout.rails);
  const [saving, setSaving] = useState(false);

  // Load the server copy once, then seed the form from it.
  useEffect(() => {
    let cancelled = false;
    void refresh().then(() => {
      if (cancelled) return;
      const l = useNavLayoutStore.getState().layout;
      setRows(resolveSidebar(l));
      setLanding(l.landing ?? '');
      setRails(l.rails);
    });
    return () => { cancelled = true; };
  }, [refresh]);

  const patchRow = (id: string, patch: Partial<ResolvedNavItem>) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const move = (index: number, delta: -1 | 1) =>
    setRows((rs) => {
      const to = index + delta;
      if (to < 0 || to >= rs.length) return rs;
      const next = [...rs];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  const resetSidebar = () => { setRows(resolveSidebar(defaultNavLayout())); setLanding(''); };

  const landingOptions = rows.filter((r) => !r.hidden);
  // A landing page that has since been hidden falls back to the default.
  const landingValue = landingOptions.some((r) => r.id === landing) ? landing : '';

  const save = async () => {
    setSaving(true);
    try {
      const platformDefault = resolveSidebar(defaultNavLayout());
      const isDefault = rows.every((r, i) =>
        r.id === platformDefault[i]?.id && !r.hidden && r.label === r.defaultLabel && r.dividerBefore === platformDefault[i].dividerBefore);
      const res = await api.setNavLayout({
        // null keeps the tenant on the platform default, so nav items shipped
        // later slot into their intended place instead of the end of the list.
        sidebar: isDefault ? null : rows.map((r) => ({
          id: r.id,
          hidden: r.hidden,
          label: r.label.trim() && r.label.trim() !== r.defaultLabel ? r.label.trim() : null,
          dividerBefore: r.dividerBefore,
        })),
        landing: landingValue || null,
        rails,
      });
      adopt(res.layout);
      setRows(resolveSidebar(res.layout));
      setLanding(res.layout.landing ?? '');
      setRails(res.layout.rails);
      toast.success('Navigation layout saved — your team will see it within a minute.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save navigation layout');
    } finally {
      setSaving(false);
    }
  };

  const iconBtn = 'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl border border-slate-700/60 text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 transition-colors disabled:opacity-30 disabled:hover:bg-transparent';

  return (
    <Section icon={<ArrowUpDown className="w-5 h-5 text-emerald-400" />} title="Navigation Layout">
      <p className="text-xs text-slate-500 mb-2">
        Arrange the main navigation for everyone in {orgName || 'your organisation'}: reorder, rename, group with
        dividers, and hide what your team doesn’t use.
      </p>
      <p className="text-xs text-amber-400/90 mb-5 flex gap-2">
        <AlertCircle className="w-4 h-4 shrink-0 mt-px" aria-hidden />
        <span>
          Hiding an item removes the link, not the access — a member can still open a hidden page by its address or
          from search. To restrict what a role can do, use Access Policy.
        </span>
      </p>

      <OptionGroup label="Main navigation">
        <ul className="space-y-2">
          {rows.map((row, i) => {
            const pinned = row.id === PINNED_NAV_ID;
            return (
              <li key={row.id}>
                {row.dividerBefore && i > 0 && <div className="h-px bg-slate-700/60 mb-2" aria-hidden />}
                <div className={`flex flex-wrap items-center gap-2 rounded-xl border border-slate-800/60 bg-slate-900/50 p-2 ${row.hidden ? 'opacity-60' : ''}`}>
                  <button onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${row.defaultLabel} up`} className={iconBtn}>
                    <ChevronUp className="w-4 h-4" />
                  </button>
                  <button onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move ${row.defaultLabel} down`} className={iconBtn}>
                    <ChevronDown className="w-4 h-4" />
                  </button>
                  <input
                    type="text"
                    value={row.label}
                    onChange={(e) => patchRow(row.id, { label: e.target.value.slice(0, NAV_LABEL_MAX) })}
                    onBlur={() => { if (!row.label.trim()) patchRow(row.id, { label: row.defaultLabel }); }}
                    aria-label={`Label for ${row.defaultLabel}`}
                    className="flex-1 min-w-[8rem] bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 min-h-[44px]"
                  />
                  {row.label.trim() !== row.defaultLabel && (
                    <span className="text-[11px] text-slate-500">was “{row.defaultLabel}”</span>
                  )}
                  <label className="flex items-center gap-2 text-xs text-slate-400 min-h-[44px] px-1">
                    <input type="checkbox" checked={row.dividerBefore} disabled={i === 0}
                      onChange={(e) => patchRow(row.id, { dividerBefore: e.target.checked })}
                      className="w-4 h-4 rounded accent-emerald-500 disabled:opacity-40" />
                    Divider above
                  </label>
                  <button
                    onClick={() => patchRow(row.id, { hidden: !row.hidden })}
                    disabled={pinned}
                    aria-pressed={row.hidden}
                    title={pinned ? 'Settings is always shown — it is where this layout is edited' : undefined}
                    className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold transition-colors disabled:opacity-40 ${row.hidden ? 'border-amber-500/40 text-amber-300 bg-amber-500/10' : 'border-slate-700/60 text-slate-400 hover:text-slate-100'}`}
                  >
                    {pinned ? 'Always shown' : row.hidden ? 'Hidden' : 'Shown'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <button onClick={resetSidebar}
          className="mt-3 flex items-center gap-2 text-slate-400 border border-slate-700/60 px-4 py-2.5 rounded-xl text-sm font-semibold hover:text-slate-200 transition-all min-h-[44px]">
          <RotateCcw className="w-4 h-4" /> Platform default
        </button>
      </OptionGroup>

      <div className="mt-6">
        <label htmlFor="tenant-landing" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Page after sign-in</label>
        <select
          id="tenant-landing"
          value={landingValue}
          onChange={(e) => setLanding(e.target.value)}
          className="w-full sm:w-72 bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 min-h-[44px]"
        >
          <option value="">Platform default (Projects)</option>
          {landingOptions.map((r) => <option key={r.id} value={r.id}>{r.label.trim() || r.defaultLabel}</option>)}
        </select>
        <p className="text-[11px] text-slate-500 mt-1.5">A member who can’t see the chosen page lands on Projects instead.</p>
      </div>

      <div className="mt-6 space-y-4">
        <p className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Category rails</p>
        <p className="text-[11px] text-slate-500 -mt-2">
          Arrange a rail the way you want it on its own page (Arrange button), then capture it here as your
          organisation’s default. “Locked” stops members re-arranging it; unlock it first if you need to change it.
        </p>
        {RAIL_META.map((m) => {
          const rail = rails[m.name];
          const hasDefault = rail.order !== null || rail.hidden.length > 0;
          return (
            <div key={m.name} className="rounded-xl border border-slate-800/60 bg-slate-900/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-slate-200">{m.title}</p>
                  <p className="text-[11px] text-slate-500">
                    {hasDefault
                      ? `Organisation default set${rail.order ? ` · ${rail.order.length} ordered` : ''}${rail.hidden.length ? ` · ${rail.hidden.length} hidden` : ''}`
                      : 'Platform default'}
                  </p>
                </div>
                <div className="w-full sm:w-64">
                  <ToggleRow
                    options={RAIL_MODE_OPTIONS}
                    value={rail.mode}
                    onChange={(v) => setRails((r) => ({ ...r, [m.name]: { ...r[m.name], mode: v as RailMode } }))}
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2 mt-3">
                <button
                  onClick={() => setRails((r) => ({ ...r, [m.name]: { ...r[m.name], order: prefs[m.orderKey], hidden: [...prefs[m.hiddenKey]] } }))}
                  className="flex items-center gap-2 bg-slate-800/60 text-slate-200 border border-slate-700/60 px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-slate-800 transition-all min-h-[44px]">
                  <Copy className="w-4 h-4" /> Use my current arrangement
                </button>
                {hasDefault && (
                  <button
                    onClick={() => setRails((r) => ({ ...r, [m.name]: { ...r[m.name], order: null, hidden: [] } }))}
                    className="flex items-center gap-2 text-slate-400 border border-slate-700/60 px-4 py-2.5 rounded-xl text-sm font-semibold hover:text-slate-200 transition-all min-h-[44px]">
                    <RotateCcw className="w-4 h-4" /> Clear default
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex justify-end pt-5">
        <button onClick={save} disabled={saving}
          className="flex items-center gap-2 bg-emerald-500/10 text-emerald-400 px-5 py-2.5 rounded-xl text-sm font-semibold hover:bg-emerald-500/20 border border-emerald-500/30 transition-all disabled:opacity-50 min-h-[44px]">
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save navigation layout'}
        </button>
      </div>
    </Section>
  );
}

// Authority profile — declares the tenant as a permit authority.
// Admin-only. Shown to any admin so they can opt their tenant in;
// configuring this does not by itself make existing users authority
// members — admin still has to flip is_permit_authority on each
// inspector/reviewer via the Team page.
// ── Pricing Engine (admin) ─────────────────────────────────────────────────
// Plug real supplier pricing into the platform so Find-a-Retailer estimates
// show the org's actual numbers instead of industry averages. CSV upload is
// live; webhook/REST endpoints register now and execute in a later phase.
function PricingEngineSection() {
  const [sources, setSources] = useState<PricingSourceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const csvRef = useRef<HTMLInputElement>(null);
  const [epKind, setEpKind] = useState<'webhook' | 'api'>('webhook');
  const [epName, setEpName] = useState('');
  const [epUrl, setEpUrl] = useState('');

  const load = () => {
    api.pricingListSources()
      .then((r) => setSources(r.sources))
      .catch(() => { /* best-effort hydrate */ })
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  const uploadCsv = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    file.text()
      .then(async (csv) => {
        try {
          const name = file.name.replace(/\.csv$/i, '').trim() || 'Price list';
          const r = await api.pricingUploadCsv(name, csv);
          toast.success(`Imported ${r.itemCount} price${r.itemCount === 1 ? '' : 's'}${r.skipped ? ` (skipped ${r.skipped})` : ''}.`);
          load();
        } catch { /* api.request surfaced the error toast */ }
      })
      .catch(() => toast.error('Could not read that file.'))
      .finally(() => setBusy(false));
  };

  const registerEndpoint = async () => {
    if (!epName.trim()) { toast.error('Give the source a name.'); return; }
    if (!/^https:\/\/.+/i.test(epUrl.trim())) { toast.error('Enter a valid https:// endpoint URL.'); return; }
    setBusy(true);
    try {
      await api.pricingAddSource(epKind, epName.trim(), epUrl.trim());
      toast.success('Endpoint registered. Live activation ships in a later release.');
      setEpName(''); setEpUrl('');
      load();
    } catch { /* toast surfaced */ } finally { setBusy(false); }
  };

  const toggleSource = async (s: PricingSourceRow) => {
    setBusy(true);
    try {
      await api.pricingUpdateSource(s.id, { status: s.status === 'active' ? 'disabled' : 'active' });
      load();
    } catch { /* toast surfaced */ } finally { setBusy(false); }
  };

  const removeSource = async (s: PricingSourceRow) => {
    if (!confirm(`Remove "${s.name}" and any prices it added?`)) return;
    setBusy(true);
    try { await api.pricingDeleteSource(s.id); toast.success('Pricing source removed.'); load(); }
    catch { /* toast surfaced */ } finally { setBusy(false); }
  };

  const activeItems = sources.filter((s) => s.status === 'active').reduce((n, s) => n + (s.item_count || 0), 0);

  if (loading) return null;

  return (
    <Section icon={<Tag className="w-5 h-5 text-amber-400" />} title="Pricing Engine">
      <p className="text-xs text-slate-500 mb-4">
        Plug real supplier pricing into the platform so the Find-a-Retailer estimate shows your organisation’s
        actual numbers instead of industry averages. Until a source is active, estimates stay a disclaimed
        ballpark and users are told to have their retailer configure integrations.
      </p>

      <div className={`flex items-start gap-2 px-3 py-2 mb-5 rounded-lg border text-xs ${
        activeItems > 0
          ? 'bg-emerald-500/5 border-emerald-500/25 text-emerald-300'
          : 'bg-slate-800/40 border-slate-700/40 text-slate-400'
      }`}>
        {activeItems > 0
          ? <><Check className="w-4 h-4 flex-shrink-0 mt-0.5" /><span><b>{activeItems.toLocaleString()}</b> price{activeItems === 1 ? '' : 's'} feeding live estimates.</span></>
          : <><AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" /><span>No active pricing yet — estimates use industry averages. Upload a price list to go live.</span></>}
      </div>

      {/* CSV upload — LIVE */}
      <div className="rounded-xl border border-slate-700/50 bg-slate-900/40 p-4 mb-3">
        <div className="flex items-center gap-2 mb-1.5">
          <Upload className="w-4 h-4 text-emerald-400" />
          <h4 className="text-sm font-bold text-white">Upload a price list (CSV)</h4>
          <span className="text-[9px] font-bold uppercase tracking-wider text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 rounded-full">Live</span>
        </div>
        <p className="text-xs text-slate-500 mb-3">
          Required columns <span className="font-mono text-slate-400">category</span>, <span className="font-mono text-slate-400">unit_price</span>.
          Optional <span className="font-mono text-slate-400">system_type</span>, <span className="font-mono text-slate-400">tonnage</span>, <span className="font-mono text-slate-400">model</span>, <span className="font-mono text-slate-400">description</span>, <span className="font-mono text-slate-400">unit</span>, <span className="font-mono text-slate-400">match_key</span>.
          Equipment rows with system_type + tonnage feed the estimate automatically.
        </p>
        <input ref={csvRef} type="file" accept=".csv,text/csv" onChange={uploadCsv} className="hidden" />
        <button disabled={busy} onClick={() => csvRef.current?.click()}
          className="flex items-center gap-1.5 text-xs font-bold text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 rounded-lg transition-colors disabled:opacity-50">
          <Upload className="w-3.5 h-3.5" /> Choose CSV
        </button>
      </div>

      {/* Webhook / API — registered now, activation later */}
      <div className="rounded-xl border border-slate-700/50 bg-slate-900/40 p-4 mb-4">
        <div className="flex items-center gap-2 mb-1.5">
          <Webhook className="w-4 h-4 text-sky-400" />
          <h4 className="text-sm font-bold text-white">Connect a live source (webhook / API)</h4>
          <span className="text-[9px] font-bold uppercase tracking-wider text-amber-400 bg-amber-500/10 border border-amber-500/25 px-1.5 py-0.5 rounded-full">Activation coming</span>
        </div>
        <p className="text-xs text-slate-500 mb-3">
          Register a supplier’s inventory-pricing endpoint now; live polling + secure credentials arrive in a later release.
        </p>
        <div className="flex flex-col sm:flex-row gap-2">
          <select value={epKind} onChange={(e) => setEpKind(e.target.value as 'webhook' | 'api')}
            className="bg-slate-900/70 border border-slate-700/50 rounded-xl py-2 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40">
            <option value="webhook">Webhook</option>
            <option value="api">REST API</option>
          </select>
          <input value={epName} onChange={(e) => setEpName(e.target.value)} placeholder="Source name"
            className="flex-1 min-w-0 bg-slate-900/70 border border-slate-700/50 rounded-xl py-2 px-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500/40" />
          <input value={epUrl} onChange={(e) => setEpUrl(e.target.value)} placeholder="https://supplier.example/pricing"
            className="flex-[2] min-w-0 bg-slate-900/70 border border-slate-700/50 rounded-xl py-2 px-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500/40" />
          <button disabled={busy} onClick={registerEndpoint}
            className="flex items-center justify-center gap-1.5 text-xs font-bold text-sky-400 hover:text-sky-300 bg-sky-500/10 border border-sky-500/30 px-3 py-2 rounded-xl transition-colors disabled:opacity-50">
            <Plus className="w-3.5 h-3.5" /> Register
          </button>
        </div>
      </div>

      {sources.length > 0 && (
        <div className="space-y-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 ml-1">Configured sources</p>
          {sources.map((s) => (
            <div key={s.id} className="flex items-center gap-3 px-3 py-2.5 rounded-lg bg-slate-900/40 border border-slate-800/50 flex-wrap">
              {s.kind === 'csv'
                ? <Upload className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                : <Webhook className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />}
              <span className="font-bold text-slate-200 text-sm flex-1 min-w-0 truncate">{s.name}</span>
              <span className="text-[10px] text-slate-500 font-mono uppercase">{s.kind}</span>
              {s.kind === 'csv' && <span className="text-[10px] text-slate-500 font-mono">{s.item_count} item{s.item_count === 1 ? '' : 's'}</span>}
              <PricingStatusPill status={s.status} />
              {s.kind === 'csv' && (
                <button disabled={busy} onClick={() => toggleSource(s)}
                  className="text-[10px] font-bold uppercase tracking-wider text-slate-400 hover:text-white px-2 py-1 rounded-lg hover:bg-slate-800/60 disabled:opacity-50">
                  {s.status === 'active' ? 'Disable' : 'Enable'}
                </button>
              )}
              <button disabled={busy} onClick={() => removeSource(s)} title="Remove" className="text-slate-400 hover:text-red-400 disabled:opacity-50">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function PricingStatusPill({ status }: { status: string }) {
  const map: Record<string, string> = {
    active: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25',
    pending: 'text-amber-300 bg-amber-500/10 border-amber-500/25',
    disabled: 'text-slate-400 bg-slate-700/30 border-slate-600/40',
  };
  const label = status === 'pending' ? 'Not live' : status;
  return <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full border ${map[status] ?? map.disabled}`}>{label}</span>;
}

function AuthorityProfileSection() {
  const [authorityType, setAuthorityType] = useState<string | null>(null);
  const [authorityTitle, setAuthorityTitle] = useState('');
  const [statesText, setStatesText] = useState('');
  const [countiesText, setCountiesText] = useState('');
  const [zipsText, setZipsText] = useState('');
  const [intakeNotes, setIntakeNotes] = useState('');
  const [intakeEmail, setIntakeEmail] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.authorityGetProfile()
      .then((r) => {
        setAuthorityType(r.authority.authorityType);
        setAuthorityTitle(r.authority.authorityTitle ?? '');
        setStatesText(r.authority.jurisdictionStates.join(', '));
        setCountiesText(r.authority.jurisdictionCounties.join('\n'));
        setZipsText(r.authority.jurisdictionZips.join(', '));
        setIntakeNotes(r.authority.intakeNotes ?? '');
        setIntakeEmail(r.authority.intakeEmail ?? '');
      })
      .catch(() => { /* best-effort hydrate; defaults stay */ })
      .finally(() => setLoading(false));
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      await api.authorityPutProfile({
        authorityType,
        authorityTitle: authorityTitle.trim() || null,
        jurisdictionStates: statesText.split(',').map(s => s.trim().toUpperCase()).filter(Boolean),
        jurisdictionCounties: countiesText.split('\n').map(s => s.trim()).filter(Boolean),
        jurisdictionZips: zipsText.split(',').map(s => s.trim()).filter(s => /^\d{5}$/.test(s)),
        intakeNotes: intakeNotes.trim() || null,
        intakeEmail: intakeEmail.trim() || null,
      });
      toast.success('Authority profile saved.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save authority profile.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return null;

  const isConfigured = !!authorityType;

  return (
    <Section icon={<ShieldCheck className="w-5 h-5 text-amber-400" />} title="Authority Profile">
      <p className="text-xs text-slate-500 mb-4">
        Configure your tenant as a permit authority — code enforcement, building department, fire marshal, plan reviewer, etc.
        After saving here, designate which of your team members can act on incoming submissions via the <a href="/team" className="text-amber-400 hover:underline">Team page</a> (toggle "Permit Authority" on each member).
      </p>

      {!isConfigured && (
        <div className="flex items-start gap-2 px-3 py-2 mb-4 rounded-lg bg-slate-800/40 border border-slate-700/40 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-slate-500 flex-shrink-0 mt-0.5" />
          <span>Not configured. Pick an authority type below to opt in. Most tenants leave this off — only municipalities and code-enforcement contractors need it.</span>
        </div>
      )}

      <OptionGroup label="Authority Type">
        <select
          value={authorityType ?? ''}
          onChange={(e) => setAuthorityType(e.target.value || null)}
          className="w-full bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
        >
          <option value="">Not an authority</option>
          <option value="building_dept">Building Department</option>
          <option value="fire_marshal">Fire Marshal</option>
          <option value="zoning">Zoning</option>
          <option value="mechanical">Mechanical</option>
          <option value="plumbing">Plumbing</option>
          <option value="electrical">Electrical</option>
          <option value="environmental">Environmental</option>
          <option value="general">General (multi-discipline)</option>
        </select>
      </OptionGroup>

      <OptionGroup label="Display Title (how submitters see your reviewers)">
        <input
          value={authorityTitle}
          onChange={(e) => setAuthorityTitle(e.target.value)}
          placeholder="e.g. Building Inspector, Code Enforcement Officer, Plan Reviewer"
          maxLength={120}
          className="w-full bg-slate-900/60 border border-slate-700/50 rounded-xl px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
        />
      </OptionGroup>

      <OptionGroup label="Jurisdiction — States (2-letter codes, comma-separated)">
        <input
          value={statesText}
          onChange={(e) => setStatesText(e.target.value)}
          placeholder="NY, NJ, CT"
          className="w-full bg-slate-900/60 border border-slate-700/50 rounded-xl px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40 font-mono"
        />
      </OptionGroup>

      <OptionGroup label="Jurisdiction — Counties (one per line, format “County, ST”)">
        <textarea
          value={countiesText}
          onChange={(e) => setCountiesText(e.target.value)}
          rows={3}
          placeholder={'Onondaga, NY\nOswego, NY'}
          className="w-full bg-slate-900/60 border border-slate-700/50 rounded-xl px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40 font-mono resize-y"
        />
      </OptionGroup>

      <OptionGroup label="Jurisdiction — ZIP codes (5-digit, comma-separated)">
        <textarea
          value={zipsText}
          onChange={(e) => setZipsText(e.target.value)}
          rows={2}
          placeholder="13202, 13203, 13204"
          className="w-full bg-slate-900/60 border border-slate-700/50 rounded-xl px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40 font-mono resize-y"
        />
      </OptionGroup>

      <OptionGroup label="Intake Process Notes (visible to submitters before they submit)">
        <textarea
          value={intakeNotes}
          onChange={(e) => setIntakeNotes(e.target.value)}
          rows={4}
          placeholder="Describe any steps required beyond the digital submission itself — e.g. site visit, hard-copy plans, fee payment, scheduling phone number, response timeline."
          className="w-full bg-slate-900/60 border border-slate-700/50 rounded-xl px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40 resize-y"
        />
      </OptionGroup>

      <OptionGroup label="Intake Notification Email (optional — Phase 2 email delivery target)">
        <input
          type="email"
          value={intakeEmail}
          onChange={(e) => setIntakeEmail(e.target.value)}
          placeholder="permits@yourdept.gov"
          className="w-full bg-slate-900/60 border border-slate-700/50 rounded-xl px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40 font-mono"
        />
      </OptionGroup>

      <div className="mt-4 flex justify-end">
        <button
          onClick={save}
          disabled={saving}
          className="flex items-center gap-2 bg-amber-500/10 text-amber-400 border border-amber-500/30 px-5 py-2.5 rounded-xl text-sm font-bold hover:bg-amber-500/20 transition-all disabled:opacity-50"
        >
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save Authority Profile'}
        </button>
      </div>
    </Section>
  );
}

// ── Access Policy ─────────────────────────────────────────────────────────────
// Tenant admin (or L0) decides which roles can reach the compliance /
// forensic surfaces. Defaults implement "Option C":
//   versionView=viewer (everyone with org access — it's their own work)
//   versionRestore=admin (destructive overwrite stays with admins + L0)
//   auditView=admin (oversight tool, not a working tool)
// The server re-enforces this on every request; this editor is the
// owner's control surface.
const ROLE_OPTIONS: { value: 'viewer' | 'tech' | 'engineer' | 'admin'; label: string }[] = [
  { value: 'viewer', label: 'Everyone (viewer+)' },
  { value: 'tech', label: 'Tech and up' },
  { value: 'engineer', label: 'Engineer and up' },
  { value: 'admin', label: 'Admin only' },
];

function AccessPolicySection() {
  const storePolicy = useAccessPolicyStore((s) => s.policy);
  const refreshPolicy = useAccessPolicyStore((s) => s.refresh);

  const [versionView, setVersionView] = useState<string>('viewer');
  const [versionRestore, setVersionRestore] = useState<string>('admin');
  const [auditView, setAuditView] = useState<string>('admin');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.getAccessPolicy();
        if (cancelled) return;
        setVersionView(res.policy.versionView);
        setVersionRestore(res.policy.versionRestore);
        setAuditView(res.policy.auditView);
      } catch {
        // Fall back to whatever the store cached, else Option C defaults.
        if (storePolicy && !cancelled) {
          setVersionView(storePolicy.versionView);
          setVersionRestore(storePolicy.versionRestore);
          setAuditView(storePolicy.auditView);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      await api.setAccessPolicy({
        versionView: versionView as 'viewer' | 'tech' | 'engineer' | 'admin',
        versionRestore: versionRestore as 'viewer' | 'tech' | 'engineer' | 'admin',
        auditView: auditView as 'viewer' | 'tech' | 'engineer' | 'admin',
      });
      // Refresh the cached capabilities so gated UI updates immediately
      // for the admin's own session if they changed their own access.
      await refreshPolicy();
      toast.success('Access policy updated.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save access policy');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return null;

  return (
    <Section icon={<Lock className="w-5 h-5 text-emerald-400" />} title="Access Policy">
      <p className="text-xs text-slate-500 mb-4">
        Control which roles can reach compliance and forensic surfaces. The server enforces this on every request — these
        controls are the source of truth. Platform owners (L0) always have full access regardless of these settings.
      </p>

      <OptionGroup label="Version history — view & preview">
        <select
          value={versionView}
          onChange={(e) => setVersionView(e.target.value)}
          className="w-full bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
        >
          {ROLE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <p className="text-[11px] text-slate-500 mt-1.5">
          Who can open the CAD version history and preview prior saves. Default: everyone — it's their own work.
        </p>
      </OptionGroup>

      <OptionGroup label="Version restore (destructive — overwrites the live drawing)">
        <select
          value={versionRestore}
          onChange={(e) => setVersionRestore(e.target.value)}
          className="w-full bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
        >
          {ROLE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <p className="text-[11px] text-slate-500 mt-1.5">
          Who can roll a drawing back to a prior version. Default: admin only — restore overwrites current work.
        </p>
      </OptionGroup>

      <OptionGroup label="Audit log — page & per-entity activity">
        <select
          value={auditView}
          onChange={(e) => setAuditView(e.target.value)}
          className="w-full bg-slate-900/80 border border-slate-700/50 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
        >
          {ROLE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <p className="text-[11px] text-slate-500 mt-1.5">
          Who can open the audit log and per-entity activity views. Default: admin only — it's an oversight tool.
          Below this threshold the surface is hidden entirely, not degraded.
        </p>
      </OptionGroup>

      <div className="flex justify-end pt-2">
        <button
          onClick={save}
          disabled={saving}
          className="flex items-center gap-2 bg-emerald-500/10 text-emerald-400 px-5 py-2.5 rounded-xl text-sm font-semibold hover:bg-emerald-500/20 border border-emerald-500/30 transition-all disabled:opacity-50 min-h-[44px]"
        >
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save access policy'}
        </button>
      </div>
    </Section>
  );
}

// ── Notification Preferences (every member) ─────────────────────────────────
// The member's own control: the master Alerts (DND) switch + a per-kind toggle
// for each notification type. Kinds the org forces on/off render locked, with
// the org's decision shown — the member can't override those.
function NotificationPreferencesSection() {
  const enabled = useNotificationStore((s) => s.enabled);
  const setEnabled = useNotificationStore((s) => s.setEnabled);
  const userPrefs = useNotificationStore((s) => s.userPrefs);
  const setUserPref = useNotificationStore((s) => s.setUserPref);
  const orgPolicy = useNotificationStore((s) => s.orgPolicy);
  const refreshOrgPolicy = useNotificationStore((s) => s.refreshOrgPolicy);

  // Freshen the org policy on open so the lock states reflect the admin's
  // current choices, even if the session cache is stale.
  useEffect(() => { void refreshOrgPolicy(); }, [refreshOrgPolicy]);

  return (
    <Section icon={<Bell className="w-5 h-5 text-cyan-400" />} title="Notification Preferences">
      <p className="text-xs text-slate-500 mb-4">
        Choose which notifications you receive and whether alerts interrupt you. Some kinds may be required or disabled
        by your organization — those are locked here.
      </p>

      <div className="mb-2">
        <SwitchOption
          label="Alerts"
          description="Master switch. When off, notifications still collect quietly but nothing pings or animates the bell (Do Not Disturb)."
          checked={enabled}
          onChange={setEnabled}
        />
      </div>

      <div className="h-px bg-slate-800/60 my-3" />

      <OptionGroup label="Notification types">
        <div className="space-y-0.5">
          {NOTIFICATION_KIND_META.map((m) => {
            const mode = orgPolicy[m.kind] ?? 'user_choice';
            if (mode !== 'user_choice') {
              const on = resolveDelivery(mode, userPrefs[m.kind] ?? true);
              return (
                <div key={m.kind} className="flex items-center justify-between py-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white flex items-center gap-1.5">
                      {m.label}
                      <Lock className="w-3 h-3 text-amber-400/80" />
                    </p>
                    <p className="text-xs text-slate-500">
                      {mode === 'forced_on'
                        ? 'Required by your organization — always on.'
                        : 'Turned off by your organization.'}
                    </p>
                  </div>
                  <span className={`shrink-0 text-[11px] font-bold uppercase tracking-wide px-2 py-1 rounded-md ${on ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-700/50 text-slate-400'}`}>
                    {on ? 'On' : 'Off'}
                  </span>
                </div>
              );
            }
            return (
              <SwitchOption
                key={m.kind}
                label={m.label}
                description={m.description}
                checked={userPrefs[m.kind] ?? true}
                onChange={(v) => setUserPref(m.kind, v)}
              />
            );
          })}
        </div>
      </OptionGroup>
    </Section>
  );
}

// ── Organization Notification Policy (tenant admin / L0) ─────────────────────
// The admin ultimately decides. Per kind: require it, disable it, or leave it
// to each member. Server-backed + audited; members can only change the kinds
// left to them.
const NOTIFICATION_MODE_OPTIONS = [
  { value: 'user_choice', label: 'Members choose' },
  { value: 'forced_on', label: 'Always on' },
  { value: 'forced_off', label: 'Always off' },
];

function defaultNotificationPolicy(): NotificationPolicy {
  return { calc: 'user_choice', permit: 'user_choice', team: 'user_choice', community: 'user_choice', security: 'user_choice', system: 'user_choice' };
}

function NotificationPolicySection() {
  const refreshOrgPolicy = useNotificationStore((s) => s.refreshOrgPolicy);
  const [policy, setPolicy] = useState<NotificationPolicy>(defaultNotificationPolicy);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.getNotificationPolicy();
        if (!cancelled) setPolicy({ ...defaultNotificationPolicy(), ...res.policy });
      } catch {
        // Keep neutral defaults; the server still governs.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      await api.setNotificationPolicy(policy);
      // Refresh the store's cached policy so THIS admin's own delivery reflects
      // the change immediately (e.g. they just forced a kind off for the org).
      await refreshOrgPolicy();
      toast.success('Notification policy updated.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save notification policy');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return null;

  return (
    <Section icon={<ShieldCheck className="w-5 h-5 text-amber-400" />} title="Organization Notification Policy">
      <p className="text-xs text-slate-500 mb-4">
        You decide notifications for everyone in your organization. For each type, require it (Always on), disable it
        (Always off), or leave it to each member (Members choose). The server enforces this — members can only change the
        types you leave to them. Platform owners (L0) can adjust any organization.
      </p>

      <div className="space-y-4">
        {NOTIFICATION_KIND_META.map((m) => (
          <OptionGroup key={m.kind} label={m.label}>
            <ToggleRow
              options={NOTIFICATION_MODE_OPTIONS}
              value={policy[m.kind]}
              onChange={(v) => setPolicy((p) => ({ ...p, [m.kind]: v as PolicyMode }))}
            />
            <p className="text-[11px] text-slate-500 mt-1.5">{m.description}</p>
          </OptionGroup>
        ))}
      </div>

      <div className="flex justify-end pt-4">
        <button
          onClick={save}
          disabled={saving}
          className="flex items-center gap-2 bg-emerald-500/10 text-emerald-400 px-5 py-2.5 rounded-xl text-sm font-semibold hover:bg-emerald-500/20 border border-emerald-500/30 transition-all disabled:opacity-50 min-h-[44px]"
        >
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save notification policy'}
        </button>
      </div>
    </Section>
  );
}
