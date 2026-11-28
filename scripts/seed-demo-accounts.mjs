// Creates (or resets) the demo logins listed in README.md.
//   npm run seed:demo-accounts
// Safe to run repeatedly. Refuses to run when NODE_ENV=production unless --force is passed.
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';

const DEMO_PASSWORD = 'Demo@12345';
const ORG_NAME = 'Demo Hiring Co';

if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
  console.error('Refusing to create demo accounts with NODE_ENV=production. Pass --force if you really mean it.');
  process.exit(1);
}

const dbPath = path.resolve(process.env.DATABASE_PATH || 'data/promptproof.db');
if (!fs.existsSync(dbPath)) {
  console.error(`Database not found at ${dbPath}. Start the server once (npm run dev or npm start) so it creates the schema.`);
  process.exit(1);
}

const db = new Database(dbPath);
db.pragma('busy_timeout = 5000');
const now = new Date().toISOString();
const hash = bcrypt.hashSync(DEMO_PASSWORD, 10);

let org = db.prepare('SELECT id, org_code FROM organizations WHERE name = ?').get(ORG_NAME);
if (!org) {
  const id = `org-${crypto.randomBytes(4).toString('hex')}`;
  const code = `ORG-DEMOHI-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare('INSERT INTO organizations (id, name, domain, org_code, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    ORG_NAME,
    'promptproof.local',
    code,
    now
  );
  org = { id, org_code: code };
}

const accounts = [
  { email: 'orgadmin@promptproof.local', name: 'Olivia Org-Admin', role: 'admin', org: org.id },
  { email: 'evaluator@promptproof.local', name: 'Evan Evaluator', role: 'evaluator', org: org.id },
  { email: 'candidate@promptproof.local', name: 'Casey Candidate', role: 'candidate', org: null },
];

for (const a of accounts) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(a.email);
  if (existing) {
    db.prepare('UPDATE users SET password_hash = ?, role = ?, org_id = ?, name = ? WHERE id = ?').run(hash, a.role, a.org, a.name, existing.id);
  } else {
    db.prepare(
      `INSERT INTO users (id, email, name, role, password_hash, org_id, is_platform_admin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(`usr-${crypto.randomBytes(5).toString('hex')}`, a.email, a.name, a.role, hash, a.org, now);
  }
}

// Let the platform admin (from ADMIN_EMAIL) create drives inside the demo organization.
const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
if (adminEmail) {
  db.prepare('UPDATE users SET org_id = COALESCE(org_id, ?) WHERE email = ? AND is_platform_admin = 1').run(org.id, adminEmail);
}

db.close();
console.log(`Demo accounts ready in "${ORG_NAME}" (${org.org_code}). Password for all: ${DEMO_PASSWORD}`);
for (const a of accounts) console.log(`  ${a.role.padEnd(9)} ${a.email}`);
