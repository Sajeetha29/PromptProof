import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Award, Flag, Fuel, Gauge, Radio, Wrench, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import {
  buildRaceEvents,
  DEBUG_START_MARK,
  grandPrixBadges,
  progressAt,
  TESTS_PASS_MARK,
} from '../lib/race';

/**
 * Token Grand Prix: the candidate is the driver, the token budget is the fuel.
 * Every number here comes from the live session (prompts, test runs, debug, tokens).
 */

// Closed circuit drawn in a 400x220 box (start/finish on the bottom straight).
const TRACK_PATH =
  'M200 196 L320 196 C372 196 388 160 372 128 C356 98 318 104 300 80 C284 58 304 26 262 22 L150 22 C104 22 92 52 110 74 C128 96 118 118 86 120 C40 122 22 150 34 176 C44 196 70 196 96 196 Z';

const SECTORS = [
  { from: 0, to: TESTS_PASS_MARK, label: 'S1 · Build', color: '#6366f1' },
  { from: TESTS_PASS_MARK, to: DEBUG_START_MARK, label: 'S2 · Tests', color: '#10b981' },
  { from: DEBUG_START_MARK, to: 1, label: 'S3 · Debug', color: '#f59e0b' },
];

function usePathPoint(pathRef: React.RefObject<SVGPathElement | null>, fraction: number) {
  const [pt, setPt] = useState<{ x: number; y: number; angle: number }>({ x: 200, y: 196, angle: 0 });
  useLayoutEffect(() => {
    const path = pathRef.current;
    if (!path) return;
    const len = path.getTotalLength();
    const f = Math.min(0.9999, Math.max(0, fraction));
    const p = path.getPointAtLength(f * len);
    const p2 = path.getPointAtLength(Math.min(len, f * len + 1));
    setPt({ x: p.x, y: p.y, angle: (Math.atan2(p2.y - p.y, p2.x - p.x) * 180) / Math.PI });
  }, [pathRef, fraction]);
  return pt;
}

/** Smoothly animates toward a target value so the car glides between real events. */
function useEased(target: number, ms = 900) {
  const [value, setValue] = useState(target);
  const fromRef = useRef(target);
  useEffect(() => {
    const from = value;
    fromRef.current = from;
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - k, 3);
      setValue(from + (target - from) * eased);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, ms]);
  return value;
}

export function TokenGrandPrix({
  onClose,
  onRunTests,
  onAdvanceDebug,
  runningTests,
  advancingDebug,
}: {
  onClose: () => void;
  onRunTests: () => void;
  onAdvanceDebug: () => void;
  runningTests: boolean;
  advancingDebug: boolean;
}) {
  const { session, activeChallenge, turns, executions, tokenStats } = useAppStore();
  const trackRef = useRef<SVGPathElement | null>(null);

  const events = useMemo(() => {
    if (!session) return [];
    return buildRaceEvents({
      startedAt: session.created_at,
      turns,
      executions,
      rootCauseAt: session.root_cause_submitted_at,
      completedAt: session.completed_at,
    });
  }, [session, turns, executions]);

  const last = events[events.length - 1];
  const now = progressAt(events, Number.MAX_SAFE_INTEGER);
  const carProgress = useEased(now.progress);

  const budget = tokenStats?.budget ?? activeChallenge?.token_budget ?? 0;
  const used = tokenStats?.billable_tokens ?? now.tokens;
  const remaining = Math.max(0, budget - used);
  const fuelPct = budget > 0 ? remaining / budget : 0;

  // Par car: the benchmark ("gold path") finishes the race on gold_path_tokens of fuel.
  const parTokens = activeChallenge?.gold_path_tokens || 0;
  const parProgress = useEased(parTokens > 0 ? Math.min(1, used / parTokens) : 0);
  const deltaToPar = parTokens > 0 ? now.progress - Math.min(1, used / parTokens) : 0;

  const car = usePathPoint(trackRef, carProgress);
  const par = usePathPoint(trackRef, parProgress);

  const promptScores = turns
    .filter((t) => t.role === 'user')
    .map((t) => t.prompt_score?.total_40)
    .filter((v): v is number => typeof v === 'number');
  const lastScore = promptScores[promptScores.length - 1];
  const speedKmh = lastScore === undefined ? 0 : Math.round(180 + (160 * lastScore) / 40);
  const assistantBurns = turns.filter((t) => t.role === 'assistant').map((t) => t.billable_tokens);
  const avgBurn = assistantBurns.length ? assistantBurns.reduce((a, b) => a + b, 0) / assistantBurns.length : 0;
  const promptsLeft = avgBurn > 0 ? Math.floor(remaining / avgBurn) : null;

  const sector = SECTORS.find((s) => now.progress < s.to) ?? SECTORS[SECTORS.length - 1];
  const finished = last?.kind === 'submit';

  const badges = grandPrixBadges({
    events,
    budget,
    tokensUsed: used,
    promptScores,
    savingsPct: tokenStats?.savings_pct ?? 0,
  });

  // Team radio: real race events, newest first, plus fuel warnings.
  const radio = useMemo(() => {
    const msgs: Array<{ key: string; text: string; tone: 'info' | 'good' | 'warn' }> = [];
    if (budget > 0 && fuelPct <= 0.15 && !finished) {
      msgs.push({ key: 'fuel-crit', text: 'Box, box: fuel critical. Keep prompts short and targeted.', tone: 'warn' });
    } else if (budget > 0 && fuelPct <= 0.35 && !finished) {
      msgs.push({ key: 'fuel-low', text: 'Fuel is getting low. Avoid pasting the full spec again.', tone: 'warn' });
    }
    if (deltaToPar < -0.15 && used > 0 && !finished) {
      msgs.push({ key: 'par', text: 'You are behind par pace for the fuel burned. Run tests to lock in progress.', tone: 'warn' });
    }
    for (const e of [...events].reverse().slice(0, 6)) {
      if (e.kind === 'start') continue;
      const tone = e.slowed ? 'warn' : e.kind === 'run' && e.progress >= TESTS_PASS_MARK - 1e-9 ? 'good' : e.kind === 'submit' ? 'good' : 'info';
      const text =
        e.kind === 'run' && e.progress >= TESTS_PASS_MARK - 1e-9
          ? `${e.label}. Green across the board, DRS enabled.`
          : e.kind === 'debug'
            ? `${e.label}. Final sector: diagnose before you fix.`
            : e.kind === 'submit'
              ? `${e.label}. Chequered flag!`
              : e.label;
      msgs.push({ key: `${e.kind}-${e.t}`, text, tone });
    }
    if (msgs.length === 0) msgs.push({ key: 'lights', text: 'Lights out. Your first prompt is the launch: be specific.', tone: 'info' });
    return msgs;
  }, [events, fuelPct, budget, deltaToPar, used, finished]);

  if (!session || !activeChallenge) return null;

  const canAdvance = session.phase !== 'debug' && session.status === 'active' && executions.some((e) => e.phase !== 'debug');

  return (
    <aside
      role="dialog"
      aria-label="Token Grand Prix"
      className="fixed right-3 top-[70px] bottom-3 z-40 w-[min(420px,calc(100vw-24px))] overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 text-slate-100 shadow-2xl"
    >
      {/* Header */}
      <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/95 px-4 py-3 backdrop-blur">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.2em] text-red-400">
            <Flag className="h-3.5 w-3.5" /> Token Grand Prix
          </div>
          <div className="truncate text-sm font-semibold">{activeChallenge.title} Grand Prix</div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close Grand Prix" className="text-slate-400 hover:text-white">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-4 p-4">
        {/* Circuit */}
        <div className="rounded-lg border border-slate-800 bg-slate-900 p-2">
          <svg viewBox="0 0 400 220" className="w-full" role="img" aria-label={`Car at ${Math.round(now.progress * 100)}% of the lap`}>
            <path d={TRACK_PATH} fill="none" stroke="#1e293b" strokeWidth="18" strokeLinejoin="round" />
            <path d={TRACK_PATH} fill="none" stroke="#334155" strokeWidth="14" strokeLinejoin="round" />
            <path ref={trackRef} d={TRACK_PATH} fill="none" stroke="#475569" strokeWidth="1" strokeDasharray="6 8" />
            {/* driven part of the lap, coloured by sector */}
            <path
              d={TRACK_PATH}
              fill="none"
              stroke={sector.color}
              strokeWidth="4"
              strokeLinecap="round"
              pathLength={1}
              strokeDasharray={`${carProgress} 1`}
            />
            {/* start / finish line */}
            <rect x="197" y="186" width="6" height="20" fill="url(#chequer)" />
            <defs>
              <pattern id="chequer" width="3" height="3" patternUnits="userSpaceOnUse">
                <rect width="3" height="3" fill="#fff" />
                <rect width="1.5" height="1.5" fill="#000" />
                <rect x="1.5" y="1.5" width="1.5" height="1.5" fill="#000" />
              </pattern>
            </defs>
            {/* par car (benchmark pace for the fuel you have burned) */}
            {parTokens > 0 && (
              <g transform={`translate(${par.x} ${par.y})`}>
                <circle r="6" fill="none" stroke="#94a3b8" strokeWidth="1.5" strokeDasharray="2 2" />
              </g>
            )}
            {/* your car */}
            <g transform={`translate(${car.x} ${car.y}) rotate(${car.angle})`}>
              <rect x="-9" y="-4" width="18" height="8" rx="3" fill="#ef4444" />
              <rect x="6" y="-5.5" width="4" height="11" rx="1" fill="#ef4444" />
              <rect x="-11" y="-5.5" width="3" height="11" rx="1" fill="#ef4444" />
              <circle cx="0" cy="0" r="2" fill="#0f172a" />
            </g>
            <text x="200" y="182" textAnchor="middle" fontSize="9" fill="#94a3b8" fontFamily="monospace">
              START / FINISH
            </text>
          </svg>
          <div className="flex items-center justify-between px-1 pt-1 text-[11px] text-slate-400">
            <span>
              <span className="inline-block h-2 w-2 rounded-full bg-red-500 align-middle" /> You ·{' '}
              {Math.round(now.progress * 100)}% lap
            </span>
            {parTokens > 0 && (
              <span>
                <span className="inline-block h-2 w-2 rounded-full border border-dashed border-slate-400 align-middle" /> Par
                ({parTokens.toLocaleString()} tok){' '}
                <span className={deltaToPar >= 0 ? 'text-emerald-400' : 'text-amber-400'}>
                  {deltaToPar >= 0 ? '+' : ''}
                  {Math.round(deltaToPar * 100)}%
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Telemetry */}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5">
            <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-400">
              <Fuel className="h-3 w-3" /> Fuel
            </div>
            <div className={`mt-1 font-mono text-lg font-bold tabular-nums ${fuelPct <= 0.15 ? 'text-red-400' : fuelPct <= 0.35 ? 'text-amber-400' : 'text-emerald-400'}`}>
              {Math.round(fuelPct * 100)}%
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full rounded-full transition-[width] duration-700 ${fuelPct <= 0.15 ? 'bg-red-500' : fuelPct <= 0.35 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                style={{ width: `${fuelPct * 100}%` }}
              />
            </div>
            <div className="mt-1 font-mono text-[10px] text-slate-500">{remaining.toLocaleString()} tok</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5">
            <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-400">
              <Gauge className="h-3 w-3" /> Pace
            </div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums">{speedKmh || '—'}</div>
            <div className="font-mono text-[10px] text-slate-500">
              km/h {lastScore !== undefined ? `· last prompt ${Math.round(lastScore)}/40` : '· no prompt yet'}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Range</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums">{promptsLeft ?? '—'}</div>
            <div className="font-mono text-[10px] text-slate-500">
              prompts left{avgBurn ? ` · ~${Math.round(avgBurn).toLocaleString()}/lap` : ''}
            </div>
          </div>
        </div>

        {/* Sectors */}
        <div className="grid grid-cols-3 gap-1.5 text-[11px]">
          {SECTORS.map((s) => {
            const done = now.progress >= s.to - 1e-9;
            const current = s === sector && !finished;
            return (
              <div
                key={s.label}
                className={`rounded-md border px-2 py-1.5 text-center ${
                  done ? 'border-emerald-700 bg-emerald-950/40 text-emerald-300' : current ? 'border-slate-500 text-white' : 'border-slate-800 text-slate-500'
                }`}
              >
                {s.label}
              </div>
            );
          })}
        </div>

        {/* Pit wall */}
        <div className="rounded-lg border border-slate-800 bg-slate-900 p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-slate-400">
            <Wrench className="h-3 w-3" /> Pit wall
          </div>
          <p className="text-xs text-slate-400">
            You drive by prompting in the chat. Sharp prompts gain ground, weak or repeated ones slow you down, and every
            reply burns fuel.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onRunTests}
              disabled={runningTests || session.status !== 'active'}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              {runningTests ? 'Pitting…' : 'Pit stop: run tests'}
            </button>
            {canAdvance && (
              <button
                type="button"
                onClick={onAdvanceDebug}
                disabled={advancingDebug}
                className="rounded-md border border-amber-500 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/10 disabled:opacity-40"
              >
                {advancingDebug ? 'Entering…' : 'Enter final sector (debug)'}
              </button>
            )}
          </div>
        </div>

        {/* Team radio */}
        <div className="rounded-lg border border-slate-800 bg-slate-900 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-slate-400">
            <Radio className="h-3 w-3" /> Team radio
          </div>
          <ul className="space-y-1.5" aria-live="polite">
            {radio.map((m) => (
              <li
                key={m.key}
                className={`text-xs ${m.tone === 'warn' ? 'text-amber-300' : m.tone === 'good' ? 'text-emerald-300' : 'text-slate-300'}`}
              >
                {m.text}
              </li>
            ))}
          </ul>
        </div>

        {/* Badges */}
        <div className="rounded-lg border border-slate-800 bg-slate-900 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-slate-400">
            <Award className="h-3 w-3" /> Trophies {badges.length > 0 ? `· ${badges.length}` : ''}
          </div>
          {badges.length === 0 ? (
            <p className="text-xs text-slate-500">
              Earn trophies like Pole Position, Clean Lap, Fuel Saver and Pit Master as you race.
            </p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {badges.map((b) => (
                <li
                  key={b.key}
                  title={b.description}
                  className="rounded-full border border-amber-500/60 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-200"
                >
                  {b.label}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </aside>
  );
}
