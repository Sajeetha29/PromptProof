import { useState } from 'react';
import { motion } from 'motion/react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import type { TokenStats } from '../store/useAppStore';

interface TokenMeterProps {
  stats: TokenStats;
  hardStop: boolean;
  highConsumptionToast: string | null;
  onDismissToast?: () => void;
}

export function TokenMeter({
  stats,
  hardStop,
  highConsumptionToast,
  onDismissToast,
}: TokenMeterProps) {
  const [expanded, setExpanded] = useState(false);

  const remainingPct = Math.max(0, 100 - stats.used_pct);
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (remainingPct / 100) * circumference;

  const statusMeta =
    stats.status_color === 'red'
      ? {
          stroke: '#dc2626',
          textClass: 'text-red-600 dark:text-red-400',
          label: hardStop ? 'Budget Critical (Hard Stop)' : 'Budget Critical (Advisory)',
        }
      : stats.status_color === 'amber'
        ? {
            stroke: '#d97706',
            textClass: 'text-amber-600 dark:text-amber-400',
            label: 'Elevated Usage',
          }
        : {
            stroke: '#16a34a',
            textClass: 'text-emerald-600 dark:text-emerald-400',
            label: 'Nominal Budget',
          };

  const cumulativeSpark = stats.per_request.reduce<Array<{ req: string; cumulative: number }>>(
    (acc, item) => {
      const prev = acc.length > 0 ? acc[acc.length - 1].cumulative : 0;
      acc.push({ req: item.req, cumulative: prev + item.billable });
      return acc;
    },
    []
  );

  return (
    <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
      {highConsumptionToast && (
        <div
          role="alert"
          className="mb-3 flex items-start justify-between gap-2 rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
            <span>{highConsumptionToast}</span>
          </div>
          {onDismissToast && (
            <button
              type="button"
              onClick={onDismissToast}
              aria-label="Dismiss token warning"
              className="text-amber-700 dark:text-amber-300 hover:underline whitespace-nowrap shrink-0"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {/* Radial gauge */}
          <div className="relative h-16 w-16 shrink-0 flex items-center justify-center">
            <svg className="h-16 w-16 -rotate-90" viewBox="0 0 64 64" aria-hidden="true">
              <circle
                cx="32"
                cy="32"
                r={radius}
                fill="none"
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeWidth="5"
              />
              <motion.circle
                cx="32"
                cy="32"
                r={radius}
                fill="none"
                stroke={statusMeta.stroke}
                strokeWidth="5"
                strokeLinecap="round"
                strokeDasharray={circumference}
                initial={{ strokeDashoffset: circumference }}
                animate={{ strokeDashoffset }}
                transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
              />
            </svg>
            <span className="absolute font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {remainingPct}%
            </span>
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-slate-900 dark:text-slate-100">Live Token Meter</span>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <span className={`font-medium ${statusMeta.textClass}`}>{statusMeta.label}</span>
            </div>
            <div className="mt-1 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {stats.billable_tokens.toLocaleString()}
              </span>{' '}
              billable / {stats.budget.toLocaleString()} budget
              {stats.cached_tokens > 0 && (
                <>
                  {' '}
                  <span aria-hidden="true">·</span>{' '}
                  <span className="text-indigo-600 dark:text-indigo-400">
                    {stats.cached_tokens.toLocaleString()} cached
                  </span>
                </>
              )}
            </div>
            <div className="mt-1 font-mono text-xs tabular-nums text-emerald-700 dark:text-emerald-400">
              {stats.naive_tokens > 0 ? (
                <>
                  Naive {stats.naive_tokens.toLocaleString()} &rarr; Optimized{' '}
                  {stats.optimized_tokens.toLocaleString()} (-{stats.savings_pct}%)
                </>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">
                  Shadow baseline ready · L1–L5 active
                </span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-label="Toggle token analytics charts"
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          {expanded ? 'Hide A/B' : 'A/B Charts'}
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Mini sparkline always visible when requests exist */}
      {cumulativeSpark.length > 0 && !expanded && (
        <div className="mt-2 h-10 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={cumulativeSpark} margin={{ top: 2, right: 2, bottom: 0, left: 2 }}>
              <Area
                type="monotone"
                dataKey="cumulative"
                stroke={statusMeta.stroke}
                fill={statusMeta.stroke}
                fillOpacity={0.12}
                strokeWidth={1.75}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Expanded A/B Naive vs Optimized Bar Chart */}
      {expanded && (
        <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Per-Request Shadow Baseline (Naive vs. Optimized)</span>
            <span className="font-mono tabular-nums">
              Saved {Math.max(0, stats.naive_tokens - stats.optimized_tokens).toLocaleString()} tokens
            </span>
          </div>
          {stats.per_request.length > 0 ? (
            <div className="h-36 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={stats.per_request} margin={{ top: 4, right: 6, left: -16, bottom: 0 }}>
                  <XAxis dataKey="req" tick={{ fontSize: 11 }} stroke="#94a3b8" />
                  <YAxis tick={{ fontSize: 10 }} stroke="#94a3b8" />
                  <Tooltip
                    contentStyle={{
                      fontSize: '12px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                    }}
                  />
                  <Bar dataKey="naive" name="Naive Full-History" fill="#94a3b8" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="optimized" name="Optimized (L1-L5)" fill="#4f46e5" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
              Send your first prompt to record live server-side naive vs. optimized token usage.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
