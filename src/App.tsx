import { useEffect, useState } from 'react';
import { Building2, LogOut, Moon, Sun, UserCheck, X } from 'lucide-react';
import { useAppStore, type ActiveNavView } from './store/useAppStore';
import { HomePage } from './components/HomePage';
import { AuthPortal } from './components/AuthPortal';
import { CandidateWorkspace } from './components/CandidateWorkspace';
import { PlacementDrives } from './components/PlacementDrives';
import { EvaluatorCockpit } from './components/EvaluatorCockpit';
import { AdminConsole } from './components/AdminConsole';
import { CalibrationPage } from './components/CalibrationPage';
import type { UserRole } from './lib/types';

function navItemsForRole(role: UserRole): Array<{ key: ActiveNavView; label: string }> {
  // Strict role isolation: Candidates can ONLY access candidate-specific workspace
  if (role === 'candidate') {
    return [{ key: 'workspace', label: 'Assessment Workspace' }];
  }
  if (role === 'evaluator') {
    return [
      { key: 'evaluator', label: 'Evaluator Dashboard' },
      { key: 'drives', label: 'Placement Drives' },
      { key: 'calibration', label: 'Calibration' },
    ];
  }
  return [
    { key: 'evaluator', label: 'Evaluator Dashboard' },
    { key: 'drives', label: 'Placement Drives' },
    { key: 'admin', label: 'Admin Console' },
    { key: 'calibration', label: 'Calibration' },
  ];
}

export default function App() {
  const {
    activeView,
    setActiveView,
    publicView,
    setPublicView,
    setPendingAccessCode,
    user,
    darkMode,
    toggleDarkMode,
    logout,
  } = useAppStore();

  const [accountModalOpen, setAccountModalOpen] = useState(false);

  // Auto-open QR / Access Code entry if the URL contains ?code=PP-...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlCode = params.get('code');
    if (urlCode && urlCode.trim()) {
      setPendingAccessCode(urlCode.trim().toUpperCase());
      setPublicView('access-code');
    }
  }, [setPendingAccessCode, setPublicView]);

  const handleLogout = () => {
    logout();
    setAccountModalOpen(false);
  };

  const roleNavItems = user ? navItemsForRole(user.role) : [];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 h-[57px] border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 flex items-center justify-between gap-8 no-print">
        {/* Zone 1: Single text element wordmark */}
        <a
          href="#home"
          onClick={(e) => {
            e.preventDefault();
            if (!user) {
              setPublicView('home');
            } else {
              setActiveView(user.role === 'candidate' ? 'workspace' : 'evaluator');
            }
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
        >
          PromptProof
        </a>

        {/* Zone 2: Role-scoped or public navigation links */}
        {user ? (
          <nav aria-label="Primary navigation" className="flex items-center gap-6 text-sm font-medium">
            {roleNavItems.map((item) => {
              const active = activeView === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveView(item.key)}
                  className={`py-1 transition-colors border-b-2 whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-indigo-600 text-slate-900 dark:text-white'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        ) : (
          <nav aria-label="Public navigation" className="hidden md:flex items-center gap-6 text-sm font-medium">
            <button
              type="button"
              onClick={() => setPublicView('home')}
              className={`py-1 transition-colors border-b-2 whitespace-nowrap shrink-0 ${
                publicView === 'home'
                  ? 'border-indigo-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => setPublicView('access-code')}
              className={`py-1 transition-colors border-b-2 whitespace-nowrap shrink-0 ${
                publicView === 'access-code'
                  ? 'border-indigo-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Access Code
            </button>
            <button
              type="button"
              onClick={() => setPublicView('signup')}
              className={`py-1 transition-colors border-b-2 whitespace-nowrap shrink-0 ${
                publicView === 'signup'
                  ? 'border-indigo-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Sign Up
            </button>
          </nav>
        )}

        {/* Zone 3: 1 primary action */}
        <div className="shrink-0">
          {user ? (
            <button
              type="button"
              onClick={() => setAccountModalOpen(true)}
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 dark:bg-slate-100 px-3.5 py-1.5 text-xs font-medium text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
            >
              {user.role === 'candidate' ? (
                <UserCheck className="h-3.5 w-3.5" />
              ) : (
                <Building2 className="h-3.5 w-3.5" />
              )}
              {`${user.role.charAt(0).toUpperCase() + user.role.slice(1)} Account`}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setPublicView('login')}
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 dark:bg-slate-100 px-4 py-1.5 text-xs font-medium text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
            >
              Sign In
            </button>
          )}
        </div>
      </header>

      {/* Main Content with Strict Role Isolation */}
      <main className="flex-1 min-h-0">
        {!user ? (
          publicView === 'home' ? <HomePage /> : <AuthPortal />
        ) : user.role === 'candidate' ? (
          // Candidates can NEVER render evaluator, placement drive, admin, or calibration pages
          <CandidateWorkspace />
        ) : (
          <>
            {activeView === 'drives' && <PlacementDrives />}
            {activeView === 'evaluator' && <EvaluatorCockpit />}
            {activeView === 'admin' && user.role === 'admin' && <AdminConsole />}
            {activeView === 'calibration' && <CalibrationPage />}
            {/* Staff "Launch Preview" opens the real candidate workspace as a practice session they own */}
            {activeView === 'workspace' && <CandidateWorkspace />}
          </>
        )}
      </main>

      {/* Account & Preferences Modal (Authenticated Users) */}
      {accountModalOpen && user && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Account Settings"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Account &amp; Preferences
              </h2>
              <button
                type="button"
                onClick={() => setAccountModalOpen(false)}
                aria-label="Close account modal"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 text-xs">
                  <div className="font-semibold text-slate-900 dark:text-white truncate">
                    {user.name}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {user.email}
                  </div>
                </div>
                <span className="text-xs font-medium capitalize text-indigo-700 dark:text-indigo-400 shrink-0">
                  {user.role}
                </span>
              </div>
              {user.org_name && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 flex items-center justify-between">
                  <span>{user.org_name}</span>
                  {user.org_code && (
                    <span className="font-mono text-[11px] text-slate-500">{user.org_code}</span>
                  )}
                </div>
              )}
            </div>

            {/* Theme Switch */}
            <div className="flex items-center justify-between pt-3 border-t border-slate-200 dark:border-slate-800">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Appearance Theme
              </span>
              <button
                type="button"
                onClick={toggleDarkMode}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                {darkMode ? 'Switch to Light' : 'Switch to Dark'}
              </button>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Sign out to switch portals or accounts.
              </span>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 whitespace-nowrap shrink-0"
              >
                <LogOut className="h-3.5 w-3.5" />
                Log Out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
