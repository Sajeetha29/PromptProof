import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

// Isolated throwaway database for this test run (must be set before importing server modules).
process.env.DATABASE_PATH = path.join(os.tmpdir(), `promptproof-test-${process.pid}-${Date.now()}.db`);
delete process.env.RESEND_API_KEY;
delete process.env.SMTP_HOST;

const { initSchema, db } = await import('./db');
const comms = await import('./comms');
initSchema();

const SECRET_BYTES = crypto.randomBytes(24);
const SECRET = `whsec_${SECRET_BYTES.toString('base64')}`;

function sign(id: string, ts: number, body: string): string {
  return 'v1,' + crypto.createHmac('sha256', SECRET_BYTES).update(`${id}.${ts}.${body}`).digest('base64');
}

test('verifyResendSignature accepts a valid Svix signature', () => {
  const body = JSON.stringify({ type: 'email.delivered', data: { email_id: 'abc' } });
  const ts = Math.floor(Date.now() / 1000);
  const headers = { 'svix-id': 'msg_1', 'svix-timestamp': String(ts), 'svix-signature': sign('msg_1', ts, body) };
  assert.equal(comms.verifyResendSignature(Buffer.from(body), headers, SECRET, ts), true);
});

test('verifyResendSignature rejects tampered body, wrong secret, and stale timestamps', () => {
  const body = '{"type":"email.delivered"}';
  const ts = Math.floor(Date.now() / 1000);
  const headers = { 'svix-id': 'msg_2', 'svix-timestamp': String(ts), 'svix-signature': sign('msg_2', ts, body) };
  assert.equal(comms.verifyResendSignature(Buffer.from(body + ' '), headers, SECRET, ts), false);
  assert.equal(
    comms.verifyResendSignature(Buffer.from(body), headers, `whsec_${crypto.randomBytes(24).toString('base64')}`, ts),
    false
  );
  assert.equal(comms.verifyResendSignature(Buffer.from(body), headers, SECRET, ts + 600), false);
  assert.equal(comms.verifyResendSignature(Buffer.from(body), {}, SECRET, ts), false);
  assert.equal(comms.verifyResendSignature(Buffer.from(body), headers, '', ts), false);
});

test('verifyResendSignature accepts when any of several rotated signatures matches', () => {
  const body = '{}';
  const ts = Math.floor(Date.now() / 1000);
  const headers = {
    'svix-id': 'msg_3',
    'svix-timestamp': String(ts),
    'svix-signature': `v1,${crypto.randomBytes(32).toString('base64')} ${sign('msg_3', ts, body)}`,
  };
  assert.equal(comms.verifyResendSignature(Buffer.from(body), headers, SECRET, ts), true);
});

test('webhook statuses only move forward and duplicates are ignored', () => {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO email_outbox (id, drive_id, invite_id, recipient_email, recipient_phone, channel, subject, body_text,
       qr_data_url, delivery_status, provider_message_id, created_at, updated_at, kind)
     VALUES ('ob-1', NULL, NULL, 'a@example.com', '', 'resend_email', 's', 'b', '', 'accepted', 'em_1', ?, ?, 'status')`
  ).run(now, now);

  const status = () =>
    (db.prepare(`SELECT delivery_status FROM email_outbox WHERE id = 'ob-1'`).get() as { delivery_status: string })
      .delivery_status;

  assert.deepEqual(comms.handleResendWebhook('evt-1', { type: 'email.delivered', data: { email_id: 'em_1' } }), {
    handled: true,
    reason: undefined,
  });
  assert.equal(status(), 'delivered');

  // Late "sent" must not regress "delivered"
  comms.handleResendWebhook('evt-2', { type: 'email.sent', data: { email_id: 'em_1' } });
  assert.equal(status(), 'delivered');

  // Same svix id replayed is a no-op
  assert.equal(comms.handleResendWebhook('evt-2', { type: 'email.sent', data: { email_id: 'em_1' } }).reason, 'duplicate');

  // A bounce is terminal and always wins
  comms.handleResendWebhook('evt-3', { type: 'email.bounced', data: { email_id: 'em_1', bounce: { message: 'mailbox full' } } });
  assert.equal(status(), 'bounced');

  // Unknown event types are ignored
  assert.equal(comms.handleResendWebhook('evt-4', { type: 'contact.created', data: {} }).handled, false);
});

test('normalizePhone keeps E.164 and rejects ambiguous local numbers without a default country code', () => {
  delete process.env.TWILIO_DEFAULT_COUNTRY_CODE;
  assert.equal(comms.normalizePhone('+1 (415) 555-0123'), '+14155550123');
  assert.equal(comms.normalizePhone('4155550123'), null);
  process.env.TWILIO_DEFAULT_COUNTRY_CODE = '91';
  assert.equal(comms.normalizePhone('09876543210'), '+919876543210');
  delete process.env.TWILIO_DEFAULT_COUNTRY_CODE;
});

test('status emails are recorded as not_configured when no provider is set', async () => {
  const msg = await comms.sendStatusUpdateEmail({
    recipientEmail: 'nobody@example.com',
    subject: 'Hello',
    bodyText: 'Test',
  });
  assert.equal(msg.channel, 'outbox_preview');
  assert.equal(msg.delivery_status, 'not_configured');
  assert.equal(comms.getCommsConfigStatus().active_email_provider, 'none');
});

test('getAppBaseUrl ignores request Origin in production', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevUrl = process.env.APP_URL;
  process.env.APP_URL = '';
  process.env.NODE_ENV = 'production';
  assert.equal(comms.getAppBaseUrl('https://evil.example'), 'http://localhost:3000');
  process.env.NODE_ENV = 'development';
  assert.equal(comms.getAppBaseUrl('https://dev.example'), 'https://dev.example');
  process.env.APP_URL = 'https://assess.example.com/';
  assert.equal(comms.getAppBaseUrl('https://evil.example'), 'https://assess.example.com');
  process.env.NODE_ENV = prevEnv;
  process.env.APP_URL = prevUrl;
});
