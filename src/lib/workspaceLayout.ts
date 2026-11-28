export type ColumnWidths = [number, number, number];

export const DEFAULT_COLUMN_WIDTHS: ColumnWidths = [31, 38, 31];
export const MIN_COLUMN_PCT = 20;
export const MAX_COLUMN_PCT = 58;

/**
 * Pure resize math for a 3-column split workspace.
 * handleIndex = 0 drags the boundary between column 0 (left) and column 1 (center).
 * handleIndex = 1 drags the boundary between column 1 (center) and column 2 (right).
 * Always preserves sum === 100 and respects [minPct, maxPct] bounds for every column.
 */
export function computeResizedColumnWidths(
  widths: ColumnWidths,
  handleIndex: 0 | 1,
  deltaPct: number,
  minPct: number = MIN_COLUMN_PCT,
  maxPct: number = MAX_COLUMN_PCT
): ColumnWidths {
  if (!Number.isFinite(deltaPct) || deltaPct === 0) {
    return [widths[0], widths[1], widths[2]];
  }

  const next: ColumnWidths = [widths[0], widths[1], widths[2]];
  const leftIdx = handleIndex;
  const rightIdx = handleIndex + 1;
  const pairTotal = widths[leftIdx] + widths[rightIdx];

  const minAllowedLeft = Math.max(minPct, pairTotal - maxPct);
  const maxAllowedLeft = Math.min(maxPct, pairTotal - minPct);

  const clampedLeft = Math.min(
    maxAllowedLeft,
    Math.max(minAllowedLeft, widths[leftIdx] + deltaPct)
  );
  const roundedLeft = Math.round(clampedLeft * 100) / 100;
  const roundedRight = Math.round((pairTotal - roundedLeft) * 100) / 100;

  next[leftIdx] = roundedLeft;
  next[rightIdx] = roundedRight;

  // Normalize tiny floating-point rounding drift onto the untouched column
  const sum = next[0] + next[1] + next[2];
  if (Math.abs(sum - 100) > 0.001) {
    next[rightIdx] = Math.round((next[rightIdx] + (100 - sum)) * 100) / 100;
  }

  return next;
}

export interface ParsedChallengeStatement {
  overview: string;
  rules: string[];
  constraints: string[];
}

/**
 * Deterministically separates a challenge statement into clean structured blocks
 * (Overview, Rules/Requirements, and Constraints) so the left workspace column
 * renders well-organized, visually distinct containers instead of a raw text wall.
 */
export function parseChallengeStatement(statement: string): ParsedChallengeStatement {
  const normalized = statement.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return { overview: '', rules: [], constraints: [] };
  }

  const lines = normalized.split('\n');
  const overviewLines: string[] = [];
  const rules: string[] = [];
  const constraints: string[] = [];

  type Section = 'overview' | 'rules' | 'constraints';
  let section: Section = 'overview';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^(rules|requirements|specification|behavior)\s*:?\s*$/i.test(trimmed)) {
      section = 'rules';
      continue;
    }
    if (/^(constraints|limits|complexity|notes)\s*:?\s*$/i.test(trimmed)) {
      section = 'constraints';
      continue;
    }

    if (section === 'overview') {
      // If a numbered list starts before an explicit "Rules:" header, treat as rules
      if (/^\d+\.\s+/.test(trimmed)) {
        section = 'rules';
        rules.push(trimmed.replace(/^\d+\.\s+/, ''));
      } else {
        overviewLines.push(trimmed);
      }
    } else if (section === 'rules') {
      const cleaned = trimmed.replace(/^(\d+\.\s+|[-*•]\s+)/, '');
      // Attach sub-bullets cleanly to the previous numbered rule when indented
      if (/^\s+[-*•]\s+/.test(rawLine) && rules.length > 0) {
        rules[rules.length - 1] = `${rules[rules.length - 1]}\n• ${cleaned}`;
      } else {
        rules.push(cleaned);
      }
    } else {
      const cleaned = trimmed.replace(/^(\d+\.\s+|[-*•]\s+)/, '');
      constraints.push(cleaned);
    }
  }

  return {
    overview: overviewLines.join(' '),
    rules,
    constraints,
  };
}
