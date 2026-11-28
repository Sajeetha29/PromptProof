import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignRandomChallenges,
  computeDriveMetrics,
  evaluateDriveSchedule,
  generateUniqueAccessCode,
  parseCandidateListInput,
  parseCandidateTableRows,
  sanitizeScorecardForCandidate,
} from './placement';
import type { DriveCandidateRow, Scorecard } from './types';

test('parseCandidateListInput parses CSV with headers, phones, and skips invalid/duplicates', () => {
  const csv = [
    'Name, Email, Phone',
    'Aarav Sharma, aarav@uni.edu, +15550101234',
    '"Meera Nair", meera.nair@uni.edu',
    'aarav@uni.edu',
    'Invalid Line Without Email',
    'rohan.patel@uni.edu',
  ].join('\n');

  const res = parseCandidateListInput(csv);
  assert.equal(res.candidates.length, 3);
  assert.equal(res.candidates[0].name, 'Aarav Sharma');
  assert.equal(res.candidates[0].email, 'aarav@uni.edu');
  assert.equal(res.candidates[0].phone, '+15550101234');
  assert.equal(res.candidates[1].name, 'Meera Nair');
  assert.equal(res.candidates[2].name, 'Rohan Patel');
  assert.equal(res.skipped.length, 2);
});

test('generateUniqueAccessCode produces unambiguous PP-XXXX-XXXX codes with zero collisions', () => {
  const existing = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const code = generateUniqueAccessCode(existing);
    assert.match(code, /^PP-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  }
  assert.equal(existing.size, 40);
});

test('assignRandomChallenges balances randomized problem distribution across candidates', () => {
  const candidates = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
  const challenges = ['ch-1', 'ch-2', 'ch-3'];
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const assigned = assignRandomChallenges(candidates, challenges, rng);
  assert.equal(assigned.length, 6);
  const counts = new Map<string, number>();
  for (const a of assigned) {
    counts.set(a.challengeId, (counts.get(a.challengeId) || 0) + 1);
  }
  assert.equal(counts.get('ch-1'), 2);
  assert.equal(counts.get('ch-2'), 2);
  assert.equal(counts.get('ch-3'), 2);
});

test('computeDriveMetrics aggregates completion rate, score, efficiency, and flags', () => {
  const rows: DriveCandidateRow[] = [
    {
      id: 'i1',
      drive_id: 'd1',
      candidate_name: 'Alice',
      candidate_email: 'alice@uni.edu',
      candidate_phone: '',
      assigned_challenge_id: 'ch-1',
      assigned_challenge_title: 'LRU Cache',
      access_code: 'PP-AAAA-BBBB',
      access_url: '/?code=PP-AAAA-BBBB',
      status: 'completed',
      session_id: 's1',
      email_sent_at: '2026-11-27T00:00:00Z',
      sms_sent_at: null,
      email_delivery_status: 'sent_twilio_sendgrid',
      created_at: '2026-11-27T00:00:00Z',
      total_score: 90,
      prompt_quality_score: 36,
      prompt_improvement_score: 9,
      test_cases_score: 28,
      debug_cases_score: 17,
      efficiency_index: 32.5,
      token_savings_pct: 48,
      total_billable_tokens: 2769,
      turns_count: 3,
      integrity_flag: false,
      integrity_risk_level: 'Low',
      archetype: 'Precise Engineer',
      robustness_pass_at_3: 3,
    },
    {
      id: 'i2',
      drive_id: 'd1',
      candidate_name: 'Bob',
      candidate_email: 'bob@uni.edu',
      candidate_phone: '',
      assigned_challenge_id: 'ch-2',
      assigned_challenge_title: 'Merge Intervals',
      access_code: 'PP-CCCC-DDDD',
      access_url: '/?code=PP-CCCC-DDDD',
      status: 'completed',
      session_id: 's2',
      email_sent_at: '2026-11-27T00:00:00Z',
      sms_sent_at: null,
      email_delivery_status: 'queued_preview',
      created_at: '2026-11-27T00:00:00Z',
      total_score: 70,
      prompt_quality_score: 26,
      prompt_improvement_score: 6,
      test_cases_score: 22,
      debug_cases_score: 16,
      efficiency_index: 15.5,
      token_savings_pct: 35,
      total_billable_tokens: 4516,
      turns_count: 5,
      integrity_flag: true,
      integrity_risk_level: 'Review Recommended',
      archetype: 'Blind Copy-Paster',
      robustness_pass_at_3: 2,
    },
    {
      id: 'i3',
      drive_id: 'd1',
      candidate_name: 'Cara',
      candidate_email: 'cara@uni.edu',
      candidate_phone: '',
      assigned_challenge_id: 'ch-1',
      assigned_challenge_title: 'LRU Cache',
      access_code: 'PP-EEEE-FFFF',
      access_url: '/?code=PP-EEEE-FFFF',
      status: 'invited',
      session_id: null,
      email_sent_at: '2026-11-27T00:00:00Z',
      sms_sent_at: null,
      email_delivery_status: 'queued_preview',
      created_at: '2026-11-27T00:00:00Z',
      total_score: null,
      prompt_quality_score: null,
      prompt_improvement_score: null,
      test_cases_score: null,
      debug_cases_score: null,
      efficiency_index: null,
      token_savings_pct: null,
      total_billable_tokens: null,
      turns_count: null,
      integrity_flag: false,
      integrity_risk_level: null,
      archetype: null,
      robustness_pass_at_3: null,
    },
  ];

  const metrics = computeDriveMetrics(rows);
  assert.equal(metrics.total_candidates, 3);
  assert.equal(metrics.completed_count, 2);
  assert.equal(metrics.completion_rate_pct, 67);
  assert.equal(metrics.avg_total_score, 80);
  assert.equal(metrics.avg_efficiency_index, 24);
  assert.equal(metrics.flagged_integrity_count, 1);
  assert.equal(metrics.challenge_distribution.length, 2);
});

test('sanitizeScorecardForCandidate strips evaluator-only efficiency index and integrity signals', () => {
  const full: Scorecard = {
    session_id: 's1',
    challenge_id: 'ch-1',
    challenge_title: 'LRU Cache',
    candidate_name: 'Alice',
    rubric_version: 'v1.2.0',
    total_score: 88,
    computed_total_score: 88,
    efficiency_index: 34.2,
    cohort_percentile: 92,
    total_billable_tokens: 2573,
    total_cached_tokens: 1800,
    total_naive_tokens: 5100,
    total_optimized_tokens: 2573,
    token_savings_pct: 49.5,
    prompt_quality: {
      max_score: 40,
      total: 35,
      has_disagreement: true,
      dimensions: [
        {
          key: 'goal_clarity',
          label: 'Goal Clarity',
          max_score: 8,
          deterministic_score: 4,
          llm_score: 3,
          llm_runs: [2, 3, 4],
          judge_disagreement: true,
          total: 7,
          evidence_quote: 'Implement LRU cache',
          turn_index: 1,
          rationale: 'Clear spec',
        },
      ],
    },
    prompt_improvement: {
      max_score: 10,
      quality_delta_score: 4,
      test_progression_score: 5,
      duplicate_penalty: 0,
      duplicate_pairs: [],
      first_prompt_quality: 30,
      final_prompt_quality: 35,
      total: 9,
      evidence_note: 'Improved cleanly',
    },
    test_cases: {
      max_score: 30,
      public_score: 10,
      public_passed: 4,
      public_total: 4,
      hidden_score: 12,
      hidden_passed: 3,
      hidden_total: 4,
      robustness_score: 6,
      robustness_pass_at_3: 3,
      robustness_runs: [],
      total: 28,
    },
    debug_cases: {
      max_score: 20,
      root_cause_score: 7,
      root_cause_quote: 'Off by one',
      root_cause_rationale: 'Accurate',
      post_fix_score: 7,
      post_fix_passed: 7,
      post_fix_total: 8,
      fix_minimality_score: 2,
      diff_lines_changed: 2,
      mutation_lines: 1,
      total: 16,
    },
    integrity_flag: true,
    integrity_risk_level: 'Review Recommended',
    integrity_signals: ['Large paste detected'],
    code_similarity_pct: 91,
    archetype: 'Blind Copy-Paster',
    archetype_signals: ['Large paste detected'],
    override: null,
    created_at: '2026-11-27T00:00:00Z',
  };

  const sanitized = sanitizeScorecardForCandidate(full);
  assert.equal(sanitized.efficiency_index, null);
  assert.equal(sanitized.cohort_percentile, null);
  assert.equal(sanitized.integrity_flag, false);
  assert.equal(sanitized.integrity_risk_level, 'Low');
  assert.equal(sanitized.integrity_signals.length, 0);
  assert.equal(sanitized.prompt_quality.has_disagreement, false);
  assert.equal(sanitized.prompt_quality.dimensions[0].judge_disagreement, false);
  assert.equal(sanitized.total_score, 88);
});

test('parseCandidateTableRows extracts Excel headers, emails, phones, and extra metadata columns', () => {
  const rows = [
    ['Full Name', 'Email Address', 'Phone', 'Department', 'Roll Number'],
    ['Riya Deshmukh', 'riya.d@campus.edu', '+15550104401', 'Computer Science', 'CS-014'],
    ['Kabir Malhotra', 'kabir.m@campus.edu', '', 'Data Science', 'DS-028'],
    ['Duplicate Person', 'RIYA.D@campus.edu', '', 'IT', 'IT-001'],
    ['Missing Email Row', 'not-an-email', '', 'Mech', 'ME-002'],
  ];

  const res = parseCandidateTableRows(rows);
  assert.equal(res.candidates.length, 2);
  assert.equal(res.candidates[0].name, 'Riya Deshmukh');
  assert.equal(res.candidates[0].email, 'riya.d@campus.edu');
  assert.equal(res.candidates[0].phone, '+15550104401');
  assert.deepEqual(res.candidates[0].metadata, {
    Department: 'Computer Science',
    'Roll Number': 'CS-014',
  });
  assert.equal(res.candidates[1].metadata?.Department, 'Data Science');
  assert.equal(res.skipped.length, 2);
});

test('evaluateDriveSchedule enforces scheduled, active, and expired access code windows', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');

  // Immediate (no schedule bounds)
  const open = evaluateDriveSchedule(null, null, now);
  assert.equal(open.state, 'active');
  assert.equal(open.is_active, true);

  // Scheduled in the future -> access blocked until start
  const upcoming = evaluateDriveSchedule('2026-11-27T14:00:00.000Z', '2026-11-27T18:00:00.000Z', now);
  assert.equal(upcoming.state, 'scheduled');
  assert.equal(upcoming.is_active, false);
  assert.match(upcoming.message, /scheduled to open/i);

  // Within active window -> access allowed
  const activeWin = evaluateDriveSchedule('2026-11-27T10:00:00.000Z', '2026-11-27T14:00:00.000Z', now);
  assert.equal(activeWin.state, 'active');
  assert.equal(activeWin.is_active, true);

  // Expired window -> access blocked
  const expired = evaluateDriveSchedule('2026-11-27T08:00:00.000Z', '2026-11-27T11:00:00.000Z', now);
  assert.equal(expired.state, 'expired');
  assert.equal(expired.is_active, false);
  assert.match(expired.message, /closed/i);
});

