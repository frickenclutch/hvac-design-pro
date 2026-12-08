import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Sun, Moon, Cloud, CloudSun, CloudMoon, CloudFog, CloudRain, CloudSnow, CloudHail, CloudLightning, Wind,
  MapPin, LocateFixed, Radar, Check, Droplets,
} from 'lucide-react';
import { usePreferencesStore, type StoreMode } from '../stores/usePreferencesStore';
import { useLocalContextStore } from '../stores/useLocalContextStore';
import {
  formatStoreAddress,
  formatStoreLine,
  formatTemp,
  formatWind,
  thermalBand,
  type ThermalBand,
  type WeatherKind,
  type WeatherNow,
} from '../lib/storeLocations';

// The weather orb — a small glass sphere beside the brand mark showing the
// current conditions and temperature at the member's store (or, for a tenant
// with no stores, wherever the network places them). Its tint runs cold → hot
// with the outdoor temperature, like the thermostat ambience behind the brand.
//
// It is also where a member says which store is theirs: the panel it opens
// lists the tenant's stores. Decoration only — it renders nothing at all when
// there is neither weather nor a store list to show.

const PANEL_WIDTH = 300;

/** The icon for the conditions — or a map pin when there is no weather to show. */
function WeatherGlyph({ weather, className }: { weather: WeatherNow | null; className: string }) {
  if (!weather) return <MapPin className={className} aria-hidden />;
  const day = weather.isDaytime;
  const icons: Record<WeatherKind, React.ReactNode> = {
    clear: day ? <Sun className={className} aria-hidden /> : <Moon className={className} aria-hidden />,
    partly: day ? <CloudSun className={className} aria-hidden /> : <CloudMoon className={className} aria-hidden />,
    cloudy: <Cloud className={className} aria-hidden />,
    fog: <CloudFog className={className} aria-hidden />,
    rain: <CloudRain className={className} aria-hidden />,
    snow: <CloudSnow className={className} aria-hidden />,
    sleet: <CloudHail className={className} aria-hidden />,
    storm: <CloudLightning className={className} aria-hidden />,
    wind: <Wind className={className} aria-hidden />,
  };
  return icons[weather.kind];
}

// Full class strings (not built up from parts) so Tailwind can see them.
const BAND_GLASS: Record<ThermalBand, string> = {
  frigid: 'from-indigo-300/70 via-indigo-500/35 to-slate-950 ring-indigo-300/50',
  cold: 'from-sky-300/70 via-sky-500/30 to-slate-950 ring-sky-300/50',
  mild: 'from-emerald-300/60 via-emerald-500/25 to-slate-950 ring-emerald-300/45',
  warm: 'from-amber-300/70 via-amber-500/30 to-slate-950 ring-amber-300/50',
  hot: 'from-orange-300/75 via-red-500/35 to-slate-950 ring-orange-300/55',
};
const NEUTRAL_GLASS = 'from-slate-300/50 via-slate-500/25 to-slate-950 ring-slate-400/40';

const BAND_INK: Record<ThermalBand, string> = {
  frigid: 'text-indigo-300',
  cold: 'text-sky-300',
  mild: 'text-emerald-300',
  warm: 'text-amber-300',
  hot: 'text-orange-300',
};

interface Props {
  /** `sidebar` / `collapsed` sit beside or under the brand mark; `compact` is
   *  the mobile top bar. */
  variant: 'sidebar' | 'collapsed' | 'compact';
}

export default function WeatherOrb({ variant }: Props) {
  const context = useLocalContextStore((s) => s.context);
  const refresh = useLocalContextStore((s) => s.refresh);
  const units = usePreferencesStore((s) => s.units);
  const showWeather = usePreferencesStore((s) => s.weatherOrb);

  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    let left = variant === 'compact' ? rect.right - PANEL_WIDTH : rect.left;
    if (left + PANEL_WIDTH > window.innerWidth - 8) left = window.innerWidth - PANEL_WIDTH - 8;
    if (left < 8) left = 8;
    setPos({ top: rect.bottom + 8, left });
  }, [variant]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  // Close on outside click / Escape (focus returns to the orb).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Opening the panel is the strongest "what's it like right now" signal.
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  const weather = showWeather ? context?.weather ?? null : null;
  const hasStores = (context?.storeCount ?? 0) > 0;
  // Nothing to show and nothing to choose → no orb at all.
  if (!weather && !hasStores) return null;

  const band = weather ? thermalBand(weather.tempF) : null;
  const temp = weather ? formatTemp(weather.tempF, units) : null;
  const where = context?.store ? formatStoreLine(context.store) : context?.place ?? null;
  const label = weather
    ? `Weather${where ? ` at ${where}` : ''}: ${temp}, ${weather.condition || 'conditions unavailable'}. Open details.`
    : `Your store${where ? `: ${where}` : ''}. Choose a store.`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={weather ? `${temp} · ${weather.condition}${where ? ` · ${where}` : ''}` : where ?? 'Choose your store'}
        className={`theme-scope-dark group relative shrink-0 min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${variant === 'sidebar' ? '-mr-2' : ''}`}
      >
        {/* The sphere: a lit-from-above glass ball, tinted by temperature. The
            solid base keeps the translucent tint dark on a light sidebar. */}
        <span
          aria-hidden
          className={`absolute inset-1 rounded-full bg-slate-950 bg-radial-[at_32%_24%] ring-1 shadow-[inset_0_1px_1px_rgba(255,255,255,0.35),inset_0_-3px_6px_rgba(0,0,0,0.55),0_2px_6px_rgba(0,0,0,0.5)] transition-transform duration-200 group-hover:scale-105 ${band ? BAND_GLASS[band] : NEUTRAL_GLASS}`}
        />
        <span aria-hidden className="absolute left-[11px] top-[8px] w-2.5 h-1.5 rounded-full bg-white/35 blur-[1.5px] -rotate-[28deg]" />
        <span className="relative z-10 flex flex-col items-center leading-none text-white">
          <WeatherGlyph weather={weather} className={temp ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
          {temp && <span className="mt-px text-[10px] font-bold tabular-nums tracking-tight">{temp}</span>}
        </span>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Local weather and store"
          className="fixed z-[9999] max-h-[min(78vh,620px)] rounded-2xl border border-slate-700/60 bg-slate-900/95 backdrop-blur-xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 flex flex-col"
          style={{ top: pos.top, left: pos.left, width: PANEL_WIDTH }}
        >
          <WeatherSummary weather={weather} weatherOff={!showWeather} where={where} address={context?.store ? formatStoreAddress(context.store) : ''} band={band} />
          {hasStores && <StorePicker onPicked={() => { setOpen(false); triggerRef.current?.focus(); }} />}
        </div>,
        document.body,
      )}
    </>
  );
}

function WeatherSummary({ weather, weatherOff, where, address, band }: {
  weather: WeatherNow | null;
  weatherOff: boolean;
  where: string | null;
  address: string;
  band: ThermalBand | null;
}) {
  const units = usePreferencesStore((s) => s.units);
  return (
    <div className="px-4 pt-4 pb-3 border-b border-slate-800/60">
      <div className="flex items-center gap-3">
        <WeatherGlyph weather={weather} className={`w-9 h-9 shrink-0 ${band ? BAND_INK[band] : 'text-slate-400'}`} />
        <div className="min-w-0">
          {weather ? (
            <>
              <p className="text-2xl font-bold text-white leading-none tabular-nums">
                {formatTemp(weather.tempF, units)}{units === 'metric' ? 'C' : 'F'}
              </p>
              <p className="text-sm text-slate-300 truncate mt-1">{weather.condition || 'Current conditions'}</p>
            </>
          ) : (
            <p className="text-sm text-slate-300">
              {weatherOff ? 'Weather is switched off in Settings → Appearance.' : 'Weather isn’t available for this location right now.'}
            </p>
          )}
        </div>
      </div>
      {where && <p className="mt-3 text-sm font-semibold text-slate-200 truncate">{where}</p>}
      {address && <p className="text-xs text-slate-400 truncate">{address}</p>}
      {weather && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
          {weather.windMph !== null && (
            <span className="inline-flex items-center gap-1"><Wind className="w-3.5 h-3.5" aria-hidden /> {formatWind(weather.windMph, units)}</span>
          )}
          {weather.humidity !== null && (
            <span className="inline-flex items-center gap-1"><Droplets className="w-3.5 h-3.5" aria-hidden /> {weather.humidity}% humidity</span>
          )}
        </p>
      )}
      {weather && <p className="mt-2 text-[11px] text-slate-500">National Weather Service forecast for this hour.</p>}
    </div>
  );
}

function StorePicker({ onPicked }: { onPicked: () => void }) {
  const locations = useLocalContextStore((s) => s.locations);
  const loaded = useLocalContextStore((s) => s.locationsLoaded);
  const loadLocations = useLocalContextStore((s) => s.loadLocations);
  const context = useLocalContextStore((s) => s.context);
  const preciseError = useLocalContextStore((s) => s.preciseError);
  const mode = usePreferencesStore((s) => s.storeMode);
  const pickId = usePreferencesStore((s) => s.storePickId);
  const update = usePreferencesStore((s) => s.update);

  useEffect(() => { void loadLocations(); }, [loadLocations]);

  const choose = (next: StoreMode, storePickId: string | null = null) => {
    // The local-context store follows these preferences and re-resolves.
    update({ storeMode: next, storePickId });
    if (next !== 'precise') onPicked();
  };

  const matched = context?.store ?? null;
  const autoNote = mode === 'auto'
    ? matched
      ? context?.match === 'assigned' ? `Signed in at ${formatStoreLine(matched)}` : `Matched to ${formatStoreLine(matched)}`
      : 'No store on file for where you’re signed in'
    : 'Where you’re signed in — no permission needed';
  const preciseNote = mode === 'precise'
    ? preciseError ?? (matched ? `Matched to ${formatStoreLine(matched)}` : 'No store near this device')
    : 'More exact — your browser will ask first';

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2" role="radiogroup" aria-label="Your store">
      <p className="px-2 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Your store</p>
      <PickerRow icon={<Radar className="w-4 h-4" aria-hidden />} title="My store (automatic)" note={autoNote} checked={mode === 'auto'} onClick={() => choose('auto')} />
      <PickerRow icon={<LocateFixed className="w-4 h-4" aria-hidden />} title="Use this device’s location" note={preciseNote} checked={mode === 'precise'} onClick={() => choose('precise')} />
      <div className="h-px bg-slate-800/60 my-1.5 mx-2" />
      {!loaded && <p className="px-2 py-2 text-xs text-slate-500">Loading stores…</p>}
      {locations.stores.map((store) => (
        <PickerRow
          key={store.id}
          icon={<MapPin className="w-4 h-4" aria-hidden />}
          title={formatStoreLine(store)}
          note={[store.city, store.state].filter(Boolean).join(', ')}
          checked={mode === 'picked' && pickId === store.id}
          onClick={() => choose('picked', store.id)}
        />
      ))}
    </div>
  );
}

function PickerRow({ icon, title, note, checked, onClick }: {
  icon: React.ReactNode;
  title: string;
  note: string;
  checked: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 min-h-[44px] text-left transition-colors ${checked ? 'bg-emerald-500/10 text-emerald-300' : 'text-slate-300 hover:bg-slate-800/60'}`}
    >
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium truncate">{title}</span>
        {note && <span className="block text-[11px] text-slate-500 truncate">{note}</span>}
      </span>
      {checked && <Check className="w-4 h-4 shrink-0" aria-hidden />}
    </button>
  );
}
