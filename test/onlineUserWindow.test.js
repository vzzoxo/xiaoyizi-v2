const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

if (!process.env.SESSION_SECRET) process.env.SESSION_SECRET = 'test-session-secret';

const db = require('../src/services/database');
const health = require('../src/services/health');
const adminNodes = require('../src/routes/admin/adminNodes');
const agentWs = require('../src/services/agent-ws');

test('updateOnlineCache filters url-test probes and keeps rolling window accurate', () => {
  const origGetUsersByIds = db.getUsersByIds;
  const origGetUserSummariesByIds = db.getUserSummariesByIds;
  const origGetAllNodes = db.getAllNodes;
  const { updateOnlineCache, resetOnlineCache, ONLINE_USER_WINDOW_MS, ONLINE_CACHE_TTL_MS, ONLINE_USER_MIN_BYTES } = health._test;

  try {
    assert.equal(ONLINE_USER_WINDOW_MS, 180000);
    assert.ok(ONLINE_CACHE_TTL_MS >= ONLINE_USER_WINDOW_MS);
    assert.equal(ONLINE_USER_MIN_BYTES, 32768);

    const node = { id: 10, name: 'Node-10', host: '1.1.1.1', ssh_host: '1.1.1.1', protocol: 'hy2', is_active: 1 };
    db.getAllNodes = () => [node];
    const mockUsers = (ids) => ids.map((id) => ({ id, username: 'u' + id, is_blocked: 0 }));
    db.getUsersByIds = mockUsers;
    db.getUserSummariesByIds = mockUsers;
    resetOnlineCache();

    const base = Date.now() - 250000;

    // 持续周期性测速流量（每次 6KB，每 45s 一次，持续 4 分钟）：滚动 180s 内总流量最多 ~24KB < 32KB，不应算在线
    for (let step = 0; step <= 5; step++) {
      updateOnlineCache(10, [{ userId: 101, direction: 'downlink', value: 6000, proto: 'hy2' }], {
        node,
        peerNodes: [],
        now: base + step * 45000,
      });
    }
    let cache = health.getOnlineCache();
    assert.equal(cache.summary.online, 0);
    assert.equal(cache.full.nodeUsers.get(10).has(101), false);

    // 用户 102 产生真实流量（>= 32KB）：立即计入在线（同时混入字符串 "102" 与 NaN 流量不应重复或毒化）
    const tActive = base + 230000;
    updateOnlineCache(10, [
      { userId: 102, direction: 'downlink', value: 40000, proto: 'hy2' },
      { userId: '102', direction: 'downlink', value: 10000, proto: 'hy2' },
      { userId: 102, direction: 'downlink', value: NaN, proto: 'hy2' },
    ], {
      node,
      peerNodes: [],
      now: tActive,
    });
    cache = health.getOnlineCache();
    assert.equal(cache.summary.online, 1);
    assert.equal(cache.full.nodeUsers.get(10).size, 1);
    assert.equal(cache.full.nodeUsers.get(10).has(102), true);

    // 170s 后仍在精确 180s（18 个 10s 桶）窗口内
    updateOnlineCache(10, [], {
      node,
      peerNodes: [],
      now: tActive + 170000,
    });
    assert.equal(health.getOnlineCache().summary.online, 1);

    // 恰好 180s 后（无新真实流量），用户 102 应滑出窗口
    updateOnlineCache(10, [], {
      node,
      peerNodes: [],
      now: tActive + 180000,
    });
    cache = health.getOnlineCache();
    assert.equal(cache.summary.online, 0);
    assert.equal(cache.full.nodeUsers.get(10).has(102), false);
  } finally {
    db.getUsersByIds = origGetUsersByIds;
    db.getUserSummariesByIds = origGetUserSummariesByIds;
    db.getAllNodes = origGetAllNodes;
    resetOnlineCache();
  }
});

test('legacy non-proto records do not mirror onto hy2 peers and stale buckets do not resurrect', () => {
  const origGetUsersByIds = db.getUsersByIds;
  const origGetUserSummariesByIds = db.getUserSummariesByIds;
  const origGetAllNodes = db.getAllNodes;
  const { updateOnlineCache, resetOnlineCache, ONLINE_CACHE_TTL_MS } = health._test;

  try {
    const vless = { id: 20, name: 'V20', host: '9.9.9.9', ssh_host: '9.9.9.9', protocol: 'vless', is_active: 1 };
    const ss = { id: 21, name: 'SS21', host: '9.9.9.9', ssh_host: '9.9.9.9', protocol: 'ss', is_active: 1 };
    const hy2 = { id: 22, name: 'H22', host: '9.9.9.9', ssh_host: '9.9.9.9', protocol: 'hy2', is_active: 1 };
    const other = { id: 23, name: 'O23', host: '8.8.8.8', ssh_host: '8.8.8.8', protocol: 'hy2', is_active: 1 };
    const all = [vless, ss, hy2, other];
    db.getAllNodes = () => all;
    const mockUsers = (ids) => ids.map((id) => ({ id, username: 'u' + id, is_blocked: 0 }));
    db.getUsersByIds = mockUsers;
    db.getUserSummariesByIds = mockUsers;
    resetOnlineCache();

    const t0 = Date.now() - 1000;
    // 无 proto 旧格式仅镜像到 Xray 同机伙伴 (ss)，不串台到 hy2
    updateOnlineCache(20, [{ userId: 50, direction: 'downlink', value: 50000 }], {
      node: vless,
      peerNodes: [ss, hy2],
      now: t0,
    });
    const c0 = health.getOnlineCache();
    assert.equal(c0.full.nodeUsers.get(20).has(50), true);
    assert.equal(c0.full.nodeUsers.get(21).has(50), true);
    assert.equal(c0.full.nodeUsers.get(22).has(50), false);

    // 其他节点持续上报（刷新整站 ts），使节点 20/21 单独超出 TTL 后被 pruneStaleOnlineNodeEntries 清理（含 _nodeUserTrafficWindow）
    updateOnlineCache(23, [], { node: other, peerNodes: [], now: t0 + Math.floor(ONLINE_CACHE_TTL_MS / 2) });
    const t1 = t0 + ONLINE_CACHE_TTL_MS + 1000;
    updateOnlineCache(23, [], { node: other, peerNodes: [], now: t1 });
    assert.equal(health.getOnlineCache().full.nodeUsers.get(20).size, 0);

    // 节点 20 重连后上报空流量，不应“诈尸”
    updateOnlineCache(20, [], { node: vless, peerNodes: [ss, hy2], now: t1 + 1000 });
    assert.equal(health.getOnlineCache().full.nodeUsers.get(20).size, 0);
  } finally {
    db.getUsersByIds = origGetUsersByIds;
    db.getUserSummariesByIds = origGetUserSummariesByIds;
    db.getAllNodes = origGetAllNodes;
    resetOnlineCache();
  }
});

test('buildNodesOnlineSnapshot excludes deleted/blocked users, inactive nodes, and deduplicates totalOnline', async (t) => {
  const origGetAllNodes = db.getAllNodes;
  const origGetUsersByIds = db.getUsersByIds;
  const origGetUserSummariesByIds = db.getUserSummariesByIds;
  const origGetConnectedAgents = agentWs.getConnectedAgents;
  const { updateOnlineCache, resetOnlineCache } = health._test;

  try {
    let dbCalls = 0;
    const mockUsers = (ids) => {
      dbCalls++;
      // 模拟用户 13 已被封禁，用户 14 已被删除
      return ids
        .filter((id) => id !== 14)
        .map((id) => ({ id, username: 'u' + id, is_blocked: id === 13 ? 1 : 0 }));
    };
    db.getUsersByIds = mockUsers;
    db.getUserSummariesByIds = mockUsers;
    agentWs.getConnectedAgents = () => [{ nodeId: 1 }, { nodeId: 2 }];
    const nodesList = [
      { id: 1, name: 'N1', host: '1.1.1.1', ssh_host: '1.1.1.1', protocol: 'hy2', is_active: 1, remark: '', last_check: '2026-12-04 00:00:00' },
      { id: 2, name: 'N2', host: '2.2.2.2', ssh_host: '2.2.2.2', protocol: 'hy2', is_active: 1, remark: '', last_check: '2026-12-04 00:00:00' },
      { id: 3, name: 'N3-off', host: '3.3.3.3', ssh_host: '3.3.3.3', protocol: 'hy2', is_active: 0, remark: '离线', last_check: '2026-12-04 00:00:00' },
    ];
    db.getAllNodes = (activeOnly) => (activeOnly ? nodesList.filter((n) => n.is_active) : nodesList);

    resetOnlineCache();
    const now = Date.now();
    // 用户 10 同时在节点 1 和 2，用户 11 在节点 1，用户 12 在已离线节点 3，用户 13 已封禁，用户 14 已删除
    updateOnlineCache(1, [
      { userId: 10, direction: 'downlink', value: 50000, proto: 'hy2' },
      { userId: 11, direction: 'downlink', value: 50000, proto: 'hy2' },
      { userId: 13, direction: 'downlink', value: 50000, proto: 'hy2' },
      { userId: 14, direction: 'downlink', value: 50000, proto: 'hy2' },
    ], { node: nodesList[0], peerNodes: [], now });
    updateOnlineCache(2, [
      { userId: 10, direction: 'downlink', value: 50000, proto: 'hy2' },
    ], { node: nodesList[1], peerNodes: [], now });
    updateOnlineCache(3, [
      { userId: 12, direction: 'downlink', value: 50000, proto: 'hy2' },
    ], { node: nodesList[2], peerNodes: [], now });

    // 同一 10s 缓存窗口内再上报已知用户，不应重复查库
    const callsBefore = dbCalls;
    updateOnlineCache(1, [{ userId: 10, direction: 'downlink', value: 50000, proto: 'hy2' }], { node: nodesList[0], peerNodes: [], now: now + 2000 });
    assert.equal(dbCalls, callsBefore);

    // summary.online 也应与管理后台一致，排除离线节点、封禁和删除用户
    assert.equal(health.getOnlineCache().summary.online, 2);

    const snap = adminNodes.buildNodesOnlineSnapshot();
    assert.equal(snap.nodeOnlineCount.get(1), 2);
    assert.deepEqual(snap.nodeOnlineUsers.get(1).sort(), ['u10', 'u11']);
    assert.equal(snap.nodeOnlineCount.get(2), 1);
    assert.equal(snap.nodeOnlineCount.get(3), 0);
    assert.equal(snap.totalOnlineUsers, 2);

    const app = express();
    app.use('/admin/api', adminNodes);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const port = server.address().port;
    const resp = await fetch(`http://127.0.0.1:${port}/admin/api/nodes/online-status`);
    assert.equal(resp.status, 200);
    const data = await resp.json();
    assert.equal(data.ok, true);
    assert.equal(data.totalOnline, 2);
    assert.equal(data.nodes['1'].online, 2);
    assert.deepEqual(data.nodes['1'].users.sort(), ['u10', 'u11']);
    assert.equal(data.nodes['2'].online, 1);
    assert.equal(data.nodes['3'].online, 0);
  } finally {
    db.getAllNodes = origGetAllNodes;
    db.getUsersByIds = origGetUsersByIds;
    db.getUserSummariesByIds = origGetUserSummariesByIds;
    agentWs.getConnectedAgents = origGetConnectedAgents;
    resetOnlineCache();
  }
});

test('panel.ejs uses initialOnlineCount and admin.ejs/admin-nodes.ejs keep KPI synced', () => {
  const panelTpl = fs.readFileSync(path.join(__dirname, '../views/panel.ejs'), 'utf8');
  const adminTpl = fs.readFileSync(path.join(__dirname, '../views/admin.ejs'), 'utf8');
  const adminNodesTpl = fs.readFileSync(path.join(__dirname, '../views/partials/admin-nodes.ejs'), 'utf8');
  assert.match(panelTpl, /id="online-count"[^>]*>.*initialOnlineCount/);
  assert.ok(panelTpl.includes('document.hidden'));
  assert.ok(adminTpl.includes('id="admin-total-online-kpi"'));
  assert.ok(adminNodesTpl.includes('admin-total-online-kpi'));
  assert.ok(adminNodesTpl.includes('/admin/api/nodes/online-status'));
  assert.ok(adminNodesTpl.includes('data-online-cell='));
});
