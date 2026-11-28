import { useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import { io, type Socket } from 'socket.io-client';
import {
  AlertTriangle,
  ArrowRight,
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flag,
  KeyRound,
  Lock,
  LogOut,
  Play,
  Send,
  Unlock,
  XCircle,
} from 'lucide-react';
import { useAppStore, type TokenStats } from '../store/useAppStore';
import { TokenCoachPanel } from './TokenCoachPanel';
import { ScorecardView } from './ScorecardView';
import { CircularTokenGauge } from './CircularTokenGauge';
import { TokenGrandPrix } from './TokenGrandPrix';
import { RaceCar } from './RaceCar';
import {
  computeResizedColumnWidths,
  DEFAULT_COLUMN_WIDTHS,
  parseChallengeStatement,
  type ColumnWidths,
} from '../lib/workspaceLayout';
import type {
  CandidateDashboardInvite,
  CandidateDashboardSession,
  Challenge,
  CodeVersion,
  ExecutionRecord,
  IntegrityEvent,
  Scorecard,
  Session,
  SupportedLanguage,
  Turn,
} from '../lib/types';

const PHASES: Array<{ key: Session['phase']; label: string }> = [
  { key: 'generate', label: '1. Generate' },
  { key: 'iterate', label: '2. Iterate' },
  { key: 'debug', label: '3. Debug' },
  { key: 'submitted', label: '4. Submit' },
];

function formatTimer(seconds: number | null): string {
  if (seconds === null) return '--:--';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderInlineCode(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="font-mono text-[12px] rounded bg-slate-100 dark:bg-slate-800 px-1 py-0.5 text-slate-900 dark:text-slate-100"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function parseAssistantReply(content: string): {
  prose: string;
  codeBlock: string | null;
  codeLineCount: number;
} {
  const match = content.match(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/);
  if (!match) {
    return { prose: content.trim(), codeBlock: null, codeLineCount: 0 };
  }
  const codeBlock = match[1].trim();
  const prose = content
    .replace(/```[a-zA-Z0-9_-]*\n[\s\S]*?```/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    prose,
    codeBlock,
    codeLineCount: codeBlock ? codeBlock.split('\n').length : 0,
  };
}

export function CandidateWorkspace() {
  const {
    challenges,
    loadingChallenges,
    session,
    driveContext,
    activeChallenge,
    turns,
    codeVersions,
    executions,
    integrityEvents,
    tokenStats,
    scorecard,
    remainingSeconds,
    highConsumptionToast,
    degradedModelBanner,
    darkMode,
    user,
    apiFetch,
    redeemAccessCode,
    setSessionBundle,
    updateSessionPartial,
    clearSession,
  } = useAppStore();

  // Real candidate dashboard state (fetched from /api/candidate/dashboard)
  const [assignedInvites, setAssignedInvites] = useState<CandidateDashboardInvite[]>([]);
  const [mySessions, setMySessions] = useState<CandidateDashboardSession[]>([]);
  const [loadingDashboard, setLoadingDashboard] = useState(false);

  // Launcher controls
  const [language, setLanguage] = useState<SupportedLanguage>('javascript');
  const [startingChallengeId, setStartingChallengeId] = useState<string | null>(null);
  const [resumingSessionId, setResumingSessionId] = useState<string | null>(null);
  const [launcherCode, setLauncherCode] = useState('');
  const [redeemingCode, setRedeemingCode] = useState(false);

  // Active workspace state
  const [leftTab, setLeftTab] = useState<'spec' | 'tests' | 'history'>('spec');
  const [selectedVersionNum, setSelectedVersionNum] = useState<number | null>(null);
  const [expandedPromptTurns, setExpandedPromptTurns] = useState<Record<string, boolean>>({});
  const [expandedCodeTurns, setExpandedCodeTurns] = useState<Record<string, boolean>>({});
  const [promptDraft, setPromptDraft] = useState('');
  const [rootCauseDraft, setRootCauseDraft] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [runningTests, setRunningTests] = useState(false);
  const [advancingDebug, setAdvancingDebug] = useState(false);
  const [submittingRootCause, setSubmittingRootCause] = useState(false);
  const [submittingFinal, setSubmittingFinal] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [guardrailNotices, setGuardrailNotices] = useState<string[]>([]);
  // Token Grand Prix race HUD (remembered per browser as a convenience)
  const [raceMode, setRaceModeState] = useState<boolean>(() => {
    try {
      return localStorage.getItem('pp.raceMode') === '1';
    } catch {
      return false;
    }
  });
  const setRaceMode = (on: boolean) => {
    setRaceModeState(on);
    try {
      localStorage.setItem('pp.raceMode', on ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  };
  const [exitingTest, setExitingTest] = useState(false);

  // Resizable 3-column desktop split state ([left%, center%, right%])
  const [columnWidths, setColumnWidths] = useState<ColumnWidths>(DEFAULT_COLUMN_WIDTHS);
  const [draggingHandle, setDraggingHandle] = useState<0 | 1 | null>(null);
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  const workspaceSplitRef = useRef<HTMLDivElement | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const lastKeyTimeRef = useRef<number>(Date.now());
  const burstCharsRef = useRef<number>(0);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const startColumnResize = (handleIndex: 0 | 1, e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDesktop) return;
    e.preventDefault();
    const containerEl = workspaceSplitRef.current;
    if (!containerEl) return;
    const containerWidth = containerEl.getBoundingClientRect().width;
    if (containerWidth <= 0) return;

    setDraggingHandle(handleIndex);
    const startX = e.clientX;
    const startWidths: ColumnWidths = [columnWidths[0], columnWidths[1], columnWidths[2]];
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (moveEvent: PointerEvent) => {
      const deltaPct = ((moveEvent.clientX - startX) / containerWidth) * 100;
      setColumnWidths(computeResizedColumnWidths(startWidths, handleIndex, deltaPct));
    };

    const onUp = () => {
      setDraggingHandle(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleResizeKeyDown = (handleIndex: 0 | 1, e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setColumnWidths((prev) => computeResizedColumnWidths(prev, handleIndex, -2));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setColumnWidths((prev) => computeResizedColumnWidths(prev, handleIndex, 2));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setColumnWidths(DEFAULT_COLUMN_WIDTHS);
    }
  };

  // Load real assigned placement drive invites & candidate's own sessions when on launcher
  useEffect(() => {
    if (session || !user) return;
    let active = true;
    setLoadingDashboard(true);
    apiFetch<{
      assigned_invites: CandidateDashboardInvite[];
      sessions: CandidateDashboardSession[];
    }>('/api/candidate/dashboard')
      .then((res) => {
        if (!active) return;
        setAssignedInvites(res.assigned_invites || []);
        setMySessions(res.sessions || []);
      })
      .catch(() => {
        if (!active) return;
        setAssignedInvites([]);
        setMySessions([]);
      })
      .finally(() => {
        if (active) setLoadingDashboard(false);
      });
    return () => {
      active = false;
    };
  }, [session, user?.id, apiFetch]);

  // Connect real Socket.IO when a session is active
  useEffect(() => {
    if (!session) return;
    const authToken = useAppStore.getState().token;
    const socket = io({
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      auth: authToken ? { token: authToken } : {},
    });
    socketRef.current = socket;
    // (Re-)join the session room on every connect so timer/token pushes survive reconnects.
    socket.on('connect', () => socket.emit('session:join', session.id));

    socket.on('session:timer', (data: { remaining_seconds: number }) => {
      updateSessionPartial({ remainingSeconds: data.remaining_seconds });
    });

    socket.on(
      'session:tokens',
      (data: { token_stats: TokenStats; high_consumption_alert: boolean; last_request_billable: number }) => {
        updateSessionPartial({
          tokenStats: data.token_stats,
          ...(data.high_consumption_alert
            ? {
                highConsumptionToast: `High token step (${data.last_request_billable.toLocaleString()} tokens used — over 25% of remaining budget).`,
              }
            : {}),
        });
      }
    );

    socket.on('session:execution', (data: { execution: ExecutionRecord }) => {
      const current = useAppStore.getState().executions;
      if (!current.some((e) => e.id === data.execution.id)) {
        updateSessionPartial({ executions: [...current, data.execution] });
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [session?.id, updateSessionPartial]);

  // Silent server autosave every 10 seconds while active
  useEffect(() => {
    if (!session || session.status !== 'active') return;
    const interval = setInterval(() => {
      apiFetch(`/api/sessions/${session.id}/autosave`, { method: 'POST' }).catch(() => {});
    }, 10000);
    return () => clearInterval(interval);
  }, [session?.id, session?.status, apiFetch]);

  // Integrity telemetry: tab blur / visibility change listener (private to evaluators)
  useEffect(() => {
    if (!session || session.status !== 'active') return;
    let hiddenAt: number | null = null;
    const handleVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
      } else if (hiddenAt) {
        const dur = Date.now() - hiddenAt;
        hiddenAt = null;
        if (dur >= 2000) {
          apiFetch('/api/integrity/event', {
            method: 'POST',
            body: JSON.stringify({
              session_id: session.id,
              event_type: 'tab_blur',
              severity: dur > 15000 ? 'medium' : 'low',
              details: `Tab visibility lost for ${Math.round(dur / 1000)}s during ${session.phase} phase`,
              metadata: { duration_ms: dur, phase: session.phase },
            }),
          }).catch(() => {});
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [session?.id, session?.status, session?.phase, apiFetch]);

  // Auto-scroll chat on new turns
  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [turns.length]);

  const previousTurnTexts = useMemo(() => turns.map((t) => t.content), [turns]);
  const latestExec = executions[executions.length - 1] ?? null;
  const userTurns = useMemo(() => turns.filter((t) => t.role === 'user'), [turns]);

  const avgPromptScore = useMemo(() => {
    const scored = userTurns
      .map((t) => t.prompt_score?.total_40)
      .filter((n): n is number => typeof n === 'number');
    if (scored.length === 0) return null;
    return Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10;
  }, [userTurns]);

  const canManualEdit = Boolean(
    session &&
      activeChallenge &&
      session.phase === 'debug' &&
      activeChallenge.allow_debug_manual_edit &&
      session.root_cause_submitted_at
  );

  const isDebugLocked = Boolean(session && session.phase === 'debug' && !session.root_cause_submitted_at);

  const handleStartSession = async (challengeId: string) => {
    if (!challengeId || startingChallengeId) return;
    setStartingChallengeId(challengeId);
    setActionError(null);
    try {
      const data = await apiFetch<{
        session: Session;
        challenge: Challenge;
        turns: Turn[];
        code_versions: CodeVersion[];
        executions: ExecutionRecord[];
        integrity_events: IntegrityEvent[];
        token_stats: TokenStats;
      }>('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({
          challenge_id: challengeId,
          language,
          candidate_name: user?.name || 'Candidate',
        }),
      });
      setSessionBundle(data);
      setLeftTab('spec');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to start session');
    } finally {
      setStartingChallengeId(null);
    }
  };

  const handleOpenExistingSession = async (sessionId: string) => {
    if (resumingSessionId) return;
    setResumingSessionId(sessionId);
    setActionError(null);
    try {
      const data = await apiFetch<{
        session: Session;
        challenge: Challenge;
        turns: Turn[];
        code_versions: CodeVersion[];
        executions: ExecutionRecord[];
        integrity_events: IntegrityEvent[];
        token_stats: TokenStats;
        scorecard?: Scorecard | null;
      }>(`/api/sessions/${sessionId}?resume=1`);
      setSessionBundle(data);
      setLeftTab('spec');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not open session');
    } finally {
      setResumingSessionId(null);
    }
  };

  const handleRedeemInviteCode = async (code: string) => {
    if (!code.trim() || redeemingCode) return;
    setRedeemingCode(true);
    setActionError(null);
    const err = await redeemAccessCode(code, user?.email, language);
    setRedeemingCode(false);
    if (err) {
      setActionError(err);
    } else {
      setLauncherCode('');
      setLeftTab('spec');
    }
  };

  const handlePasteIntegrity = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!session) return;
    const text = e.clipboardData.getData('text');
    if (text.length >= 60) {
      apiFetch('/api/integrity/event', {
        method: 'POST',
        body: JSON.stringify({
          session_id: session.id,
          event_type: 'paste',
          severity: text.length >= 250 ? 'high' : 'medium',
          details: `Pasted ${text.length} characters into prompt input during ${session.phase} phase`,
          metadata: { chars: text.length, phase: session.phase },
        }),
      }).catch(() => {});
    }
  };

  const handlePromptChange = (nextVal: string) => {
    const delta = nextVal.length - promptDraft.length;
    const now = Date.now();
    if (session && delta > 35 && now - lastKeyTimeRef.current < 120) {
      burstCharsRef.current += delta;
      if (burstCharsRef.current >= 120) {
        burstCharsRef.current = 0;
        apiFetch('/api/integrity/event', {
          method: 'POST',
          body: JSON.stringify({
            session_id: session.id,
            event_type: 'typing_anomaly',
            severity: 'low',
            details: `Rapid typing burst (+${delta} chars in <120ms) recorded`,
            metadata: { burst_chars: delta },
          }),
        }).catch(() => {});
      }
    }
    lastKeyTimeRef.current = now;
    setPromptDraft(nextVal);
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !promptDraft.trim() || sendingChat || isDebugLocked) return;
    setSendingChat(true);
    setActionError(null);
    try {
      const res = await apiFetch<{
        turns: Turn[];
        code_versions: CodeVersion[];
        current_code: string;
        phase: Session['phase'];
        token_stats: TokenStats;
        high_consumption_alert: boolean;
        fallback_used: boolean;
        model_used: string;
        guardrail?: { action: string; notices: string[] };
      }>(`/api/sessions/${session.id}/chat`, {
        method: 'POST',
        body: JSON.stringify({ message: promptDraft }),
      });

      updateSessionPartial({
        turns: res.turns,
        codeVersions: res.code_versions,
        session: { ...session, current_code: res.current_code, phase: res.phase },
        tokenStats: res.token_stats,
        degradedModelBanner: res.fallback_used
          ? 'Primary assistant model was transiently busy — automatically completed via backup model.'
          : null,
      });
      setGuardrailNotices(res.guardrail?.notices ?? []);
      setPromptDraft('');
    } catch (err) {
      setGuardrailNotices([]);
      setActionError(err instanceof Error ? err.message : 'AI assistant error');
    } finally {
      setSendingChat(false);
    }
  };

  const handleRunTests = async () => {
    if (!session || runningTests) return;
    setRunningTests(true);
    setActionError(null);
    try {
      const res = await apiFetch<{ execution: ExecutionRecord; code_versions: CodeVersion[] }>(
        `/api/sessions/${session.id}/run`,
        { method: 'POST' }
      );
      updateSessionPartial({
        executions: [...executions.filter((e) => e.id !== res.execution.id), res.execution],
        codeVersions: res.code_versions,
      });
      setLeftTab('tests');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Test execution failed');
    } finally {
      setRunningTests(false);
    }
  };

  const handleAdvanceDebug = async () => {
    if (!session || advancingDebug) return;
    setAdvancingDebug(true);
    setActionError(null);
    try {
      const res = await apiFetch<{
        session: Session;
        execution: ExecutionRecord;
        code_versions: CodeVersion[];
      }>(`/api/sessions/${session.id}/advance-debug`, { method: 'POST' });
      updateSessionPartial({
        session: res.session,
        executions: [...executions, res.execution],
        codeVersions: res.code_versions,
      });
      setLeftTab('tests');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not advance to debug phase');
    } finally {
      setAdvancingDebug(false);
    }
  };

  const handleSubmitRootCause = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || submittingRootCause) return;
    setSubmittingRootCause(true);
    setActionError(null);
    try {
      const res = await apiFetch<{ session: Session }>(`/api/sessions/${session.id}/debug/root-cause`, {
        method: 'POST',
        body: JSON.stringify({ statement: rootCauseDraft }),
      });
      updateSessionPartial({ session: res.session });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Root cause submission failed');
    } finally {
      setSubmittingRootCause(false);
    }
  };

  const handleSaveManualDebugCode = async (newCode: string) => {
    if (!session || !canManualEdit) return;
    updateSessionPartial({ session: { ...session, current_code: newCode } });
    try {
      const res = await apiFetch<{ current_code: string; code_versions: CodeVersion[] }>(
        `/api/sessions/${session.id}/code`,
        {
          method: 'POST',
          body: JSON.stringify({ code: newCode }),
        }
      );
      updateSessionPartial({ codeVersions: res.code_versions });
    } catch {
      // ignore debounce race
    }
  };

  const handleFinalSubmit = async () => {
    if (!session || submittingFinal) return;
    setSubmittingFinal(true);
    setActionError(null);
    try {
      const res = await apiFetch<{ scorecard: Scorecard }>(`/api/sessions/${session.id}/submit`, {
        method: 'POST',
      });
      updateSessionPartial({
        scorecard: res.scorecard,
        session: { ...session, phase: 'submitted', status: 'completed' },
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Submission & scoring failed');
    } finally {
      setSubmittingFinal(false);
    }
  };

  // ==================== SCORECARD REVEAL SCREEN ====================
  if (session && scorecard) {
    return (
      <ScorecardView
        scorecard={scorecard}
        turns={turns}
        codeVersions={codeVersions}
        executions={executions}
        integrityEvents={integrityEvents}
        goldPath={
          activeChallenge
            ? { turns: activeChallenge.gold_path_turns, tokens: activeChallenge.gold_path_tokens }
            : undefined
        }
        viewerRole={user?.role || 'candidate'}
        onBack={() => clearSession()}
      />
    );
  }

  // ==================== CLEAN CANDIDATE HOME / LAUNCHER ====================
  if (!session || !activeChallenge) {
    return (
      <div className="mx-auto max-w-5xl px-6 py-10 space-y-10">
        {/* Clean Greeting + Direct Access Code Form */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-8 border-b border-slate-200 dark:border-slate-800">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-indigo-700 dark:text-indigo-400">
              {user?.email}
            </div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900 dark:text-white [text-wrap:balance]">
              Welcome, {user?.name || 'Candidate'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-xl">
              Enter an organization access code below, resume an active assessment, or start a practice challenge. Every prompt you write is scored individually.
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleRedeemInviteCode(launcherCode);
            }}
            className="flex items-center gap-2 shrink-0"
          >
            <input
              type="text"
              aria-label="Assessment access code"
              value={launcherCode}
              onChange={(e) => setLauncherCode(e.target.value.toUpperCase())}
              placeholder="Access code"
              className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 font-mono text-xs tracking-wider text-slate-900 dark:text-slate-100 w-44 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="submit"
              disabled={redeemingCode || !launcherCode.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {redeemingCode ? 'Opening...' : 'Enter Code'}
            </button>
          </form>
        </div>

        {actionError && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300"
          >
            {actionError}
          </div>
        )}

        {/* Section 1: Real Assigned Placement Drive Invites (if any match this candidate's email) */}
        {assignedInvites.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-baseline justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Assigned Assessments
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {assignedInvites.length} assigned
              </span>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
              {assignedInvites.map((inv) => (
                <div
                  key={inv.id}
                  className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-medium text-indigo-700 dark:text-indigo-400">
                        {inv.org_name}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{inv.drive_name}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{inv.access_code}</span>
                    </div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {inv.challenge_title}
                    </div>
                    <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {inv.difficulty} · {inv.time_limit_minutes} min · Status: {inv.status}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={redeemingCode || resumingSessionId === inv.session_id}
                    onClick={() => {
                      if (inv.session_id) {
                        handleOpenExistingSession(inv.session_id);
                      } else {
                        handleRedeemInviteCode(inv.access_code);
                      }
                    }}
                    className="inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-900 dark:bg-slate-100 px-4 py-2 text-xs font-medium text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {inv.status === 'completed'
                      ? 'View Scorecard'
                      : inv.session_id
                        ? 'Resume Assessment'
                        : 'Start Assigned Test'}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Section 2: Candidate's Real Active & Completed Sessions */}
        {(loadingDashboard || mySessions.length > 0) && (
          <section className="space-y-4">
            <div className="flex items-baseline justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Your Recent Sessions
              </h2>
              {!loadingDashboard && (
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {mySessions.length} recorded
                </span>
              )}
            </div>

            {loadingDashboard ? (
              <div className="h-24 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
            ) : (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
                {mySessions.slice(0, 6).map((s) => (
                  <div
                    key={s.id}
                    className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {s.challenge_title}
                      </div>
                      <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
                        <span className="capitalize">{s.language}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{s.phase}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {s.prompts_count} {s.prompts_count === 1 ? 'prompt' : 'prompts'}
                        </span>
                        {s.avg_prompt_score !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Avg prompt {s.avg_prompt_score}/40</span>
                          </>
                        )}
                        {s.public_total !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              Tests {s.public_passed}/{s.public_total}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      {s.total_score !== null && (
                        <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                          {s.total_score} / 100
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={resumingSessionId === s.id}
                        onClick={() => handleOpenExistingSession(s.id)}
                        className="font-medium text-indigo-700 dark:text-indigo-400 hover:underline whitespace-nowrap"
                      >
                        {resumingSessionId === s.id
                          ? 'Loading...'
                          : s.status === 'completed'
                            ? 'View Scorecard'
                            : 'Resume'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Token Grand Prix: practice as a race (driver = you, fuel = tokens) */}
        {!loadingChallenges && challenges.length > 0 && (
          <section className="rounded-xl border border-slate-800 bg-slate-950 text-slate-100 p-5 space-y-4 overflow-hidden relative">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.2em] text-red-400">
                  <Flag className="h-3.5 w-3.5" /> Token Grand Prix
                </div>
                <h2 className="mt-1 text-base font-semibold">You are the driver. Tokens are your fuel.</h2>
                <p className="mt-0.5 text-xs text-slate-400 max-w-xl">
                  Pick a circuit and race to the chequered flag: sharp prompts gain ground, weak or repeated prompts slow you
                  down, test runs are pit stops, and the debug phase is the final sector. Beat par fuel to earn trophies.
                </p>
              </div>
              <RaceCar color="#ef4444" width={72} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {challenges.map((ch) => {
                const best = mySessions
                  .filter((s) => s.challenge_id === ch.id && s.total_score !== null)
                  .reduce<number | null>((m, s) => (m === null || (s.total_score ?? 0) > m ? s.total_score : m), null);
                return (
                  <button
                    key={`gp-${ch.id}`}
                    type="button"
                    disabled={Boolean(startingChallengeId)}
                    onClick={async () => {
                      setRaceMode(true);
                      await handleStartSession(ch.id);
                    }}
                    className="text-left rounded-lg border border-slate-800 bg-slate-900 p-3 hover:border-red-500 transition-colors disabled:opacity-50"
                  >
                    <div className="text-sm font-semibold truncate">{ch.title} GP</div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400">
                      {ch.difficulty} · fuel {ch.token_budget.toLocaleString()}
                    </div>
                    <div className="font-mono text-[11px] text-slate-400">
                      par {ch.gold_path_tokens.toLocaleString()} tok · {ch.time_limit_minutes} min
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px]">
                      <span className={best !== null ? 'text-amber-300' : 'text-slate-500'}>
                        {best !== null ? `Best: ${best}/100` : 'No lap yet'}
                      </span>
                      <span className="font-semibold text-red-400">
                        {startingChallengeId === ch.id ? 'Starting…' : 'Race →'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Section 3: Practice Challenges with Inline Runtime Switch */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Practice Challenges
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Start any challenge below to practice AI-assisted coding and root-cause debugging.
              </p>
            </div>

            <div
              role="group"
              aria-label="Execution runtime"
              className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
            >
              <button
                type="button"
                onClick={() => setLanguage('javascript')}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  language === 'javascript'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                JavaScript
              </button>
              <button
                type="button"
                onClick={() => setLanguage('python')}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  language === 'python'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Python 3
              </button>
            </div>
          </div>

          {loadingChallenges ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[1, 2, 3, 4].map((n) => (
                <div
                  key={n}
                  className="h-36 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse p-5"
                />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {challenges.map((ch) => {
                const pubCount = ch.test_cases.filter((t) => !t.is_hidden).length;
                const hidCount = ch.test_cases.filter((t) => t.is_hidden).length;
                const isStartingThis = startingChallengeId === ch.id;
                return (
                  <div
                    key={ch.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
                  >
                    <div className="space-y-2">
                      <div className="flex items-baseline justify-between gap-3">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                          {ch.title}
                        </h3>
                        <span className="text-xs font-medium text-slate-500 dark:text-slate-400 shrink-0">
                          {ch.difficulty}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 leading-relaxed">
                        {ch.statement.replace(/`/g, '')}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {ch.time_limit_minutes}m · {ch.token_budget.toLocaleString()} tok · {pubCount}+{hidCount} tests
                      </span>
                      <button
                        type="button"
                        disabled={Boolean(startingChallengeId)}
                        onClick={() => handleStartSession(ch.id)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 dark:text-indigo-400 hover:underline disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {isStartingThis ? 'Starting...' : 'Start'}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  // ==================== STREAMLINED 3-PANE ACTIVE WORKSPACE ====================
  const publicTests = activeChallenge.test_cases.filter((t) => !t.is_hidden);
  const hiddenTestsCount = activeChallenge.test_cases.filter((t) => t.is_hidden).length;
  const activeVersion =
    codeVersions.find((v) => v.version_num === selectedVersionNum) ||
    codeVersions[codeVersions.length - 1] ||
    null;

  const budgetRemaining = tokenStats?.remaining_tokens ?? activeChallenge.token_budget;
  const budgetTotal = tokenStats?.budget ?? activeChallenge.token_budget;
  const parsedStatement = parseChallengeStatement(activeChallenge.statement);
  const publicExecResults = latestExec ? latestExec.results.filter((r) => !r.is_hidden) : [];
  const hiddenExecResults = latestExec ? latestExec.results.filter((r) => r.is_hidden) : [];

  return (
    <div className="flex flex-col h-[calc(100vh-57px)] overflow-hidden">
      {/* Slim Unified Workspace Sub-header */}
      <div className="flex items-center justify-between gap-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-2 shrink-0">
        {/* Left: Challenge Title + Org/Drive context */}
        <div className="flex items-center gap-5 min-w-0">
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-slate-900 dark:text-white truncate max-w-[260px]">
              {activeChallenge.title}
            </h1>
            {driveContext && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[260px]">
                {driveContext.org_name} · {driveContext.drive_name}
              </div>
            )}
          </div>

          {/* Quiet Text Phase Stepper */}
          <nav aria-label="Assessment phases" className="hidden xl:flex items-center gap-2 text-xs">
            {PHASES.map((p, idx) => {
              const currentIdx = PHASES.findIndex((x) => x.key === session.phase);
              const isCurrent = p.key === session.phase;
              const isDone = idx < currentIdx;
              return (
                <div key={p.key} className="flex items-center gap-2">
                  <span
                    className={`whitespace-nowrap ${
                      isCurrent
                        ? 'font-semibold text-indigo-700 dark:text-indigo-400'
                        : isDone
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {p.label}
                  </span>
                  {idx < PHASES.length - 1 && (
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                  )}
                </div>
              );
            })}
          </nav>
        </div>

        {/* Right: Circular Token Budget Gauge + Timer + Quiet Exit */}
        <div className="flex items-center gap-4 text-xs shrink-0">
          <button
            type="button"
            onClick={() => setRaceMode(!raceMode)}
            aria-pressed={raceMode}
            title="Token Grand Prix: you drive, tokens are fuel"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
              raceMode
                ? 'border-red-600 bg-red-600 text-white'
                : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-red-500 hover:text-red-600'
            }`}
          >
            <Flag className="h-3.5 w-3.5" />
            Grand Prix
          </button>
          <CircularTokenGauge
            remaining={budgetRemaining}
            budget={budgetTotal}
            stats={tokenStats}
            hardStop={Boolean(activeChallenge.hard_token_stop)}
          />

          <span aria-hidden="true" className="hidden sm:block h-5 w-px bg-slate-200 dark:bg-slate-800" />

          {/* Authoritative Timer */}
          <div className="inline-flex items-center gap-1.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
            <Clock className="h-3.5 w-3.5 text-slate-400" />
            <span data-testid="session-timer">{formatTimer(remainingSeconds)}</span>
          </div>

          <button
            type="button"
            onClick={() => setExitConfirmOpen(true)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors whitespace-nowrap"
          >
            <LogOut className="h-3.5 w-3.5" />
            Exit
          </button>
        </div>
      </div>

      {raceMode && (
        <TokenGrandPrix
          onClose={() => setRaceMode(false)}
          onRunTests={handleRunTests}
          onAdvanceDebug={handleAdvanceDebug}
          runningTests={runningTests}
          advancingDebug={advancingDebug}
        />
      )}

      {/* Exit Confirmation Modal */}
      {exitConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Exit Assessment Confirmation"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Exit this assessment?
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                Your code and prompts are automatically saved. You can resume this session anytime from your candidate home screen before the timer expires.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={exitingTest}
                onClick={() => setExitConfirmOpen(false)}
                className="rounded-md border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Continue Test
              </button>
              <button
                type="button"
                disabled={exitingTest}
                onClick={async () => {
                  setExitingTest(true);
                  try {
                    if (session.status === 'active') {
                      await apiFetch(`/api/sessions/${session.id}/autosave`, { method: 'POST' }).catch(
                        () => {}
                      );
                    }
                  } finally {
                    setExitingTest(false);
                    setExitConfirmOpen(false);
                    clearSession();
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                {exitingTest ? 'Saving...' : 'Exit Test'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Contextual Alerts (only when active) */}
      {(degradedModelBanner || highConsumptionToast || actionError || guardrailNotices.length > 0) && (
        <div className="shrink-0 divide-y divide-slate-200 dark:divide-slate-800">
          {guardrailNotices.length > 0 && (
            <div
              role="status"
              className="bg-sky-50 dark:bg-sky-950/40 border-b border-sky-200 dark:border-sky-900 px-5 py-2 text-xs text-sky-900 dark:text-sky-200 flex items-start justify-between gap-4"
            >
              <span>
                <strong>AI guardrail:</strong> {guardrailNotices.join(' ')}
              </span>
              <button type="button" onClick={() => setGuardrailNotices([])} className="underline whitespace-nowrap shrink-0">
                Dismiss
              </button>
            </div>
          )}
          {highConsumptionToast && (
            <div
              role="alert"
              className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800 px-5 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-4"
            >
              <span>{highConsumptionToast}</span>
              <button
                type="button"
                onClick={() => updateSessionPartial({ highConsumptionToast: null })}
                className="underline whitespace-nowrap shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
          {degradedModelBanner && (
            <div className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800 px-5 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-4">
              <span>{degradedModelBanner}</span>
              <button
                type="button"
                onClick={() => updateSessionPartial({ degradedModelBanner: null })}
                className="underline whitespace-nowrap shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
          {actionError && (
            <div
              role="alert"
              className="bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900 px-5 py-2 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-4"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="underline whitespace-nowrap shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      {/* Resizable 3-Column Workspace Split (Drag dividers to resize, double-click to reset) */}
      <div
        ref={workspaceSplitRef}
        className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-y-auto lg:overflow-hidden"
      >
        {/* LEFT PANE: Structured Containerized Problem | Test Results | Revisions */}
        <section
          data-testid="workspace-col-left"
          style={isDesktop ? { width: `${columnWidths[0]}%` } : undefined}
          className="flex flex-col min-w-0 min-h-[360px] lg:min-h-0 lg:h-full shrink-0 overflow-hidden bg-slate-50/80 dark:bg-slate-950/70"
        >
          <div className="flex items-center border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 gap-5 shrink-0">
            <button
              type="button"
              onClick={() => setLeftTab('spec')}
              className={`py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                leftTab === 'spec'
                  ? 'border-indigo-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              Problem
            </button>
            <button
              type="button"
              onClick={() => setLeftTab('tests')}
              className={`py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                leftTab === 'tests'
                  ? 'border-indigo-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              Test Results
              {latestExec && (
                <span
                  className={`font-mono tabular-nums ${
                    latestExec.public_passed === latestExec.public_total &&
                    latestExec.hidden_passed === latestExec.hidden_total
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {latestExec.public_passed + latestExec.hidden_passed}/
                  {latestExec.public_total + latestExec.hidden_total}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setLeftTab('history')}
              className={`py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                leftTab === 'history'
                  ? 'border-indigo-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              Revisions ({codeVersions.length})
            </button>
          </div>

          {/* Containerized Scroll Region (Clearly differentiated single-elevation cards) */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {leftTab === 'spec' && (
              <>
                {/* Container 1: Function Signature */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100 dark:border-slate-800">
                    <h2 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Function Signature
                    </h2>
                    <span className="font-mono text-[11px] capitalize text-slate-500 dark:text-slate-400">
                      {session.language} · {activeChallenge.difficulty}
                    </span>
                  </div>
                  <div className="px-4 py-3 font-mono text-xs text-indigo-700 dark:text-indigo-400 overflow-x-auto bg-slate-50/50 dark:bg-slate-950/40">
                    {session.language === 'python'
                      ? activeChallenge.function_signature_py
                      : activeChallenge.function_signature_js}
                  </div>
                </div>

                {/* Container 2: Overview */}
                {parsedStatement.overview && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
                    <h2 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Overview
                    </h2>
                    <p className="text-[13px] leading-6 text-slate-700 dark:text-slate-300">
                      {renderInlineCode(parsedStatement.overview)}
                    </p>
                  </div>
                )}

                {/* Container 3: Requirements & Rules */}
                {parsedStatement.rules.length > 0 && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-semibold text-slate-900 dark:text-white">
                        Requirements &amp; Rules
                      </h2>
                      <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                        {parsedStatement.rules.length} rules
                      </span>
                    </div>
                    <ol className="space-y-2.5">
                      {parsedStatement.rules.map((rule, idx) => (
                        <li
                          key={idx}
                          className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-slate-700 dark:text-slate-300"
                        >
                          <span className="font-mono text-[11px] font-semibold tabular-nums text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0">
                            {idx + 1}.
                          </span>
                          <span className="whitespace-pre-wrap min-w-0">
                            {renderInlineCode(rule)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {/* Container 4: Constraints */}
                {parsedStatement.constraints.length > 0 && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
                    <h2 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Constraints
                    </h2>
                    <ul className="space-y-2">
                      {parsedStatement.constraints.map((constraint, idx) => (
                        <li
                          key={idx}
                          className="flex items-start gap-2 text-[12.5px] leading-relaxed text-slate-700 dark:text-slate-300"
                        >
                          <span
                            aria-hidden="true"
                            className="text-slate-400 dark:text-slate-500 mt-0.5 shrink-0"
                          >
                            –
                          </span>
                          <span className="min-w-0">{renderInlineCode(constraint)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Container 5: Individual Public Sample Input/Output Containers */}
                <div className="space-y-3" data-testid="public-sample-containers">
                  <div className="flex items-center justify-between px-0.5">
                    <h2 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Sample Input &amp; Output ({publicTests.length})
                    </h2>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      + {hiddenTestsCount} hidden tests
                    </span>
                  </div>
                  <div className="space-y-3">
                    {publicTests.map((tc, idx) => (
                      <div
                        key={tc.id}
                        data-testid={`sample-example-card-${idx + 1}`}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                      >
                        <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                            Example {idx + 1}
                          </span>
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                            {tc.name}
                          </span>
                        </div>
                        <div className="p-3.5 space-y-2.5">
                          <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2 space-y-1">
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Input
                            </div>
                            <pre className="font-mono text-[11.5px] leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-all">
                              {tc.input}
                            </pre>
                          </div>
                          <div className="rounded-lg border border-emerald-200/70 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 px-3 py-2 space-y-1">
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                              Expected Output
                            </div>
                            <pre className="font-mono text-[11.5px] leading-relaxed font-semibold text-slate-900 dark:text-white whitespace-pre-wrap break-all">
                              {tc.expected_output}
                            </pre>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {leftTab === 'tests' && (
              <>
                {!latestExec ? (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-2">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      No test runs yet
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto leading-relaxed">
                      Ask the AI assistant to generate your solution, then click &ldquo;Run Tests&rdquo; to evaluate against public and hidden suites.
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Container 1: Execution Summary */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-2 gap-4">
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Public Suite
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
                          {latestExec.public_passed}/{latestExec.public_total}
                        </div>
                      </div>
                      <div className="border-l border-slate-100 dark:border-slate-800 pl-4">
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Hidden Suite
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
                          {latestExec.hidden_passed}/{latestExec.hidden_total}
                        </div>
                      </div>
                    </div>

                    {/* Container 2: Public Tests */}
                    {publicExecResults.length > 0 && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                        <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                          <h2 className="font-semibold text-slate-900 dark:text-white">
                            Public Test Cases
                          </h2>
                          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {latestExec.public_passed}/{latestExec.public_total} passed
                          </span>
                        </div>
                        <div className="divide-y divide-slate-100 dark:divide-slate-800">
                          {publicExecResults.map((r) => (
                            <div
                              key={r.test_id}
                              className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs"
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="font-medium text-slate-800 dark:text-slate-200">
                                  {r.name}
                                </div>
                                {!r.passed && r.error && (
                                  <div className="font-mono text-[11px] text-red-600 dark:text-red-400 break-words">
                                    {r.error}
                                  </div>
                                )}
                              </div>
                              <span className="shrink-0 mt-0.5">
                                {r.passed ? (
                                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" />
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Container 3: Hidden Tests */}
                    {hiddenExecResults.length > 0 && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                        <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                          <h2 className="font-semibold text-slate-900 dark:text-white">
                            Hidden Test Cases
                          </h2>
                          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {latestExec.hidden_passed}/{latestExec.hidden_total} passed
                          </span>
                        </div>
                        <div className="divide-y divide-slate-100 dark:divide-slate-800">
                          {hiddenExecResults.map((r) => (
                            <div
                              key={r.test_id}
                              className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="font-medium text-slate-800 dark:text-slate-200">
                                  Hidden ({r.category})
                                </div>
                                {!r.passed && (
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    Input &amp; expected output withheld
                                  </div>
                                )}
                              </div>
                              <span className="shrink-0 mt-0.5">
                                {r.passed ? (
                                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" />
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Container 4: Console Output */}
                    {latestExec.console_output && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                        <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-white">
                          Console Output
                        </div>
                        <pre className="p-4 font-mono text-[11px] text-slate-600 dark:text-slate-400 whitespace-pre-wrap overflow-x-auto bg-slate-50/50 dark:bg-slate-950/40">
                          {latestExec.console_output}
                        </pre>
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {leftTab === 'history' && (
              <>
                {codeVersions.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Send your first prompt to create code revision v1.
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Container 1: Saved Revisions */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-white">
                        Saved Revisions
                      </div>
                      <div className="divide-y divide-slate-100 dark:divide-slate-800">
                        {codeVersions.map((ver) => (
                          <button
                            key={ver.id}
                            type="button"
                            onClick={() => setSelectedVersionNum(ver.version_num)}
                            className={`w-full text-left px-4 py-2.5 text-xs transition-colors ${
                              activeVersion?.version_num === ver.version_num
                                ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <div className="flex items-center justify-between font-mono tabular-nums">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                v{ver.version_num} · {ver.source}
                              </span>
                              <span className="text-slate-500">
                                {ver.public_total + ver.hidden_total > 0
                                  ? `${ver.public_passed + ver.hidden_passed}/${ver.public_total + ver.hidden_total}`
                                  : 'unrun'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 capitalize">
                              {ver.phase} · {new Date(ver.created_at).toLocaleTimeString()}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Container 2: Unified Diff */}
                    {activeVersion && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                        <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-white">
                          Diff (v{activeVersion.version_num})
                        </div>
                        <pre className="max-h-80 overflow-auto p-4 font-mono text-[11px] whitespace-pre-wrap text-slate-700 dark:text-slate-300 bg-slate-50/50 dark:bg-slate-950/40">
                          {activeVersion.diff || activeVersion.code}
                        </pre>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </section>

        {/* RESIZE HANDLE 1 (Left <-> Center) */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize problem and editor columns"
          aria-valuenow={Math.round(columnWidths[0])}
          aria-valuemin={20}
          aria-valuemax={58}
          tabIndex={0}
          data-testid="resize-handle-0"
          title="Drag to resize columns (double-click to reset)"
          onPointerDown={(e) => startColumnResize(0, e)}
          onDoubleClick={() => setColumnWidths(DEFAULT_COLUMN_WIDTHS)}
          onKeyDown={(e) => handleResizeKeyDown(0, e)}
          className={`hidden lg:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-x transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
            draggingHandle === 0
              ? 'bg-indigo-100 dark:bg-indigo-950/70 border-indigo-400 dark:border-indigo-600'
              : 'bg-slate-100/70 dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:border-indigo-300 dark:hover:border-indigo-700'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-8 w-0.5 rounded-full transition-colors ${
              draggingHandle === 0 ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          />
        </div>

        {/* CENTER PANE: Full-Height Code Editor + Single Action Bar */}
        <section
          data-testid="workspace-col-center"
          style={isDesktop ? { width: `${columnWidths[1]}%` } : undefined}
          className="flex flex-col min-w-0 min-h-[420px] lg:min-h-0 lg:h-full shrink-0 overflow-hidden bg-slate-50 dark:bg-slate-950"
        >
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 shrink-0">
            <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 min-w-0 overflow-hidden">
              {canManualEdit ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium whitespace-nowrap shrink-0">
                  <Unlock className="h-3.5 w-3.5 shrink-0" /> Editable
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                  <Lock className="h-3.5 w-3.5 shrink-0" /> AI-Managed
                </span>
              )}
              <span aria-hidden="true" className="shrink-0">·</span>
              <span className="font-mono capitalize truncate">{session.language}</span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={runningTests}
                onClick={handleRunTests}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" />
                {runningTests ? 'Running...' : 'Run Tests'}
              </button>

              {session.phase !== 'debug' ? (
                <button
                  type="button"
                  disabled={advancingDebug || turns.length === 0}
                  onClick={handleAdvanceDebug}
                  className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                >
                  <Bug className="h-3.5 w-3.5" />
                  {advancingDebug ? 'Preparing...' : 'Debug Phase'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={submittingFinal || isDebugLocked}
                  onClick={handleFinalSubmit}
                  className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {submittingFinal ? 'Scoring...' : 'Submit & Score'}
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 min-h-0">
            <Editor
              height="100%"
              language={session.language}
              theme={darkMode ? 'vs-dark' : 'light'}
              value={session.current_code}
              onChange={(val) => {
                if (canManualEdit && typeof val === 'string') {
                  handleSaveManualDebugCode(val);
                }
              }}
              options={{
                readOnly: !canManualEdit,
                automaticLayout: true,
                minimap: { enabled: false },
                fontSize: 13,
                fontFamily: 'JetBrains Mono, monospace',
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                padding: { top: 14 },
                lineNumbersMinChars: 3,
              }}
            />
          </div>

          {/* Compact 1-line Test Result Footer */}
          {latestExec && (
            <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2 flex items-center justify-between text-xs shrink-0">
              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                Last run: Public{' '}
                <strong className="text-slate-900 dark:text-white">
                  {latestExec.public_passed}/{latestExec.public_total}
                </strong>{' '}
                · Hidden{' '}
                <strong className="text-slate-900 dark:text-white">
                  {latestExec.hidden_passed}/{latestExec.hidden_total}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setLeftTab('tests')}
                className="font-medium text-indigo-700 dark:text-indigo-400 hover:underline whitespace-nowrap"
              >
                View details
              </button>
            </div>
          )}
        </section>

        {/* RESIZE HANDLE 2 (Center <-> Right) */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize editor and AI assistant columns"
          aria-valuenow={Math.round(columnWidths[1])}
          aria-valuemin={20}
          aria-valuemax={58}
          tabIndex={0}
          data-testid="resize-handle-1"
          title="Drag to resize columns (double-click to reset)"
          onPointerDown={(e) => startColumnResize(1, e)}
          onDoubleClick={() => setColumnWidths(DEFAULT_COLUMN_WIDTHS)}
          onKeyDown={(e) => handleResizeKeyDown(1, e)}
          className={`hidden lg:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-x transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
            draggingHandle === 1
              ? 'bg-indigo-100 dark:bg-indigo-950/70 border-indigo-400 dark:border-indigo-600'
              : 'bg-slate-100/70 dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:border-indigo-300 dark:hover:border-indigo-700'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-8 w-0.5 rounded-full transition-colors ${
              draggingHandle === 1 ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          />
        </div>

        {/* RIGHT PANE: Clean AI Assistant + Live Per-Prompt Scoring */}
        <section
          data-testid="workspace-col-right"
          style={isDesktop ? { width: `${columnWidths[2]}%` } : undefined}
          className="flex-1 flex flex-col min-w-0 min-h-[380px] lg:min-h-0 lg:h-full overflow-hidden bg-white dark:bg-slate-900"
        >
          {/* Calm Assistant Header showing actual prompt count & avg prompt score */}
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-2.5 text-xs shrink-0">
            <span className="font-semibold text-slate-900 dark:text-white">AI Assistant</span>
            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {userTurns.length} {userTurns.length === 1 ? 'prompt' : 'prompts'}
              {avgPromptScore !== null ? ` · Avg ${avgPromptScore}/40` : ''}
            </span>
          </div>

          {/* Mandatory Debug Root Cause Gate (shown only during Debug phase) */}
          {session.phase === 'debug' && (
            <div className="border-b border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3.5 space-y-2.5 shrink-0">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                  Debug Challenge
                </span>
                <span className="font-mono text-[11px] text-amber-800 dark:text-amber-300">
                  {session.root_cause_submitted_at ? 'Unlocked' : 'Diagnosis Required'}
                </span>
              </div>

              {!session.root_cause_submitted_at ? (
                <form onSubmit={handleSubmitRootCause} className="space-y-2">
                  <label
                    htmlFor="root-cause-input"
                    className="block text-xs text-amber-900 dark:text-amber-200"
                  >
                    A bug was injected into your solution. State the one-line root cause to unlock fixes:
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="root-cause-input"
                      type="text"
                      value={rootCauseDraft}
                      onChange={(e) => setRootCauseDraft(e.target.value)}
                      placeholder="Identify the faulty line or boundary condition..."
                      className="flex-1 rounded-md border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <button
                      type="submit"
                      disabled={submittingRootCause || rootCauseDraft.trim().length < 12}
                      className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {submittingRootCause ? 'Saving...' : 'Submit'}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="text-xs text-amber-900 dark:text-amber-200">
                  <strong>Diagnosis logged:</strong> &ldquo;{session.root_cause_statement}&rdquo;
                </p>
              )}
            </div>
          )}

          {/* Spacious Chat Transcript with Per-Prompt Real Scores */}
          <div ref={chatScrollRef} className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
            {turns.length === 0 ? (
              <div className="py-16 text-center space-y-2 max-w-xs mx-auto">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Start directing your AI assistant
                </p>
                <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  Describe the goal, input/output constraints, edge cases, and acceptance checks clearly. Each prompt is scored individually across all 5 rubric dimensions.
                </p>
              </div>
            ) : (
              turns.map((turn) => {
                const isUser = turn.role === 'user';
                const pScore = turn.prompt_score;
                const isExpanded = Boolean(expandedPromptTurns[turn.id]);
                const userPromptNumber = isUser
                  ? userTurns.findIndex((u) => u.id === turn.id) + 1
                  : null;

                return (
                  <div key={turn.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {isUser ? `Prompt #${userPromptNumber}` : 'AI Assistant'}
                      </span>

                      {isUser && pScore && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedPromptTurns((prev) => ({
                              ...prev,
                              [turn.id]: !prev[turn.id],
                            }))
                          }
                          className="inline-flex items-center gap-1 font-mono tabular-nums text-indigo-700 dark:text-indigo-400 hover:underline"
                        >
                          <span>Score {pScore.total_40}/40</span>
                          <span aria-hidden="true" className="text-slate-400">·</span>
                          <span className="text-slate-500 dark:text-slate-400">
                            {pScore.prompt_tokens} tok
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
                        </button>
                      )}

                      {!isUser && turn.billable_tokens > 0 && (
                        <span className="font-mono tabular-nums text-slate-400 dark:text-slate-500">
                          {turn.billable_tokens.toLocaleString()} tok
                        </span>
                      )}
                    </div>

                    {isUser ? (
                      <div className="rounded-lg px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words bg-indigo-600 text-white">
                        {turn.content}
                      </div>
                    ) : (
                      (() => {
                        const parsed = parseAssistantReply(turn.content);
                        const codeOpen = Boolean(expandedCodeTurns[turn.id]);
                        return (
                          <div className="rounded-lg px-3.5 py-2.5 text-xs leading-relaxed bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 space-y-2">
                            {parsed.codeBlock && (
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                  Updated editor ({parsed.codeLineCount} lines)
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedCodeTurns((prev) => ({
                                      ...prev,
                                      [turn.id]: !prev[turn.id],
                                    }))
                                  }
                                  className="text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 font-medium whitespace-nowrap"
                                >
                                  {codeOpen ? 'Hide snippet' : 'View snippet'}
                                </button>
                              </div>
                            )}
                            {parsed.prose && (
                              <div className="whitespace-pre-wrap break-words text-xs text-slate-700 dark:text-slate-300">
                                {renderInlineCode(parsed.prose)}
                              </div>
                            )}
                            {parsed.codeBlock && codeOpen && (
                              <pre className="mt-1 max-h-60 overflow-auto rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300 whitespace-pre">
                                {parsed.codeBlock}
                              </pre>
                            )}
                          </div>
                        );
                      })()
                    )}

                    {/* Expandable Per-Prompt Real Rubric Score Breakdown */}
                    {isUser && pScore && isExpanded && (
                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/70 p-3 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            Prompt #{userPromptNumber} Rubric Breakdown
                          </span>
                          <span className="font-mono tabular-nums">
                            Det {pScore.deterministic_total}/20 + Judge {pScore.llm_total}/20
                          </span>
                        </div>
                        <div className="space-y-1">
                          {pScore.dimensions.map((d) => (
                            <div
                              key={d.key}
                              className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-400"
                            >
                              <span>{d.label}</span>
                              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                                {d.total} / 8
                              </span>
                            </div>
                          ))}
                        </div>
                        <p className="pt-1.5 border-t border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                          {pScore.summary_note}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })
            )}
            {sendingChat && (
              <div className="text-xs text-slate-500 dark:text-slate-400 animate-pulse">
                Generating code &amp; scoring your prompt...
              </div>
            )}
          </div>

          {/* Quiet Pre-Send Token Coach (appears only when actionable) */}
          <TokenCoachPanel
            sessionId={session.id}
            draft={promptDraft}
            budgetRemaining={budgetRemaining}
            challengeStatement={activeChallenge.statement}
            previousTurnTexts={previousTurnTexts}
            currentCode={session.current_code}
            onReplaceDraft={setPromptDraft}
            apiFetch={apiFetch}
          />

          {/* Clean Prompt Composer */}
          <form
            onSubmit={handleSendChat}
            className="border-t border-slate-200 dark:border-slate-800 p-4 bg-white dark:bg-slate-900 shrink-0"
          >
            <div className="flex gap-2.5 items-end">
              <textarea
                aria-label="Prompt to AI assistant"
                rows={3}
                disabled={isDebugLocked || sendingChat}
                value={promptDraft}
                onPaste={handlePasteIntegrity}
                onChange={(e) => handlePromptChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    handleSendChat(e);
                  }
                }}
                placeholder={
                  isDebugLocked
                    ? 'Submit your one-line root cause diagnosis above to unlock...'
                    : 'Write a clear prompt specifying constraints and edge cases (Ctrl/Cmd + Enter)...'
                }
                className="flex-1 resize-none rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={isDebugLocked || sendingChat || !promptDraft.trim()}
                aria-label="Send prompt to AI"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                Send
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
