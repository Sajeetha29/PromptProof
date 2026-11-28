import { useEffect, useState } from 'react';
import { Minimize2, Scissors, AlertCircle, Check } from 'lucide-react';
import { analyzePromptForCoach, detectDuplicatePasteL5 } from '../lib/optimizer';
import type { TokenCoachAnalysis } from '../lib/types';

interface TokenCoachPanelProps {
  sessionId: string;
  draft: string;
  budgetRemaining: number;
  challengeStatement: string;
  previousTurnTexts: string[];
  currentCode: string;
  onReplaceDraft: (nextDraft: string) => void;
  apiFetch: <T = unknown>(url: string, init?: RequestInit) => Promise<T>;
}

interface CompressionPreview {
  compressed: string;
  before_tokens: number;
  after_tokens: number;
  diff: string;
  model: string;
}

export function TokenCoachPanel({
  sessionId,
  draft,
  budgetRemaining,
  challengeStatement,
  previousTurnTexts,
  currentCode,
  onReplaceDraft,
  apiFetch,
}: TokenCoachPanelProps) {
  const [analysis, setAnalysis] = useState<TokenCoachAnalysis | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [compression, setCompression] = useState<CompressionPreview | null>(null);
  const [compressError, setCompressError] = useState<string | null>(null);

  // Debounced pre-send analysis as candidate types
  useEffect(() => {
    setCompression(null);
    setCompressError(null);
    if (!draft.trim()) {
      setAnalysis(null);
      return;
    }
    const timer = setTimeout(() => {
      const res = analyzePromptForCoach({
        draft,
        budgetRemaining,
        challengeStatement,
        previousTurnTexts,
        currentCode,
      });
      setAnalysis(res);
    }, 240);
    return () => clearTimeout(timer);
  }, [draft, budgetRemaining, challengeStatement, previousTurnTexts, currentCode]);

  if (!analysis) return null;

  const wordCount = draft.trim().split(/\s+/).filter(Boolean).length;
  const shouldShowCoach =
    Boolean(analysis.duplicate_snippet) ||
    analysis.high_consumption_warning ||
    analysis.detected_waste.length > 0 ||
    wordCount >= 65 ||
    Boolean(compression);

  if (!shouldShowCoach) return null;

  const handleStripDuplicate = () => {
    const res = detectDuplicatePasteL5(draft, [challengeStatement, ...previousTurnTexts]);
    if (res.detected) {
      onReplaceDraft(res.cleanedPrompt);
    }
  };

  const handleCompress = async () => {
    setCompressing(true);
    setCompressError(null);
    try {
      const res = await apiFetch<CompressionPreview>(`/api/sessions/${sessionId}/compress-prompt`, {
        method: 'POST',
        body: JSON.stringify({ draft }),
      });
      setCompression(res);
    } catch (err) {
      setCompressError(err instanceof Error ? err.message : 'Compression unavailable');
    } finally {
      setCompressing(false);
    }
  };

  return (
    <div
      data-testid="token-coach-panel"
      className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/90 px-4 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-slate-600 dark:text-slate-400 min-w-0">
          <AlertCircle
            className={`h-3.5 w-3.5 shrink-0 ${
              analysis.high_consumption_warning
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-indigo-600 dark:text-indigo-400'
            }`}
          />
          <span className="truncate">
            {analysis.detected_waste[0]
              ? `${analysis.detected_waste[0].label}: ${analysis.detected_waste[0].detail}`
              : analysis.hints[0] || `Draft ~${analysis.estimated_tokens} tokens (${analysis.impact_pct}% of remaining budget)`}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {analysis.duplicate_snippet && (
            <button
              type="button"
              onClick={handleStripDuplicate}
              className="inline-flex items-center gap-1 rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 px-2 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/60 whitespace-nowrap"
            >
              <Scissors className="h-3 w-3" />
              Strip duplicate
            </button>
          )}
          <button
            type="button"
            disabled={compressing || draft.trim().length < 20}
            onClick={handleCompress}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
          >
            <Minimize2 className="h-3 w-3" />
            {compressing ? 'Compressing...' : 'Compress'}
          </button>
        </div>
      </div>

      {compressError && (
        <p className="mt-1 text-red-600 dark:text-red-400">{compressError}</p>
      )}

      {/* One-Click Compression Diff Preview */}
      {compression && (
        <div className="mt-2.5 rounded-md border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-950 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xs tabular-nums text-indigo-700 dark:text-indigo-300 font-medium">
              {compression.before_tokens} &rarr; {compression.after_tokens} tokens (
              {compression.before_tokens > 0
                ? Math.max(
                    0,
                    Math.round(
                      ((compression.before_tokens - compression.after_tokens) /
                        compression.before_tokens) *
                        100
                    )
                  )
                : 0}
              % saved)
            </span>
            <button
              type="button"
              onClick={() => {
                onReplaceDraft(compression.compressed);
                setCompression(null);
              }}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
            >
              <Check className="h-3 w-3" />
              Apply compressed
            </button>
          </div>
          <pre className="max-h-28 overflow-auto rounded bg-slate-50 dark:bg-slate-900 p-2 font-mono text-[11px] leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
            {compression.compressed}
          </pre>
        </div>
      )}
    </div>
  );
}
