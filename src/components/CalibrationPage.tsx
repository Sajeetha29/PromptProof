import { useEffect, useState } from 'react';
import { PlayCircle, RefreshCw } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { CalibrationGoldPrompt } from '../lib/types';

interface CalibrationMetrics {
  count: number;
  evaluated_count: number;
  mae: number | null;
  within_2pt_pct: number | null;
  pearson_r: number | null;
  last_evaluated_at: string | null;
}

const DIMENSIONS = [
  ['goal_clarity', 'Goal Clarity'],
  ['io_constraints', 'I/O & Constraints'],
  ['edge_cases_examples', 'Edge Cases & Examples'],
  ['context_relevance', 'Context Relevance'],
  ['verification_criteria', 'Verification Criteria'],
] as const;

export function CalibrationPage() {
  const { apiFetch } = useAppStore();
  const [prompts, setPrompts] = useState<CalibrationGoldPrompt[]>([]);
  const [metrics, setMetrics] = useState<CalibrationMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const applyData = (data: { prompts: CalibrationGoldPrompt[]; metrics: CalibrationMetrics }) => {
    setPrompts(data.prompts);
    setMetrics(data.metrics);
    setSelectedId((prev) => prev ?? data.prompts[0]?.id ?? null);
  };

  const loadCalibration = async () => {
    setLoading(true);
    try {
      applyData(
        await apiFetch<{ prompts: CalibrationGoldPrompt[]; metrics: CalibrationMetrics }>('/api/calibration')
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load calibration set');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCalibration();
  }, []);

  const evaluateOne = async (id: string) => {
    const data = await apiFetch<{ prompts: CalibrationGoldPrompt[]; metrics: CalibrationMetrics }>(
      `/api/calibration/${id}/evaluate`,
      { method: 'POST' }
    );
    applyData(data);
  };

  const handleLiveEvaluate = async (id: string) => {
    setRunningId(id);
    setError(null);
    try {
      await evaluateOne(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Live calibration run failed');
    } finally {
      setRunningId(null);
    }
  };

  const handleRunPending = async (all: boolean) => {
    const targets = prompts.filter((p) => all || p.judge_total === null);
    if (targets.length === 0) return;
    setError(null);
    setBatchProgress({ done: 0, total: targets.length });
    for (let i = 0; i < targets.length; i++) {
      setRunningId(targets[i].id);
      try {
        await evaluateOne(targets[i].id);
      } catch (err) {
        setError(`Stopped at "${targets[i].title}": ${err instanceof Error ? err.message : 'judge run failed'}`);
        break;
      }
      setBatchProgress({ done: i + 1, total: targets.length });
    }
    setRunningId(null);
    setBatchProgress(null);
  };

  const selected = prompts.find((p) => p.id === selectedId) || prompts[0] || null;
  const pendingCount = prompts.filter((p) => p.judge_total === null).length;
  const busy = runningId !== null;

  const metricValue = (v: number | null | undefined, fmt: (n: number) => string) =>
    v === null || v === undefined ? '—' : fmt(v);

  return (
    <div className="mx-auto max-w-7xl px-6 py-8 space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Judge Calibration Lab
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Human-labelled gold prompts benchmark the hybrid Deterministic + 3× Median LLM Judge. Agreement metrics are
            computed only from live judge runs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy || pendingCount === 0}
            onClick={() => handleRunPending(false)}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
          >
            <PlayCircle className="h-3.5 w-3.5" />
            {batchProgress
              ? `Judging ${batchProgress.done}/${batchProgress.total}…`
              : `Run pending (${pendingCount})`}
          </button>
          <button
            type="button"
            disabled={busy || prompts.length === 0}
            onClick={() => handleRunPending(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Re-run all
          </button>
        </div>
      </div>

      {/* Agreement Metrics Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Judged / Gold Set</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {metrics ? `${metrics.evaluated_count} / ${metrics.count}` : '—'}
          </div>
          {metrics?.last_evaluated_at && (
            <div className="mt-1 text-[11px] text-slate-500">
              Last run {new Date(metrics.last_evaluated_at).toLocaleString()}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Pearson Correlation (r)</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {metricValue(metrics?.pearson_r, (n) => n.toFixed(3))}
          </div>
          {metrics && metrics.pearson_r === null && (
            <div className="mt-1 text-[11px] text-slate-500">Needs at least 3 judged prompts</div>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Mean Absolute Error</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {metricValue(metrics?.mae, (n) => `±${n} pts`)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Within ±2 pts Agreement</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-indigo-700 dark:text-indigo-400">
            {metricValue(metrics?.within_2pt_pct, (n) => `${n}%`)}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Gold prompt table */}
        <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4 font-medium">Gold Prompt</th>
                  <th className="py-2.5 px-4 font-medium text-right">Human (/40)</th>
                  <th className="py-2.5 px-4 font-medium text-right">Judge (/40)</th>
                  <th className="py-2.5 px-4 font-medium text-right">Delta</th>
                  <th className="py-2.5 px-4 font-medium text-right">Live Check</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500">
                      Loading calibration prompts...
                    </td>
                  </tr>
                ) : (
                  prompts.map((p) => {
                    const judged = p.judge_total !== null;
                    const delta = judged ? Math.round((p.judge_total! - p.human_total) * 10) / 10 : null;
                    const active = selected?.id === p.id;
                    return (
                      <tr
                        key={p.id}
                        onClick={() => setSelectedId(p.id)}
                        className={`cursor-pointer transition-colors ${
                          active
                            ? 'bg-indigo-50/50 dark:bg-indigo-950/20'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">{p.title}</div>
                          <div className="text-[11px] text-slate-500">{p.challenge_title}</div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                          {p.human_total}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-indigo-700 dark:text-indigo-400 font-semibold">
                          {judged ? p.judge_total : <span className="font-sans font-normal text-slate-400">Not run</span>}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {delta === null ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <span
                              className={
                                Math.abs(delta) <= 2
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }
                            >
                              {delta > 0 ? `+${delta}` : delta}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleLiveEvaluate(p.id);
                            }}
                            aria-label={`Run live 3x judge on ${p.title}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                          >
                            <RefreshCw className={`h-3 w-3 ${runningId === p.id ? 'animate-spin' : ''}`} />
                            {runningId === p.id ? 'Judging...' : judged ? 'Re-run 3×' : 'Run 3×'}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Selected Prompt Breakdown */}
        <aside className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          {selected ? (
            <>
              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {selected.challenge_title} · {selected.id}
                </div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white mt-0.5">{selected.title}</h2>
                {selected.judge_evaluated_at && (
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Judged {new Date(selected.judge_evaluated_at).toLocaleString()}
                  </div>
                )}
              </div>

              <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 text-xs font-mono text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                {selected.prompt_text}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Dimension-by-Dimension Agreement (0–8 pts each)
                </h3>
                {DIMENSIONS.map(([key, label]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100 dark:border-slate-800 font-mono tabular-nums"
                  >
                    <span className="font-sans text-slate-700 dark:text-slate-300">{label}</span>
                    <span>
                      Human <strong>{selected.human_scores[key]}</strong> · Judge{' '}
                      <strong className="text-indigo-600 dark:text-indigo-400">
                        {selected.judge_scores[key] ?? '—'}
                      </strong>
                    </span>
                  </div>
                ))}
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-400">
                <strong>Grader Note:</strong> {selected.notes}
              </p>
            </>
          ) : (
            <p className="text-xs text-slate-500">Select a gold prompt to inspect dimension agreement.</p>
          )}
        </aside>
      </div>
    </div>
  );
}
