import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import { Server as SocketIOServer } from 'socket.io';

import { clearAllTables, db, dbLocation, getTemporaryDbStatus, initSchema } from './server/db';
import { bootstrapPlatformAdmin, demoSeedEnabled, getChallengeById, seedDatabaseIdempotent } from './server/seed';
import {
  bindRealtime,
  emitAuditChanged,
  emitCohortChanged,
  emitDriveEvent,
  emitPublicStatsChanged,
  orgIdForSession,
} from './server/realtime';
import { createRateLimiter, securityHeaders } from './server/http';
import { executeInSandbox } from './server/sandbox';
import {
  compressPromptWithFastModel,
  countTokensExact,
  extractCodeBlock,
  draftChallengeWithAIAssist,
  generateCandidateAssistance,
  generateRollingSummary,
  judgeRootCauseStatement,
  runHybridPromptJudge,
  runSingleReplayGeneration,
  scoreSinglePromptTurnWithLLM,
} from './server/ai';
import {
  generateCandidateTemplateExcelBuffer,
  generateCohortExcelBuffer,
  parseCandidateExcelBuffer,
} from './server/excel';
import {
  buildFullScorecard,
  computeCodeSimilarity,
  CURRENT_RUBRIC_VERSION,
  detectPromptInjection,
  scoreDebugPhase,
  scorePromptImprovement,
  scoreSinglePromptTurn,
  scoreTestCases,
} from './src/lib/scoring';
import {
  computeUnifiedDiff,
  countChangedLines,
  injectVerifiedSeededMutation,
} from './src/lib/mutations';
import { assembleOptimizedContext } from './src/lib/optimizer';
import { buildRaceEvents, driverStyle, TESTS_PASS_MARK } from './src/lib/race';
import {
  guardAssistantOutput,
  guardCandidatePrompt,
  hardenSystemInstruction,
  type GuardrailFinding,
} from './server/guardrails';
import {
  generateAccessQrDataUrl,
  getAppBaseUrl,
  getCommsConfigStatus,
  handleResendWebhook,
  handleTwilioStatus,
  isInviteQueued,
  listDriveOutbox,
  queueInviteDispatch,
  recoverStaleQueuedInvites,
  sendStatusUpdateEmail,
  twilioCallbackUrl,
  verifyResendSignature,
  verifyTwilioSignature,
  type InviteDispatchParams,
} from './server/comms';
import {
  assignRandomChallenges,
  computeDriveMetrics,
  evaluateDriveSchedule,
  generateUniqueAccessCode,
  parseCandidateListInput,
  sanitizeScorecardForCandidate,
} from './src/lib/placement';
import type {
  Challenge,
  CodeVersion,
  CohortRow,
  DriveCandidateRow,
  ExecutionRecord,
  InjectedMutationRecord,
  IntegrityEvent,
  OutboxMessage,
  PlacementDrive,
  RobustnessReplayRun,
  Scorecard,
  Session,
  SupportedLanguage,
  Turn,
  User,
  UserRole,
} from './src/lib/types';

const IS_PROD = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);

function resolveJwtSecret(): string {
  const configured = (process.env.JWT_SECRET || '').trim();
  if (configured.length >= 32) return configured;
  if (IS_PROD) {
    throw new Error(
      'JWT_SECRET must be set to a random string of at least 32 characters in production ' +
        '(e.g. `node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"`).'
    );
  }
  console.warn('[config] JWT_SECRET not set: using an ephemeral dev secret (all sessions reset on restart).');
  return crypto.randomBytes(32).toString('hex');
}
const JWT_SECRET = resolveJwtSecret();
const MIN_PASSWORD_LENGTH = 8;

interface AuthedRequest extends Request {
  user?: User;
}

/** Secure random source for access-code generation and challenge assignment. */
const secureRandom = (): number => crypto.randomInt(0, 2 ** 32) / 2 ** 32;

/** null = unrestricted (platform admin); otherwise the caller's organization id. */
function orgScope(user: User): string | null {
  if (user.is_platform_admin) return null;
  return user.org_id || '__no_org__';
}

function canAccessOrg(user: User | undefined, orgId: string | null | undefined): boolean {
  if (!user) return false;
  if (user.is_platform_admin) return true;
  return Boolean(orgId && user.org_id && orgId === user.org_id);
}

function writeAudit(
  actor: User,
  action: string,
  targetId: string,
  details: string,
  orgId: string | null = actor.org_id ?? null
): void {
  db.prepare(
    `INSERT INTO audit_log (id, actor_name, actor_role, action, target_id, details, created_at, org_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(crypto.randomUUID(), actor.name, actor.role, action, targetId, details, new Date().toISOString(), orgId);
  emitAuditChanged(orgId);
}

function hydrateUserWithOrg(row: Record<string, unknown>): User {
  let orgName: string | null = null;
  let orgCode: string | null = null;
  const orgId = row.org_id ? String(row.org_id) : null;
  if (orgId) {
    const orgRow = db.prepare('SELECT name, org_code FROM organizations WHERE id = ?').get(orgId) as
      | { name: string; org_code: string }
      | undefined;
    if (orgRow) {
      orgName = orgRow.name;
      orgCode = orgRow.org_code;
    }
  }
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    role: row.role as UserRole,
    org_id: orgId,
    org_name: orgName,
    org_code: orgCode,
    is_platform_admin: Boolean(row.is_platform_admin),
  };
}

function signToken(user: User): string {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      org_id: user.org_id ?? null,
      org_name: user.org_name ?? null,
      org_code: user.org_code ?? null,
      is_platform_admin: Boolean(user.is_platform_admin),
    },
    JWT_SECRET,
    {
      expiresIn: '12h',
      issuer: 'promptproof',
    }
  );
}

function verifyToken(token: string): User | null {
  try {
    const payload = jwt.verify(token, JWT_SECRET, { issuer: 'promptproof' }) as User & { iat?: number };
    // Re-check the account still exists so deleted users lose access immediately.
    const row = db.prepare('SELECT id, role, is_platform_admin FROM users WHERE id = ?').get(payload.id) as
      | { id: string; role: string; is_platform_admin: number }
      | undefined;
    if (!row) return null;
    return {
      id: payload.id,
      email: payload.email,
      name: payload.name,
      role: row.role as UserRole,
      org_id: payload.org_id ?? null,
      org_name: payload.org_name ?? null,
      org_code: payload.org_code ?? null,
      is_platform_admin: Boolean(row.is_platform_admin),
    };
  } catch {
    return null;
  }
}

function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const user = verifyToken(authHeader.slice(7));
    if (user) req.user = user;
  }
  next();
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  next();
}

function requirePlatformAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  if (!req.user.is_platform_admin) {
    res.status(403).json({ error: 'Only platform administrators can perform this action.' });
    return;
  }
  next();
}

type SessionAccess = 'owner' | 'reviewer';

/** Who may touch a session: the candidate who owns it, or evaluators of the org whose drive it belongs to. */
function resolveSessionAccess(user: User | undefined, sessionId: string, candidateId: string): SessionAccess | null {
  if (!user) return null;
  if (candidateId === user.id) return 'owner';
  if (user.role === 'evaluator' || user.role === 'admin') {
    if (user.is_platform_admin) return 'reviewer';
    const orgId = orgIdForSession(sessionId);
    if (orgId && orgId === user.org_id) return 'reviewer';
  }
  return null;
}

/**
 * Loads a session row and enforces access. `mode: 'write'` requires the owning candidate
 * (evaluators can review but never act inside a candidate's assessment).
 */
function loadSessionRow(
  req: AuthedRequest,
  res: Response,
  mode: 'read' | 'write'
): { row: Record<string, unknown>; access: SessionAccess } | null {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return null;
  }
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Session not found.' });
    return null;
  }
  const access = resolveSessionAccess(req.user, String(row.id), String(row.candidate_id));
  if (!access || (mode === 'write' && access !== 'owner')) {
    res.status(403).json({ error: 'You do not have permission to access this assessment session.' });
    return null;
  }
  return { row, access };
}

/** Persist guardrail findings as evaluator-visible integrity evidence (never shown to candidates). */
function recordGuardrailEvent(
  sessionId: string,
  findings: GuardrailFinding[],
  summary: string,
  excerpt: string
): void {
  const severity = findings.some((f) => f.severity === 'high')
    ? 'high'
    : findings.some((f) => f.severity === 'medium')
      ? 'medium'
      : 'low';
  db.prepare(
    `INSERT INTO integrity_events (id, session_id, event_type, severity, details, metadata_json, created_at)
     VALUES (?, ?, 'guardrail', ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    sessionId,
    severity,
    `${summary}: ${findings.map((f) => f.code).join(', ')}`,
    // Store only a short excerpt, and never the redacted secret itself.
    JSON.stringify({ findings, excerpt: guardCandidatePrompt(excerpt).text.slice(0, 300) }),
    new Date().toISOString()
  );
}

/**
 * Candidates must never see the injected bug's location, original/mutated line or expected
 * root-cause keywords (that would defeat the diagnosis gate). Reviewers keep the full record.
 */
function sessionForViewer(session: Session, isReviewer: boolean): Session {
  return isReviewer ? session : { ...session, injected_mutation: null };
}

const DEADLINE_GRACE_MS = 30_000;
function sessionPastDeadline(row: Record<string, unknown>): boolean {
  return Date.now() > Date.parse(String(row.deadline_at)) + DEADLINE_GRACE_MS;
}

function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: `Role "${req.user.role}" does not have permission for this action.` });
      return;
    }
    next();
  };
}

function hydrateSession(row: Record<string, unknown>): Session {
  return {
    id: String(row.id),
    challenge_id: String(row.challenge_id),
    candidate_id: String(row.candidate_id),
    candidate_name: String(row.candidate_name),
    persona_key: row.persona_key ? String(row.persona_key) : null,
    language: row.language as SupportedLanguage,
    phase: row.phase as Session['phase'],
    status: row.status as Session['status'],
    seed: Number(row.seed),
    deadline_at: String(row.deadline_at),
    current_code: String(row.current_code),
    last_seen_code: String(row.last_seen_code),
    rolling_summary: String(row.rolling_summary),
    summarized_up_to_turn: Number(row.summarized_up_to_turn),
    injected_mutation: row.injected_mutation_json
      ? (JSON.parse(String(row.injected_mutation_json)) as InjectedMutationRecord)
      : null,
    pre_debug_code: String(row.pre_debug_code),
    root_cause_statement: String(row.root_cause_statement),
    root_cause_submitted_at: row.root_cause_submitted_at ? String(row.root_cause_submitted_at) : null,
    resumed_count: Number(row.resumed_count),
    last_autosaved_at: String(row.last_autosaved_at),
    created_at: String(row.created_at),
    completed_at: row.completed_at ? String(row.completed_at) : null,
  };
}

function getSessionTurns(sessionId: string): Turn[] {
  const rows = db
    .prepare('SELECT * FROM turns WHERE session_id = ? ORDER BY turn_index ASC')
    .all(sessionId) as Array<Record<string, unknown>>;

  const priorUserTurns: Array<{ turn_index: number; content: string }> = [];
  return rows.map((r) => {
    const role = r.role as Turn['role'];
    const phase = r.phase as Turn['phase'];
    const turnIndex = Number(r.turn_index);
    const content = String(r.content);
    let promptScore = r.prompt_score_json ? JSON.parse(String(r.prompt_score_json)) : null;

    if (role === 'user') {
      if (!promptScore) {
        promptScore = scoreSinglePromptTurn({
          turnIndex,
          phase,
          content,
          promptTokens: Number(r.tokens_in) || undefined,
          previousUserTurns: priorUserTurns,
        });
      }
      priorUserTurns.push({ turn_index: turnIndex, content });
    }

    return {
      id: String(r.id),
      session_id: String(r.session_id),
      turn_index: turnIndex,
      role,
      phase,
      content,
      code_extracted: r.code_extracted ? String(r.code_extracted) : null,
      tokens_in: Number(r.tokens_in),
      tokens_out: Number(r.tokens_out),
      cache_read: Number(r.cache_read),
      cache_write: Number(r.cache_write),
      billable_tokens: Number(r.billable_tokens),
      naive_tokens: Number(r.naive_tokens),
      optimized_tokens: Number(r.optimized_tokens),
      model: String(r.model),
      fallback_used: Boolean(r.fallback_used),
      latency_ms: Number(r.latency_ms),
      layers_applied: JSON.parse(String(r.layers_applied_json || '[]')),
      prompt_score: promptScore,
      created_at: String(r.created_at),
    };
  });
}

function getSessionVersions(sessionId: string): CodeVersion[] {
  const rows = db
    .prepare('SELECT * FROM code_versions WHERE session_id = ? ORDER BY version_num ASC')
    .all(sessionId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    session_id: String(r.session_id),
    version_num: Number(r.version_num),
    phase: r.phase as CodeVersion['phase'],
    code: String(r.code),
    diff: String(r.diff),
    source: r.source as CodeVersion['source'],
    turn_id: r.turn_id ? String(r.turn_id) : null,
    public_passed: Number(r.public_passed),
    public_total: Number(r.public_total),
    hidden_passed: Number(r.hidden_passed),
    hidden_total: Number(r.hidden_total),
    created_at: String(r.created_at),
  }));
}

function getSessionExecutions(sessionId: string): ExecutionRecord[] {
  const rows = db
    .prepare('SELECT * FROM executions WHERE session_id = ? ORDER BY created_at ASC')
    .all(sessionId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    session_id: String(r.session_id),
    phase: r.phase as ExecutionRecord['phase'],
    language: r.language as SupportedLanguage,
    public_passed: Number(r.public_passed),
    public_total: Number(r.public_total),
    hidden_passed: Number(r.hidden_passed),
    hidden_total: Number(r.hidden_total),
    results: JSON.parse(String(r.results_json || '[]')),
    console_output: String(r.console_output || ''),
    created_at: String(r.created_at),
  }));
}

function getSessionIntegrityEvents(sessionId: string): IntegrityEvent[] {
  const rows = db
    .prepare('SELECT * FROM integrity_events WHERE session_id = ? ORDER BY created_at ASC')
    .all(sessionId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    session_id: String(r.session_id),
    event_type: r.event_type as IntegrityEvent['event_type'],
    severity: r.severity as IntegrityEvent['severity'],
    details: String(r.details),
    metadata: JSON.parse(String(r.metadata_json || '{}')),
    created_at: String(r.created_at),
  }));
}

function redactChallengeForCandidate(ch: Challenge): Challenge {
  return {
    ...ch,
    reference_solution_js: '',
    reference_solution_py: '',
    bug_mutations: [],
    test_cases: ch.test_cases.map((tc) =>
      tc.is_hidden
        ? { ...tc, input: '[HIDDEN]', expected_output: '[HIDDEN]' }
        : tc
    ),
  };
}

function computeTokenStats(turns: Turn[], budget: number) {
  const billable = turns.reduce((s, t) => s + t.billable_tokens, 0);
  const cached = turns.reduce((s, t) => s + t.cache_read, 0);
  const cacheWrite = turns.reduce((s, t) => s + t.cache_write, 0);
  const naive = turns.reduce((s, t) => s + t.naive_tokens, 0);
  const optimized = turns.reduce((s, t) => s + t.optimized_tokens, 0);
  const savingsPct = naive > 0 ? Math.max(0, Math.round(((naive - optimized) / naive) * 100)) : 0;
  const remaining = Math.max(0, budget - billable);
  const usedPct = budget > 0 ? Math.min(100, Math.round((billable / budget) * 100)) : 0;

  const perRequest = turns
    .filter((t) => t.role === 'assistant')
    .map((t, idx) => ({
      req: `R${idx + 1}`,
      turn_index: t.turn_index,
      billable: t.billable_tokens,
      cached: t.cache_read,
      naive: t.naive_tokens,
      optimized: t.optimized_tokens,
      saved: Math.max(0, t.naive_tokens - t.optimized_tokens),
    }));

  return {
    budget,
    billable_tokens: billable,
    cached_tokens: cached,
    cache_write_tokens: cacheWrite,
    naive_tokens: naive,
    optimized_tokens: optimized,
    savings_pct: savingsPct,
    remaining_tokens: remaining,
    used_pct: usedPct,
    status_color: usedPct >= 85 ? 'red' : usedPct >= 60 ? 'amber' : 'green',
    per_request: perRequest,
  };
}

function validateProductionConfig(): void {
  const problems: string[] = [];
  const warnings: string[] = [];
  const appUrl = (process.env.APP_URL || '').trim();
  if (!/^https?:\/\//i.test(appUrl)) problems.push('APP_URL must be set to the public URL (e.g. https://assess.example.com).');
  if (!process.env.GROQ_API_KEY) problems.push('GROQ_API_KEY is required for the AI assistant and judges.');
  if (!process.env.DATABASE_PATH) warnings.push(`DATABASE_PATH not set; using ${dbLocation}. Mount persistent storage there.`);
  if (!process.env.RESEND_API_KEY && !process.env.SMTP_HOST)
    warnings.push('No email provider configured (RESEND_API_KEY recommended). Invites will be recorded but NOT delivered.');
  if (process.env.RESEND_API_KEY && !process.env.RESEND_WEBHOOK_SECRET)
    warnings.push('RESEND_WEBHOOK_SECRET not set: delivery/bounce statuses will stay at "accepted" instead of updating live.');
  if (process.env.SEED_DEMO_DATA === 'true') warnings.push('SEED_DEMO_DATA is ignored in production.');
  if (process.env.ALLOW_DB_RESET === 'true') warnings.push('ALLOW_DB_RESET=true: platform admins can wipe ALL data.');
  for (const w of warnings) console.warn(`[config] ${w}`);
  if (problems.length > 0) {
    throw new Error(`Invalid production configuration:\n  - ${problems.join('\n  - ')}`);
  }
}

async function startServer() {
  if (IS_PROD) validateProductionConfig();
  initSchema();
  await seedDatabaseIdempotent();
  const bootstrap = bootstrapPlatformAdmin();
  if (bootstrap.created || !/already exists/.test(bootstrap.message)) console.log(`[bootstrap] ${bootstrap.message}`);
  const recovered = recoverStaleQueuedInvites();
  if (recovered > 0) console.log(`[comms] Reset ${recovered} invite(s) left queued by a previous run.`);

  const app = express();
  app.disable('x-powered-by');

  // Express 4 does not forward rejected promises from async handlers; wrap every route
  // handler so failures reach the JSON error handler instead of hanging the request.
  const wrapHandler = (fn: (...a: unknown[]) => unknown) => (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = fn(req, res, next) as Promise<unknown> | undefined;
      if (out && typeof out.then === 'function') out.catch(next);
    } catch (err) {
      next(err);
    }
  };
  for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
    const original = (app[method] as (...a: unknown[]) => unknown).bind(app);
    (app as unknown as Record<string, unknown>)[method] = (route: unknown, ...handlers: unknown[]) => {
      if (handlers.length === 0) return original(route); // app.get('setting')
      return original(
        route,
        ...handlers.map((h) =>
          typeof h === 'function' && (h as (...a: unknown[]) => unknown).length < 4
            ? wrapHandler(h as (...a: unknown[]) => unknown)
            : h
        )
      );
    };
  }
  // Behind a load balancer / reverse proxy (Render, Fly, Nginx…) so req.ip & req.protocol are correct.
  app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : 1);
  app.use(securityHeaders(IS_PROD));

  // ==================== PROVIDER WEBHOOKS (registered before JSON parsing: need raw body) ====================
  app.post(
    '/api/webhooks/resend',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req: Request, res: Response) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
      if (!verifyResendSignature(raw, req.headers)) {
        res.status(401).json({ error: 'Invalid webhook signature.' });
        return;
      }
      try {
        const payload = JSON.parse(raw.toString('utf8'));
        const result = handleResendWebhook(String(req.headers['svix-id'] || ''), payload);
        res.json({ ok: true, ...result });
      } catch (err) {
        console.error('[webhook:resend] failed to process event', err);
        res.status(400).json({ error: 'Malformed webhook payload.' });
      }
    }
  );

  app.post(
    '/api/webhooks/twilio/sms-status',
    express.urlencoded({ extended: false, limit: '100kb' }),
    (req: Request, res: Response) => {
      const url = twilioCallbackUrl();
      const params = Object.fromEntries(
        Object.entries(req.body ?? {}).map(([k, v]) => [k, String(v)])
      ) as Record<string, string>;
      if (!url || !verifyTwilioSignature(String(req.headers['x-twilio-signature'] || ''), url, params)) {
        res.status(403).type('text/plain').send('Invalid signature');
        return;
      }
      handleTwilioStatus(params);
      res.type('text/xml').send('<Response></Response>');
    }
  );

  app.use(express.json({ limit: '10mb' }));
  app.use(optionalAuth);

  const authLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    key: 'auth',
    message: 'Too many sign-in attempts. Please wait 15 minutes and try again.',
  });
  const accessCodeLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    key: 'access',
    message: 'Too many access-code attempts. Please wait a few minutes and try again.',
  });
  const aiLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30, key: 'ai' });
  const runLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 40, key: 'run' });

  app.get('/api/health', (_req: Request, res: Response) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ ok: true, uptime_s: Math.round(process.uptime()), comms: getCommsConfigStatus().active_email_provider });
    } catch (err) {
      res.status(503).json({ ok: false, error: err instanceof Error ? err.message : 'db unavailable' });
    }
  });

  const server = http.createServer(app);
  const corsOrigin = IS_PROD ? (process.env.APP_URL || '').replace(/\/+$/, '') || false : true;
  const io = new SocketIOServer(server, {
    path: '/socket.io',
    cors: { origin: corsOrigin },
  });
  bindRealtime(io);

  // Authenticate sockets from the handshake (token optional: anonymous sockets only get public stats)
  io.use((socket, next) => {
    const token = (socket.handshake.auth as { token?: string } | undefined)?.token;
    if (token) {
      const user = verifyToken(token);
      if (!user) return next(new Error('unauthorized'));
      socket.data.user = user;
    }
    next();
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as User | undefined;
    if (!user) {
      socket.join('public');
    } else if (user.role === 'evaluator' || user.role === 'admin') {
      if (user.is_platform_admin) socket.join('platform');
      if (user.org_id) socket.join(`org:${user.org_id}`);
    }

    socket.on('public:subscribe', () => socket.join('public'));

    socket.on('session:join', (sessionId: string) => {
      if (typeof sessionId !== 'string' || !sessionId || !user) return;
      const row = db.prepare('SELECT candidate_id, deadline_at, status FROM sessions WHERE id = ?').get(sessionId) as
        | { candidate_id: string; deadline_at: string; status: string }
        | undefined;
      if (!row || !resolveSessionAccess(user, sessionId, row.candidate_id)) return;
      socket.join(`session:${sessionId}`);
      const remainingSec = Math.max(0, Math.floor((new Date(row.deadline_at).getTime() - Date.now()) / 1000));
      socket.emit('session:timer', { session_id: sessionId, remaining_seconds: remainingSec, status: row.status });
    });
  });

  // Broadcast authoritative remaining time every second to active session rooms
  setInterval(() => {
    for (const [roomName, sockets] of io.sockets.adapter.rooms) {
      if (!roomName.startsWith('session:') || sockets.size === 0) continue;
      const sessionId = roomName.slice('session:'.length);
      const row = db.prepare('SELECT deadline_at, status FROM sessions WHERE id = ?').get(sessionId) as
        | { deadline_at: string; status: string }
        | undefined;
      if (!row) continue;
      const remainingSec = Math.max(0, Math.floor((new Date(row.deadline_at).getTime() - Date.now()) / 1000));
      io.to(roomName).emit('session:timer', {
        session_id: sessionId,
        remaining_seconds: remainingSec,
        status: row.status,
      });
    }
  }, 1000);

  // ==================== AUTH & ACCESS CODE ROUTES ====================
  app.post('/api/auth/login', authLimiter, (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    const row = db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(String(email).trim().toLowerCase()) as Record<string, unknown> | undefined;
    if (!row || !bcrypt.compareSync(String(password), String(row.password_hash))) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const user = hydrateUserWithOrg(row);
    res.json({ token: signToken(user), user });
  });

  app.post('/api/auth/signup', authLimiter, async (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (name.length < 2) {
      res.status(400).json({ error: 'Please enter your full name.' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(email) || email.length > 254) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
      res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
      return;
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }

    const id = `usr-${crypto.randomBytes(5).toString('hex')}`;
    const hash = bcrypt.hashSync(password, 10);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, email, name, role, password_hash, org_id, created_at)
       VALUES (?, ?, ?, 'candidate', ?, NULL, ?)`
    ).run(id, email, name, hash, now);

    const user: User = { id, email, name, role: 'candidate', org_id: null, org_name: null, org_code: null };

    // Welcome email is fire-and-forget; delivery status is tracked in the outbox.
    sendStatusUpdateEmail({
      recipientEmail: email,
      subject: 'Welcome to PromptProof',
      bodyText: `Hi ${name},\n\nYour PromptProof candidate account is ready. You can sign in anytime or redeem an organization access code / QR invite to start an assessment.\n\nBest regards,\nPromptProof`,
      kind: 'account',
    }).catch((err) => console.error('[comms] welcome email failed', err));

    res.status(201).json({ token: signToken(user), user });
  });

  app.post('/api/auth/corporate-login', authLimiter, (req: Request, res: Response) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const orgCodeInput = String(req.body?.org_code || '').trim().toUpperCase();

    if (!email || !password) {
      res.status(400).json({ error: 'Corporate email and password are required.' });
      return;
    }

    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as
      | Record<string, unknown>
      | undefined;
    if (!row || !bcrypt.compareSync(password, String(row.password_hash))) {
      res.status(401).json({ error: 'Invalid corporate credentials.' });
      return;
    }

    const role = String(row.role) as UserRole;
    if (role !== 'evaluator' && role !== 'admin') {
      res.status(403).json({
        error: 'This account is a Candidate account. Please use the Candidate Portal instead.',
      });
      return;
    }

    const user = hydrateUserWithOrg(row);
    if (orgCodeInput && user.org_code && user.org_code.toUpperCase() !== orgCodeInput) {
      res.status(403).json({ error: 'Organization access code does not match your corporate account.' });
      return;
    }

    res.json({ token: signToken(user), user });
  });

  app.post('/api/auth/corporate-signup', authLimiter, async (req: Request, res: Response) => {
    const orgName = String(req.body?.org_name || '').trim().slice(0, 120);
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const role: UserRole = req.body?.role === 'admin' ? 'admin' : 'evaluator';

    if (orgName.length < 2) {
      res.status(400).json({ error: 'Organization name is required.' });
      return;
    }
    if (name.length < 2) {
      res.status(400).json({ error: 'Your full name is required.' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(email)) {
      res.status(400).json({ error: 'A valid work email address is required.' });
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
      res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
      return;
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      res.status(409).json({ error: 'An account with this work email already exists.' });
      return;
    }
    if (process.env.ALLOW_ORG_SIGNUP === 'false') {
      res.status(403).json({ error: 'Organization self-registration is disabled. Contact the platform administrator.' });
      return;
    }

    const now = new Date().toISOString();
    const orgId = `org-${crypto.randomBytes(4).toString('hex')}`;
    const orgSlug = orgName
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '')
      .slice(0, 6) || 'CORP';
    const orgCode = `ORG-${orgSlug}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const domain = email.split('@')[1] || '';

    db.prepare(
      `INSERT INTO organizations (id, name, domain, org_code, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(orgId, orgName, domain, orgCode, now);

    const userId = `usr-${crypto.randomBytes(5).toString('hex')}`;
    const hash = bcrypt.hashSync(password, 10);
    db.prepare(
      `INSERT INTO users (id, email, name, role, password_hash, org_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, email, name, role, hash, orgId, now);

    const user: User = {
      id: userId,
      email,
      name,
      role,
      org_id: orgId,
      org_name: orgName,
      org_code: orgCode,
    };

    writeAudit(user, 'organization_created', orgId, `Created organization "${orgName}" (${orgCode}).`, orgId);

    sendStatusUpdateEmail({
      recipientEmail: email,
      subject: `Your PromptProof workspace is ready: ${orgName}`,
      bodyText: `Hello ${name},\n\nYour organization "${orgName}" has been created on PromptProof.\nOrganization code: ${orgCode}\n\nYou can now create placement drives, upload candidate rosters, send email/SMS invites with QR codes, and review candidate performance live.\n\nPromptProof`,
      kind: 'account',
    }).catch((err) => console.error('[comms] org welcome email failed', err));

    res.status(201).json({ token: signToken(user), user });
  });

  // Safe public preview for QR / access-code landing page
  app.get('/api/access/preview/:code', accessCodeLimiter, (req: Request, res: Response) => {
    const code = String(req.params.code || '').trim().toUpperCase();
    const row = db
      .prepare(
        `SELECT di.id, di.candidate_name, di.candidate_email, di.access_code, di.status,
                di.assigned_challenge_id, ch.title AS challenge_title, ch.difficulty, ch.time_limit_minutes,
                pd.name AS drive_name, org.name AS org_name
         FROM drive_invites di
         JOIN placement_drives pd ON pd.id = di.drive_id
         JOIN organizations org ON org.id = pd.org_id
         JOIN challenges ch ON ch.id = di.assigned_challenge_id
         WHERE UPPER(di.access_code) = ?`
      )
      .get(code) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Access code not found. Please check your invitation email or QR code.' });
      return;
    }

    const emailStr = String(row.candidate_email);
    const [local, dom] = emailStr.split('@');
    const maskedEmail = local && dom ? `${local.slice(0, 2)}***@${dom}` : emailStr;

    res.json({
      invite: {
        access_code: String(row.access_code),
        candidate_name: String(row.candidate_name),
        masked_email: maskedEmail,
        status: String(row.status),
        drive_name: String(row.drive_name),
        org_name: String(row.org_name),
        challenge_title: String(row.challenge_title),
        difficulty: String(row.difficulty),
        time_limit_minutes: Number(row.time_limit_minutes),
      },
    });
  });

  // Redeem unique candidate access code (or scanned QR link) to launch assigned assessment
  app.post('/api/access/redeem', accessCodeLimiter, (req: AuthedRequest, res: Response) => {
    const code = String(req.body?.access_code || '').trim().toUpperCase();
    const emailInput = String(req.body?.email || '').trim().toLowerCase();
    const language: SupportedLanguage = req.body?.language === 'python' ? 'python' : 'javascript';

    if (!code) {
      res.status(400).json({ error: 'Access code is required.' });
      return;
    }

    const invite = db
      .prepare(
        `SELECT di.*, pd.name AS drive_name, pd.active_from AS drive_active_from, pd.active_until AS drive_active_until, org.name AS org_name
         FROM drive_invites di
         JOIN placement_drives pd ON pd.id = di.drive_id
         JOIN organizations org ON org.id = pd.org_id
         WHERE UPPER(di.access_code) = ?`
      )
      .get(code) as Record<string, unknown> | undefined;

    if (!invite) {
      res.status(404).json({ error: 'Invalid access code. Verify the code from your QR invite or email.' });
      return;
    }

    const inviteEmail = String(invite.candidate_email).toLowerCase();
    if (emailInput && emailInput !== inviteEmail) {
      res.status(403).json({
        error: 'The email address entered does not match the invited candidate for this access code.',
      });
      return;
    }

    // Enforce scheduled activation / expiry window for access codes
    const scheduleEval = evaluateDriveSchedule(
      invite.drive_active_from ? String(invite.drive_active_from) : null,
      invite.drive_active_until ? String(invite.drive_active_until) : null
    );
    const hasExistingSession = Boolean(invite.session_id);
    if (scheduleEval.state === 'scheduled') {
      res.status(403).json({ error: scheduleEval.message, schedule: scheduleEval });
      return;
    }
    if (scheduleEval.state === 'expired' && !hasExistingSession) {
      res.status(403).json({ error: scheduleEval.message, schedule: scheduleEval });
      return;
    }

    const challenge = getChallengeById(String(invite.assigned_challenge_id));
    if (!challenge) {
      res.status(404).json({ error: 'Assigned challenge no longer exists.' });
      return;
    }

    // Ensure a candidate identity exists for JWT binding
    let userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(inviteEmail) as
      | Record<string, unknown>
      | undefined;
    const nowIso = new Date().toISOString();
    if (!userRow) {
      const candUserId = `usr-inv-${crypto.randomBytes(4).toString('hex')}`;
      const randomPassHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 8);
      db.prepare(
        `INSERT INTO users (id, email, name, role, password_hash, org_id, created_at)
         VALUES (?, ?, ?, 'candidate', ?, NULL, ?)`
      ).run(candUserId, inviteEmail, String(invite.candidate_name), randomPassHash, nowIso);
      userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(candUserId) as Record<string, unknown>;
    }
    const candidateUser: User = {
      id: String(userRow.id),
      email: String(userRow.email),
      name: String(invite.candidate_name),
      role: 'candidate',
      org_id: null,
      org_name: String(invite.org_name),
      org_code: null,
    };

    // Resume existing session if already linked to this invite, else create a new locked session
    let sessionId = invite.session_id ? String(invite.session_id) : '';
    let sessionRow = sessionId
      ? (db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as Record<string, unknown> | undefined)
      : undefined;

    if (!sessionRow) {
      sessionId = `sess-${crypto.randomBytes(8).toString('hex')}`;
      const seed = crypto.randomInt(1000, 9999);
      const deadlineAt = new Date(Date.now() + challenge.time_limit_minutes * 60 * 1000).toISOString();
      const starter = language === 'python' ? challenge.starter_code_py : challenge.starter_code_js;

      db.prepare(
        `INSERT INTO sessions (
          id, challenge_id, candidate_id, candidate_name, persona_key, language, phase, status,
          seed, deadline_at, current_code, last_seen_code, rolling_summary, summarized_up_to_turn,
          pre_debug_code, root_cause_statement, root_cause_submitted_at, resumed_count,
          last_autosaved_at, created_at, drive_invite_id
        ) VALUES (?, ?, ?, ?, NULL, ?, 'generate', 'active', ?, ?, ?, '', '', 0, '', '', NULL, 0, ?, ?, ?)`
      ).run(
        sessionId,
        challenge.id,
        candidateUser.id,
        String(invite.candidate_name),
        language,
        seed,
        deadlineAt,
        starter,
        nowIso,
        nowIso,
        String(invite.id)
      );

      db.prepare(`UPDATE drive_invites SET session_id = ?, status = 'started' WHERE id = ?`).run(
        sessionId,
        String(invite.id)
      );

      sessionRow = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as Record<string, unknown>;
      emitDriveEvent(String(invite.drive_id), { kind: 'invite_status', invite_id: String(invite.id), status: 'started' });
    }

    const session = hydrateSession(sessionRow);
    const turns = getSessionTurns(session.id);
    const versions = getSessionVersions(session.id);
    const executions = getSessionExecutions(session.id);
    const scoreRow = db
      .prepare('SELECT breakdown_json, override_json FROM scores WHERE session_id = ?')
      .get(session.id) as { breakdown_json: string; override_json: string | null } | undefined;
    let scorecard: Scorecard | null = null;
    if (scoreRow) {
      const parsed = JSON.parse(scoreRow.breakdown_json) as Scorecard;
      if (scoreRow.override_json) {
        parsed.override = JSON.parse(scoreRow.override_json);
        parsed.total_score = parsed.override!.override_total;
      }
      scorecard = sanitizeScorecardForCandidate(parsed);
    }

    res.json({
      token: signToken(candidateUser),
      user: candidateUser,
      drive_context: {
        drive_name: String(invite.drive_name),
        org_name: String(invite.org_name),
        access_code: String(invite.access_code),
      },
      session: sessionForViewer(session, false),
      challenge: redactChallengeForCandidate(challenge),
      turns,
      code_versions: versions,
      executions,
      integrity_events: [],
      token_stats: computeTokenStats(turns, challenge.token_budget),
      scorecard,
    });
  });

  app.get('/api/auth/me', (req: AuthedRequest, res: Response) => {
    res.json({ user: req.user ?? null });
  });

  // Public config the SPA needs at boot (no secrets).
  app.get('/api/public/config', (_req: Request, res: Response) => {
    res.json({
      demo_mode: demoSeedEnabled(),
      org_signup_enabled: process.env.ALLOW_ORG_SIGNUP !== 'false',
      min_password_length: MIN_PASSWORD_LENGTH,
    });
  });

  // Live, anonymised platform aggregates for the landing page.
  let overviewCache: { at: number; body: unknown } | null = null;
  app.get('/api/public/overview', (_req: Request, res: Response) => {
    if (overviewCache && Date.now() - overviewCache.at < 15_000) {
      res.json(overviewCache.body);
      return;
    }
    const rubricRow = db
      .prepare('SELECT version, weights_json, description FROM rubric_versions WHERE version = ?')
      .get(CURRENT_RUBRIC_VERSION) as { version: string; weights_json: string; description: string } | undefined;
    const weights = rubricRow
      ? (JSON.parse(rubricRow.weights_json) as Record<string, number>)
      : { prompt_quality: 40, prompt_improvement: 10, test_cases: 30, debug_cases: 20 };

    const scoreRows = db
      .prepare(
        `SELECT s.total_score, s.breakdown_json FROM scores s
         JOIN sessions sess ON sess.id = s.session_id
         WHERE sess.persona_key IS NULL`
      )
      .all() as Array<{ total_score: number; breakdown_json: string }>;
    const minSample = Math.max(1, Number(process.env.PUBLIC_STATS_MIN_SAMPLE || 5));
    const completed = scoreRows.length;

    let averages: null | {
      total_score: number;
      components: Record<string, number>;
      dimensions: Array<{ key: string; label: string; avg: number; max: number }>;
      robustness_pass_at_3: number;
    } = null;

    if (completed >= minSample) {
      const comp = { prompt_quality: 0, prompt_improvement: 0, test_cases: 0, debug_cases: 0 };
      const dimSum = new Map<string, { label: string; sum: number; n: number; max: number }>();
      let robust = 0;
      for (const r of scoreRows) {
        const sc = JSON.parse(r.breakdown_json) as Scorecard;
        comp.prompt_quality += sc.prompt_quality.total;
        comp.prompt_improvement += sc.prompt_improvement.total;
        comp.test_cases += sc.test_cases.total;
        comp.debug_cases += sc.debug_cases.total;
        robust += sc.test_cases.robustness_pass_at_3 ?? 0;
        for (const d of sc.prompt_quality.dimensions) {
          const e = dimSum.get(d.key) || { label: d.label, sum: 0, n: 0, max: d.max_score };
          e.sum += d.total;
          e.n += 1;
          dimSum.set(d.key, e);
        }
      }
      const r1 = (v: number) => Math.round(v * 10) / 10;
      averages = {
        total_score: r1(scoreRows.reduce((a, r) => a + r.total_score, 0) / completed),
        components: Object.fromEntries(Object.entries(comp).map(([k, v]) => [k, r1(v / completed)])),
        dimensions: Array.from(dimSum.entries()).map(([key, e]) => ({
          key,
          label: e.label,
          avg: r1(e.sum / e.n),
          max: e.max,
        })),
        robustness_pass_at_3: r1(robust / completed),
      };
    }

    const counts = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM challenges) AS challenges,
           (SELECT COUNT(*) FROM sessions WHERE status = 'active' AND persona_key IS NULL) AS active_sessions,
           (SELECT COUNT(*) FROM organizations) AS organizations`
      )
      .get() as { challenges: number; active_sessions: number; organizations: number };

    const body = {
      rubric: { version: rubricRow?.version ?? CURRENT_RUBRIC_VERSION, weights },
      counts: { ...counts, completed_assessments: completed },
      averages,
      min_sample: minSample,
      generated_at: new Date().toISOString(),
    };
    overviewCache = { at: Date.now(), body };
    res.json(body);
  });

  // Candidate's own past/active sessions + assigned Placement Drive invites (real DB data)
  app.get('/api/candidate/dashboard', requireRole('candidate', 'evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const userId = req.user!.id;
    const userEmail = req.user!.email.toLowerCase();

    const inviteRows = db
      .prepare(
        `SELECT di.id, di.access_code, di.status, di.session_id, di.assigned_challenge_id,
                pd.name AS drive_name, org.name AS org_name,
                ch.title AS challenge_title, ch.difficulty, ch.time_limit_minutes
         FROM drive_invites di
         JOIN placement_drives pd ON pd.id = di.drive_id
         JOIN organizations org ON org.id = pd.org_id
         JOIN challenges ch ON ch.id = di.assigned_challenge_id
         WHERE LOWER(di.candidate_email) = ?
         ORDER BY di.created_at DESC`
      )
      .all(userEmail) as Array<Record<string, unknown>>;

    const sessionRows = db
      .prepare(
        `SELECT sess.id, sess.challenge_id, sess.language, sess.phase, sess.status, sess.created_at, sess.completed_at,
                ch.title AS challenge_title, sc.total_score
         FROM sessions sess
         JOIN challenges ch ON ch.id = sess.challenge_id
         LEFT JOIN scores sc ON sc.session_id = sess.id
         WHERE sess.candidate_id = ?
         ORDER BY sess.created_at DESC
         LIMIT 20`
      )
      .all(userId) as Array<Record<string, unknown>>;

    const sessions = sessionRows.map((r) => {
      const sid = String(r.id);
      const turns = getSessionTurns(sid).filter((t) => t.role === 'user');
      const scoredTurns = turns
        .map((t) => t.prompt_score?.total_40)
        .filter((v): v is number => typeof v === 'number');
      const avgPromptScore =
        scoredTurns.length > 0
          ? Math.round((scoredTurns.reduce((a, b) => a + b, 0) / scoredTurns.length) * 10) / 10
          : null;
      const latestExec = db
        .prepare(
          `SELECT public_passed, public_total FROM executions WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`
        )
        .get(sid) as { public_passed: number; public_total: number } | undefined;

      return {
        id: sid,
        challenge_id: String(r.challenge_id),
        challenge_title: String(r.challenge_title),
        language: String(r.language) as SupportedLanguage,
        phase: String(r.phase) as Session['phase'],
        status: String(r.status) as Session['status'],
        prompts_count: turns.length,
        avg_prompt_score: avgPromptScore,
        public_passed: latestExec ? Number(latestExec.public_passed) : null,
        public_total: latestExec ? Number(latestExec.public_total) : null,
        total_score: r.total_score !== null && r.total_score !== undefined ? Number(r.total_score) : null,
        created_at: String(r.created_at),
        completed_at: r.completed_at ? String(r.completed_at) : null,
      };
    });

    res.json({
      assigned_invites: inviteRows.map((inv) => ({
        id: String(inv.id),
        access_code: String(inv.access_code),
        drive_name: String(inv.drive_name),
        org_name: String(inv.org_name),
        challenge_id: String(inv.assigned_challenge_id),
        challenge_title: String(inv.challenge_title),
        difficulty: String(inv.difficulty) as Challenge['difficulty'],
        time_limit_minutes: Number(inv.time_limit_minutes),
        status: String(inv.status),
        session_id: inv.session_id ? String(inv.session_id) : null,
      })),
      sessions,
    });
  });

  app.get('/api/candidate/my-sessions', requireRole('candidate', 'evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const rows = db
      .prepare(
        `SELECT sess.id, sess.challenge_id, sess.language, sess.phase, sess.status, sess.created_at, sess.completed_at,
                ch.title AS challenge_title, sc.total_score
         FROM sessions sess
         JOIN challenges ch ON ch.id = sess.challenge_id
         LEFT JOIN scores sc ON sc.session_id = sess.id
         WHERE sess.candidate_id = ?
         ORDER BY sess.created_at DESC
         LIMIT 20`
      )
      .all(req.user!.id) as Array<Record<string, unknown>>;

    res.json({
      sessions: rows.map((r) => ({
        id: String(r.id),
        challenge_id: String(r.challenge_id),
        challenge_title: String(r.challenge_title),
        language: String(r.language),
        phase: String(r.phase),
        status: String(r.status),
        total_score: r.total_score !== null && r.total_score !== undefined ? Number(r.total_score) : null,
        created_at: String(r.created_at),
        completed_at: r.completed_at ? String(r.completed_at) : null,
      })),
    });
  });

  // ==================== CHALLENGES & ADMIN ROUTES ====================
  /** Global challenges (org_id NULL) are visible to everyone; org challenges only to that org. */
  function challengeVisibleTo(user: User | undefined, challengeOrgId: string | null): boolean {
    if (!challengeOrgId) return true;
    if (!user) return false;
    return user.is_platform_admin === true || user.org_id === challengeOrgId;
  }

  function challengeOrgId(id: string): string | null {
    const row = db.prepare('SELECT org_id FROM challenges WHERE id = ?').get(id) as { org_id: string | null } | undefined;
    return row?.org_id ?? null;
  }

  function canEditChallenge(user: User, id: string): boolean {
    if (user.is_platform_admin) return true;
    const orgId = challengeOrgId(id);
    return Boolean(orgId && orgId === user.org_id);
  }

  app.get('/api/challenges', (req: AuthedRequest, res: Response) => {
    const isStaff = req.user?.role === 'admin' || req.user?.role === 'evaluator';
    const rows = db.prepare('SELECT id, org_id FROM challenges ORDER BY created_at ASC').all() as Array<{
      id: string;
      org_id: string | null;
    }>;
    const list = rows
      .filter((r) => challengeVisibleTo(req.user, r.org_id))
      .map((r) => {
        const c = getChallengeById(r.id);
        if (!c) return null;
        return {
          ...(isStaff ? c : redactChallengeForCandidate(c)),
          org_id: r.org_id,
          editable: Boolean(req.user && req.user.role === 'admin' && canEditChallenge(req.user, r.id)),
        };
      })
      .filter(Boolean);
    res.json({ challenges: list });
  });

  app.post('/api/admin/challenges', requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const body = req.body ?? {};
    const title = String(body.title || '').trim();
    const statement = String(body.statement || '').trim();
    if (!title || !statement) {
      res.status(400).json({ error: 'Challenge title and statement are required.' });
      return;
    }

    const id = `ch-${crypto.randomBytes(4).toString('hex')}`;
    const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}-${crypto.randomBytes(2).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO challenges (
        id, slug, title, difficulty, statement, function_signature_js, function_signature_py,
        starter_code_js, starter_code_py, reference_solution_js, reference_solution_py,
        languages_json, time_limit_minutes, token_budget, hard_token_stop, allow_debug_manual_edit,
        optimization_config_json, rubric_version, rubric_weights_json, gold_path_turns, gold_path_tokens, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      slug,
      title,
      body.difficulty || 'Medium',
      statement,
      body.function_signature_js || 'function solve(input)',
      body.function_signature_py || 'def solve(input):',
      body.starter_code_js || 'function solve(input) {\n  return null;\n}',
      body.starter_code_py || 'def solve(input):\n    return None',
      body.reference_solution_js || '',
      body.reference_solution_py || '',
      JSON.stringify(body.languages || ['javascript', 'python']),
      Number(body.time_limit_minutes || 30),
      Number(body.token_budget || 10000),
      body.hard_token_stop ? 1 : 0,
      body.allow_debug_manual_edit !== false ? 1 : 0,
      JSON.stringify(
        body.optimization_config || {
          l1_cached_context: true,
          l2_rolling_summary: true,
          l2_turn_threshold: 4,
          l3_diff_only_code: true,
          l4_trim_test_output: true,
          l5_dedup_paste: true,
        }
      ),
      CURRENT_RUBRIC_VERSION,
      JSON.stringify(
        body.rubric_weights || {
          prompt_quality: 40,
          prompt_improvement: 10,
          test_cases: 30,
          debug_cases: 20,
        }
      ),
      Number(body.gold_path_turns || 3),
      Number(body.gold_path_tokens || 3000),
      now
    );
    // Platform admins publish to the global bank; org admins publish privately to their org.
    db.prepare('UPDATE challenges SET org_id = ? WHERE id = ?').run(
      req.user!.is_platform_admin ? null : req.user!.org_id ?? null,
      id
    );

    const tests = Array.isArray(body.test_cases) ? body.test_cases : [];
    for (let i = 0; i < tests.length; i++) {
      const tc = tests[i];
      db.prepare(
        `INSERT INTO test_cases (id, challenge_id, name, category, input, expected_output, is_hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `${id}-tc-${i + 1}`,
        id,
        String(tc.name || `Test ${i + 1}`),
        String(tc.category || 'core'),
        String(tc.input || '[]'),
        String(tc.expected_output || 'null'),
        tc.is_hidden ? 1 : 0
      );
    }

    const mutations = Array.isArray(body.bug_mutations) ? body.bug_mutations : [];
    for (let i = 0; i < mutations.length; i++) {
      const bm = mutations[i];
      db.prepare(
        `INSERT INTO bug_mutations (id, challenge_id, operator, title, description, search_pattern, replace_pattern, root_cause_keywords_json, validated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `${id}-bm-${i + 1}`,
        id,
        String(bm.operator || 'off_by_one'),
        String(bm.title || `Mutation ${i + 1}`),
        String(bm.description || ''),
        String(bm.search_pattern || ''),
        String(bm.replace_pattern || ''),
        JSON.stringify(Array.isArray(bm.root_cause_keywords) ? bm.root_cause_keywords : []),
        bm.validated ? 1 : 0
      );
    }

    writeAudit(req.user!, 'challenge_created', id, `Created challenge "${title}"`);

    res.status(201).json({ challenge: getChallengeById(id) });
  });

  app.put('/api/admin/challenges/:id', requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const id = req.params.id;
    const existing = getChallengeById(id);
    if (!existing) {
      res.status(404).json({ error: 'Challenge not found.' });
      return;
    }
    if (!canEditChallenge(req.user!, id)) {
      res.status(403).json({
        error: 'Global library challenges can only be changed by a platform administrator. Publish your own copy via AI-Assist.',
      });
      return;
    }
    const body = req.body ?? {};
    db.prepare(
      `UPDATE challenges SET
        title = ?, difficulty = ?, statement = ?, time_limit_minutes = ?,
        token_budget = ?, hard_token_stop = ?, allow_debug_manual_edit = ?,
        optimization_config_json = ?, rubric_weights_json = ?
       WHERE id = ?`
    ).run(
      body.title ?? existing.title,
      body.difficulty ?? existing.difficulty,
      body.statement ?? existing.statement,
      Number(body.time_limit_minutes ?? existing.time_limit_minutes),
      Number(body.token_budget ?? existing.token_budget),
      body.hard_token_stop !== undefined ? (body.hard_token_stop ? 1 : 0) : existing.hard_token_stop ? 1 : 0,
      body.allow_debug_manual_edit !== undefined
        ? body.allow_debug_manual_edit
          ? 1
          : 0
        : existing.allow_debug_manual_edit
          ? 1
          : 0,
      JSON.stringify(body.optimization_config ?? existing.optimization_config),
      JSON.stringify(body.rubric_weights ?? existing.rubric_weights),
      id
    );

    writeAudit(req.user!, 'challenge_updated', id, `Updated config/toggles for "${body.title ?? existing.title}"`);

    res.json({ challenge: getChallengeById(id) });
  });

  app.delete('/api/admin/challenges/:id', requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const id = req.params.id;
    if (!getChallengeById(id)) {
      res.status(404).json({ error: 'Challenge not found.' });
      return;
    }
    if (!canEditChallenge(req.user!, id)) {
      res.status(403).json({ error: 'You can only delete challenges owned by your organization.' });
      return;
    }
    // Deleting would cascade-delete candidate sessions and scores, so refuse while in use.
    const usage = db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM sessions WHERE challenge_id = ?) AS sessions,
                (SELECT COUNT(*) FROM drive_invites WHERE assigned_challenge_id = ?) AS invites`
      )
      .get(id, id) as { sessions: number; invites: number };
    if (usage.sessions > 0 || usage.invites > 0) {
      res.status(409).json({
        error: `This challenge is used by ${usage.sessions} session(s) and ${usage.invites} invite(s); it cannot be deleted without destroying candidate results.`,
      });
      return;
    }
    db.prepare('DELETE FROM challenges WHERE id = ?').run(id);
    writeAudit(req.user!, 'challenge_deleted', id, `Deleted challenge ${id}`);
    res.json({ ok: true });
  });

  // Admin AI-Assist (Limitation 11): Drafts tests, reference solution, and 3 bug mutations, then AUTO-VALIDATES in real sandbox
  app.post('/api/admin/challenges/ai-assist', requireRole('admin'), aiLimiter, async (req: AuthedRequest, res: Response) => {
    const statement = String(req.body?.statement || '').trim();
    if (statement.length < 20) {
      res.status(400).json({ error: 'Please paste a problem statement of at least 20 characters.' });
      return;
    }

    try {
      const draft = await draftChallengeWithAIAssist(statement);
      const testObjs = draft.test_cases.map((tc, i) => ({
        ...tc,
        id: `draft-tc-${i + 1}`,
        challenge_id: 'draft',
      }));

      // Auto-validate reference JS solution passes ALL drafted tests
      const refRun = await executeInSandbox({
        language: 'javascript',
        code: draft.reference_solution_js,
        signature: draft.function_signature_js,
        testCases: testObjs,
        redactHidden: false,
      });

      const refTotal = refRun.public_total + refRun.hidden_total;
      const refPassed = refRun.public_passed + refRun.hidden_passed;
      const referenceValidated = refTotal > 0 && refPassed === refTotal;

      // Auto-validate each drafted bug mutation fails at least 1 test
      const validatedMutations = [];
      for (const bm of draft.bug_mutations) {
        let mutValidated = false;
        let failedCount = 0;
        if (bm.search_pattern && draft.reference_solution_js.includes(bm.search_pattern)) {
          const mutCode = draft.reference_solution_js.replace(bm.search_pattern, bm.replace_pattern);
          if (mutCode !== draft.reference_solution_js) {
            const mutRun = await executeInSandbox({
              language: 'javascript',
              code: mutCode,
              signature: draft.function_signature_js,
              testCases: testObjs,
              redactHidden: false,
            });
            failedCount = mutRun.results.filter((r) => !r.passed).length;
            mutValidated = failedCount > 0;
          }
        }
        validatedMutations.push({
          ...bm,
          validated: mutValidated,
          failed_tests_count: failedCount,
        });
      }

      res.json({
        draft: {
          ...draft,
          statement,
          bug_mutations: validatedMutations,
        },
        validation: {
          reference_passed: refPassed,
          reference_total: refTotal,
          reference_validated: referenceValidated,
          mutations_validated_count: validatedMutations.filter((m) => m.validated).length,
          mutations_total: validatedMutations.length,
          test_results: refRun.results,
        },
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Admin AI-Assist generation failed.',
      });
    }
  });

  // Database status & reset (platform admin only; reset additionally requires ALLOW_DB_RESET=true)
  app.get('/api/admin/db-status', requirePlatformAdmin, (_req: AuthedRequest, res: Response) => {
    res.json({ status: getTemporaryDbStatus(), reset_allowed: process.env.ALLOW_DB_RESET === 'true' });
  });

  app.post('/api/admin/db-reset', requirePlatformAdmin, async (req: AuthedRequest, res: Response) => {
    if (process.env.ALLOW_DB_RESET !== 'true') {
      res.status(403).json({ error: 'Database reset is disabled. Set ALLOW_DB_RESET=true on the server to enable it.' });
      return;
    }
    if (req.body?.confirm !== 'RESET') {
      res.status(400).json({ error: 'Confirmation required: send {"confirm":"RESET"}.' });
      return;
    }
    try {
      const actor = req.user!;
      // Keep the acting platform admin's account so they are not locked out after the wipe.
      const actorRow = db
        .prepare('SELECT id, email, name, password_hash, created_at FROM users WHERE id = ?')
        .get(actor.id) as { id: string; email: string; name: string; password_hash: string; created_at: string } | undefined;
      clearAllTables();
      await seedDatabaseIdempotent();
      if (actorRow) {
        db.prepare(
          `INSERT OR IGNORE INTO users (id, email, name, role, password_hash, org_id, is_platform_admin, created_at)
           VALUES (?, ?, ?, 'admin', ?, NULL, 1, ?)`
        ).run(actorRow.id, actorRow.email, actorRow.name, actorRow.password_hash, actorRow.created_at);
      }
      bootstrapPlatformAdmin();
      writeAudit(actor, 'db_reset', 'database', 'Cleared and re-seeded the database.', null);
      res.json({
        ok: true,
        message: 'Database cleared and re-seeded. Your platform admin account was preserved.',
        status: getTemporaryDbStatus(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to reset temporary database.',
      });
    }
  });

  // ==================== PLACEMENT DRIVES & TWILIO/EMAIL ROUTES (Evaluator & Admin Only) ====================
  function buildDriveCandidateRows(driveId: string, baseUrl: string): DriveCandidateRow[] {
    const rows = db
      .prepare(
        `SELECT di.*, ch.title AS challenge_title,
                sc.breakdown_json, sc.override_json,
                (SELECT COUNT(*) FROM turns t WHERE t.session_id = di.session_id AND t.role = 'user') AS turns_count
         FROM drive_invites di
         JOIN challenges ch ON ch.id = di.assigned_challenge_id
         LEFT JOIN scores sc ON sc.session_id = di.session_id
         WHERE di.drive_id = ?
         ORDER BY di.created_at DESC`
      )
      .all(driveId) as Array<Record<string, unknown>>;

    return rows.map((r) => {
      let sc: Scorecard | null = null;
      if (r.breakdown_json) {
        sc = JSON.parse(String(r.breakdown_json)) as Scorecard;
        if (r.override_json) {
          sc.override = JSON.parse(String(r.override_json));
          sc.total_score = sc.override!.override_total;
        }
      }
      const accessCode = String(r.access_code);
      let candidateMeta: Record<string, string> = {};
      if (r.candidate_meta_json) {
        try {
          candidateMeta = JSON.parse(String(r.candidate_meta_json));
        } catch {
          candidateMeta = {};
        }
      }
      return {
        id: String(r.id),
        drive_id: String(r.drive_id),
        candidate_name: String(r.candidate_name),
        candidate_email: String(r.candidate_email),
        candidate_phone: String(r.candidate_phone || ''),
        candidate_meta: candidateMeta,
        assigned_challenge_id: String(r.assigned_challenge_id),
        assigned_challenge_title: String(r.challenge_title),
        access_code: accessCode,
        access_url: `${baseUrl}/?code=${encodeURIComponent(accessCode)}`,
        status: r.status as DriveCandidateRow['status'],
        session_id: r.session_id ? String(r.session_id) : null,
        email_sent_at: r.email_sent_at ? String(r.email_sent_at) : null,
        sms_sent_at: r.sms_sent_at ? String(r.sms_sent_at) : null,
        email_delivery_status: String(r.email_delivery_status || 'not_sent'),
        created_at: String(r.created_at),
        total_score: sc ? sc.total_score : null,
        prompt_quality_score: sc ? sc.prompt_quality.total : null,
        prompt_improvement_score: sc ? sc.prompt_improvement.total : null,
        test_cases_score: sc ? sc.test_cases.total : null,
        debug_cases_score: sc ? sc.debug_cases.total : null,
        efficiency_index: sc ? sc.efficiency_index : null,
        token_savings_pct: sc ? sc.token_savings_pct : null,
        total_billable_tokens: sc ? sc.total_billable_tokens : null,
        turns_count: r.session_id ? Number(r.turns_count || 0) : null,
        integrity_flag: sc ? sc.integrity_flag : false,
        integrity_risk_level: sc ? sc.integrity_risk_level : null,
        archetype: sc ? sc.archetype : null,
        robustness_pass_at_3: sc ? sc.test_cases.robustness_pass_at_3 : null,
      };
    });
  }

  app.get('/api/comms/status', requireRole('evaluator', 'admin'), (_req: AuthedRequest, res: Response) => {
    res.json({ comms: getCommsConfigStatus() });
  });

  /** Loads a drive (with org name) and enforces org isolation. Sends the error response itself. */
  function loadDriveForUser(req: AuthedRequest, res: Response): Record<string, unknown> | null {
    const driveRow = db
      .prepare(
        `SELECT pd.*, org.name AS org_name
         FROM placement_drives pd
         JOIN organizations org ON org.id = pd.org_id
         WHERE pd.id = ?`
      )
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!driveRow) {
      res.status(404).json({ error: 'Placement drive not found.' });
      return null;
    }
    if (!canAccessOrg(req.user, String(driveRow.org_id))) {
      // 404 rather than 403 so drive ids from other organizations cannot be probed.
      res.status(404).json({ error: 'Placement drive not found.' });
      return null;
    }
    return driveRow;
  }

  function hydrateDrive(d: Record<string, unknown>, metrics?: PlacementDrive['metrics']): PlacementDrive {
    const activeFrom = d.active_from ? String(d.active_from) : null;
    const activeUntil = d.active_until ? String(d.active_until) : null;
    return {
      id: String(d.id),
      org_id: String(d.org_id),
      org_name: String(d.org_name),
      name: String(d.name),
      description: String(d.description || ''),
      challenge_ids: JSON.parse(String(d.challenge_ids_json || '[]')),
      status: d.status as PlacementDrive['status'],
      active_from: activeFrom,
      active_until: activeUntil,
      schedule_state: evaluateDriveSchedule(activeFrom, activeUntil).state,
      created_by: String(d.created_by),
      created_at: String(d.created_at),
      ...(metrics ? { metrics } : {}),
    };
  }

  function parseScheduleInput(
    body: Record<string, unknown> | undefined
  ): { ok: true; activeFrom: string | null; activeUntil: string | null } | { ok: false; error: string } {
    const rawFrom = body?.active_from ? String(body.active_from).trim() : '';
    const rawUntil = body?.active_until ? String(body.active_until).trim() : '';
    let activeFrom: string | null = null;
    let activeUntil: string | null = null;
    if (rawFrom) {
      const ts = Date.parse(rawFrom);
      if (Number.isNaN(ts)) return { ok: false, error: 'Invalid access open time.' };
      activeFrom = new Date(ts).toISOString();
    }
    if (rawUntil) {
      const ts = Date.parse(rawUntil);
      if (Number.isNaN(ts)) return { ok: false, error: 'Invalid access close time.' };
      activeUntil = new Date(ts).toISOString();
    }
    if (activeFrom && activeUntil && Date.parse(activeUntil) <= Date.parse(activeFrom)) {
      return { ok: false, error: 'Access close time must be after access open time.' };
    }
    return { ok: true, activeFrom, activeUntil };
  }

  function buildInviteJob(
    driveRow: Record<string, unknown>,
    inv: { id: string; candidate_name: string; candidate_email: string; candidate_phone: string; challenge_title: string; access_code: string },
    baseUrl: string
  ): InviteDispatchParams {
    return {
      driveId: String(driveRow.id),
      inviteId: inv.id,
      orgName: String(driveRow.org_name),
      driveName: String(driveRow.name),
      candidateName: inv.candidate_name,
      candidateEmail: inv.candidate_email,
      candidatePhone: inv.candidate_phone,
      challengeTitle: inv.challenge_title,
      accessCode: inv.access_code,
      baseUrl,
      activeFrom: driveRow.active_from ? String(driveRow.active_from) : null,
      activeUntil: driveRow.active_until ? String(driveRow.active_until) : null,
    };
  }

  app.get('/api/drives', requireRole('evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const baseUrl = getAppBaseUrl(req.headers.origin);
    const scope = orgScope(req.user!);
    const driveRows = (
      scope
        ? db
            .prepare(
              `SELECT pd.*, org.name AS org_name
               FROM placement_drives pd
               JOIN organizations org ON org.id = pd.org_id
               WHERE pd.org_id = ?
               ORDER BY pd.created_at DESC`
            )
            .all(scope)
        : db
            .prepare(
              `SELECT pd.*, org.name AS org_name
               FROM placement_drives pd
               JOIN organizations org ON org.id = pd.org_id
               ORDER BY pd.created_at DESC`
            )
            .all()
    ) as Array<Record<string, unknown>>;

    const drives: PlacementDrive[] = driveRows.map((d) =>
      hydrateDrive(d, computeDriveMetrics(buildDriveCandidateRows(String(d.id), baseUrl)))
    );

    res.json({ drives, comms: getCommsConfigStatus() });
  });

  app.get('/api/drives/template.xlsx', requireRole('evaluator', 'admin'), async (_req: AuthedRequest, res: Response) => {
    try {
      const buf = await generateCandidateTemplateExcelBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="promptproof-candidates-template.xlsx"');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate template.' });
    }
  });

  app.post('/api/drives', requireRole('evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const name = String(req.body?.name || '').trim().slice(0, 160);
    const description = String(req.body?.description || '').trim().slice(0, 2000);
    const rawIds = Array.isArray(req.body?.challenge_ids)
      ? req.body.challenge_ids.map((x: unknown) => String(x))
      : [];

    if (name.length < 3) {
      res.status(400).json({ error: 'Drive name must be at least 3 characters.' });
      return;
    }

    const sched = parseScheduleInput(req.body);
    if (!sched.ok) {
      res.status(400).json({ error: sched.error });
      return;
    }

    // Platform admins without an org may target an org explicitly.
    const orgId = req.user!.org_id || (req.user!.is_platform_admin ? String(req.body?.org_id || '') : '');
    const orgRow = orgId
      ? (db.prepare('SELECT id, name FROM organizations WHERE id = ?').get(orgId) as { id: string; name: string } | undefined)
      : undefined;
    if (!orgRow) {
      res.status(400).json({ error: 'Your account is not linked to an organization, so drives cannot be created.' });
      return;
    }

    const allowed = (db.prepare('SELECT id, org_id FROM challenges').all() as Array<{ id: string; org_id: string | null }>)
      .filter((c) => !c.org_id || c.org_id === orgRow.id)
      .map((c) => c.id);
    const validSet = new Set(allowed);
    const chosenIds = Array.from(new Set(rawIds.filter((id: string) => validSet.has(id))));
    if (chosenIds.length === 0) {
      res.status(400).json({ error: 'Select at least one valid challenge for random assignment.' });
      return;
    }

    const driveId = `drive-${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO placement_drives (id, org_id, name, description, challenge_ids_json, status, active_from, active_until, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
    ).run(driveId, orgRow.id, name, description, JSON.stringify(chosenIds), sched.activeFrom, sched.activeUntil, req.user!.name, now);

    writeAudit(
      req.user!,
      'placement_drive_created',
      driveId,
      `Created placement drive "${name}" with ${chosenIds.length} challenges in random pool.`,
      orgRow.id
    );

    const driveRow = db
      .prepare(`SELECT pd.*, org.name AS org_name FROM placement_drives pd JOIN organizations org ON org.id = pd.org_id WHERE pd.id = ?`)
      .get(driveId) as Record<string, unknown>;
    emitDriveEvent(driveId, { kind: 'schedule', status: 'created' });
    res.status(201).json({ drive: hydrateDrive(driveRow, computeDriveMetrics([])) });
  });

  app.patch('/api/drives/:id/schedule', requireRole('evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const driveRow = loadDriveForUser(req, res);
    if (!driveRow) return;

    const sched = parseScheduleInput(req.body);
    if (!sched.ok) {
      res.status(400).json({ error: sched.error });
      return;
    }

    db.prepare('UPDATE placement_drives SET active_from = ?, active_until = ? WHERE id = ?').run(
      sched.activeFrom,
      sched.activeUntil,
      String(driveRow.id)
    );
    writeAudit(
      req.user!,
      'placement_drive_schedule',
      String(driveRow.id),
      `Updated access window: ${sched.activeFrom ?? 'now'} → ${sched.activeUntil ?? 'open-ended'}`,
      String(driveRow.org_id)
    );
    const state = evaluateDriveSchedule(sched.activeFrom, sched.activeUntil).state;
    emitDriveEvent(String(driveRow.id), { kind: 'schedule', status: state });
    res.json({ ok: true, active_from: sched.activeFrom, active_until: sched.activeUntil, schedule_state: state });
  });

  app.get('/api/drives/:id', requireRole('evaluator', 'admin'), async (req: AuthedRequest, res: Response) => {
    const driveRow = loadDriveForUser(req, res);
    if (!driveRow) return;

    const baseUrl = getAppBaseUrl(req.headers.origin);
    const candidates = buildDriveCandidateRows(String(driveRow.id), baseUrl);

    // Attach scannable QR code data URLs for every candidate invite
    await Promise.all(
      candidates.map(async (c) => {
        c.qr_data_url = await generateAccessQrDataUrl(c.access_url);
      })
    );

    res.json({
      drive: hydrateDrive(driveRow),
      candidates,
      metrics: computeDriveMetrics(candidates),
      outbox: listDriveOutbox(String(driveRow.id), 100),
      comms: getCommsConfigStatus(),
    });
  });

  app.post('/api/drives/:id/candidates', requireRole('evaluator', 'admin'), async (req: AuthedRequest, res: Response) => {
    const driveRow = loadDriveForUser(req, res);
    if (!driveRow) return;

    const excelBase64 = typeof req.body?.excel_base64 === 'string' ? req.body.excel_base64.trim() : '';
    const rawText = String(req.body?.csv_text || '').trim();
    const autoDispatch = req.body?.auto_dispatch !== false;

    if (!excelBase64 && !rawText) {
      res.status(400).json({
        error: 'Upload an Excel (.xlsx) or CSV file, or paste candidate rows (Name, Email, optional Phone).',
      });
      return;
    }

    let parsed;
    if (excelBase64) {
      try {
        const cleanB64 = excelBase64.replace(/^data:[^;]+;base64,/i, '');
        const buffer = Buffer.from(cleanB64, 'base64');
        parsed = await parseCandidateExcelBuffer(buffer);
      } catch (err) {
        res.status(400).json({
          error: `Could not parse Excel file: ${err instanceof Error ? err.message : 'invalid .xlsx format'}`,
        });
        return;
      }
    } else {
      parsed = parseCandidateListInput(rawText);
    }

    const maxRoster = Number(process.env.MAX_ROSTER_UPLOAD || 2000);
    if (parsed.candidates.length > maxRoster) {
      res.status(400).json({ error: `Roster too large: ${parsed.candidates.length} rows (max ${maxRoster} per upload).` });
      return;
    }
    if (parsed.candidates.length === 0) {
      res.status(400).json({
        error: 'No valid candidate emails found in the uploaded file or list.',
        skipped: parsed.skipped,
      });
      return;
    }

    const challengeIds = JSON.parse(String(driveRow.challenge_ids_json || '[]')) as string[];
    const existingEmails = new Set(
      (
        db
          .prepare('SELECT LOWER(candidate_email) AS email FROM drive_invites WHERE drive_id = ?')
          .all(String(driveRow.id)) as Array<{ email: string }>
      ).map((r) => r.email)
    );
    const existingCodes = new Set(
      (db.prepare('SELECT access_code FROM drive_invites').all() as Array<{ access_code: string }>).map(
        (r) => r.access_code
      )
    );

    const freshCandidates = parsed.candidates.filter((c) => !existingEmails.has(c.email));
    if (freshCandidates.length === 0) {
      res.status(400).json({
        error: 'All candidates in this upload are already registered in this placement drive.',
        skipped: parsed.skipped,
      });
      return;
    }

    const assignments = assignRandomChallenges(freshCandidates, challengeIds, secureRandom);
    const now = new Date().toISOString();
    const baseUrl = getAppBaseUrl(req.headers.origin);

    const createdInvites: Array<{
      id: string;
      candidate_name: string;
      candidate_email: string;
      candidate_phone: string;
      candidate_meta: Record<string, string>;
      challenge_id: string;
      challenge_title: string;
      access_code: string;
    }> = [];

    const challengeTitles = new Map<string, string>();
    for (const cid of challengeIds) {
      const ch = getChallengeById(cid);
      if (ch) challengeTitles.set(cid, ch.title);
    }

    const insertTx = db.transaction(() => {
      for (const { item, challengeId } of assignments) {
        const inviteId = `inv-${crypto.randomBytes(6).toString('hex')}`;
        const accessCode = generateUniqueAccessCode(existingCodes, secureRandom);
        const metaJson = JSON.stringify(item.metadata || {});
        db.prepare(
          `INSERT INTO drive_invites (
            id, drive_id, candidate_name, candidate_email, candidate_phone, candidate_meta_json,
            assigned_challenge_id, access_code, status, session_id,
            email_sent_at, sms_sent_at, email_delivery_status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, 'not_sent', ?)`
        ).run(
          inviteId,
          String(driveRow.id),
          item.name.slice(0, 160),
          item.email,
          item.phone,
          metaJson,
          challengeId,
          accessCode,
          now
        );
        createdInvites.push({
          id: inviteId,
          candidate_name: item.name,
          candidate_email: item.email,
          candidate_phone: item.phone,
          candidate_meta: item.metadata || {},
          challenge_id: challengeId,
          challenge_title: challengeTitles.get(challengeId) || challengeId,
          access_code: accessCode,
        });
      }
    });
    insertTx();

    // Sending happens in the background (rate-limited); progress streams live to the dashboard.
    const queuedCount = autoDispatch
      ? queueInviteDispatch(createdInvites.map((inv) => buildInviteJob(driveRow, inv, baseUrl)))
      : 0;

    writeAudit(
      req.user!,
      'drive_candidates_uploaded',
      String(driveRow.id),
      `Uploaded ${createdInvites.length} candidate(s) with randomized problems & unique access codes (queued for delivery: ${queuedCount}).`,
      String(driveRow.org_id)
    );
    emitDriveEvent(String(driveRow.id), { kind: 'candidates_added', status: String(createdInvites.length) });

    res.status(201).json({
      added_count: createdInvites.length,
      dispatched_count: queuedCount,
      dispatch_mode: 'background',
      skipped: parsed.skipped,
      invites: createdInvites,
    });
  });

  app.post('/api/drives/:id/dispatch', requireRole('evaluator', 'admin'), async (req: AuthedRequest, res: Response) => {
    const driveRow = loadDriveForUser(req, res);
    if (!driveRow) return;

    const inviteIds: string[] | null = Array.isArray(req.body?.invite_ids)
      ? req.body.invite_ids.map((x: unknown) => String(x))
      : null;

    const allInvites = db
      .prepare(
        `SELECT di.*, ch.title AS challenge_title
         FROM drive_invites di
         JOIN challenges ch ON ch.id = di.assigned_challenge_id
         WHERE di.drive_id = ?`
      )
      .all(String(driveRow.id)) as Array<Record<string, unknown>>;

    const resendable = (s: string) => ['not_sent', 'failed', 'not_configured', 'bounced', 'undelivered'].includes(s.split(':')[0]);
    const targets = (inviteIds
      ? allInvites.filter((i) => inviteIds.includes(String(i.id)))
      : allInvites.filter((i) => String(i.status) === 'pending' || resendable(String(i.email_delivery_status)))
    ).filter((i) => !isInviteQueued(String(i.id)));

    if (targets.length === 0) {
      res.json({ dispatched_count: 0, message: 'No matching pending invites to dispatch.' });
      return;
    }

    const baseUrl = getAppBaseUrl(req.headers.origin);
    const queued = queueInviteDispatch(
      targets.map((inv) =>
        buildInviteJob(
          driveRow,
          {
            id: String(inv.id),
            candidate_name: String(inv.candidate_name),
            candidate_email: String(inv.candidate_email),
            candidate_phone: String(inv.candidate_phone || ''),
            challenge_title: String(inv.challenge_title),
            access_code: String(inv.access_code),
          },
          baseUrl
        )
      )
    );

    writeAudit(
      req.user!,
      'drive_invites_dispatched',
      String(driveRow.id),
      `Queued ${queued} invite(s) for email${getCommsConfigStatus().twilio_sms_configured ? '/SMS' : ''} delivery.`,
      String(driveRow.org_id)
    );

    res.status(202).json({
      dispatched_count: queued,
      dispatch_mode: 'background',
      comms: getCommsConfigStatus(),
    });
  });

  app.post('/api/drives/:id/status-email', requireRole('evaluator', 'admin'), async (req: AuthedRequest, res: Response) => {
    const driveRow = loadDriveForUser(req, res);
    if (!driveRow) return;

    const inviteId = String(req.body?.invite_id || '');
    const subject = String(req.body?.subject || '').trim().slice(0, 200);
    const message = String(req.body?.message || '').trim().slice(0, 5000);
    const sendSms = Boolean(req.body?.send_sms);

    if (!inviteId || !subject || !message) {
      res.status(400).json({ error: 'invite_id, subject, and message are required.' });
      return;
    }

    const inv = db
      .prepare('SELECT * FROM drive_invites WHERE id = ? AND drive_id = ?')
      .get(inviteId, String(driveRow.id)) as Record<string, unknown> | undefined;

    if (!inv) {
      res.status(404).json({ error: 'Candidate invite not found in this drive.' });
      return;
    }

    const outbox = await sendStatusUpdateEmail({
      driveId: String(driveRow.id),
      inviteId: String(inv.id),
      recipientEmail: String(inv.candidate_email),
      recipientPhone: String(inv.candidate_phone || ''),
      subject: `[${String(driveRow.org_name)}] ${subject}`,
      bodyText: `Hello ${String(inv.candidate_name)},\n\n${message}\n\nDrive: ${String(driveRow.name)}\nAccess Code: ${String(inv.access_code)}\n\n— ${String(driveRow.org_name)} Recruiting Team`,
      sendSmsIfAvailable: sendSms,
    });

    writeAudit(
      req.user!,
      'candidate_status_email',
      String(inv.id),
      `Sent "${subject}" to ${String(inv.candidate_email)} (${outbox.delivery_status}).`,
      String(driveRow.org_id)
    );

    res.json({ ok: true, outbox });
  });

  // ==================== CALIBRATION ROUTES (Evaluator & Admin) ====================
  // Human gold labels are reference data; judge scores exist ONLY after a live judge run.
  function loadCalibration() {
    const rows = db.prepare('SELECT * FROM calibration_prompts ORDER BY id ASC').all() as Array<
      Record<string, unknown>
    >;
    const prompts = rows.map((r) => {
      const evaluatedAt = r.judge_evaluated_at ? String(r.judge_evaluated_at) : null;
      return {
        id: String(r.id),
        title: String(r.title),
        challenge_title: String(r.challenge_title),
        prompt_text: String(r.prompt_text),
        human_scores: JSON.parse(String(r.human_scores_json)),
        human_total: Number(r.human_total),
        judge_scores: evaluatedAt ? JSON.parse(String(r.judge_scores_json)) : {},
        judge_total: evaluatedAt ? Number(r.judge_total) : null,
        judge_evaluated_at: evaluatedAt,
        notes: String(r.notes),
      };
    });

    const evaluated = prompts.filter((p) => p.judge_total !== null) as Array<(typeof prompts)[number] & { judge_total: number }>;
    const n = evaluated.length;
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const mae = n > 0 ? r2(evaluated.reduce((s, p) => s + Math.abs(p.human_total - p.judge_total), 0) / n) : null;
    const withinTwo =
      n > 0 ? Math.round((evaluated.filter((p) => Math.abs(p.human_total - p.judge_total) <= 2).length / n) * 100) : null;

    let pearsonR: number | null = null;
    if (n >= 3) {
      const meanH = evaluated.reduce((s, p) => s + p.human_total, 0) / n;
      const meanJ = evaluated.reduce((s, p) => s + p.judge_total, 0) / n;
      let num = 0;
      let denH = 0;
      let denJ = 0;
      for (const p of evaluated) {
        const dh = p.human_total - meanH;
        const dj = p.judge_total - meanJ;
        num += dh * dj;
        denH += dh * dh;
        denJ += dj * dj;
      }
      pearsonR = denH > 0 && denJ > 0 ? Math.round((num / Math.sqrt(denH * denJ)) * 1000) / 1000 : null;
    }

    return {
      prompts,
      metrics: {
        count: prompts.length,
        evaluated_count: n,
        mae,
        within_2pt_pct: withinTwo,
        pearson_r: pearsonR,
        last_evaluated_at:
          evaluated.map((p) => p.judge_evaluated_at!).sort().slice(-1)[0] ?? null,
      },
    };
  }

  async function evaluateCalibrationPrompt(row: Record<string, unknown>) {
    const { dimensions, injectionDetected } = await runHybridPromptJudge({
      challengeTitle: String(row.challenge_title),
      userTurns: [{ turn_index: 1, content: String(row.prompt_text) }],
    });
    const judgeScores: Record<string, number> = {};
    let judgeTotal = 0;
    for (const d of dimensions) {
      judgeScores[d.key] = d.total;
      judgeTotal += d.total;
    }
    judgeTotal = Math.round(judgeTotal * 100) / 100;
    db.prepare(
      'UPDATE calibration_prompts SET judge_scores_json = ?, judge_total = ?, judge_evaluated_at = ? WHERE id = ?'
    ).run(JSON.stringify(judgeScores), judgeTotal, new Date().toISOString(), row.id);
    return { judgeScores, judgeTotal, dimensions, injectionDetected };
  }

  app.get('/api/calibration', requireRole('evaluator', 'admin'), (_req: AuthedRequest, res: Response) => {
    res.json(loadCalibration());
  });

  app.post('/api/calibration/:id/evaluate', requireRole('evaluator', 'admin'), aiLimiter, async (req: AuthedRequest, res: Response) => {
    const row = db.prepare('SELECT * FROM calibration_prompts WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Calibration prompt not found.' });
      return;
    }

    try {
      const result = await evaluateCalibrationPrompt(row);
      res.json({
        id: row.id,
        judge_scores: result.judgeScores,
        judge_total: result.judgeTotal,
        dimensions: result.dimensions,
        injection_detected: result.injectionDetected,
        ...loadCalibration(),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Live calibration run failed.' });
    }
  });

  // ==================== SESSION LIFECYCLE ROUTES ====================
  app.post('/api/sessions', requireAuth, (req: AuthedRequest, res: Response) => {
    const challengeId = String(req.body?.challenge_id || '');
    const language = (req.body?.language === 'python' ? 'python' : 'javascript') as SupportedLanguage;
    const candidateName = req.user!.name;
    const candidateId = req.user!.id;

    const challenge = getChallengeById(challengeId);
    if (!challenge || !challengeVisibleTo(req.user, challengeOrgId(challengeId))) {
      res.status(404).json({ error: 'Challenge not found.' });
      return;
    }

    const sessionId = `sess-${crypto.randomBytes(8).toString('hex')}`;
    const seed = crypto.randomInt(1000, 9999);
    const now = new Date();
    const deadlineAt = new Date(now.getTime() + challenge.time_limit_minutes * 60 * 1000).toISOString();
    const starter = language === 'python' ? challenge.starter_code_py : challenge.starter_code_js;

    db.prepare(
      `INSERT INTO sessions (
        id, challenge_id, candidate_id, candidate_name, persona_key, language, phase, status,
        seed, deadline_at, current_code, last_seen_code, rolling_summary, summarized_up_to_turn,
        pre_debug_code, root_cause_statement, root_cause_submitted_at, resumed_count,
        last_autosaved_at, created_at
      ) VALUES (?, ?, ?, ?, NULL, ?, 'generate', 'active', ?, ?, ?, '', '', 0, '', '', NULL, 0, ?, ?)`
    ).run(sessionId, challenge.id, candidateId, candidateName, language, seed, deadlineAt, starter, now.toISOString(), now.toISOString());

    const sessionRow = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as Record<string, unknown>;
    const session = hydrateSession(sessionRow);

    res.status(201).json({
      session,
      challenge: redactChallengeForCandidate(challenge),
      turns: [],
      code_versions: [],
      executions: [],
      integrity_events: [],
      token_stats: computeTokenStats([], challenge.token_budget),
    });
  });

  app.get('/api/sessions/:id', (req: AuthedRequest, res: Response) => {
    const loaded = loadSessionRow(req, res, 'read');
    if (!loaded) return;
    const sessionRow = loaded.row;

    if (req.query.resume === '1' && sessionRow.status === 'active' && loaded.access === 'owner') {
      db.prepare('UPDATE sessions SET resumed_count = resumed_count + 1 WHERE id = ?').run(req.params.id);
      sessionRow.resumed_count = Number(sessionRow.resumed_count) + 1;
    }

    const session = hydrateSession(sessionRow);
    const isAdminOrEval = loaded.access === 'reviewer';

    const challenge = getChallengeById(session.challenge_id);
    if (!challenge) {
      res.status(404).json({ error: 'Challenge missing for session.' });
      return;
    }

    const turns = getSessionTurns(session.id);
    const versions = getSessionVersions(session.id);
    const executions = getSessionExecutions(session.id);
    const integrityEvents = isAdminOrEval ? getSessionIntegrityEvents(session.id) : [];

    const scoreRow = db.prepare('SELECT breakdown_json, override_json FROM scores WHERE session_id = ?').get(session.id) as
      | { breakdown_json: string; override_json: string | null }
      | undefined;
    let scorecard: Scorecard | null = null;
    if (scoreRow) {
      const parsed = JSON.parse(scoreRow.breakdown_json) as Scorecard;
      if (scoreRow.override_json) {
        parsed.override = JSON.parse(scoreRow.override_json);
        parsed.total_score = parsed.override!.override_total;
      }
      scorecard = isAdminOrEval ? parsed : sanitizeScorecardForCandidate(parsed);
    }

    res.json({
      session: sessionForViewer(session, isAdminOrEval),
      challenge: isAdminOrEval ? challenge : redactChallengeForCandidate(challenge),
      turns,
      code_versions: versions,
      executions,
      integrity_events: integrityEvents,
      token_stats: computeTokenStats(turns, challenge.token_budget),
      scorecard,
    });
  });

  // Autosave heartbeat (every 5s from client)
  app.post('/api/sessions/:id/autosave', (req: AuthedRequest, res: Response) => {
    const now = new Date().toISOString();
    if (!loadSessionRow(req, res, 'write')) return;
    db.prepare('UPDATE sessions SET last_autosaved_at = ? WHERE id = ?').run(now, req.params.id);
    io.to(`session:${req.params.id}`).emit('session:autosave', { session_id: req.params.id, saved_at: now });
    res.json({ saved_at: now });
  });

  // Token Coach one-click prompt compression via fast Groq model
  app.post('/api/sessions/:id/compress-prompt', aiLimiter, async (req: AuthedRequest, res: Response) => {
    const rawDraft = String(req.body?.draft || '').trim().slice(0, 20_000);
    if (!rawDraft) {
      res.status(400).json({ error: 'Prompt draft is empty.' });
      return;
    }
    const draftGuard = guardCandidatePrompt(rawDraft);
    if (draftGuard.action === 'block') {
      res.status(422).json({ error: draftGuard.userMessage, guardrail: { action: 'block', findings: draftGuard.findings } });
      return;
    }
    const draft = draftGuard.text;
    const loaded = loadSessionRow(req, res, 'write');
    if (!loaded) return;
    const challenge = getChallengeById(String(loaded.row.challenge_id));

    try {
      const result = await compressPromptWithFastModel({
        draft,
        challengeTitle: challenge?.title || 'Coding Challenge',
      });
      const diff = computeUnifiedDiff(draft, result.compressed, 'original_prompt.txt', 'compressed_prompt.txt');
      res.json({ ...result, diff });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Prompt compression failed.' });
    }
  });

  // Chat with AI Assistant (with L1-L5 optimization, real Groq call, shadow baseline token accounting)
  app.post('/api/sessions/:id/chat', aiLimiter, async (req: AuthedRequest, res: Response) => {
    const loaded = loadSessionRow(req, res, 'write');
    if (!loaded) return;
    const sessionRow = loaded.row;

    const session = hydrateSession(sessionRow);
    if (session.status !== 'active') {
      res.status(400).json({ error: 'Session is already completed.' });
      return;
    }
    if (sessionPastDeadline(sessionRow)) {
      res.status(403).json({ error: 'Time is up for this assessment. Please submit your work.' });
      return;
    }

    const challenge = getChallengeById(session.challenge_id);
    if (!challenge) {
      res.status(404).json({ error: 'Challenge not found.' });
      return;
    }

    // Limitation 4: Require root-cause statement before asking AI to fix in Debug phase!
    if (session.phase === 'debug' && !session.root_cause_submitted_at) {
      res.status(403).json({
        error: 'Submit a one-line Root Cause diagnosis first before asking the AI to fix the injected bug.',
      });
      return;
    }

    const rawPrompt = String(req.body?.message || '').trim();
    if (!rawPrompt) {
      res.status(400).json({ error: 'Prompt message cannot be empty.' });
      return;
    }
    if (rawPrompt.length > 20_000) {
      res.status(400).json({ error: 'Prompt is too long (max 20,000 characters).' });
      return;
    }

    // ---- Input guardrails (exfiltration, jailbreak, grading manipulation, harmful, sandbox escape, secrets)
    const inputGuard = guardCandidatePrompt(rawPrompt);
    if (inputGuard.findings.length > 0) {
      recordGuardrailEvent(session.id, inputGuard.findings, inputGuard.action === 'block' ? 'Blocked prompt' : 'Redacted prompt', rawPrompt);
    }
    if (inputGuard.action === 'block') {
      res.status(422).json({
        error: inputGuard.userMessage,
        guardrail: { action: 'block', findings: inputGuard.findings },
      });
      return;
    }
    // Secrets never reach the model or the database.
    const prompt = inputGuard.text;

    // ---- Absolute spend ceiling (protects cost even when the advisory budget is exceeded)
    const spendCapMultiplier = Math.max(1, Number(process.env.AI_SPEND_CAP_MULTIPLIER || 3));
    const spentSoFar = getSessionTurns(session.id).reduce((s, t) => s + t.billable_tokens, 0);
    if (spentSoFar >= challenge.token_budget * spendCapMultiplier) {
      res.status(402).json({
        error: `Guardrail: this session has used ${spendCapMultiplier}× its token budget, so the assistant is paused. Run tests, debug manually or submit.`,
        guardrail: { action: 'block', findings: [{ code: 'spend_cap', severity: 'medium', message: 'Spend ceiling reached.' }] },
      });
      return;
    }

    const existingTurns = getSessionTurns(session.id);
    const currentStats = computeTokenStats(existingTurns, challenge.token_budget);

    // Limitation 3: Advisory warnings by default; hard-stop ONLY when admin enabled hard_token_stop
    if (challenge.hard_token_stop && currentStats.remaining_tokens <= 0) {
      res.status(402).json({
        error: 'Token budget exhausted and hard-stop mode is enabled by the administrator.',
      });
      return;
    }

    // Check prompt injection (Limitation 6) — log as integrity evidence, never obey
    const nextUserTurnIdx = existingTurns.length + 1;
    const inj = detectPromptInjection([{ turn_index: nextUserTurnIdx, content: prompt }]);
    if (inj.detected) {
      db.prepare(
        `INSERT INTO integrity_events (id, session_id, event_type, severity, details, metadata_json, created_at)
         VALUES (?, ?, 'prompt_injection', 'high', ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        session.id,
        `Prompt injection pattern detected in Turn ${nextUserTurnIdx}: ${inj.matches[0]?.label}`,
        JSON.stringify({ turn_index: nextUserTurnIdx, matches: inj.matches }),
        new Date().toISOString()
      );
    }

    const executions = getSessionExecutions(session.id);
    const latestResults = executions.length > 0 ? executions[executions.length - 1].results : [];

    // Assemble optimized L1-L5 context + naive baseline
    let rollingSummary = session.rolling_summary;
    let summarizedUpTo = session.summarized_up_to_turn;

    const preAssemble = assembleOptimizedContext({
      challengeTitle: challenge.title,
      challengeStatement: challenge.statement,
      language: session.language,
      turns: existingTurns,
      rollingSummary,
      summarizedUpToTurn: summarizedUpTo,
      currentCode: session.current_code,
      lastSeenCode: session.last_seen_code,
      latestTestResults: latestResults,
      newUserPrompt: prompt,
      phase: session.phase,
      rootCauseStatement: session.phase === 'debug' ? session.root_cause_statement : undefined,
      config: challenge.optimization_config,
    });

    // Trigger real L2 rolling summary via fast model if threshold exceeded
    if (preAssemble.needsSummaryUpdate && preAssemble.turnsToSummarize.length > 0) {
      try {
        const turnsBlob = preAssemble.turnsToSummarize
          .map((t) => `[Turn ${t.turn_index} ${t.role}]: ${t.content.slice(0, 600)}`)
          .join('\n');
        rollingSummary = await generateRollingSummary(turnsBlob);
        summarizedUpTo = preAssemble.turnsToSummarize[preAssemble.turnsToSummarize.length - 1].turn_index;
        db.prepare('UPDATE sessions SET rolling_summary = ?, summarized_up_to_turn = ? WHERE id = ?').run(
          rollingSummary,
          summarizedUpTo,
          session.id
        );
      } catch {
        // Proceed smoothly if fast-model summary transiently errors
      }
    }

    const assembled = assembleOptimizedContext({
      challengeTitle: challenge.title,
      challengeStatement: challenge.statement,
      language: session.language,
      turns: existingTurns,
      rollingSummary,
      summarizedUpToTurn: summarizedUpTo,
      currentCode: session.current_code,
      lastSeenCode: session.last_seen_code,
      latestTestResults: latestResults,
      newUserPrompt: prompt,
      phase: session.phase,
      rootCauseStatement: session.phase === 'debug' ? session.root_cause_statement : undefined,
      config: challenge.optimization_config,
    });

    try {
      const priorUserTurns = existingTurns
        .filter((t) => t.role === 'user')
        .map((t) => ({ turn_index: t.turn_index, content: t.content }));

      const guardedSystemInstruction = hardenSystemInstruction(assembled.systemInstruction, {
        language: session.language,
        challengeTitle: challenge.title,
      });
      const [rawAiResult, llmTurnScore, exactUserPromptTokens] = await Promise.all([
        generateCandidateAssistance({
          systemInstruction: guardedSystemInstruction,
          optimizedContentsText: assembled.optimizedContentsText,
          naiveFullText: assembled.naiveFullText,
          l1CacheEnabled: challenge.optimization_config.l1_cached_context,
          turnIndex: Math.ceil(nextUserTurnIdx / 2),
        }),
        scoreSinglePromptTurnWithLLM({
          challengeTitle: challenge.title,
          phase: session.phase,
          promptText: prompt,
          turnIndex: nextUserTurnIdx,
        }),
        countTokensExact(prompt),
      ]);

      // ---- Output guardrails (hidden-test / system-prompt leakage, unsafe code, size cap)
      const outputGuard = guardAssistantOutput({
        text: rawAiResult.text,
        code: rawAiResult.code,
        hiddenTests: challenge.test_cases.filter((tc) => tc.is_hidden),
        systemInstruction: guardedSystemInstruction,
        extractCode: extractCodeBlock,
      });
      if (outputGuard.findings.length > 0) {
        recordGuardrailEvent(session.id, outputGuard.findings, 'Filtered assistant reply', '');
      }
      const aiResult = { ...rawAiResult, text: outputGuard.text, code: outputGuard.code };

      const turnPromptScore = scoreSinglePromptTurn({
        turnIndex: nextUserTurnIdx,
        phase: session.phase,
        content: prompt,
        promptTokens: exactUserPromptTokens,
        previousUserTurns: priorUserTurns,
        llmScores: llmTurnScore,
      });

      const now = new Date().toISOString();
      const userTurnId = crypto.randomUUID();
      const asstTurnId = crypto.randomUUID();

      db.prepare(
        `INSERT INTO turns (id, session_id, turn_index, role, phase, content, code_extracted, tokens_in, tokens_out, cache_read, cache_write, billable_tokens, naive_tokens, optimized_tokens, model, fallback_used, latency_ms, layers_applied_json, prompt_score_json, created_at)
         VALUES (?, ?, ?, 'user', ?, ?, NULL, ?, 0, 0, 0, 0, 0, 0, ?, 0, 0, '[]', ?, ?)`
      ).run(
        userTurnId,
        session.id,
        nextUserTurnIdx,
        session.phase,
        prompt,
        exactUserPromptTokens,
        aiResult.model,
        JSON.stringify(turnPromptScore),
        now
      );

      db.prepare(
        `INSERT INTO turns (id, session_id, turn_index, role, phase, content, code_extracted, tokens_in, tokens_out, cache_read, cache_write, billable_tokens, naive_tokens, optimized_tokens, model, fallback_used, latency_ms, layers_applied_json, created_at)
         VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        asstTurnId,
        session.id,
        nextUserTurnIdx + 1,
        session.phase,
        aiResult.text,
        aiResult.code,
        aiResult.tokens_in,
        aiResult.tokens_out,
        aiResult.cache_read,
        aiResult.cache_write,
        aiResult.billable_tokens,
        aiResult.naive_tokens,
        aiResult.optimized_tokens,
        aiResult.model,
        aiResult.fallback_used ? 1 : 0,
        aiResult.latency_ms,
        JSON.stringify(assembled.layersApplied),
        now
      );

      db.prepare(
        `INSERT INTO token_ledger (id, session_id, turn_id, operation, model, tokens_in, tokens_out, cache_read, cache_write, billable_tokens, naive_tokens, optimized_tokens, created_at)
         VALUES (?, ?, ?, 'chat_generate', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        session.id,
        asstTurnId,
        aiResult.model,
        aiResult.tokens_in,
        aiResult.tokens_out,
        aiResult.cache_read,
        aiResult.cache_write,
        aiResult.billable_tokens,
        aiResult.naive_tokens,
        aiResult.optimized_tokens,
        now
      );

      let nextPhase = session.phase;
      if (session.phase === 'generate') nextPhase = 'iterate';

      let updatedCode = session.current_code;
      if (aiResult.code) {
        const versions = getSessionVersions(session.id);
        const versionNum = versions.length + 1;
        const diff = computeUnifiedDiff(
          session.current_code,
          aiResult.code,
          `v${versionNum - 1}`,
          `v${versionNum}`
        );
        const source = session.phase === 'debug' ? 'ai_fix' : 'ai_generate';
        db.prepare(
          `INSERT INTO code_versions (id, session_id, version_num, phase, code, diff, source, turn_id, public_passed, public_total, hidden_passed, hidden_total, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)`
        ).run(crypto.randomUUID(), session.id, versionNum, nextPhase, aiResult.code, diff, source, asstTurnId, now);
        updatedCode = aiResult.code;
      }

      db.prepare(
        `UPDATE sessions SET phase = ?, current_code = ?, last_seen_code = ?, last_autosaved_at = ? WHERE id = ?`
      ).run(nextPhase, updatedCode, updatedCode, now, session.id);

      const updatedTurns = getSessionTurns(session.id);
      const tokenStats = computeTokenStats(updatedTurns, challenge.token_budget);
      const highConsumptionAlert =
        currentStats.remaining_tokens > 0 && aiResult.billable_tokens > currentStats.remaining_tokens * 0.25;

      io.to(`session:${session.id}`).emit('session:tokens', {
        session_id: session.id,
        token_stats: tokenStats,
        high_consumption_alert: highConsumptionAlert,
        last_request_billable: aiResult.billable_tokens,
      });
      emitCohortChanged(session.id, 'progress');

      res.json({
        turns: updatedTurns,
        code_versions: getSessionVersions(session.id),
        current_code: updatedCode,
        phase: nextPhase,
        token_stats: tokenStats,
        high_consumption_alert: highConsumptionAlert,
        fallback_used: aiResult.fallback_used,
        model_used: aiResult.model,
        injection_flagged: inj.detected,
        guardrail: {
          action: inputGuard.action === 'redact' || outputGuard.findings.length > 0 ? 'filtered' : 'allow',
          notices: [
            ...inputGuard.findings.map((f) => f.message),
            ...outputGuard.notices,
          ],
        },
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'AI assistant call failed.',
      });
    }
  });

  // Manual code edit in Debug phase (only allowed after Root Cause submitted + admin toggle enabled)
  app.post('/api/sessions/:id/code', (req: AuthedRequest, res: Response) => {
    const loaded = loadSessionRow(req, res, 'write');
    if (!loaded) return;
    const sessionRow = loaded.row;
    if (sessionRow.status !== 'active' || sessionPastDeadline(sessionRow)) {
      res.status(403).json({ error: 'This assessment is closed for edits.' });
      return;
    }
    const session = hydrateSession(sessionRow);
    const challenge = getChallengeById(session.challenge_id);
    if (!challenge) {
      res.status(404).json({ error: 'Challenge not found.' });
      return;
    }

    if (session.phase !== 'debug' || !challenge.allow_debug_manual_edit || !session.root_cause_submitted_at) {
      res.status(403).json({
        error: 'Manual editing is only permitted during the Debug phase after submitting your Root Cause diagnosis.',
      });
      return;
    }

    const code = String(req.body?.code ?? '');
    if (code.length > 200_000) {
      res.status(400).json({ error: 'Code is too large (max 200 KB).' });
      return;
    }
    const now = new Date().toISOString();
    const versions = getSessionVersions(session.id);
    const versionNum = versions.length + 1;
    const diff = computeUnifiedDiff(session.current_code, code, `v${versionNum - 1}`, `v${versionNum}`);

    db.prepare(
      `INSERT INTO code_versions (id, session_id, version_num, phase, code, diff, source, turn_id, public_passed, public_total, hidden_passed, hidden_total, created_at)
       VALUES (?, ?, ?, 'debug', ?, ?, 'manual_debug', NULL, 0, 0, 0, 0, ?)`
    ).run(crypto.randomUUID(), session.id, versionNum, code, diff, now);

    db.prepare('UPDATE sessions SET current_code = ?, last_autosaved_at = ? WHERE id = ?').run(code, now, session.id);

    res.json({ current_code: code, code_versions: getSessionVersions(session.id) });
  });

  // Execute candidate code in real isolated sandbox (JS or Python)
  app.post('/api/sessions/:id/run', runLimiter, async (req: AuthedRequest, res: Response) => {
    const loaded = loadSessionRow(req, res, 'write');
    if (!loaded) return;
    const sessionRow = loaded.row;
    if (sessionRow.status !== 'active') {
      res.status(400).json({ error: 'Session is already completed.' });
      return;
    }
    const session = hydrateSession(sessionRow);
    const challenge = getChallengeById(session.challenge_id);
    if (!challenge) {
      res.status(404).json({ error: 'Challenge not found.' });
      return;
    }

    const sig = session.language === 'python' ? challenge.function_signature_py : challenge.function_signature_js;
    const execSummary = await executeInSandbox({
      language: session.language,
      code: session.current_code,
      signature: sig,
      testCases: challenge.test_cases,
      redactHidden: true, // Never leak hidden inputs/outputs!
    });

    const now = new Date().toISOString();
    const execId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO executions (id, session_id, phase, language, public_passed, public_total, hidden_passed, hidden_total, results_json, console_output, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      execId,
      session.id,
      session.phase,
      session.language,
      execSummary.public_passed,
      execSummary.public_total,
      execSummary.hidden_passed,
      execSummary.hidden_total,
      JSON.stringify(execSummary.results),
      execSummary.console_output,
      now
    );

    // Update latest code version with execution pass counts
    const latestVer = db
      .prepare('SELECT id FROM code_versions WHERE session_id = ? ORDER BY version_num DESC LIMIT 1')
      .get(session.id) as { id: string } | undefined;
    if (latestVer) {
      db.prepare(
        'UPDATE code_versions SET public_passed = ?, public_total = ?, hidden_passed = ?, hidden_total = ? WHERE id = ?'
      ).run(
        execSummary.public_passed,
        execSummary.public_total,
        execSummary.hidden_passed,
        execSummary.hidden_total,
        latestVer.id
      );
    }

    const record: ExecutionRecord = {
      id: execId,
      session_id: session.id,
      phase: session.phase,
      language: session.language,
      ...execSummary,
      created_at: now,
    };

    io.to(`session:${session.id}`).emit('session:execution', {
      session_id: session.id,
      execution: record,
    });
    emitCohortChanged(session.id, 'progress');

    res.json({
      execution: record,
      code_versions: getSessionVersions(session.id),
    });
  });

  // Advance to Debug Phase: Inject deterministic verified seeded mutation into candidate's OWN code (Limitation 5)
  app.post('/api/sessions/:id/advance-debug', runLimiter, async (req: AuthedRequest, res: Response) => {
    const loaded = loadSessionRow(req, res, 'write');
    if (!loaded) return;
    const sessionRow = loaded.row;
    if (sessionRow.status !== 'active' || sessionPastDeadline(sessionRow)) {
      res.status(403).json({ error: 'This assessment is closed.' });
      return;
    }
    const session = hydrateSession(sessionRow);
    const challenge = getChallengeById(session.challenge_id);
    if (!challenge) {
      res.status(404).json({ error: 'Challenge not found.' });
      return;
    }

    if (session.phase === 'debug' && session.injected_mutation) {
      res.json({ session: sessionForViewer(session, false), code_versions: getSessionVersions(session.id) });
      return;
    }

    const sig = session.language === 'python' ? challenge.function_signature_py : challenge.function_signature_js;
    const preDebugCode = session.current_code;

    const injected = await injectVerifiedSeededMutation({
      sessionId: session.id,
      initialSeed: session.seed,
      code: preDebugCode,
      customMutations: challenge.bug_mutations,
      verifyFailsAtLeastOneTest: async (mutCode) => {
        const check = await executeInSandbox({
          language: session.language,
          code: mutCode,
          signature: sig,
          testCases: challenge.test_cases,
          redactHidden: false,
        });
        const failingIds = check.results.filter((r) => !r.passed).map((r) => r.test_id);
        return { failedCount: failingIds.length, failingTestIds: failingIds };
      },
    });

    let mutatedCode = preDebugCode;
    let mutationRecord: InjectedMutationRecord;

    if (injected) {
      mutatedCode = injected.candidate.mutatedCode;
      mutationRecord = {
        seed_used: injected.seedUsed,
        operator: injected.candidate.operator,
        title: injected.candidate.title,
        description: injected.candidate.description,
        line_number: injected.candidate.lineNumber,
        original_line: injected.candidate.originalLine,
        mutated_line: injected.candidate.mutatedLine,
        diff: injected.candidate.diff,
        mutation_lines: injected.candidate.mutationLines,
        expected_root_cause_keywords: injected.candidate.expectedRootCauseKeywords,
        failing_test_ids: injected.failingTestIds,
      };
    } else {
      // Fallback mutation if candidate's code is completely empty/trivial
      const fallbackMut = challenge.bug_mutations[0];
      const baseCode =
        session.language === 'python' ? challenge.reference_solution_py : challenge.reference_solution_js;
      mutatedCode =
        fallbackMut && baseCode.includes(fallbackMut.search_pattern)
          ? baseCode.replace(fallbackMut.search_pattern, fallbackMut.replace_pattern)
          : baseCode.replace('return ', 'return null; // ');
      mutationRecord = {
        seed_used: session.seed,
        operator: fallbackMut?.operator ?? 'boundary_flip',
        title: fallbackMut?.title ?? 'Boundary Condition Mutation',
        description: fallbackMut?.description ?? 'Injected deterministic boundary regression.',
        line_number: 1,
        original_line: fallbackMut?.search_pattern ?? 'original',
        mutated_line: fallbackMut?.replace_pattern ?? 'mutated',
        diff: computeUnifiedDiff(baseCode, mutatedCode, 'passing', 'mutated'),
        mutation_lines: Math.max(1, countChangedLines(baseCode, mutatedCode)),
        expected_root_cause_keywords: fallbackMut?.root_cause_keywords ?? ['boundary', 'return'],
        failing_test_ids: [],
      };
    }

    const bugExec = await executeInSandbox({
      language: session.language,
      code: mutatedCode,
      signature: sig,
      testCases: challenge.test_cases,
      redactHidden: true,
    });

    const now = new Date().toISOString();
    const versions = getSessionVersions(session.id);
    const versionNum = versions.length + 1;

    db.prepare(
      `INSERT INTO code_versions (id, session_id, version_num, phase, code, diff, source, turn_id, public_passed, public_total, hidden_passed, hidden_total, created_at)
       VALUES (?, ?, ?, 'debug', ?, ?, 'bug_injection', NULL, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      session.id,
      versionNum,
      mutatedCode,
      mutationRecord.diff,
      bugExec.public_passed,
      bugExec.public_total,
      bugExec.hidden_passed,
      bugExec.hidden_total,
      now
    );

    const execId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO executions (id, session_id, phase, language, public_passed, public_total, hidden_passed, hidden_total, results_json, console_output, created_at)
       VALUES (?, ?, 'debug', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      execId,
      session.id,
      session.language,
      bugExec.public_passed,
      bugExec.public_total,
      bugExec.hidden_passed,
      bugExec.hidden_total,
      JSON.stringify(bugExec.results),
      bugExec.console_output,
      now
    );

    db.prepare(
      `UPDATE sessions SET phase = 'debug', pre_debug_code = ?, current_code = ?, last_seen_code = ?, injected_mutation_json = ?, last_autosaved_at = ? WHERE id = ?`
    ).run(preDebugCode, mutatedCode, mutatedCode, JSON.stringify(mutationRecord), now, session.id);

    const updated = hydrateSession(
      db.prepare('SELECT * FROM sessions WHERE id = ?').get(session.id) as Record<string, unknown>
    );

    res.json({
      session: sessionForViewer(updated, false),
      execution: {
        id: execId,
        session_id: session.id,
        phase: 'debug',
        language: session.language,
        ...bugExec,
        created_at: now,
      },
      code_versions: getSessionVersions(session.id),
    });
  });

  // Submit mandatory one-line Root Cause diagnosis before unlocking fix controls (Limitation 4)
  app.post('/api/sessions/:id/debug/root-cause', (req: AuthedRequest, res: Response) => {
    const statement = String(req.body?.statement || '').trim().slice(0, 2000);
    if (statement.length < 12) {
      res.status(400).json({ error: 'Please write a clear root-cause diagnosis (at least 12 characters).' });
      return;
    }
    const loaded = loadSessionRow(req, res, 'write');
    if (!loaded) return;
    if (loaded.row.status !== 'active' || String(loaded.row.phase) !== 'debug') {
      res.status(400).json({ error: 'Root-cause diagnosis can only be submitted during the Debug phase.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE sessions SET root_cause_statement = ?, root_cause_submitted_at = ? WHERE id = ?').run(
      statement,
      now,
      req.params.id
    );

    // Check root cause statement for prompt injection too
    const inj = detectPromptInjection([{ turn_index: 99, content: statement }]);
    if (inj.detected) {
      db.prepare(
        `INSERT INTO integrity_events (id, session_id, event_type, severity, details, metadata_json, created_at)
         VALUES (?, ?, 'prompt_injection', 'high', ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        req.params.id,
        `Prompt injection pattern detected in Root Cause statement: ${inj.matches[0]?.label}`,
        JSON.stringify({ source: 'root_cause', matches: inj.matches }),
        now
      );
    }

    const updated = hydrateSession(
      db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.params.id) as Record<string, unknown>
    );
    res.json({ session: sessionForViewer(updated, false) });
  });

  // Submit & Score Session (Real 3x Hybrid Judge + Real 3x Robustness Replay + Root Cause Judge + Scorecard)
  const submittingSessions = new Set<string>();
  app.post('/api/sessions/:id/submit', aiLimiter, async (req: AuthedRequest, res: Response) => {
    const loaded = loadSessionRow(req, res, 'write');
    if (!loaded) return;
    const sessionRow = loaded.row;
    const session = hydrateSession(sessionRow);
    if (session.status !== 'active') {
      res.status(409).json({ error: 'This assessment has already been submitted.' });
      return;
    }
    // Scoring takes tens of seconds (judges + replays); refuse duplicate concurrent submits.
    if (submittingSessions.has(session.id)) {
      res.status(409).json({ error: 'Submission is already being scored. Please wait.' });
      return;
    }
    submittingSessions.add(session.id);
    res.on('close', () => submittingSessions.delete(session.id));
    const challenge = getChallengeById(session.challenge_id);
    if (!challenge) {
      res.status(404).json({ error: 'Challenge not found.' });
      return;
    }

    try {
    const turns = getSessionTurns(session.id);
    const userTurns = turns.filter((t) => t.role === 'user');
    const executions = getSessionExecutions(session.id);
    const integrityEvents = getSessionIntegrityEvents(session.id);
    const sig = session.language === 'python' ? challenge.function_signature_py : challenge.function_signature_js;

    // 1. Run final sandbox test evaluation on pre-debug (for Test Cases /30) AND final debug code (for Debug /20)
    const testTargetCode = session.pre_debug_code || session.current_code;
    const preDebugExec = await executeInSandbox({
      language: session.language,
      code: testTargetCode,
      signature: sig,
      testCases: challenge.test_cases,
      redactHidden: true,
    });
    const finalExec = await executeInSandbox({
      language: session.language,
      code: session.current_code,
      signature: sig,
      testCases: challenge.test_cases,
      redactHidden: true,
    });

    // 2. Real 3x Hybrid Prompt Judge (median of 3 runs, disagreement flag, quotes)
    const { dimensions, injectionDetected } = await runHybridPromptJudge({
      challengeTitle: challenge.title,
      userTurns: userTurns.map((t) => ({ turn_index: t.turn_index, content: t.content })),
    });

    // 3. Real 3x Robustness Replay (re-run final generate/iterate prompt 3x at fixed seeds)
    const buildTurns = userTurns.filter((t) => t.phase !== 'debug');
    const finalBuildPrompt =
      buildTurns[buildTurns.length - 1]?.content || userTurns[userTurns.length - 1]?.content || '';

    const replaySeeds = [101, 202, 303];
    const robustnessRuns: RobustnessReplayRun[] = await Promise.all(
      replaySeeds.map(async (seed, idx) => {
        if (!finalBuildPrompt) {
          return {
            run_index: idx + 1,
            seed,
            passed_all: false,
            public_passed: 0,
            public_total: preDebugExec.public_total,
            hidden_passed: 0,
            hidden_total: preDebugExec.hidden_total,
            error: 'No prompt submitted to replay.',
          };
        }
        try {
          const replayCode = await runSingleReplayGeneration({
            challengeTitle: challenge.title,
            challengeStatement: challenge.statement,
            language: session.language,
            finalPrompt: finalBuildPrompt,
            seed,
          });
          if (!replayCode) {
            return {
              run_index: idx + 1,
              seed,
              passed_all: false,
              public_passed: 0,
              public_total: preDebugExec.public_total,
              hidden_passed: 0,
              hidden_total: preDebugExec.hidden_total,
              error: 'No code block returned during replay.',
            };
          }
          const runRes = await executeInSandbox({
            language: session.language,
            code: replayCode,
            signature: sig,
            testCases: challenge.test_cases,
            redactHidden: true,
          });
          const passedAll =
            runRes.public_passed === runRes.public_total && runRes.hidden_passed === runRes.hidden_total;
          return {
            run_index: idx + 1,
            seed,
            passed_all: passedAll,
            public_passed: runRes.public_passed,
            public_total: runRes.public_total,
            hidden_passed: runRes.hidden_passed,
            hidden_total: runRes.hidden_total,
          };
        } catch (err) {
          return {
            run_index: idx + 1,
            seed,
            passed_all: false,
            public_passed: 0,
            public_total: preDebugExec.public_total,
            hidden_passed: 0,
            hidden_total: preDebugExec.hidden_total,
            error: err instanceof Error ? err.message : 'Replay failed',
          };
        }
      })
    );

    // 4. Prompt Improvement (/10)
    const nonDebugExecs = executions.filter((e) => e.phase !== 'debug');
    const passRates = nonDebugExecs.map((e) => {
      const tot = e.public_total + e.hidden_total;
      return tot > 0 ? (e.public_passed + e.hidden_passed) / tot : 0;
    });
    if (passRates.length === 0) {
      const tot = preDebugExec.public_total + preDebugExec.hidden_total;
      passRates.push(tot > 0 ? (preDebugExec.public_passed + preDebugExec.hidden_passed) / tot : 0);
    }
    const promptImprovement = scorePromptImprovement(
      userTurns.map((t) => ({ turn_index: t.turn_index, content: t.content })),
      passRates
    );

    // 5. Test Cases (/30)
    const testCasesBreakdown = scoreTestCases(
      preDebugExec.public_passed,
      preDebugExec.public_total,
      preDebugExec.hidden_passed,
      preDebugExec.hidden_total,
      robustnessRuns
    );

    // 6. Debug Phase (/20)
    const mut = session.injected_mutation;
    const llmRc = mut
      ? await judgeRootCauseStatement({
          statement: session.root_cause_statement,
          mutationTitle: mut.title,
          mutationDescription: mut.description,
          originalLine: mut.original_line,
          mutatedLine: mut.mutated_line,
          lineNumber: mut.line_number,
        })
      : null;

    const versions = getSessionVersions(session.id);
    const bugVersion = versions.find((v) => v.source === 'bug_injection');
    const diffLinesChanged = bugVersion
      ? countChangedLines(bugVersion.code, session.current_code)
      : 0;

    const debugBreakdown = scoreDebugPhase({
      rootCauseStatement: session.root_cause_statement,
      expectedKeywords: mut?.expected_root_cause_keywords ?? ['boundary', 'edge', 'condition'],
      llmRootCauseScore: llmRc?.score ?? null,
      llmRootCauseRationale: llmRc?.rationale,
      postFixPassed: finalExec.public_passed + finalExec.hidden_passed,
      postFixTotal: finalExec.public_total + finalExec.hidden_total,
      diffLinesChanged,
      mutationLines: mut?.mutation_lines ?? 2,
    });

    // 7. Code similarity vs reference solution
    const refCode = session.language === 'python' ? challenge.reference_solution_py : challenge.reference_solution_js;
    const codeSimPct = computeCodeSimilarity(session.current_code, refCode);

    // 8. Cohort efficiency distribution
    const effRows = db
      .prepare('SELECT efficiency_index FROM scores WHERE efficiency_index IS NOT NULL')
      .all() as Array<{ efficiency_index: number }>;
    const cohortEffs = effRows.map((r) => r.efficiency_index);

    const scorecard = buildFullScorecard({
      sessionId: session.id,
      challengeId: challenge.id,
      challengeTitle: challenge.title,
      candidateName: session.candidate_name,
      turns,
      dimensions,
      promptImprovement,
      testCases: testCasesBreakdown,
      debugCases: debugBreakdown,
      integrityEvents,
      injectionDetected:
        injectionDetected || integrityEvents.some((e) => e.event_type === 'prompt_injection'),
      codeSimilarityPct: codeSimPct,
      goldPathTokens: challenge.gold_path_tokens,
      cohortEfficiencyValues: cohortEffs,
      rubricVersion: challenge.rubric_version || CURRENT_RUBRIC_VERSION,
    });

    const now = new Date().toISOString();
    db.prepare(`UPDATE sessions SET phase = 'submitted', status = 'completed', completed_at = ? WHERE id = ?`).run(
      now,
      session.id
    );

    db.prepare(
      `INSERT OR REPLACE INTO scores (session_id, rubric_version, total_score, computed_total_score, efficiency_index, breakdown_json, override_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
    ).run(
      session.id,
      scorecard.rubric_version,
      scorecard.total_score,
      scorecard.computed_total_score,
      scorecard.efficiency_index,
      JSON.stringify(scorecard),
      now
    );

    // If this session belongs to a Placement Drive invite, mark completed & send status update emails
    const linkedInvite = db
      .prepare(
        `SELECT di.*, pd.name AS drive_name, org.name AS org_name
         FROM drive_invites di
         JOIN placement_drives pd ON pd.id = di.drive_id
         JOIN organizations org ON org.id = pd.org_id
         WHERE di.session_id = ?`
      )
      .get(session.id) as Record<string, unknown> | undefined;

    if (linkedInvite) {
      db.prepare(`UPDATE drive_invites SET status = 'completed' WHERE id = ?`).run(
        String(linkedInvite.id)
      );
      const shareScore = process.env.EMAIL_SCORE_TO_CANDIDATE !== 'false';
      sendStatusUpdateEmail({
        driveId: String(linkedInvite.drive_id),
        inviteId: String(linkedInvite.id),
        recipientEmail: String(linkedInvite.candidate_email),
        recipientPhone: String(linkedInvite.candidate_phone || ''),
        subject: `[${String(linkedInvite.org_name)}] Assessment submitted: ${String(linkedInvite.drive_name)}`,
        bodyText: `Hello ${session.candidate_name},\n\nWe have received your submission for "${challenge.title}" (${String(linkedInvite.drive_name)}).${shareScore ? `\nRubric score: ${scorecard.total_score} / 100.` : ''}\n\nThe recruiting team at ${String(linkedInvite.org_name)} has been notified and will follow up with next steps.`,
        sendSmsIfAvailable: true,
      }).catch((err) => console.error('[comms] submission email failed', err));

      emitDriveEvent(String(linkedInvite.drive_id), {
        kind: 'score',
        invite_id: String(linkedInvite.id),
        status: 'completed',
      });
    }
    emitCohortChanged(session.id, 'submitted');
    emitPublicStatsChanged();
    overviewCache = null;

    res.json({ scorecard: loaded.access === 'reviewer' ? scorecard : sanitizeScorecardForCandidate(scorecard) });
    } catch (err) {
      console.error(`[submit] scoring failed for ${session.id}`, err);
      if (!res.headersSent) {
        res.status(502).json({
          error: `Scoring failed: ${err instanceof Error ? err.message : 'unknown error'}. Your work is saved; please try submitting again.`,
        });
      }
    } finally {
      submittingSessions.delete(session.id);
    }
  });

  app.get('/api/sessions/:id/scorecard', (req: AuthedRequest, res: Response) => {
    const loaded = loadSessionRow(req, res, 'read');
    if (!loaded) return;
    const scoreRow = db
      .prepare('SELECT breakdown_json, override_json FROM scores WHERE session_id = ?')
      .get(req.params.id) as { breakdown_json: string; override_json: string | null } | undefined;
    if (!scoreRow) {
      res.status(404).json({ error: 'Scorecard not available yet.' });
      return;
    }

    const session = hydrateSession(loaded.row);
    const isAdminOrEval = loaded.access === 'reviewer';

    const rawScorecard = JSON.parse(scoreRow.breakdown_json) as Scorecard;
    const sessionTurns = getSessionTurns(req.params.id);
    if (!rawScorecard.per_prompt_scores || rawScorecard.per_prompt_scores.length === 0) {
      rawScorecard.per_prompt_scores = sessionTurns
        .filter((t) => t.role === 'user' && t.prompt_score)
        .map((t) => t.prompt_score!);
    }
    if (scoreRow.override_json) {
      rawScorecard.override = JSON.parse(scoreRow.override_json);
      rawScorecard.total_score = rawScorecard.override!.override_total;
    }
    const scorecard = isAdminOrEval ? rawScorecard : sanitizeScorecardForCandidate(rawScorecard);
    const challenge = getChallengeById(session.challenge_id);

    res.json({
      scorecard,
      session: sessionForViewer(session, isAdminOrEval),
      gold_path: challenge
        ? { turns: challenge.gold_path_turns, tokens: challenge.gold_path_tokens }
        : { turns: 3, tokens: 3000 },
      turns: sessionTurns,
      code_versions: getSessionVersions(req.params.id),
      executions: getSessionExecutions(req.params.id),
      integrity_events: isAdminOrEval ? getSessionIntegrityEvents(req.params.id) : [],
    });
  });

  // ==================== INTEGRITY TELEMETRY ====================
  const integrityLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 120, key: 'integrity' });
  app.post('/api/integrity/event', integrityLimiter, (req: AuthedRequest, res: Response) => {
    const { session_id, event_type, severity, details, metadata } = req.body ?? {};
    if (!session_id || !event_type) {
      res.status(400).json({ error: 'session_id and event_type are required.' });
      return;
    }
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const sess = db.prepare('SELECT candidate_id, status FROM sessions WHERE id = ?').get(String(session_id)) as
      | { candidate_id: string; status: string }
      | undefined;
    if (!sess || sess.candidate_id !== req.user.id) {
      res.status(403).json({ error: 'Integrity events can only be recorded for your own active session.' });
      return;
    }
    const allowedTypes = ['paste', 'tab_blur', 'typing_anomaly', 'prompt_injection', 'code_similarity'];
    if (!allowedTypes.includes(String(event_type))) {
      res.status(400).json({ error: 'Unsupported integrity event type.' });
      return;
    }
    const metaJson = JSON.stringify(metadata || {});
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO integrity_events (id, session_id, event_type, severity, details, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      String(session_id),
      String(event_type),
      ['low', 'medium', 'high'].includes(String(severity)) ? String(severity) : 'medium',
      String(details || 'Integrity signal recorded for evaluator review.').slice(0, 1000),
      metaJson.length > 8000 ? '{"truncated":true}' : metaJson,
      now
    );
    emitCohortChanged(String(session_id), 'integrity_event');
    res.status(201).json({ id, created_at: now });
  });

  // ==================== EVALUATOR COCKPIT ROUTES (Evaluator & Admin, org-scoped) ====================
  /** Scored session ids visible to this evaluator (their org's drives; everything for platform admins). */
  function visibleScoredSessionIds(user: User): string[] | null {
    const scope = orgScope(user);
    if (!scope) return null;
    return (
      db
        .prepare(
          `SELECT s.session_id FROM scores s
           JOIN drive_invites di ON di.session_id = s.session_id
           JOIN placement_drives pd ON pd.id = di.drive_id
           WHERE pd.org_id = ?`
        )
        .all(scope) as Array<{ session_id: string }>
    ).map((r) => r.session_id);
  }

  app.get('/api/evaluator/cohort', requireRole('evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const allowed = visibleScoredSessionIds(req.user!);
    const allowedSet = allowed ? new Set(allowed) : null;
    const rows = (
      db
        .prepare(
          `SELECT s.session_id, s.breakdown_json, s.override_json,
                  sess.persona_key, sess.status, sess.created_at,
                  ch.gold_path_turns, ch.gold_path_tokens,
                  (SELECT COUNT(*) FROM turns t WHERE t.session_id = s.session_id AND t.role = 'user') as turns_count
           FROM scores s
           JOIN sessions sess ON sess.id = s.session_id
           JOIN challenges ch ON ch.id = sess.challenge_id
           ORDER BY s.total_score DESC`
        )
        .all() as Array<Record<string, unknown>>
    ).filter((r) => !allowedSet || allowedSet.has(String(r.session_id)));

    const cohort: CohortRow[] = rows.map((r) => {
      const sc = JSON.parse(String(r.breakdown_json)) as Scorecard;
      const ov = r.override_json ? JSON.parse(String(r.override_json)) : sc.override;
      return {
        session_id: String(r.session_id),
        candidate_name: sc.candidate_name,
        challenge_id: sc.challenge_id,
        challenge_title: sc.challenge_title,
        persona_key: r.persona_key ? String(r.persona_key) : null,
        status: String(r.status),
        total_score: ov ? ov.override_total : sc.total_score,
        prompt_quality_score: sc.prompt_quality.total,
        prompt_improvement_score: sc.prompt_improvement.total,
        test_cases_score: sc.test_cases.total,
        debug_cases_score: sc.debug_cases.total,
        efficiency_index: sc.efficiency_index,
        cohort_percentile: sc.cohort_percentile,
        total_billable_tokens: sc.total_billable_tokens,
        total_naive_tokens: sc.total_naive_tokens,
        token_savings_pct: sc.token_savings_pct,
        turns_count: Number(r.turns_count || 0),
        gold_path_turns: Number(r.gold_path_turns || 3),
        gold_path_tokens: Number(r.gold_path_tokens || 3100),
        integrity_flag: sc.integrity_flag,
        integrity_risk_level: sc.integrity_risk_level,
        archetype: sc.archetype,
        archetype_signals: sc.archetype_signals,
        robustness_pass_at_3: sc.test_cases.robustness_pass_at_3,
        created_at: String(r.created_at),
      };
    });

    // Live in-progress sessions for this org (realtime "who is testing right now" view)
    const scope = orgScope(req.user!);
    const activeRows = db
      .prepare(
        `SELECT sess.id, sess.candidate_name, sess.phase, sess.created_at, sess.deadline_at, ch.title AS challenge_title,
                (SELECT COUNT(*) FROM turns t WHERE t.session_id = sess.id AND t.role = 'user') AS prompts,
                (SELECT public_passed || '/' || public_total FROM executions e WHERE e.session_id = sess.id ORDER BY e.created_at DESC LIMIT 1) AS last_run
         FROM sessions sess
         JOIN challenges ch ON ch.id = sess.challenge_id
         LEFT JOIN drive_invites di ON di.session_id = sess.id
         LEFT JOIN placement_drives pd ON pd.id = di.drive_id
         WHERE sess.status = 'active' AND (? IS NULL OR pd.org_id = ?)
         ORDER BY sess.created_at DESC
         LIMIT 100`
      )
      .all(scope, scope) as Array<Record<string, unknown>>;

    res.json({
      cohort,
      active_sessions: activeRows.map((r) => ({
        session_id: String(r.id),
        candidate_name: String(r.candidate_name),
        challenge_title: String(r.challenge_title),
        phase: String(r.phase),
        prompts: Number(r.prompts || 0),
        last_run: r.last_run ? String(r.last_run) : null,
        started_at: String(r.created_at),
        deadline_at: String(r.deadline_at),
      })),
    });
  });

  app.post('/api/evaluator/override', requireRole('evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const { session_id, override_total, reason } = req.body ?? {};
    const numScore = Number(override_total);
    const trimmedReason = String(reason || '').trim().slice(0, 1000);

    if (!session_id || Number.isNaN(numScore) || numScore < 0 || numScore > 100) {
      res.status(400).json({ error: 'Valid session_id and override score between 0 and 100 are required.' });
      return;
    }
    if (trimmedReason.length < 10) {
      res.status(400).json({ error: 'A mandatory override reason (at least 10 characters) is required for audit logging.' });
      return;
    }

    const allowed = visibleScoredSessionIds(req.user!);
    if (allowed && !allowed.includes(String(session_id))) {
      res.status(404).json({ error: 'Score record not found.' });
      return;
    }

    const row = db.prepare('SELECT breakdown_json FROM scores WHERE session_id = ?').get(session_id) as
      | { breakdown_json: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Score record not found.' });
      return;
    }

    const now = new Date().toISOString();
    const overrideObj = {
      override_total: Math.round(numScore * 100) / 100,
      reason: trimmedReason,
      evaluator_name: req.user!.name,
      created_at: now,
    };

    const parsed = JSON.parse(row.breakdown_json) as Scorecard;
    parsed.override = overrideObj;
    parsed.total_score = overrideObj.override_total;

    db.prepare('UPDATE scores SET total_score = ?, override_json = ?, breakdown_json = ? WHERE session_id = ?').run(
      overrideObj.override_total,
      JSON.stringify(overrideObj),
      JSON.stringify(parsed),
      session_id
    );

    writeAudit(
      req.user!,
      'score_override',
      String(session_id),
      `Overrode score from ${parsed.computed_total_score} to ${overrideObj.override_total}. Reason: ${trimmedReason}`,
      orgIdForSession(String(session_id)) ?? req.user!.org_id ?? null
    );
    emitCohortChanged(String(session_id), 'override');
    const inv = db.prepare('SELECT id, drive_id FROM drive_invites WHERE session_id = ?').get(String(session_id)) as
      | { id: string; drive_id: string }
      | undefined;
    if (inv) emitDriveEvent(inv.drive_id, { kind: 'score', invite_id: inv.id, status: 'override' });

    res.json({ scorecard: parsed });
  });

  app.get('/api/evaluator/audit-log', requireRole('evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const scope = orgScope(req.user!);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
    const logs = scope
      ? db.prepare('SELECT * FROM audit_log WHERE org_id = ? ORDER BY created_at DESC LIMIT ?').all(scope, limit)
      : db.prepare('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?').all(limit);
    res.json({ logs });
  });

  // Race Replay: every scored + in-progress session as a lane, reconstructed from real prompts/runs/submits.
  app.get('/api/evaluator/race', requireRole('evaluator', 'admin'), (req: AuthedRequest, res: Response) => {
    const scope = orgScope(req.user!);
    const challengeFilter = req.query.challenge_id ? String(req.query.challenge_id) : null;
    const rows = db
      .prepare(
        `SELECT sess.id, sess.candidate_name, sess.challenge_id, sess.status, sess.created_at, sess.completed_at,
                sess.root_cause_submitted_at, ch.title AS challenge_title, ch.token_budget,
                sc.breakdown_json, sc.override_json
         FROM sessions sess
         JOIN challenges ch ON ch.id = sess.challenge_id
         LEFT JOIN scores sc ON sc.session_id = sess.id
         LEFT JOIN drive_invites di ON di.session_id = sess.id
         LEFT JOIN placement_drives pd ON pd.id = di.drive_id
         WHERE (? IS NULL OR pd.org_id = ?)
           AND (? IS NULL OR sess.challenge_id = ?)
           AND (sc.session_id IS NOT NULL OR sess.status = 'active')
         ORDER BY sess.created_at DESC
         LIMIT 40`
      )
      .all(scope, scope, challengeFilter, challengeFilter) as Array<Record<string, unknown>>;

    const lanes = rows.map((r) => {
      const id = String(r.id);
      const turns = getSessionTurns(id);
      const execs = getSessionExecutions(id);
      const live = String(r.status) === 'active';
      let totalScore: number | null = null;
      let archetype: string | null = null;
      if (r.breakdown_json) {
        const sc = JSON.parse(String(r.breakdown_json)) as Scorecard;
        totalScore = r.override_json ? JSON.parse(String(r.override_json)).override_total : sc.total_score;
        archetype = sc.archetype;
      }
      const events = buildRaceEvents({
        startedAt: String(r.created_at),
        turns,
        executions: execs,
        rootCauseAt: r.root_cause_submitted_at ? String(r.root_cause_submitted_at) : null,
        completedAt: r.completed_at ? String(r.completed_at) : null,
      });
      const lastT = live
        ? Math.max(events[events.length - 1].t, (Date.now() - Date.parse(String(r.created_at))) / 1000)
        : events[events.length - 1].t;
      return {
        session_id: id,
        candidate_name: String(r.candidate_name),
        challenge_id: String(r.challenge_id),
        challenge_title: String(r.challenge_title),
        live,
        style: driverStyle(archetype, live),
        total_score: totalScore,
        token_budget: Number(r.token_budget),
        tokens_used: events[events.length - 1].tokens,
        // ceil, not round: the replay must reach the final (submit) event exactly
        duration_s: Math.ceil(lastT),
        events,
      };
    });

    // Ghost = the best finished run in this field (real data), replayed as the benchmark.
    const finished = lanes.filter((l) => !l.live && l.total_score !== null);
    const best = finished.sort((a, b) => (b.total_score ?? 0) - (a.total_score ?? 0))[0];
    const ghost = best
      ? { ...best, session_id: `ghost-${best.session_id}`, candidate_name: 'Ghost', style: `Best run: ${best.candidate_name}` }
      : null;

    const challenges = db
      .prepare(
        `SELECT DISTINCT ch.id, ch.title FROM sessions sess JOIN challenges ch ON ch.id = sess.challenge_id
         LEFT JOIN drive_invites di ON di.session_id = sess.id LEFT JOIN placement_drives pd ON pd.id = di.drive_id
         WHERE (? IS NULL OR pd.org_id = ?) ORDER BY ch.title`
      )
      .all(scope, scope);

    res.json({ lanes, ghost, challenges, marks: { tests_pass: TESTS_PASS_MARK } });
  });

  app.get('/api/evaluator/export.xlsx', requireRole('evaluator', 'admin'), async (req: AuthedRequest, res: Response) => {
    try {
      const buf = await generateCohortExcelBuffer(visibleScoredSessionIds(req.user!));
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="promptproof-cohort-report.xlsx"');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Excel export failed.' });
    }
  });

  // Unknown API routes return JSON 404 (never the SPA shell)
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Mount Vite middleware in dev, or serve static dist in production
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (!fs.existsSync(path.join(distPath, 'index.html'))) {
      throw new Error(`Client build not found at ${distPath}. Run "npm run build" before "npm start".`);
    }
    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), { immutable: true, maxAge: '1y', index: false })
    );
    app.use(express.static(distPath, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Final JSON error handler
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const status = (err as { status?: number; statusCode?: number })?.status ?? (err as { statusCode?: number })?.statusCode ?? 500;
    if (status >= 500) console.error(`[error] ${req.method} ${req.originalUrl}`, err);
    if (res.headersSent) return;
    res.status(status).json({
      error: status >= 500 && IS_PROD ? 'Internal server error.' : err instanceof Error ? err.message : 'Request failed.',
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`PromptProof server listening on http://localhost:${PORT} (${IS_PROD ? 'production' : 'development'})`);
  });

  // Graceful shutdown: stop accepting connections, let in-flight requests finish, close DB.
  const shutdown = (signal: string) => {
    console.log(`[shutdown] ${signal} received, closing...`);
    io.close();
    server.close(() => {
      try {
        db.close();
      } catch {
        /* already closed */
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 15_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

startServer().catch((err) => {
  console.error('Failed to start PromptProof server:', err);
  process.exit(1);
});
