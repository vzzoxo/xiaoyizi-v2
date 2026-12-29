process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');

function setupMockedHealth(t, nodes, { swapCalls, opsMsgs, auditLogs }) {
  const rawDb = new Database(':memory:');
  const healthPath = require.resolve('../src/services/health');
  const dbPath = require.resolve('../src/services/database');
  const notifyPath = require.resolve('../src/services/notify');
  const awsPath = require.resolve('../src/services/aws');
  const agentWsPath = require.resolve('../src/services/agent-ws');
  const loggerPath = require.resolve('../src/services/logger');

  const prev = {
    health: require.cache[healthPath],
    db: require.cache[dbPath],
    notify: require.cache[notifyPath],
    aws: require.cache[awsPath],
    agentWs: require.cache[agentWsPath],
    logger: require.cache[loggerPath],
  };

  delete require.cache[healthPath];
  require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: {
      getDb: () => rawDb,
      getAllNodes: (onlyActive = false) => (onlyActive ? nodes.filter(n => n.is_active) : nodes).map(n => ({ ...n })),
      getNodeById: (id) => {
        const found = nodes.find(n => n.id === id);
        return found ? { ...found } : null;
      },
      updateNode: () => {},
      getSetting: () => '',
      getUsersByIds: () => [],
      addAuditLog: (_uid, action, detail) => { auditLogs.push({ action, detail }); },
      flushBufferedAuditLogs: () => {},
    },
  };
  require.cache[notifyPath] = {
    id: notifyPath, filename: notifyPath, loaded: true,
    exports: {
      notify: {
        ops: (msg) => { opsMsgs.push(msg); return Promise.resolve(); },
        nodeDown: () => Promise.resolve(),
        nodeUp: () => Promise.resolve(),
        highLoad: () => Promise.resolve(),
      },
      send: () => Promise.resolve(),
      escTg: (s) => String(s ?? ''),
    },
  };
  require.cache[awsPath] = {
    id: awsPath, filename: awsPath, loaded: true,
    exports: {
      swapNodeIp: async (node, instId) => {
        swapCalls.push({ nodeId: node.id, instId });
        return { success: true, oldIp: node.host, newIp: '9.9.9.9' };
      },
    },
  };
  require.cache[agentWsPath] = {
    id: agentWsPath, filename: agentWsPath, loaded: true,
    exports: { isAgentOnline: () => true },
  };
  require.cache[loggerPath] = {
    id: loggerPath, filename: loggerPath, loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };

  t.after(() => {
    delete require.cache[healthPath];
    for (const [k, p] of [
      ['health', healthPath], ['db', dbPath], ['notify', notifyPath],
      ['aws', awsPath], ['agentWs', agentWsPath], ['logger', loggerPath],
    ]) {
      if (prev[k]) require.cache[p] = prev[k];
      else delete require.cache[p];
    }
    rawDb.close();
  });

  const health = require(healthPath);
  health._test.resetCnProbeState();
  return health;
}

test('handleCnProbeReport triggers circuit breaker on mass probe failure without swapping IPs', async (t) => {
  const nodes = Array.from({ length: 8 }, (_, i) => ({
    id: i + 1, name: `Node-${i + 1}`, host: `10.0.0.${i + 1}`, ssh_host: `10.0.0.${i + 1}`,
    protocol: 'vless', is_manual: 0, is_active: 1, aws_instance_id: `ls-${i + 1}`, aws_type: 'lightsail',
  }));
  const swapCalls = [];
  const opsMsgs = [];
  const auditLogs = [];
  const health = setupMockedHealth(t, nodes, { swapCalls, opsMsgs, auditLogs });

  // 4 of 8 nodes unreachable (50% >= 35% with 8 >= 6 targets) across 3 rounds
  const payload = nodes.map((n, i) => ({ id: n.id, reachable: i >= 4 }));
  for (let round = 0; round < 3; round++) {
    const res = await health.handleCnProbeReport('cn-shanghai', payload);
    assert.equal(res.circuitBroken, true);
    assert.deepEqual(res.triggeredSwapIds, []);
  }
  assert.equal(swapCalls.length, 0);
  assert.ok(opsMsgs.some(m => m.includes('国内探针波动 · 已熔断')));

  // After probe recovers, fail counts were NOT polluted so 1 failure does not immediately swap
  const afterRes = await health.handleCnProbeReport('cn-shanghai', [
    { id: 1, reachable: false },
    ...nodes.slice(1).map(n => ({ id: n.id, reachable: true })),
  ]);
  assert.equal(afterRes.circuitBroken, false);
  assert.deepEqual(afterRes.triggeredSwapIds, []);
  assert.equal(swapCalls.length, 0);
});

test('handleCnProbeReport does not swap AWS IP when hy2 fails UDP probe but same-host vless peer is reachable', async (t) => {
  const nodes = [
    { id: 1, name: 'HK-VLESS', host: '1.1.1.1', ssh_host: '1.1.1.1', protocol: 'vless', is_manual: 0, is_active: 1, aws_instance_id: 'ls-hk' },
    { id: 2, name: 'HK-Hy2', host: '1.1.1.1', ssh_host: '1.1.1.1', protocol: 'hy2', is_manual: 0, is_active: 1, aws_instance_id: null },
    { id: 3, name: 'JP-VLESS', host: '2.2.2.2', ssh_host: '2.2.2.2', protocol: 'vless', is_manual: 0, is_active: 1, aws_instance_id: 'ls-jp' },
    { id: 4, name: 'SG-VLESS', host: '3.3.3.3', ssh_host: '3.3.3.3', protocol: 'vless', is_manual: 0, is_active: 1, aws_instance_id: 'ls-sg' },
    { id: 5, name: 'DE-VLESS', host: '4.4.4.4', ssh_host: '4.4.4.4', protocol: 'vless', is_manual: 0, is_active: 1, aws_instance_id: 'ls-de' },
    { id: 6, name: 'UK-VLESS', host: '5.5.5.5', ssh_host: '5.5.5.5', protocol: 'vless', is_manual: 0, is_active: 1, aws_instance_id: 'ls-uk' },
  ];
  const swapCalls = [];
  const opsMsgs = [];
  const auditLogs = [];
  const health = setupMockedHealth(t, nodes, { swapCalls, opsMsgs, auditLogs });

  // Only HK-Hy2 fails UDP probe while HK-VLESS on same IP is reachable (1/6 < 35%)
  const payload = [
    { id: 1, reachable: true },
    { id: 2, reachable: false },
    { id: 3, reachable: true },
    { id: 4, reachable: true },
    { id: 5, reachable: true },
    { id: 6, reachable: true },
  ];
  await health.handleCnProbeReport('cn-shanghai', payload);
  await health.handleCnProbeReport('cn-shanghai', payload);
  const res3 = await health.handleCnProbeReport('cn-shanghai', payload);

  assert.equal(res3.circuitBroken, false);
  assert.deepEqual(res3.triggeredSwapIds, []);
  assert.equal(swapCalls.length, 0);
  assert.ok(opsMsgs.some(m => m.includes('Hy2 UDP 探针不可达') && m.includes('已跳过自动换 IP')));
});

test('handleCnProbeReport enforces auto-swap rate limit across staggered rounds', async (t) => {
  // 20 nodes so 1 node failing per round stays below 35% circuit breaker
  const nodes = Array.from({ length: 20 }, (_, i) => ({
    id: i + 1, name: `Node-${i + 1}`, host: `10.1.0.${i + 1}`, ssh_host: `10.1.0.${i + 1}`,
    protocol: 'vless', is_manual: 0, is_active: 1, aws_instance_id: `ls-${i + 1}`, aws_type: 'lightsail',
  }));
  const swapCalls = [];
  const opsMsgs = [];
  const auditLogs = [];
  const health = setupMockedHealth(t, nodes, { swapCalls, opsMsgs, auditLogs });

  // Trigger swaps sequentially for nodes 1..5 (4 allowed, 5th rate-limited)
  for (let targetIdx = 0; targetIdx < 5; targetIdx++) {
    const payload = nodes.map((n, idx) => ({ id: n.id, reachable: idx !== targetIdx }));
    await health.handleCnProbeReport('cn-shanghai', payload);
    await health.handleCnProbeReport('cn-shanghai', payload);
    await health.handleCnProbeReport('cn-shanghai', payload);
  }

  assert.equal(swapCalls.length, 4);
  assert.ok(opsMsgs.some(m => m.includes('自动换 IP 频率熔断')));
});

test('aws.swapNodeIp protects swapped node and peer from stale agent publicIp auto-correction and requests cache refresh', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-swap-guard-'));
  const rawDb = new Database(path.join(dir, 'panel.db'));
  const awsPath = require.resolve('../src/services/aws');
  const agentWsPath = require.resolve('../src/services/agent-ws');
  const dbPath = require.resolve('../src/services/database');
  const lsSdkPath = require.resolve('@aws-sdk/client-lightsail');
  const eventsPath = require.resolve('../src/services/configEvents');
  const healthPath = require.resolve('../src/services/health');
  const deployPath = require.resolve('../src/services/deploy');
  const notifyPath = require.resolve('../src/services/notify');
  const loggerPath = require.resolve('../src/services/logger');

  const prev = {};
  for (const [k, p] of [
    ['aws', awsPath], ['agentWs', agentWsPath], ['db', dbPath], ['lsSdk', lsSdkPath],
    ['events', eventsPath], ['health', healthPath], ['deploy', deployPath], ['notify', notifyPath], ['logger', loggerPath],
  ]) {
    prev[k] = require.cache[p];
    delete require.cache[p];
  }

  const nodes = [
    { id: 11, name: 'UK-VLESS', host: '18.171.65.149', ssh_host: '18.171.65.149', protocol: 'vless', ip_version: 4, is_manual: 0, is_active: 1, aws_instance_id: 'ukdebian', aws_type: 'lightsail', aws_region: 'eu-west-2', aws_account_id: 1 },
    { id: 12, name: 'UK-Hy2', host: '18.171.65.149', ssh_host: '18.171.65.149', protocol: 'hy2', ip_version: 4, is_manual: 0, is_active: 1, aws_instance_id: null },
  ];
  const auditLogs = [];

  const realLs = require('@aws-sdk/client-lightsail');
  class MockLightsailClient {
    async send(cmd) {
      const name = cmd.constructor.name;
      if (name === 'GetStaticIpsCommand') {
        if (!this._allocated) {
          return { staticIps: [{ name: 'old-ip', ipAddress: '18.171.65.149', attachedTo: 'ukdebian' }] };
        }
        return { staticIps: [{ name: this._allocatedName, ipAddress: '13.43.97.120', attachedTo: 'ukdebian' }] };
      }
      if (name === 'AllocateStaticIpCommand') {
        this._allocated = true;
        this._allocatedName = cmd.input.staticIpName;
      }
      return {};
    }
  }

  require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: {
      getDb: () => rawDb,
      getAwsAccountById: () => ({ id: 1, enabled: 1, access_key: 'ak', secret_key: 'sk', default_region: 'eu-west-2' }),
      getAllNodes: () => nodes.map(n => ({ ...n })),
      getNodeById: (id) => { const n = nodes.find(x => x.id === id); return n ? { ...n } : null; },
      updateNode: (id, patch) => {
        const idx = nodes.findIndex(x => x.id === id);
        if (idx >= 0) nodes[idx] = { ...nodes[idx], ...patch };
      },
      addAuditLog: (_uid, action, detail) => { auditLogs.push({ action, detail }); },
      getSetting: () => '',
    },
  };
  require.cache[lsSdkPath] = { id: lsSdkPath, filename: lsSdkPath, loaded: true, exports: { ...realLs, LightsailClient: MockLightsailClient } };
  require.cache[eventsPath] = { id: eventsPath, filename: eventsPath, loaded: true, exports: { emitSyncAll: () => {} } };
  require.cache[healthPath] = { id: healthPath, filename: healthPath, loaded: true, exports: { checkPort: async () => true, updateFromAgentReport: () => {}, cleanupNodeState: () => {} } };
  require.cache[deployPath] = { id: deployPath, filename: deployPath, loaded: true, exports: { syncNodeConfig: async () => true } };
  require.cache[notifyPath] = { id: notifyPath, filename: notifyPath, loaded: true, exports: { notify: { nodeIpChanged: () => {} } } };
  require.cache[loggerPath] = { id: loggerPath, filename: loggerPath, loaded: true, exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } };

  t.after(async () => {
    for (const [k, p] of [
      ['aws', awsPath], ['agentWs', agentWsPath], ['db', dbPath], ['lsSdk', lsSdkPath],
      ['events', eventsPath], ['health', healthPath], ['deploy', deployPath], ['notify', notifyPath], ['logger', loggerPath],
    ]) {
      delete require.cache[p];
      if (prev[k]) require.cache[p] = prev[k];
    }
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const awsSvc = require(awsPath);
  const agentWs = require(agentWsPath);
  const sentCommands = [];
  agentWs._test.agents.set(11, {
    nodeId: 11,
    ws: {
      readyState: 1,
      send: (raw) => sentCommands.push(JSON.parse(raw)),
    },
  });

  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...args) => origSetTimeout(fn, 0, ...args);
  try {
    const swapRes = await awsSvc.swapNodeIp(nodes[0], 'ukdebian', 'lightsail', 'eu-west-2', 1);
    assert.equal(swapRes.success, true);
    assert.equal(swapRes.newIp, '13.43.97.120');
  } finally {
    global.setTimeout = origSetTimeout;
  }

  // Simulate stale cached old IP (and transient ephemeral IP) arriving immediately after swap
  agentWs._test.maybeAutoCorrectIp(11, '18.171.65.149');
  agentWs._test.maybeAutoCorrectIp(11, '35.178.64.145');
  agentWs._test.maybeAutoCorrectIp(12, '18.171.65.149');

  // Must remain at newIp 13.43.97.120, not reverted
  assert.equal(nodes[0].host, '13.43.97.120');
  assert.equal(nodes[0].ssh_host, '13.43.97.120');
  assert.equal(nodes[1].host, '13.43.97.120');
  assert.equal(nodes[1].ssh_host, '13.43.97.120');
  assert.equal(auditLogs.some(l => l.action === 'node_ip_autocorrect'), false);
  assert.ok(sentCommands.some(c => c.type === 'refresh_public_ip'));
});

test('swapLightsailIp retries on rate-limit errors and formatAwsError translates rate-limit message', async (t) => {
  const awsPath = require.resolve('../src/services/aws');
  const dbPath = require.resolve('../src/services/database');
  const lsSdkPath = require.resolve('@aws-sdk/client-lightsail');
  const loggerPath = require.resolve('../src/services/logger');

  const prev = {
    aws: require.cache[awsPath],
    db: require.cache[dbPath],
    lsSdk: require.cache[lsSdkPath],
    logger: require.cache[loggerPath],
  };
  delete require.cache[awsPath];

  const realLs = require('@aws-sdk/client-lightsail');
  let allocAttempts = 0;
  let allocatedName = null;
  class MockLightsailClient {
    async send(cmd) {
      const name = cmd.constructor.name;
      if (name === 'GetStaticIpsCommand') {
        if (!allocatedName) return { staticIps: [{ name: 'old-ip', ipAddress: '1.1.1.1', attachedTo: 'ls-retry' }] };
        return { staticIps: [{ name: allocatedName, ipAddress: '2.2.2.2', attachedTo: 'ls-retry' }] };
      }
      if (name === 'AllocateStaticIpCommand') {
        allocAttempts++;
        if (allocAttempts === 1) {
          throw new Error('The maximum API request rate has been exceeded for your account. Please try your request again shortly.');
        }
        allocatedName = cmd.input.staticIpName;
      }
      return {};
    }
  }

  require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: { getAwsAccountById: () => ({ id: 1, enabled: 1, access_key: 'ak', secret_key: 'sk', default_region: 'ap-southeast-1' }) },
  };
  require.cache[lsSdkPath] = { id: lsSdkPath, filename: lsSdkPath, loaded: true, exports: { ...realLs, LightsailClient: MockLightsailClient } };
  require.cache[loggerPath] = { id: loggerPath, filename: loggerPath, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };

  t.after(() => {
    delete require.cache[awsPath];
    for (const [k, p] of [['aws', awsPath], ['db', dbPath], ['lsSdk', lsSdkPath], ['logger', loggerPath]]) {
      if (prev[k]) require.cache[p] = prev[k]; else delete require.cache[p];
    }
  });

  const awsSvc = require(awsPath);
  const res = await awsSvc.swapLightsailIp('ls-retry', 'ap-southeast-1', 1);
  assert.equal(allocAttempts, 2);
  assert.equal(res.oldIp, '1.1.1.1');
  assert.equal(res.newIp, '2.2.2.2');
  assert.equal(
    awsSvc.formatAwsError(new Error('The maximum API request rate has been exceeded for your account')),
    'AWS API 请求频率超限，已触发限流，请稍后再试'
  );
});

test('swapNodeIp serializes concurrent swaps on the same AWS account and enforces 15m auto cooldown', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-aws-queue-'));
  const rawDb = new Database(path.join(dir, 'panel.db'));
  const awsPath = require.resolve('../src/services/aws');
  const agentWsPath = require.resolve('../src/services/agent-ws');
  const dbPath = require.resolve('../src/services/database');
  const lsSdkPath = require.resolve('@aws-sdk/client-lightsail');
  const eventsPath = require.resolve('../src/services/configEvents');
  const healthPath = require.resolve('../src/services/health');
  const deployPath = require.resolve('../src/services/deploy');
  const loggerPath = require.resolve('../src/services/logger');

  const prev = {};
  for (const [k, p] of [
    ['aws', awsPath], ['agentWs', agentWsPath], ['db', dbPath], ['lsSdk', lsSdkPath],
    ['events', eventsPath], ['health', healthPath], ['deploy', deployPath], ['logger', loggerPath],
  ]) {
    prev[k] = require.cache[p];
    delete require.cache[p];
  }

  const nodes = [
    { id: 21, name: 'Inst-A', host: '1.1.1.1', ssh_host: '1.1.1.1', protocol: 'vless', ip_version: 4, is_manual: 0, aws_instance_id: 'ls-a', aws_type: 'lightsail', aws_region: 'ap-southeast-1', aws_account_id: 1 },
    { id: 22, name: 'Inst-B', host: '2.2.2.2', ssh_host: '2.2.2.2', protocol: 'vless', ip_version: 4, is_manual: 0, aws_instance_id: 'ls-b', aws_type: 'lightsail', aws_region: 'ap-northeast-1', aws_account_id: 1 },
  ];

  let activeAwsSwaps = 0;
  let maxConcurrentAwsSwaps = 0;
  const allocatedByInst = new Map();

  const realLs = require('@aws-sdk/client-lightsail');
  class MockLightsailClient {
    async send(cmd) {
      const name = cmd.constructor.name;
      if (name === 'GetStaticIpsCommand') {
        const list = [];
        for (const [inst, staticName] of allocatedByInst.entries()) {
          list.push({ name: staticName, ipAddress: inst === 'ls-a' ? '11.11.11.11' : '22.22.22.22', attachedTo: inst });
        }
        return { staticIps: list };
      }
      if (name === 'AllocateStaticIpCommand') {
        activeAwsSwaps++;
        maxConcurrentAwsSwaps = Math.max(maxConcurrentAwsSwaps, activeAwsSwaps);
        await new Promise(r => setTimeout(r, 25));
        const inst = cmd.input.staticIpName.includes('ls-a') ? 'ls-a' : 'ls-b';
        allocatedByInst.set(inst, cmd.input.staticIpName);
        activeAwsSwaps--;
      }
      return {};
    }
  }

  require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: {
      getDb: () => rawDb,
      getAwsAccountById: () => ({ id: 1, enabled: 1, access_key: 'ak', secret_key: 'sk', default_region: 'ap-southeast-1' }),
      getAllNodes: () => nodes.map(n => ({ ...n })),
      getNodeById: (id) => { const n = nodes.find(x => x.id === id); return n ? { ...n } : null; },
      updateNode: (id, patch) => { const idx = nodes.findIndex(x => x.id === id); if (idx >= 0) nodes[idx] = { ...nodes[idx], ...patch }; },
      addAuditLog: () => {},
      getSetting: () => '',
    },
  };
  require.cache[lsSdkPath] = { id: lsSdkPath, filename: lsSdkPath, loaded: true, exports: { ...realLs, LightsailClient: MockLightsailClient } };
  require.cache[eventsPath] = { id: eventsPath, filename: eventsPath, loaded: true, exports: { emitSyncAll: () => {} } };
  require.cache[healthPath] = { id: healthPath, filename: healthPath, loaded: true, exports: { checkPort: async () => false } };
  require.cache[deployPath] = { id: deployPath, filename: deployPath, loaded: true, exports: { syncNodeConfig: async () => false } };
  require.cache[agentWsPath] = { id: agentWsPath, filename: agentWsPath, loaded: true, exports: { isAgentOnline: () => false, sendCommand: async () => ({}) } };
  require.cache[loggerPath] = { id: loggerPath, filename: loggerPath, loaded: true, exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } };

  t.after(async () => {
    for (const [k, p] of [
      ['aws', awsPath], ['agentWs', agentWsPath], ['db', dbPath], ['lsSdk', lsSdkPath],
      ['events', eventsPath], ['health', healthPath], ['deploy', deployPath], ['logger', loggerPath],
    ]) {
      delete require.cache[p];
      if (prev[k]) require.cache[p] = prev[k];
    }
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const awsSvc = require(awsPath);
  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, Math.min(ms || 0, 25), ...args);
  try {
    const [r1, r2] = await Promise.all([
      awsSvc.swapNodeIp(nodes[0], 'ls-a', 'lightsail', 'ap-southeast-1', 1, { source: 'auto' }),
      awsSvc.swapNodeIp(nodes[1], 'ls-b', 'lightsail', 'ap-northeast-1', 1, { source: 'auto' }),
    ]);
    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
    assert.equal(maxConcurrentAwsSwaps, 1);

    // Repeating auto swap on ls-a within 15m is skipped with 15 分钟 notice
    const r3 = await awsSvc.swapNodeIp(nodes[0], 'ls-a', 'lightsail', 'ap-southeast-1', 1, { source: 'auto' });
    assert.equal(r3.skipped, true);
    assert.match(r3.error, /15 分钟/);
  } finally {
    global.setTimeout = origSetTimeout;
  }
});
