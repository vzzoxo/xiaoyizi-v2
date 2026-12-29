process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
const { runMigrations } = require('../src/services/migrations');
const { toSqlUtc } = require('../src/utils/time');

function createTestDb() {
  const d = new Database(':memory:');
  d.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      auth_type TEXT DEFAULT 'email',
      username TEXT NOT NULL,
      name TEXT,
      avatar_url TEXT,
      trust_level INTEGER DEFAULT 1,
      email TEXT,
      password_hash TEXT,
      oauth_provider TEXT,
      oauth_subject TEXT,
      sub_token TEXT,
      is_admin INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      freeze_reason TEXT DEFAULT '',
      traffic_limit INTEGER DEFAULT 53687091200,
      telegram_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      last_login TEXT
    );
    CREATE TABLE nodes (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      region TEXT DEFAULT '',
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE user_multi_node_observe_event (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE sub_access_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action TEXT NOT NULL,
      detail TEXT,
      ip TEXT,
      ua TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE sub_access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      ip TEXT,
      ua TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE traffic_daily (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      date TEXT,
      uplink INTEGER DEFAULT 0,
      downlink INTEGER DEFAULT 0
    );
    CREATE TABLE traffic_user_total (
      user_id INTEGER PRIMARY KEY,
      total_up INTEGER DEFAULT 0,
      total_down INTEGER DEFAULT 0,
      free_bytes INTEGER DEFAULT 0
    );
    CREATE TABLE traffic_site_total (
      id INTEGER PRIMARY KEY,
      total_up INTEGER DEFAULT 0,
      total_down INTEGER DEFAULT 0,
      updated_at TEXT
    );
  `);
  runMigrations(d);
  return d;
}

test('ticketRepo + user/admin routes enforce 1 active ticket rule, cooldown, ownership, and send full TG content', async (t) => {
  const d = createTestDb();
  d.prepare(`INSERT INTO users (id, username, name, trust_level, telegram_id, traffic_limit) VALUES
    (1, 'alice', 'Alice', 1, '888001', 53687091200),
    (2, 'bob', 'Bob', 1, NULL, 53687091200),
    (99, 'admin', 'Admin', 4, '999000', -1)
  `).run();
  d.prepare(`INSERT INTO users (id, username, name, trust_level, is_admin) VALUES (100, 'adm2', 'Adm2', 4, 1)`).run();
  d.prepare(`UPDATE users SET is_admin = 1 WHERE id = 99`).run();
  d.prepare(`INSERT INTO nodes (id, name, region, is_active) VALUES (7, '香港-01', 'HK', 1), (8, '已下线节点', 'US', 0)`).run();
  d.prepare(`INSERT INTO sub_access_log (user_id, ip, ua) VALUES (1, '203.0.113.9', 'FlClash/v0.9.5')`).run();
  d.prepare(`INSERT INTO settings (key, value) VALUES ('tg_bot_token', 'bot-tok'), ('tg_chat_id', 'admin-chat')`).run();

  const ticketRepo = require('../src/services/repos/ticketRepo');
  ticketRepo.init({ getDb: () => d });

  const dbPath = require.resolve('../src/services/database');
  const notifyPath = require.resolve('../src/services/notify');
  const ticketsRoutePath = require.resolve('../src/routes/tickets');
  const adminTicketsRoutePath = require.resolve('../src/routes/admin/adminTickets');

  const prevDb = require.cache[dbPath];
  const prevNotify = require.cache[notifyPath];
  const prevTicketsRoute = require.cache[ticketsRoutePath];
  const prevAdminTicketsRoute = require.cache[adminTicketsRoutePath];
  const prevFetch = global.fetch;

  const tgSent = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) {
      tgSent.push(JSON.parse(init.body));
      return { ok: true, async json() { return { ok: true }; }, async text() { return 'ok'; } };
    }
    return prevFetch(url, init);
  };

  const mockDb = {
    getDb: () => d,
    getSetting: (k) => d.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value,
    getUserById: (id) => d.prepare('SELECT * FROM users WHERE id = ?').get(id),
    getAllNodes: () => d.prepare('SELECT * FROM nodes').all(),
    getUserTraffic: () => ({ total_up: 1024 * 1024, total_down: 2 * 1024 * 1024, free_bytes: 0 }),
    addAuditLog: (uid, action, detail) => d.prepare('INSERT INTO audit_log (user_id, action, detail) VALUES (?, ?, ?)').run(uid, action, detail || ''),
    getTicketCategories: ticketRepo.getTicketCategories,
    getActiveTicketByUser: ticketRepo.getActiveTicketByUser,
    getTicketSummaryByUser: ticketRepo.getTicketSummaryByUser,
    listTicketsByUser: ticketRepo.listTicketsByUser,
    getTicketDetailForUser: ticketRepo.getTicketDetailForUser,
    createTicketForUser: ticketRepo.createTicketForUser,
    replyTicketByUser: ticketRepo.replyTicketByUser,
    closeTicketByUser: ticketRepo.closeTicketByUser,
    getAdminTicketSummary: ticketRepo.getAdminTicketSummary,
    listAdminTickets: ticketRepo.listAdminTickets,
    getAdminTicketDetail: ticketRepo.getAdminTicketDetail,
    replyTicketByAdmin: ticketRepo.replyTicketByAdmin,
    closeTicketByAdmin: ticketRepo.closeTicketByAdmin,
  };

  delete require.cache[notifyPath];
  delete require.cache[ticketsRoutePath];
  delete require.cache[adminTicketsRoutePath];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: mockDb };

  const userTicketsRouter = require('../src/routes/tickets');
  const adminTicketsRouter = require('../src/routes/admin/adminTickets');

  let activeUserId = 1;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = { userId: activeUserId, csrfToken: 't' };
    req.user = mockDb.getUserById(activeUserId);
    req.isAuthenticated = () => Boolean(req.user);
    res.locals.csrfToken = 't';
    res.locals.nonce = 'n';
    next();
  });
  app.use('/', userTicketsRouter);
  app.use('/admin/api', adminTicketsRouter);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((r) => server.close(r));
    global.fetch = prevFetch;
    d.close();
    delete require.cache[notifyPath];
    delete require.cache[ticketsRoutePath];
    delete require.cache[adminTicketsRoutePath];
    if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
    if (prevNotify) require.cache[notifyPath] = prevNotify;
  });

  // 1. Rejects creation without selfChecked
  let res = await prevFetch(`${baseUrl}/api/tickets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: JSON.stringify({ category: 'node', title: '香港节点无法连接', content: 'FlClash 显示握手失败请帮忙看看', selfChecked: false }),
  });
  assert.equal(res.status, 400);

  // 2. Successful creation triggers admin TG message with full content & zero IP leak
  res = await prevFetch(`${baseUrl}/api/tickets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: JSON.stringify({
      category: 'node',
      nodeId: 7,
      clientApp: 'FlClash',
      title: '香港节点握手失败 <Urgent>',
      content: '从昨晚开始香港-01 连不上，日志提示 TLS handshake timeout，已尝试重新拉取订阅。',
      selfChecked: true,
    }),
  });
  assert.equal(res.status, 200);
  const created = await res.json();
  assert.equal(created.ok, true);
  assert.match(created.ticket.ticket_no, /^TK-\d{8}-0001$/);
  assert.equal(created.ticket.node_name, '香港-01');
  assert.equal(created.ticket.diagnostic.lastSubUa, 'FlClash/v0.9.5');
  assert.equal(JSON.stringify(created).includes('203.0.113.9'), false);

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tgSent.length, 1);
  assert.equal(tgSent[0].chat_id, 'admin-chat');
  assert.match(tgSent[0].text, /收到新工单/);
  assert.match(tgSent[0].text, /香港节点握手失败 &lt;Urgent&gt;/);
  assert.match(tgSent[0].text, /TLS handshake timeout/);
  assert.match(tgSent[0].text, /香港-01/);
  assert.match(tgSent[0].text, /FlClash/);

  // 3. Second unclosed ticket by same user is blocked with 409
  res = await prevFetch(`${baseUrl}/api/tickets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: JSON.stringify({
      category: 'other',
      title: '第二个工单想测试一下',
      content: '测试同时提交第二个工单是否被正确拦截住。',
      selfChecked: true,
    }),
  });
  assert.equal(res.status, 409);
  const blocked = await res.json();
  assert.equal(blocked.code, 'ACTIVE_TICKET_EXISTS');

  // 4. Other user cannot view or close Alice's ticket
  activeUserId = 2;
  res = await prevFetch(`${baseUrl}/api/tickets/${created.ticket.id}`);
  assert.equal(res.status, 404);
  res = await prevFetch(`${baseUrl}/api/tickets/${created.ticket.id}/close`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: '{}',
  });
  assert.equal(res.status, 404);

  // 5. Immediate follow-up reply hits 30s cooldown, after backdating it succeeds and notifies admin TG
  activeUserId = 1;
  res = await prevFetch(`${baseUrl}/api/tickets/${created.ticket.id}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: JSON.stringify({ content: '补充一下系统时间已校对' }),
  });
  assert.equal(res.status, 429);

  const pastSql = toSqlUtc(new Date(Date.now() - 40000));
  d.prepare('UPDATE ticket_messages SET created_at = ? WHERE ticket_id = ?').run(pastSql, created.ticket.id);
  res = await prevFetch(`${baseUrl}/api/tickets/${created.ticket.id}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: JSON.stringify({ content: '补充一下系统时间已校对，仍然超时。' }),
  });
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tgSent.length, 2);
  assert.match(tgSent[1].text, /工单有新回复/);
  assert.match(tgSent[1].text, /系统时间已校对/);

  // 6. Admin views queue, reads detail, replies -> sets replied & notifies Alice on TG
  activeUserId = 99;
  res = await prevFetch(`${baseUrl}/admin/api/tickets/summary`);
  const sum = await res.json();
  assert.equal(sum.summary.openCount, 1);
  assert.equal(sum.summary.unreadCount, 1);

  res = await prevFetch(`${baseUrl}/admin/api/tickets/${created.ticket.id}`);
  const admDetail = await res.json();
  assert.equal(admDetail.ok, true);
  assert.equal(admDetail.messages.length, 2);
  assert.equal(admDetail.ticket.unread_admin, 0);

  res = await prevFetch(`${baseUrl}/admin/api/tickets/${created.ticket.id}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: JSON.stringify({ content: '已优化该节点配置，请更新订阅再试。', closeAfter: false }),
  });
  assert.equal(res.status, 200);
  const admRep = await res.json();
  assert.equal(admRep.ticket.status, 'replied');
  assert.equal(admRep.ticket.unread_user, 1);

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tgSent.length, 3);
  assert.equal(tgSent[2].chat_id, '888001');
  assert.match(tgSent[2].text, /已优化该节点配置/);

  // 7. Alice views ticket (clears unread_user), closes it, then can create a new ticket
  activeUserId = 1;
  res = await prevFetch(`${baseUrl}/api/tickets/${created.ticket.id}`);
  const aliceDetail = await res.json();
  assert.equal(aliceDetail.ticket.unread_user, 0);
  assert.equal(aliceDetail.messages.length, 3);

  res = await prevFetch(`${baseUrl}/api/tickets/${created.ticket.id}/close`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: '{}',
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ticket.status, 'closed');

  res = await prevFetch(`${baseUrl}/api/tickets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 't' },
    body: JSON.stringify({
      category: 'traffic',
      title: '关闭旧单后提交新工单',
      content: '确认旧工单关闭后可以正常开启下一条新工单。',
      selfChecked: true,
    }),
  });
  assert.equal(res.status, 200);
  assert.match((await res.json()).ticket.ticket_no, /^TK-\d{8}-0002$/);
});

test('ticket UI entry is isolated inside settings.ejs, not top navbar in panel.ejs', () => {
  const root = path.join(__dirname, '..');
  const panelEjs = fs.readFileSync(path.join(root, 'views', 'panel.ejs'), 'utf8');
  const settingsEjs = fs.readFileSync(path.join(root, 'views', 'settings.ejs'), 'utf8');
  const ticketsEjs = fs.readFileSync(path.join(root, 'views', 'tickets.ejs'), 'utf8');
  const adminEjs = fs.readFileSync(path.join(root, 'views', 'admin.ejs'), 'utf8');
  const adminTicketsEjs = fs.readFileSync(path.join(root, 'views', 'partials', 'admin-tickets.ejs'), 'utf8');

  assert.ok(panelEjs.includes('href="/tickets"'), 'panel.ejs overview card should link to /tickets');
  assert.ok(!panelEjs.includes('/fortune'), 'panel.ejs should not link to disabled /fortune');
  assert.ok(settingsEjs.includes('href="/tickets"'), 'settings.ejs must provide the ticket entry');
  assert.ok(settingsEjs.includes('set-card-wide'), 'settings.ejs ticket card must span full width cleanly');
  assert.ok(ticketsEjs.includes('src="/js/tickets.js'));
  assert.ok(adminEjs.includes('data-tab="tickets"') && adminEjs.includes('admin-tickets.js'.replace('admin-','')));
  assert.ok(adminTicketsEjs.includes('data-tab="tickets"'));
});
