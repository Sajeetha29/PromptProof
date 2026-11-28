import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TokenStats } from '../store/useAppStore';

interface CircularTokenGaugeProps {
  remaining: number;
  budget: number;
  stats: TokenStats | null;
  hardStop: boolean;
}

export function CircularTokenGauge({
  remaining,
  budget,
  stats,
  hardStop,
}: CircularTokenGaugeProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const safeBudget = Math.max(1, budget);
  const safeRemaining = Math.max(0, Math.min(safeBudget, remaining));
  const usedTokens = Math.max(0, stats?.billable_tokens ?? safeBudget - safeRemaining);
  const remainingPct = Math.round((safeRemaining / safeBudget) * 100);
  const usedPct = Math.min(100, Math.max(0, 100 - remainingPct));

  const radius = 15.5;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (remainingPct / 100) * circumference;

  const statusColor = stats?.status_color ?? (remainingPct <= 15 ? 'red' : remainingPct <= 35 ? 'amber' : 'green');
  const ringStroke =
    statusColor === 'red'
      ? '#dc2626'
      : statusColor === 'amber'
        ? '#d97706'
        : '#059669';
  const statusText =
    statusColor === 'red'
      ? hardStop
        ? 'Limit Reached'
        : 'Low Budget'
      : statusColor === 'amber'
        ? 'Watch Budget'
        : 'Healthy';
  const statusTextClass =
    statusColor === 'red'
      ? 'text-red-600 dark:text-red-400'
      : statusColor === 'amber'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-emerald-700 dark:text-emerald-400';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Token budget: ${remainingPct}% remaining (${safeRemaining.toLocaleString()} of ${safeBudget.toLocaleString()} tokens)`}
        className="flex items-center gap-2.5 rounded-lg px-2 py-1 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      >
        {/* Precision Circular SVG Gauge */}
        <div className="relative h-9 w-9 shrink-0 flex items-center justify-center">
          <svg className="h-9 w-9 -rotate-90" viewBox="0 0 38 38" aria-hidden="true">
            {/* Subtle outer precision ring */}
            <circle
              cx="19"
              cy="19"
              r={radius}
              fill="none"
              className="stroke-slate-200 dark:stroke-slate-800"
              strokeWidth="3.2"
            />
            {/* Animated circular remaining arc */}
            <circle
              cx="19"
              cy="19"
              r={radius}
              fill="none"
              stroke={ringStroke}
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={strokeDashoffset}
              style={{ transition: 'stroke-dashoffset 450ms cubic-bezier(0.16, 1, 0.3, 1)' }}
            />
          </svg>
          <span className="absolute font-mono text-[9.5px] font-bold tabular-nums text-slate-800 dark:text-slate-100">
            {remainingPct}%
          </span>
        </div>

        {/* Crisp Token Readout */}
        <div className="hidden sm:flex flex-col items-start text-left leading-tight">
          <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
            <span>{safeRemaining.toLocaleString()}</span>
            <span className="font-normal text-slate-400 dark:text-slate-500">
              / {safeBudget.toLocaleString()} tok
            </span>
          </div>
          <div className="flex items-center gap-1 text-[10px]">
            <span className={`font-medium ${statusTextClass}`}>{statusText}</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span className="text-slate-500 dark:text-slate-400">
              {hardStop ? 'Hard cap' : 'Advisory'}
            </span>
          </div>
        </div>

        <ChevronDown
          className={`hidden sm:block h-3.5 w-3.5 text-slate-400 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* Clean Candidate-Safe Budget Popover (no evaluator-only efficiency index) */}
      {open && (
        <div
          role="dialog"
          aria-label="Token budget breakdown"
          className="absolute right-0 top-full mt-2 w-72 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg p-4 z-40 space-y-3.5"
        >
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-white">
                Token Budget
              </div>
              <div className={`text-[11px] font-medium ${statusTextClass}`}>{statusText}</div>
            </div>
            {/* Larger circular gauge inside popover */}
            <div className="relative h-12 w-12 flex items-center justify-center shrink-0">
              <svg className="h-12 w-12 -rotate-90" viewBox="0 0 48 48" aria-hidden="true">
                <circle
                  cx="24"
                  cy="24"
                  r="19.5"
                  fill="none"
                  className="stroke-slate-200 dark:stroke-slate-800"
                  strokeWidth="4"
                />
                <circle
                  cx="24"
                  cy="24"
                  r="19.5"
                  fill="none"
                  stroke={ringStroke}
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeDasharray={2 * Math.PI * 19.5}
                  strokeDashoffset={2 * Math.PI * 19.5 * (1 - remainingPct / 100)}
                />
              </svg>
              <span className="absolute font-mono text-[11px] font-bold tabular-nums text-slate-900 dark:text-white">
                {remainingPct}%
              </span>
            </div>
          </div>

          <div className="space-y-1.5 pt-2.5 border-t border-slate-100 dark:border-slate-800 text-xs font-mono tabular-nums">
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>Remaining</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {safeRemaining.toLocaleString()} tok
              </span>
            </div>
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>Used ({usedPct}%)</span>
              <span className="text-slate-900 dark:text-slate-100">
                {usedTokens.toLocaleString()} tok
              </span>
            </div>
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>Total Budget</span>
              <span className="text-slate-900 dark:text-slate-100">
                {safeBudget.toLocaleString()} tok
              </span>
            </div>
            {stats && stats.per_request.length > 0 && (
              <div className="flex justify-between text-slate-600 dark:text-slate-400">
                <span>AI Requests</span>
                <span className="text-slate-900 dark:text-slate-100">
                  {stats.per_request.length}
                </span>
              </div>
            )}
          </div>

          <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
            {hardStop
              ? 'This assessment enforces a hard stop once the token budget reaches zero. Keep prompts concise and specific.'
              : 'Budget warnings are advisory. Concise, well-scoped prompts preserve headroom for iteration and debugging.'}
          </p>
        </div>
      )}
    </div>
  );
}
