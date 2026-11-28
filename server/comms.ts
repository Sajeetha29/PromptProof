import crypto from 'node:crypto';
import QRCode from 'qrcode';
import nodemailer from 'nodemailer';
import twilio from 'twilio';
import { db } from './db';
import { emitDriveEvent } from './realtime';
import type { CommsConfigStatus, OutboxMessage } from '../src/lib/types';

/**
 * Outbound communications.
 *
 * Email:  Resend (primary)  ->  SMTP via nodemailer (fallback)  ->  recorded as "not_configured".
 * SMS:    Twilio Programmable Messaging (optional).
 *
 * Every message is written to `email_outbox` BEFORE it is sent (status "queued"), then updated
 * with the provider id. Resend webhooks and Twilio status callbacks later move the row through
 * sent -> delivered / bounced / failed, and each change is pushed to evaluator dashboards live.
 */

type MessageKind = 'invite' | 'status' | 'account';

const env = (name: string): string => (process.env[name] || '').trim();

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getAppBaseUrl(reqOrigin?: string): string {
  const configured = env('APP_URL');
  if (configured && configured !== 'MY_APP_URL' && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  // Only trust the request origin outside production; in production APP_URL is mandatory
  // so invite links can never be pointed at an attacker-controlled Origin header.
  if (process.env.NODE_ENV !== 'production' && reqOrigin && /^https?:\/\//i.test(reqOrigin)) {
    return reqOrigin.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

function emailFrom(): { address: string; formatted: string } {
  const raw = env('EMAIL_FROM') || 'onboarding@resend.dev';
  const name = env('EMAIL_FROM_NAME') || 'PromptProof Assessments';
  // Accept both "Name <addr@x>" and bare "addr@x"
  const match = raw.match(/<([^>]+)>/);
  const address = match ? match[1].trim() : raw;
  return { address, formatted: match ? raw : `${name} <${address}>` };
}

function resendKey(): string {
  return env('RESEND_API_KEY');
}

function smtpConfigured(): boolean {
  return Boolean(env('SMTP_HOST') && env('SMTP_USER') && env('SMTP_PASS'));
}

function twilioConfigured(): boolean {
  return Boolean(
    env('TWILIO_ACCOUNT_SID') &&
      env('TWILIO_AUTH_TOKEN') &&
      (env('TWILIO_FROM_NUMBER') || env('TWILIO_MESSAGING_SERVICE_SID'))
  );
}

function publicBaseUrlForCallbacks(): string | null {
  const url = env('APP_URL');
  if (!/^https:\/\//i.test(url)) return null; // Twilio needs a public HTTPS URL
  if (/localhost|127\.0\.0\.1/i.test(url)) return null;
  return url.replace(/\/+$/, '');
}

function twilioStatusCallbacksEnabled(): boolean {
  return twilioConfigured() && env('TWILIO_STATUS_CALLBACKS') !== 'false' && Boolean(publicBaseUrlForCallbacks());
}

export function getCommsConfigStatus(): CommsConfigStatus {
  const active: CommsConfigStatus['active_email_provider'] = resendKey()
    ? 'resend'
    : smtpConfigured()
      ? 'smtp'
      : 'none';
  return {
    resend_configured: Boolean(resendKey()),
    resend_webhook_configured: Boolean(env('RESEND_WEBHOOK_SECRET')),
    twilio_sms_configured: twilioConfigured(),
    twilio_status_callbacks: twilioStatusCallbacksEnabled(),
    smtp_configured: smtpConfigured(),
    email_from: emailFrom().formatted,
    active_email_provider: active,
  };
}

export async function generateAccessQrDataUrl(accessUrl: string): Promise<string> {
  return QRCode.toDataURL(accessUrl, {
    width: 260,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#0f172a', light: '#ffffff' },
  });
}

// ---------------------------------------------------------------------------
// Delivery status model
// ---------------------------------------------------------------------------

/**
 * Statuses only ever move "forward" so out-of-order webhooks (e.g. `sent` arriving after
 * `delivered`) cannot regress what evaluators see. Terminal failures always win.
 */
const STATUS_RANK: Record<string, number> = {
  not_configured: 0,
  queued: 1,
  accepted: 2,
  sending: 2,
  sent: 3,
  delivery_delayed: 4,
  delivered: 5,
  opened: 6,
  clicked: 7,
  undelivered: 90,
  bounced: 90,
  complained: 91,
  failed: 92,
};

function rankOf(status: string): number {
  const base = status.split(':')[0].trim();
  return STATUS_RANK[base] ?? 1;
}

function hydrateOutbox(o: Record<string, unknown>): OutboxMessage {
  return {
    id: String(o.id),
    drive_id: o.drive_id ? String(o.drive_id) : null,
    invite_id: o.invite_id ? String(o.invite_id) : null,
    recipient_email: String(o.recipient_email),
    recipient_phone: String(o.recipient_phone || ''),
    channel: o.channel as OutboxMessage['channel'],
    subject: String(o.subject),
    body_text: String(o.body_text),
    qr_data_url: String(o.qr_data_url || ''),
    delivery_status: String(o.delivery_status),
    provider_message_id: String(o.provider_message_id || ''),
    created_at: String(o.created_at),
    updated_at: o.updated_at ? String(o.updated_at) : null,
  };
}

export function listDriveOutbox(driveId: string, limit = 100): OutboxMessage[] {
  const rows = db
    .prepare('SELECT * FROM email_outbox WHERE drive_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(driveId, limit) as Array<Record<string, unknown>>;
  return rows.map(hydrateOutbox);
}

function insertOutbox(entry: {
  drive_id: string | null;
  invite_id: string | null;
  recipient_email: string;
  recipient_phone: string;
  channel: OutboxMessage['channel'];
  subject: string;
  body_text: string;
  qr_data_url: string;
  kind: MessageKind;
}): string {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO email_outbox (
      id, drive_id, invite_id, recipient_email, recipient_phone, channel,
      subject, body_text, qr_data_url, delivery_status, provider_message_id, created_at, updated_at, kind
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', '', ?, ?, ?)`
  ).run(
    id,
    entry.drive_id,
    entry.invite_id,
    entry.recipient_email,
    entry.recipient_phone,
    entry.channel,
    entry.subject,
    entry.body_text,
    entry.qr_data_url,
    now,
    now,
    entry.kind
  );
  return id;
}

function finalizeOutbox(
  id: string,
  result: { channel: OutboxMessage['channel']; delivery_status: string; provider_message_id: string; error?: string }
): OutboxMessage {
  db.prepare(
    `UPDATE email_outbox
     SET channel = ?, delivery_status = ?, provider_message_id = ?, error_detail = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    result.channel,
    result.delivery_status,
    result.provider_message_id,
    result.error || '',
    new Date().toISOString(),
    id
  );
  const row = db.prepare('SELECT * FROM email_outbox WHERE id = ?').get(id) as Record<string, unknown>;
  const msg = hydrateOutbox(row);
  if (msg.drive_id) {
    emitDriveEvent(msg.drive_id, {
      kind: 'delivery_status',
      invite_id: msg.invite_id,
      status: msg.delivery_status,
    });
  }
  return msg;
}

// ---------------------------------------------------------------------------
// Email transport
// ---------------------------------------------------------------------------

interface EmailSendResult {
  channel: OutboxMessage['channel'];
  delivery_status: string;
  provider_message_id: string;
  error?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendViaResend(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  qrBase64Png?: string;
  idempotencyKey: string;
  kind: MessageKind;
}): Promise<EmailSendResult> {
  const body: Record<string, unknown> = {
    from: emailFrom().formatted,
    to: [params.to],
    subject: params.subject,
    html: params.html,
    text: params.text,
    tags: [{ name: 'category', value: params.kind }],
  };
  const replyTo = env('EMAIL_REPLY_TO');
  if (replyTo) body.reply_to = replyTo;
  if (params.qrBase64Png) {
    body.attachments = [
      {
        filename: 'promptproof-access-qr.png',
        content: params.qrBase64Png,
        content_id: 'access_qr', // referenced by <img src="cid:access_qr"> in the HTML body
      },
    ];
  }

  let lastError = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey()}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': params.idempotencyKey,
          'User-Agent': 'promptproof-server/1.0',
        },
        body: JSON.stringify(body),
      });

      if (resp.ok) {
        const data = (await resp.json().catch(() => ({}))) as { id?: string };
        return {
          channel: 'resend_email',
          delivery_status: 'accepted',
          provider_message_id: data.id || '',
        };
      }

      const errText = (await resp.text().catch(() => '')).slice(0, 300);
      lastError = `resend_http_${resp.status}: ${errText}`;
      // Retry only on rate limiting and transient server errors.
      if (resp.status === 429 || resp.status >= 500) {
        const retryAfter = Number(resp.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 600 * attempt);
        continue;
      }
      break;
    } catch (err) {
      lastError = `resend_network: ${err instanceof Error ? err.message : 'request failed'}`;
      await sleep(600 * attempt);
    }
  }

  return { channel: 'resend_email', delivery_status: 'failed', provider_message_id: '', error: lastError };
}

type SmtpTransport = ReturnType<typeof nodemailer.createTransport>;
let smtpTransport: SmtpTransport | null = null;
function getSmtpTransport(): SmtpTransport {
  if (!smtpTransport) {
    const port = Number(env('SMTP_PORT') || 587);
    smtpTransport = nodemailer.createTransport({
      host: env('SMTP_HOST'),
      port,
      secure: port === 465,
      auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') },
      pool: true,
    });
  }
  return smtpTransport;
}

async function sendViaSmtp(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  qrBase64Png?: string;
}): Promise<EmailSendResult> {
  try {
    const info = await getSmtpTransport().sendMail({
      from: emailFrom().formatted,
      to: params.to,
      replyTo: env('EMAIL_REPLY_TO') || undefined,
      subject: params.subject,
      text: params.text,
      html: params.html,
      attachments: params.qrBase64Png
        ? [
            {
              filename: 'promptproof-access-qr.png',
              content: Buffer.from(params.qrBase64Png, 'base64'),
              cid: 'access_qr',
            },
          ]
        : [],
    });
    return { channel: 'smtp_email', delivery_status: 'sent', provider_message_id: info.messageId || '' };
  } catch (err) {
    return {
      channel: 'smtp_email',
      delivery_status: 'failed',
      provider_message_id: '',
      error: `smtp: ${err instanceof Error ? err.message : 'send failed'}`,
    };
  }
}

async function sendEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  qrBase64Png?: string;
  idempotencyKey: string;
  kind: MessageKind;
}): Promise<EmailSendResult> {
  if (resendKey()) return sendViaResend(params);
  if (smtpConfigured()) return sendViaSmtp(params);
  return {
    channel: 'outbox_preview',
    delivery_status: 'not_configured',
    provider_message_id: '',
    error: 'No email provider configured. Set RESEND_API_KEY (recommended) or SMTP_* variables.',
  };
}

// ---------------------------------------------------------------------------
// SMS transport (Twilio)
// ---------------------------------------------------------------------------

let twilioClient: ReturnType<typeof twilio> | null = null;
function getTwilio(): ReturnType<typeof twilio> {
  if (!twilioClient) twilioClient = twilio(env('TWILIO_ACCOUNT_SID'), env('TWILIO_AUTH_TOKEN'));
  return twilioClient;
}

const E164 = /^\+[1-9]\d{6,14}$/;

export function normalizePhone(raw: string): string | null {
  const trimmed = raw.replace(/[\s().-]/g, '');
  if (E164.test(trimmed)) return trimmed;
  const cc = env('TWILIO_DEFAULT_COUNTRY_CODE').replace(/^\+/, '');
  if (cc && /^\d{6,14}$/.test(trimmed)) {
    const candidate = `+${cc}${trimmed.replace(/^0+/, '')}`;
    if (E164.test(candidate)) return candidate;
  }
  return null;
}

async function sendSms(params: { toPhone: string; body: string; outboxId: string }): Promise<EmailSendResult> {
  const to = normalizePhone(params.toPhone);
  if (!to) {
    return {
      channel: 'twilio_sms',
      delivery_status: 'failed',
      provider_message_id: '',
      error: `invalid_phone: "${params.toPhone}" is not E.164 (e.g. +14155550123). Set TWILIO_DEFAULT_COUNTRY_CODE to auto-prefix local numbers.`,
    };
  }
  try {
    const callbackBase = twilioStatusCallbacksEnabled() ? publicBaseUrlForCallbacks() : null;
    const messagingServiceSid = env('TWILIO_MESSAGING_SERVICE_SID');
    const msg = await getTwilio().messages.create({
      to,
      body: params.body,
      ...(messagingServiceSid ? { messagingServiceSid } : { from: env('TWILIO_FROM_NUMBER') }),
      ...(callbackBase ? { statusCallback: `${callbackBase}/api/webhooks/twilio/sms-status` } : {}),
    });
    return { channel: 'twilio_sms', delivery_status: msg.status || 'queued', provider_message_id: msg.sid };
  } catch (err) {
    return {
      channel: 'twilio_sms',
      delivery_status: 'failed',
      provider_message_id: '',
      error: `twilio: ${err instanceof Error ? err.message : 'send failed'}`,
    };
  }
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

function formatWhen(iso: string): string {
  const tz = env('APP_TIMEZONE') || 'UTC';
  try {
    return new Date(iso).toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: tz,
      timeZoneName: 'short',
    });
  } catch {
    return new Date(iso).toUTCString();
  }
}

function scheduleLabel(activeFrom?: string | null, activeUntil?: string | null): {
  label: string;
  hasFrom: boolean;
} {
  const hasFrom = Boolean(activeFrom && !Number.isNaN(Date.parse(activeFrom)));
  const hasUntil = Boolean(activeUntil && !Number.isNaN(Date.parse(activeUntil)));
  const label =
    hasFrom && hasUntil
      ? `${formatWhen(activeFrom!)} – ${formatWhen(activeUntil!)}`
      : hasFrom
        ? `Opens ${formatWhen(activeFrom!)}`
        : hasUntil
          ? `Active now until ${formatWhen(activeUntil!)}`
          : 'Active immediately';
  return { label, hasFrom };
}

function wrapHtml(inner: string): string {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f8fafc;">
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#0f172a;max-width:560px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">
      ${inner}
    </div>
  </body></html>`;
}

// ---------------------------------------------------------------------------
// Public send APIs
// ---------------------------------------------------------------------------

export interface InviteDispatchParams {
  driveId: string;
  inviteId: string;
  orgName: string;
  driveName: string;
  candidateName: string;
  candidateEmail: string;
  candidatePhone?: string;
  challengeTitle: string;
  accessCode: string;
  baseUrl: string;
  activeFrom?: string | null;
  activeUntil?: string | null;
}

export async function sendCandidateDriveInvite(
  params: InviteDispatchParams
): Promise<{ emailMessage: OutboxMessage; smsMessage: OutboxMessage | null }> {
  const accessUrl = `${params.baseUrl}/?code=${encodeURIComponent(params.accessCode)}`;
  const qrDataUrl = await generateAccessQrDataUrl(accessUrl);
  const qrBase64Png = qrDataUrl.replace(/^data:image\/png;base64,/, '');
  const { label, hasFrom } = scheduleLabel(params.activeFrom, params.activeUntil);

  const subject = `[${params.orgName}] Your assessment invite: ${params.driveName}`;
  const bodyText = [
    `Hello ${params.candidateName},`,
    '',
    `${params.orgName} has invited you to complete the "${params.driveName}" technical assessment on PromptProof.`,
    '',
    `Assigned challenge: ${params.challengeTitle}`,
    `Access code: ${params.accessCode}`,
    `Assessment window: ${label}`,
    `Start here: ${accessUrl}`,
    '',
    hasFrom
      ? `Your code becomes active at ${formatWhen(params.activeFrom!)}. Open the link or scan the QR code during the window to begin.`
      : 'Open the link above or scan the QR code to begin your AI-assisted coding assessment.',
    '',
    'Good luck,',
    `${params.orgName} via PromptProof`,
  ].join('\n');

  const html = wrapHtml(`
      <p style="font-size:13px;color:#475569;margin:0 0 8px;">${escapeHtml(params.orgName)} · Placement Drive</p>
      <h2 style="margin:0 0 12px;font-size:20px;">${escapeHtml(params.driveName)}</h2>
      <p style="font-size:14px;line-height:1.6;">Hello <strong>${escapeHtml(params.candidateName)}</strong>, your assessment invite is ready.</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px;margin:16px 0;">
        <div style="font-size:12px;color:#64748b;">Assigned challenge</div>
        <div style="font-size:15px;font-weight:600;margin-bottom:12px;">${escapeHtml(params.challengeTitle)}</div>
        <div style="font-size:12px;color:#64748b;">Access code</div>
        <div style="font-family:ui-monospace,SFMono-Regular,monospace;font-size:22px;font-weight:700;letter-spacing:0.08em;color:#3730a3;margin-bottom:12px;">${escapeHtml(params.accessCode)}</div>
        <div style="font-size:12px;color:#64748b;">Assessment window</div>
        <div style="font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(label)}</div>
      </div>
      <div style="text-align:center;margin:20px 0;">
        <a href="${escapeHtml(accessUrl)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 20px;border-radius:8px;">Start assessment</a>
      </div>
      <div style="text-align:center;margin:20px 0;">
        <img src="cid:access_qr" alt="Assessment QR code" width="200" height="200" style="border:1px solid #e2e8f0;border-radius:8px;" />
        <p style="font-size:12px;color:#64748b;margin-top:8px;">Scan on your phone or open: <a href="${escapeHtml(accessUrl)}">${escapeHtml(accessUrl)}</a></p>
      </div>
  `);

  const emailOutboxId = insertOutbox({
    drive_id: params.driveId,
    invite_id: params.inviteId,
    recipient_email: params.candidateEmail,
    recipient_phone: params.candidatePhone || '',
    channel: resendKey() ? 'resend_email' : smtpConfigured() ? 'smtp_email' : 'outbox_preview',
    subject,
    body_text: bodyText,
    qr_data_url: qrDataUrl,
    kind: 'invite',
  });

  const emailRes = await sendEmail({
    to: params.candidateEmail,
    subject,
    text: bodyText,
    html,
    qrBase64Png,
    idempotencyKey: `invite-${emailOutboxId}`,
    kind: 'invite',
  });
  const emailMessage = finalizeOutbox(emailOutboxId, emailRes);

  let smsMessage: OutboxMessage | null = null;
  if (params.candidatePhone && params.candidatePhone.trim() && twilioConfigured()) {
    const smsBody = `${params.orgName}: your PromptProof code for ${params.driveName} is ${params.accessCode} (${label}). Start: ${accessUrl}`;
    const smsOutboxId = insertOutbox({
      drive_id: params.driveId,
      invite_id: params.inviteId,
      recipient_email: params.candidateEmail,
      recipient_phone: params.candidatePhone.trim(),
      channel: 'twilio_sms',
      subject: `SMS invite (${params.accessCode})`,
      body_text: smsBody,
      qr_data_url: '',
      kind: 'invite',
    });
    const smsRes = await sendSms({ toPhone: params.candidatePhone, body: smsBody, outboxId: smsOutboxId });
    smsMessage = finalizeOutbox(smsOutboxId, smsRes);
  }

  return { emailMessage, smsMessage };
}

export async function sendStatusUpdateEmail(params: {
  driveId?: string | null;
  inviteId?: string | null;
  recipientEmail: string;
  recipientPhone?: string;
  subject: string;
  bodyText: string;
  sendSmsIfAvailable?: boolean;
  kind?: MessageKind;
}): Promise<OutboxMessage> {
  const kind = params.kind ?? 'status';
  const html = wrapHtml(`
      <p style="font-size:12px;color:#64748b;margin:0 0 8px;">PromptProof notification</p>
      <h2 style="margin:0 0 12px;font-size:18px;">${escapeHtml(params.subject)}</h2>
      <p style="font-size:14px;line-height:1.65;white-space:pre-line;">${escapeHtml(params.bodyText)}</p>
  `);

  const outboxId = insertOutbox({
    drive_id: params.driveId ?? null,
    invite_id: params.inviteId ?? null,
    recipient_email: params.recipientEmail,
    recipient_phone: params.recipientPhone || '',
    channel: resendKey() ? 'resend_email' : smtpConfigured() ? 'smtp_email' : 'outbox_preview',
    subject: params.subject,
    body_text: params.bodyText,
    qr_data_url: '',
    kind,
  });

  const emailRes = await sendEmail({
    to: params.recipientEmail,
    subject: params.subject,
    text: params.bodyText,
    html,
    idempotencyKey: `${kind}-${outboxId}`,
    kind,
  });
  const saved = finalizeOutbox(outboxId, emailRes);

  if (params.sendSmsIfAvailable && params.recipientPhone?.trim() && twilioConfigured()) {
    const smsBody = `${params.subject}: ${params.bodyText.replace(/\s+/g, ' ').slice(0, 300)}`;
    const smsOutboxId = insertOutbox({
      drive_id: params.driveId ?? null,
      invite_id: params.inviteId ?? null,
      recipient_email: params.recipientEmail,
      recipient_phone: params.recipientPhone.trim(),
      channel: 'twilio_sms',
      subject: `SMS: ${params.subject}`,
      body_text: smsBody,
      qr_data_url: '',
      kind,
    });
    const smsRes = await sendSms({ toPhone: params.recipientPhone, body: smsBody, outboxId: smsOutboxId });
    finalizeOutbox(smsOutboxId, smsRes);
  }

  return saved;
}

// ---------------------------------------------------------------------------
// Background invite dispatch queue (throttled to the provider's rate limit)
// ---------------------------------------------------------------------------

const queuedInviteIds = new Set<string>();
let queueTail: Promise<void> = Promise.resolve();
let lastSendAt = 0;

function minIntervalMs(): number {
  const rps = Number(env('EMAIL_MAX_PER_SECOND') || 2); // Resend default team limit is 2 req/s
  return Math.max(50, Math.round(1000 / (Number.isFinite(rps) && rps > 0 ? rps : 2)));
}

export function isInviteQueued(inviteId: string): boolean {
  return queuedInviteIds.has(inviteId);
}

/**
 * Queues invite emails/SMS to send in the background so large rosters never block an HTTP
 * request. Progress streams to evaluator dashboards via `drive:event`. Returns how many
 * invites were newly queued (already-queued invites are skipped).
 */
export function queueInviteDispatch(jobs: InviteDispatchParams[]): number {
  let queued = 0;
  for (const job of jobs) {
    if (queuedInviteIds.has(job.inviteId)) continue;
    queuedInviteIds.add(job.inviteId);
    queued += 1;
    db.prepare(`UPDATE drive_invites SET email_delivery_status = 'queued' WHERE id = ?`).run(job.inviteId);

    queueTail = queueTail.then(async () => {
      const wait = lastSendAt + minIntervalMs() - Date.now();
      if (wait > 0) await sleep(wait);
      lastSendAt = Date.now();
      try {
        const res = await sendCandidateDriveInvite(job);
        const sentAt = new Date().toISOString();
        db.prepare(
          `UPDATE drive_invites
           SET status = CASE WHEN status = 'pending' THEN 'invited' ELSE status END,
               email_sent_at = ?,
               sms_sent_at = COALESCE(?, sms_sent_at),
               email_delivery_status = ?
           WHERE id = ?`
        ).run(sentAt, res.smsMessage ? sentAt : null, res.emailMessage.delivery_status, job.inviteId);
        emitDriveEvent(job.driveId, {
          kind: 'invite_status',
          invite_id: job.inviteId,
          status: res.emailMessage.delivery_status,
        });
      } catch (err) {
        console.error(`[comms] invite ${job.inviteId} dispatch crashed:`, err);
        db.prepare(`UPDATE drive_invites SET email_delivery_status = ? WHERE id = ?`).run(
          'failed',
          job.inviteId
        );
        emitDriveEvent(job.driveId, { kind: 'invite_status', invite_id: job.inviteId, status: 'failed' });
      } finally {
        queuedInviteIds.delete(job.inviteId);
      }
    });
  }
  return queued;
}

/** Invites left in "queued" by a crash/restart are reset so they can be re-dispatched. */
export function recoverStaleQueuedInvites(): number {
  const res = db
    .prepare(`UPDATE drive_invites SET email_delivery_status = 'not_sent' WHERE email_delivery_status = 'queued'`)
    .run();
  return res.changes;
}

// ---------------------------------------------------------------------------
// Webhooks: Resend (Svix-signed) and Twilio status callbacks
// ---------------------------------------------------------------------------

function recordWebhookOnce(id: string, provider: string, eventType: string): boolean {
  const res = db
    .prepare(`INSERT OR IGNORE INTO webhook_events (id, provider, event_type, received_at) VALUES (?, ?, ?, ?)`)
    .run(`${provider}:${id}`, provider, eventType, new Date().toISOString());
  return res.changes > 0;
}

/**
 * Verifies a Resend webhook. Resend signs with Svix: HMAC-SHA256 over
 * `${svix-id}.${svix-timestamp}.${rawBody}` using the base64 secret after the `whsec_` prefix.
 */
export function verifyResendSignature(
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  secret = env('RESEND_WEBHOOK_SECRET'),
  nowSec = Math.floor(Date.now() / 1000)
): boolean {
  if (!secret) return false;
  const h = (k: string) => {
    const v = headers[k];
    return Array.isArray(v) ? v[0] : v || '';
  };
  const id = h('svix-id');
  const timestamp = h('svix-timestamp');
  const sigHeader = h('svix-signature');
  if (!id || !timestamp || !sigHeader) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 5 * 60) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${id}.${timestamp}.${rawBody.toString('utf8')}`)
    .digest('base64');
  const expectedBuf = Buffer.from(expected);

  return sigHeader.split(' ').some((part) => {
    const [, sig] = part.split(',');
    if (!sig) return false;
    const sigBuf = Buffer.from(sig);
    return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
  });
}

const RESEND_EVENT_STATUS: Record<string, string> = {
  'email.sent': 'sent',
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delivery_delayed',
  'email.opened': 'opened',
  'email.clicked': 'clicked',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
};

function applyProviderStatus(providerMessageId: string, nextStatus: string, detail = ''): boolean {
  const row = db
    .prepare('SELECT * FROM email_outbox WHERE provider_message_id = ? LIMIT 1')
    .get(providerMessageId) as Record<string, unknown> | undefined;
  if (!row) return false;

  const current = String(row.delivery_status);
  if (rankOf(nextStatus) < rankOf(current)) return true; // stale/out-of-order event

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE email_outbox SET delivery_status = ?, error_detail = CASE WHEN ? <> '' THEN ? ELSE error_detail END, updated_at = ? WHERE id = ?`
  ).run(nextStatus, detail, detail, now, String(row.id));

  const inviteId = row.invite_id ? String(row.invite_id) : null;
  const isEmail = String(row.channel) !== 'twilio_sms';
  if (inviteId && isEmail && String(row.kind) === 'invite') {
    const latest = db
      .prepare(
        `SELECT id FROM email_outbox WHERE invite_id = ? AND kind = 'invite' AND channel <> 'twilio_sms'
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(inviteId) as { id: string } | undefined;
    if (latest?.id === String(row.id)) {
      db.prepare('UPDATE drive_invites SET email_delivery_status = ? WHERE id = ?').run(nextStatus, inviteId);
    }
  }

  if (row.drive_id) {
    emitDriveEvent(String(row.drive_id), { kind: 'delivery_status', invite_id: inviteId, status: nextStatus });
  }
  return true;
}

export function handleResendWebhook(
  svixId: string,
  payload: { type?: string; data?: { email_id?: string; bounce?: { message?: string }; failed?: { reason?: string } } }
): { handled: boolean; reason?: string } {
  const type = String(payload.type || '');
  const status = RESEND_EVENT_STATUS[type];
  const emailId = payload.data?.email_id;
  if (!status || !emailId) return { handled: false, reason: `ignored event ${type}` };
  if (!recordWebhookOnce(svixId, 'resend', type)) return { handled: true, reason: 'duplicate' };
  const detail = payload.data?.bounce?.message || payload.data?.failed?.reason || '';
  const found = applyProviderStatus(emailId, status, detail ? `${type}: ${detail}`.slice(0, 300) : '');
  return { handled: found, reason: found ? undefined : 'unknown email id' };
}

export function verifyTwilioSignature(signature: string, url: string, params: Record<string, string>): boolean {
  const token = env('TWILIO_AUTH_TOKEN');
  if (!token || !signature) return false;
  return twilio.validateRequest(token, signature, url, params);
}

export function twilioCallbackUrl(): string | null {
  const base = publicBaseUrlForCallbacks();
  return base ? `${base}/api/webhooks/twilio/sms-status` : null;
}

export function handleTwilioStatus(params: Record<string, string>): boolean {
  const sid = params.MessageSid || params.SmsSid;
  const status = (params.MessageStatus || params.SmsStatus || '').toLowerCase();
  if (!sid || !status) return false;
  if (!recordWebhookOnce(`${sid}:${status}`, 'twilio', status)) return true;
  const detail = params.ErrorCode ? `twilio_error_${params.ErrorCode}` : '';
  return applyProviderStatus(sid, status, detail);
}
