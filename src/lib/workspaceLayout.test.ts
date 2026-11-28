import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeResizedColumnWidths,
  DEFAULT_COLUMN_WIDTHS,
  parseChallengeStatement,
} from './workspaceLayout.ts';

test('computeResizedColumnWidths adjusts adjacent columns while preserving 100% total', () => {
  const next = computeResizedColumnWidths(DEFAULT_COLUMN_WIDTHS, 0, 5);
  assert.equal(next[0], 36);
  assert.equal(next[1], 33);
  assert.equal(next[2], 31);
  assert.equal(next[0] + next[1] + next[2], 100);
});

test('computeResizedColumnWidths clamps columns safely within min and max bounds', () => {
  const squeezedLeft = computeResizedColumnWidths(DEFAULT_COLUMN_WIDTHS, 0, -40, 20, 55);
  assert.equal(squeezedLeft[0], 20);
  assert.equal(squeezedLeft[1], 49);
  assert.equal(squeezedLeft[2], 31);

  const squeezedRight = computeResizedColumnWidths(DEFAULT_COLUMN_WIDTHS, 1, 50, 20, 55);
  assert.equal(squeezedRight[1], 49);
  assert.equal(squeezedRight[2], 20);
  assert.equal(squeezedRight[0] + squeezedRight[1] + squeezedRight[2], 100);
});

test('parseChallengeStatement extracts overview, rules, and constraints cleanly', () => {
  const sample = `Implement \`runLRUCache(capacity, operations)\` backed by an O(1) LRU Cache.

Rules:
1. Initialize the cache with positive integer \`capacity\`.
2. Each operation is either:
  - \`["get", key]\`: returns value or -1.
  - \`["put", key, value]\`: inserts or updates key.

Constraints:
- \`capacity >= 1\`
- Must run in O(1) average time per operation.`;

  const parsed = parseChallengeStatement(sample);
  assert.match(parsed.overview, /runLRUCache/);
  assert.equal(parsed.rules.length, 2);
  assert.match(parsed.rules[1], /•/);
  assert.equal(parsed.constraints.length, 2);
  assert.equal(parsed.constraints[0], '`capacity >= 1`');
});
