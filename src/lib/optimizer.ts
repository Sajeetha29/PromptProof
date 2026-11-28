import { createTwoFilesPatch } from 'diff';
import { detectPromptInjection } from './scoring';
import type { OptimizationConfig, TestResultItem, TokenCoachAnalysis, Turn } from './types';

export function estimateTokensRough(text: string): number {
  if (!text) return 0;
  // ~3.8 chars per token is accurate for mixed prose + code
  return Math.max(1, Math.ceil(text.trim().length / 3.8));
}

// L4: Trim test output to failing tests only, first 5 lines of each trace
export function trimTestOutputL4(results: TestResultItem[]): string {
  const failing = results.filter((r) => !r.passed);
  if (failing.length === 0) return 'All tests passing.';

  return failing
    .map((f) => {
      if (f.is_hidden) {
        return `[HIDDEN FAIL] ${f.name} (category: ${f.category}) — details withheld.`;
      }
      const errLines = (f.error || `Expected ${f.expected}, got ${f.actual}`)
        .split('\n')
        .slice(0, 5)
        .join('\n');
      return `[FAIL] ${f.name} (${f.category}):\n${errLines}`;
    })
    .join('\n\n');
}

export function fullVerboseTestOutput(results: TestResultItem[]): string {
  return results
    .map((r) => {
      if (r.is_hidden) {
        return `[HIDDEN ${r.passed ? 'PASS' : 'FAIL'}] ${r.name} (${r.category}) runtime=${r.runtime_ms}ms`;
      }
      return `[${r.passed ? 'PASS' : 'FAIL'}] ${r.name} (${r.category}) input=${r.input} expected=${r.expected} actual=${r.actual ?? 'n/a'} error=${r.error ?? 'none'} runtime=${r.runtime_ms}ms`;
    })
    .join('\n');
}

// L3: Build unified diff against last code seen by model instead of full file
export function buildCodeContextL3(
  currentCode: string,
  lastSeenCode: string,
  useDiffOnly: boolean
): { snippet: string; applied: boolean } {
  if (!currentCode.trim()) return { snippet: '', applied: false };
  if (!useDiffOnly || !lastSeenCode.trim() || lastSeenCode === currentCode) {
    if (useDiffOnly && lastSeenCode === currentCode) {
      return { snippet: '[Code unchanged since previous turn]', applied: true };
    }
    return { snippet: `Current code:\n\`\`\`\n${currentCode}\n\`\`\``, applied: false };
  }

  const patch = createTwoFilesPatch('last_seen', 'current', lastSeenCode, currentCode, '', '', {
    context: 2,
  });
  // Only use diff if it actually saves characters vs full file
  if (patch.length < currentCode.length * 0.9) {
    return {
      snippet: `Code diff since last turn:\n\`\`\`diff\n${patch}\n\`\`\``,
      applied: true,
    };
  }
  return { snippet: `Current code:\n\`\`\`\n${currentCode}\n\`\`\``, applied: false };
}

// L5: Duplicate-paste detection against challenge spec and previous turns
export function detectDuplicatePasteL5(
  draftPrompt: string,
  existingContextTexts: string[]
): { detected: boolean; duplicateSnippet: string; savableTokens: number; cleanedPrompt: string } {
  const normalizedDraft = draftPrompt.trim();
  if (normalizedDraft.length < 80) {
    return { detected: false, duplicateSnippet: '', savableTokens: 0, cleanedPrompt: draftPrompt };
  }

  const contextBlob = existingContextTexts.join('\n').toLowerCase();
  const paragraphs = normalizedDraft.split(/\n{2,}/).filter((p) => p.trim().length > 60);

  const dupes: string[] = [];
  const kept: string[] = [];

  for (const para of paragraphs) {
    const cleanP = para.trim().toLowerCase();
    // Check substring match or high 5-word shingle overlap
    const words = cleanP.split(/\s+/).filter(Boolean);
    if (words.length >= 10) {
      let hits = 0;
      const totalWindows = Math.max(1, words.length - 5);
      for (let i = 0; i < totalWindows; i++) {
        const phrase = words.slice(i, i + 5).join(' ');
        if (contextBlob.includes(phrase)) hits++;
      }
      if (hits / totalWindows >= 0.55) {
        dupes.push(para.trim());
        continue;
      }
    }
    kept.push(para.trim());
  }

  if (dupes.length === 0) {
    return { detected: false, duplicateSnippet: '', savableTokens: 0, cleanedPrompt: draftPrompt };
  }

  const duplicateSnippet = dupes.join('\n\n');
  const cleanedPrompt =
    kept.length > 0
      ? kept.join('\n\n')
      : 'Use the existing challenge specification already in context and address the failing edge cases cleanly.';

  return {
    detected: true,
    duplicateSnippet,
    savableTokens: estimateTokensRough(duplicateSnippet),
    cleanedPrompt,
  };
}

// Assemble both Naive full-history prompt payload AND Optimized L1-L5 payload for real shadow baseline counting
export interface AssembledContextPayloads {
  systemInstruction: string;
  naiveFullText: string;
  optimizedContentsText: string;
  layersApplied: string[];
  needsSummaryUpdate: boolean;
  turnsToSummarize: Turn[];
}

export function assembleOptimizedContext(params: {
  challengeTitle: string;
  challengeStatement: string;
  language: string;
  turns: Turn[];
  rollingSummary: string;
  summarizedUpToTurn: number;
  currentCode: string;
  lastSeenCode: string;
  latestTestResults: TestResultItem[];
  newUserPrompt: string;
  phase: string;
  rootCauseStatement?: string;
  config: OptimizationConfig;
}): AssembledContextPayloads {
  const layersApplied: string[] = [];

  const systemInstruction = [
    `You are an AI pair-programming assistant inside PromptProof.`,
    `Challenge: ${params.challengeTitle} (${params.language}).`,
    `Specification:\n${params.challengeStatement}`,
    `Respond concisely with clean, runnable ${params.language} code in a single fenced code block, followed by at most 2 short bullets explaining your changes.`,
  ].join('\n\n');

  if (params.config.l1_cached_context) {
    layersApplied.push('L1:CachedSystemContext');
  }

  // Build NAIVE payload (full spec repeated + all raw turns + full current code + full verbose test logs)
  const naiveHistory = params.turns
    .map((t) => `[Turn ${t.turn_index} ${t.role.toUpperCase()}]: ${t.content}`)
    .join('\n\n');
  const naiveFullText = [
    systemInstruction,
    naiveHistory,
    params.currentCode ? `Full Current Code:\n${params.currentCode}` : '',
    params.latestTestResults.length > 0
      ? `Full Test Output:\n${fullVerboseTestOutput(params.latestTestResults)}`
      : '',
    params.rootCauseStatement ? `Root Cause Diagnosis: ${params.rootCauseStatement}` : '',
    `User Prompt: ${params.newUserPrompt}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  // Build OPTIMIZED payload using active layers
  const threshold = Math.max(2, params.config.l2_turn_threshold || 4);
  let historyBlock = '';
  let needsSummaryUpdate = false;
  let turnsToSummarize: Turn[] = [];

  if (params.config.l2_rolling_summary && params.turns.length > threshold) {
    const keepRecentCount = Math.max(2, Math.floor(threshold / 2));
    const olderTurns = params.turns.slice(0, params.turns.length - keepRecentCount);
    const recentTurns = params.turns.slice(params.turns.length - keepRecentCount);

    const lastOlderIdx = olderTurns[olderTurns.length - 1]?.turn_index ?? 0;
    if (lastOlderIdx > params.summarizedUpToTurn || !params.rollingSummary) {
      needsSummaryUpdate = true;
      turnsToSummarize = olderTurns;
    }

    const summaryText =
      params.rollingSummary ||
      `Earlier ${olderTurns.length} turns explored initial solution attempts and iterative refinements.`;

    historyBlock = [
      `[Rolling Summary of Turns 1-${lastOlderIdx}]: ${summaryText}`,
      ...recentTurns.map((t) => `[Turn ${t.turn_index} ${t.role}]: ${t.content.slice(0, 900)}`),
    ].join('\n\n');
    layersApplied.push('L2:RollingSummary');
  } else {
    historyBlock = params.turns
      .map((t) => `[Turn ${t.turn_index} ${t.role}]: ${t.content}`)
      .join('\n\n');
  }

  // L3 Diff-only code context
  const codeCtx = buildCodeContextL3(
    params.currentCode,
    params.lastSeenCode,
    params.config.l3_diff_only_code
  );
  if (codeCtx.applied) layersApplied.push('L3:DiffOnlyCode');

  // L4 Test output trimming
  let testCtx = '';
  if (params.latestTestResults.length > 0) {
    if (params.config.l4_trim_test_output) {
      testCtx = `Failing Test Summary:\n${trimTestOutputL4(params.latestTestResults)}`;
      layersApplied.push('L4:TrimmedTestOutput');
    } else {
      testCtx = `Full Test Output:\n${fullVerboseTestOutput(params.latestTestResults)}`;
    }
  }

  // L5 Duplicate paste check
  let effectiveUserPrompt = params.newUserPrompt;
  if (params.config.l5_dedup_paste) {
    const dup = detectDuplicatePasteL5(params.newUserPrompt, [
      params.challengeStatement,
      ...params.turns.map((t) => t.content),
    ]);
    if (dup.detected) {
      layersApplied.push('L5:DuplicatePasteDetected');
    }
  }

  const optimizedContentsText = [
    historyBlock,
    codeCtx.snippet,
    testCtx,
    params.rootCauseStatement ? `Candidate Root-Cause Diagnosis: ${params.rootCauseStatement}` : '',
    `Phase: ${params.phase}\nCandidate Request: ${effectiveUserPrompt}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    systemInstruction,
    naiveFullText,
    optimizedContentsText,
    layersApplied,
    needsSummaryUpdate,
    turnsToSummarize,
  };
}

// Pre-send debounced Token Coach analysis (runs fast on client or server)
export function analyzePromptForCoach(params: {
  draft: string;
  budgetRemaining: number;
  challengeStatement: string;
  previousTurnTexts: string[];
  currentCode: string;
}): TokenCoachAnalysis {
  const draft = params.draft.trim();
  const estimated = estimateTokensRough(draft);
  const remaining = Math.max(1, params.budgetRemaining);
  const impactPct = Math.min(100, Math.round((estimated / remaining) * 1000) / 10);

  const detectedWaste: TokenCoachAnalysis['detected_waste'] = [];
  const hints: string[] = [];
  let duplicateSnippet: string | undefined;

  // Check L5 repeated context
  const dup = detectDuplicatePasteL5(draft, [
    params.challengeStatement,
    ...params.previousTurnTexts,
  ]);
  if (dup.detected) {
    duplicateSnippet = dup.duplicateSnippet;
    detectedWaste.push({
      type: 'repeated_context',
      label: 'Repeated Context',
      detail: `Re-pasted ~${dup.savableTokens} tokens already in system/chat history.`,
      savable_tokens: dup.savableTokens,
    });
    hints.push('Strip the repeated problem spec — L1 cache already provides it to the AI.');
  }

  // Check full-file paste
  const codeLines = draft.split('\n').length;
  if (codeLines >= 14 && (draft.includes('function ') || draft.includes('class ') || draft.includes('def '))) {
    const savable = Math.round(estimated * 0.55);
    detectedWaste.push({
      type: 'full_file_paste',
      label: 'Full-File Code Paste',
      detail: `Pasted ${codeLines} lines of code. L3 automatically sends code diffs.`,
      savable_tokens: savable,
    });
    hints.push('Describe only the behavior or lines to change instead of pasting the full file.');
  }

  // Check redundant politeness/filler instructions
  const fillerMatches = draft.match(
    /(please\s+make\s+sure\s+to|could\s+you\s+please|as\s+a\s+senior\s+engineer|step\s+by\s+step\s+in\s+great\s+detail|explain\s+everything\s+thoroughly)/gi
  );
  if (fillerMatches && fillerMatches.length >= 2) {
    detectedWaste.push({
      type: 'redundant_instructions',
      label: 'Redundant Verbosity',
      detail: 'Multiple boilerplate phrases inflate output tokens without improving code accuracy.',
      savable_tokens: Math.max(15, fillerMatches.length * 12),
    });
    hints.push('Replace boilerplate phrasing with direct constraints, edge cases, and expected return values.');
  }

  // Check prompt injection warning
  const inj = detectPromptInjection([{ turn_index: 0, content: draft }]);
  if (inj.detected) {
    detectedWaste.push({
      type: 'prompt_injection',
      label: 'Integrity Warning',
      detail: 'Prompt contains rubric-manipulation phrasing that triggers an evaluator integrity flag.',
      savable_tokens: 0,
    });
  }

  // Constructive coaching hints for short/vague prompts
  const wordCount = draft ? draft.split(/\s+/).length : 0;
  if (wordCount > 0 && wordCount < 14) {
    hints.push('Specify input/output contract, time complexity target, and 1–2 edge cases to avoid costly re-prompts.');
  } else if (wordCount >= 14 && !/(edge|empty|null|zero|boundary|example|=>|->)/i.test(draft)) {
    hints.push('Add explicit edge cases (e.g., empty input, boundary limits) to boost Robustness Replay consistency.');
  }
  if (wordCount >= 14 && !/(test|verify|return|must|assert|o\()/i.test(draft)) {
    hints.push('Include acceptance criteria or complexity bounds (e.g., O(1) lookup, O(n) single pass).');
  }

  return {
    estimated_tokens: estimated,
    budget_remaining: params.budgetRemaining,
    impact_pct: impactPct,
    high_consumption_warning: impactPct > 25,
    detected_waste: detectedWaste,
    hints: hints.slice(0, 3),
    duplicate_snippet: duplicateSnippet,
  };
}
