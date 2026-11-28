import { create } from 'zustand';
import type {
  Challenge,
  CodeVersion,
  ExecutionRecord,
  IntegrityEvent,
  Scorecard,
  Session,
  SupportedLanguage,
  Turn,
  User,
  UserRole,
} from '../lib/types';

export type ActiveNavView = 'workspace' | 'drives' | 'evaluator' | 'admin' | 'calibration';
export type PublicRouteView = 'home' | 'login' | 'signup' | 'access-code';

export interface DriveContext {
  drive_name: string;
  org_name: string;
  access_code: string;
}

export interface TokenStats {
  budget: number;
  billable_tokens: number;
  cached_tokens: number;
  cache_write_tokens: number;
  naive_tokens: number;
  optimized_tokens: number;
  savings_pct: number;
  remaining_tokens: number;
  used_pct: number;
  status_color: 'green' | 'amber' | 'red';
  per_request: Array<{
    req: string;
    turn_index: number;
    billable: number;
    cached: number;
    naive: number;
    optimized: number;
    saved: number;
  }>;
}

interface AppState {
  // Auth held strictly in JS memory (never localStorage)
  token: string | null;
  user: User | null;
  activeView: ActiveNavView;
  publicView: PublicRouteView;
  pendingAccessCode: string;
  darkMode: boolean;

  challenges: Challenge[];
  loadingChallenges: boolean;

  // Active candidate session
  session: Session | null;
  driveContext: DriveContext | null;
  activeChallenge: Challenge | null;
  turns: Turn[];
  codeVersions: CodeVersion[];
  executions: ExecutionRecord[];
  integrityEvents: IntegrityEvent[];
  tokenStats: TokenStats | null;
  scorecard: Scorecard | null;
  remainingSeconds: number | null;
  highConsumptionToast: string | null;
  degradedModelBanner: string | null;

  setActiveView: (view: ActiveNavView) => void;
  setPublicView: (view: PublicRouteView) => void;
  setPendingAccessCode: (code: string) => void;
  toggleDarkMode: () => void;
  setAuth: (token: string, user: User) => void;
  logout: () => void;
  loginWithCredentials: (email: string, password: string) => Promise<string | null>;
  signupCandidate: (name: string, email: string, password: string) => Promise<string | null>;
  corporateLogin: (email: string, password: string, orgCode?: string) => Promise<string | null>;
  corporateSignup: (
    orgName: string,
    name: string,
    email: string,
    password: string,
    role: 'evaluator' | 'admin'
  ) => Promise<string | null>;
  redeemAccessCode: (
    accessCode: string,
    email?: string,
    language?: SupportedLanguage
  ) => Promise<string | null>;
  fetchChallenges: () => Promise<void>;
  setSessionBundle: (bundle: {
    session: Session;
    challenge: Challenge;
    turns: Turn[];
    code_versions: CodeVersion[];
    executions: ExecutionRecord[];
    integrity_events: IntegrityEvent[];
    token_stats: TokenStats;
    scorecard?: Scorecard | null;
    drive_context?: DriveContext | null;
  }) => void;
  updateSessionPartial: (partial: Partial<AppState>) => void;
  clearSession: () => void;
  apiFetch: <T = unknown>(url: string, init?: RequestInit) => Promise<T>;
}

function defaultViewForRole(role: UserRole): ActiveNavView {
  if (role === 'candidate') return 'workspace';
  return 'evaluator';
}

export const useAppStore = create<AppState>((set, get) => ({
  token: null,
  user: null,
  activeView: 'workspace',
  publicView: 'home',
  pendingAccessCode: '',
  darkMode: false,

  challenges: [],
  loadingChallenges: false,

  session: null,
  driveContext: null,
  activeChallenge: null,
  turns: [],
  codeVersions: [],
  executions: [],
  integrityEvents: [],
  tokenStats: null,
  scorecard: null,
  remainingSeconds: null,
  highConsumptionToast: null,
  degradedModelBanner: null,

  setActiveView: (view) => {
    const role = get().user?.role;
    // Strict client-side guard: candidates can ONLY view 'workspace'
    if (role === 'candidate' && view !== 'workspace') {
      set({ activeView: 'workspace' });
      return;
    }
    if (role === 'evaluator' && view === 'admin') {
      set({ activeView: 'drives' });
      return;
    }
    set({ activeView: view });
  },

  setPublicView: (view) => set({ publicView: view }),

  setPendingAccessCode: (code) => set({ pendingAccessCode: code }),

  toggleDarkMode: () => {
    const next = !get().darkMode;
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', next);
    }
    set({ darkMode: next });
  },

  setAuth: (token, user) =>
    set({
      token,
      user,
      activeView: defaultViewForRole(user.role),
    }),

  logout: () =>
    set({
      token: null,
      user: null,
      activeView: 'workspace',
      publicView: 'home',
      session: null,
      driveContext: null,
      activeChallenge: null,
      turns: [],
      codeVersions: [],
      executions: [],
      integrityEvents: [],
      tokenStats: null,
      scorecard: null,
      remainingSeconds: null,
      highConsumptionToast: null,
      degradedModelBanner: null,
    }),

  apiFetch: async <T = unknown>(url: string, init: RequestInit = {}): Promise<T> => {
    const token = get().token;
    const headers = new Headers(init.headers || {});
    if (!headers.has('Content-Type') && init.body && !(init.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    const resp = await fetch(url, { ...init, headers });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401 && token) {
      // Token expired or account removed: drop back to the sign-in screen.
      get().logout();
      throw new Error('Your session has expired. Please sign in again.');
    }
    if (!resp.ok) {
      throw new Error(data.error || `Request failed (${resp.status})`);
    }
    return data as T;
  },

  loginWithCredentials: async (email, password) => {
    try {
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await resp.json();
      if (!resp.ok) return data.error || 'Login failed';
      set({
        token: data.token,
        user: data.user,
        activeView: defaultViewForRole(data.user.role),
        session: null,
        driveContext: null,
        scorecard: null,
      });
      await get().fetchChallenges();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Network error';
    }
  },

  signupCandidate: async (name, email, password) => {
    try {
      const resp = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await resp.json();
      if (!resp.ok) return data.error || 'Sign up failed';
      set({
        token: data.token,
        user: data.user,
        activeView: 'workspace',
        session: null,
        driveContext: null,
        scorecard: null,
      });
      await get().fetchChallenges();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Network error';
    }
  },

  corporateLogin: async (email, password, orgCode) => {
    try {
      const resp = await fetch('/api/auth/corporate-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, org_code: orgCode || undefined }),
      });
      const data = await resp.json();
      if (!resp.ok) return data.error || 'Corporate sign in failed';
      set({
        token: data.token,
        user: data.user,
        activeView: defaultViewForRole(data.user.role),
        session: null,
        driveContext: null,
        scorecard: null,
      });
      await get().fetchChallenges();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Network error';
    }
  },

  corporateSignup: async (orgName, name, email, password, role) => {
    try {
      const resp = await fetch('/api/auth/corporate-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ org_name: orgName, name, email, password, role }),
      });
      const data = await resp.json();
      if (!resp.ok) return data.error || 'Organization registration failed';
      set({
        token: data.token,
        user: data.user,
        activeView: defaultViewForRole(data.user.role),
        session: null,
        driveContext: null,
        scorecard: null,
      });
      await get().fetchChallenges();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Network error';
    }
  },

  redeemAccessCode: async (accessCode, email, language = 'javascript') => {
    try {
      const resp = await fetch('/api/access/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          access_code: accessCode.trim().toUpperCase(),
          email: email?.trim() || undefined,
          language,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) return data.error || 'Invalid access code';

      set({
        token: data.token,
        user: data.user,
        activeView: 'workspace',
        pendingAccessCode: '',
        driveContext: data.drive_context || null,
        session: data.session,
        activeChallenge: data.challenge,
        turns: data.turns || [],
        codeVersions: data.code_versions || [],
        executions: data.executions || [],
        integrityEvents: data.integrity_events || [],
        tokenStats: data.token_stats || null,
        scorecard: data.scorecard ?? null,
      });
      await get().fetchChallenges();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Failed to redeem access code';
    }
  },

  fetchChallenges: async () => {
    set({ loadingChallenges: true });
    try {
      const data = await get().apiFetch<{ challenges: Challenge[] }>('/api/challenges');
      set({ challenges: data.challenges, loadingChallenges: false });
    } catch {
      set({ loadingChallenges: false });
    }
  },

  setSessionBundle: (bundle) =>
    set({
      session: bundle.session,
      activeChallenge: bundle.challenge,
      turns: bundle.turns,
      codeVersions: bundle.code_versions,
      executions: bundle.executions,
      integrityEvents: bundle.integrity_events,
      tokenStats: bundle.token_stats,
      scorecard: bundle.scorecard ?? null,
      ...(bundle.drive_context !== undefined ? { driveContext: bundle.drive_context } : {}),
    }),

  updateSessionPartial: (partial) => set(partial),

  clearSession: () =>
    set({
      session: null,
      driveContext: null,
      activeChallenge: null,
      turns: [],
      codeVersions: [],
      executions: [],
      integrityEvents: [],
      tokenStats: null,
      scorecard: null,
      remainingSeconds: null,
      highConsumptionToast: null,
      degradedModelBanner: null,
    }),
}));
