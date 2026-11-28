import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countChangedLines,
  generateMutationCandidates,
  injectVerifiedSeededMutation,
} from './mutations';

const SAMPLE_CODE = `function mergeIntervals(intervals) {
  if (!intervals || intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged = [sorted[0].slice()];
  let count = 0;
  for (let i = 1; i < sorted.length; i++) {
    const last = merged[merged.length - 1];
    if (sorted[i][0] <= last[1]) {
      last[1] = Math.max(last[1], sorted[i][1]);
      count++;
    } else {
      merged.push(sorted[i].slice());
    }
  }
  return merged;
}`;

test('generateMutationCandidates finds multiple distinct mutation operators', () => {
  const candidates = generateMutationCandidates(SAMPLE_CODE);
  assert.ok(candidates.length >= 4, `Expected >= 4 candidates, got ${candidates.length}`);
  const ops = new Set(candidates.map((c) => c.operator));
  assert.ok(ops.has('off_by_one') || ops.has('swapped_comparison'));
  assert.ok(ops.has('missing_null_empty_check'));
});

test('injectVerifiedSeededMutation is deterministic for identical (sessionId, seed)', async () => {
  const verifier = async (mutatedCode: string) => {
    const failed = mutatedCode !== SAMPLE_CODE;
    return { failedCount: failed ? 2 : 0, failingTestIds: failed ? ['t1', 't2'] : [] };
  };

  const run1 = await injectVerifiedSeededMutation({
    sessionId: 'sess-alpha-1',
    initialSeed: 42,
    code: SAMPLE_CODE,
    verifyFailsAtLeastOneTest: verifier,
  });
  const run2 = await injectVerifiedSeededMutation({
    sessionId: 'sess-alpha-1',
    initialSeed: 42,
    code: SAMPLE_CODE,
    verifyFailsAtLeastOneTest: verifier,
  });

  assert.ok(run1 && run2);
  assert.equal(run1.candidate.mutatedCode, run2.candidate.mutatedCode);
  assert.equal(run1.seedUsed, run2.seedUsed);
});

test('injectVerifiedSeededMutation re-rolls seed when first candidate passes all tests', async () => {
  let calls = 0;
  const run = await injectVerifiedSeededMutation({
    sessionId: 'sess-reroll',
    initialSeed: 10,
    code: SAMPLE_CODE,
    verifyFailsAtLeastOneTest: async () => {
      calls++;
      // First candidate passes all tests (0 failures); second fails 1 test
      return calls === 1
        ? { failedCount: 0, failingTestIds: [] }
        : { failedCount: 1, failingTestIds: ['t3'] };
    },
  });

  assert.ok(run);
  assert.equal(run.seedUsed, 11);
  assert.equal(calls, 2);
});

test('countChangedLines accurately measures minimal vs bloated fixes', () => {
  const mutated = SAMPLE_CODE.replace('<= last[1]', '< last[1]');
  const minimalDiff = countChangedLines(mutated, SAMPLE_CODE);
  assert.equal(minimalDiff, 2); // 1 removed + 1 added line
});
