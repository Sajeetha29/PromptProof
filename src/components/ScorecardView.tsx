import { useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Printer,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  CodeVersion,
  ExecutionRecord,
  IntegrityEvent,
  Scorecard,
  Turn,
  UserRole,
} from '../lib/types';

interface ScorecardViewProps {
  scorecard: Scorecard;
  turns: Turn[];
  codeVersions: CodeVersion[];
  executions: ExecutionRecord[];
  integrityEvents: IntegrityEvent[];
  goldPath?: { turns: number; tokens: number };
  onBack?: () => void;
  canOverride?: boolean;
  onOpenOverride?: () => void;
  viewerRole?: UserRole;
}

type EvidenceFocus =
  | { type: 'turn'; turnIndex: number; label: string }
  | { type: 'diff'; label: string }
  | { type: 'tests'; label: string }
  | null;

export function ScorecardView({
  scorecard,
  turns,
  codeVersions,
  executions,
  integrityEvents,
  goldPath,
  onBack,
  canOverride,
  onOpenOverride,
  viewerRole = 'evaluator',
}: ScorecardViewProps) {
  const [evidenceFocus, setEvidenceFocus] = useState<EvidenceFocus>(null);
  const isEvaluatorOrAdmin = viewerRole === 'evaluator' || viewerRole === 'admin';

  const userTurnsCount = turns.filter((t) => t.role === 'user').length;
  const focusedTurn =
    evidenceFocus?.type === 'turn'
      ? turns.find((t) => t.turn_index === evidenceFocus.turnIndex) ||
        turns.filter((t) => t.role === 'user')[0]
      : null;

  const debugFixVersion =
    codeVersions.find((v) => v.source === 'ai_fix' || v.source === 'manual_debug') ||
    codeVersions[codeVersions.length - 1];
  const latestExec = executions[executions.length - 1];

  return (
    <div className="mx-auto max-w-6xl px-6 py-8 space-y-8">
      {/* Top Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </button>
          )}
          <div className="text-xs text-slate-500 dark:text-slate-400">
            <span>Evidence-Backed Assessment Scorecard</span>
            <span aria-hidden="true" className="mx-1.5">·</span>
            <span className="font-mono">Rubric {scorecard.rubric_version}</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {canOverride && onOpenOverride && (
            <button
              type="button"
              onClick={onOpenOverride}
              className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Override Score
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 dark:bg-slate-100 px-3.5 py-2 text-xs font-medium text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
          >
            <Printer className="h-3.5 w-3.5" />
            Print / Save PDF
          </button>
        </div>
      </div>

      {/* Hero Score Reveal Header */}
      <motion.section
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 md:p-8"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-5 space-y-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              <span>{scorecard.challenge_title}</span>
              <span aria-hidden="true" className="mx-1.5">·</span>
              <span>{new Date(scorecard.created_at).toLocaleDateString()}</span>
            </div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {scorecard.candidate_name}
            </h1>
            <div className="flex items-baseline gap-2.5 pt-1">
              <motion.span
                initial={{ scale: 0.92, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ delay: 0.1, duration: 0.3 }}
                className="font-mono text-5xl font-bold tabular-nums text-slate-900 dark:text-white"
              >
                {scorecard.total_score}
              </motion.span>
              <span className="font-mono text-lg text-slate-400 tabular-nums">/ 100</span>
            </div>

            {scorecard.override && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Evaluator Override applied by {scorecard.override.evaluator_name} (computed:{' '}
                {scorecard.computed_total_score}). Reason: {scorecard.override.reason}
              </p>
            )}

            {isEvaluatorOrAdmin && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400">Archetype Classification</div>
                <div className="mt-0.5 text-sm font-semibold text-indigo-700 dark:text-indigo-400">
                  {scorecard.archetype}
                </div>
                <ul className="mt-1 space-y-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {scorecard.archetype_signals.map((sig, i) => (
                    <li key={i}>• {sig}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* 4-Area Rubric Summary */}
          <div
            className={`${
              isEvaluatorOrAdmin ? 'lg:col-span-4' : 'lg:col-span-7'
            } grid grid-cols-2 gap-4 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 pt-5 lg:pt-0 lg:pl-6`}
          >
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Prompt Quality</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {scorecard.prompt_quality.total}
                <span className="text-sm font-normal text-slate-400"> / 40</span>
              </div>
              {isEvaluatorOrAdmin && scorecard.prompt_quality.has_disagreement && (
                <div className="mt-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  Judge spread &gt; 1 flagged
                </div>
              )}
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Prompt Improvement</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {scorecard.prompt_improvement.total}
                <span className="text-sm font-normal text-slate-400"> / 10</span>
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Tests &amp; Replay</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {scorecard.test_cases.total}
                <span className="text-sm font-normal text-slate-400"> / 30</span>
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                Replay pass@3: {scorecard.test_cases.robustness_pass_at_3}/3
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Debug Diagnosis</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {scorecard.debug_cases.total}
                <span className="text-sm font-normal text-slate-400"> / 20</span>
              </div>
            </div>
            {!isEvaluatorOrAdmin && (
              <div className="col-span-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                Your assessment has been submitted and recorded. Token Efficiency Index, cohort percentiles, and proctoring signals are reviewed exclusively by your hiring organization’s evaluators.
              </div>
            )}
          </div>

          {/* Separate Efficiency Index (Strictly Evaluator & Admin Only) */}
          {isEvaluatorOrAdmin && (
            <div className="lg:col-span-3 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 pt-5 lg:pt-0 lg:pl-6 space-y-3">
              <div>
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Efficiency Index (Evaluator Only)
                </div>
                <div className="mt-1 font-mono text-3xl font-bold tabular-nums text-indigo-700 dark:text-indigo-400">
                  {scorecard.efficiency_index !== null ? scorecard.efficiency_index : 'n/a'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {scorecard.efficiency_index !== null
                    ? `Score per 1k billable tokens · ${scorecard.cohort_percentile ?? 'n/a'}th percentile`
                    : scorecard.efficiency_unavailable_reason || 'Token telemetry unavailable'}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 font-mono text-xs tabular-nums">
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>Billable tokens</span>
                  <span className="text-slate-900 dark:text-slate-100">
                    {scorecard.total_billable_tokens.toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>Cached read</span>
                  <span className="text-indigo-600 dark:text-indigo-400">
                    {scorecard.total_cached_tokens.toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                  <span>L1–L5 Savings</span>
                  <span>-{scorecard.token_savings_pct}%</span>
                </div>
                {goldPath && (
                  <div className="pt-1 text-[11px] font-sans text-slate-500 dark:text-slate-400">
                    Gold-path: {userTurnsCount} turns / {(scorecard.total_billable_tokens / 1000).toFixed(1)}k tok vs. ref{' '}
                    {goldPath.turns} turns / {(goldPath.tokens / 1000).toFixed(1)}k tok
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </motion.section>

      {/* Main Content + Clickable Evidence Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-8 space-y-6">
          {/* 1. Prompt Quality (40) */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  1. Prompt Quality Breakdown
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  5 dimensions × 8 pts (Deterministic 0–4 + LLM Judge Median of 3 runs 0–4)
                </p>
              </div>
              <span className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {scorecard.prompt_quality.total} / 40
              </span>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {scorecard.prompt_quality.dimensions.map((dim) => (
                <div key={dim.key} className="p-5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {dim.label}
                      </span>
                      {dim.judge_disagreement && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Judge disagreement (runs: {dim.llm_runs.join(', ')})
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                      Det {dim.deterministic_score}/4 + LLM {dim.llm_score}/4 ={' '}
                      <strong className="text-sm text-slate-900 dark:text-slate-100">
                        {dim.total}/8
                      </strong>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{dim.rationale}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <blockquote className="text-xs font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 max-w-xl truncate">
                      &ldquo;{dim.evidence_quote}&rdquo;
                    </blockquote>
                    <button
                      type="button"
                      onClick={() =>
                        setEvidenceFocus({
                          type: 'turn',
                          turnIndex: dim.turn_index ?? 1,
                          label: `${dim.label} — Turn ${dim.turn_index ?? 1}`,
                        })
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap shrink-0 no-print"
                    >
                      Inspect Turn {dim.turn_index ?? 1}
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 1b. Per-Prompt Turn-by-Turn Evaluation */}
          {scorecard.per_prompt_scores && scorecard.per_prompt_scores.length > 0 && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Per-Prompt Evaluation ({scorecard.per_prompt_scores.length}{' '}
                    {scorecard.per_prompt_scores.length === 1 ? 'prompt' : 'prompts'})
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Each individual prompt submitted by the candidate scored out of 40 across all 5 rubric dimensions
                  </p>
                </div>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {scorecard.per_prompt_scores.map((ps, idx) => (
                  <div key={`${ps.turn_index}-${idx}`} className="p-5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          Prompt #{idx + 1} (Turn {ps.turn_index})
                        </span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="capitalize text-slate-500 dark:text-slate-400">{ps.phase}</span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {ps.word_count} words · {ps.prompt_tokens} tok
                        </span>
                        {ps.duplicate_of_turn !== null && (
                          <span className="text-amber-700 dark:text-amber-400 font-medium">
                            Near-duplicate of Turn {ps.duplicate_of_turn}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                          {ps.total_40} / 40
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEvidenceFocus({
                              type: 'turn',
                              turnIndex: ps.turn_index,
                              label: `Prompt #${idx + 1} (Turn ${ps.turn_index})`,
                            })
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap shrink-0 no-print"
                        >
                          Inspect
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] font-mono tabular-nums">
                      {ps.dimensions.map((d) => {
                        const shortLabel =
                          d.key === 'edge_cases_examples'
                            ? 'Edge Cases'
                            : d.key === 'context_relevance'
                              ? 'Conciseness'
                              : d.key === 'verification_criteria'
                                ? 'Verification'
                                : d.label;
                        return (
                          <div
                            key={d.key}
                            title={d.label}
                            className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 px-2.5 py-1.5"
                          >
                            <div className="font-sans text-[10px] text-slate-500 dark:text-slate-400">
                              {shortLabel}
                            </div>
                            <div className="font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                              {d.total} / 8
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400">{ps.summary_note}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 2. Prompt Improvement (10) */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                2. Prompt Improvement &amp; Iteration
              </h2>
              <span className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {scorecard.prompt_improvement.total} / 10
              </span>
            </div>
            <div className="grid grid-cols-3 gap-4 pt-1 font-mono text-xs tabular-nums">
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Quality Delta</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {scorecard.prompt_improvement.quality_delta_score} / 5
                </div>
              </div>
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Test Progression</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {scorecard.prompt_improvement.test_progression_score} / 5
                </div>
              </div>
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Duplicate Penalty</div>
                <div className="mt-0.5 text-sm font-semibold text-red-600 dark:text-red-400">
                  -{scorecard.prompt_improvement.duplicate_penalty}
                </div>
              </div>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {scorecard.prompt_improvement.evidence_note}
            </p>
          </section>

          {/* 3. Test Cases & Robustness Replay (30) */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  3. Test Execution &amp; Robustness Replay
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Public (10) + Hidden (14) + Final Prompt 3× Fixed-Seed Replay (6)
                </p>
              </div>
              <span className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {scorecard.test_cases.total} / 30
              </span>
            </div>

            <div className="grid grid-cols-3 gap-4 font-mono text-xs tabular-nums">
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Public Tests</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {scorecard.test_cases.public_passed}/{scorecard.test_cases.public_total} ({scorecard.test_cases.public_score}/10)
                </div>
              </div>
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Hidden Tests</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {scorecard.test_cases.hidden_passed}/{scorecard.test_cases.hidden_total} ({scorecard.test_cases.hidden_score}/14)
                </div>
              </div>
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Robustness Replay</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  pass@3: {scorecard.test_cases.robustness_pass_at_3}/3 ({scorecard.test_cases.robustness_score}/6)
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 font-medium">Replay Run</th>
                    <th className="py-2 font-medium">Fixed Seed</th>
                    <th className="py-2 font-medium">Public</th>
                    <th className="py-2 font-medium">Hidden</th>
                    <th className="py-2 font-medium text-right">Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-mono tabular-nums">
                  {scorecard.test_cases.robustness_runs.map((run) => (
                    <tr key={run.run_index}>
                      <td className="py-2">Run #{run.run_index}</td>
                      <td className="py-2 text-slate-500 dark:text-slate-400">{run.seed}</td>
                      <td className="py-2">
                        {run.public_passed}/{run.public_total}
                      </td>
                      <td className="py-2">
                        {run.hidden_passed}/{run.hidden_total}
                      </td>
                      <td className="py-2 text-right">
                        {run.passed_all ? (
                          <span className="inline-flex items-center gap-1 font-sans font-medium text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Passed
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-sans font-medium text-red-600 dark:text-red-400">
                            <XCircle className="h-3.5 w-3.5" /> Diverged
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <button
              type="button"
              onClick={() => setEvidenceFocus({ type: 'tests', label: 'Final Test Execution Results' })}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline no-print"
            >
              Inspect execution results
              <ExternalLink className="h-3 w-3" />
            </button>
          </section>

          {/* 4. Debug Test Cases (20) */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  4. Seeded Mutation Debugging
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Root-Cause Diagnosis (8) + Post-Fix Pass Rate (8) + Fix Minimality (4)
                </p>
              </div>
              <span className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {scorecard.debug_cases.total} / 20
              </span>
            </div>

            <div className="grid grid-cols-3 gap-4 font-mono text-xs tabular-nums">
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Root Cause</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {scorecard.debug_cases.root_cause_score} / 8
                </div>
              </div>
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Post-Fix Tests</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {scorecard.debug_cases.post_fix_passed}/{scorecard.debug_cases.post_fix_total} (
                  {scorecard.debug_cases.post_fix_score}/8)
                </div>
              </div>
              <div>
                <div className="font-sans text-slate-500 dark:text-slate-400">Fix Minimality</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {scorecard.debug_cases.fix_minimality_score} / 4
                </div>
                <div className="font-sans text-[11px] text-slate-500">
                  {scorecard.debug_cases.diff_lines_changed} diff lines vs {scorecard.debug_cases.mutation_lines} mutated
                </div>
              </div>
            </div>

            <div className="rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1">
              <div className="font-medium text-slate-700 dark:text-slate-300">Submitted Root-Cause Diagnosis:</div>
              <p className="font-mono text-slate-800 dark:text-slate-200">
                &ldquo;{scorecard.debug_cases.root_cause_quote}&rdquo;
              </p>
              <p className="text-slate-500 dark:text-slate-400">{scorecard.debug_cases.root_cause_rationale}</p>
            </div>

            <button
              type="button"
              onClick={() => setEvidenceFocus({ type: 'diff', label: 'Debug Fix Unified Diff' })}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline no-print"
            >
              Inspect debug fix diff
              <ExternalLink className="h-3 w-3" />
            </button>
          </section>
        </div>

        {/* Right Column: Integrity Evidence (Evaluator/Admin Only) + Interactive Evidence Inspector */}
        <aside className="lg:col-span-4 space-y-6">
          {isEvaluatorOrAdmin && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Integrity Signals
                </h2>
                <span
                  className={`inline-flex items-center gap-1 text-xs font-semibold ${
                    scorecard.integrity_risk_level === 'Review Recommended'
                      ? 'text-red-600 dark:text-red-400'
                      : scorecard.integrity_risk_level === 'Elevated'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {scorecard.integrity_risk_level === 'Low' ? (
                    <ShieldCheck className="h-4 w-4" />
                  ) : (
                    <ShieldAlert className="h-4 w-4" />
                  )}
                  {scorecard.integrity_risk_level}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Evidence for evaluator review, not an automated verdict.
              </p>
              <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                {scorecard.integrity_signals.map((sig, i) => (
                  <li key={i}>• {sig}</li>
                ))}
              </ul>
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex justify-between text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                <span>Reference similarity</span>
                <span>{scorecard.code_similarity_pct}%</span>
              </div>
              {integrityEvents.length > 0 && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5 max-h-40 overflow-y-auto">
                  {integrityEvents.map((ev) => (
                    <div key={ev.id} className="text-[11px] text-slate-600 dark:text-slate-400">
                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                        [{ev.event_type}]
                      </span>{' '}
                      {ev.details}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Clickable Evidence Inspector */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 sticky top-6">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Evidence Inspector
            </h2>
            {!evidenceFocus ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Click any &ldquo;Inspect&rdquo; link in the rubric breakdown to jump directly to the cited prompt turn, code diff, or test execution record.
              </p>
            ) : (
              <div className="space-y-3">
                <div className="text-xs font-medium text-indigo-700 dark:text-indigo-400">
                  {evidenceFocus.label}
                </div>

                {evidenceFocus.type === 'turn' && focusedTurn && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-mono text-slate-500">
                      Turn #{focusedTurn.turn_index} · {focusedTurn.role} · phase: {focusedTurn.phase}
                    </div>
                    <pre className="max-h-72 overflow-auto rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 font-mono text-xs whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                      {focusedTurn.content}
                    </pre>
                  </div>
                )}

                {evidenceFocus.type === 'diff' && debugFixVersion && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-mono text-slate-500">
                      Version v{debugFixVersion.version_num} ({debugFixVersion.source})
                    </div>
                    <pre className="max-h-72 overflow-auto rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 font-mono text-[11px] whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                      {debugFixVersion.diff || debugFixVersion.code}
                    </pre>
                  </div>
                )}

                {evidenceFocus.type === 'tests' && latestExec && (
                  <div className="space-y-1.5 max-h-72 overflow-auto">
                    {latestExec.results.map((r) => (
                      <div
                        key={r.test_id}
                        className="flex items-center justify-between text-xs py-1 border-b border-slate-100 dark:border-slate-800"
                      >
                        <span className="truncate pr-2 text-slate-700 dark:text-slate-300">
                          {r.is_hidden ? `[Hidden] ${r.category}` : r.name}
                        </span>
                        <span
                          className={`font-mono font-medium shrink-0 ${
                            r.passed
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {r.passed ? 'PASS' : 'FAIL'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
