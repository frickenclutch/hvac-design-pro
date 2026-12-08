import { useState, useEffect, useLayoutEffect, useRef, useMemo, lazy, Suspense, Fragment } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Link, useLocation, useNavigate } from 'react-router-dom';
import { Home, Settings, Users, LogOut, Thermometer, PenTool, Menu, X, Search, BookOpen, GitBranch, Sun, Globe, ShieldCheck, Activity, PackageCheck, FileText } from 'lucide-react';
import LandingPage from './pages/LandingPage';
import OnboardingPage from './pages/OnboardingPage';
import AuthPage from './pages/AuthPage';
import TermsPage from './pages/TermsPage';
import DemoPage from './pages/DemoPage';
import VerifyEmailPage from './pages/VerifyEmailPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import AuthCallbackPage from './pages/AuthCallbackPage';
// MFA pages run PRE-SESSION (no bearer yet), so they belong in the public
// route group alongside verify-email / forgot-password. Lazy-loaded.
const MfaChallengePage = lazy(() => import('./pages/MfaChallengePage'));
const MfaEnrollPage = lazy(() => import('./pages/MfaEnrollPage'));
import UserAvatarMenu from './components/UserAvatarMenu';
import hvacEmblem from './assets/brand/hvac-emblem.png';
import ErrorBoundary from './components/ErrorBoundary';
import ToastContainer from './components/ToastContainer';
import ImpersonationBanner from './components/ImpersonationBanner';
import TransferRequestNotice from './components/TransferRequestNotice';

// Lazy-load heavy pages (Three.js, jsPDF, Fabric.js stay out of initial bundle)
const Dashboard = lazy(() => import('./pages/Dashboard'));
const CadWorkspace = lazy(() => import('./pages/CadWorkspace'));
const ManualJCalculator = lazy(() => import('./pages/ManualJCalculator'));
const ManualDCalculator = lazy(() => import('./pages/ManualDCalculator'));
const AedAnalysis = lazy(() => import('./pages/AedAnalysis'));
const ManualSCalculator = lazy(() => import('./pages/ManualSCalculator'));
const CombinedReportPage = lazy(() => import('./pages/CombinedReportPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const UserGuidePage = lazy(() => import('./pages/UserGuidePage'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
const TeamPage = lazy(() => import('./pages/TeamPage'));
const CommunityPage = lazy(() => import('./pages/CommunityPage'));
const PermitsPage = lazy(() => import('./pages/PermitsPage'));
const AuditLogPage = lazy(() => import('./pages/AuditLogPage'));
// Mason — the AI assistant + one-tap feedback launcher. Lazy so his knowledge
// base stays out of the initial bundle, but mounted globally (see AppLayout)
// so a help/bug-report route rides along on every authenticated screen.
const Mason = lazy(() => import('./components/Mason'));
import type { MasonContext } from './components/Mason';
import { useAuthStore } from './features/auth/store/useAuthStore';
import { usePreferencesStore, reapplyTheme } from './stores/usePreferencesStore';
import { useAccessPolicyStore } from './stores/useAccessPolicyStore';
import { useNotificationStore } from './stores/useNotificationStore';
import { useBrandingStore, orgLogoUrl, PLATFORM_NAME } from './stores/useBrandingStore';
import { useNavLayoutStore } from './stores/useNavLayoutStore';
import { resolveSidebar, visibleSidebar, landingPath, DEFAULT_LANDING_PATH } from './lib/navLayout';
import { useLocalContextStore } from './stores/useLocalContextStore';
import { formatStoreTag } from './lib/storeLocations';
import WeatherOrb from './components/WeatherOrb';
import { useLogoSrc } from './lib/useLogoSrc';

// Icons for the main-nav registry (lib/navLayout.ts NAV_ITEMS), keyed by id.
const NAV_ICONS: Record<string, React.ReactNode> = {
  dashboard: <Home className="w-5 h-5" />,
  calculator: <Thermometer className="w-5 h-5" />,
  'manual-d': <GitBranch className="w-5 h-5" />,
  aed: <Sun className="w-5 h-5" />,
  'manual-s': <PackageCheck className="w-5 h-5" />,
  reports: <FileText className="w-5 h-5" />,
  cad: <PenTool className="w-5 h-5" />,
  team: <Users className="w-5 h-5" />,
  community: <Globe className="w-5 h-5" />,
  permits: <ShieldCheck className="w-5 h-5" />,
  'audit-log': <Activity className="w-5 h-5" />,
  settings: <Settings className="w-5 h-5" />,
  guide: <BookOpen className="w-5 h-5" />,
};
import { toast } from './stores/useToastStore';
import NotificationCenter from './components/NotificationCenter';
import SpotlightSearch, { SpotlightTrigger } from './features/spotlight/SpotlightSearch';
import SkipLinks from './components/accessibility/SkipLinks';
import A11yProvider from './components/accessibility/A11yProvider';

// The CAD workspace routes, matched exactly. A loose `includes('/cad')` also
// matched /permits/<id> and /community/<id> whenever the id began with "cad".
const CAD_ROUTE_RE = /^\/cad\/?$|^\/(?:platform\/)?project\/[^/]+\/cad\/?$/i;
const isCadPath = (pathname: string) => CAD_ROUTE_RE.test(pathname);

function App() {
  return (
    <A11yProvider>
      <BrowserRouter>
        <SkipLinks />
        <AppLayout />
      </BrowserRouter>
      <ToastContainer />
    </A11yProvider>
  );
}

function AppLayout() {
  const { isAuthenticated, organisation, user, logout, restoreSession } = useAuthStore();
  const isPlatformAdmin = !!user?.isPlatformAdmin;

  // Validate persisted session on mount
  useEffect(() => { restoreSession(); }, [restoreSession]);

  // Load the tenant's access-policy capabilities once authenticated so
  // the UI can hide surfaces the caller's role can't use. Reset on
  // logout so the next session doesn't inherit stale capabilities.
  const refreshAccessPolicy = useAccessPolicyStore((s) => s.refresh);
  const resetAccessPolicy = useAccessPolicyStore((s) => s.reset);
  useEffect(() => {
    if (isAuthenticated) {
      void refreshAccessPolicy();
      // Pull the server-side inbox and the org's notification policy. (The
      // store also refetches on a user-id change; this covers the
      // already-signed-in boot.)
      void useNotificationStore.getState().hydrate();
      void useNotificationStore.getState().refreshOrgPolicy();
      // Tenant branding — the store paints its cached copy at boot; this
      // confirms it against the server.
      void useBrandingStore.getState().refresh();
      void useNavLayoutStore.getState().refresh();
      // The member's store + the weather there (tagline line, weather orb).
      void useLocalContextStore.getState().refresh();
    } else {
      resetAccessPolicy();
      // Signed out: wear the sign-in tenant's look (its link, or the tenant
      // last used on this device) across the public pages.
      void useBrandingStore.getState().loadPublic();
    }
  }, [isAuthenticated, refreshAccessPolicy, resetAccessPolicy]);

  // ── Live capability reconciliation (Phase 1) ──────────────────────────
  // The server enforces role/status fresh on every request, so there is
  // no security gap here — this is purely so the UI adapts in place when
  // an admin (or L0) rotates someone's rank mid-session, instead of the
  // moved user seeing stale chrome until they happen to reload.
  //
  // Mechanism already exists: restoreSession() re-pulls /api/auth/me and
  // overwrites `user`; useAccessPolicyStore.refresh() re-pulls
  // capabilities. We just trigger them on a heartbeat + on tab-focus,
  // diff the result, and surface a non-disruptive toast on a real delta.
  // No forced logout. Failure-safe: restoreSession keeps the session on
  // network error (offline-PWA) and only clears on a real 401 (which is
  // exactly the correct UX for a just-deactivated user — they fall out
  // cleanly within a heartbeat); refresh() keeps last-good capabilities
  // on a failed poll. A `reconciling` ref coalesces focus+interval so we
  // never overlap.
  const reconcilingRef = useRef(false);
  useEffect(() => {
    if (!isAuthenticated) return;

    const snapshot = () => {
      const role = useAuthStore.getState().user?.role ?? null;
      const c = useAccessPolicyStore.getState().capabilities;
      return `${role}|${c.canViewAudit}|${c.canRestoreVersions}|${c.canViewVersions}|${c.canEditPolicy}`;
    };

    const reconcile = async () => {
      if (reconcilingRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      reconcilingRef.current = true;
      const before = snapshot();
      try {
        await restoreSession();
        // If restoreSession cleared the session (real 401 / deactivated),
        // bail — the deauth path handles UX; don't toast "access changed".
        if (!useAuthStore.getState().isAuthenticated) return;
        await refreshAccessPolicy();
        const after = snapshot();
        if (after !== before) {
          // Transient only. The DURABLE record for a role change is now written
          // by the Worker that made the change (org.ts → notifyUser), so raising
          // one here too would double it — and a client-raised notification no
          // longer survives the next hydrate anyway. The toast's job is the one
          // the server can't do: explain why the UI just moved under you.
          toast.info('Your access level was updated — the workspace has adjusted to your current role.');
        }
        // Pick up anything the server raised while we were away. Rides the
        // existing heartbeat rather than adding a second timer.
        void useNotificationStore.getState().hydrate();
        // Same heartbeat: pick up a rebrand the tenant admin just saved.
        void useBrandingStore.getState().refresh();
        void useNavLayoutStore.getState().refresh();
        // Same heartbeat: a no-op until the last answer is 15 minutes old.
        void useLocalContextStore.getState().refresh();
      } catch {
        /* failure-safe: stores keep last-good state; try again next tick */
      } finally {
        reconcilingRef.current = false;
      }
    };

    const HEARTBEAT_MS = 60_000;
    const interval = setInterval(() => { void reconcile(); }, HEARTBEAT_MS);
    const onFocus = () => { void reconcile(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [isAuthenticated, restoreSession, refreshAccessPolicy]);

  const { sidebarCollapsed, update: updatePrefs } = usePreferencesStore();

  // ── Tenant branding ───────────────────────────────────────────────────
  // A tenant that has set a name or logo leads the shell. Unless the tenant
  // is white-labelled, the platform stays credited on the line beneath.
  const branding = useBrandingStore((s) => s.branding);
  // An animated logo is swapped for a still when the member has motion reduced.
  const tenantLogo = useLogoSrc(orgLogoUrl(organisation?.id, branding.logoKey), branding.logoKey);
  // White-label alone counts: with no display name set yet, the shell falls
  // back to the organisation's own name rather than the platform's.
  const hasTenantBrand = !!(branding.displayName || tenantLogo || branding.whiteLabel);
  const brandName = hasTenantBrand ? (branding.displayName ?? organisation?.name?.trim() ?? PLATFORM_NAME) : PLATFORM_NAME;
  // A tenant that lists its stores can have the tagline slot carry each
  // member's own store ("#12 · Ogdensburg") — the tenant's tagline is
  // the fallback when no store matches. A label only, never an access fact.
  const storeLine = useLocalContextStore((s) =>
    s.context?.showInTagline && s.context.store ? formatStoreTag(s.context.store) : null);
  const brandSubline = branding.whiteLabel
    ? storeLine ?? branding.tagline
    : hasTenantBrand ? `Powered by ${PLATFORM_NAME}` : 'Legacy Archive & Engineering';
  const brandLogo = tenantLogo ?? hvacEmblem;
  // The platform emblem is a round medallion; a tenant logo is shown whole.
  const brandLogoShape = tenantLogo ? 'rounded-md object-contain' : 'rounded-full object-cover';
  const brandGlow = tenantLogo
    ? ''
    : organisation?.type === 'municipality'
      ? 'drop-shadow-[0_0_10px_rgba(245,158,11,0.45)]'
      : 'drop-shadow-[0_0_10px_rgb(var(--accent-rgb)/0.35)]';
  const canViewAudit = useAccessPolicyStore((s) => s.capabilities.canViewAudit);
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // ── Tenant navigation layout ──────────────────────────────────────────
  // The tenant admin's sidebar (order / hidden / labels / dividers) laid over
  // the registry, then filtered to what THIS viewer may see. Presentation
  // only — every route below keeps its own gate.
  const navLayout = useNavLayoutStore((s) => s.layout);
  const navLayoutConfirmedFor = useNavLayoutStore((s) => s.confirmedFor);
  const navRows = useMemo(
    () => visibleSidebar(resolveSidebar(navLayout), { audit: canViewAudit }),
    [navLayout, canViewAudit],
  );
  const landing = useMemo(() => landingPath(navLayout, { audit: canViewAudit }), [navLayout, canViewAudit]);

  // Tenant landing page. Every sign-in path ends by routing to /dashboard, so
  // rather than touch each one, catch the signed-out → signed-in transition
  // here and, once the server has confirmed this org's layout, move a member
  // still sitting on the default page to the tenant's chosen one. A member
  // who has already navigated somewhere is left alone.
  const navigate = useNavigate();
  const wasAuthenticated = useRef(isAuthenticated);
  const landingPending = useRef(false);
  useEffect(() => {
    if (isAuthenticated && !wasAuthenticated.current) landingPending.current = true;
    if (!isAuthenticated) landingPending.current = false;
    wasAuthenticated.current = isAuthenticated;
  }, [isAuthenticated]);
  useEffect(() => {
    if (!landingPending.current || !isAuthenticated) return;
    if (!organisation?.id || navLayoutConfirmedFor !== organisation.id) return;
    landingPending.current = false;
    if (location.pathname === DEFAULT_LANDING_PATH && landing !== DEFAULT_LANDING_PATH) {
      navigate(landing, { replace: true });
    }
  }, [isAuthenticated, organisation?.id, navLayoutConfirmedFor, landing, location.pathname, navigate]);

  // Thermal surge — bloom the brand mark's ambient gradient while the sidebar
  // collapses/expands, then let it cool back to its idle drift.
  const [thermalSurge, setThermalSurge] = useState(false);
  const surgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleBrandToggle = () => {
    updatePrefs({ sidebarCollapsed: !sidebarCollapsed });
    setThermalSurge(true);
    if (surgeTimer.current) clearTimeout(surgeTimer.current);
    surgeTimer.current = setTimeout(() => setThermalSurge(false), 1400);
  };

  // CAD workspace is full-screen — no sidebar
  const isCadRoute = isCadPath(location.pathname);
  // The CAD workspace is a dark island even in the Light theme (its canvas
  // colour is the user's). Scope <body> too, so everything that floats over the
  // canvas from OUTSIDE the workspace root — Mason, banners, toasts, portalled
  // menus — is dark-on-dark with it instead of a light panel on a dark canvas.
  // Layout effect: the class must change in the same commit as the route swap,
  // or the next page paints one frame in the wrong palette. reapplyTheme keeps
  // the browser / PWA chrome colour in step with the island.
  useLayoutEffect(() => {
    document.body.classList.toggle('theme-scope-dark', isCadRoute);
    reapplyTheme();
    return () => {
      document.body.classList.remove('theme-scope-dark');
      reapplyTheme();
    };
  }, [isCadRoute]);
  const showSidebar = isAuthenticated && !isCadRoute;

  // Public pages that need full-page scroll (not locked in app shell)
  const isPublicScrollPage = ['/', '/terms', '/login', '/onboarding', '/landing', '/demo', '/verify-email', '/forgot-password', '/auth/callback', '/auth/mfa-challenge', '/auth/mfa-enroll'].includes(location.pathname);

  return (
    <div className="flex flex-col md:flex-row bg-slate-950 text-slate-100 font-sans min-h-screen md:h-screen md:overflow-hidden">

      {/* ── Mobile Top Bar ── */}
      {showSidebar && (
        <div className="md:hidden flex items-center justify-between px-4 py-3 glass-panel border-b border-slate-800/60 z-50 flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <img
              src={brandLogo}
              alt={brandName}
              className={`w-7 h-7 flex-shrink-0 ${brandLogoShape} ${brandGlow}`}
            />
            <span className="text-sm font-bold premium-gradient-text truncate">{brandName}</span>
          </div>
          <div className="flex items-center gap-1">
            <WeatherOrb variant="compact" />
            <NotificationCenter variant="compact" align="right" />
            <button onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))}
              className="p-2.5 rounded-xl hover:bg-slate-800/50 text-slate-400 hover:text-emerald-400 min-w-[44px] min-h-[44px] flex items-center justify-center">
              <Search className="w-5 h-5" />
            </button>
            <UserAvatarMenu size={32} compact />
            <button onClick={() => setMobileNavOpen(!mobileNavOpen)}
              className="p-2.5 rounded-xl hover:bg-slate-800/50 text-slate-400 min-w-[44px] min-h-[44px] flex items-center justify-center">
              {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      )}

      {/* ── Mobile Nav Drawer ── */}
      {showSidebar && mobileNavOpen && (
        <div className="md:hidden fixed inset-0 top-[57px] z-40">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setMobileNavOpen(false)} />
          <nav className="relative glass-panel border-b border-slate-800/60 p-4 space-y-1 animate-in slide-in-from-top-2 duration-200">
            {navRows.map((row) => (
              <Fragment key={row.id}>
                {row.dividerBefore && <div className="h-px bg-slate-800/60 my-2" />}
                <MobileNavLink to={row.to} icon={NAV_ICONS[row.id]} label={row.label} onClick={() => setMobileNavOpen(false)} />
              </Fragment>
            ))}
            <div className="h-px bg-slate-800/60 my-2" />
            <button onClick={() => { logout(); setMobileNavOpen(false); }}
              className="flex w-full items-center gap-3 p-3 rounded-xl text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors min-h-[44px]">
              <LogOut className="w-5 h-5" />
              <span className="font-medium text-sm">Sign Out</span>
            </button>
          </nav>
        </div>
      )}

      {/* ── Desktop Sidebar ── */}
      {showSidebar && (
        <nav aria-label="Main navigation" className={`hidden md:flex ${sidebarCollapsed ? 'w-16' : 'w-56'} glass-panel border-r border-slate-800/60 flex-col justify-between py-4 transition-all duration-300 z-50 flex-shrink-0`}>
          <div className="px-2.5">
            {/* Brand mark + the weather orb beside it (beneath it when the
                sidebar is collapsed). The orb is a sibling, not a child: the
                brand mark is itself a button. */}
            <div className={`flex mb-8 ${sidebarCollapsed ? 'flex-col items-center gap-1' : 'items-center'}`}>
            <button
              onClick={handleBrandToggle}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={`${brandName} — toggle sidebar`}
              className={`relative overflow-hidden rounded-xl flex items-center text-emerald-400 hover:opacity-90 transition-opacity ${sidebarCollapsed ? 'w-11 h-11 justify-center' : 'flex-1 min-w-0 gap-2 px-1 py-1.5'} ${thermalSurge ? 'thermal-surge' : ''}`}
            >
              {/* Machined-metal bezel — rim layers show only at the 1.5px ring
                  left uncovered by the inset core below */}
              <span aria-hidden className="metallic-rim absolute inset-0" />
              <span aria-hidden className="metallic-glint absolute inset-0" />
              <span aria-hidden className="absolute inset-[1.5px] rounded-[10px] bg-slate-950/95" />
              {/* Thermostat ambience — cold→hot drift + breeze sheen */}
              <span aria-hidden className="thermal-ambient absolute inset-[1.5px] rounded-[10px]" />
              <span aria-hidden className="thermal-breeze absolute inset-[1.5px] rounded-[10px]" />
              {/* Gear-vortex emblem — shown in totality when collapsed */}
              <img
                src={brandLogo}
                alt=""
                aria-hidden
                className={`relative z-10 shrink-0 max-w-none transition-all duration-300 ${brandLogoShape} ${sidebarCollapsed ? 'w-10 h-10' : 'w-8 h-8'} ${brandGlow}`}
              />
              {!sidebarCollapsed && (
                <span className="relative z-10 flex flex-col min-w-0 text-left">
                  <h1 className="text-sm font-bold tracking-tight premium-gradient-text truncate leading-tight">
                    {brandName}
                  </h1>
                  {brandSubline && (
                    <span className="text-[7px] font-semibold uppercase tracking-[0.05em] text-slate-400 truncate">
                      {brandSubline}
                    </span>
                  )}
                </span>
              )}
            </button>
            <WeatherOrb variant={sidebarCollapsed ? 'collapsed' : 'sidebar'} />
            </div>

            <div className="flex flex-col gap-1">
              {navRows.map((row) => (
                <Fragment key={row.id}>
                  {row.dividerBefore && <div className="h-px bg-slate-800/60 my-2" />}
                  <NavigationLink to={row.to} icon={NAV_ICONS[row.id]} label={row.label} collapsed={sidebarCollapsed} />
                </Fragment>
              ))}
            </div>
          </div>

          <div className="px-2.5 space-y-1">
            <NotificationCenter variant="sidebar" collapsed={sidebarCollapsed} dropUp align="left" />
            <button
              onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))}
              className={`flex w-full items-center gap-2.5 p-3 rounded-xl text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors group min-h-[44px] ${sidebarCollapsed ? 'justify-center' : ''}`}
              title={sidebarCollapsed ? 'Search (Ctrl+K)' : undefined}
            >
              <Search className="w-5 h-5 flex-shrink-0 group-hover:scale-110 transition-transform" />
              {!sidebarCollapsed && (
                <span className="font-medium text-sm flex-1">Search</span>
              )}
              {!sidebarCollapsed && (
                <kbd className="text-[10px] text-slate-400 bg-slate-800 border border-slate-700 rounded px-1.5 py-0.5 font-mono">
                  ⌘K
                </kbd>
              )}
            </button>
            <div className={`flex ${sidebarCollapsed ? 'justify-center' : 'px-1.5'} py-1`}>
              <UserAvatarMenu
                size={sidebarCollapsed ? 34 : 32}
                showName={!sidebarCollapsed}
                compact={sidebarCollapsed}
                dropUp
                align="left"
              />
            </div>
          </div>
        </nav>
      )}

      {/* Spotlight Search — Global Cmd+K */}
      {isAuthenticated && <SpotlightSearch />}
      {isAuthenticated && !isCadRoute && <SpotlightTrigger />}

      {/* Global notices — L0 impersonation state + pending account-transfer
          (reparent) consent. Both fixed-position; mutually exclusive in
          practice (impersonating admins don't receive transfer requests). */}
      <ImpersonationBanner />
      <TransferRequestNotice />

      {/* Mason — global AI assistant + one-tap feedback launcher. A single
          mount so a help/bug-report route rides along on every authenticated
          screen (bugs can surface anywhere). The user picks which corner he
          docks in — Settings → Mason Assistant, or during first-run setup.
          Route drives his knowledge context. Lazy with a null fallback so he
          never blocks paint. */}
      {isAuthenticated && (
        <Suspense fallback={null}>
          <Mason context={masonContextForPath(location.pathname)} />
        </Suspense>
      )}

      {/* Main Content Area */}
      <main id="main-content" role="main" className={`flex-1 relative overflow-y-auto ${isPublicScrollPage ? '' : 'md:overflow-hidden'} bg-[radial-gradient(ellipse_at_top_right,_var(--tw-gradient-stops))] from-slate-900 via-slate-950 to-slate-950`}>
        <ErrorBoundary label="Application" fullPage key={location.pathname}>
        <Suspense fallback={<div className="flex items-center justify-center h-full"><div className="w-8 h-8 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" /></div>}>
        <Routes>
          {/* Public routes — authentication required to proceed past sign-in */}
          <Route path="/" element={isAuthenticated ? <Navigate to={landing} /> : <AuthPage />} />
          <Route path="/login" element={isAuthenticated ? <Navigate to={landing} /> : <AuthPage />} />
          <Route path="/landing" element={<LandingPage />} />
          <Route path="/demo" element={<DemoPage />} />
          <Route path="/onboarding" element={<OnboardingPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/auth/callback" element={<AuthCallbackPage />} />
          {/* MFA — pre-session second-factor completion + forced enrollment.
              The pages self-guard (redirect to / when no live challenge token
              is in the store), so no isAuthenticated gate here. */}
          <Route path="/auth/mfa-challenge" element={<MfaChallengePage />} />
          <Route path="/auth/mfa-enroll" element={<MfaEnrollPage />} />
          <Route path="/terms" element={<TermsPage />} />

          {/* App Routes — redirect to sign-in if not authenticated */}
          <Route path="/dashboard" element={isAuthenticated ? <Dashboard /> : <Navigate to="/" />} />
          <Route path="/calculator" element={isAuthenticated ? <ManualJCalculator /> : <Navigate to="/" />} />
          <Route path="/manual-d" element={isAuthenticated ? <ManualDCalculator /> : <Navigate to="/" />} />
          <Route path="/aed" element={isAuthenticated ? <AedAnalysis /> : <Navigate to="/" />} />
          <Route path="/manual-s" element={isAuthenticated ? <ManualSCalculator /> : <Navigate to="/" />} />
          <Route path="/reports" element={isAuthenticated ? <CombinedReportPage /> : <Navigate to="/" />} />
          <Route path="/settings" element={isAuthenticated ? <SettingsPage /> : <Navigate to="/" />} />
          <Route path="/guide" element={isAuthenticated ? <UserGuidePage /> : <Navigate to="/" />} />
          <Route path="/team" element={isAuthenticated ? <TeamPage /> : <Navigate to="/" />} />
          <Route path="/community" element={isAuthenticated ? <CommunityPage /> : <Navigate to="/" />} />
          <Route path="/community/:id" element={isAuthenticated ? <CommunityPage /> : <Navigate to="/" />} />
          <Route path="/permits" element={isAuthenticated ? <PermitsPage /> : <Navigate to="/" />} />
          <Route path="/permits/:id" element={isAuthenticated ? <PermitsPage /> : <Navigate to="/" />} />
          <Route path="/audit-log" element={isAuthenticated ? <AuditLogPage /> : <Navigate to="/" />} />
          <Route path="/cad" element={isAuthenticated ? <CadWorkspace /> : <Navigate to="/" />} />
          <Route path="/project/:id/cad" element={isAuthenticated ? <CadWorkspace /> : <Navigate to="/" />} />

          {/* Read-only cross-tenant CAD viewer (L0). The backend platform read
              endpoints are the real gate; this just avoids rendering the shell
              for non-admins. Opened from the audit-log "Open project" flow. */}
          <Route
            path="/platform/project/:id/cad"
            element={isAuthenticated && isPlatformAdmin ? <CadWorkspace platformView /> : <Navigate to="/dashboard" />}
          />

          {/* Platform admin (L0). Hard-gated again inside the page. */}
          <Route path="/admin" element={isAuthenticated ? <AdminPage /> : <Navigate to="/" />} />

          {/* Fallback */}
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
        </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  );
}

/** Route → Mason knowledge context. Calculator/CAD routes tailor his answers;
 *  everywhere else he's the general help + feedback assistant. */
function masonContextForPath(pathname: string): MasonContext {
  if (isCadPath(pathname)) return 'cad';
  if (pathname.startsWith('/calculator')) return 'manualj';
  if (pathname.startsWith('/manual-d')) return 'manual-d';
  if (pathname.startsWith('/manual-s')) return 'manual-s';
  if (pathname.startsWith('/aed')) return 'aed';
  return 'general';
}

function MobileNavLink({ to, icon, label, onClick }: { to: string; icon: React.ReactNode; label: string; onClick: () => void }) {
  const location = useLocation();
  const { organisation } = useAuthStore();
  const isMuni = organisation?.type === 'municipality';
  const active = location.pathname === to;

  const activeClass = isMuni
    ? "bg-amber-500/10 text-amber-300 border-amber-500/20"
    : "bg-emerald-500/10 text-emerald-300 border-emerald-500/20";

  return (
    <Link to={to} onClick={onClick}
      className={`flex items-center gap-3 p-3 rounded-xl transition-all border border-transparent min-h-[44px] ${active ? activeClass : 'text-slate-300 hover:bg-slate-800/50'}`}>
      <div className="flex-shrink-0">{icon}</div>
      <span className="font-medium text-sm">{label}</span>
    </Link>
  );
}

function NavigationLink({ to, icon, label, collapsed = false }: { to: string; icon: React.ReactNode; label: string; collapsed?: boolean }) {
  const location = useLocation();
  const { organisation } = useAuthStore();
  const isMuni = organisation?.type === 'municipality';
  const active = location.pathname === to;

  const activeClass = isMuni
    ? "bg-slate-800/50 text-amber-300 border-amber-500/20 shadow-[0_0_8px_rgba(245,158,11,0.1)]"
    : "bg-slate-800/50 text-emerald-300 border-emerald-500/20 shadow-[0_0_8px_rgb(var(--accent-glow-rgb)/0.1)]";

  return (
    <Link to={to} className={`flex items-center gap-2.5 p-3 rounded-xl transition-all border border-transparent hover:bg-slate-800/50 min-h-[44px] ${active ? activeClass : 'text-slate-400 hover:text-slate-100'} ${collapsed ? 'justify-center' : ''}`} title={collapsed ? label : undefined}>
      <div className="flex-shrink-0">{icon}</div>
      {!collapsed && <span className="font-medium text-sm">{label}</span>}
    </Link>
  );
}

export default App;
