import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../features/auth/store/useAuthStore';
import { SecurityBadge } from '../features/auth/components/SecurityComponents';
import { Compass, Mail, Lock, ArrowRight, Eye, EyeOff, AlertCircle, Play } from 'lucide-react';
import { useBrandingStore, orgLogoUrl, PLATFORM_NAME } from '../stores/useBrandingStore';
import { useLogoSrc } from '../lib/useLogoSrc';

export default function AuthPage() {
  const { login, ssoMicrosoft, ssoCloudflare, authError, authLoading, clearError } = useAuthStore();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Tenant sign-in branding — set when this page was opened from a tenant's
  // sign-in link, or the device last signed in to a branded tenant. The
  // palette is already painted by the store; this is the name and logo.
  const signIn = useBrandingStore((s) => s.signIn);
  const branding = useBrandingStore((s) => s.branding);
  const tenantLogo = useLogoSrc(signIn ? orgLogoUrl(signIn.orgId, branding.logoKey) : null, branding.logoKey);
  const tenantSubline = signIn ? (branding.whiteLabel ? branding.tagline : `Powered by ${PLATFORM_NAME}`) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) return;
    await login(email, password);
    const state = useAuthStore.getState();
    if (state.isAuthenticated) {
      navigate('/dashboard');
    } else if (state.mfaRequired) {
      navigate('/auth/mfa-challenge');
    } else if (state.enrollmentRequired) {
      navigate('/auth/mfa-enroll');
    } else if (state.pendingVerification) {
      navigate('/verify-email');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col md:flex-row overflow-y-auto md:overflow-hidden relative selection:bg-emerald-500/30 selection:text-emerald-300">

      {/* Background Decor */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-10%] right-[-10%] w-[50%] h-[50%] rounded-full bg-emerald-500/5 blur-[120px]" />
        <div className="absolute bottom-[-10%] left-[-10%] w-[50%] h-[50%] rounded-full bg-sky-500/5 blur-[120px]" />
      </div>

      {/* Hero Side */}
      <div className="md:w-1/2 p-6 md:p-12 flex flex-col justify-between relative z-10">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 flex items-center justify-center rounded-xl bg-slate-900 border border-slate-700 shadow-xl overflow-hidden">
            {tenantLogo
              ? <img src={tenantLogo} alt="" aria-hidden className="max-w-full max-h-full object-contain" />
              : <Compass className="w-6 h-6 text-emerald-400 drop-shadow-[0_0_10px_rgb(var(--accent-glow-rgb)/0.5)]" />}
          </div>
          <span className="flex flex-col min-w-0">
            <span className="text-xl font-bold tracking-tight premium-gradient-text truncate">{signIn ? signIn.name : 'HVAC DesignPro'}</span>
            {tenantSubline && (
              <span className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 truncate">{tenantSubline}</span>
            )}
          </span>
        </div>

        <div className="mb-20">
          <h1 className="text-6xl font-extrabold text-white leading-tight tracking-tight mb-6">
            Sign in to <br />
            <span className="text-slate-500">{signIn ? signIn.name : 'DesignPro'}</span>
          </h1>
          <p className="text-lg text-slate-400 max-w-sm leading-relaxed">
            Access your engineering workspace and cloud calculations.
          </p>
        </div>

        <div className="space-y-4">
          <SecurityBadge />
          <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest pl-2">
            All sessions are monitored and identity-verified for regulatory compliance.
          </p>
        </div>
      </div>

      {/* Sign In Side */}
      <div className="md:w-1/2 bg-slate-900 md:rounded-l-[4rem] border-l border-slate-800 shadow-2xl p-6 md:p-12 flex flex-col justify-center relative z-10 overflow-y-auto group">
        <div className="absolute -top-40 -right-40 w-80 h-80 bg-emerald-500/5 blur-[120px] rounded-full pointer-events-none group-focus-within:bg-emerald-500/10 transition-all duration-700" />

        <div className="max-w-md mx-auto w-full">
          <div className="animate-in fade-in slide-in-from-right-4 duration-500">
            <div className="mb-10">
              <h2 className="text-3xl font-extrabold text-white mb-2 tracking-tight">Welcome Back</h2>
              <p className="text-slate-500 font-medium">Sign in with your email and password.</p>
            </div>

            {/* Error Banner */}
            {authError && (
              <div className="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 flex items-start gap-3 animate-in fade-in duration-200">
                <AlertCircle className="w-5 h-5 text-red-400 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm text-red-300 font-medium">{authError}</p>
                  <button onClick={clearError} className="text-xs text-red-400/60 hover:text-red-400 mt-1">Dismiss</button>
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-5">
              {/* Email */}
              <div>
                <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2 block">Email Address</label>
                <div className="relative">
                  <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-600" />
                  <input
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    required
                    autoComplete="email"
                    className="w-full bg-slate-800/80 border border-slate-700/60 rounded-2xl py-4 pl-12 pr-4 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/30 transition-all"
                  />
                </div>
              </div>

              {/* Password */}
              <div>
                <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2 block">Password</label>
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-600" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    required
                    autoComplete="current-password"
                    className="w-full bg-slate-800/80 border border-slate-700/60 rounded-2xl py-4 pl-12 pr-12 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/30 transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-600 hover:text-slate-400 transition-colors"
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              <div className="flex justify-end">
                <Link to="/forgot-password" className="text-sm text-emerald-400 hover:text-emerald-300 font-medium transition-colors">
                  Forgot password?
                </Link>
              </div>

              <button
                type="submit"
                disabled={authLoading}
                className="w-full bg-slate-100 text-slate-950 py-4 rounded-2xl font-bold text-lg hover:bg-white hover:shadow-[0_0_30px_rgba(255,255,255,0.2)] transition-all transform hover:-translate-y-1 active:scale-95 shadow-xl flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none"
              >
                {authLoading ? (
                  <div className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>Sign In <ArrowRight className="w-5 h-5" /></>
                )}
              </button>
            </form>

            {/* SSO Divider */}
            <div className="flex items-center gap-4 my-8">
              <div className="flex-1 h-px bg-slate-800" />
              <span className="text-xs font-bold text-slate-500 uppercase tracking-widest">or</span>
              <div className="flex-1 h-px bg-slate-800" />
            </div>

            {/* SSO Buttons */}
            <div className="space-y-3">
              <button
                onClick={ssoMicrosoft}
                disabled={authLoading}
                className="w-full flex items-center justify-center gap-3 py-4 rounded-2xl border border-slate-700/60 bg-slate-800/50 text-white font-bold hover:bg-slate-800 hover:border-slate-600 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <svg className="w-5 h-5" viewBox="0 0 21 21" fill="none">
                  <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                  <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                  <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                  <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
                </svg>
                Sign in with Microsoft
              </button>
              <button
                onClick={ssoCloudflare}
                disabled={authLoading}
                className="w-full flex items-center justify-center gap-3 py-4 rounded-2xl border border-slate-700/60 bg-slate-800/50 text-white font-bold hover:bg-slate-800 hover:border-slate-600 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <svg className="w-5 h-5" viewBox="0 0 64 64" fill="none">
                  <path d="M44.9 35.5l-2.3-7.8c-.2-.6-.6-1-1.1-1.2-.5-.2-1-.2-1.5 0l-4 1.8c-1.5-1.7-3.5-2.9-5.8-3.3l-.6-4.3c-.1-.6-.4-1.1-.9-1.4-.5-.3-1.1-.4-1.6-.2l-7.8 2.3c-.6.2-1 .6-1.2 1.1-.2.5-.2 1 0 1.5l1.8 4c-1.7 1.5-2.9 3.5-3.3 5.8l-4.3.6c-.6.1-1.1.4-1.4.9-.3.5-.4 1.1-.2 1.6l2.3 7.8c.2.6.6 1 1.1 1.2.5.2 1 .2 1.5 0l4-1.8c1.5 1.7 3.5 2.9 5.8 3.3l.6 4.3c.1.6.4 1.1.9 1.4.5.3 1.1.4 1.6.2l7.8-2.3c.6-.2 1-.6 1.2-1.1.2-.5.2-1 0-1.5l-1.8-4c1.7-1.5 2.9-3.5 3.3-5.8l4.3-.6c.6-.1 1.1-.4 1.4-.9.3-.5.4-1.1.2-1.6z" fill="#F6821F"/>
                  <circle cx="28.5" cy="35.5" r="6" fill="#FBAD41"/>
                </svg>
                Enterprise SSO
              </button>
            </div>
          </div>

          {/* Platform marketing (demo + self-serve signup, which creates a NEW
              organisation). A white-labelled tenant sign-in page omits it:
              the platform is not named there, and members join by invitation. */}
          {!(signIn && branding.whiteLabel) && (
          <div className="pt-10 mt-10 border-t border-slate-800 space-y-4">
            <Link
              to="/demo"
              className="flex w-full items-center justify-center gap-2 py-3.5 rounded-2xl border border-emerald-500/30 text-emerald-400 hover:text-emerald-300 hover:border-emerald-500/50 hover:bg-emerald-500/5 transition-all font-bold text-sm tracking-tight"
            >
              <Play className="w-4 h-4 fill-current" />
              Watch Demo — See what DesignPro can do
            </Link>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
              <span className="text-slate-500 text-sm font-medium">New to DesignPro?</span>
              <Link to="/onboarding" className="text-emerald-400 hover:text-emerald-300 font-bold text-sm tracking-tight border-b-2 border-emerald-500/20 hover:border-emerald-500 pb-0.5 transition-all">
                Create Account
              </Link>
            </div>
          </div>
          )}
        </div>
      </div>
    </div>
  );
}
