process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

test('tgbot getAdminDailyStats aggregates nodes, agent disconnects, traffic top, tickets, subGuard, invites, and views', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-tg-adminstats-'));
  const rawDb = new Database(path.join(dir, 'panel.db'));
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      telegram_id TEXT,
      trust_level INTEGER DEFAULT 0,
      is_blocked INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      traffic_limit INTEGER DEFAULT 0,
      last_login TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE tg_checkin (
      user_id INTEGER,
      date TEXT,
      amount INTEGER DEFAULT 0,
      UNIQUE(user_id, date)
    );
    CREATE TABLE traffic_daily (
      user_id INTEGER,
      node_id INTEGER,
      date TEXT,
      uplink INTEGER DEFAULT 0,
      downlink INTEGER DEFAULT 0
    );
    CREATE TABLE tg_fortune_draws (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      month TEXT,
      bonus_bytes INTEGER DEFAULT 0
    );
    CREATE TABLE tg_farm_steals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thief_id INTEGER,
      day TEXT
    );
    CREATE TABLE tg_farm_plots (
      user_id INTEGER,
      slot INTEGER,
      crop TEXT,
      planted_at INTEGER
    );
    CREATE TABLE tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_no TEXT,
      user_id INTEGER,
      title TEXT,
      status TEXT,
      last_message_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE sub_access_event (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      result TEXT,
      reason TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE user_multi_node_observe_event (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE invite_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT,
      expires_at TEXT,
      used_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  const { today, shiftIsoDate } = require('../src/utils/tgGame');
  const day = today();
  const yesterday = shiftIsoDate(day, -1);
  const monthPrefix = day.slice(0, 7);

  rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, is_blocked, is_frozen, last_login, created_at) VALUES (1, 'u0', '101', 0, 0, 0, datetime('now'), datetime('now'))`).run();
  rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, is_blocked, is_frozen, last_login, created_at) VALUES (2, 'u1', '102', 1, 0, 0, datetime('now', '-2 days'), datetime('now', '-5 days'))`).run();
  rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, is_blocked, is_frozen, created_at) VALUES (3, 'u2', '', 2, 0, 1, datetime('now', '-5 days'))`).run();
  rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, is_blocked, is_frozen, created_at) VALUES (4, 'u3', '104', 3, 1, 0, datetime('now', '-5 days'))`).run();

  rawDb.prepare(`INSERT INTO tg_checkin (user_id, date) VALUES (1, ?), (2, ?), (3, ?)`).run(day, day, day);
  rawDb.prepare(`INSERT INTO traffic_daily (user_id, node_id, date, uplink, downlink) VALUES (1, 1, ?, 1000, 2000)`).run(yesterday);
  rawDb.prepare(`INSERT INTO traffic_daily (user_id, node_id, date, uplink, downlink) VALUES (1, 1, ?, 3000, 4000), (2, 1, ?, 500, 500)`).run(day, day);
  rawDb.prepare(`INSERT INTO tg_fortune_draws (user_id, month, bonus_bytes) VALUES (1, ?, 1073741824), (2, ?, 2147483648)`).run(monthPrefix, monthPrefix);
  rawDb.prepare(`INSERT INTO tg_farm_steals (thief_id, day) VALUES (1, ?), (2, ?)`).run(day, day);
  rawDb.prepare(`INSERT INTO tg_farm_plots (user_id, slot, crop, planted_at) VALUES (1, 0, 'wheat', 1000), (1, 1, 'wheat', 1000), (2, 0, 'wheat', 1000)`).run();
  rawDb.prepare(`INSERT INTO tickets (ticket_no, user_id, title, status) VALUES ('TK-1', 1, '节点握手异常', 'open'), ('TK-2', 2, '已回复单', 'replied')`).run();
  rawDb.prepare(`INSERT INTO sub_access_event (result, reason) VALUES ('allow', 'ok'), ('allow', 'ok_cache'), ('deny', 'token_auto_reset_ua'), ('deny', 'unknown_ua')`).run();
  rawDb.prepare(`INSERT INTO user_multi_node_observe_event DEFAULT VALUES`).run();
  rawDb.prepare(`INSERT INTO invite_codes (code, expires_at, used_at) VALUES ('INV1', datetime('now', '+5 days'), NULL), ('INV2', datetime('now', '+5 days'), datetime('now'))`).run();

  const dbPath = require.resolve('../src/services/database');
  const healthPath = require.resolve('../src/services/health');
  const agentWsPath = require.resolve('../src/services/agent-ws');
  const tgbotPath = require.resolve('../src/services/tgbot');
  const prev = {
    db: require.cache[dbPath],
    health: require.cache[healthPath],
    agentWs: require.cache[agentWsPath],
    tgbot: require.cache[tgbotPath],
    token: process.env.TG_BOT_TOKEN,
  };

  delete process.env.TG_BOT_TOKEN;
  delete require.cache[tgbotPath];

  require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: {
      getDb: () => rawDb,
      getSetting: (k) => (k === 'invite_registration_enabled' ? 'true' : null),
      getAllNodes: () => [
        { id: 1, name: '🇯🇵 东京节点', host: '1.1.1.1', is_active: 1 },
        { id: 2, name: '🇸🇬 新加坡离线', host: '2.2.2.2', is_active: 0 },
        { id: 3, name: '🇭🇰 香港失联', host: '3.3.3.3', is_active: 1 },
      ],
      getTodayTraffic: () => ({ total_up: 3500, total_down: 4500 }),
      getGlobalTraffic: () => ({ total_up: 100000, total_down: 200000 }),
    },
  };
  require.cache[healthPath] = {
    id: healthPath, filename: healthPath, loaded: true,
    exports: {
      getOnlineCache: () => ({
        full: { nodeUsers: new Map([[1, new Set([1, 2])], [2, new Set([99])]]) },
        summary: { online: 2 },
      }),
    },
  };
  require.cache[agentWsPath] = {
    id: agentWsPath, filename: agentWsPath, loaded: true,
    exports: {
      getConnectedAgents: () => [{ nodeId: 1, ip: '1.1.1.1' }],
    },
  };

  t.after(async () => {
    delete require.cache[tgbotPath];
    if (prev.db) require.cache[dbPath] = prev.db; else delete require.cache[dbPath];
    if (prev.health) require.cache[healthPath] = prev.health; else delete require.cache[healthPath];
    if (prev.agentWs) require.cache[agentWsPath] = prev.agentWs; else delete require.cache[agentWsPath];
    if (prev.tgbot) require.cache[tgbotPath] = prev.tgbot;
    if (prev.token !== undefined) process.env.TG_BOT_TOKEN = prev.token;
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const tgbot = require(tgbotPath);
  const stats = tgbot._test.getAdminDailyStats();

  assert.equal(stats.checkinUsers, 3);
  assert.equal(stats.checkinSeeds, 6);
  assert.equal(stats.plantingPlots, 3);
  assert.equal(stats.totalUsers, 4);
  assert.equal(stats.login24hUsers, 1);
  assert.equal(stats.bindUsers, 3);
  assert.equal(stats.activeUsers, 2);
  assert.equal(stats.frozenUsers, 1);
  assert.equal(stats.blockedUsers, 1);
  assert.equal(stats.totalNodes, 3);
  assert.equal(stats.onlineNodes, 2);
  assert.deepEqual(stats.offlineNodeNames, ['🇸🇬 新加坡离线']);
  assert.deepEqual(stats.agentDisconnectedNames, ['🇭🇰 香港失联']);
  assert.equal(stats.agentOnlineCount, 1);
  assert.equal(stats.onlineUsers, 2);
  assert.equal(stats.yesterdayTrafficBytes, 3000);
  assert.equal(stats.todayTrafficBytes, 8000);
  assert.equal(stats.todayTrafficUsers, 2);
  assert.equal(stats.todayTopUsers[0].username, 'u0');
  assert.equal(stats.todayTopUsers[0].bytes, 7000);
  assert.equal(stats.openTickets, 1);
  assert.equal(stats.repliedTickets, 1);
  assert.equal(stats.todayTickets, 2);
  assert.equal(stats.todaySubAllows, 2);
  assert.equal(stats.todaySubDenies, 2);
  assert.equal(stats.todaySubAutoResets, 1);
  assert.equal(stats.todayObserveEvents, 1);
  assert.equal(stats.todayInviteCreated, 2);
  assert.equal(stats.todayInviteRedeemed, 1);
  assert.equal(stats.activeInviteCodes, 1);

  const { text, reply_markup } = tgbot._test.formatAdminStatsMessage(stats);
  assert.ok(text.includes('🔴 离线: 🇸🇬 新加坡离线'));
  assert.ok(text.includes('🟠 Agent失联: 🇭🇰 香港失联'));
  assert.ok(text.includes('实时在线：<b>2</b> 人'));
  assert.ok(text.includes('正常 2 · 冻结 1 · 封禁 1'));
  assert.ok(text.includes('在种 3 块'));
  assert.ok(text.includes('待处理 <b>1</b> · 已回复 1'));
  assert.ok(text.includes('放行 2 · 拦截 2（自动重置 1）'));
  assert.ok(text.includes('今日 Top3：u0('));
  assert.equal(reply_markup.inline_keyboard[0][0].callback_data, 'tg:my:admin_refresh');
  assert.ok(reply_markup.inline_keyboard[0][1].url.endsWith('/admin#tickets'));
  assert.ok(reply_markup.inline_keyboard[0][2].url.endsWith('/admin'));
  assert.equal(reply_markup.inline_keyboard[1][0].callback_data, 'tg:my:admin_top');
  assert.equal(reply_markup.inline_keyboard[1][1].callback_data, 'tg:my:admin_sec');
  assert.equal(reply_markup.inline_keyboard[1][2].callback_data, 'tg:my:admin_nodes');

  const topView = tgbot._test.formatAdminStatsMessage(stats, 'top');
  assert.ok(topView.text.includes('今日流量 Top10'));
  assert.ok(topView.text.includes('<b>u0</b>'));

  const secView = tgbot._test.formatAdminStatsMessage(stats, 'security');
  assert.ok(secView.text.includes('TK-1'));
  assert.ok(secView.text.includes('24h UA超限自动重置：1 次'));

  const nodeView = tgbot._test.formatAdminStatsMessage(stats, 'nodes');
  assert.ok(nodeView.text.includes('🇭🇰 香港失联'));
  assert.ok(nodeView.text.includes('🇸🇬 新加坡离线'));
});
