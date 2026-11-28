import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Database,
  Link2,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { Challenge, OptimizationConfig } from '../lib/types';

interface TemporaryDbStatus {
  engine: string;
  storage_mode: 'local-file' | 'os-tmp' | 'in-memory';
  path: string;
  journal_mode: string;
  tables: Record<string, number>;
  total_rows: number;
}

interface AIAssistResponse {
  draft: {
    title: string;
    difficulty: 'Easy' | 'Medium' | 'Hard';
    statement: string;
    function_signature_js: string;
    function_signature_py: string;
    starter_code_js: string;
    starter_code_py: string;
    reference_solution_js: string;
    reference_solution_py: string;
    test_cases: Array<{
      name: string;
      category: string;
      input: string;
      expected_output: string;
      is_hidden: boolean;
    }>;
    bug_mutations: Array<{
      operator: string;
      title: string;
      description: string;
      search_pattern: string;
      replace_pattern: string;
      root_cause_keywords: string[];
      validated: boolean;
      failed_tests_count: number;
    }>;
  };
  validation: {
    reference_passed: number;
    reference_total: number;
    reference_validated: boolean;
    mutations_validated_count: number;
    mutations_total: number;
  };
}

export function AdminConsole() {
  const { challenges, fetchChallenges, clearSession, apiFetch, user, setActiveView } = useAppStore();
  const [selectedId, setSelectedId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState<string | null>(null);
  const [dbStatus, setDbStatus] = useState<TemporaryDbStatus | null>(null);
  const [resettingDb, setResettingDb] = useState(false);
  const [dbMsg, setDbMsg] = useState<string | null>(null);

  // Editable config fields for selected challenge
  const [timeLimit, setTimeLimit] = useState(30);
  const [tokenBudget, setTokenBudget] = useState(10000);
  const [hardStop, setHardStop] = useState(false);
  const [allowDebugEdit, setAllowDebugEdit] = useState(true);
  const [optConfig, setOptConfig] = useState<OptimizationConfig>({
    l1_cached_context: true,
    l2_rolling_summary: true,
    l2_turn_threshold: 4,
    l3_diff_only_code: true,
    l4_trim_test_output: true,
    l5_dedup_paste: true,
  });

  // Admin AI-Assist state
  const [assistStatement, setAssistStatement] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [assistResult, setAssistResult] = useState<AIAssistResponse | null>(null);
  const [assistError, setAssistError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    if (challenges.length > 0 && !selectedId) {
      setSelectedId(challenges[0].id);
    }
  }, [challenges, selectedId]);

  const selectedChallenge: Challenge | undefined = challenges.find((c) => c.id === selectedId);
  const selectedChallengeEditable = Boolean(
    selectedChallenge && (user?.is_platform_admin || selectedChallenge.editable)
  );

  useEffect(() => {
    if (!selectedChallenge) return;
    setTimeLimit(selectedChallenge.time_limit_minutes);
    setTokenBudget(selectedChallenge.token_budget);
    setHardStop(selectedChallenge.hard_token_stop);
    setAllowDebugEdit(selectedChallenge.allow_debug_manual_edit);
    setOptConfig(selectedChallenge.optimization_config);
    setSaveMsg(null);
  }, [selectedChallenge?.id]);

  const [resetAllowed, setResetAllowed] = useState(false);
  const isPlatformAdmin = Boolean(user?.is_platform_admin);

  const fetchDbStatus = async () => {
    if (!isPlatformAdmin) return;
    try {
      const res = await apiFetch<{ status: TemporaryDbStatus; reset_allowed: boolean }>('/api/admin/db-status');
      setDbStatus(res.status);
      setResetAllowed(Boolean(res.reset_allowed));
    } catch {
      // Non-fatal if status endpoint temporarily unavailable
    }
  };

  useEffect(() => {
    fetchDbStatus();
  }, [isPlatformAdmin]);

  const ensureAdminRole = async () => {
    if (user?.role !== 'admin') {
      throw new Error('Only administrators can change challenge settings.');
    }
  };

  const handleResetTempDb = async () => {
    const typed = window.prompt(
      'This permanently deletes ALL organizations, drives, candidates, sessions and scores.\nType RESET to confirm.'
    );
    if (typed !== 'RESET') return;
    setResettingDb(true);
    setDbMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string; status: TemporaryDbStatus }>(
        '/api/admin/db-reset',
        { method: 'POST', body: JSON.stringify({ confirm: 'RESET' }) }
      );
      setDbStatus(res.status);
      clearSession();
      await fetchChallenges();
      setDbMsg(res.message);
    } catch (err) {
      setDbMsg(err instanceof Error ? err.message : 'Failed to reset temporary database.');
    } finally {
      setResettingDb(false);
    }
  };

  const handleSaveChallengeConfig = async () => {
    if (!selectedChallenge) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      await ensureAdminRole();
      await apiFetch(`/api/admin/challenges/${selectedChallenge.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          time_limit_minutes: timeLimit,
          token_budget: tokenBudget,
          hard_token_stop: hardStop,
          allow_debug_manual_edit: allowDebugEdit,
          optimization_config: optConfig,
        }),
      });
      await fetchChallenges();
      setSaveMsg('Challenge configuration and optimization toggles saved.');
    } catch (err) {
      setSaveMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleRunAIAssist = async () => {
    setDrafting(true);
    setAssistError(null);
    setAssistResult(null);
    try {
      await ensureAdminRole();
      const res = await apiFetch<AIAssistResponse>('/api/admin/challenges/ai-assist', {
        method: 'POST',
        body: JSON.stringify({ statement: assistStatement }),
      });
      setAssistResult(res);
    } catch (err) {
      setAssistError(err instanceof Error ? err.message : 'Admin AI-Assist failed');
    } finally {
      setDrafting(false);
    }
  };

  const handlePublishDraft = async () => {
    if (!assistResult) return;
    setPublishing(true);
    setAssistError(null);
    try {
      await ensureAdminRole();
      const res = await apiFetch<{ challenge: Challenge }>('/api/admin/challenges', {
        method: 'POST',
        body: JSON.stringify({
          ...assistResult.draft,
          time_limit_minutes: 30,
          token_budget: 10000,
          hard_token_stop: false,
          allow_debug_manual_edit: true,
        }),
      });
      await fetchChallenges();
      await fetchDbStatus();
      setSelectedId(res.challenge.id);
      setAssistResult(null);
      setSaveMsg(`Published "${res.challenge.title}" and ready for candidate invites.`);
    } catch (err) {
      setAssistError(err instanceof Error ? err.message : 'Publish failed');
    } finally {
      setPublishing(false);
    }
  };

  const handleCopyInviteLink = (challengeId: string) => {
    const url = `${window.location.origin}/?challenge=${challengeId}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    setInviteCopied(url);
  };

  return (
    <div className="mx-auto max-w-7xl px-6 py-8 space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Admin Console
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Configure challenges, toggle L1–L5 token optimization layers, draft &amp; auto-validate new challenges with AI-Assist, and launch candidate invite links.
          </p>
        </div>
      </div>

      {/* Database Status (platform admins only) */}
      {isPlatformAdmin && (
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <Database className="h-4 w-4 text-slate-600 dark:text-slate-400 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Database
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                {dbStatus
                  ? `${dbStatus.engine} · ${dbStatus.journal_mode} · ${Object.keys(dbStatus.tables).length} tables · ${dbStatus.total_rows.toLocaleString()} rows · ${dbStatus.path}`
                  : 'Loading database status...'}
              </p>
            </div>
          </div>

          {resetAllowed && (
            <button
              type="button"
              disabled={resettingDb}
              onClick={handleResetTempDb}
              className="inline-flex items-center gap-1.5 rounded-md border border-red-300 dark:border-red-900 bg-white dark:bg-slate-950 px-3.5 py-2 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RotateCcw className={`h-3.5 w-3.5 ${resettingDb ? 'animate-spin' : ''}`} />
              {resettingDb ? 'Resetting…' : 'Wipe & Re-seed Database'}
            </button>
          )}
        </div>

        {dbStatus && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            {(
              [
                ['Challenges', dbStatus.tables.challenges ?? 0],
                ['Test Cases', dbStatus.tables.test_cases ?? 0],
                ['Sessions', dbStatus.tables.sessions ?? 0],
                ['Scored Runs', dbStatus.tables.scores ?? 0],
                ['Prompt Turns', dbStatus.tables.turns ?? 0],
                ['Calibration', dbStatus.tables.calibration_prompts ?? 0],
              ] as const
            ).map(([label, count]) => (
              <div
                key={label}
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3 py-2"
              >
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {label}
                </div>
                <div className="mt-0.5 text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
                  {count.toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        )}

        {dbMsg && (
          <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">{dbMsg}</p>
        )}
      </section>
      )}

      {/* Admin AI-Assist Builder (Limitation 11) */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Admin AI-Assist Challenge Authoring
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Paste a problem statement to generate public/hidden tests, reference solutions, and 3 bug mutations—automatically sandbox-validated before publishing.
            </p>
          </div>
          <button
            type="button"
            disabled={drafting || assistStatement.trim().length < 20}
            onClick={handleRunAIAssist}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {drafting ? 'Drafting & Auto-Validating...' : 'Draft & Auto-Validate'}
          </button>
        </div>

        <div>
          <label htmlFor="ai-assist-statement" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            Problem Statement
          </label>
          <textarea
            id="ai-assist-statement"
            rows={3}
            value={assistStatement}
            onChange={(e) => setAssistStatement(e.target.value)}
            placeholder="Paste a problem statement, e.g. “Implement twoSumIndices(nums, target) that returns the indices [i, j] of the two numbers summing to target, or [] if none. Handle negatives, duplicates and empty arrays in O(n).”"
            className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        {assistError && (
          <p className="text-xs text-red-600 dark:text-red-400">{assistError}</p>
        )}

        {assistResult && (
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {assistResult.draft.title} · {assistResult.draft.difficulty}
                </h3>
                <div className="mt-1 flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      assistResult.validation.reference_validated
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {assistResult.validation.reference_validated ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : (
                      <XCircle className="h-4 w-4" />
                    )}
                    Reference Solution: {assistResult.validation.reference_passed}/
                    {assistResult.validation.reference_total} tests passed
                  </span>
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    Bug Mutations Verified Failing: {assistResult.validation.mutations_validated_count}/
                    {assistResult.validation.mutations_total}
                  </span>
                </div>
              </div>

              <button
                type="button"
                disabled={publishing}
                onClick={handlePublishDraft}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                {publishing ? 'Publishing...' : 'Publish & Launch'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <div className="font-semibold text-slate-800 dark:text-slate-200 mb-1">
                  Drafted Tests ({assistResult.draft.test_cases.length})
                </div>
                <ul className="space-y-1 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                  {assistResult.draft.test_cases.map((tc, i) => (
                    <li key={i}>
                      [{tc.is_hidden ? 'HIDDEN' : 'PUBLIC'}] {tc.name} ({tc.category})
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="font-semibold text-slate-800 dark:text-slate-200 mb-1">
                  Auto-Validated Bug Mutations ({assistResult.draft.bug_mutations.length})
                </div>
                <ul className="space-y-1 text-slate-600 dark:text-slate-400">
                  {assistResult.draft.bug_mutations.map((bm, i) => (
                    <li key={i} className="flex items-center justify-between gap-2">
                      <span>
                        {bm.title} ({bm.operator})
                      </span>
                      <span
                        className={`font-mono text-[11px] ${
                          bm.validated ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'
                        }`}
                      >
                        {bm.validated ? `fails ${bm.failed_tests_count} test(s)` : 'unverified'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Challenge Catalog & Configuration */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left List */}
        <aside className="lg:col-span-4 space-y-2">
          <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 px-1">
            Active Challenges ({challenges.length})
          </h2>
          {challenges.map((ch) => (
            <button
              key={ch.id}
              type="button"
              onClick={() => setSelectedId(ch.id)}
              className={`w-full text-left rounded-xl border p-4 transition-colors ${
                ch.id === selectedId
                  ? 'border-indigo-600 bg-indigo-50/40 dark:bg-indigo-950/20'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {ch.title}
                </span>
                <span className="text-xs text-slate-500">{ch.difficulty}</span>
              </div>
              <div className="mt-1.5 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {ch.token_budget.toLocaleString()} tok · {ch.time_limit_minutes}m · Rubric {ch.rubric_version}
              </div>
            </button>
          ))}
        </aside>

        {/* Right Configuration Panel */}
        <section className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
          {selectedChallenge ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                    {selectedChallenge.title}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                    {selectedChallenge.function_signature_js} · {selectedChallenge.function_signature_py}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyInviteLink(selectedChallenge.id)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    Generate Invite Link
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      window.history.replaceState({}, '', `/?challenge=${selectedChallenge.id}`);
                      setActiveView('workspace');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 dark:bg-slate-100 px-3 py-1.5 text-xs font-medium text-white dark:text-slate-900 hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Launch Preview
                  </button>
                </div>
              </div>

              {inviteCopied && (
                <div className="rounded-md border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/30 px-3.5 py-2 text-xs flex items-center justify-between gap-2">
                  <span className="font-mono text-indigo-800 dark:text-indigo-200 truncate">
                    Candidate invite link: {inviteCopied}
                  </span>
                  <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 shrink-0">
                    <Copy className="h-3.5 w-3.5" /> Copied
                  </span>
                </div>
              )}

              {/* Timing & Budget Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="admin-time-limit" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Time Limit (minutes)
                  </label>
                  <input
                    id="admin-time-limit"
                    type="number"
                    min={5}
                    max={180}
                    value={timeLimit}
                    onChange={(e) => setTimeLimit(Number(e.target.value))}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="admin-token-budget" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Token Budget (billable tokens)
                  </label>
                  <input
                    id="admin-token-budget"
                    type="number"
                    step={500}
                    min={1000}
                    value={tokenBudget}
                    onChange={(e) => setTokenBudget(Number(e.target.value))}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hardStop}
                    onChange={(e) => setHardStop(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-indigo-600"
                  />
                  <span>
                    <strong className="block text-slate-900 dark:text-slate-100">Hard Token Budget Stop</strong>
                    <span className="text-slate-500 dark:text-slate-400">
                      Advisory warnings by default; enable to block chat when budget hits 0.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowDebugEdit}
                    onChange={(e) => setAllowDebugEdit(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-indigo-600"
                  />
                  <span>
                    <strong className="block text-slate-900 dark:text-slate-100">Allow Manual Edit in Debug Phase</strong>
                    <span className="text-slate-500 dark:text-slate-400">
                      Unlocks Monaco editor in Debug only after Root Cause diagnosis is submitted.
                    </span>
                  </span>
                </label>
              </div>

              {/* Token Optimization Engine L1–L5 Toggles */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Token Optimization Engine (L1–L5 Layers)
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    All active by default · Shadow baseline always tracked
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  {(
                    [
                      ['l1_cached_context', 'L1: Cached System Context', 'Caches static system prompt + challenge spec across turns.'],
                      ['l2_rolling_summary', 'L2: Rolling Summary', 'Compresses older turns into <=150 tokens via fast model after turn threshold.'],
                      ['l3_diff_only_code', 'L3: Diff-Only Code Context', 'Sends unified diff vs last seen code instead of full file.'],
                      ['l4_trim_test_output', 'L4: Trimmed Test Output', 'Sends failing tests only, first 5 lines of each trace.'],
                      ['l5_dedup_paste', 'L5: Duplicate-Paste Detection', 'Detects repeated spec/history pastes and offers one-click stripping.'],
                    ] as const
                  ).map(([key, title, desc]) => (
                    <label
                      key={key}
                      className="flex items-start gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 p-3 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(optConfig[key])}
                        onChange={(e) =>
                          setOptConfig((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                        className="mt-0.5 rounded border-slate-300 text-indigo-600"
                      />
                      <span>
                        <strong className="block text-slate-900 dark:text-slate-100">{title}</strong>
                        <span className="text-slate-500 dark:text-slate-400">{desc}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Rubric Weights Summary */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                  Rubric {selectedChallenge.rubric_version}: Prompt Quality ({selectedChallenge.rubric_weights.prompt_quality}) · Improvement ({selectedChallenge.rubric_weights.prompt_improvement}) · Tests + Replay ({selectedChallenge.rubric_weights.test_cases}) · Debug ({selectedChallenge.rubric_weights.debug_cases})
                  {selectedChallengeEditable ? '' : ' · Global library challenge (read-only for your organization)'}
                </div>
                <button
                  type="button"
                  disabled={saving || !selectedChallengeEditable}
                  title={selectedChallengeEditable ? undefined : 'Only platform administrators can edit global library challenges.'}
                  onClick={handleSaveChallengeConfig}
                  className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? 'Saving...' : 'Save Configuration'}
                </button>
              </div>
              {saveMsg && (
                <p className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">{saveMsg}</p>
              )}
            </>
          ) : (
            <p className="text-sm text-slate-500">Select a challenge to configure.</p>
          )}
        </section>
      </div>
    </div>
  );
}
