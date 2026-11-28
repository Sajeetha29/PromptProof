import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRaceEvents, grandPrixBadges, progressAt, TESTS_PASS_MARK, DEBUG_START_MARK } from './race';

const t0 = '2026-01-01T10:00:00.000Z';
const at = (s: number) => new Date(Date.parse(t0) + s * 1000).toISOString();

const session = {
  startedAt: t0,
  turns: [
    { role: 'user', created_at: at(30), billable_tokens: 0, prompt_score: { total_40: 34 } },
    { role: 'assistant', created_at: at(31), billable_tokens: 900 },
    { role: 'user', created_at: at(200), billable_tokens: 0, prompt_score: { total_40: 8, duplicate_of_turn: null } },
    { role: 'assistant', created_at: at(201), billable_tokens: 700 },
  ],
  executions: [
    { created_at: at(100), phase: 'iterate', public_passed: 2, public_total: 4, hidden_passed: 0, hidden_total: 4 },
    { created_at: at(300), phase: 'iterate', public_passed: 4, public_total: 4, hidden_passed: 4, hidden_total: 4 },
    { created_at: at(400), phase: 'debug', public_passed: 3, public_total: 4, hidden_passed: 2, hidden_total: 4 },
    { created_at: at(500), phase: 'debug', public_passed: 4, public_total: 4, hidden_passed: 4, hidden_total: 4 },
  ],
  rootCauseAt: at(450),
  completedAt: at(600),
};

test('race events follow real session milestones in order and finish at 1.0', () => {
  const ev = buildRaceEvents(session);
  assert.deepEqual(
    ev.map((e) => e.kind),
    ['start', 'prompt', 'run', 'prompt', 'run', 'debug', 'rootcause', 'fix_run', 'submit']
  );
  assert.equal(ev.find((e) => e.kind === 'run' && e.t === 300)!.progress, TESTS_PASS_MARK);
  assert.equal(ev.find((e) => e.kind === 'debug')!.progress, DEBUG_START_MARK);
  assert.equal(ev[ev.length - 1].progress, 1);
  assert.equal(ev[ev.length - 1].label, 'Submit: 8/8 tests');
  // progress never goes backwards
  for (let i = 1; i < ev.length; i++) assert.ok(ev[i].progress >= ev[i - 1].progress);
  // fuel = cumulative billable tokens
  assert.equal(ev[ev.length - 1].tokens, 1600);
});

test('weak prompts are labelled as slowed and gain almost nothing', () => {
  const ev = buildRaceEvents(session);
  const weak = ev.find((e) => e.kind === 'prompt' && e.t === 200)!;
  assert.equal(weak.slowed, true);
  assert.equal(weak.label, 'Slowed: weak or wasteful prompt');
});

test('progressAt interpolates between events and clamps at the ends', () => {
  const ev = buildRaceEvents(session);
  assert.equal(progressAt(ev, 0).progress, 0);
  assert.equal(progressAt(ev, 10_000).progress, 1);
  const mid = progressAt(ev, 250).progress;
  const before = progressAt(ev, 200).progress;
  const after = progressAt(ev, 300).progress;
  assert.ok(mid > before && mid < after);
});

test('an unfinished live session never reaches the finish line', () => {
  const ev = buildRaceEvents({ ...session, completedAt: null });
  assert.ok(ev[ev.length - 1].progress < 1);
});

test('grand prix badges come only from real signals', () => {
  const ev = buildRaceEvents(session);
  const keys = grandPrixBadges({ events: ev, budget: 10_000, tokensUsed: 1600, promptScores: [34, 8], savingsPct: 45 }).map((b) => b.key);
  assert.ok(keys.includes('pole'));
  assert.ok(keys.includes('clean_lap'));
  assert.ok(keys.includes('fuel_saver'));
  assert.ok(keys.includes('economy'));
  assert.ok(keys.includes('pit_master'));
  assert.ok(!keys.includes('no_slowdowns'));
});
