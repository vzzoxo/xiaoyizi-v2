const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-code-review-fixes';

function makeTempDbPath(prefix = 'cr-fix-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, dbPath: path.join(dir, 'test.db') };
}

test('deploy.isValidFqdn strictly rejects traversal, leading dash, bare IPs, and accepts valid FQDNs', () => {
  const { isValidFqdn, parseValidPort } = require('../src/services/deploy');
  assert.equal(isValidFqdn('ws.example.com'), true);
  assert.equal(isValidFqdn('a-1.sub.example.com'), true);
  assert.equal(isValidFqdn('../etc/passwd'), false);
  assert.equal(isValidFqdn('-bad.example.com'), false);
  assert.equal(isValidFqdn('bad..example.com'), false);
  assert.equal(isValidFqdn('1.2.3.4'), false);
  assert.equal(isValidFqdn('localhost'), false);
  assert.equal(isValidFqdn(''), false);

  assert.equal(parseValidPort('443', 8443), 443);
  assert.equal(parseValidPort('', 8443), 8443);
  assert.throws(() => parseValidPort('0', 8443), /无效端口号/);
  assert.throws(() => parseValidPort('70000', 8443), /无效端口号/);
  assert.throws(() => parseValidPort('abc', 8443), /无效端口号/);
});

test('deploy.deployXrayStack validates WS domain before inserting DB rows', async () => {
  const { deployXrayStack } = require('../src/services/deploy');
  let inserted = 0;
  const mockDb = {
    getDb: () => ({}),
    getAllNodes: () => [],
    addNode: () => { inserted += 1; return { lastInsertRowid: inserted }; },
  };
  await assert.rejects(
    () => deployXrayStack(
      { host: '203.0.113.10', ssh_port: 22, ssh_user: 'root', ssh_password: 'pw' },
      { ws: { enabled: true, domain: '../evil.com' } },
      mockDb
    ),
    /无效的 VLESS\+WS 域名/
  );
  assert.equal(inserted, 0);
});

test('deploy.findPeerNodes includes temporarily inactive Xray peers on same host', () => {
  const { findPeerNodes } = require('../src/services/deploy');
  const nodes = [
    { id: 1, protocol: 'vless', network: 'tcp', is_manual: 0, is_active: 1, ssh_host: '203.0.113.1', host: '203.0.113.1' },
    { id: 2, protocol: 'vless', network: 'ws', is_manual: 0, is_active: 0, ssh_host: '203.0.113.1', host: 'ws.example.com' },
    { id: 3, protocol: 'hy2', is_manual: 0, is_active: 1, ssh_host: '203.0.113.1', host: '203.0.113.1' },
    { id: 4, protocol: 'ss', is_manual: 1, is_active: 1, ssh_host: '203.0.113.1', host: '203.0.113.1' },
  ];
  const mockDb = { getAllNodes: () => nodes };
  const peers = findPeerNodes(nodes[0], mockDb);
  assert.deepEqual(peers.map(n => n.id), [2]);
});

test('subGuard compiles risky regex patterns as literal escaped matchers (ReDoS guard)', () => {
  const { createSubGuard } = require('../src/services/subGuard');
  const guard = createSubGuard({
    mode: 'enforce',
    uaAllowlist: '(a+)+,ValidClient',
  });
  assert.equal(guard.apply('tok1', 'ValidClient/1.0', '203.0.113.1', 1000).ok, true);
  assert.equal(guard.apply('tok2', 'a'.repeat(40) + '!', '203.0.113.1', 1000).reason, 'unknown_ua');
  assert.equal(guard.apply('tok3', '(a+)+', '203.0.113.1', 1000).ok, true);
});

test('clientIp ignores malformed forwarded header values', () => {
  const { getClientIp } = require('../src/utils/clientIp');
  assert.equal(getClientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' } }), '203.0.113.5');
  assert.equal(getClientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': 'not-an-ip' } }), '127.0.0.1');
  assert.equal(getClientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-real-ip': '203.0.113.999' } }), '127.0.0.1');
});

test('vless Surge generators strip newlines, commas, and equals from fields', () => {
  const { generateSurgeSsSub, generateSurgeHy2Sub } = require('../src/utils/vless');
  const ssProfile = generateSurgeSsSub([{
    name: 'Node=1,Test\r\nEvil',
    host: '1.2.3.4\r\n',
    port: 8388,
    ss_method: 'aes-256-gcm',
    ss_password: 'pw,=\n123',
  }]);
  const ssProxyLine = ssProfile.split('\n').find(l => l.includes('= ss,'));
  assert.ok(ssProxyLine);
  assert.ok(ssProxyLine.includes('password=pw123'));
  assert.equal(ssProxyLine.includes('Evil'), true); // newline converted to space on same line, not injected line

  const hy2Profile = generateSurgeHy2Sub([{
    name: 'Hy2,Node=A\nB',
    host: '1.2.3.4',
    port: 443,
    hy2_sni: 'bing.com\r\n,bad',
    userPassword: 'pw,=\r\n',
    _userId: '7',
  }]);
  const hy2ProxyLine = hy2Profile.split('\n').find(l => l.includes('= hysteria2,'));
  assert.ok(hy2ProxyLine);
  assert.ok(hy2ProxyLine.includes('password=u-7-h:pw'));
  assert.equal(hy2Profile.split('\n').some(l => l.trim() === 'bad'), false);
});

test('requestMetrics normalizes unmatched routes to "unmatched"', () => {
  const requestMetrics = require('../src/services/requestMetrics');
  assert.equal(
    requestMetrics._test.normalizePath({ path: '/random/scan/12345', originalUrl: '/random/scan/12345?x=1' }),
    'unmatched'
  );
  assert.equal(
    requestMetrics._test.normalizePath({ baseUrl: '/api', route: { path: '/nodes' } }),
    '/api/nodes'
  );
});

test('backup.performBackup supports skipCleanup without deleting existing backup', async () => {
  const { BACKUP_DIR, performBackup } = require('../src/services/backup');
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const dummyFile = path.join(BACKUP_DIR, 'panel-2000-01-01-00-00-00.db');
  fs.writeFileSync(dummyFile, 'dummy');
  const { dir, dbPath } = makeTempDbPath();
  const d = new Database(dbPath);
  d.exec('CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);');
  let createdPath = '';
  try {
    const res = await performBackup(d, { skipCleanup: true });
    assert.equal(res.ok, true);
    createdPath = res.backupPath;
    assert.equal(fs.existsSync(dummyFile), true, 'skipCleanup must preserve pre-existing backup');
  } finally {
    d.close();
    if (createdPath && fs.existsSync(createdPath)) fs.unlinkSync(createdPath);
    if (fs.existsSync(dummyFile)) fs.unlinkSync(dummyFile);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('shop.purchaseItem handles insufficient traffic on finite-stock item without ReferenceError and logs purchase audit', () => {
  const { dir, dbPath } = makeTempDbPath('cr-shop-');
  const rawDb = new Database(dbPath);
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      telegram_id TEXT,
      trust_level INTEGER DEFAULT 1,
      is_admin INTEGER DEFAULT 0,
      is_blocked INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      freeze_reason TEXT,
      traffic_limit INTEGER DEFAULT 0,
      traffic_used INTEGER DEFAULT 0
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  rawDb.prepare(`INSERT INTO users (id, username, trust_level, traffic_limit) VALUES (1, 'shopbuyer', 1, ?)`).run(10 * 1073741824);

  const audits = [];
  const db = require('../src/services/database');
  const orig = {
    getDb: db.getDb,
    getSetting: db.getSetting,
    getUserById: db.getUserById,
    getUserTraffic: db.getUserTraffic,
    addAuditLog: db.addAuditLog,
  };
  db.getDb = () => rawDb;
  db.getSetting = () => null;
  db.getUserById = (id) => rawDb.prepare('SELECT * FROM users WHERE id = ?').get(id);
  db.getUserTraffic = () => ({ total_up: 0, total_down: 0, billed_total: 0 });
  db.addAuditLog = (userId, action, detail, ip, ua) => { audits.push({ userId, action, detail, ip, ua }); };

  const shop = require('../src/services/shop');
  try {
    const created = shop.createItem({
      id: 'limited-test-item',
      name: 'LimitedTestItem',
      type: 'manual',
      priceGb: 20,
      stock: 5,
      enabled: 1,
    });
    assert.equal(created.ok, true);
    const itemId = 'limited-test-item';
    const failRes = shop.purchaseItem(1, itemId, 1, { ip: '127.0.0.1' });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.reason, 'insufficient_traffic');
    assert.ok(failRes.error.includes('20'));

    rawDb.prepare('UPDATE users SET traffic_limit = ? WHERE id = 1').run(50 * 1073741824);
    const okRes = shop.purchaseItem(1, itemId, 1, { ip: '127.0.0.1' });
    assert.equal(okRes.ok, true);
    const purchaseAudit = audits.find(a => a.userId === 1 && a.action === 'shop_purchase');
    assert.ok(purchaseAudit, 'shop_purchase audit log must be recorded');
    assert.ok(purchaseAudit.detail.includes('LimitedTestItem'));
  } finally {
    Object.assign(db, orig);
    rawDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('farm.steal blocks infinite-traffic users', () => {
  const { dir, dbPath } = makeTempDbPath('cr-farm-');
  const rawDb = new Database(dbPath);
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      trust_level INTEGER DEFAULT 1,
      traffic_limit INTEGER DEFAULT 0,
      is_blocked INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      freeze_reason TEXT
    );
    INSERT INTO users (id, username, trust_level, traffic_limit) VALUES (1, 'infthief', 1, -1);
    INSERT INTO users (id, username, trust_level, traffic_limit) VALUES (2, 'victim', 1, 1073741824);
  `);
  const db = require('../src/services/database');
  const origGetDb = db.getDb;
  db.getDb = () => rawDb;
  const farm = require('../src/services/farm');
  try {
    const thief = rawDb.prepare('SELECT * FROM users WHERE id = 1').get();
    const res = farm.steal(thief, 2, 0);
    assert.equal(res.ok, false);
    assert.match(res.error, /无限流量/);
  } finally {
    db.getDb = origGetDb;
    rawDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrations preserve oauth_provider/email_verified_at/tg_bind_token and indexes when rebuilding legacy users table', () => {
  const { runMigrations } = require('../src/services/migrations');
  const { dir, dbPath } = makeTempDbPath('cr-mig-');
  const d = new Database(dbPath);
  try {
    d.exec(`
      CREATE TABLE nodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT,
        host TEXT,
        port INTEGER,
        uuid TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nodeloc_id TEXT UNIQUE NOT NULL,
        username TEXT NOT NULL,
        name TEXT,
        email TEXT,
        trust_level INTEGER DEFAULT 0,
        avatar_url TEXT,
        sub_token TEXT UNIQUE NOT NULL,
        is_admin INTEGER DEFAULT 0,
        is_blocked INTEGER DEFAULT 0,
        is_frozen INTEGER DEFAULT 0,
        freeze_reason TEXT,
        traffic_limit INTEGER DEFAULT 0,
        auth_type TEXT DEFAULT 'nodeloc',
        password_hash TEXT,
        oauth_provider TEXT,
        oauth_subject TEXT,
        tg_bind_token TEXT,
        tg_bind_token_expires_at INTEGER,
        email_verified_at TEXT,
        telegram_id TEXT,
        expires_at TEXT,
        last_login TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO users (nodeloc_id, username, email, sub_token, oauth_provider, oauth_subject, tg_bind_token, tg_bind_token_expires_at, email_verified_at, telegram_id)
      VALUES ('nl1', 'legacyuser', 'leg@example.com', 'tok1', 'nodeloc', 'sub1', 'bind1', 123456, '2026-01-01 00:00:00', '99999');
      CREATE TABLE traffic_daily (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        node_id INTEGER NOT NULL,
        day TEXT NOT NULL,
        uplink INTEGER DEFAULT 0,
        downlink INTEGER DEFAULT 0
      );
      CREATE TABLE user_multi_node_observe_event (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        created_at TEXT DEFAULT (datetime('now'))
      );
    `);
    runMigrations(d);
    const row = d.prepare('SELECT oauth_provider, oauth_subject, tg_bind_token, tg_bind_token_expires_at, email_verified_at, telegram_id FROM users WHERE username = ?').get('legacyuser');
    assert.equal(row.oauth_provider, 'nodeloc');
    assert.equal(row.oauth_subject, 'sub1');
    assert.equal(row.tg_bind_token, 'bind1');
    assert.equal(row.tg_bind_token_expires_at, 123456);
    assert.equal(row.email_verified_at, '2026-01-01 00:00:00');
    assert.equal(String(row.telegram_id), '99999');

    const userIdx = d.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='users'").all().map(r => r.name);
    assert.ok(userIdx.includes('idx_users_telegram_id'));
    assert.ok(userIdx.includes('idx_users_oauth_identity'));
    assert.ok(userIdx.includes('idx_users_email_unique'));
  } finally {
    d.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('opsApi rejects private ssh_host and ssh_key_path on /deploy', async () => {
  const express = require('express');
  process.env.OPS_API_KEY = 'test-ops-key-for-cr';
  const opsApi = require('../src/routes/opsApi');
  const app = express();
  app.use(express.json());
  app.use('/ops/api', opsApi);
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/ops/api/deploy`;
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer test-ops-key-for-cr' };

    const r1 = await fetch(base, {
      method: 'POST', headers,
      body: JSON.stringify({ ssh_host: '127.0.0.1', ssh_password: 'pw' }),
    });
    assert.equal(r1.status, 400);

    const r2 = await fetch(base, {
      method: 'POST', headers,
      body: JSON.stringify({ ssh_host: '203.0.113.10', ssh_key_path: '/etc/shadow' }),
    });
    assert.equal(r2.status, 400);
  } finally {
    server.close();
  }
});
