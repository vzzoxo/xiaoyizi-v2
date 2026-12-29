const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-unified-xray-deploy';
const {
  buildUnifiedXrayConfig,
  getNodeProtoKey,
  makeEmail,
} = require('../src/services/deploy');

test('getNodeProtoKey and makeEmail distinguish vless reality, vless+ws, ss, hy2', () => {
  assert.equal(getNodeProtoKey({ protocol: 'vless', network: 'tcp' }), 'vless');
  assert.equal(getNodeProtoKey({ protocol: 'vless', network: 'ws' }), 'ws');
  assert.equal(getNodeProtoKey({ protocol: 'ss' }), 'ss');
  assert.equal(getNodeProtoKey({ protocol: 'hy2' }), 'hy2');

  assert.equal(makeEmail(42, 'vless'), 'u-42-v@p');
  assert.equal(makeEmail(42, 'ws'), 'u-42-w@p');
  assert.equal(makeEmail(42, 'ss'), 'u-42-s@p');
  assert.equal(makeEmail(42, 'hy2'), 'u-42-h@p');
});

test('buildUnifiedXrayConfig builds per-inbound routing and deduplicates socks5 outbounds', () => {
  const cfg = buildUnifiedXrayConfig([
    {
      node: {
        id: 1, protocol: 'vless', network: 'tcp', port: 443,
        reality_private_key: 'priv', reality_short_id: 'abcd1234', sni: 'www.microsoft.com',
        socks5_host: null,
      },
      clients: [{ id: 'uuid-r', level: 0, email: 'u-1-v@p' }],
    },
    {
      node: {
        id: 2, protocol: 'vless', network: 'ws', security: 'tls', port: 8443,
        host: 'ws.example.com', sni: 'ws.example.com', ws_path: '/abc123',
        socks5_host: '127.0.0.1', socks5_port: 10010,
      },
      clients: [{ id: 'uuid-w', level: 0, email: 'u-1-w@p' }],
    },
    {
      node: {
        id: 3, protocol: 'ss', port: 31234, ss_method: 'aes-256-gcm',
        socks5_host: '127.0.0.1', socks5_port: 10010,
      },
      clients: [{ password: 'pw-s', email: 'u-1-s@p' }],
    },
  ]);

  const realityIn = cfg.inbounds.find(i => i.tag === 'vless-in');
  const wsIn = cfg.inbounds.find(i => i.tag === 'vless-ws-in');
  const ssIn = cfg.inbounds.find(i => i.tag === 'ss-in');
  assert.ok(realityIn && wsIn && ssIn);

  // Reality keeps flow; WS must not have flow and uses cert files
  assert.equal(realityIn.settings.clients[0].flow, 'xtls-rprx-vision');
  assert.equal(wsIn.settings.clients[0].flow, undefined);
  assert.equal(wsIn.streamSettings.network, 'ws');
  assert.equal(wsIn.streamSettings.security, 'tls');
  assert.equal(wsIn.streamSettings.wsSettings.path, '/abc123');
  assert.equal(wsIn.streamSettings.tlsSettings.certificates[0].certificateFile, '/usr/local/etc/xray/certs/ws.example.com/fullchain.pem');

  // Outbounds deduplicated: only 1 socks5 outbound + direct + block
  const socksOutbounds = cfg.outbounds.filter(o => o.protocol === 'socks');
  assert.equal(socksOutbounds.length, 1);
  assert.equal(socksOutbounds[0].tag, 'socks5-1');

  // Exact per-inbound routing
  const ruleFor = (tag) => cfg.routing.rules.find(r => Array.isArray(r.inboundTag) && r.inboundTag.includes(tag));
  assert.equal(ruleFor('api-in').outboundTag, 'api');
  assert.equal(ruleFor('vless-in').outboundTag, 'direct');
  assert.equal(ruleFor('vless-ws-in').outboundTag, 'socks5-1');
  assert.equal(ruleFor('ss-in').outboundTag, 'socks5-1');
});

test('deploy-smart protocols_json routes independent socks5 per protocol sequentially', async (t) => {
  const routePath = require.resolve('../src/routes/admin/adminNodes');
  const dbPath = require.resolve('../src/services/database');
  const deployPath = require.resolve('../src/services/deploy');
  const agentWsPath = require.resolve('../src/services/agent-ws');
  const cleanupPath = require.resolve('../src/services/nodeCleanup');
  const loggerPath = require.resolve('../src/services/logger');
  const configEventsPath = require.resolve('../src/services/configEvents');

  const prev = {
    route: require.cache[routePath],
    db: require.cache[dbPath],
    deploy: require.cache[deployPath],
    agentWs: require.cache[agentWsPath],
    cleanup: require.cache[cleanupPath],
    logger: require.cache[loggerPath],
    configEvents: require.cache[configEventsPath],
  };

  const events = [];
  delete require.cache[routePath];
  require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: { getAllNodes: () => [], addAuditLog: () => {} },
  };
  require.cache[deployPath] = {
    id: deployPath, filename: deployPath, loaded: true,
    exports: {
      deployHy2Node: async (sshInfo) => {
        events.push({ kind: 'hy2', socks5: sshInfo.socks5_host, port: sshInfo.socks5_port });
      },
      deployXrayStack: async (_base, specs) => {
        events.push({
          kind: 'xray',
          realitySocks5: specs.reality.socks5_host,
          wsEnabled: specs.ws.enabled,
          wsDomain: specs.ws.domain,
          wsSocks5: specs.ws.socks5_host,
          wsPort: specs.ws.socks5_port,
        });
      },
      deployNode: async () => {},
      deploySsNode: async () => {},
      deployDualNode: async () => {},
    },
  };
  require.cache[agentWsPath] = { id: agentWsPath, filename: agentWsPath, loaded: true, exports: {} };
  require.cache[cleanupPath] = { id: cleanupPath, filename: cleanupPath, loaded: true, exports: { getStatus: () => ({}), startCleanup: () => ({}) } };
  require.cache[loggerPath] = { id: loggerPath, filename: loggerPath, loaded: true, exports: { error() {}, warn() {}, info() {}, debug() {} } };
  require.cache[configEventsPath] = { id: configEventsPath, filename: configEventsPath, loaded: true, exports: { emitSyncNode() {} } };

  t.after(() => {
    delete require.cache[routePath];
    for (const [k, p] of Object.entries({ route: routePath, db: dbPath, deploy: deployPath, agentWs: agentWsPath, cleanup: cleanupPath, logger: loggerPath, configEvents: configEventsPath })) {
      if (prev[k]) require.cache[p] = prev[k];
      else delete require.cache[p];
    }
  });

  const router = require(routePath);
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, _res, next) => { req.user = { id: 1 }; req.clientIp = '127.0.0.1'; next(); });
  app.use('/admin/api', router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const protocolsJson = JSON.stringify({
    reality: { enabled: true, outbound_mode: 'direct' },
    ws: { enabled: true, domain: 'ws.example.com', outbound_mode: 'custom', socks5_host: '10.0.0.2', socks5_port: 2080 },
    hy2: { enabled: true, outbound_mode: 'shared' },
    ss: { enabled: false },
  });

  const res = await fetch(`http://127.0.0.1:${server.address().port}/admin/api/nodes/deploy-smart`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      host: '1.2.3.4',
      ssh_password: 'TestPass!123',
      socks5_host: '127.0.0.1',
      socks5_port: '10010',
      protocols_json: protocolsJson,
    }).toString(),
    redirect: 'manual',
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin?msg=deploying#nodes');

  for (let i = 0; i < 40 && events.length < 2; i++) await new Promise(r => setTimeout(r, 15));
  assert.deepEqual(events, [
    { kind: 'hy2', socks5: '127.0.0.1', port: 10010 },
    { kind: 'xray', realitySocks5: null, wsEnabled: true, wsDomain: 'ws.example.com', wsSocks5: '10.0.0.2', wsPort: 2080 },
  ]);
});


test('health updateOnlineCache and getPeerNodes split vless+reality and vless+ws without mirroring', () => {
  const health = require('../src/services/health');
  const reality = { id: 901, name: 'R', host: '5.5.5.5', ssh_host: '5.5.5.5', protocol: 'vless', network: 'tcp', is_active: 1 };
  const ws = { id: 902, name: 'W', host: 'ws.5.5.5.5', ssh_host: '5.5.5.5', protocol: 'vless', network: 'ws', is_active: 1 };
  const hy2 = { id: 903, name: 'H', host: '5.5.5.5', ssh_host: '5.5.5.5', protocol: 'hy2', network: 'tcp', is_active: 1 };
  const byId = new Map([[901, reality], [902, ws], [903, hy2]]);
  const byHost = new Map([['5.5.5.5', [reality, ws, hy2]]]);
  const nodeSnapshot = { nodes: [reality, ws, hy2], byId, byHost };

  (health.updateOnlineCache || health._test?.updateOnlineCache)(901, [{ userId: 77, direction: 'downlink', value: 1024 * 1024, proto: 'ws' }], {
    node: reality,
    peerNodes: [ws, hy2],
    nodeSnapshot,
    now: Date.now(),
  });
  const cache = health.getOnlineCache();
  assert.equal(cache.full.nodeUsers.get(902)?.has(77), true);
  assert.equal(cache.full.nodeUsers.get(901)?.has(77) || false, false);
  assert.equal(cache.full.nodeUsers.get(903)?.has(77) || false, false);
});
