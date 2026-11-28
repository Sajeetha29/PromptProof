import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  KeyRound,
  Loader2,
  LogIn,
  QrCode,
  UserPlus,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { SupportedLanguage } from '../lib/types';

export function AuthPortal() {
  const {
    publicView,
    setPublicView,
    pendingAccessCode,
    loginWithCredentials,
    signupCandidate,
    corporateSignup,
    redeemAccessCode,
  } = useAppStore();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');

  // Unified Sign Up account type
  const [signupType, setSignupType] = useState<'candidate' | 'organization'>('candidate');
  const [orgName, setOrgName] = useState('');
  const [corpRole, setCorpRole] = useState<'evaluator' | 'admin'>('evaluator');

  // Access code / QR entry
  const [accessCode, setAccessCode] = useState(pendingAccessCode || '');
  const [accessEmail, setAccessEmail] = useState('');
  const [accessLanguage, setAccessLanguage] = useState<SupportedLanguage>('javascript');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Server-provided config: demo shortcuts only exist on local demo deployments.
  const [publicConfig, setPublicConfig] = useState<{
    demo_mode: boolean;
    org_signup_enabled: boolean;
    min_password_length: number;
  }>({ demo_mode: false, org_signup_enabled: true, min_password_length: 8 });

  useEffect(() => {
    let active = true;
    fetch('/api/public/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg) => {
        if (active && cfg) setPublicConfig(cfg);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (pendingAccessCode) {
      setAccessCode(pendingAccessCode);
    }
  }, [pendingAccessCode]);

  useEffect(() => {
    setError(null);
  }, [publicView, signupType]);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const err = await loginWithCredentials(email, password);
    setSubmitting(false);
    if (err) setError(err);
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const err =
      signupType === 'candidate'
        ? await signupCandidate(name, email, password)
        : await corporateSignup(orgName, name, email, password, corpRole);
    setSubmitting(false);
    if (err) setError(err);
  };

  const handleAccessCodeRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessCode.trim()) {
      setError('Enter the assessment code from your invite or QR link.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const err = await redeemAccessCode(accessCode, accessEmail || undefined, accessLanguage);
    setSubmitting(false);
    if (err) setError(err);
  };

  const activeTab =
    publicView === 'signup' || publicView === 'access-code' ? publicView : 'login';

  return (
    <div className="min-h-[calc(100vh-57px)] bg-slate-50 dark:bg-slate-950 flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md space-y-5">
        {/* Back to Home */}
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setPublicView('home')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Home
          </button>
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            PromptProof Account
          </span>
        </div>

        {/* Auth Card */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
          {/* Unified 3-Tab Switcher */}
          <div className="grid grid-cols-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-medium">
            <button
              type="button"
              onClick={() => setPublicView('login')}
              className={`py-3 flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
                activeTab === 'login'
                  ? 'border-indigo-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setPublicView('signup')}
              className={`py-3 flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
                activeTab === 'signup'
                  ? 'border-indigo-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <UserPlus className="h-3.5 w-3.5" />
              Sign Up
            </button>
            <button
              type="button"
              onClick={() => setPublicView('access-code')}
              className={`py-3 flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
                activeTab === 'access-code'
                  ? 'border-indigo-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <QrCode className="h-3.5 w-3.5" />
              Access Code
            </button>
          </div>

          <div className="p-6 space-y-5">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300"
              >
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {/* GENERIC SIGN IN (All Roles: Candidate, Evaluator, Admin) */}
            {activeTab === 'login' && (
              <>
                <div>
                  <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                    Sign in to PromptProof
                  </h1>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Enter your credentials. We automatically open the right workspace for your account.
                  </p>
                </div>

                <form onSubmit={handleSignIn} className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="login-email"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Email Address
                    </label>
                    <input
                      id="login-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@company.com"
                      autoComplete="email"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="login-password"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Password
                    </label>
                    <input
                      id="login-password"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 dark:bg-white px-4 py-2.5 text-sm font-semibold text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50"
                  >
                    {submitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ArrowRight className="h-4 w-4" />
                    )}
                    Sign In
                  </button>
                </form>

                {/* Quick-Fill Demo Accounts (local demo deployments only) */}
                {publicConfig.demo_mode && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Demo accounts (click to autofill)
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEmail('candidate@promptproof.dev');
                        setPassword('cand123');
                      }}
                      className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                    >
                      Candidate
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEmail('evaluator@promptproof.dev');
                        setPassword('eval123');
                      }}
                      className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                    >
                      Evaluator
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEmail('admin@promptproof.dev');
                        setPassword('admin123');
                      }}
                      className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                    >
                      Admin
                    </button>
                  </div>
                </div>
                )}
              </>
            )}

            {/* UNIFIED SIGN UP (Candidate or Organization / Evaluator) */}
            {activeTab === 'signup' && (
              <>
                <div>
                  <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                    Create your account
                  </h1>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Choose whether you’re taking assessments or evaluating candidates.
                  </p>
                </div>

                {/* Account Type Selector */}
                <div className="grid grid-cols-2 gap-2 p-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setSignupType('candidate')}
                    className={`py-2 px-3 rounded-md text-xs font-semibold transition-colors ${
                      signupType === 'candidate'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Candidate
                  </button>
                  <button
                    type="button"
                    disabled={!publicConfig.org_signup_enabled}
                    title={publicConfig.org_signup_enabled ? undefined : 'Organization sign-up is disabled on this deployment.'}
                    onClick={() => setSignupType('organization')}
                    className={`py-2 px-3 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                      signupType === 'organization'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Building2 className="h-3.5 w-3.5" />
                    Organization
                  </button>
                </div>

                <form onSubmit={handleSignUp} className="space-y-3.5">
                  {signupType === 'organization' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="signup-org"
                          className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                        >
                          Organization Name
                        </label>
                        <input
                          id="signup-org"
                          type="text"
                          required
                          value={orgName}
                          onChange={(e) => setOrgName(e.target.value)}
                          placeholder="Acme Engineering"
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label
                          htmlFor="signup-role"
                          className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                        >
                          Role
                        </label>
                        <select
                          id="signup-role"
                          value={corpRole}
                          onChange={(e) => setCorpRole(e.target.value as 'evaluator' | 'admin')}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="evaluator">Evaluator</option>
                          <option value="admin">Admin</option>
                        </select>
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label
                      htmlFor="signup-name"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Full Name
                    </label>
                    <input
                      id="signup-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Alex Rivera"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="signup-email"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Email Address
                    </label>
                    <input
                      id="signup-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={signupType === 'organization' ? 'name@company.com' : 'you@example.com'}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="signup-password"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Password
                    </label>
                    <input
                      id="signup-password"
                      type="password"
                      required
                      minLength={publicConfig.min_password_length}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={`At least ${publicConfig.min_password_length} characters`}
                      autoComplete="new-password"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 dark:bg-white px-4 py-2.5 text-sm font-semibold text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50"
                  >
                    {submitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <UserPlus className="h-4 w-4" />
                    )}
                    {signupType === 'candidate' ? 'Create Candidate Account' : 'Create Organization Account'}
                  </button>
                </form>
              </>
            )}

            {/* ACCESS CODE / QR ENTRY */}
            {activeTab === 'access-code' && (
              <>
                <div>
                  <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                    Enter Assessment Code
                  </h1>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Use the unique code from your placement drive invite or QR scan to open your assigned problem.
                  </p>
                </div>

                <form onSubmit={handleAccessCodeRedeem} className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="access-code-input"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Unique Access Code
                    </label>
                    <input
                      id="access-code-input"
                      type="text"
                      required
                      value={accessCode}
                      onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
                      placeholder="PP-XXXX-XXXX"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 font-mono text-sm tracking-wider uppercase text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="access-email"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                      >
                        Email (Optional)
                      </label>
                      <input
                        id="access-email"
                        type="email"
                        value={accessEmail}
                        onChange={(e) => setAccessEmail(e.target.value)}
                        placeholder="Verify invite email"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="access-lang"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                      >
                        Preferred Language
                      </label>
                      <select
                        id="access-lang"
                        value={accessLanguage}
                        onChange={(e) => setAccessLanguage(e.target.value as SupportedLanguage)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                      >
                        <option value="javascript">JavaScript (Node)</option>
                        <option value="python">Python 3</option>
                      </select>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {submitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <KeyRound className="h-4 w-4" />
                    )}
                    Enter Assessment
                  </button>

                  {publicConfig.demo_mode && (
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 flex items-center justify-between text-xs">
                      <span className="text-slate-500 dark:text-slate-400">
                        Demo invite:{' '}
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                          PP-DEMO-2026
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setAccessCode('PP-DEMO-2026')}
                        className="font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        Use code
                      </button>
                    </div>
                  )}
                </form>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
