import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzePromptForCoach,
  assembleOptimizedContext,
  buildCodeContextL3,
  detectDuplicatePasteL5,
  trimTestOutputL4,
} from './optimizer';
import type { TestResultItem, Turn } from './types';

test('L4 test output trimmer keeps only failing tests and truncates trace to 5 lines', () => {
  const longError = Array.from({ length: 12 }, (_, i) => `Trace line ${i + 1}`).join('\n');
  const results: TestResultItem[] = [
    { test_id: '1', name: 'Basic pass', category: 'core', is_hidden: false, passed: true, runtime_ms: 1 },
    { test_id: '2', name: 'Edge fail', category: 'edge', is_hidden: false, passed: false, runtime_ms: 2, error: longError },
    { test_id: '3', name: 'Hidden fail', category: 'hidden_stress', is_hidden: true, passed: false, runtime_ms: 2 },
  ];
  const trimmed = trimTestOutputL4(results);
  assert.ok(!trimmed.includes('Basic pass'));
  assert.ok(trimmed.includes('Trace line 5'));
  assert.ok(!trimmed.includes('Trace line 6'));
  assert.ok(trimmed.includes('HIDDEN FAIL'));
});

test('L3 diff-only code context emits unified diff when shorter than full file', () => {
  const base = Array.from({ length: 20 }, (_, i) => `const line${i} = ${i};`).join('\n');
  const next = base.replace('const line10 = 10;', 'const line10 = 999;');
  const res = buildCodeContextL3(next, base, true);
  assert.equal(res.applied, true);
  assert.ok(res.snippet.includes('```diff'));
  assert.ok(res.snippet.length < next.length);
});

test('L5 duplicate paste detector catches repeated challenge spec paragraphs', () => {
  const spec =
    'Implement an LRU Cache class supporting get(key) and put(key, value) operations in strict O(1) average time complexity. When the cache exceeds capacity, evict the least recently used entry immediately before inserting.';
  const draft = `${spec}\n\nPlease make sure get returns -1 when missing.`;
  const res = detectDuplicatePasteL5(draft, [spec]);
  assert.equal(res.detected, true);
  assert.ok(res.savableTokens > 15);
  assert.ok(!res.cleanedPrompt.includes('evict the least recently used'));
});

test('assembleOptimizedContext reduces payload size vs naive full history when L1-L5 active', () => {
  const turns: Turn[] = Array.from({ length: 6 }, (_, i) => ({
    id: `t-${i}`,
    session_id: 's1',
    turn_index: i + 1,
    role: i % 2 === 0 ? 'user' : 'assistant',
    phase: 'iterate',
    content: `Detailed turn ${i + 1} content discussing algorithm constraints and full code snapshot ${'x'.repeat(250)}`,
    code_extracted: null,
    tokens_in: 200,
    tokens_out: 150,
    cache_read: 0,
    cache_write: 0,
    billable_tokens: 350,
    naive_tokens: 500,
    optimized_tokens: 200,
    model: 'gemini-4-hydrogen',
    fallback_used: false,
    latency_ms: 400,
    layers_applied: [],
    created_at: new Date().toISOString(),
  }));

  const assembled = assembleOptimizedContext({
    challengeTitle: 'LRU Cache',
    challengeStatement: 'Build an O(1) LRU Cache with get and put.',
    language: 'javascript',
    turns,
    rollingSummary: 'Candidate built Map-based LRU cache; 1 eviction edge case remains.',
    summarizedUpToTurn: 4,
    currentCode: 'class LRUCache { constructor(c) { this.c = c; } }',
    lastSeenCode: 'class LRUCache { constructor(c) { this.c = c; } }',
    latestTestResults: [],
    newUserPrompt: 'Fix eviction order when updating an existing key.',
    phase: 'iterate',
    config: {
      l1_cached_context: true,
      l2_rolling_summary: true,
      l2_turn_threshold: 4,
      l3_diff_only_code: true,
      l4_trim_test_output: true,
      l5_dedup_paste: true,
    },
  });

  assert.ok(assembled.optimizedContentsText.length < assembled.naiveFullText.length);
  assert.ok(assembled.layersApplied.includes('L1:CachedSystemContext'));
  assert.ok(assembled.layersApplied.includes('L2:RollingSummary'));
  assert.ok(assembled.layersApplied.includes('L3:DiffOnlyCode'));
});

test('Token Coach flags high consumption > 25% of remaining budget and gives hints', () => {
  const analysis = analyzePromptForCoach({
    draft: 'solve it',
    budgetRemaining: 20,
    challengeStatement: 'Merge overlapping intervals.',
    previousTurnTexts: [],
    currentCode: '',
  });
  assert.ok(analysis.estimated_tokens > 0);
  assert.ok(analysis.hints.length >= 1);
});
