const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const crypto = require('node:crypto');

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';

const db = require('../src/services/database');
const mailer = require('../src/services/mailer');
const configEvents = require('../src/services/configEvents');
const authRoutePath = require.resolve('../src/routes/auth');

function loadFreshAuthRoutes() {
  delete require.cache[authRoutePath];
  return require('../src/routes/auth');
}

async function startServer(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

test('POST /auth/send-email-code rejects non-first-user registration without invite code', async (t) => {
  t.mock.method(db, 'getUserByEmail', () => null);
  t.mock.method(db, 'getAllUsers', () => []);
  t.mock.method(db, 'getUserCount', () => 1);
  t.mock.method(db, 'getSetting', (key) => {
    if (key === 'registration_open') return 'true';
    if (key === 'invite_registration_enabled') return 'true';
    if (key === 'allowed_email_domains') return '';
    return '';
  });
  t.mock.method(db, 'getUsableInviteCode', () => null);
  t.mock.method(mailer, 'sendMail', async () => {
    throw new Error('sendMail should not be called');
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = req.session || { csrfToken: 'test-csrf-token' }; next(); });
  app.use('/auth', loadFreshAuthRoutes());

  const { server, baseUrl } = await startServer(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const resp = await fetch(`${baseUrl}/auth/send-email-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'test-csrf-token' },
    body: JSON.stringify({ email: 'new@example.com' }),
  });
  assert.equal(resp.status, 200);
  assert.deepEqual(await resp.json(), { ok: false, error: '请输入邀请码' });
});

test('POST /auth/email-register consumes invite code for non-first user registration', async (t) => {
  let capturedInviteCode = '';
  let sendMailCalls = 0;

  t.mock.method(crypto, 'randomInt', () => 123456);
  t.mock.method(db, 'getUserByEmail', () => null);
  t.mock.method(db, 'getAllUsers', () => []);
  t.mock.method(db, 'getUserByUsername', () => null);
  t.mock.method(db, 'getUserCount', () => 1);
  t.mock.method(db, 'getSetting', (key) => {
    if (key === 'registration_open') return 'true';
    if (key === 'invite_registration_enabled') return 'true';
    if (key === 'allowed_email_domains') return '';
    return '';
  });
  t.mock.method(db, 'getUsableInviteCode', (code) => (String(code || '').toUpperCase() === 'INVITE24' ? { id: 9, code: 'INVITE24' } : null));
  t.mock.method(db, 'createInvitedEmailUser', ({ inviteCode }) => {
    capturedInviteCode = inviteCode;
    return { id: 7, username: 'newuser', is_blocked: 0 };
  });
  t.mock.method(db, 'addAuditLog', () => {});
  t.mock.method(configEvents, 'emitSyncAll', () => {});
  t.mock.method(mailer, 'sendMail', async () => {
    sendMailCalls++;
  });

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, _res, next) => {
    req.session = req.session || { csrfToken: 'test-csrf-token' };
    req.logIn = (user, cb) => {
      req.user = user;
      cb(null);
    };
    next();
  });
  app.use('/auth', loadFreshAuthRoutes());

  const { server, baseUrl } = await startServer(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const sendResp = await fetch(`${baseUrl}/auth/send-email-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'test-csrf-token' },
    body: JSON.stringify({ email: 'new@example.com', inviteCode: 'INVITE24' }),
  });
  assert.equal(sendResp.status, 200);
  assert.deepEqual(await sendResp.json(), { ok: true });
  assert.equal(sendMailCalls, 1);

  const registerResp = await fetch(`${baseUrl}/auth/email-register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _csrf: 'test-csrf-token',
      email: 'new@example.com',
      inviteCode: 'invite24',
      code: '123456',
      password: 'abcDEF123!',
      passwordConfirm: 'abcDEF123!',
    }),
    redirect: 'manual',
  });

  assert.equal(registerResp.status, 302);
  assert.equal(registerResp.headers.get('location'), '/');
  assert.equal(capturedInviteCode, 'INVITE24');
});

test('POST /auth/generate-invite-code returns 410 because invites moved to /shop', async (t) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, is_blocked: 0, trust_level: 0 };
    req.isAuthenticated = () => true;
    req.session = { csrfToken: 'test-csrf-token' };
    next();
  });
  app.use('/auth', loadFreshAuthRoutes());

  const { server, baseUrl } = await startServer(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const resp = await fetch(`${baseUrl}/auth/generate-invite-code`, {
    method: 'POST',
    headers: { 'X-CSRF-Token': 'test-csrf-token' },
  });
  assert.equal(resp.status, 410);
  const data = await resp.json();
  assert.equal(data.ok, false);
  assert.equal(data.reason, 'moved_to_shop');
});

test('POST /auth/send-email-code always requires invite code regardless of legacy setting', async (t) => {
  t.mock.method(db, 'getUserByEmail', () => null);
  t.mock.method(db, 'getAllUsers', () => []);
  t.mock.method(db, 'getUserCount', () => 1);
  t.mock.method(db, 'getUsableInviteCode', () => null);
  t.mock.method(db, 'getSetting', (key) => {
    if (key === 'invite_registration_enabled') return 'false';
    if (key === 'allowed_email_domains') return '';
    return '';
  });
  let sendMailCalls = 0;
  t.mock.method(mailer, 'sendMail', async () => {
    sendMailCalls++;
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = req.session || { csrfToken: 'test-csrf-token' }; next(); });
  app.use('/auth', loadFreshAuthRoutes());

  const { server, baseUrl } = await startServer(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const resp = await fetch(`${baseUrl}/auth/send-email-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'test-csrf-token' },
    body: JSON.stringify({ email: 'new@example.com', inviteCode: '' }),
  });
  assert.equal(resp.status, 200);
  const data = await resp.json();
  assert.equal(data.ok, false);
  assert.match(data.error, /邀请码/);
  assert.equal(sendMailCalls, 0);
});

test('POST /auth/send-email-code returns smtp auth failure details', async (t) => {
  t.mock.method(db, 'getUserByEmail', () => null);
  t.mock.method(db, 'getAllUsers', () => []);
  t.mock.method(db, 'getUserCount', () => 1);
  t.mock.method(db, 'getSetting', (key) => {
    if (key === 'registration_open') return 'true';
    if (key === 'invite_registration_enabled') return 'true';
    if (key === 'allowed_email_domains') return 'gmail.com';
    return '';
  });
  t.mock.method(db, 'getUsableInviteCode', () => ({ id: 9, code: 'INVITE24' }));
  t.mock.method(mailer, 'sendMail', async () => {
    const err = new Error('Invalid login: 535 Authentication failed');
    err.code = 'EAUTH';
    err.responseCode = 535;
    throw err;
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = req.session || { csrfToken: 'test-csrf-token' }; next(); });
  app.use('/auth', loadFreshAuthRoutes());

  const { server, baseUrl } = await startServer(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const resp = await fetch(`${baseUrl}/auth/send-email-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'test-csrf-token' },
    body: JSON.stringify({ email: 'new@gmail.com', inviteCode: 'INVITE24' }),
  });
  assert.equal(resp.status, 200);
  assert.deepEqual(await resp.json(), { ok: false, error: '邮件服务认证失败，请检查后台 SMTP 用户名或密码' });
});

test('POST /auth/email-register preserves code on password mismatch or invite race, and 5 failures do not bypass 60s cooldown', async (t) => {
  let createCalls = 0;
  t.mock.method(crypto, 'randomInt', () => 654321);
  t.mock.method(db, 'getUserByEmail', () => null);
  t.mock.method(db, 'getAllUsers', () => []);
  t.mock.method(db, 'getUserByUsername', () => null);
  t.mock.method(db, 'getUserCount', () => 1);
  t.mock.method(db, 'getSetting', (key) => {
    if (key === 'registration_open') return 'true';
    if (key === 'invite_registration_enabled') return 'true';
    if (key === 'allowed_email_domains') return '';
    return '';
  });
  t.mock.method(db, 'getUsableInviteCode', (code) => {
    const c = String(code || '').toUpperCase();
    return (c === 'RACECODE' || c === 'GOODCODE') ? { id: 1, code: c } : null;
  });
  t.mock.method(db, 'createInvitedEmailUser', ({ inviteCode }) => {
    createCalls += 1;
    if (inviteCode === 'RACECODE') {
      throw new Error('invite already used');
    }
    return { id: 8, username: 'raceok', is_blocked: 0 };
  });
  t.mock.method(db, 'addAuditLog', () => {});
  t.mock.method(configEvents, 'emitSyncAll', () => {});
  t.mock.method(mailer, 'sendMail', async () => {});

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, _res, next) => {
    req.session = req.session || { csrfToken: 'test-csrf-token' };
    req.logIn = (user, cb) => { req.user = user; cb(null); };
    next();
  });
  app.use('/auth', loadFreshAuthRoutes());

  const { server, baseUrl } = await startServer(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  // 1. Send code
  const sendRes = await fetch(`${baseUrl}/auth/send-email-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'test-csrf-token' },
    body: JSON.stringify({ email: 'race@example.com', inviteCode: 'RACECODE' }),
  });
  assert.equal((await sendRes.json()).ok, true);

  // 2. Password mismatch fails BEFORE consuming verification code
  let regRes = await fetch(`${baseUrl}/auth/email-register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _csrf: 'test-csrf-token',
      email: 'race@example.com',
      inviteCode: 'RACECODE',
      code: '654321',
      password: 'Password123',
      passwordConfirm: 'Different123',
    }),
    redirect: 'manual',
  });
  assert.equal(regRes.status, 302);
  assert.match(decodeURIComponent(regRes.headers.get('location')), /两次密码不一致/);

  // 3. Concurrent invite already used surfaces clear message and STILL preserves verification code
  regRes = await fetch(`${baseUrl}/auth/email-register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _csrf: 'test-csrf-token',
      email: 'race@example.com',
      inviteCode: 'RACECODE',
      code: '654321',
      password: 'Password123',
      passwordConfirm: 'Password123',
    }),
    redirect: 'manual',
  });
  assert.equal(regRes.status, 302);
  assert.match(decodeURIComponent(regRes.headers.get('location')), /邀请码无效或已被使用/);

  // 4. Switching to valid invite code succeeds using the original verification code
  regRes = await fetch(`${baseUrl}/auth/email-register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _csrf: 'test-csrf-token',
      email: 'race@example.com',
      inviteCode: 'GOODCODE',
      code: '654321',
      password: 'Password123',
      passwordConfirm: 'Password123',
    }),
    redirect: 'manual',
  });
  assert.equal(regRes.status, 302);
  assert.equal(regRes.headers.get('location'), '/');
  assert.equal(createCalls, 2);

  // 5. Cooldown test: send for another email, fail 5 wrong code attempts -> resend within 60s must STILL be blocked
  const send2 = await fetch(`${baseUrl}/auth/send-email-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'test-csrf-token' },
    body: JSON.stringify({ email: 'brute@example.com', inviteCode: 'GOODCODE' }),
  });
  assert.equal((await send2.json()).ok, true);

  for (let i = 0; i < 6; i++) {
    await fetch(`${baseUrl}/auth/email-register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        _csrf: 'test-csrf-token',
        email: 'brute@example.com',
        inviteCode: 'GOODCODE',
        code: '000000',
        password: 'Password123',
        passwordConfirm: 'Password123',
      }),
      redirect: 'manual',
    });
  }

  const resendBlocked = await fetch(`${baseUrl}/auth/send-email-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'test-csrf-token' },
    body: JSON.stringify({ email: 'brute@example.com', inviteCode: 'GOODCODE' }),
  });
  const resendData = await resendBlocked.json();
  assert.equal(resendData.ok, false);
  assert.match(resendData.error, /操作过于频繁/);
  assert.ok(resendData.retryAfterSec >= 1);
});

test('GET /auth/email-register enforces invite-link-only mode and GET /auth/login hides register button', async (t) => {
  const path = require('path');
  let userCount = 0;
  t.mock.method(db, 'getUserCount', () => userCount);
  t.mock.method(db, 'getSetting', (key) => {
    if (key === 'max_users') return '5';
    return '';
  });

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => {
    req.session = { csrfToken: 'test-csrf-token' };
    res.locals.csrfToken = 'test-csrf-token';
    res.locals.nonce = 'test-nonce';
    next();
  });
  app.use('/auth', loadFreshAuthRoutes());

  const { server, baseUrl } = await startServer(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  // First user sees registration form even without inviteCode
  let resp = await fetch(`${baseUrl}/auth/email-register`);
  assert.equal(resp.status, 200);
  let html = await resp.text();
  assert.match(html, /id="reg-form"/);

  // Non-first user without inviteCode sees invite-link-only notice
  userCount = 1;
  resp = await fetch(`${baseUrl}/auth/email-register`);
  html = await resp.text();
  assert.match(html, /仅限邀请链接注册/);
  assert.ok(!html.includes('id="reg-form"'));

  // Non-first user WITH inviteCode sees registration form prefilled
  resp = await fetch(`${baseUrl}/auth/email-register?inviteCode=TESTCODE`);
  html = await resp.text();
  assert.match(html, /id="reg-form"/);
  assert.match(html, /value="TESTCODE"/);

  // Login page keeps NodeLoc login button and hides register button
  resp = await fetch(`${baseUrl}/auth/login`);
  html = await resp.text();
  assert.match(html, /使用 NodeLoc 登录/);
  assert.ok(!html.includes('注册新账号'));
  assert.ok(!html.includes('href="/auth/email-register"'));
});
