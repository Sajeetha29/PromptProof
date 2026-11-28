import ExcelJS from 'exceljs';
import { db } from './db';
import type { Scorecard } from '../src/lib/types';

/**
 * @param sessionIds sessions the caller may see (org-scoped); null = all sessions (platform admin).
 */
export async function generateCohortExcelBuffer(sessionIds: string[] | null = null): Promise<Buffer> {
  const allowed = sessionIds ? new Set(sessionIds) : null;
  const visible = (id: unknown) => !allowed || allowed.has(String(id));
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'PromptProof Assessment Platform';
  workbook.created = new Date();

  const headerStyle = (row: ExcelJS.Row) => {
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    row.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    row.alignment = { vertical: 'middle', horizontal: 'left' };
    row.height = 24;
  };

  // 1. Summary Sheet
  const summarySheet = workbook.addWorksheet('Summary');
  summarySheet.columns = [
    { header: 'Session ID', key: 'session_id', width: 22 },
    { header: 'Candidate', key: 'candidate_name', width: 20 },
    { header: 'Challenge', key: 'challenge_title', width: 30 },
    { header: 'Rubric Version', key: 'rubric_version', width: 14 },
    { header: 'Total Score (/100)', key: 'total_score', width: 18 },
    { header: 'Prompt Quality (/40)', key: 'pq', width: 18 },
    { header: 'Improvement (/10)', key: 'pi', width: 16 },
    { header: 'Tests + Replay (/30)', key: 'tc', width: 18 },
    { header: 'Debug (/20)', key: 'db', width: 14 },
    { header: 'Efficiency Index', key: 'eff', width: 16 },
    { header: 'Cohort Percentile', key: 'pct', width: 16 },
    { header: 'Billable Tokens', key: 'billable', width: 16 },
    { header: 'Naive Tokens', key: 'naive', width: 16 },
    { header: 'Token Savings %', key: 'savings', width: 16 },
    { header: 'Archetype', key: 'archetype', width: 20 },
    { header: 'Integrity Risk', key: 'integrity', width: 20 },
    { header: 'Override Applied', key: 'override', width: 24 },
  ];
  headerStyle(summarySheet.getRow(1));

  // 2. Rubric Breakdown Sheet (with evidence quotes)
  const rubricSheet = workbook.addWorksheet('Rubric Breakdown');
  rubricSheet.columns = [
    { header: 'Candidate', key: 'candidate_name', width: 20 },
    { header: 'Challenge', key: 'challenge_title', width: 26 },
    { header: 'Dimension', key: 'dimension', width: 28 },
    { header: 'Deterministic (0-4)', key: 'det', width: 18 },
    { header: 'LLM Median (0-4)', key: 'llm', width: 18 },
    { header: 'Total (0-8)', key: 'total', width: 14 },
    { header: 'Judge Disagreement', key: 'disagreement', width: 18 },
    { header: 'Turn #', key: 'turn', width: 10 },
    { header: 'Evidence Quote', key: 'quote', width: 48 },
    { header: 'Rationale', key: 'rationale', width: 44 },
  ];
  headerStyle(rubricSheet.getRow(1));

  const scoreRows = db
    .prepare(
      `SELECT s.session_id, s.breakdown_json, s.override_json
       FROM scores s
       ORDER BY s.total_score DESC`
    )
    .all() as Array<{ session_id: string; breakdown_json: string; override_json: string | null }>;

  for (const sr of scoreRows) {
    if (!visible(sr.session_id)) continue;
    const sc = JSON.parse(sr.breakdown_json) as Scorecard;
    const ov = sr.override_json ? JSON.parse(sr.override_json) : sc.override;

    summarySheet.addRow({
      session_id: sc.session_id,
      candidate_name: sc.candidate_name,
      challenge_title: sc.challenge_title,
      rubric_version: sc.rubric_version,
      total_score: ov ? ov.override_total : sc.total_score,
      pq: sc.prompt_quality.total,
      pi: sc.prompt_improvement.total,
      tc: sc.test_cases.total,
      db: sc.debug_cases.total,
      eff: sc.efficiency_index ?? 'n/a',
      pct: sc.cohort_percentile !== null ? `${sc.cohort_percentile}%` : 'n/a',
      billable: sc.total_billable_tokens,
      naive: sc.total_naive_tokens,
      savings: `${sc.token_savings_pct}%`,
      archetype: sc.archetype,
      integrity: sc.integrity_risk_level,
      override: ov ? `${ov.override_total} (${ov.reason})` : 'None',
    });

    for (const dim of sc.prompt_quality.dimensions) {
      rubricSheet.addRow({
        candidate_name: sc.candidate_name,
        challenge_title: sc.challenge_title,
        dimension: dim.label,
        det: dim.deterministic_score,
        llm: dim.llm_score,
        total: dim.total,
        disagreement: dim.judge_disagreement ? 'YES (spread > 1)' : 'No',
        turn: dim.turn_index ?? 'n/a',
        quote: dim.evidence_quote,
        rationale: dim.rationale,
      });
    }
  }

  // 3. Token Analytics Sheet
  const tokenSheet = workbook.addWorksheet('Token Analytics');
  tokenSheet.columns = [
    { header: 'Session ID', key: 'session_id', width: 22 },
    { header: 'Candidate', key: 'candidate_name', width: 20 },
    { header: 'Operation', key: 'operation', width: 16 },
    { header: 'Model', key: 'model', width: 22 },
    { header: 'Input Tokens', key: 'tokens_in', width: 14 },
    { header: 'Output Tokens', key: 'tokens_out', width: 14 },
    { header: 'Cache Read', key: 'cache_read', width: 14 },
    { header: 'Cache Write', key: 'cache_write', width: 14 },
    { header: 'Billable Tokens', key: 'billable', width: 16 },
    { header: 'Naive Baseline', key: 'naive', width: 16 },
    { header: 'Saved Tokens', key: 'saved', width: 14 },
    { header: 'Timestamp', key: 'created_at', width: 24 },
  ];
  headerStyle(tokenSheet.getRow(1));

  const ledgerRows = db
    .prepare(
      `SELECT tl.*, sess.candidate_name
       FROM token_ledger tl
       JOIN sessions sess ON sess.id = tl.session_id
       ORDER BY tl.created_at ASC`
    )
    .all() as Array<Record<string, unknown>>;

  for (const l of ledgerRows) {
    if (!visible(l.session_id)) continue;
    const naive = Number(l.naive_tokens || 0);
    const opt = Number(l.optimized_tokens || l.billable_tokens || 0);
    tokenSheet.addRow({
      session_id: String(l.session_id),
      candidate_name: String(l.candidate_name),
      operation: String(l.operation),
      model: String(l.model),
      tokens_in: Number(l.tokens_in),
      tokens_out: Number(l.tokens_out),
      cache_read: Number(l.cache_read),
      cache_write: Number(l.cache_write),
      billable: Number(l.billable_tokens),
      naive,
      saved: Math.max(0, naive - opt),
      created_at: String(l.created_at),
    });
  }

  // 4. Integrity Log Sheet
  const integritySheet = workbook.addWorksheet('Integrity Log');
  integritySheet.columns = [
    { header: 'Session ID', key: 'session_id', width: 22 },
    { header: 'Candidate', key: 'candidate_name', width: 20 },
    { header: 'Event Type', key: 'event_type', width: 18 },
    { header: 'Severity', key: 'severity', width: 12 },
    { header: 'Evidence Details (For Evaluator Review)', key: 'details', width: 52 },
    { header: 'Timestamp', key: 'created_at', width: 24 },
  ];
  headerStyle(integritySheet.getRow(1));

  const intRows = db
    .prepare(
      `SELECT ie.*, sess.candidate_name
       FROM integrity_events ie
       JOIN sessions sess ON sess.id = ie.session_id
       ORDER BY ie.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  for (const ev of intRows) {
    if (!visible(ev.session_id)) continue;
    integritySheet.addRow({
      session_id: String(ev.session_id),
      candidate_name: String(ev.candidate_name),
      event_type: String(ev.event_type),
      severity: String(ev.severity),
      details: String(ev.details),
      created_at: String(ev.created_at),
    });
  }

  // 5. Prompt History Sheet
  const promptSheet = workbook.addWorksheet('Prompt History');
  promptSheet.columns = [
    { header: 'Session ID', key: 'session_id', width: 22 },
    { header: 'Candidate', key: 'candidate_name', width: 20 },
    { header: 'Turn #', key: 'turn_index', width: 10 },
    { header: 'Role', key: 'role', width: 12 },
    { header: 'Phase', key: 'phase', width: 12 },
    { header: 'Prompt / Response Excerpt', key: 'content', width: 65 },
    { header: 'Layers Applied', key: 'layers', width: 32 },
    { header: 'Billable Tokens', key: 'billable', width: 16 },
  ];
  headerStyle(promptSheet.getRow(1));

  const turnRows = db
    .prepare(
      `SELECT t.*, sess.candidate_name
       FROM turns t
       JOIN sessions sess ON sess.id = t.session_id
       ORDER BY t.session_id, t.turn_index ASC`
    )
    .all() as Array<Record<string, unknown>>;

  for (const t of turnRows) {
    if (!visible(t.session_id)) continue;
    promptSheet.addRow({
      session_id: String(t.session_id),
      candidate_name: String(t.candidate_name),
      turn_index: Number(t.turn_index),
      role: String(t.role),
      phase: String(t.phase),
      content: String(t.content).slice(0, 600),
      layers: String(t.layers_applied_json),
      billable: Number(t.billable_tokens),
    });
  }

  const arrayBuf = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}

function extractExcelCellValue(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val).trim();
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === 'object') {
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
    if ('hyperlink' in val && typeof val.hyperlink === 'string') {
      return val.hyperlink.replace(/^mailto:/i, '').trim();
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text || '').join('').trim();
    }
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
  }
  return String(val).trim();
}

export async function parseCandidateExcelBuffer(buffer: Buffer) {
  const { parseCandidateTableRows } = await import('../src/lib/placement');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) {
    return { candidates: [], skipped: [{ line: 1, raw: '', reason: 'Excel workbook has no worksheets.' }] };
  }

  const rows: string[][] = [];
  const maxCols = Math.max(sheet.columnCount || 0, 1);
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const arr: string[] = [];
    for (let col = 1; col <= maxCols; col++) {
      arr.push(extractExcelCellValue(row.getCell(col).value));
    }
    rows.push(arr);
  });

  return parseCandidateTableRows(rows);
}

export async function generateCandidateTemplateExcelBuffer(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'PromptProof Assessment Platform';
  const sheet = workbook.addWorksheet('Candidates');

  sheet.columns = [
    { header: 'Name', key: 'name', width: 24 },
    { header: 'Email', key: 'email', width: 30 },
    { header: 'Phone', key: 'phone', width: 18 },
    { header: 'Department', key: 'department', width: 20 },
    { header: 'Roll Number', key: 'roll', width: 16 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F172A' },
  };
  headerRow.height = 24;

  sheet.addRow({
    name: 'Riya Deshmukh',
    email: 'riya.deshmukh@campus.edu',
    phone: '+15550104401',
    department: 'Computer Science',
    roll: 'CS2027-014',
  });
  sheet.addRow({
    name: 'Kabir Malhotra',
    email: 'kabir.m@campus.edu',
    phone: '+15550104402',
    department: 'Data Science',
    roll: 'DS2027-028',
  });
  sheet.addRow({
    name: 'Neha Kulkarni',
    email: 'neha.kulkarni@campus.edu',
    phone: '+15550104403',
    department: 'Electrical Eng',
    roll: 'EE2027-009',
  });

  const arrayBuf = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}
