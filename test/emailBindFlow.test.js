process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');

test('NodeLoc user can bind/verify unique email and then set password while preserving OAuth', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-emailbind-test-'));
  const rawDb = new Database(path.join(dir, 'panel.db'));
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      name TEXT,
      email TEXT,
      email_verified_at TEXT,
      auth_type TEXT DEFAULT 'email',
      password_hash TEXT,
      oauth_provider TEXT,
      oauth_subject TEXT,
      trust_level INTEGER DEFAULT 1,
      is_admin INTEGER DEFAULT 0,
      is_blocked INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      traffic_limit INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique
      ON users(LOWER(TRIM(email)))
      WHERE email IS NOT NULL AND TRIM(email) != '';
  `);
  rawDb.prepare(`
    INSERT INTO users (id, username, name, email, auth_type, password_hash, oauth_provider, oauth_subject)
    VALUES
      (1, 'admin', 'admin', 'taken@example.com', 'email', 'hashed-pw', NULL, NULL),
      (2, 'nluser', 'nluser', NULL, 'nodeloc', NULL, 'nodeloc', 'sub-222')
  `).run();

  const sentEmails = [];
  const dbPath = require.resolve('../src/services/database');
  const mailerPath = require.resolve('../src/services/mailer');
  const panelPath = require.resolve('../src/routes/panel');
  const authMwPath = require.resolve('../src/middleware/auth');
  const csrfMwPath = require.resolve('../src/middleware/csrf');
  const prev = [dbPath, mailerPath, panelPath, authMwPath, csrfMwPath].map((p) => [p, require.cache[p]]);

  delete require.cache[panelPath];
  require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: {
      getDb: () => rawDb,
      getUserById: (id) => rawDb.prepare('SELECT * FROM users WHERE id = ?').get(id),
      getSetting: () => '',
      addAuditLog: () => {},
    },
  };
  require.cache[mailerPath] = {
    id: mailerPath, filename: mailerPath, loaded: true,
    exports: {
      getConfig: () => ({ enabled: true, host: 'smtp.test', user: 'u', pass: 'p' }),
      escapeHtml: (s) => String(s),
      sendMail: async (msg) => { sentEmails.push(msg); },
    },
  };
  require.cache[authMwPath] = {
    id: authMwPath, filename: authMwPath, loaded: true,
    exports: {
      requireAuth: (req, _res, next) => { req.user = rawDb.prepare('SELECT * FROM users WHERE id = 2').get(); next(); },
    },
  };
  require.cache[csrfMwPath] = {
    id: csrfMwPath, filename: csrfMwPath, loaded: true,
    exports: { csrfProtection: (_req, _res, next) => next() },
  };

  t.after(async () => {
    for (const [p, m] of prev) {
      if (m) require.cache[p] = m;
      else delete require.cache[p];
    }
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const panelRouter = require('../src/routes/panel');
  const app = express();
  app.use(express.json());
  app.use('/', panelRouter);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Cannot set password before email is verified
  let r = await fetch(`${base}/api/account/set-password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword: 'password123', confirmPassword: 'password123' }),
  });
  assert.equal(r.status, 400);

  // 2. Reject duplicate email owned by another user
  r = await fetch(`${base}/api/account/email/send-code`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'TAKEN@example.com' }),
  });
  assert.equal(r.status, 400);
  assert.equal(sentEmails.length, 0);

  // 3. Send verification code for unique email
  r = await fetch(`${base}/api/account/email/send-code`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fresh@example.com' }),
  });
  assert.equal(r.status, 200);
  assert.equal(sentEmails.length, 1);
  const code = (sentEmails[0].text.match(/(\d{6})/) || [])[1];
  assert.ok(code);

  // 4. Wrong code fails
  r = await fetch(`${base}/api/account/email/verify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fresh@example.com', code: '000000' }),
  });
  assert.equal(r.status, 400);

  // 5. Correct code binds & verifies email while keeping OAuth identity
  r = await fetch(`${base}/api/account/email/verify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fresh@example.com', code }),
  });
  assert.equal(r.status, 200);
  let u = rawDb.prepare('SELECT * FROM users WHERE id = 2').get();
  assert.equal(u.email, 'fresh@example.com');
  assert.ok(u.email_verified_at);
  assert.equal(u.oauth_provider, 'nodeloc');
  assert.equal(u.oauth_subject, 'sub-222');

  // 6. Now user can set password (still keeping OAuth identity!)
  r = await fetch(`${base}/api/account/set-password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword: 'password123', confirmPassword: 'password123' }),
  });
  assert.equal(r.status, 200);
  u = rawDb.prepare('SELECT * FROM users WHERE id = 2').get();
  assert.ok(u.password_hash);
  assert.equal(u.oauth_provider, 'nodeloc');
  assert.equal(u.oauth_subject, 'sub-222');

  // 7. Second set-password call is rejected
  r = await fetch(`${base}/api/account/set-password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword: 'password456', confirmPassword: 'password456' }),
  });
  assert.equal(r.status, 400);
});
