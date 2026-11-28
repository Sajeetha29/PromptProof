import { useEffect, useMemo, useState } from 'react';
import {
  CartesianGrid,
  LabelList,
  Legend,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileSpreadsheet,
  Flag,
  History,
  Loader2,
  Pause,
  Play,
  PlayCircle,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useDebouncedCallback, useSocketConnected, useSocketEvent } from '../lib/socket';
import { ScorecardView } from './ScorecardView';
import { RaceReplay } from './RaceReplay';
import type {
  AuditLogEntry,
  CandidateArchetype,
  CodeVersion,
  CohortRow,
  ExecutionRecord,
  IntegrityEvent,
  Scorecard,
  Session,
  Turn,
} from '../lib/types';

interface ScorecardBundle {
  scorecard: Scorecard;
  session: Session | null;
  gold_path: { turns: number; tokens: number };
  turns: Turn[];
  code_versions: CodeVersion[];
  executions: ExecutionRecord[];
  integrity_events: IntegrityEvent[];
}

interface ActiveSessionRow {
  session_id: string;
  candidate_name: string;
  challenge_title: string;
  phase: string;
  prompts: number;
  last_run: string | null;
  started_at: string;
  deadline_at: string;
}

function minutesLeft(deadlineIso: string, nowMs: number): number {
  return Math.max(0, Math.round((Date.parse(deadlineIso) - nowMs) / 60000));
}

type EvaluatorTab = 'candidates' | 'compare' | 'race' | 'activity';
type CandidateFilter = 'all' | 'strong' | 'review';

const RADAR_COLORS = ['#4f46e5', '#0d9488', '#d97706'];

function plainStyleLabel(archetype: CandidateArchetype): string {
  switch (archetype) {
    case 'Precise Engineer':
      return 'Clear & Focused';
    case 'Strategic Debugger':
      return 'Strong Debugger';
    case 'Over-Explainer':
      return 'Verbose Prompts';
    case 'Brute-Forcer':
      return 'Many Retries';
    case 'Blind Copy-Paster':
      return 'Low Verification';
    default:
      return archetype;
  }
}

function efficiencyTier(index: number | null): { label: string; tone: string } {
  if (index === null) {
    return { label: 'N/A', tone: 'text-slate-400 dark:text-slate-500' };
  }
  if (index >= 35) {
    return { label: 'High', tone: 'text-emerald-700 dark:text-emerald-400' };
  }
  if (index >= 18) {
    return { label: 'Moderate', tone: 'text-slate-700 dark:text-slate-300' };
  }
  return { label: 'Low', tone: 'text-amber-700 dark:text-amber-400' };
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

export function EvaluatorCockpit() {
  const { apiFetch, token, user } = useAppStore();
  const [cohort, setCohort] = useState<CohortRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<EvaluatorTab>('candidates');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<CandidateFilter>('all');
  const [selectedForCompare, setSelectedForCompare] = useState<string[]>([]);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  // Drill-down views
  const [activeScorecard, setActiveScorecard] = useState<ScorecardBundle | null>(null);
  const [replayBundle, setReplayBundle] = useState<ScorecardBundle | null>(null);
  const [replayStep, setReplayStep] = useState(0);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [loadingReplayId, setLoadingReplayId] = useState<string | null>(null);

  // Manual Score Adjustment Modal
  const [overrideTarget, setOverrideTarget] = useState<CohortRow | null>(null);
  const [overrideScore, setOverrideScore] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [savingOverride, setSavingOverride] = useState(false);

  const [activeSessions, setActiveSessions] = useState<ActiveSessionRow[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadData = async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    try {
      const [cData, aData] = await Promise.all([
        apiFetch<{ cohort: CohortRow[]; active_sessions?: ActiveSessionRow[] }>('/api/evaluator/cohort'),
        apiFetch<{ logs: AuditLogEntry[] }>('/api/evaluator/audit-log'),
      ]);
      setCohort(cData.cohort);
      setActiveSessions(cData.active_sessions || []);
      setAuditLogs(aData.logs);
      setSelectedForCompare((prev) =>
        prev.length === 0 && cData.cohort.length > 0 ? cData.cohort.slice(0, 3).map((r) => r.session_id) : prev
      );
    } catch (err) {
      if (!opts.silent) {
        setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Failed to load dashboard.' });
      }
    } finally {
      if (!opts.silent) setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Realtime: new submissions, overrides, candidates starting, integrity signals, audit entries
  const liveConnected = useSocketConnected();
  const refreshSilently = useDebouncedCallback(() => loadData({ silent: true }), 600);
  useSocketEvent('cohort:changed', refreshSilently);
  useSocketEvent('audit:changed', refreshSilently);
  useSocketEvent<{ kind: string }>('drive:event', (evt) => {
    if (evt.kind === 'invite_status' || evt.kind === 'score') refreshSilently();
  });
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const filteredCohort = useMemo(() => {
    return cohort.filter((row) => {
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        row.candidate_name.toLowerCase().includes(q) ||
        row.challenge_title.toLowerCase().includes(q) ||
        plainStyleLabel(row.archetype).toLowerCase().includes(q);
      const matchesStatus =
        statusFilter === 'all'
          ? true
          : statusFilter === 'strong'
            ? row.total_score >= 75
            : row.integrity_flag || row.integrity_risk_level !== 'Low';
      return matchesSearch && matchesStatus;
    });
  }, [cohort, searchQuery, statusFilter]);

  const scatterData = useMemo(() => {
    return cohort
      .filter((r) => r.efficiency_index !== null)
      .map((r) => ({
        name: r.candidate_name,
        workStyle: plainStyleLabel(r.archetype),
        score: r.total_score,
        efficiency: r.efficiency_index ?? 0,
        tokens: r.total_billable_tokens,
      }));
  }, [cohort]);

  const compareCandidates = useMemo(
    () => cohort.filter((r) => selectedForCompare.includes(r.session_id)).slice(0, 3),
    [cohort, selectedForCompare]
  );

  const radarData = useMemo(() => {
    const axes = [
      { metric: 'Prompt Quality', max: 40, key: 'prompt_quality_score' as const },
      { metric: 'Iteration', max: 10, key: 'prompt_improvement_score' as const },
      { metric: 'Tests & Replay', max: 30, key: 'test_cases_score' as const },
      { metric: 'Debugging', max: 20, key: 'debug_cases_score' as const },
    ];
    return axes.map((axis) => {
      const point: Record<string, string | number> = { metric: axis.metric };
      compareCandidates.forEach((cand) => {
        point[cand.candidate_name] = Math.round((cand[axis.key] / axis.max) * 100);
      });
      return point;
    });
  }, [compareCandidates]);

  const toggleCompareCandidate = (sessionId: string) => {
    setSelectedForCompare((prev) => {
      if (prev.includes(sessionId)) return prev.filter((id) => id !== sessionId);
      if (prev.length >= 3) return [...prev.slice(1), sessionId];
      return [...prev, sessionId];
    });
  };

  const openScorecard = async (sessionId: string) => {
    setActionMessage(null);
    try {
      const data = await apiFetch<ScorecardBundle>(`/api/sessions/${sessionId}/scorecard`);
      setActiveScorecard(data);
    } catch (err) {
      setActionMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load scorecard.',
      });
    }
  };

  const openReplay = async (sessionId: string) => {
    setActionMessage(null);
    setLoadingReplayId(sessionId);
    setReplayPlaying(false);
    try {
      const data = await apiFetch<ScorecardBundle>(`/api/sessions/${sessionId}/scorecard`);
      setReplayBundle(data);
      setReplayStep(0);
    } catch (err) {
      setActionMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load session replay.',
      });
    } finally {
      setLoadingReplayId(null);
    }
  };

  const handleExportExcel = async () => {
    setExportingExcel(true);
    setActionMessage(null);
    try {
      const resp = await fetch('/api/evaluator/export.xlsx', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.error || `Excel export failed (${resp.status})`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `promptproof-evaluator-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setActionMessage({
        type: 'success',
        text: 'Excel report downloaded (Summary, Rubric Breakdown, Token Analytics, Integrity Log, and Prompt History).',
      });
    } catch (err) {
      setActionMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not export Excel report.',
      });
    } finally {
      setExportingExcel(false);
    }
  };

  // Auto-advance timer when Session Replay playback is active
  const replayUserTurnsCount = (replayBundle?.turns ?? []).filter((t) => t.role === 'user').length;
  useEffect(() => {
    if (!replayPlaying || !replayBundle) return;
    if (replayStep >= replayUserTurnsCount - 1) {
      setReplayPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setReplayStep((s) => Math.min(replayUserTurnsCount - 1, s + 1));
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [replayPlaying, replayStep, replayBundle, replayUserTurnsCount]);

  const handleSubmitOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideTarget) return;
    setOverrideError(null);
    setSavingOverride(true);
    try {
      await apiFetch('/api/evaluator/override', {
        method: 'POST',
        body: JSON.stringify({
          session_id: overrideTarget.session_id,
          override_total: Number(overrideScore),
          reason: overrideReason,
        }),
      });
      setOverrideTarget(null);
      setOverrideScore('');
      setOverrideReason('');
      await loadData();
      if (activeScorecard?.scorecard.session_id === overrideTarget.session_id) {
        await openScorecard(overrideTarget.session_id);
      }
    } catch (err) {
      setOverrideError(err instanceof Error ? err.message : 'Adjustment failed');
    } finally {
      setSavingOverride(false);
    }
  };

  // Full Scorecard Drill-Down
  if (activeScorecard) {
    return (
      <ScorecardView
        scorecard={activeScorecard.scorecard}
        turns={activeScorecard.turns}
        codeVersions={activeScorecard.code_versions}
        executions={activeScorecard.executions}
        integrityEvents={activeScorecard.integrity_events}
        goldPath={activeScorecard.gold_path}
        onBack={() => setActiveScorecard(null)}
        canOverride
        onOpenOverride={() => {
          const match = cohort.find((c) => c.session_id === activeScorecard.scorecard.session_id);
          if (match) {
            setOverrideTarget(match);
            setOverrideScore(String(match.total_score));
          }
        }}
      />
    );
  }

  const avgScore =
    cohort.length > 0
      ? Math.round((cohort.reduce((s, r) => s + r.total_score, 0) / cohort.length) * 10) / 10
      : null;

  const effRows = cohort.filter((r) => r.efficiency_index !== null);
  const avgEfficiency =
    effRows.length > 0
      ? Math.round(
          (effRows.reduce((s, r) => s + (r.efficiency_index ?? 0), 0) / effRows.length) * 10
        ) / 10
      : null;

  const needsReviewCount = cohort.filter(
    (r) => r.integrity_flag || r.integrity_risk_level !== 'Low'
  ).length;

  const allReplayTurns = [...(replayBundle?.turns ?? [])].sort((a, b) => a.turn_index - b.turn_index);
  const replayTurns = allReplayTurns.filter((t) => t.role === 'user');
  const currentReplayTurn = replayTurns[replayStep] ?? null;
  const nextUserTurnIndex = replayTurns[replayStep + 1]?.turn_index ?? Infinity;
  const currentReplayAssistant = currentReplayTurn
    ? allReplayTurns.find(
        (t) =>
          t.role === 'assistant' &&
          t.turn_index > currentReplayTurn.turn_index &&
          t.turn_index < nextUserTurnIndex
      ) ?? null
    : null;
  const currentReplayCode =
    replayBundle?.code_versions.find(
      (cv) =>
        (currentReplayAssistant && cv.turn_id === currentReplayAssistant.id) ||
        (currentReplayTurn && cv.turn_id === currentReplayTurn.id)
    ) ??
    replayBundle?.code_versions[replayStep] ??
    null;

  return (
    <div className="mx-auto max-w-7xl px-6 py-8 space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Evaluator Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Review candidate scores, see how they worked with AI, and open full evidence scorecards.
          </p>
        </div>

        <div className="flex items-center gap-3">
        <span
          className={`inline-flex items-center gap-1.5 text-xs font-medium ${liveConnected ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500'}`}
        >
          <span className={`h-2 w-2 rounded-full ${liveConnected ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
          {liveConnected ? 'Live updates' : 'Reconnecting…'}
        </span>
        <button
          type="button"
          disabled={exportingExcel}
          onClick={handleExportExcel}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-slate-100 px-4 py-2 text-xs font-semibold text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          {exportingExcel ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <FileSpreadsheet className="h-4 w-4" />
          )}
          {exportingExcel ? 'Generating Excel...' : 'Export Excel (.xlsx)'}
        </button>
        </div>
      </div>

      {/* Live: candidates currently taking an assessment */}
      {activeSessions.length > 0 && (
        <section
          aria-label="Assessments in progress"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-900 dark:text-white">
              In progress now · {activeSessions.length}
            </span>
            <span className="text-slate-500 dark:text-slate-400">Updates as candidates prompt, run tests and submit</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {activeSessions.slice(0, 8).map((s) => {
              const left = minutesLeft(s.deadline_at, nowMs);
              return (
                <div
                  key={s.session_id}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3 py-2 text-xs space-y-0.5"
                >
                  <div className="font-semibold text-slate-900 dark:text-white truncate">{s.candidate_name}</div>
                  <div className="text-slate-500 dark:text-slate-400 truncate">{s.challenge_title}</div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    {s.phase} · {s.prompts} prompt{s.prompts === 1 ? '' : 's'}
                    {s.last_run ? ` · tests ${s.last_run}` : ''} ·{' '}
                    <span className={left <= 5 ? 'text-amber-700 dark:text-amber-400' : ''}>{left}m left</span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {actionMessage && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs flex items-center justify-between gap-3 ${
            actionMessage.type === 'error'
              ? 'border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
              : 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          <span>{actionMessage.text}</span>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            className="text-xs font-medium hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 4 Plain-English KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Candidates Reviewed
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {cohort.length}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
            Completed &amp; active sessions
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Average Score
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {avgScore !== null ? `${avgScore}` : '—'}
            <span className="text-sm font-normal text-slate-400 dark:text-slate-500"> / 100</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
            Prompts, tests &amp; debugging
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Needs Review
          </div>
          <div
            className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
              needsReviewCount > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {needsReviewCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
            {needsReviewCount > 0 ? 'Sessions with integrity notes' : 'All sessions look clean'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Avg AI Efficiency
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {avgEfficiency !== null ? avgEfficiency : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
            Score points per 1k AI tokens
          </div>
        </div>
      </div>

      {/* Clean 3-Tab View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-6 text-sm font-medium">
          <button
            type="button"
            onClick={() => setActiveTab('candidates')}
            className={`pb-3 inline-flex items-center gap-2 border-b-2 transition-colors ${
              activeTab === 'candidates'
                ? 'border-indigo-600 text-slate-900 dark:text-white'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Users className="h-4 w-4" />
            Candidates ({cohort.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('compare')}
            className={`pb-3 inline-flex items-center gap-2 border-b-2 transition-colors ${
              activeTab === 'compare'
                ? 'border-indigo-600 text-slate-900 dark:text-white'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            Compare &amp; Trends
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('race')}
            className={`pb-3 inline-flex items-center gap-2 border-b-2 transition-colors ${
              activeTab === 'race'
                ? 'border-indigo-600 text-slate-900 dark:text-white'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Flag className="h-4 w-4" />
            Race Replay
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('activity')}
            className={`pb-3 inline-flex items-center gap-2 border-b-2 transition-colors ${
              activeTab === 'activity'
                ? 'border-indigo-600 text-slate-900 dark:text-white'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <History className="h-4 w-4" />
            Score Adjustments ({auditLogs.length})
          </button>
        </div>

        {activeTab === 'candidates' && selectedForCompare.length > 0 && (
          <button
            type="button"
            onClick={() => setActiveTab('compare')}
            className="mb-2 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
          >
            Compare {selectedForCompare.length} selected →
          </button>
        )}
      </div>

      {activeTab === 'race' && <RaceReplay onOpenScorecard={openScorecard} />}

      {/* TAB 1: CANDIDATES TABLE (DEFAULT CALM VIEW) */}
      {activeTab === 'candidates' && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {/* Toolbar */}
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by candidate or problem..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'strong', label: 'Top Performers (75+)' },
                  { id: 'review', label: 'Needs Review' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                    statusFilter === f.id
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Clean 6-Column Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <th className="py-3 pl-4 pr-3">Candidate</th>
                  <th className="py-3 px-3">Overall Score</th>
                  <th className="py-3 px-3">Score Breakdown</th>
                  <th className="py-3 px-3">AI Efficiency</th>
                  <th className="py-3 px-3">Review Status</th>
                  <th className="py-3 pl-3 pr-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-500 dark:text-slate-400">
                      Loading candidate evaluations...
                    </td>
                  </tr>
                ) : filteredCohort.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-500 dark:text-slate-400">
                      No candidates match your current filter.
                    </td>
                  </tr>
                ) : (
                  filteredCohort.map((row) => {
                    const eff = efficiencyTier(row.efficiency_index);
                    const scoreColor =
                      row.total_score >= 75
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : row.total_score >= 55
                          ? 'text-slate-900 dark:text-white'
                          : 'text-amber-700 dark:text-amber-400';
                    const checked = selectedForCompare.includes(row.session_id);
                    const needsReview = row.integrity_flag || row.integrity_risk_level !== 'Low';

                    return (
                      <tr
                        key={row.session_id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        {/* Candidate */}
                        <td className="py-3.5 pl-4 pr-3">
                          <div className="flex items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCompareCandidate(row.session_id)}
                              aria-label={`Select ${row.candidate_name} for comparison`}
                              className="mt-1 h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-700 accent-indigo-600 cursor-pointer"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 dark:text-white">
                                {row.candidate_name}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[220px]">
                                {row.challenge_title} · {row.turns_count} prompt
                                {row.turns_count === 1 ? '' : 's'}
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* Overall Score */}
                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className={`font-mono text-base font-bold tabular-nums ${scoreColor}`}>
                            {row.total_score}
                            <span className="text-xs font-normal text-slate-400 dark:text-slate-500">
                              /100
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {plainStyleLabel(row.archetype)}
                          </div>
                        </td>

                        {/* Plain-English Breakdown */}
                        <td className="py-3.5 px-3">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
                            <span>
                              <span className="font-sans text-slate-400 dark:text-slate-500">
                                Prompts{' '}
                              </span>
                              {row.prompt_quality_score}/40
                            </span>
                            <span>
                              <span className="font-sans text-slate-400 dark:text-slate-500">
                                Tests{' '}
                              </span>
                              {row.test_cases_score}/30
                            </span>
                            <span>
                              <span className="font-sans text-slate-400 dark:text-slate-500">
                                Debug{' '}
                              </span>
                              {row.debug_cases_score}/20
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
                            Iteration {row.prompt_improvement_score}/10 · Replay{' '}
                            {row.robustness_pass_at_3}/3
                          </div>
                        </td>

                        {/* AI Efficiency */}
                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className={`font-semibold ${eff.tone}`}>{eff.label}</div>
                          <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                            {row.efficiency_index !== null
                              ? `${row.efficiency_index} pts/1k · ${formatCompactTokens(
                                  row.total_billable_tokens
                                )} tok`
                              : `${formatCompactTokens(row.total_billable_tokens)} tokens`}
                          </div>
                        </td>

                        {/* Review Status */}
                        <td className="py-3.5 px-3 whitespace-nowrap">
                          {needsReview ? (
                            <div className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                {row.integrity_risk_level === 'Review Recommended'
                                  ? 'Needs Review'
                                  : 'Check Notes'}
                              </span>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                              <span>Clear</span>
                            </div>
                          )}
                        </td>

                        {/* Actions */}
                        <td className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openScorecard(row.session_id)}
                              className="inline-flex items-center gap-1 rounded-md bg-slate-900 dark:bg-slate-100 px-2.5 py-1.5 text-[11px] font-medium text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200"
                            >
                              <Eye className="h-3 w-3" />
                              Scorecard
                            </button>
                            <button
                              type="button"
                              disabled={loadingReplayId === row.session_id}
                              onClick={() => openReplay(row.session_id)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                            >
                              {loadingReplayId === row.session_id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <PlayCircle className="h-3 w-3" />
                              )}
                              Replay
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOverrideTarget(row);
                                setOverrideScore(String(row.total_score));
                                setOverrideReason('');
                                setOverrideError(null);
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                            >
                              <SlidersHorizontal className="h-3 w-3" />
                              Adjust
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 2: COMPARE & TRENDS (CLEAN VISUALS ON DEMAND) */}
      {activeTab === 'compare' && (
        <div className="space-y-6">
          {/* Quick Candidate Picker */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-white">
                Candidates in Skill Comparison (pick up to 3)
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Click any candidate name below to add or remove them from the side-by-side radar chart.
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {cohort.map((row) => {
                const active = selectedForCompare.includes(row.session_id);
                return (
                  <button
                    key={row.session_id}
                    type="button"
                    onClick={() => toggleCompareCandidate(row.session_id)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {row.candidate_name} ({row.total_score})
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Score vs Efficiency Scatter */}
            <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Score vs. AI Efficiency
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Further right means a higher score; higher up means fewer AI tokens used per point.
                </p>
              </div>
              <div className="h-[290px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ScatterChart margin={{ top: 18, right: 24, bottom: 20, left: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis
                      type="number"
                      dataKey="score"
                      name="Overall Score"
                      domain={[0, 100]}
                      tick={{ fontSize: 11 }}
                      label={{ value: 'Overall Score (/100)', position: 'bottom', fontSize: 11 }}
                    />
                    <YAxis
                      type="number"
                      dataKey="efficiency"
                      name="Efficiency"
                      tick={{ fontSize: 11 }}
                      label={{
                        value: 'Pts / 1k tokens',
                        angle: -90,
                        position: 'insideLeft',
                        fontSize: 11,
                      }}
                    />
                    <ZAxis range={[70, 70]} />
                    <ReferenceLine x={70} stroke="#cbd5e1" strokeDasharray="4 4" />
                    <Tooltip
                      cursor={{ strokeDasharray: '3 3' }}
                      content={({ payload }) => {
                        if (!payload || !payload.length) return null;
                        const d = payload[0].payload as {
                          name: string;
                          workStyle: string;
                          score: number;
                          efficiency: number;
                          tokens: number;
                        };
                        return (
                          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs shadow-sm space-y-0.5">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {d.name}
                            </div>
                            <div className="text-slate-500">{d.workStyle}</div>
                            <div className="font-mono text-slate-700 dark:text-slate-300">
                              Score: {d.score}/100 · Efficiency: {d.efficiency}
                            </div>
                            <div className="font-mono text-[11px] text-slate-400">
                              {formatCompactTokens(d.tokens)} billable tokens
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Scatter data={scatterData} fill="#4f46e5">
                      <LabelList dataKey="name" position="top" style={{ fontSize: 10 }} />
                    </Scatter>
                  </ScatterChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Side-by-Side Skill Profile Radar */}
            <section className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Skill Profile Comparison
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Percentage earned in each of the four scoring areas.
                </p>
              </div>
              <div className="h-[290px] w-full">
                {compareCandidates.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-slate-400">
                    Select at least one candidate above to compare.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <RadarChart data={radarData}>
                      <PolarGrid stroke="#e2e8f0" />
                      <PolarAngleAxis dataKey="metric" tick={{ fontSize: 11 }} />
                      <PolarRadiusAxis domain={[0, 100]} tick={{ fontSize: 10 }} />
                      {compareCandidates.map((cand, idx) => (
                        <Radar
                          key={cand.session_id}
                          name={cand.candidate_name}
                          dataKey={cand.candidate_name}
                          stroke={RADAR_COLORS[idx % RADAR_COLORS.length]}
                          fill={RADAR_COLORS[idx % RADAR_COLORS.length]}
                          fillOpacity={0.14}
                        />
                      ))}
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Tooltip />
                    </RadarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 3: SCORE ADJUSTMENTS / AUDIT LOG */}
      {activeTab === 'activity' && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Manual Score Adjustments &amp; Review Activity
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Every manual score override requires a written note and is recorded here automatically.
            </p>
          </div>

          {auditLogs.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">
              No manual score adjustments have been made yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="px-5 py-3.5 flex flex-wrap items-start justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="font-medium text-slate-900 dark:text-white">
                      {log.actor_name}{' '}
                      <span className="font-normal text-slate-500 dark:text-slate-400">
                        · {log.action.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-300">{log.details}</div>
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
                    {new Date(log.created_at).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* SESSION REPLAY MODAL */}
      {replayBundle && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Session Replay"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Session Replay · {replayBundle.scorecard.candidate_name}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {replayBundle.scorecard.challenge_title} · Score{' '}
                  {replayBundle.scorecard.total_score}/100
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReplayBundle(null)}
                aria-label="Close replay"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {replayTurns.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  No prompt turns were recorded for this session.
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Turn {replayStep + 1} of {replayTurns.length} (
                        {currentReplayTurn?.phase === 'debug' ? 'Debugging Phase' : 'Build Phase'})
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (replayStep >= replayTurns.length - 1) {
                            setReplayStep(0);
                            setReplayPlaying(true);
                          } else {
                            setReplayPlaying((p) => !p);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700"
                      >
                        {replayPlaying ? (
                          <>
                            <Pause className="h-3.5 w-3.5" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            {replayStep >= replayTurns.length - 1 ? 'Replay All' : 'Auto-Play'}
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={replayStep === 0}
                        onClick={() => {
                          setReplayPlaying(false);
                          setReplayStep((s) => Math.max(0, s - 1));
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={replayStep >= replayTurns.length - 1}
                        onClick={() => {
                          setReplayPlaying(false);
                          setReplayStep((s) => Math.min(replayTurns.length - 1, s + 1));
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                      >
                        Next
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Clickable Turn Timeline Bar */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {replayTurns.map((t, idx) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          setReplayPlaying(false);
                          setReplayStep(idx);
                        }}
                        className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          idx === replayStep
                            ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                            : 'border-slate-200 dark:border-slate-800 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        Turn {idx + 1} · {t.phase === 'debug' ? 'Debug' : 'Build'}
                      </button>
                    ))}
                  </div>

                  {currentReplayTurn && (
                    <div className="space-y-3">
                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          <span>Candidate Prompt</span>
                          <div className="flex items-center gap-3 font-mono font-normal normal-case">
                            {currentReplayTurn.prompt_score && (
                              <span className="text-indigo-700 dark:text-indigo-400 font-semibold">
                                Prompt Score: {currentReplayTurn.prompt_score.total_40}/40
                              </span>
                            )}
                            <span>
                              {currentReplayAssistant?.billable_tokens ?? currentReplayTurn.billable_tokens}{' '}
                              tokens
                            </span>
                          </div>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                          {currentReplayTurn.content}
                        </p>
                      </div>

                      {currentReplayCode ? (
                        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
                          <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              Generated Code (v{currentReplayCode.version_num})
                            </span>
                            <span className="font-mono">
                              Public {currentReplayCode.public_passed}/{currentReplayCode.public_total} ·
                              Hidden {currentReplayCode.hidden_passed}/{currentReplayCode.hidden_total}
                            </span>
                          </div>
                          <pre className="p-4 text-[11.5px] font-mono leading-relaxed text-slate-800 dark:text-slate-200 overflow-x-auto max-h-64">
                            {currentReplayCode.code}
                          </pre>
                        </div>
                      ) : (
                        currentReplayAssistant?.code_extracted && (
                          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
                            <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                              AI Generated Code
                            </div>
                            <pre className="p-4 text-[11.5px] font-mono leading-relaxed text-slate-800 dark:text-slate-200 overflow-x-auto max-h-64">
                              {currentReplayAssistant.code_extracted}
                            </pre>
                          </div>
                        )
                      )}

                      {currentReplayAssistant && (
                        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            AI Assistant Note:{' '}
                          </span>
                          <span>
                            {currentReplayAssistant.content
                              .replace(/```[\s\S]*?```/g, '')
                              .trim() || 'Generated code solution for this turn.'}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  const bundle = replayBundle;
                  setReplayPlaying(false);
                  setReplayBundle(null);
                  setActiveScorecard(bundle);
                }}
                className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Open Full Evidence Scorecard →
              </button>
              <button
                type="button"
                onClick={() => {
                  setReplayPlaying(false);
                  setReplayBundle(null);
                }}
                className="rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MANUAL SCORE ADJUSTMENT MODAL */}
      {overrideTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Adjust Candidate Score"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <form
            onSubmit={handleSubmitOverride}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Adjust Score
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {overrideTarget.candidate_name} · Current score: {overrideTarget.total_score}/100
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                aria-label="Close adjust score modal"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {overrideError && (
              <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-2.5 text-xs text-red-700 dark:text-red-300">
                {overrideError}
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="override-score-input"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Updated Score (0–100)
              </label>
              <input
                id="override-score-input"
                type="number"
                min={0}
                max={100}
                step="0.5"
                required
                value={overrideScore}
                onChange={(e) => setOverrideScore(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="override-reason-input"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Reason for Adjustment
              </label>
              <textarea
                id="override-reason-input"
                rows={3}
                required
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Explain briefly why this score is being updated..."
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                className="rounded-md border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingOverride}
                className="rounded-md bg-slate-900 dark:bg-white px-4 py-2 text-xs font-semibold text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50"
              >
                {savingOverride ? 'Saving...' : 'Save Adjustment'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
