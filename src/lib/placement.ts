import type { DriveCandidateRow, DriveMetrics, DriveScheduleState, Scorecard } from './types';

export interface ParsedCandidateInput {
  name: string;
  email: string;
  phone: string;
  metadata?: Record<string, string>;
}

export interface CandidateParseResult {
  candidates: ParsedCandidateInput[];
  skipped: Array<{ line: number; raw: string; reason: string }>;
}

export interface DriveScheduleEvaluation {
  state: DriveScheduleState;
  is_active: boolean;
  active_from: string | null;
  active_until: string | null;
  message: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === ',' || ch === '\t' || ch === ';') && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Parses CSV or line-delimited candidate lists:
 * Supports "Name, Email, Phone", "Name, Email", or plain "email@example.com".
 * Skips optional header rows, validates emails, and deduplicates case-insensitively.
 */
export function parseCandidateListInput(rawText: string): CandidateParseResult {
  const lines = rawText.split(/\r?\n/);
  const seenEmails = new Set<string>();
  const candidates: ParsedCandidateInput[] = [];
  const skipped: Array<{ line: number; raw: string; reason: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;

    const cols = splitCsvLine(raw).map((c) => c.trim());
    const joinedLower = cols.join(' ').toLowerCase();

    // Detect and ignore CSV header line
    if (
      i === 0 &&
      (joinedLower.includes('email') || joinedLower.includes('candidate')) &&
      !cols.some((c) => EMAIL_RE.test(c))
    ) {
      continue;
    }

    let name = '';
    let email = '';
    let phone = '';

    if (cols.length === 1 && EMAIL_RE.test(cols[0])) {
      email = cols[0].toLowerCase();
      name = email
        .split('@')[0]
        .replace(/[._-]+/g, ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
    } else {
      const emailIdx = cols.findIndex((c) => EMAIL_RE.test(c));
      if (emailIdx === -1) {
        skipped.push({ line: i + 1, raw, reason: 'Invalid or missing email address' });
        continue;
      }
      email = cols[emailIdx].toLowerCase();
      name =
        emailIdx > 0
          ? cols[0]
          : cols[1] && !/^[+\d()\s-]{7,}$/.test(cols[1])
            ? cols[1]
            : email
                .split('@')[0]
                .replace(/[._-]+/g, ' ')
                .replace(/\b\w/g, (ch) => ch.toUpperCase());

      // Remaining field that looks like a phone number
      const phoneCandidate = cols.find(
        (c, idx) => idx !== emailIdx && c !== name && /^[+\d()\s-]{7,20}$/.test(c)
      );
      phone = phoneCandidate ? phoneCandidate.trim() : '';
    }

    if (!EMAIL_RE.test(email)) {
      skipped.push({ line: i + 1, raw, reason: 'Malformed email address' });
      continue;
    }

    if (seenEmails.has(email)) {
      skipped.push({ line: i + 1, raw, reason: `Duplicate email (${email})` });
      continue;
    }

    seenEmails.add(email);
    candidates.push({
      name: name.trim() || email.split('@')[0],
      email,
      phone,
      metadata: {},
    });
  }

  return { candidates, skipped };
}

/**
 * Parses tabular rows extracted from an uploaded Excel (.xlsx) worksheet.
 * Auto-detects Name, Email, and Phone columns (case-insensitive) and captures
 * any additional columns (e.g., Department, Roll Number, College, Role) as metadata.
 */
export function parseCandidateTableRows(
  rows: Array<Array<string | number | boolean | null | undefined>>
): CandidateParseResult {
  const seenEmails = new Set<string>();
  const candidates: ParsedCandidateInput[] = [];
  const skipped: Array<{ line: number; raw: string; reason: string }> = [];

  if (rows.length === 0) {
    return { candidates, skipped };
  }

  const normalizedRows = rows.map((r) =>
    r.map((cell) => (cell === null || cell === undefined ? '' : String(cell).trim()))
  );

  // Detect optional header row in the first non-empty row
  let headerRowIdx = -1;
  let headers: string[] = [];
  for (let i = 0; i < normalizedRows.length; i++) {
    const row = normalizedRows[i];
    if (row.every((c) => !c)) continue;
    const hasEmailVal = row.some((c) => EMAIL_RE.test(c));
    const joined = row.join(' ').toLowerCase();
    if (
      !hasEmailVal &&
      (joined.includes('email') || joined.includes('name') || joined.includes('candidate'))
    ) {
      headerRowIdx = i;
      headers = row.map((h, idx) => h || `Column ${idx + 1}`);
    }
    break;
  }

  const lowerHeaders = headers.map((h) => h.toLowerCase());
  const headerEmailIdx = lowerHeaders.findIndex((h) => h.includes('email') || h.includes('e-mail') || h === 'mail');
  const headerNameIdx = lowerHeaders.findIndex(
    (h) => h === 'name' || h.includes('full name') || h.includes('candidate') || h.includes('student')
  );
  const headerPhoneIdx = lowerHeaders.findIndex(
    (h) => h.includes('phone') || h.includes('mobile') || h.includes('contact') || h.includes('whatsapp')
  );

  for (let i = headerRowIdx + 1; i < normalizedRows.length; i++) {
    const row = normalizedRows[i];
    if (row.every((c) => !c)) continue;

    let emailIdx =
      headerEmailIdx >= 0 && EMAIL_RE.test(row[headerEmailIdx] || '')
        ? headerEmailIdx
        : row.findIndex((c) => EMAIL_RE.test(c));

    if (emailIdx === -1) {
      skipped.push({
        line: i + 1,
        raw: row.filter(Boolean).join(', '),
        reason: 'Invalid or missing email address',
      });
      continue;
    }

    const email = row[emailIdx].toLowerCase();
    if (seenEmails.has(email)) {
      skipped.push({
        line: i + 1,
        raw: row.filter(Boolean).join(', '),
        reason: `Duplicate email (${email})`,
      });
      continue;
    }

    let nameIdx = -1;
    let name = '';
    if (headerNameIdx >= 0 && headerNameIdx !== emailIdx && row[headerNameIdx]) {
      nameIdx = headerNameIdx;
      name = row[headerNameIdx];
    } else {
      const fallbackIdx = row.findIndex(
        (c, idx) => idx !== emailIdx && Boolean(c) && !/^[+\d()\s-]{7,20}$/.test(c)
      );
      if (fallbackIdx >= 0) {
        nameIdx = fallbackIdx;
        name = row[fallbackIdx];
      } else {
        name = email
          .split('@')[0]
          .replace(/[._-]+/g, ' ')
          .replace(/\b\w/g, (ch) => ch.toUpperCase());
      }
    }

    let phoneIdx = -1;
    let phone = '';
    if (headerPhoneIdx >= 0 && headerPhoneIdx !== emailIdx && row[headerPhoneIdx]) {
      phoneIdx = headerPhoneIdx;
      phone = row[headerPhoneIdx];
    } else {
      const detectedPhoneIdx = row.findIndex(
        (c, idx) => idx !== emailIdx && idx !== nameIdx && /^[+\d()\s-]{7,20}$/.test(c)
      );
      if (detectedPhoneIdx >= 0) {
        phoneIdx = detectedPhoneIdx;
        phone = row[detectedPhoneIdx];
      }
    }

    const metadata: Record<string, string> = {};
    for (let colIdx = 0; colIdx < row.length; colIdx++) {
      if (colIdx === emailIdx || colIdx === nameIdx || colIdx === phoneIdx) continue;
      const val = row[colIdx];
      if (!val) continue;
      const key = headers[colIdx] || `Info ${colIdx + 1}`;
      metadata[key] = val;
    }

    seenEmails.add(email);
    candidates.push({
      name: name.trim() || email.split('@')[0],
      email,
      phone: phone.trim(),
      metadata,
    });
  }

  return { candidates, skipped };
}

/**
 * Evaluates whether a placement drive's access codes are currently active,
 * scheduled for a future time window, or expired.
 */
export function evaluateDriveSchedule(
  activeFrom: string | null | undefined,
  activeUntil: string | null | undefined,
  nowMs: number = Date.now()
): DriveScheduleEvaluation {
  const normFrom = activeFrom && !Number.isNaN(Date.parse(activeFrom)) ? new Date(activeFrom).toISOString() : null;
  const normUntil = activeUntil && !Number.isNaN(Date.parse(activeUntil)) ? new Date(activeUntil).toISOString() : null;

  if (normFrom && nowMs < Date.parse(normFrom)) {
    const formatted = new Date(normFrom).toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    return {
      state: 'scheduled',
      is_active: false,
      active_from: normFrom,
      active_until: normUntil,
      message: `This assessment is scheduled to open on ${formatted}. Your access code will become active then.`,
    };
  }

  if (normUntil && nowMs > Date.parse(normUntil)) {
    const formatted = new Date(normUntil).toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    return {
      state: 'expired',
      is_active: false,
      active_from: normFrom,
      active_until: normUntil,
      message: `This assessment window closed on ${formatted}. Contact the recruiting team if you need an extension.`,
    };
  }

  return {
    state: 'active',
    is_active: true,
    active_from: normFrom,
    active_until: normUntil,
    message: 'Access codes are currently active.',
  };
}

export function formatScheduleWindow(
  activeFrom: string | null | undefined,
  activeUntil: string | null | undefined
): string {
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  const hasFrom = Boolean(activeFrom && !Number.isNaN(Date.parse(activeFrom)));
  const hasUntil = Boolean(activeUntil && !Number.isNaN(Date.parse(activeUntil)));

  if (hasFrom && hasUntil) {
    return `${fmt(activeFrom!)} – ${fmt(activeUntil!)}`;
  }
  if (hasFrom) {
    return `Opens ${fmt(activeFrom!)}`;
  }
  if (hasUntil) {
    return `Active now until ${fmt(activeUntil!)}`;
  }
  return 'Active immediately (no fixed window)';
}

/**
 * Generates an unambiguous uppercase access code like PP-7K9M-2X4Q.
 */
export function generateUniqueAccessCode(
  existingCodes: Set<string>,
  randomFn: () => number = Math.random
): string {
  for (let attempt = 0; attempt < 200; attempt++) {
    let seg1 = '';
    let seg2 = '';
    for (let i = 0; i < 4; i++) {
      seg1 += CODE_ALPHABET[Math.floor(randomFn() * CODE_ALPHABET.length)];
      seg2 += CODE_ALPHABET[Math.floor(randomFn() * CODE_ALPHABET.length)];
    }
    const code = `PP-${seg1}-${seg2}`;
    if (!existingCodes.has(code)) {
      existingCodes.add(code);
      return code;
    }
  }
  throw new Error('Unable to generate unique access code.');
}

/**
 * Randomly assigns challenges to a batch of candidates using a shuffled
 * round-robin bag so problems are genuinely randomized yet evenly distributed.
 */
export function assignRandomChallenges<T>(
  items: T[],
  challengeIds: string[],
  randomFn: () => number = Math.random
): Array<{ item: T; challengeId: string }> {
  if (challengeIds.length === 0) {
    throw new Error('At least one challenge is required for placement drive assignment.');
  }

  let bag: string[] = [];
  const nextFromBag = (): string => {
    if (bag.length === 0) {
      bag = [...challengeIds];
      // Fisher-Yates shuffle
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(randomFn() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    return bag.pop()!;
  };

  return items.map((item) => ({
    item,
    challengeId: nextFromBag(),
  }));
}

/**
 * Aggregates placement drive dashboard metrics for evaluators and admins.
 */
export function computeDriveMetrics(rows: DriveCandidateRow[]): DriveMetrics {
  const total = rows.length;
  const invited = rows.filter(
    (r) => r.status === 'invited' || r.status === 'started' || r.status === 'completed'
  ).length;
  const started = rows.filter((r) => r.status === 'started' || r.status === 'completed').length;
  const completedRows = rows.filter((r) => r.status === 'completed');
  const completed = completedRows.length;

  const scored = completedRows.filter((r) => typeof r.total_score === 'number');
  const avgScore =
    scored.length > 0
      ? Number(
          (
            scored.reduce((acc, r) => acc + (r.total_score ?? 0), 0) / scored.length
          ).toFixed(1)
        )
      : null;

  const withEff = completedRows.filter((r) => typeof r.efficiency_index === 'number');
  const avgEff =
    withEff.length > 0
      ? Number(
          (
            withEff.reduce((acc, r) => acc + (r.efficiency_index ?? 0), 0) / withEff.length
          ).toFixed(1)
        )
      : null;

  const flagged = rows.filter(
    (r) =>
      r.integrity_flag ||
      r.integrity_risk_level === 'Elevated' ||
      r.integrity_risk_level === 'Review Recommended'
  ).length;

  const distMap = new Map<string, { challenge_id: string; title: string; count: number }>();
  for (const r of rows) {
    const existing = distMap.get(r.assigned_challenge_id);
    if (existing) {
      existing.count += 1;
    } else {
      distMap.set(r.assigned_challenge_id, {
        challenge_id: r.assigned_challenge_id,
        title: r.assigned_challenge_title,
        count: 1,
      });
    }
  }

  return {
    total_candidates: total,
    invited_count: invited,
    started_count: started,
    completed_count: completed,
    completion_rate_pct: total > 0 ? Math.round((completed / total) * 100) : 0,
    avg_total_score: avgScore,
    avg_efficiency_index: avgEff,
    flagged_integrity_count: flagged,
    challenge_distribution: Array.from(distMap.values()),
  };
}

/**
 * Strips evaluator-only decision intelligence (Efficiency Index, Cohort Percentile,
 * Integrity Risk Signals, Archetype, Judge Disagreement flags) before returning
 * a scorecard to a Candidate role user.
 */
export function sanitizeScorecardForCandidate(scorecard: Scorecard): Scorecard {
  return {
    ...scorecard,
    efficiency_index: null,
    efficiency_unavailable_reason: 'Restricted to evaluators and administrators.',
    cohort_percentile: null,
    total_naive_tokens: 0,
    total_optimized_tokens: 0,
    token_savings_pct: 0,
    archetype: 'Precise Engineer',
    archetype_signals: [],
    prompt_quality: {
      ...scorecard.prompt_quality,
      has_disagreement: false,
      dimensions: scorecard.prompt_quality.dimensions.map((d) => ({
        ...d,
        judge_disagreement: false,
      })),
    },
    integrity_flag: false,
    integrity_risk_level: 'Low',
    integrity_signals: [],
    code_similarity_pct: 0,
  };
}
