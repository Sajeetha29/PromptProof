/**
 * Race engine shared by the evaluator "Race Replay" and the candidate "Token Grand Prix".
 *
 * A session becomes a race: prompts move the car a little (more for better prompts),
 * test runs move it toward the "tests pass" line in proportion to the pass rate, the debug
 * phase is the final sector, and submitting crosses the finish line. Fuel is the token budget.
 * Everything is derived from real session records; nothing here is simulated.
 */

/** Track fractions (0 = start line, 1 = finish line). */
export const TESTS_PASS_MARK = 0.75;
export const DEBUG_START_MARK = 0.78;
export const DEBUG_FIXED_MARK = 0.92;
const PRE_TEST_CAP = 0.3;

/** Prompts scoring below this (out of 40), or flagged as duplicates, count as "slowed". */
export const WEAK_PROMPT_THRESHOLD = 16;

export type RaceEventKind = 'start' | 'prompt' | 'run' | 'debug' | 'fix_run' | 'rootcause' | 'submit';

export interface RaceEvent {
  /** Seconds since the session started. */
  t: number;
  progress: number;
  kind: RaceEventKind;
  label: string;
  /** Cumulative billable tokens (fuel burned) at this moment. */
  tokens: number;
  slowed?: boolean;
}

export interface RaceTurnInput {
  role: string;
  created_at: string;
  billable_tokens: number;
  phase?: string;
  prompt_score?: { total_40?: number; duplicate_of_turn?: number | null } | null;
}

export interface RaceExecutionInput {
  created_at: string;
  phase: string;
  public_passed: number;
  public_total: number;
  hidden_passed: number;
  hidden_total: number;
}

export interface RaceSessionInput {
  startedAt: string;
  turns: RaceTurnInput[];
  executions: RaceExecutionInput[];
  rootCauseAt?: string | null;
  completedAt?: string | null;
}

const secs = (from: string, to: string) => Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const passRate = (e: RaceExecutionInput) => {
  const total = e.public_total + e.hidden_total;
  return total > 0 ? (e.public_passed + e.hidden_passed) / total : 0;
};

export function buildRaceEvents(input: RaceSessionInput): RaceEvent[] {
  type Raw =
    | { at: string; kind: 'turn'; turn: RaceTurnInput }
    | { at: string; kind: 'exec'; exec: RaceExecutionInput }
    | { at: string; kind: 'rootcause' }
    | { at: string; kind: 'submit' };

  const raw: Raw[] = [
    ...input.turns.map((turn) => ({ at: turn.created_at, kind: 'turn' as const, turn })),
    ...input.executions.map((exec) => ({ at: exec.created_at, kind: 'exec' as const, exec })),
    ...(input.rootCauseAt ? [{ at: input.rootCauseAt, kind: 'rootcause' as const }] : []),
    ...(input.completedAt ? [{ at: input.completedAt, kind: 'submit' as const }] : []),
  ].sort((a, b) => {
    const d = Date.parse(a.at) - Date.parse(b.at);
    if (d !== 0) return d;
    // At identical timestamps the submission always comes last
    return (a.kind === 'submit' ? 1 : 0) - (b.kind === 'submit' ? 1 : 0);
  });

  const events: RaceEvent[] = [{ t: 0, progress: 0, kind: 'start', label: 'Lights out', tokens: 0 }];
  let progress = 0;
  let tokens = 0;
  let promptCount = 0;
  let inDebug = false;
  let lastExec: RaceExecutionInput | null = null;

  for (const r of raw) {
    const t = secs(input.startedAt, r.at);
    if (r.kind === 'turn') {
      tokens += Number(r.turn.billable_tokens || 0);
      if (r.turn.role !== 'user') continue;
      promptCount += 1;
      const score = r.turn.prompt_score?.total_40 ?? 20;
      const duplicate = Boolean(r.turn.prompt_score?.duplicate_of_turn);
      const slowed = duplicate || score < WEAK_PROMPT_THRESHOLD;
      // Good prompts gain more ground; only meaningful before tests start pulling the car forward.
      const gain = slowed ? 0.005 : 0.02 + 0.04 * (score / 40);
      if (!inDebug) progress = Math.max(progress, Math.min(PRE_TEST_CAP, progress + gain));
      events.push({
        t,
        progress,
        kind: 'prompt',
        label: slowed
          ? duplicate
            ? 'Slowed: duplicate prompt'
            : 'Slowed: weak or wasteful prompt'
          : `Prompt ${promptCount}: ${Math.round(score)}/40`,
        tokens,
        slowed,
      });
    } else if (r.kind === 'exec') {
      const rate = passRate(r.exec);
      const total = r.exec.public_total + r.exec.hidden_total;
      const passed = r.exec.public_passed + r.exec.hidden_passed;
      lastExec = r.exec;
      if (r.exec.phase === 'debug') {
        if (!inDebug) {
          inDebug = true;
          progress = Math.max(progress, DEBUG_START_MARK);
          events.push({ t, progress, kind: 'debug', label: `Bug injected: ${passed}/${total} tests`, tokens });
        } else {
          progress = Math.max(progress, DEBUG_START_MARK + (DEBUG_FIXED_MARK - DEBUG_START_MARK) * rate);
          events.push({ t, progress, kind: 'fix_run', label: `Fix run: ${passed}/${total} tests`, tokens });
        }
      } else {
        progress = Math.max(progress, TESTS_PASS_MARK * rate);
        const pubLabel =
          r.exec.hidden_total > 0 ? `${passed}/${total} tests` : `${r.exec.public_passed}/${r.exec.public_total} public`;
        events.push({ t, progress, kind: 'run', label: `Run: ${pubLabel}`, tokens });
      }
    } else if (r.kind === 'rootcause') {
      progress = Math.max(progress, Math.min(DEBUG_FIXED_MARK, progress + 0.03));
      events.push({ t, progress, kind: 'rootcause', label: 'Root cause filed', tokens });
    } else {
      progress = 1;
      const label = lastExec
        ? `Submit: ${lastExec.public_passed + lastExec.hidden_passed}/${lastExec.public_total + lastExec.hidden_total} tests`
        : 'Submitted';
      events.push({ t, progress, kind: 'submit', label, tokens });
    }
  }

  return events.map((e) => ({ ...e, progress: clamp01(e.progress) }));
}

/** Car position at time t, interpolated linearly between events so playback is smooth. */
export function progressAt(events: RaceEvent[], t: number): { progress: number; tokens: number; event: RaceEvent } {
  if (events.length === 0) {
    const start: RaceEvent = { t: 0, progress: 0, kind: 'start', label: 'Lights out', tokens: 0 };
    return { progress: 0, tokens: 0, event: start };
  }
  let prev = events[0];
  for (const next of events) {
    if (next.t > t) {
      const span = next.t - prev.t;
      const f = span > 0 ? (t - prev.t) / span : 1;
      return {
        progress: prev.progress + (next.progress - prev.progress) * clamp01(f),
        tokens: prev.tokens + (next.tokens - prev.tokens) * clamp01(f),
        event: prev,
      };
    }
    prev = next;
  }
  return { progress: prev.progress, tokens: prev.tokens, event: prev };
}

/** Plain-language "driver style" used as the lane subtitle. */
export function driverStyle(archetype: string | null | undefined, live: boolean): string {
  if (live) return 'Live candidate';
  switch (archetype) {
    case 'Precise Engineer':
      return 'Expert';
    case 'Strategic Debugger':
      return 'Debug Master';
    case 'Over-Explainer':
      return 'Over-Explainer';
    case 'Brute-Forcer':
      return 'Spammer';
    case 'Blind Copy-Paster':
      return 'Copy-Paster';
    default:
      return archetype || 'Driver';
  }
}

export interface GrandPrixBadge {
  key: string;
  label: string;
  description: string;
}

/** Achievements unlocked from real session signals (Token Grand Prix). */
export function grandPrixBadges(params: {
  events: RaceEvent[];
  budget: number;
  tokensUsed: number;
  promptScores: number[];
  savingsPct: number;
}): GrandPrixBadge[] {
  const badges: GrandPrixBadge[] = [];
  const prompts = params.events.filter((e) => e.kind === 'prompt');
  const firstRunAllPass = params.events.find((e) => e.kind === 'run' && e.progress >= TESTS_PASS_MARK - 1e-9);
  if (params.promptScores[0] !== undefined && params.promptScores[0] >= 30) {
    badges.push({ key: 'pole', label: 'Pole Position', description: 'First prompt scored 30/40 or more.' });
  }
  if (firstRunAllPass && prompts.filter((p) => p.t <= firstRunAllPass.t).length <= 3) {
    badges.push({ key: 'clean_lap', label: 'Clean Lap', description: 'All tests passing within three prompts.' });
  }
  if (params.savingsPct >= 40) {
    badges.push({ key: 'fuel_saver', label: 'Fuel Saver', description: 'Context optimisation saved 40%+ tokens.' });
  }
  if (params.budget > 0 && params.tokensUsed > 0 && params.tokensUsed <= params.budget * 0.5 && params.events.some((e) => e.kind === 'submit')) {
    badges.push({ key: 'economy', label: 'Economy Run', description: 'Finished using half the fuel or less.' });
  }
  if (params.events.some((e) => e.kind === 'fix_run' && e.progress >= DEBUG_FIXED_MARK - 1e-9)) {
    badges.push({ key: 'pit_master', label: 'Pit Master', description: 'Fixed the injected bug with all tests green.' });
  }
  if (prompts.length > 0 && prompts.every((p) => !p.slowed)) {
    badges.push({ key: 'no_slowdowns', label: 'No Slowdowns', description: 'No weak or duplicate prompts.' });
  }
  return badges;
}
