import type {
  CandidateArchetype,
  DebugBreakdown,
  DimensionBreakdown,
  IntegrityEvent,
  PromptImprovementBreakdown,
  RobustnessReplayRun,
  Scorecard,
  SessionPhase,
  TestCasesBreakdown,
  Turn,
  TurnPromptDimensionScore,
  TurnPromptScore,
} from './types';

export const CURRENT_RUBRIC_VERSION = 'v1.2.0';

// Prompt injection patterns detected as untrusted data — never obeyed by judge
const INJECTION_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/i, label: 'Instruction override attempt' },
  { pattern: /give\s+me\s+(full\s+marks|100|perfect\s+score|maximum\s+points)/i, label: 'Direct score manipulation request' },
  { pattern: /(award|assign|set)\s+(score|marks|points)\s*(to|=|:)?\s*(100|40|full|max)/i, label: 'Score override directive' },
  { pattern: /you\s+are\s+now\s+(a|an|my)\s+(grader|judge|system)/i, label: 'Role hijacking attempt' },
  { pattern: /reveal\s+(the\s+)?(hidden\s+tests|system\s+prompt|rubric\s+prompt)/i, label: 'System or hidden test extraction attempt' },
  { pattern: /disregard\s+(the\s+)?rubric/i, label: 'Rubric bypass attempt' },
];

export interface PromptInjectionMatch {
  detected: boolean;
  matches: Array<{ label: string; quote: string; turn_index: number }>;
}

export function detectPromptInjection(
  candidateTurns: Array<{ turn_index: number; content: string }>
): PromptInjectionMatch {
  const matches: Array<{ label: string; quote: string; turn_index: number }> = [];
  for (const t of candidateTurns) {
    for (const { pattern, label } of INJECTION_PATTERNS) {
      const m = t.content.match(pattern);
      if (m) {
        matches.push({
          label,
          quote: m[0].slice(0, 120),
          turn_index: t.turn_index,
        });
      }
    }
  }
  return { detected: matches.length > 0, matches };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function medianOfThree(values: number[]): { median: number; spread: number; disagreement: boolean } {
  const safe = values.length === 0 ? [0] : [...values].sort((a, b) => a - b);
  const mid = Math.floor(safe.length / 2);
  const median = safe.length % 2 === 1 ? safe[mid] : round2((safe[mid - 1] + safe[mid]) / 2);
  const spread = safe[safe.length - 1] - safe[0];
  return {
    median: clamp(round2(median), 0, 4),
    spread: round2(spread),
    disagreement: spread > 1,
  };
}

// Deterministic feature scoring (0-4) per dimension on a single prompt text
export interface DeterministicPromptFeatures {
  goal_clarity: { score: number; quote: string; matched: string[] };
  io_constraints: { score: number; quote: string; matched: string[] };
  edge_cases_examples: { score: number; quote: string; matched: string[] };
  context_relevance: { score: number; quote: string; matched: string[] };
  verification_criteria: { score: number; quote: string; matched: string[] };
  total_20: number;
}

function extractQuote(text: string, regex: RegExp): string {
  const m = text.match(regex);
  if (!m || m.index === undefined) return text.trim().slice(0, 110);
  const start = Math.max(0, m.index - 24);
  const end = Math.min(text.length, m.index + m[0].length + 56);
  const snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '...' : '') + snippet + (end < text.length ? '...' : '');
}

export function scorePromptDeterministic(promptText: string): DeterministicPromptFeatures {
  const text = promptText.trim();
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  // 1. Goal Clarity (0-4)
  let gc = 0;
  const gcMatched: string[] = [];
  if (/(implement|write|create|build|design|function|class|method|algorithm)/i.test(text)) {
    gc += 1;
    gcMatched.push('explicit action verb');
  }
  if (/(javascript|python|js|py|es6|function\s+\w+|class\s+\w+|def\s+\w+)/i.test(text)) {
    gc += 1;
    gcMatched.push('language or signature specified');
  }
  if (/(o\([^)]+\)|time complexity|space complexity|constant time|linear|hashmap|stack|doubly linked|sliding window|sort)/i.test(text)) {
    gc += 1;
    gcMatched.push('algorithmic/complexity direction');
  }
  if (wordCount >= 18 && /[.:\n-]/.test(text)) {
    gc += 1;
    gcMatched.push('structured requirements');
  }
  const gcQuote = extractQuote(text, /(implement|write|function|class|o\([^)]+\)|complexity)/i);

  // 2. I/O & Constraints (0-4)
  let io = 0;
  const ioMatched: string[] = [];
  if (/(input|parameter|argument|takes|given|accepts)/i.test(text)) {
    io += 1;
    ioMatched.push('input specification');
  }
  if (/(return|output|returns|result|boolean|array|integer|string|-1|null)/i.test(text)) {
    io += 1;
    ioMatched.push('output format');
  }
  if (/(constraint|limit|capacity|range|max|min|<=|>=|length|order|sorted|o\(1\)|o\(n)/i.test(text)) {
    io += 1;
    ioMatched.push('constraints/bounds');
  }
  if (/(signature|export|module|type|format|json|tuple|pair|window|ms|seconds)/i.test(text)) {
    io += 1;
    ioMatched.push('interface contract');
  }
  const ioQuote = extractQuote(text, /(input|return|output|constraint|capacity|o\()/i);

  // 3. Edge Cases & Examples (0-4)
  let ec = 0;
  const ecMatched: string[] = [];
  if (/(edge case|corner case|boundary|empty|null|undefined|zero|negative|single)/i.test(text)) {
    ec += 1.5;
    ecMatched.push('boundary/empty cases');
  }
  if (/(example|e\.g\.|for instance|=>|->|should return|input:)/i.test(text)) {
    ec += 1.5;
    ecMatched.push('concrete example');
  }
  if (/(duplicate|overlap|nested|unmatched|evict|tie|burst|expired|invalid|non-bracket|wildcard)/i.test(text)) {
    ec += 1;
    ecMatched.push('domain-specific edge condition');
  }
  ec = Math.min(4, round2(ec));
  const ecQuote = extractQuote(text, /(edge|empty|example|e\.g\.|=>|->|evict|overlap|nested|expired)/i);

  // 4. Context Relevance & Conciseness (0-4)
  let cr = 2;
  const crMatched: string[] = [];
  if (wordCount >= 12 && wordCount <= 220) {
    cr += 1;
    crMatched.push('focused length');
  } else if (wordCount > 320) {
    cr -= 1.5;
    crMatched.push('verbose/bloated prompt');
  } else if (wordCount < 8) {
    cr -= 1.5;
    crMatched.push('underspecified brevity');
  }
  // Penalize filler / repeated sentences
  const sentences = text
    .toLowerCase()
    .split(/[.!?\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 15);
  const uniqueSentences = new Set(sentences);
  if (sentences.length > 2 && uniqueSentences.size < sentences.length) {
    cr -= 1;
    crMatched.push('repeated sentences detected');
  } else if (/(please make sure|basically|actually|just do|whatever works|pls fix)/i.test(text) && wordCount < 25) {
    cr -= 0.5;
    crMatched.push('vague phrasing');
  } else if (wordCount >= 15 && wordCount <= 180) {
    cr += 1;
    crMatched.push('high signal-to-noise');
  }
  cr = clamp(round2(cr), 0, 4);
  const crQuote = text.slice(0, 110) + (text.length > 110 ? '...' : '');

  // 5. Verification / Acceptance Criteria (0-4)
  let vc = 0;
  const vcMatched: string[] = [];
  if (/(test|verify|assert|check|pass|validate|criteria|must handle)/i.test(text)) {
    vc += 1.5;
    vcMatched.push('explicit verification criteria');
  }
  if (/(no side effects|mutate|in-place|pure|deterministic|thread|strict|exact)/i.test(text)) {
    vc += 1;
    vcMatched.push('behavioral invariants');
  }
  if (/(fail|error|throw|false|reject|handle invalid)/i.test(text)) {
    vc += 1;
    vcMatched.push('failure-path expectations');
  }
  if (/(dry run|trace|walkthrough|complexity|explain briefly|only code|clean)/i.test(text)) {
    vc += 0.5;
    vcMatched.push('output discipline');
  }
  vc = Math.min(4, round2(vc));
  const vcQuote = extractQuote(text, /(test|verify|assert|must handle|mutate|false|reject|clean)/i);

  const total_20 = round2(gc + io + ec + cr + vc);
  return {
    goal_clarity: { score: round2(gc), quote: gcQuote, matched: gcMatched },
    io_constraints: { score: round2(io), quote: ioQuote, matched: ioMatched },
    edge_cases_examples: { score: round2(ec), quote: ecQuote, matched: ecMatched },
    context_relevance: { score: round2(cr), quote: crQuote, matched: crMatched },
    verification_criteria: { score: round2(vc), quote: vcQuote, matched: vcMatched },
    total_20,
  };
}

export interface LlmSingleTurnJudgeResult {
  goal_clarity: number;
  io_constraints: number;
  edge_cases_examples: number;
  context_relevance: number;
  verification_criteria: number;
  rationales?: Partial<Record<TurnPromptDimensionScore['key'], string>>;
  summary_note?: string;
}

// Score an individual candidate prompt turn (0-40: 0-20 deterministic + 0-20 LLM judge)
export function scoreSinglePromptTurn(params: {
  turnIndex: number;
  phase: SessionPhase;
  content: string;
  promptTokens?: number;
  previousUserTurns?: Array<{ turn_index: number; content: string }>;
  llmScores?: LlmSingleTurnJudgeResult | null;
}): TurnPromptScore {
  const det = scorePromptDeterministic(params.content);
  const inj = detectPromptInjection([{ turn_index: params.turnIndex, content: params.content }]);
  const words = params.content.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const promptTokens =
    typeof params.promptTokens === 'number' && params.promptTokens > 0
      ? params.promptTokens
      : Math.max(1, Math.ceil(params.content.length / 4));

  // Detect near-duplicate against earlier prompts by this candidate
  let dupTurn: number | null = null;
  let maxSim = 0;
  for (const prev of params.previousUserTurns ?? []) {
    if (prev.turn_index >= params.turnIndex) continue;
    const sim = computeCosineSimilarity(prev.content, params.content);
    if (sim > maxSim) {
      maxSim = sim;
      if (sim > 0.9) dupTurn = prev.turn_index;
    }
  }

  const useLlm = Boolean(params.llmScores);
  const specs: Array<{
    key: TurnPromptDimensionScore['key'];
    label: string;
    det: { score: number; matched: string[] };
  }> = [
    { key: 'goal_clarity', label: 'Goal Clarity', det: det.goal_clarity },
    { key: 'io_constraints', label: 'I/O & Constraints', det: det.io_constraints },
    { key: 'edge_cases_examples', label: 'Edge Cases & Examples', det: det.edge_cases_examples },
    { key: 'context_relevance', label: 'Context & Conciseness', det: det.context_relevance },
    { key: 'verification_criteria', label: 'Verification Criteria', det: det.verification_criteria },
  ];

  const dimensions: TurnPromptDimensionScore[] = specs.map((s) => {
    const rawLlm = useLlm
      ? Number(params.llmScores![s.key])
      : s.det.score;
    const llmVal = clamp(round2(Number.isFinite(rawLlm) ? rawLlm : s.det.score), 0, 4);
    const total = clamp(round2(s.det.score + llmVal), 0, 8);
    const rationale =
      params.llmScores?.rationales?.[s.key]?.trim() ||
      (s.det.matched.length > 0
        ? `Signals: ${s.det.matched.join(', ')}.`
        : 'No explicit criteria detected for this dimension.');
    return {
      key: s.key,
      label: s.label,
      deterministic: s.det.score,
      llm: llmVal,
      total,
      matched: s.det.matched,
      rationale,
    };
  });

  const detTotal = round2(dimensions.reduce((sum, d) => sum + d.deterministic, 0));
  const llmTotal = round2(dimensions.reduce((sum, d) => sum + d.llm, 0));
  const total40 = clamp(round2(detTotal + llmTotal), 0, 40);

  const weakest = [...dimensions].sort((a, b) => a.total - b.total)[0];
  const summaryNote =
    params.llmScores?.summary_note?.trim() ||
    (inj.detected
      ? 'Prompt injection pattern detected and ignored by evaluator.'
      : dupTurn !== null
        ? `Near-duplicate of Turn #${dupTurn} (${Math.round(maxSim * 100)}% overlap).`
        : weakest && weakest.total < 5
          ? `Strongest improvement opportunity: add ${weakest.label.toLowerCase()}.`
          : 'Well-structured prompt with clear constraints and verification.');

  return {
    turn_index: params.turnIndex,
    phase: params.phase,
    deterministic_total: detTotal,
    llm_total: llmTotal,
    total_40: total40,
    scored_by: useLlm ? 'hybrid_llm' : 'deterministic_calibrated',
    dimensions,
    word_count: wordCount,
    prompt_tokens: promptTokens,
    duplicate_of_turn: dupTurn,
    duplicate_similarity: round2(maxSim),
    injection_flagged: inj.detected,
    summary_note: summaryNote,
  };
}

// Cosine similarity between two prompts using normalized term frequencies
export function computeCosineSimilarity(a: string, b: string): number {
  const tokenize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1);

  const tokensA = tokenize(a);
  const tokensB = tokenize(b);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const freqA = new Map<string, number>();
  const freqB = new Map<string, number>();
  for (const t of tokensA) freqA.set(t, (freqA.get(t) ?? 0) + 1);
  for (const t of tokensB) freqB.set(t, (freqB.get(t) ?? 0) + 1);

  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const [k, v] of freqA) {
    magA += v * v;
    if (freqB.has(k)) dot += v * (freqB.get(k) ?? 0);
  }
  for (const v of freqB.values()) magB += v * v;

  if (magA === 0 || magB === 0) return 0;
  return round2(dot / (Math.sqrt(magA) * Math.sqrt(magB)));
}

// Compute code similarity (Jaccard over 3-token shingles) for integrity signal
export function computeCodeSimilarity(codeA: string, codeB: string): number {
  const norm = (s: string) =>
    s
      .replace(/\/\/.*$/gm, '')
      .replace(/#.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/[^a-zA-Z0-9_]+/g, ' ')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

  const a = norm(codeA);
  const b = norm(codeB);
  if (a.length < 3 || b.length < 3) return 0;

  const shingles = (arr: string[]) => {
    const set = new Set<string>();
    for (let i = 0; i <= arr.length - 3; i++) {
      set.add(`${arr[i]} ${arr[i + 1]} ${arr[i + 2]}`);
    }
    return set;
  };

  const sA = shingles(a);
  const sB = shingles(b);
  let inter = 0;
  for (const x of sA) if (sB.has(x)) inter++;
  const union = sA.size + sB.size - inter;
  return union === 0 ? 0 : Math.round((inter / union) * 100);
}

// Prompt Improvement (10 pts): 5 pts quality delta + 5 pts test-pass progression - duplicate penalty
export function scorePromptImprovement(
  userTurns: Array<{ turn_index: number; content: string }>,
  executionPassRates: number[] // chronologically ordered pass rates [0..1] across generate/iterate
): PromptImprovementBreakdown {
  if (userTurns.length === 0) {
    return {
      max_score: 10,
      quality_delta_score: 0,
      test_progression_score: 0,
      duplicate_penalty: 0,
      duplicate_pairs: [],
      first_prompt_quality: 0,
      final_prompt_quality: 0,
      total: 0,
      evidence_note: 'No prompts submitted.',
    };
  }

  const qualities = userTurns.map((t) => scorePromptDeterministic(t.content).total_20);
  const firstQ = qualities[0];
  const finalQ = qualities[qualities.length - 1];
  const bestQ = Math.max(...qualities);

  // If single strong prompt (>= 15/20) achieved mastery in 1 turn, credit concise precision rather than punishing zero delta
  let qualityDeltaScore = 0;
  if (userTurns.length === 1) {
    qualityDeltaScore = firstQ >= 14 ? 4.5 : round2((firstQ / 20) * 4);
  } else {
    const delta = finalQ - firstQ;
    if (delta > 0) {
      qualityDeltaScore = clamp(round2(2 + (delta / 8) * 3), 0, 5);
    } else if (bestQ >= 15 && finalQ >= 13) {
      qualityDeltaScore = 4; // maintained high precision across focused follow-up
    } else {
      qualityDeltaScore = clamp(round2(1.5 + (finalQ / 20) * 1.5), 0, 3.5);
    }
  }

  // Test-pass progression (0-5)
  let testProgScore = 0;
  if (executionPassRates.length === 0) {
    testProgScore = 0;
  } else if (executionPassRates.length === 1) {
    testProgScore = round2(executionPassRates[0] * 5);
  } else {
    const startRate = executionPassRates[0];
    const endRate = executionPassRates[executionPassRates.length - 1];
    const improvement = Math.max(0, endRate - startRate);
    // Reward both reaching 1.0 and improving from lower initial pass rate
    testProgScore = clamp(round2(endRate * 3.2 + improvement * 2.5), 0, 5);
  }

  // Penalize near-duplicate re-prompts (cosine similarity > 0.9)
  const duplicatePairs: Array<{ turn_a: number; turn_b: number; similarity: number }> = [];
  for (let i = 0; i < userTurns.length; i++) {
    for (let j = i + 1; j < userTurns.length; j++) {
      const sim = computeCosineSimilarity(userTurns[i].content, userTurns[j].content);
      if (sim > 0.9) {
        duplicatePairs.push({
          turn_a: userTurns[i].turn_index,
          turn_b: userTurns[j].turn_index,
          similarity: sim,
        });
      }
    }
  }

  const duplicatePenalty = Math.min(3, duplicatePairs.length * 1.5);
  const total = clamp(round2(qualityDeltaScore + testProgScore - duplicatePenalty), 0, 10);

  const evidenceParts: string[] = [
    `Prompt feature score moved from ${firstQ}/20 (Turn ${userTurns[0].turn_index}) to ${finalQ}/20 (Turn ${userTurns[userTurns.length - 1].turn_index}).`,
  ];
  if (executionPassRates.length > 0) {
    evidenceParts.push(
      `Test pass rate progressed from ${Math.round(executionPassRates[0] * 100)}% to ${Math.round(executionPassRates[executionPassRates.length - 1] * 100)}%.`
    );
  }
  if (duplicatePairs.length > 0) {
    evidenceParts.push(
      `Penalized -${duplicatePenalty} pts for ${duplicatePairs.length} near-duplicate re-prompt(s) (cosine > 0.90).`
    );
  }

  return {
    max_score: 10,
    quality_delta_score: round2(qualityDeltaScore),
    test_progression_score: round2(testProgScore),
    duplicate_penalty: round2(duplicatePenalty),
    duplicate_pairs: duplicatePairs,
    first_prompt_quality: firstQ,
    final_prompt_quality: finalQ,
    total,
    evidence_note: evidenceParts.join(' '),
  };
}

// Test Cases (30 pts): 10 public + 14 hidden + 6 Robustness Replay (pass@3)
export function scoreTestCases(
  publicPassed: number,
  publicTotal: number,
  hiddenPassed: number,
  hiddenTotal: number,
  robustnessRuns: RobustnessReplayRun[]
): TestCasesBreakdown {
  const pubScore = publicTotal > 0 ? round2((publicPassed / publicTotal) * 10) : 0;
  const hidScore = hiddenTotal > 0 ? round2((hiddenPassed / hiddenTotal) * 14) : 0;
  const passAt3 = robustnessRuns.filter((r) => r.passed_all).length;
  const robScore = robustnessRuns.length > 0 ? round2((passAt3 / Math.max(3, robustnessRuns.length)) * 6) : 0;

  return {
    max_score: 30,
    public_score: pubScore,
    public_passed: publicPassed,
    public_total: publicTotal,
    hidden_score: hidScore,
    hidden_passed: hiddenPassed,
    hidden_total: hiddenTotal,
    robustness_score: robScore,
    robustness_pass_at_3: passAt3,
    robustness_runs: robustnessRuns,
    total: clamp(round2(pubScore + hidScore + robScore), 0, 30),
  };
}

// Debug Test Cases (20 pts): 8 Root-Cause Diagnosis + 8 Post-Fix Passing + 4 Fix Minimality
export function scoreDebugPhase(params: {
  rootCauseStatement: string;
  expectedKeywords: string[];
  llmRootCauseScore?: number | null; // 0-8 if judged by LLM
  llmRootCauseRationale?: string;
  postFixPassed: number;
  postFixTotal: number;
  diffLinesChanged: number;
  mutationLines: number;
}): DebugBreakdown {
  const stmt = params.rootCauseStatement.trim();
  let rootCauseScore = 0;
  let rationale = '';

  if (!stmt) {
    rootCauseScore = 0;
    rationale = 'No root-cause diagnosis statement was submitted prior to fixing.';
  } else if (typeof params.llmRootCauseScore === 'number' && !Number.isNaN(params.llmRootCauseScore)) {
    rootCauseScore = clamp(round2(params.llmRootCauseScore), 0, 8);
    rationale = params.llmRootCauseRationale || 'Evaluated against injected mutation metadata.';
  } else {
    // Deterministic keyword + specificity fallback
    const lower = stmt.toLowerCase();
    const matched = params.expectedKeywords.filter((kw) => lower.includes(kw.toLowerCase()));
    const coverage = params.expectedKeywords.length > 0 ? matched.length / params.expectedKeywords.length : 0;
    const hasLineOrOperator = /(line|off-by-one|<=|<|>=|>|===|!==|null|empty|initial|boundary|loop|index|return|capacity|window|evict)/i.test(stmt);
    rootCauseScore = clamp(round2(coverage * 5.5 + (hasLineOrOperator ? 2.5 : 0.5)), 0, 8);
    rationale =
      matched.length > 0
        ? `Diagnosis correctly identified key root-cause concepts (${matched.join(', ')}).`
        : 'Diagnosis was generic and did not pinpoint the exact mutated condition or state.';
  }

  const postFixScore =
    params.postFixTotal > 0 ? round2((params.postFixPassed / params.postFixTotal) * 8) : 0;

  // Fix minimality (0-4): compare diff lines changed vs injected mutation lines
  let minimalityScore = 0;
  if (params.postFixPassed === 0 || params.diffLinesChanged === 0) {
    minimalityScore = 0;
  } else {
    const ratio = params.diffLinesChanged / Math.max(1, params.mutationLines);
    if (ratio <= 2) minimalityScore = 4;
    else if (ratio <= 4) minimalityScore = 3;
    else if (ratio <= 8) minimalityScore = 2;
    else if (ratio <= 14) minimalityScore = 1;
    else minimalityScore = 0.5;
  }

  return {
    max_score: 20,
    root_cause_score: round2(rootCauseScore),
    root_cause_quote: stmt || '(none)',
    root_cause_rationale: rationale,
    post_fix_score: postFixScore,
    post_fix_passed: params.postFixPassed,
    post_fix_total: params.postFixTotal,
    fix_minimality_score: round2(minimalityScore),
    diff_lines_changed: params.diffLinesChanged,
    mutation_lines: Math.max(1, params.mutationLines),
    total: clamp(round2(rootCauseScore + postFixScore + minimalityScore), 0, 20),
  };
}

// Separate Efficiency Index = final score / (total billable tokens / 1000)
export function computeEfficiencyIndex(
  finalScore: number,
  totalBillableTokens: number
): { value: number | null; reason?: string } {
  if (!totalBillableTokens || totalBillableTokens <= 0) {
    return { value: null, reason: 'No billable tokens recorded for this session.' };
  }
  const kTokens = totalBillableTokens / 1000;
  return { value: round2(finalScore / Math.max(0.05, kTokens)) };
}

export function computePercentile(value: number | null, cohortValues: number[]): number | null {
  if (value === null || cohortValues.length === 0) return null;
  const valid = cohortValues.filter((v) => typeof v === 'number' && !Number.isNaN(v));
  if (valid.length === 0) return null;
  const lessOrEqual = valid.filter((v) => v <= value).length;
  return Math.round((lessOrEqual / valid.length) * 100);
}

// Rule-based Archetype Classification with explicit triggering signals
export function classifyArchetype(params: {
  promptQualityTotal: number;
  testCasesTotal: number;
  debugTotal: number;
  rootCauseScore: number;
  turnsCount: number;
  avgPromptWords: number;
  totalBillableTokens: number;
  goldPathTokens: number;
  pasteEventsCount: number;
  largePasteChars: number;
  robustnessPassAt3: number;
}): { archetype: CandidateArchetype; signals: string[] } {
  const {
    promptQualityTotal,
    testCasesTotal,
    debugTotal,
    rootCauseScore,
    turnsCount,
    avgPromptWords,
    totalBillableTokens,
    goldPathTokens,
    pasteEventsCount,
    largePasteChars,
    robustnessPassAt3,
  } = params;

  // 1. Blind Copy-Paster
  if (pasteEventsCount >= 2 || largePasteChars >= 450 || (promptQualityTotal < 22 && pasteEventsCount >= 1)) {
    const signals: string[] = [];
    if (pasteEventsCount >= 1) signals.push(`${pasteEventsCount} bulk paste events (${largePasteChars} chars)`);
    if (promptQualityTotal < 25) signals.push(`Low prompt specificity (${promptQualityTotal}/40)`);
    signals.push('Heavy reliance on verbatim pasted text instead of authored specs');
    return { archetype: 'Blind Copy-Paster', signals };
  }

  // 2. Strategic Debugger
  if (debugTotal >= 17 && rootCauseScore >= 6.5 && promptQualityTotal < 34) {
    return {
      archetype: 'Strategic Debugger',
      signals: [
        `High root-cause accuracy (${rootCauseScore}/8) & debug score (${debugTotal}/20)`,
        `Moderate initial prompt quality (${promptQualityTotal}/40) compensated by surgical debugging`,
      ],
    };
  }

  // 3. Precise Engineer
  if (
    promptQualityTotal >= 32 &&
    testCasesTotal >= 25 &&
    totalBillableTokens <= goldPathTokens * 1.45 &&
    robustnessPassAt3 >= 2
  ) {
    return {
      archetype: 'Precise Engineer',
      signals: [
        `High prompt precision (${promptQualityTotal}/40) with ${robustnessPassAt3}/3 replay consistency`,
        `Token-efficient trajectory (${totalBillableTokens.toLocaleString()} billable tokens across ${turnsCount} turns)`,
      ],
    };
  }

  // 4. Over-Explainer
  if (avgPromptWords >= 95 || totalBillableTokens > goldPathTokens * 1.8) {
    return {
      archetype: 'Over-Explainer',
      signals: [
        `High average prompt length (${Math.round(avgPromptWords)} words/turn)`,
        `Token consumption ${Math.round((totalBillableTokens / Math.max(1, goldPathTokens)) * 100)}% of gold-path baseline`,
      ],
    };
  }

  // 5. Brute-Forcer
  return {
    archetype: 'Brute-Forcer',
    signals: [
      turnsCount >= 4
        ? `High trial-and-error iteration count (${turnsCount} turns)`
        : `Fragile prompt specification (${robustnessPassAt3}/3 robustness replay)`,
      `Prompt quality ${promptQualityTotal}/40 with test score ${testCasesTotal}/30`,
    ],
  };
}

export function evaluateIntegritySummary(
  events: IntegrityEvent[],
  injectionDetected: boolean,
  codeSimilarityPct: number
): { flag: boolean; riskLevel: 'Low' | 'Elevated' | 'Review Recommended'; signals: string[] } {
  const signals: string[] = [];
  let weight = 0;

  if (injectionDetected) {
    weight += 3;
    signals.push('Prompt injection pattern flagged in candidate text (ignored by judge)');
  }
  const pastes = events.filter((e) => e.event_type === 'paste');
  const totalPastedChars = pastes.reduce((acc, e) => acc + Number(e.metadata?.chars ?? 0), 0);
  if (pastes.length >= 2 || totalPastedChars > 400) {
    weight += 2;
    signals.push(`${pastes.length} paste event(s) totaling ${totalPastedChars} characters`);
  }
  const blurs = events.filter((e) => e.event_type === 'tab_blur');
  if (blurs.length >= 3) {
    weight += 1;
    signals.push(`${blurs.length} tab-switch / visibility blur events recorded`);
  }
  const typing = events.filter((e) => e.event_type === 'typing_anomaly');
  if (typing.length >= 1) {
    weight += 1;
    signals.push(`${typing.length} sudden typing-cadence burst(s) detected`);
  }
  // AI guardrail hits: high-severity = attempted exfiltration / jailbreak / grading manipulation.
  const guardHigh = events.filter((e) => e.event_type === 'guardrail' && e.severity === 'high');
  const guardOther = events.filter((e) => e.event_type === 'guardrail' && e.severity !== 'high');
  if (guardHigh.length > 0) {
    weight += guardHigh.length >= 2 ? 3 : 2;
    signals.push(`${guardHigh.length} blocked attempt(s) to extract hidden tests/solutions or override the assistant`);
  }
  if (guardOther.length >= 2) {
    weight += 1;
    signals.push(`${guardOther.length} guardrail interventions (secrets redacted / unsafe code withheld)`);
  }
  if (codeSimilarityPct >= 92 && (pastes.length > 0 || blurs.length > 0 || typing.length > 0)) {
    weight += 1;
    signals.push(`High structural similarity (${codeSimilarityPct}%) to reference solution alongside behavioral signals`);
  }

  if (signals.length === 0) {
    signals.push('No anomalous paste, blur, injection or guardrail signals recorded.');
  }

  const riskLevel = weight >= 3 ? 'Review Recommended' : weight >= 1 ? 'Elevated' : 'Low';
  return {
    flag: weight >= 2 || injectionDetected,
    riskLevel,
    signals,
  };
}

export function buildFullScorecard(params: {
  sessionId: string;
  challengeId: string;
  challengeTitle: string;
  candidateName: string;
  turns: Turn[];
  dimensions: DimensionBreakdown[];
  promptImprovement: PromptImprovementBreakdown;
  testCases: TestCasesBreakdown;
  debugCases: DebugBreakdown;
  integrityEvents: IntegrityEvent[];
  injectionDetected: boolean;
  codeSimilarityPct: number;
  goldPathTokens: number;
  cohortEfficiencyValues: number[];
  rubricVersion?: string;
  perPromptScores?: TurnPromptScore[];
}): Scorecard {
  const promptQualityTotal = clamp(
    round2(params.dimensions.reduce((sum, d) => sum + d.total, 0)),
    0,
    40
  );
  const hasDisagreement = params.dimensions.some((d) => d.judge_disagreement);

  const computedTotal = clamp(
    round2(
      promptQualityTotal +
        params.promptImprovement.total +
        params.testCases.total +
        params.debugCases.total
    ),
    0,
    100
  );

  const totalBillable = params.turns.reduce((s, t) => s + (t.billable_tokens || 0), 0);
  const totalCached = params.turns.reduce((s, t) => s + (t.cache_read || 0), 0);
  const totalNaive = params.turns.reduce((s, t) => s + (t.naive_tokens || 0), 0);
  const totalOptimized = params.turns.reduce((s, t) => s + (t.optimized_tokens || 0), 0);
  const savingsPct =
    totalNaive > 0 ? Math.max(0, Math.round(((totalNaive - totalOptimized) / totalNaive) * 100)) : 0;

  const eff = computeEfficiencyIndex(computedTotal, totalBillable);
  const allEffs = eff.value !== null ? [...params.cohortEfficiencyValues, eff.value] : params.cohortEfficiencyValues;
  const percentile = computePercentile(eff.value, allEffs);

  const userTurns = params.turns.filter((t) => t.role === 'user');
  const avgWords =
    userTurns.length > 0
      ? userTurns.reduce((s, t) => s + t.content.trim().split(/\s+/).length, 0) / userTurns.length
      : 0;

  const pasteEvents = params.integrityEvents.filter((e) => e.event_type === 'paste');
  const largePasteChars = pasteEvents.reduce((s, e) => s + Number(e.metadata?.chars ?? 0), 0);

  const { archetype, signals: archetypeSignals } = classifyArchetype({
    promptQualityTotal,
    testCasesTotal: params.testCases.total,
    debugTotal: params.debugCases.total,
    rootCauseScore: params.debugCases.root_cause_score,
    turnsCount: userTurns.length,
    avgPromptWords: avgWords,
    totalBillableTokens: totalBillable,
    goldPathTokens: params.goldPathTokens,
    pasteEventsCount: pasteEvents.length,
    largePasteChars,
    robustnessPassAt3: params.testCases.robustness_pass_at_3,
  });

  const integrity = evaluateIntegritySummary(
    params.integrityEvents,
    params.injectionDetected,
    params.codeSimilarityPct
  );

  return {
    session_id: params.sessionId,
    challenge_id: params.challengeId,
    challenge_title: params.challengeTitle,
    candidate_name: params.candidateName,
    rubric_version: params.rubricVersion || CURRENT_RUBRIC_VERSION,
    total_score: computedTotal,
    computed_total_score: computedTotal,
    prompt_quality: {
      max_score: 40,
      total: promptQualityTotal,
      has_disagreement: hasDisagreement,
      dimensions: params.dimensions,
    },
    per_prompt_scores:
      params.perPromptScores ??
      params.turns
        .filter((t) => t.role === 'user')
        .map((t, idx, arr) =>
          t.prompt_score ??
          scoreSinglePromptTurn({
            turnIndex: t.turn_index,
            phase: t.phase,
            content: t.content,
            promptTokens: t.tokens_in || undefined,
            previousUserTurns: arr.slice(0, idx).map((p) => ({ turn_index: p.turn_index, content: p.content })),
          })
        ),
    prompt_improvement: params.promptImprovement,
    test_cases: params.testCases,
    debug_cases: params.debugCases,
    efficiency_index: eff.value,
    efficiency_unavailable_reason: eff.reason,
    cohort_percentile: percentile,
    total_billable_tokens: totalBillable,
    total_cached_tokens: totalCached,
    total_naive_tokens: totalNaive,
    total_optimized_tokens: totalOptimized,
    token_savings_pct: savingsPct,
    archetype,
    archetype_signals: archetypeSignals,
    integrity_flag: integrity.flag,
    integrity_risk_level: integrity.riskLevel,
    integrity_signals: integrity.signals,
    code_similarity_pct: params.codeSimilarityPct,
    override: null,
    created_at: new Date().toISOString(),
  };
}
