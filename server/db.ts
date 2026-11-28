import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type DbStorageMode = 'local-file' | 'os-tmp' | 'in-memory';

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

function applyPragmas(instance: Database.Database): void {
  instance.pragma('journal_mode = WAL');
  instance.pragma('synchronous = NORMAL');
  instance.pragma('busy_timeout = 5000');
  instance.pragma('foreign_keys = ON');
}

function openDatabase(): {
  instance: Database.Database;
  location: string;
  mode: DbStorageMode;
} {
  const preferredPath = path.resolve(
    process.env.DATABASE_PATH || path.resolve(process.cwd(), 'data/promptproof.db')
  );

  // In production we never silently fall back to a throwaway location: losing
  // candidate submissions because a volume was not mounted is worse than failing fast.
  if (IS_PRODUCTION) {
    const dir = path.dirname(preferredPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const instance = new Database(preferredPath);
    applyPragmas(instance);
    return { instance, location: preferredPath, mode: 'local-file' };
  }

  const tmpFallbackPath = path.join(os.tmpdir(), 'promptproof-dev.db');
  const candidates: Array<{ filePath: string; mode: DbStorageMode }> = [
    { filePath: preferredPath, mode: 'local-file' },
    { filePath: tmpFallbackPath, mode: 'os-tmp' },
  ];

  for (const candidate of candidates) {
    try {
      const dir = path.dirname(candidate.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const instance = new Database(candidate.filePath);
      applyPragmas(instance);
      return { instance, location: candidate.filePath, mode: candidate.mode };
    } catch {
      // Try next fallback storage location (development only)
    }
  }

  const instance = new Database(':memory:');
  instance.pragma('foreign_keys = ON');
  return { instance, location: ':memory:', mode: 'in-memory' };
}

const openedDb = openDatabase();
export const db = openedDb.instance;
export const dbLocation = openedDb.location;
export const dbStorageMode = openedDb.mode;

// Child-to-parent deletion order matching schema foreign keys
export const TEMP_DB_TABLES = [
  'webhook_events',
  'email_outbox',
  'drive_invites',
  'placement_drives',
  'token_ledger',
  'integrity_events',
  'scores',
  'executions',
  'code_versions',
  'turns',
  'sessions',
  'bug_mutations',
  'test_cases',
  'challenges',
  'calibration_prompts',
  'audit_log',
  'rubric_versions',
  'users',
  'organizations',
] as const;

export type TempDbTableName = (typeof TEMP_DB_TABLES)[number];

export interface TemporaryDbStatus {
  engine: string;
  storage_mode: DbStorageMode;
  path: string;
  journal_mode: string;
  tables: Record<TempDbTableName, number>;
  total_rows: number;
}

export function getTemporaryDbStatus(): TemporaryDbStatus {
  const tables = {} as Record<TempDbTableName, number>;
  let totalRows = 0;

  for (const table of TEMP_DB_TABLES) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as
      | { count: number }
      | undefined;
    const count = row?.count ?? 0;
    tables[table] = count;
    totalRows += count;
  }

  return {
    engine: 'SQLite',
    storage_mode: dbStorageMode,
    path: dbLocation,
    journal_mode: dbStorageMode === 'in-memory' ? 'MEMORY' : 'WAL',
    tables,
    total_rows: totalRows,
  };
}

export function clearAllTables(): void {
  const wipeTx = db.transaction(() => {
    for (const table of TEMP_DB_TABLES) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
  });
  wipeTx();
}

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'candidate', 'evaluator')),
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rubric_versions (
      version TEXT PRIMARY KEY,
      weights_json TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS challenges (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      difficulty TEXT NOT NULL,
      statement TEXT NOT NULL,
      function_signature_js TEXT NOT NULL,
      function_signature_py TEXT NOT NULL,
      starter_code_js TEXT NOT NULL,
      starter_code_py TEXT NOT NULL,
      reference_solution_js TEXT NOT NULL,
      reference_solution_py TEXT NOT NULL,
      languages_json TEXT NOT NULL,
      time_limit_minutes INTEGER NOT NULL DEFAULT 30,
      token_budget INTEGER NOT NULL DEFAULT 12000,
      hard_token_stop INTEGER NOT NULL DEFAULT 0,
      allow_debug_manual_edit INTEGER NOT NULL DEFAULT 1,
      optimization_config_json TEXT NOT NULL,
      rubric_version TEXT NOT NULL DEFAULT 'v1.2.0',
      rubric_weights_json TEXT NOT NULL,
      gold_path_turns INTEGER NOT NULL DEFAULT 3,
      gold_path_tokens INTEGER NOT NULL DEFAULT 3100,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS test_cases (
      id TEXT PRIMARY KEY,
      challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      input TEXT NOT NULL,
      expected_output TEXT NOT NULL,
      is_hidden INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS bug_mutations (
      id TEXT PRIMARY KEY,
      challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
      operator TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      search_pattern TEXT NOT NULL,
      replace_pattern TEXT NOT NULL,
      root_cause_keywords_json TEXT NOT NULL,
      validated INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
      candidate_id TEXT NOT NULL,
      candidate_name TEXT NOT NULL,
      persona_key TEXT,
      language TEXT NOT NULL DEFAULT 'javascript',
      phase TEXT NOT NULL DEFAULT 'generate',
      status TEXT NOT NULL DEFAULT 'active',
      seed INTEGER NOT NULL,
      deadline_at TEXT NOT NULL,
      current_code TEXT NOT NULL DEFAULT '',
      last_seen_code TEXT NOT NULL DEFAULT '',
      rolling_summary TEXT NOT NULL DEFAULT '',
      summarized_up_to_turn INTEGER NOT NULL DEFAULT 0,
      injected_mutation_json TEXT,
      pre_debug_code TEXT NOT NULL DEFAULT '',
      root_cause_statement TEXT NOT NULL DEFAULT '',
      root_cause_submitted_at TEXT,
      resumed_count INTEGER NOT NULL DEFAULT 0,
      last_autosaved_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS turns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      turn_index INTEGER NOT NULL,
      role TEXT NOT NULL,
      phase TEXT NOT NULL,
      content TEXT NOT NULL,
      code_extracted TEXT,
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      cache_read INTEGER NOT NULL DEFAULT 0,
      cache_write INTEGER NOT NULL DEFAULT 0,
      billable_tokens INTEGER NOT NULL DEFAULT 0,
      naive_tokens INTEGER NOT NULL DEFAULT 0,
      optimized_tokens INTEGER NOT NULL DEFAULT 0,
      model TEXT NOT NULL DEFAULT '',
      fallback_used INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      layers_applied_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS code_versions (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      version_num INTEGER NOT NULL,
      phase TEXT NOT NULL,
      code TEXT NOT NULL,
      diff TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL,
      turn_id TEXT,
      public_passed INTEGER NOT NULL DEFAULT 0,
      public_total INTEGER NOT NULL DEFAULT 0,
      hidden_passed INTEGER NOT NULL DEFAULT 0,
      hidden_total INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS executions (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      phase TEXT NOT NULL,
      language TEXT NOT NULL,
      public_passed INTEGER NOT NULL DEFAULT 0,
      public_total INTEGER NOT NULL DEFAULT 0,
      hidden_passed INTEGER NOT NULL DEFAULT 0,
      hidden_total INTEGER NOT NULL DEFAULT 0,
      results_json TEXT NOT NULL,
      console_output TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scores (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      rubric_version TEXT NOT NULL,
      total_score REAL NOT NULL,
      computed_total_score REAL NOT NULL,
      efficiency_index REAL,
      breakdown_json TEXT NOT NULL,
      override_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS integrity_events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      details TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS token_ledger (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      turn_id TEXT,
      operation TEXT NOT NULL,
      model TEXT NOT NULL,
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      cache_read INTEGER NOT NULL DEFAULT 0,
      cache_write INTEGER NOT NULL DEFAULT 0,
      billable_tokens INTEGER NOT NULL DEFAULT 0,
      naive_tokens INTEGER NOT NULL DEFAULT 0,
      optimized_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_id TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calibration_prompts (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      challenge_title TEXT NOT NULL,
      prompt_text TEXT NOT NULL,
      human_scores_json TEXT NOT NULL,
      human_total REAL NOT NULL,
      judge_scores_json TEXT NOT NULL,
      judge_total REAL NOT NULL,
      notes TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      domain TEXT NOT NULL DEFAULT '',
      org_code TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS placement_drives (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      challenge_ids_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS drive_invites (
      id TEXT PRIMARY KEY,
      drive_id TEXT NOT NULL REFERENCES placement_drives(id) ON DELETE CASCADE,
      candidate_name TEXT NOT NULL,
      candidate_email TEXT NOT NULL,
      candidate_phone TEXT NOT NULL DEFAULT '',
      assigned_challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
      access_code TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
      email_sent_at TEXT,
      sms_sent_at TEXT,
      email_delivery_status TEXT NOT NULL DEFAULT 'not_sent',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_outbox (
      id TEXT PRIMARY KEY,
      drive_id TEXT,
      invite_id TEXT,
      recipient_email TEXT NOT NULL,
      recipient_phone TEXT NOT NULL DEFAULT '',
      channel TEXT NOT NULL,
      subject TEXT NOT NULL,
      body_text TEXT NOT NULL,
      qr_data_url TEXT NOT NULL DEFAULT '',
      delivery_status TEXT NOT NULL,
      provider_message_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      event_type TEXT NOT NULL,
      received_at TEXT NOT NULL
    );
  `);

  const addColumnIfMissing = (table: string, column: string, ddl: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    }
  };

  addColumnIfMissing('users', 'is_platform_admin', 'is_platform_admin INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('challenges', 'org_id', 'org_id TEXT');
  addColumnIfMissing('audit_log', 'org_id', 'org_id TEXT');
  addColumnIfMissing('email_outbox', 'updated_at', 'updated_at TEXT');
  addColumnIfMissing('email_outbox', 'kind', `kind TEXT NOT NULL DEFAULT 'status'`);
  addColumnIfMissing('email_outbox', 'error_detail', `error_detail TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing('calibration_prompts', 'judge_evaluated_at', 'judge_evaluated_at TEXT');

  // Safe idempotent column migrations for existing temporary SQLite files
  const userCols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'org_id')) {
    db.exec(`ALTER TABLE users ADD COLUMN org_id TEXT`);
  }

  const sessionCols = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>;
  if (!sessionCols.some((c) => c.name === 'drive_invite_id')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN drive_invite_id TEXT`);
  }

  const turnCols = db.prepare(`PRAGMA table_info(turns)`).all() as Array<{ name: string }>;
  if (!turnCols.some((c) => c.name === 'prompt_score_json')) {
    db.exec(`ALTER TABLE turns ADD COLUMN prompt_score_json TEXT`);
  }

  const driveCols = db.prepare(`PRAGMA table_info(placement_drives)`).all() as Array<{ name: string }>;
  if (!driveCols.some((c) => c.name === 'active_from')) {
    db.exec(`ALTER TABLE placement_drives ADD COLUMN active_from TEXT`);
  }
  if (!driveCols.some((c) => c.name === 'active_until')) {
    db.exec(`ALTER TABLE placement_drives ADD COLUMN active_until TEXT`);
  }

  const inviteCols = db.prepare(`PRAGMA table_info(drive_invites)`).all() as Array<{ name: string }>;
  if (!inviteCols.some((c) => c.name === 'candidate_meta_json')) {
    db.exec(`ALTER TABLE drive_invites ADD COLUMN candidate_meta_json TEXT NOT NULL DEFAULT '{}'`);
  }

  // Query-path indexes (idempotent)
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_turns_session ON turns(session_id, turn_index);
    CREATE INDEX IF NOT EXISTS idx_versions_session ON code_versions(session_id, version_num);
    CREATE INDEX IF NOT EXISTS idx_exec_session ON executions(session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_integrity_session ON integrity_events(session_id);
    CREATE INDEX IF NOT EXISTS idx_ledger_session ON token_ledger(session_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_candidate ON sessions(candidate_id);
    CREATE INDEX IF NOT EXISTS idx_invites_drive ON drive_invites(drive_id);
    CREATE INDEX IF NOT EXISTS idx_invites_session ON drive_invites(session_id);
    CREATE INDEX IF NOT EXISTS idx_invites_email ON drive_invites(candidate_email);
    CREATE INDEX IF NOT EXISTS idx_drives_org ON placement_drives(org_id);
    CREATE INDEX IF NOT EXISTS idx_outbox_drive ON email_outbox(drive_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_outbox_provider_id ON email_outbox(provider_message_id);
    CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_log(org_id, created_at);
  `);
}
