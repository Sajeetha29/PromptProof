import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useDebouncedCallback, useSocketEvent } from '../lib/socket';
import { progressAt, type RaceEvent } from '../lib/race';
import { LANE_COLORS, RaceCar } from './RaceCar';

interface RaceLane {
  session_id: string;
  candidate_name: string;
  challenge_id: string;
  challenge_title: string;
  live: boolean;
  style: string;
  total_score: number | null;
  token_budget: number;
  tokens_used: number;
  duration_s: number;
  events: RaceEvent[];
}

interface RaceResponse {
  lanes: RaceLane[];
  ghost: RaceLane | null;
  challenges: Array<{ id: string; title: string }>;
  marks: { tests_pass: number };
}

const PLAYBACK_SECONDS = 10;

function fmtClock(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function RaceReplay({ onOpenScorecard }: { onOpenScorecard?: (sessionId: string) => void }) {
  const { apiFetch } = useAppStore();
  const [data, setData] = useState<RaceResponse | null>(null);
  const [challengeId, setChallengeId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const followLive = useRef(true);
  const rafRef = useRef<number | null>(null);

  const load = async () => {
    try {
      const q = challengeId ? `?challenge_id=${encodeURIComponent(challengeId)}` : '';
      const res = await apiFetch<RaceResponse>(`/api/evaluator/race${q}`);
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load race replay.');
    }
  };

  useEffect(() => {
    followLive.current = true;
    load();
  }, [challengeId]);

  // Live: refresh lanes when candidates prompt, run tests or submit.
  const refresh = useDebouncedCallback(load, 800);
  useSocketEvent('cohort:changed', refresh);

  const lanes = useMemo(() => {
    if (!data) return [];
    return data.ghost ? [data.ghost, ...data.lanes] : data.lanes;
  }, [data]);

  const maxT = useMemo(() => Math.max(1, ...lanes.map((l) => l.duration_s)), [lanes]);

  // When not scrubbing, stay at the end so live cars keep moving.
  useEffect(() => {
    if (followLive.current && !playing) setT(maxT);
  }, [maxT, playing]);

  // Live lanes keep moving between refreshes (wall-clock).
  const [nowTick, setNowTick] = useState(0);
  useEffect(() => {
    if (!lanes.some((l) => l.live)) return;
    const id = window.setInterval(() => setNowTick((n) => n + 1), 5000);
    return () => window.clearInterval(id);
  }, [lanes]);

  const play = () => {
    followLive.current = false;
    const startT = t >= maxT ? 0 : t;
    const start = performance.now() - (startT / maxT) * PLAYBACK_SECONDS * 1000;
    setPlaying(true);
    const step = (now: number) => {
      const next = Math.min(maxT, ((now - start) / (PLAYBACK_SECONDS * 1000)) * maxT);
      setT(next);
      if (next < maxT) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        setPlaying(false);
        followLive.current = true;
      }
    };
    rafRef.current = requestAnimationFrame(step);
  };

  const pause = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    setPlaying(false);
  };

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  const rows = useMemo(() => {
    const computed = lanes.map((lane, idx) => {
      const isGhost = lane.session_id.startsWith('ghost-');
      // ghost and finished runs are replayed in session time; scale t to the lane's own duration window
      const at = progressAt(lane.events, Math.min(t, lane.duration_s));
      const finished = at.progress >= 1;
      return {
        lane,
        isGhost,
        color: isGhost ? '#94a3b8' : LANE_COLORS[(idx - (data?.ghost ? 1 : 0) + LANE_COLORS.length) % LANE_COLORS.length],
        progress: at.progress,
        tokens: at.tokens,
        label: at.event.label,
        slowed: Boolean(at.event.slowed),
        finished,
      };
    });
    const ranked = [...computed].sort((a, b) => {
      if (a.finished && b.finished) return (b.lane.total_score ?? 0) - (a.lane.total_score ?? 0);
      return b.progress - a.progress;
    });
    const pos = new Map(ranked.map((r, i) => [r.lane.session_id, i + 1]));
    return computed.map((r) => ({ ...r, position: pos.get(r.lane.session_id)! }));
  }, [lanes, t, data?.ghost, nowTick]);

  const testsPass = data?.marks.tests_pass ?? 0.75;

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
      {/* Header: title, replay control, scrubber, clock */}
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 dark:border-slate-800 px-4 py-3">
        <span className="font-mono text-xs uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">Race Replay</span>
        <button
          type="button"
          onClick={playing ? pause : play}
          disabled={lanes.length === 0}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-900 dark:border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : t >= maxT ? <RotateCcw className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          {playing ? 'Pause' : 'Replay'}
        </button>
        <input
          type="range"
          aria-label="Race timeline"
          min={0}
          max={maxT}
          step={maxT / 500}
          value={t}
          onChange={(e) => {
            pause();
            const v = Number(e.target.value);
            followLive.current = v >= maxT;
            setT(v);
          }}
          className="flex-1 min-w-[140px] accent-slate-900 dark:accent-white"
        />
        <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 w-24 text-right">
          t = {fmtClock(t)}
        </span>
        <select
          aria-label="Filter race by challenge"
          value={challengeId}
          onChange={(e) => setChallengeId(e.target.value)}
          className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs text-slate-800 dark:text-slate-200"
        >
          <option value="">All challenges</option>
          {data?.challenges.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      </div>

      {error && <div className="px-4 py-3 text-xs text-red-700 dark:text-red-400">{error}</div>}

      {data && lanes.length === 0 && (
        <div className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
          No sessions yet. Lanes appear as soon as candidates start an assessment.
        </div>
      )}

      {lanes.length > 0 && (
        <div className="relative px-4 pb-3">
          {/* Column labels */}
          <div className="grid grid-cols-[150px_1fr_64px] sm:grid-cols-[190px_1fr_72px] gap-3 pt-3 pb-1 text-[11px] text-slate-500 dark:text-slate-400">
            <span />
            <div className="relative h-4">
              <span className="absolute -translate-x-1/2" style={{ left: `${testsPass * 100}%` }}>
                Tests pass
              </span>
              <span className="absolute right-0 translate-x-1/4">Finish</span>
            </div>
            <span className="text-right">Score</span>
          </div>

          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((r) => {
              const fuelPct = r.lane.token_budget > 0 ? Math.min(1, r.tokens / r.lane.token_budget) : 0;
              const right =
                r.finished && r.lane.total_score !== null
                  ? r.lane.total_score.toFixed(1)
                  : `${Math.round(r.progress * 100)}%`;
              return (
                <li
                  key={r.lane.session_id}
                  className="grid grid-cols-[150px_1fr_64px] sm:grid-cols-[190px_1fr_72px] gap-3 items-center py-2.5"
                >
                  {/* Driver */}
                  <button
                    type="button"
                    disabled={r.isGhost || r.lane.live || !onOpenScorecard}
                    onClick={() => onOpenScorecard?.(r.lane.session_id)}
                    className="flex items-center gap-2.5 min-w-0 text-left disabled:cursor-default group"
                    title={r.lane.challenge_title}
                  >
                    <span className="font-mono text-[11px] text-slate-500 w-6 shrink-0">P{r.position}</span>
                    <span className="h-5 w-1 rounded-full shrink-0" style={{ background: r.color }} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-slate-900 dark:text-white truncate group-enabled:group-hover:underline">
                        {r.lane.candidate_name}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {r.lane.style}
                        {r.lane.live && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse align-middle" />}
                      </span>
                    </span>
                  </button>

                  {/* Track */}
                  <div className="relative h-11">
                    {/* tests-pass marker */}
                    <div
                      className="absolute top-0 bottom-0 border-l border-dashed border-slate-300 dark:border-slate-700"
                      style={{ left: `${testsPass * 100}%` }}
                    />
                    {/* checkered finish */}
                    <div
                      className="absolute top-0 bottom-0 right-0 w-1.5"
                      style={{
                        background: 'repeating-conic-gradient(#0f172a 0 25%, #ffffff 0 50%) 0 0 / 6px 6px',
                        opacity: 0.75,
                      }}
                    />
                    {/* progress line */}
                    <div className="absolute left-0 right-1.5 top-[26px] h-px bg-slate-200 dark:bg-slate-800" />
                    <div
                      className="absolute left-0 top-[26px] h-[2px] rounded-full"
                      style={{ width: `calc(${r.progress * 100}% - 6px)`, background: r.color, opacity: r.isGhost ? 0.5 : 1 }}
                    />
                    {/* fuel (tokens used vs budget) */}
                    <div
                      className="absolute left-0 top-[33px] h-[3px] rounded-full bg-slate-300 dark:bg-slate-700"
                      style={{ width: `${fuelPct * 100}%` }}
                      title={`Fuel burned: ${Math.round(r.tokens).toLocaleString()} / ${r.lane.token_budget.toLocaleString()} tokens`}
                    />
                    {/* car + event label */}
                    <div
                      className="absolute top-0 -translate-x-full flex flex-col items-end"
                      style={{ left: `calc(${r.progress * 100}% - ${r.progress >= 1 ? 6 : 0}px)` }}
                    >
                      <span
                        className={`whitespace-nowrap text-[10.5px] leading-tight ${
                          r.slowed ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {r.label}
                      </span>
                      <RaceCar color={r.color} ghost={r.isGhost} width={38} className="mt-0.5" />
                    </div>
                  </div>

                  {/* Score */}
                  <span
                    className={`text-right font-mono text-sm tabular-nums ${
                      r.finished ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {right}
                  </span>
                </li>
              );
            })}
          </ul>

          <p className="pt-2 text-[11px] text-slate-500 dark:text-slate-400">
            Cars advance on real events: prompt quality, test pass rate, debug fixes and submission. The grey bar under
            each lane is fuel burned (tokens used vs. budget). The ghost replays the best finished run in this field.
          </p>
        </div>
      )}
    </section>
  );
}
