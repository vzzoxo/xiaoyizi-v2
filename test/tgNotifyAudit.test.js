process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

test('notify.userRegister formats VIP group, registration method, invite info, and traffic limit', async (t) => {
  const notifyPath = require.resolve('../src/services/notify');
  const dbPath = require.resolve('../src/services/database');
  const prevNotify = require.cache[notifyPath];
  const prevDb = require.cache[dbPath];
  const prevFetch = global.fetch;

  const settings = new Map([
    ['tg_bot_token', 'bot-token'],
    ['tg_chat_id', '10001'],
    ['tg_on_register', 'true'],
    ['tg_on_traffic', 'true'],
    ['tg_on_ops', 'true'],
  ]);
  const sent = [];

  delete require.cache[notifyPath];
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      getSetting: (k) => settings.get(k),
      getUserCount: () => 42,
      addAuditLog: () => {},
    },
  };
  global.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, async json() { return { ok: true }; } };
  };

  t.after(() => {
    global.fetch = prevFetch;
    delete require.cache[notifyPath];
    if (prevNotify) require.cache[notifyPath] = prevNotify;
    if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
  });

  const { notify } = require('../src/services/notify');

  await notify.userRegister('vip_alice', {
    username: 'vip_alice',
    email: 'alice@example.com',
    trust_level: 1,
    register_method: '邀请码注册',
    invite_code: 'INV12345',
    inviter_username: 'bob',
    traffic_limit: 1073741824,
  });

  assert.equal(sent.length, 1);
  const msg = sent[0].text;
  assert.match(msg, /用户名：<b>vip_alice<\/b>/);
  assert.match(msg, /邮箱：<code>alice@example\.com<\/code>/);
  assert.match(msg, /方式：邀请码注册/);
  assert.match(msg, /邀请码: <code>INV12345<\/code> \(邀请人: bob\)/);
  assert.match(msg, /用户组: 🌿 VIP/);
  assert.match(msg, /初始流量: 1 GB 体验流量/);

  await notify.userTrafficAlert({ id: 1, telegram_id: '999' }, 12.34, 10);
  assert.match(sent[1].text, /预警阈值 10 GB/);
  assert.match(sent[1].text, /\/traffic/);

  await notify.trafficExceed('u<1>', 15 * 1073741824, { thresholdGb: 10, actionText: '超出 10 GB 自动冻结' });
  assert.match(sent[2].text, /u&lt;1&gt;/);
  assert.match(sent[2].text, /预警阈值: 10 GB/);
  assert.match(sent[2].text, /超出 10 GB 自动冻结/);
});

test('userRepo passes trust_level, register_method, and invite details into notify.userRegister', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-user-reg-notify-'));
  const rawDb = new Database(path.join(dir, 'panel.db'));
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      auth_type TEXT DEFAULT 'email',
      username TEXT UNIQUE,
      name TEXT,
      avatar_url TEXT,
      trust_level INTEGER DEFAULT 0,
      email TEXT UNIQUE,
      password_hash TEXT,
      oauth_provider TEXT,
      oauth_subject TEXT,
      sub_token TEXT,
      is_admin INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      freeze_reason TEXT,
      traffic_limit INTEGER DEFAULT 0,
      last_login TEXT
    );
    CREATE TABLE identity_gift_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identifier_type TEXT NOT NULL,
      identifier_val TEXT NOT NULL UNIQUE,
      trial_granted INTEGER DEFAULT 0,
      tg_gift_granted INTEGER DEFAULT 0,
      last_user_id INTEGER,
      last_claimed_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE invite_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      inviter_user_id INTEGER NOT NULL,
      used_by_user_id INTEGER,
      used_at TEXT,
      expires_at TEXT NOT NULL
    );
  `);

  // Seed admin user first so subsequent signups get default_user_group = 1 (VIP)
  rawDb.prepare(`INSERT INTO users (username, email, trust_level, is_admin) VALUES ('admin', 'admin@example.com', 3, 1)`).run();
  rawDb.prepare(`INSERT INTO invite_codes (code, inviter_user_id, expires_at) VALUES ('ABCD1234', 1, datetime('now', '+1 day'))`).run();

  t.after(async () => {
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const userRepo = require('../src/services/repos/userRepo');
  const notifications = [];
  userRepo.init({
    getDb: () => rawDb,
    getSetting: (k) => (k === 'default_user_group' ? '1' : ''),
    addAuditLog: () => {},
    ensureUserHasAllNodeUuids: () => {},
    onUserCreated: () => {},
    notify: { userRegister: (u, profile) => notifications.push({ u, profile }) },
  });

  userRepo.createOAuthUser({
    provider: 'nodeloc',
    subject: 'nl-99',
    usernameSeed: 'nluser',
    email: 'nl@example.com',
    displayName: 'NL User',
  });
  userRepo.createEmailUser({
    username: 'mailuser',
    email: 'mail@example.com',
    passwordHash: 'hash',
  });
  userRepo.createInvitedEmailUser({
    username: 'invuser',
    email: 'inv@example.com',
    passwordHash: 'hash',
    inviteCode: 'ABCD1234',
  });

  assert.equal(notifications.length, 3);
  assert.equal(notifications[0].profile.trust_level, 1);
  assert.equal(notifications[0].profile.register_method, 'NodeLoc 联合登录');
  assert.equal(notifications[1].profile.trust_level, 1);
  assert.equal(notifications[1].profile.register_method, '邮箱直接注册');
  assert.equal(notifications[2].profile.trust_level, 1);
  assert.equal(notifications[2].profile.register_method, '邀请码注册');
  assert.equal(notifications[2].profile.invite_code, 'ABCD1234');
  assert.equal(notifications[2].profile.inviter_username, 'admin');
});

test('tgbot exports executeCheckinForUser even when TG_BOT_TOKEN is unset and admin UI exposes tg_on_ops', () => {
  const tgbotPath = require.resolve('../src/services/tgbot');
  const prevTg = require.cache[tgbotPath];
  const prevToken = process.env.TG_BOT_TOKEN;
  delete process.env.TG_BOT_TOKEN;
  delete require.cache[tgbotPath];

  try {
    const tgbot = require(tgbotPath);
    assert.equal(typeof tgbot.executeCheckinForUser, 'function');
  } finally {
    if (prevToken !== undefined) process.env.TG_BOT_TOKEN = prevToken;
    delete require.cache[tgbotPath];
    if (prevTg) require.cache[tgbotPath] = prevTg;
  }

  const adminSections = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'admin-sections.ejs'), 'utf8');
  assert.ok(adminSections.includes("key: 'tg_on_ops'"), 'admin-sections.ejs must include tg_on_ops toggle');
});
