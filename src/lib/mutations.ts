import { createTwoFilesPatch, diffLines } from 'diff';
import type { BugMutationSpec, MutationOperator } from './types';

// Deterministic hash + Mulberry32 PRNG keyed on (session_id, seed)
export function hashSeed(sessionId: string, seed: number): number {
  const input = `${sessionId}::${seed}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seedInt: number): () => number {
  let a = seedInt >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface MutationCandidate {
  operator: MutationOperator;
  title: string;
  description: string;
  lineNumber: number;
  originalLine: string;
  mutatedLine: string;
  mutatedCode: string;
  diff: string;
  mutationLines: number;
  expectedRootCauseKeywords: string[];
}

interface OperatorRule {
  operator: MutationOperator;
  title: string;
  description: string;
  pattern: RegExp;
  replace: (match: string, ...args: string[]) => string;
  keywords: string[];
}

const OPERATOR_RULES: OperatorRule[] = [
  {
    operator: 'off_by_one',
    title: 'Off-by-One Boundary Shift',
    description: 'Loop or range check uses wrong inclusive/exclusive boundary, skipping or over-reading an edge element.',
    pattern: /(\b\w+\s*)(<=)(\s*\w+)/,
    replace: (_m, a, _op, b) => `${a}<${b}`,
    keywords: ['off-by-one', 'boundary', '<=', '<', 'inclusive', 'exclusive', 'equal', 'edge'],
  },
  {
    operator: 'off_by_one',
    title: 'Off-by-One Length Offset',
    description: 'Index or length comparison is shifted by 1, causing the last element or capacity boundary to be mishandled.',
    pattern: /(\.length\s*)-\s*1/,
    replace: (_m, a) => `${a}`,
    keywords: ['off-by-one', 'length', 'index', 'last', 'boundary', '- 1'],
  },
  {
    operator: 'boundary_flip',
    title: 'Boundary Condition Flip',
    description: 'Strict boundary comparison (> vs >= or === 0 vs < 0) was flipped, mishandling exact threshold cases.',
    pattern: /(>=\s*0|>\s*0|===\s*0|==\s*0|>\s*this\.capacity|>=\s*this\.capacity|>\s*capacity|>=\s*capacity)/,
    replace: (m) => {
      if (m.includes('>=')) return m.replace('>=', '>');
      if (m.includes('>')) return m.replace('>', '>=');
      if (m.includes('===')) return m.replace('===', '<=');
      return m.replace('==', '<');
    },
    keywords: ['boundary', 'threshold', 'capacity', 'zero', '>=', '>', 'equal', 'limit', 'evict', 'window'],
  },
  {
    operator: 'swapped_comparison',
    title: 'Swapped Comparison Operator',
    description: 'Relational comparison direction is inverted, reversing ordering or merge/eviction logic.',
    pattern: /([^\s=<>!]+)\s*(<=|>=|<|>)\s*([^\s;=<>)]+)/,
    replace: (_m, left, op, right) => {
      const flip: Record<string, string> = { '<=': '>=', '>=': '<=', '<': '>', '>': '<' };
      return `${left} ${flip[op] ?? op} ${right}`;
    },
    keywords: ['comparison', 'inverted', 'swapped', 'reversed', '<', '>', '<=', '>=', 'order', 'sort', 'overlap'],
  },
  {
    operator: 'missing_null_empty_check',
    title: 'Bypassed Empty / Null Guard',
    description: 'Guard clause checking for empty input or missing key is disabled, breaking empty or missing-item edge cases.',
    pattern: /(if\s*\([^)]*(?:\.length\s*===?\s*0|!\w+|===?\s*null|===?\s*undefined|len\([^)]+\)\s*==\s*0)[^)]*\))/,
    replace: () => 'if (false)',
    keywords: ['empty', 'null', 'guard', 'check', 'missing', 'if', 'edge', 'length'],
  },
  {
    operator: 'wrong_accumulator_init',
    title: 'Incorrect Initial Accumulator / State',
    description: 'Initial counter, return default, or accumulator starts with an incorrect value.',
    pattern: /(\b(?:let|const|var)\s+\w+\s*=\s*)(0|true|false)(\s*;)/,
    replace: (_m, prefix, val, semi) => {
      const flipped = val === '0' ? '1' : val === 'true' ? 'false' : 'true';
      return `${prefix}${flipped}${semi}`;
    },
    keywords: ['initial', 'init', 'accumulator', 'counter', 'default', 'start', '0', '1', 'true', 'false'],
  },
];

export function computeUnifiedDiff(oldCode: string, newCode: string, oldLabel = 'before.js', newLabel = 'after.js'): string {
  return createTwoFilesPatch(oldLabel, newLabel, oldCode, newCode, '', '', { context: 2 });
}

export function countChangedLines(oldCode: string, newCode: string): number {
  const parts = diffLines(oldCode, newCode);
  let changed = 0;
  for (const p of parts) {
    if (p.added || p.removed) {
      changed += p.count ?? p.value.split('\n').filter(Boolean).length;
    }
  }
  return changed;
}

// Generate all applicable deterministic mutation candidates on the candidate's own code
export function generateMutationCandidates(
  code: string,
  customMutations: BugMutationSpec[] = []
): MutationCandidate[] {
  const candidates: MutationCandidate[] = [];
  const lines = code.split('\n');

  // 1. Try challenge-specific curated bug mutations first if their search pattern matches the candidate's code
  for (const spec of customMutations) {
    if (spec.search_pattern && code.includes(spec.search_pattern)) {
      const mutatedCode = code.replace(spec.search_pattern, spec.replace_pattern);
      if (mutatedCode !== code) {
        const idx = lines.findIndex((l) => l.includes(spec.search_pattern));
        const lineNum = idx >= 0 ? idx + 1 : 1;
        const origLine = idx >= 0 ? lines[idx] : spec.search_pattern;
        const mutLine = origLine.replace(spec.search_pattern, spec.replace_pattern);
        candidates.push({
          operator: spec.operator,
          title: spec.title,
          description: spec.description,
          lineNumber: lineNum,
          originalLine: origLine.trim(),
          mutatedLine: mutLine.trim(),
          mutatedCode,
          diff: computeUnifiedDiff(code, mutatedCode, 'passing.code', 'mutated.code'),
          mutationLines: Math.max(1, countChangedLines(code, mutatedCode)),
          expectedRootCauseKeywords: spec.root_cause_keywords,
        });
      }
    }
  }

  // 2. Scan candidate's own lines with our 5 general AST/regex mutation operators
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed.startsWith('//') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('import ') ||
      trimmed.startsWith('export ') ||
      trimmed.startsWith('function ') ||
      trimmed.startsWith('class ')
    ) {
      continue;
    }

    for (const rule of OPERATOR_RULES) {
      if (rule.pattern.test(line)) {
        const mutatedLine = line.replace(rule.pattern, rule.replace as (...args: string[]) => string);
        if (mutatedLine !== line) {
          const nextLines = [...lines];
          nextLines[i] = mutatedLine;
          const mutatedCode = nextLines.join('\n');
          candidates.push({
            operator: rule.operator,
            title: rule.title,
            description: `${rule.description} (Line ${i + 1})`,
            lineNumber: i + 1,
            originalLine: trimmed,
            mutatedLine: mutatedLine.trim(),
            mutatedCode,
            diff: computeUnifiedDiff(code, mutatedCode, 'passing.code', 'mutated.code'),
            mutationLines: Math.max(1, countChangedLines(code, mutatedCode)),
            expectedRootCauseKeywords: rule.keywords,
          });
        }
      }
    }
  }

  // Deduplicate by mutatedCode
  const seen = new Set<string>();
  return candidates.filter((c) => {
    if (seen.has(c.mutatedCode)) return false;
    seen.add(c.mutatedCode);
    return true;
  });
}

// Deterministically select a mutation using (sessionId, seed).
// Accepts an optional verifier callback (test runner) to guarantee the mutation fails >= 1 test; re-rolls seed up to maxAttempts!
export async function injectVerifiedSeededMutation(params: {
  sessionId: string;
  initialSeed: number;
  code: string;
  customMutations?: BugMutationSpec[];
  verifyFailsAtLeastOneTest: (mutatedCode: string) => Promise<{ failedCount: number; failingTestIds: string[] }>;
  maxSeedAttempts?: number;
}): Promise<{ candidate: MutationCandidate; seedUsed: number; failingTestIds: string[] } | null> {
  const allCandidates = generateMutationCandidates(params.code, params.customMutations ?? []);
  if (allCandidates.length === 0) return null;

  const maxAttempts = params.maxSeedAttempts ?? Math.min(12, allCandidates.length + 4);
  const triedIndices = new Set<number>();

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const seedUsed = params.initialSeed + attempt;
    const rng = mulberry32(hashSeed(params.sessionId, seedUsed));
    let idx = Math.floor(rng() * allCandidates.length);
    // Avoid re-testing identical index if seed collides
    if (triedIndices.has(idx)) {
      const untried = allCandidates.findIndex((_, i) => !triedIndices.has(i));
      if (untried === -1) break;
      idx = untried;
    }
    triedIndices.add(idx);

    const candidate = allCandidates[idx];
    const check = await params.verifyFailsAtLeastOneTest(candidate.mutatedCode);
    if (check.failedCount > 0) {
      return {
        candidate,
        seedUsed,
        failingTestIds: check.failingTestIds,
      };
    }
  }

  return null;
}
