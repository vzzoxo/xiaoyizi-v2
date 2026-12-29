if (!process.env.SESSION_SECRET) {
  process.env.SESSION_SECRET = 'test-session-secret';
}

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

test('no hardcoded SSH password remains in src/ or views/', () => {
  const adminNodesSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'admin', 'adminNodes.js'), 'utf8');
  const adminNodesView = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'admin-nodes.ejs'), 'utf8');
  assert.equal(/DEFAULT_SSH_PASSWORD\s*=\s*[^;\n]*\|\|\s*['"`][^'"`]+['"`]/.test(adminNodesSrc), false, 'src/routes/admin/adminNodes.js must not hardcode a fallback password');
  assert.equal(/placeholder="[^"]*默认\s+[A-Za-z0-9!@#$%^&*]{6,}[^"]*"/.test(adminNodesView), false, 'views/partials/admin-nodes.ejs must not expose a default password in placeholder');
  assert.match(adminNodesView, /name="ssh_password"/);
  assert.match(adminNodesView, /id="shared-s5-template-sel"/);
  assert.match(adminNodesView, /id="btn-save-ssh-preset"/);
  assert.match(adminNodesView, /id="btn-save-s5-tpl"/);
});

test('adminNodes deploy routes use encrypted saved presets and never leak plaintext secrets', async (t) => {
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
    envPwd: process.env.DEFAULT_SSH_PASSWORD,
  };

  delete process.env.DEFAULT_SSH_PASSWORD;

  const settings = new Map();
  const calls = [];
  const audits = [];
  delete require.cache[routePath];
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      getAllNodes: () => [],
      getSetting: (k) => settings.get(k) || '',
      setSetting: (k, v) => settings.set(k, v),
      addAuditLog: (...args) => audits.push(args),
    },
  };
  require.cache[deployPath] = {
    id: deployPath,
    filename: deployPath,
    loaded: true,
    exports: {
      deployNode: async (sshInfo) => { calls.push({ fn: 'deployNode', sshInfo }); },
      deploySsNode: async (sshInfo) => { calls.push({ fn: 'deploySsNode', sshInfo }); },
      deployDualNode: async (sshInfo) => { calls.push({ fn: 'deployDualNode', sshInfo }); },
      deployHy2Node: async (sshInfo) => { calls.push({ fn: 'deployHy2Node', sshInfo }); },
      deployXrayStack: async (sshInfo, specs) => { calls.push({ fn: 'deployXrayStack', sshInfo, specs }); },
    },
  };
  require.cache[agentWsPath] = { id: agentWsPath, filename: agentWsPath, loaded: true, exports: {} };
  require.cache[cleanupPath] = { id: cleanupPath, filename: cleanupPath, loaded: true, exports: { getStatus: () => ({}), startCleanup: () => ({}) } };
  require.cache[loggerPath] = { id: loggerPath, filename: loggerPath, loaded: true, exports: { error() {}, warn() {}, info() {}, debug() {} } };
  require.cache[configEventsPath] = { id: configEventsPath, filename: configEventsPath, loaded: true, exports: { emitSyncNode() {} } };

  t.after(() => {
    delete require.cache[routePath];
    if (prev.envPwd === undefined) delete process.env.DEFAULT_SSH_PASSWORD;
    else process.env.DEFAULT_SSH_PASSWORD = prev.envPwd;
    for (const [key, modPath] of [
      ['route', routePath],
      ['db', dbPath],
      ['deploy', deployPath],
      ['agentWs', agentWsPath],
      ['cleanup', cleanupPath],
      ['logger', loggerPath],
      ['configEvents', configEventsPath],
    ]) {
      if (prev[key]) require.cache[modPath] = prev[key];
      else delete require.cache[modPath];
    }
  });

  const router = require('../src/routes/admin/adminNodes');
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1 };
    req.clientIp = '127.0.0.1';
    next();
  });
  app.use('/admin/api', router);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function postForm(endpoint, params) {
    return fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      redirect: 'manual',
    });
  }

  // 1. Without saved password or env -> redirects with missing_ssh_password (no deploy)
  const rMissing = await postForm('/admin/api/nodes/deploy-smart', {
    host: '1.2.3.4',
    ssh_password: '',
    enable_vless: 'on',
  });
  assert.equal(rMissing.status, 302);
  assert.equal(rMissing.headers.get('location'), '/admin?msg=missing_ssh_password#nodes');
  assert.equal(calls.length, 0);

  // 2. Save default SSH password via presets API -> encrypted in DB & masked in GET
  const rSavePwd = await fetch(`${baseUrl}/admin/api/nodes/deploy-presets/ssh-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'MySuperSecret!Pass' }),
  });
  const savePwdJson = await rSavePwd.json();
  assert.equal(savePwdJson.ok, true);
  assert.equal(savePwdJson.hasDefaultSshPassword, true);
  assert.equal(savePwdJson.passwordSource, 'db');
  assert.equal(settings.get('default_ssh_password').includes('MySuperSecret!Pass'), false, 'must be encrypted at rest');

  // 3. Save a Socks5 template via presets API -> encrypted in DB & password never echoed back
  const rSaveTpl = await fetch(`${baseUrl}/admin/api/nodes/deploy-presets/socks5`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '美国家宽-10010',
      host: '127.0.0.1',
      port: 10010,
      user: 'alice',
      pass: 'S5Secret!Pass',
    }),
  });
  const saveTplJson = await rSaveTpl.json();
  assert.equal(saveTplJson.ok, true);
  const tplId = saveTplJson.template.id;
  assert.equal(saveTplJson.template.hasPass, true);
  assert.equal('pass' in saveTplJson.template, false);
  assert.equal(settings.get('deploy_socks5_templates').includes('S5Secret!Pass'), false, 'template must be encrypted at rest');

  const rGet = await fetch(`${baseUrl}/admin/api/nodes/deploy-presets`);
  const getJson = await rGet.json();
  assert.equal(JSON.stringify(getJson).includes('MySuperSecret!Pass'), false);
  assert.equal(JSON.stringify(getJson).includes('S5Secret!Pass'), false);
  assert.equal(getJson.socks5Templates.length, 1);

  // 4. deploy-smart with empty ssh_password & shared_socks5_template_id resolves both secrets server-side
  const rDeploy = await postForm('/admin/api/nodes/deploy-smart', {
    host: '203.0.113.10',
    ssh_password: '',
    shared_socks5_template_id: tplId,
    socks5_host: '127.0.0.1',
    socks5_port: '10010',
    socks5_user: 'alice',
    socks5_pass: '',
    protocols_json: JSON.stringify({
      hy2: { enabled: true, outbound_mode: 'shared' },
      reality: { enabled: true, outbound_mode: 'direct' },
    }),
  });
  assert.equal(rDeploy.status, 302);
  assert.equal(rDeploy.headers.get('location'), '/admin?msg=deploying#nodes');

  for (let i = 0; i < 30 && calls.length < 2; i++) await new Promise(r => setTimeout(r, 15));
  const hy2Call = calls.find(c => c.fn === 'deployHy2Node');
  const xrayCall = calls.find(c => c.fn === 'deployXrayStack');
  assert.ok(hy2Call && xrayCall);
  assert.equal(hy2Call.sshInfo.ssh_password, 'MySuperSecret!Pass');
  assert.equal(hy2Call.sshInfo.socks5_pass, 'S5Secret!Pass');
  assert.equal(xrayCall.sshInfo.ssh_password, 'MySuperSecret!Pass');
  assert.equal(xrayCall.specs.reality.socks5_host, null);

  // 5. Clear password & delete template
  const rClear = await fetch(`${baseUrl}/admin/api/nodes/deploy-presets/ssh-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clear: true }),
  });
  assert.equal((await rClear.json()).hasDefaultSshPassword, false);

  const rDel = await fetch(`${baseUrl}/admin/api/nodes/deploy-presets/socks5/${tplId}`, { method: 'DELETE' });
  assert.equal((await rDel.json()).socks5Templates.length, 0);
});
