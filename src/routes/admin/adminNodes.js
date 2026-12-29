const express = require('express');
const crypto = require('crypto');
const db = require('../../services/database');
const deployService = require('../../services/deploy');
const agentWs = require('../../services/agent-ws');
const nodeCleanup = require('../../services/nodeCleanup');
const logger = require('../../services/logger');
const { emitSyncNode } = require('../../services/configEvents');
const { parseIntId, isValidHost } = require('../../utils/validators');
const { asyncHandler } = require('../../utils/asyncHandler');
const { getOnlineCache, resolveOnlineSnapshot } = require('../../services/health');
const { buildOnlineAgentSet } = require('../../utils/agentMap');
const { formatDateTimeInTimeZone } = require('../../utils/time');
const { encrypt, decrypt } = require('../../utils/crypto');

const router = express.Router();

function wantsJson(req) {
  const accept = req.headers.accept || '';
  const contentType = req.headers['content-type'] || '';
  return req.xhr || accept.includes('application/json') || contentType.includes('application/json');
}

const { isDeadUnknownNode } = nodeCleanup;

function getAdminNodeSortRank(node) {
  const protocol = String(node?.protocol || '').toLowerCase();
  const network = String(node?.network || '').toLowerCase();
  const security = String(node?.security || '').toLowerCase();
  if (protocol === 'vless' && network === 'ws') return 0;
  if (protocol === 'vless' && security === 'reality') return 1;
  if (protocol === 'hy2') return 2;
  return 3;
}

function sortAdminNodes(nodes) {
  return [...nodes].sort((a, b) => {
    const rankDiff = getAdminNodeSortRank(a) - getAdminNodeSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    const activeDiff = (b?.is_active ? 1 : 0) - (a?.is_active ? 1 : 0);
    if (activeDiff !== 0) return activeDiff;
    const regionCmp = String(a?.region || '').localeCompare(String(b?.region || ''), 'zh-CN');
    if (regionCmp !== 0) return regionCmp;
    return String(a?.name || '').localeCompare(String(b?.name || ''), 'zh-CN');
  });
}

function buildNodesOnlineSnapshot(rawNodes = db.getAllNodes()) {
  const allNodes = sortAdminNodes(rawNodes).map((n) => ({
    ...n,
    last_check_display: n.last_check ? formatDateTimeInTimeZone(n.last_check, 'Asia/Shanghai') : '-',
  }));
  const onlineAgents = buildOnlineAgentSet(agentWs.getConnectedAgents(), allNodes);
  let totalOnlineUsers = 0;
  let nodeOnlineCount = new Map();
  let nodeOnlineUsers = new Map();

  if (typeof resolveOnlineSnapshot === 'function') {
    const snap = resolveOnlineSnapshot(allNodes);
    totalOnlineUsers = snap.totalOnline;
    nodeOnlineCount = snap.nodeOnlineCount;
    nodeOnlineUsers = snap.nodeOnlineUsers;
  } else {
    const onlineCache = getOnlineCache();
    const rawNodeCounts = new Map();
    if (onlineCache.full && Array.isArray(onlineCache.full.nodes)) {
      for (const entry of onlineCache.full.nodes) {
        rawNodeCounts.set(Number(entry.nodeId), entry.count || 0);
      }
    }
    const activeUsers = new Set();
    const nodeUsersMap = onlineCache.full?.nodeUsers;
    for (const n of allNodes) {
      const id = Number(n.id);
      if (!n.is_active) {
        nodeOnlineCount.set(id, 0);
        nodeOnlineUsers.set(id, []);
        continue;
      }
      nodeOnlineCount.set(id, rawNodeCounts.get(id) || 0);
      nodeOnlineUsers.set(id, []);
      if (nodeUsersMap instanceof Map) {
        const usersOnNode = nodeUsersMap.get(id);
        if (usersOnNode) {
          for (const uid of usersOnNode) activeUsers.add(Number(uid));
        }
      }
    }
    totalOnlineUsers = nodeUsersMap instanceof Map
      ? activeUsers.size
      : Number(onlineCache?.summary?.online || 0);
  }
  return { allNodes, onlineAgents, nodeOnlineCount, nodeOnlineUsers, totalOnlineUsers };
}

function findDuplicateNodeName(name, excludeId = null) {
  const trimmedName = String(name || '').trim();
  if (!trimmedName) return null;
  const duplicate = db.getNodeByName(trimmedName);
  if (!duplicate) return null;
  if (excludeId && duplicate.id === excludeId) return null;
  return duplicate;
}

const DEPLOY_SSH_PASSWORD_KEY = 'default_ssh_password';
const DEPLOY_SOCKS5_TEMPLATES_KEY = 'deploy_socks5_templates';
const MAX_SOCKS5_TEMPLATES = 30;

function getSavedDefaultSshPassword() {
  if (process.env.DEFAULT_SSH_PASSWORD) return String(process.env.DEFAULT_SSH_PASSWORD);
  try {
    const raw = typeof db.getSetting === 'function' ? db.getSetting(DEPLOY_SSH_PASSWORD_KEY) : '';
    if (!raw) return '';
    return decrypt(raw) || '';
  } catch (err) {
    logger.debug({ err }, '读取默认 SSH 密码失败');
    return '';
  }
}

function saveDefaultSshPassword(password) {
  const pwd = String(password || '');
  if (!pwd || typeof db.setSetting !== 'function') return false;
  db.setSetting(DEPLOY_SSH_PASSWORD_KEY, encrypt(pwd));
  return true;
}

function clearDefaultSshPassword() {
  if (typeof db.setSetting !== 'function') return false;
  db.setSetting(DEPLOY_SSH_PASSWORD_KEY, '');
  return true;
}

function loadSocks5Templates() {
  try {
    const raw = typeof db.getSetting === 'function' ? db.getSetting(DEPLOY_SOCKS5_TEMPLATES_KEY) : '';
    if (!raw) return [];
    const decrypted = decrypt(raw);
    if (!decrypted) return [];
    const parsed = JSON.parse(decrypted);
    return Array.isArray(parsed) ? parsed.filter(t => t && typeof t === 'object' && t.id && t.host) : [];
  } catch (err) {
    logger.debug({ err }, '解析 Socks5 落地模板失败');
    return [];
  }
}

function saveSocks5Templates(list) {
  if (typeof db.setSetting !== 'function') return false;
  const trimmed = Array.isArray(list) ? list.slice(0, MAX_SOCKS5_TEMPLATES) : [];
  db.setSetting(DEPLOY_SOCKS5_TEMPLATES_KEY, encrypt(JSON.stringify(trimmed)));
  return true;
}

function maskSocks5Template(t) {
  return {
    id: String(t.id),
    name: String(t.name || t.host),
    host: String(t.host),
    port: parseInt(t.port, 10) || 1080,
    user: String(t.user || ''),
    hasPass: Boolean(t.pass),
  };
}

function findSocks5TemplateById(id) {
  const target = String(id || '').trim();
  if (!target) return null;
  return loadSocks5Templates().find(t => String(t.id) === target) || null;
}

function upsertSocks5Template(input = {}) {
  const host = String(input.host || '').trim();
  if (!host || !isValidHost(host)) {
    return { ok: false, error: '请输入有效的 Socks5 地址' };
  }
  const port = parseInt(input.port, 10) || 1080;
  if (port < 1 || port > 65535) {
    return { ok: false, error: '端口需在 1-65535 之间' };
  }
  const user = String(input.user || '').trim().slice(0, 128);
  const rawPass = input.pass !== undefined && input.pass !== null ? String(input.pass) : '';
  const name = String(input.name || `${host}:${port}`).trim().slice(0, 64) || `${host}:${port}`;
  const reqId = String(input.id || '').trim();

  const list = loadSocks5Templates();
  const idx = reqId
    ? list.findIndex(t => String(t.id) === reqId)
    : list.findIndex(t => String(t.name) === name && String(t.host) === host && Number(t.port) === port);

  if (idx >= 0) {
    const prev = list[idx];
    list[idx] = {
      id: prev.id,
      name,
      host,
      port,
      user,
      pass: rawPass !== '' ? rawPass : (prev.pass || ''),
    };
    saveSocks5Templates(list);
    return { ok: true, template: maskSocks5Template(list[idx]) };
  }

  if (list.length >= MAX_SOCKS5_TEMPLATES) {
    return { ok: false, error: `最多保存 ${MAX_SOCKS5_TEMPLATES} 个落地模板，请先删除不用的模板` };
  }
  const created = {
    id: 's5-' + crypto.randomBytes(6).toString('hex'),
    name,
    host,
    port,
    user,
    pass: rawPass,
  };
  list.push(created);
  saveSocks5Templates(list);
  return { ok: true, template: maskSocks5Template(created) };
}

function buildDeploySshInfo(body, userId) {
  const {
    host, ssh_port, ssh_user, ssh_password, ss_method,
    socks5_host, socks5_port, socks5_user, socks5_pass
  } = body;
  const explicitPass = String(ssh_password || '');
  return {
    host,
    ssh_port: parseInt(ssh_port) || 22,
    ssh_user: ssh_user || 'root',
    ssh_password: explicitPass || getSavedDefaultSshPassword(),
    ss_method: ss_method || 'aes-256-gcm',
    socks5_host: socks5_host || null,
    socks5_port: parseInt(socks5_port) || 1080,
    socks5_user: socks5_user || null,
    socks5_pass: socks5_pass || null,
    triggered_by: userId
  };
}

// ─── 部署预设管理（加密存储于 settings 表，绝不向前端回传明文密码）───
router.get('/nodes/deploy-presets', (_req, res) => {
  const hasSavedPassword = Boolean(getSavedDefaultSshPassword());
  const source = process.env.DEFAULT_SSH_PASSWORD ? 'env' : (hasSavedPassword ? 'db' : 'none');
  const socks5Templates = loadSocks5Templates().map(maskSocks5Template);
  res.json({ ok: true, hasDefaultSshPassword: hasSavedPassword, passwordSource: source, socks5Templates });
});

router.post('/nodes/deploy-presets/ssh-password', (req, res) => {
  if (req.body?.clear) {
    clearDefaultSshPassword();
    db.addAuditLog(req.user.id, 'deploy_ssh_password_clear', '清除已保存的默认 SSH 密码', req.clientIp || req.ip);
    const hasEnv = Boolean(process.env.DEFAULT_SSH_PASSWORD);
    return res.json({ ok: true, hasDefaultSshPassword: hasEnv, passwordSource: hasEnv ? 'env' : 'none' });
  }
  const password = String(req.body?.password || '');
  if (!password) {
    return res.status(400).json({ ok: false, error: '请输入要保存的 SSH 密码' });
  }
  if (password.length > 256) {
    return res.status(400).json({ ok: false, error: '密码长度超出限制' });
  }
  saveDefaultSshPassword(password);
  db.addAuditLog(req.user.id, 'deploy_ssh_password_save', '更新默认 SSH 密码（已加密保存）', req.clientIp || req.ip);
  return res.json({ ok: true, hasDefaultSshPassword: true, passwordSource: process.env.DEFAULT_SSH_PASSWORD ? 'env' : 'db' });
});

router.post('/nodes/deploy-presets/socks5', (req, res) => {
  const result = upsertSocks5Template({
    id: req.body?.id,
    name: req.body?.name,
    host: req.body?.host,
    port: req.body?.port,
    user: req.body?.user,
    pass: req.body?.pass,
  });
  if (!result.ok) {
    return res.status(400).json(result);
  }
  db.addAuditLog(req.user.id, 'deploy_socks5_tpl_save', `保存 Socks5 落地模板: ${result.template.name} (${result.template.host}:${result.template.port})`, req.clientIp || req.ip);
  return res.json({ ok: true, template: result.template, socks5Templates: loadSocks5Templates().map(maskSocks5Template) });
});

router.delete('/nodes/deploy-presets/socks5/:id', (req, res) => {
  const targetId = String(req.params.id || '').trim();
  const list = loadSocks5Templates();
  const removed = list.find(t => String(t.id) === targetId);
  if (!removed) {
    return res.status(404).json({ ok: false, error: '模板不存在' });
  }
  saveSocks5Templates(list.filter(t => String(t.id) !== targetId));
  db.addAuditLog(req.user.id, 'deploy_socks5_tpl_delete', `删除 Socks5 落地模板: ${removed.name || removed.host}`, req.clientIp || req.ip);
  return res.json({ ok: true, socks5Templates: loadSocks5Templates().map(maskSocks5Template) });
});

function resolveProtocolOutbound(protoCfg, sharedSocks) {
  const mode = String(protoCfg?.outbound_mode || 'direct').toLowerCase();
  if (mode === 'shared' && sharedSocks?.socks5_host) {
    return {
      socks5_host: sharedSocks.socks5_host,
      socks5_port: parseInt(sharedSocks.socks5_port, 10) || 1080,
      socks5_user: sharedSocks.socks5_user || null,
      socks5_pass: sharedSocks.socks5_pass || null,
    };
  }
  if (mode === 'custom') {
    const h = String(protoCfg?.socks5_host || '').trim();
    if (h) {
      return {
        socks5_host: h,
        socks5_port: parseInt(protoCfg?.socks5_port, 10) || 1080,
        socks5_user: String(protoCfg?.socks5_user || '').trim() || null,
        socks5_pass: String(protoCfg?.socks5_pass || '') || null,
      };
    }
  }
  return { socks5_host: null, socks5_port: 1080, socks5_user: null, socks5_pass: null };
}

function getExistingProtoKey(node) {
  if (!node) return '';
  if (node.protocol === 'hy2') return 'hy2';
  if (node.protocol === 'ss') return 'ss';
  if (node.protocol === 'vless' && node.network === 'ws') return 'ws';
  if (node.protocol === 'vless') return 'reality';
  return node.protocol || '';
}

// 统一部署入口
router.post('/nodes/deploy-smart', (req, res) => {
  const { host, enable_vless, enable_ss, enable_hy2, protocols_json } = req.body;
  if (!host) return res.redirect('/admin#nodes');
  if (!isValidHost(host)) return res.redirect('/admin?msg=invalid_host#nodes');

  const trimmedHost = host.trim();
  const baseSshInfo = buildDeploySshInfo(req.body, req.user.id);
  if (!baseSshInfo.ssh_password) {
    return res.redirect('/admin?msg=missing_ssh_password#nodes');
  }
  if (req.body.save_ssh_password === 'on' && String(req.body.ssh_password || '').trim()) {
    saveDefaultSshPassword(req.body.ssh_password);
    db.addAuditLog(req.user.id, 'deploy_ssh_password_save', '部署时保存默认 SSH 密码（已加密）', req.clientIp || req.ip);
  }
  const allNodes = db.getAllNodes();

  // 新版多协议结构化部署：支持 VLESS Reality / VLESS+WS (CDN) / Hy2 / SS 任意组合 + 每协议独立落地 IP
  if (protocols_json) {
    let parsed;
    try {
      parsed = typeof protocols_json === 'string' ? JSON.parse(protocols_json) : protocols_json;
    } catch (_) {
      return res.redirect('/admin?msg=invalid_host#nodes');
    }

    const sharedTpl = findSocks5TemplateById(req.body.shared_socks5_template_id);
    const rawSharedHost = String(req.body.socks5_host || '').trim();
    const rawSharedPort = parseInt(req.body.socks5_port, 10) || 0;
    const rawSharedUser = String(req.body.socks5_user || '').trim();
    const rawSharedPass = String(req.body.socks5_pass || '');
    const sharedSocks = {
      socks5_host: rawSharedHost || (sharedTpl ? sharedTpl.host : null),
      socks5_port: rawSharedPort || (sharedTpl ? (parseInt(sharedTpl.port, 10) || 1080) : 1080),
      socks5_user: rawSharedUser || (sharedTpl ? (sharedTpl.user || null) : null),
      socks5_pass: rawSharedPass !== '' ? rawSharedPass : (sharedTpl ? (sharedTpl.pass || null) : null),
    };
    if (req.body.save_socks5_template === 'on' && sharedSocks.socks5_host) {
      upsertSocks5Template({
        id: req.body.shared_socks5_template_id || '',
        name: req.body.socks5_template_name || '',
        host: sharedSocks.socks5_host,
        port: sharedSocks.socks5_port,
        user: sharedSocks.socks5_user || '',
        pass: sharedSocks.socks5_pass || '',
      });
    }

    const realityRaw = parsed?.reality || {};
    const wsRaw = parsed?.ws || {};
    const hy2Raw = parsed?.hy2 || {};
    const ssRaw = parsed?.ss || {};

    const specs = {
      reality: {
        enabled: Boolean(realityRaw.enabled),
        port: parseInt(realityRaw.port, 10) || null,
        ...resolveProtocolOutbound(realityRaw, sharedSocks),
      },
      ws: {
        enabled: Boolean(wsRaw.enabled),
        domain: String(wsRaw.domain || '').trim(),
        ws_path: String(wsRaw.ws_path || '').trim(),
        port: parseInt(wsRaw.port, 10) || null,
        ...resolveProtocolOutbound(wsRaw, sharedSocks),
      },
      hy2: {
        enabled: Boolean(hy2Raw.enabled),
        port: parseInt(hy2Raw.port, 10) || null,
        hy2_up_mbps: parseInt(hy2Raw.hy2_up_mbps, 10) || 100,
        hy2_down_mbps: parseInt(hy2Raw.hy2_down_mbps, 10) || 100,
        ...resolveProtocolOutbound(hy2Raw, sharedSocks),
      },
      ss: {
        enabled: Boolean(ssRaw.enabled),
        ss_method: String(ssRaw.ss_method || req.body.ss_method || 'aes-256-gcm').trim() || 'aes-256-gcm',
        ...resolveProtocolOutbound(ssRaw, sharedSocks),
      },
    };

    const selectedKeys = ['reality', 'ws', 'hy2', 'ss'].filter(k => specs[k].enabled);
    if (selectedKeys.length === 0) return res.redirect('/admin#nodes');

    if (specs.ws.enabled) {
      const d = specs.ws.domain;
      if (!d || !isValidHost(d) || /^\d{1,3}(\.\d{1,3}){3}$/.test(d)) {
        return res.redirect('/admin?msg=invalid_ws_domain#nodes');
      }
    }

    // 仅拦截同机已存在的相同协议（允许给已有服务器补装缺失协议）
    const existingKeys = new Set(
      allNodes
        .filter(n => !n.is_manual && (n.ssh_host === trimmedHost || n.host === trimmedHost))
        .map(getExistingProtoKey)
    );
    const dupKey = selectedKeys.find(k => existingKeys.has(k));
    if (dupKey) {
      db.addAuditLog(req.user.id, 'node_deploy_dup', `重复协议: ${trimmedHost} (${dupKey})`, req.clientIp || req.ip);
      return res.redirect('/admin?msg=dup#nodes');
    }

    const tasks = [];
    if (specs.hy2.enabled) {
      const hy2SshInfo = {
        ...baseSshInfo,
        socks5_host: specs.hy2.socks5_host,
        socks5_port: specs.hy2.socks5_port,
        socks5_user: specs.hy2.socks5_user,
        socks5_pass: specs.hy2.socks5_pass,
        hy2_up_mbps: specs.hy2.hy2_up_mbps,
        hy2_down_mbps: specs.hy2.hy2_down_mbps,
      };
      const outLabel = hy2SshInfo.socks5_host ? `落地→${hy2SshInfo.socks5_host}` : '直连';
      db.addAuditLog(req.user.id, 'node_deploy_hy2_start', `开始Hy2部署: ${trimmedHost} (${outLabel})`, req.clientIp || req.ip);
      tasks.push({ label: '[Hy2部署异常]', run: () => deployService.deployHy2Node(hy2SshInfo, db) });
    }

    if (specs.reality.enabled || specs.ws.enabled || specs.ss.enabled) {
      const desc = ['reality', 'ws', 'ss']
        .filter(k => specs[k].enabled)
        .map(k => `${k}(${specs[k].socks5_host ? '落地→' + specs[k].socks5_host : '直连'})`)
        .join(' + ');
      db.addAuditLog(req.user.id, 'node_deploy_stack_start', `开始Xray组合部署: ${trimmedHost} [${desc}]`, req.clientIp || req.ip);
      tasks.push({ label: '[Xray组合部署异常]', run: () => deployService.deployXrayStack(baseSshInfo, specs, db) });
    }

    (async () => {
      for (const task of tasks) {
        try {
          await task.run();
        } catch (err) {
          logger.error(task.label, err);
        }
      }
    })();

    return res.redirect('/admin?msg=deploying#nodes');
  }

  // 兼容旧版扁平表单提交
  const existing = allNodes.find(n => n.ssh_host === trimmedHost || n.host === trimmedHost);
  if (existing) {
    db.addAuditLog(req.user.id, 'node_deploy_dup', `重复 IP: ${host} (已有节点: ${existing.name})`, req.clientIp || req.ip);
    return res.redirect('/admin?msg=dup#nodes');
  }

  const vless = enable_vless === 'on';
  const ss = enable_ss === 'on';
  const hy2 = enable_hy2 === 'on';
  if (!vless && !ss && !hy2) return res.redirect('/admin#nodes');

  // 同机多协议按顺序依次异步执行，避免并发 SSH 抢 apt-get 锁及重复安装/覆盖 Agent
  const tasks = [];
  if (hy2) {
    db.addAuditLog(req.user.id, 'node_deploy_hy2_start', `开始Hy2部署: ${host}`, req.clientIp || req.ip);
    tasks.push({ label: '[Hy2部署异常]', run: () => deployService.deployHy2Node(baseSshInfo, db) });
  }
  if (vless && ss) {
    db.addAuditLog(req.user.id, 'node_deploy_dual_start', `开始双协议部署: ${host}`, req.clientIp || req.ip);
    tasks.push({ label: '[双协议部署异常]', run: () => deployService.deployDualNode(baseSshInfo, db) });
  } else if (vless) {
    db.addAuditLog(req.user.id, 'node_deploy_start', `开始VLESS部署: ${host}`, req.clientIp || req.ip);
    tasks.push({ label: '[部署异常]', run: () => deployService.deployNode(baseSshInfo, db) });
  } else if (ss) {
    db.addAuditLog(req.user.id, 'node_deploy_ss_start', `开始SS部署: ${host}`, req.clientIp || req.ip);
    tasks.push({ label: '[SS部署异常]', run: () => deployService.deploySsNode(baseSshInfo, db) });
  }

  (async () => {
    for (const task of tasks) {
      try {
        await task.run();
      } catch (err) {
        logger.error(task.label, err);
      }
    }
  })();

  res.redirect('/admin?msg=deploying#nodes');
});

router.post('/nodes/deploy-dual', (req, res) => {
  const { host } = req.body;
  if (!host) return res.redirect('/admin#nodes');
  if (!isValidHost(host)) return res.redirect('/admin?msg=invalid_host#nodes');

  const existing = db.getAllNodes().find(n => n.ssh_host === host.trim() || n.host === host.trim());
  if (existing) {
    db.addAuditLog(req.user.id, 'node_deploy_dup', `重复 IP: ${host} (已有节点: ${existing.name})`, req.clientIp || req.ip);
    return res.redirect('/admin?msg=dup#nodes');
  }

  const baseSshInfo = buildDeploySshInfo(req.body, req.user.id);
  if (!baseSshInfo.ssh_password) {
    return res.redirect('/admin?msg=missing_ssh_password#nodes');
  }
  db.addAuditLog(req.user.id, 'node_deploy_dual_start', `开始双协议部署: ${host}`, req.clientIp || req.ip);

  deployService.deployDualNode(baseSshInfo, db)
    .catch(err => logger.error('[双协议部署异常]', err));

  res.redirect('/admin?msg=deploying#nodes');
});

router.post('/nodes/deploy-ss', (req, res) => {
  const { host } = req.body;
  if (!host) return res.redirect('/admin#nodes');
  if (!isValidHost(host)) return res.redirect('/admin?msg=invalid_host#nodes');

  const existing = db.getAllNodes().find(n => n.ssh_host === host.trim() || n.host === host.trim());
  if (existing) {
    db.addAuditLog(req.user.id, 'node_deploy_dup', `重复 IP: ${host} (已有节点: ${existing.name})`, req.clientIp || req.ip);
    return res.redirect('/admin?msg=dup#nodes');
  }

  const baseSshInfo = buildDeploySshInfo(req.body, req.user.id);
  if (!baseSshInfo.ssh_password) {
    return res.redirect('/admin?msg=missing_ssh_password#nodes');
  }
  db.addAuditLog(req.user.id, 'node_deploy_ss_start', `开始SS部署: ${host}`, req.clientIp || req.ip);

  deployService.deploySsNode(baseSshInfo, db)
    .catch(err => logger.error('[SS部署异常]', err));

  res.redirect('/admin?msg=deploying#nodes');
});

router.post('/nodes/deploy', (req, res) => {
  const { host, socks5_host } = req.body;
  if (!host) return res.redirect('/admin#nodes');
  if (!isValidHost(host)) return res.redirect('/admin?msg=invalid_host#nodes');

  const existing = db.getAllNodes().find(n => n.ssh_host === host.trim() || n.host === host.trim());
  if (existing) {
    db.addAuditLog(req.user.id, 'node_deploy_dup', `重复 IP: ${host} (已有节点: ${existing.name})`, req.clientIp || req.ip);
    return res.redirect('/admin?msg=dup#nodes');
  }

  const baseSshInfo = buildDeploySshInfo(req.body, req.user.id);
  if (!baseSshInfo.ssh_password) {
    return res.redirect('/admin?msg=missing_ssh_password#nodes');
  }
  db.addAuditLog(req.user.id, 'node_deploy_start', `开始部署: ${host}${socks5_host ? ' (socks5→' + socks5_host + ')' : ''}`, req.clientIp || req.ip);

  deployService.deployNode(baseSshInfo, db)
    .catch(err => logger.error('[部署异常]', err));

  res.redirect('/admin?msg=deploying#nodes');
});

router.get('/nodes/online-status', (_req, res) => {
  const { allNodes, onlineAgents, nodeOnlineCount, nodeOnlineUsers, totalOnlineUsers } = buildNodesOnlineSnapshot();
  const nodes = {};
  let deadCount = 0;
  for (const n of allNodes) {
    const id = Number(n.id);
    if (isDeadUnknownNode(n)) deadCount++;
    nodes[id] = {
      online: nodeOnlineCount.get(id) || 0,
      users: (nodeOnlineUsers && nodeOnlineUsers.get(id)) || [],
      isActive: !!n.is_active,
      remark: n.remark || '',
      agentOnline: onlineAgents.has(n.id),
      lastCheck: n.last_check_display || '-',
    };
  }
  res.json({ ok: true, totalOnline: totalOnlineUsers, totalNodes: allNodes.length, deadCount, nodes });
});

router.get('/nodes/cleanup-dead/status', (_req, res) => {
  res.json({ ok: true, status: nodeCleanup.getStatus() });
});

router.post('/nodes/cleanup-dead', (req, res) => {
  const result = nodeCleanup.startCleanup({
    userId: req.user?.id || null,
    clientIp: req.clientIp || req.ip || '',
  });
  res.json(result);
});

router.post('/nodes/:id/delete', (req, res) => {
  const id = parseIntId(req.params.id);
  if (!id) return res.status(400).json({ ok: false, error: '参数错误' });
  const node = db.getNodeById(id);
  if (!node) {
    return wantsJson(req)
      ? res.status(404).json({ ok: false, error: '节点不存在' })
      : res.redirect('/admin#nodes');
  }

  const sshHost = node.ssh_host || node.host;
  const remainingPeers = db.getAllNodes().filter(n => n.id !== node.id && (n.ssh_host || n.host) === sshHost);
  const hasRemainingPeers = remainingPeers.length > 0;
  const isHy2 = node.protocol === 'hy2';
  const hasRemainingSameFamily = remainingPeers.some(n => (n.protocol === 'hy2') === isHy2);
  const targetService = isHy2 ? 'hysteria-server' : 'xray';
  const stopServiceCmd = hasRemainingSameFamily ? null : `systemctl stop ${targetService}`;
  const stopSshCmd = !hasRemainingPeers
    ? 'systemctl stop xray; systemctl disable xray; systemctl stop hysteria-server; systemctl disable hysteria-server; systemctl stop vless-agent; systemctl disable vless-agent'
    : (stopServiceCmd ? `${stopServiceCmd}; systemctl disable ${targetService}` : null);

  const agentOnline = agentWs.isAgentOnline(node.id);
  if (agentOnline && stopServiceCmd) {
    agentWs.sendCommand(node.id, { type: 'exec', command: stopServiceCmd }).catch(err => {
      logger.warn(`[删除节点] Agent 停止服务失败: ${err.message}`);
    });
  }

  try {
    db.deleteNode(node.id);
    try { require('../../services/health').cleanupNodeState(node.id); } catch (_) { /* 忽略 */ }
    db.addAuditLog(req.user.id, 'node_delete', `删除节点: ${node.name}`, req.clientIp || req.ip);
  } catch (err) {
    logger.error({ err, nodeId: node.id }, '[删除节点] 数据库删除节点失败');
    return res.status(500).json({ error: '删除节点失败，请稍后重试' });
  }

  if (!agentOnline && stopSshCmd && (node.ssh_password || node.ssh_key_path)) {
    (async () => {
      const { NodeSSH } = require('node-ssh');
      const ssh = new NodeSSH();
      try {
        const sshPromise = (async () => {
          const connectOpts = {
            host: sshHost, port: node.ssh_port || 22,
            username: node.ssh_user || 'root', readyTimeout: 3000
          };
          if (node.ssh_key_path) connectOpts.privateKeyPath = node.ssh_key_path;
          else connectOpts.password = node.ssh_password;
          await ssh.connect(connectOpts);
          await ssh.execCommand(stopSshCmd, { execOptions: { timeout: 3000 } });
        })();

        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('SSH 连接超时')), 3000)
        );

        await Promise.race([sshPromise, timeoutPromise]);
      } catch (err) {
        logger.error(`[删除节点] 停止远端服务失败: ${err.message}`);
      } finally {
        try { ssh.dispose(); } catch (_) { /* 忽略 */ }
      }
    })();
  }

  if (wantsJson(req)) {
    return res.json({ ok: true, id: node.id, name: node.name });
  }
  res.redirect('/admin#nodes');
});

function sendUpdateError(req, res, status, errorMsg, redirectUrl) {
  if (wantsJson(req) || !redirectUrl) {
    return res.status(status).json({ ok: false, error: errorMsg });
  }
  return res.redirect(redirectUrl);
}

function updateNodeBasicInfo(req, res) {
  const { host, name } = req.body;
  const id = parseIntId(req.params.id);
  if (!id) return sendUpdateError(req, res, 400, '参数错误');

  const trimmedHost = String(host || '').trim();
  const trimmedName = String(name || '').trim();
  if (!trimmedHost || !isValidHost(trimmedHost)) {
    return sendUpdateError(req, res, 400, '连接地址格式非法（需为有效域名或 IP）');
  }
  if (!trimmedName) {
    return sendUpdateError(req, res, 400, '节点名称不能为空');
  }
  const duplicate = findDuplicateNodeName(trimmedName, id);
  if (duplicate) {
    db.addAuditLog(req.user.id, 'node_update_name_dup', `重复节点名称: ${trimmedName} (节点#${duplicate.id})`, req.clientIp || req.ip);
    return sendUpdateError(req, res, 400, '节点名称已存在', '/admin?msg=dup_name#nodes');
  }

  const node = db.getNodeById(id);
  if (!node) {
    return sendUpdateError(req, res, 404, '节点不存在');
  }

  const oldHost = node.host;
  const oldSshHost = node.ssh_host;
  const oldName = node.name;
  const hasExplicitSshHost = req.body.ssh_host !== undefined;
  const rawSshHost = String(req.body.ssh_host || '').trim();
  if (!node.is_manual && hasExplicitSshHost && rawSshHost && !isValidHost(rawSshHost)) {
    return sendUpdateError(req, res, 400, 'SSH 管理地址格式非法');
  }

  const baseUpdates = { name: trimmedName, host: trimmedHost };
  let nextSshHost = oldSshHost;
  if (!node.is_manual) {
    if (hasExplicitSshHost) {
      nextSshHost = rawSshHost || oldSshHost || trimmedHost;
      baseUpdates.ssh_host = nextSshHost;
    } else if (!oldSshHost || oldSshHost === oldHost) {
      // 兼容旧请求（未传 ssh_host 时仅当原 ssh_host 与 host 一致才跟随更新）
      nextSshHost = trimmedHost;
      baseUpdates.ssh_host = nextSshHost;
    }
  }
  db.updateNode(node.id, baseUpdates);

  const rate = parseFloat(req.body.traffic_rate);
  if (!isNaN(rate) && rate >= 0) db.updateNode(node.id, { traffic_rate: rate });
  // 反代型(手动)节点:跳过证书验证开关与 SNI 伪装域名
  if (node.is_manual) {
    const manualUpdates = { allow_insecure: req.body.allow_insecure ? 1 : 0 };
    if (req.body.sni !== undefined) manualUpdates.sni = String(req.body.sni || '').trim();
    db.updateNode(node.id, manualUpdates);
  }
  db.addAuditLog(req.user.id, 'node_update_basic', `节点更新: ${oldName}(${oldHost}) → ${trimmedName}(${trimmedHost})`, req.clientIp || req.ip);

  // 同步同机 peer 节点的 ssh_host（仅当非手动节点且 ssh_host 发生变化时同步）
  if (!node.is_manual && nextSshHost && nextSshHost !== oldSshHost) {
    const allNodes = db.getAllNodes();
    const peerNodes = allNodes.filter(n => n.id !== node.id && !n.is_manual && (n.ssh_host === oldSshHost || n.ssh_host === oldHost));
    for (const peer of peerNodes) {
      const updates = { ssh_host: nextSshHost };
      // 非 IPv6 节点的 host 若原本与旧 host 一致则一并更新
      if (peer.ip_version !== 6 && peer.host === oldHost) {
        updates.host = trimmedHost;
      }
      db.updateNode(peer.id, updates);
      db.addAuditLog(req.user.id, 'node_update_basic', `同机节点同步: ${peer.name} ssh_host → ${nextSshHost}`, req.clientIp || req.ip);
    }
  }

  const updatedNode = db.getNodeById(id);
  if (updatedNode && updatedNode.is_active && typeof emitSyncNode === 'function') {
    emitSyncNode(updatedNode);
  }

  if (wantsJson(req)) {
    return res.json({
      ok: true,
      node: updatedNode ? {
        id: updatedNode.id,
        name: updatedNode.name,
        host: updatedNode.host,
        ssh_host: updatedNode.ssh_host || '',
        traffic_rate: updatedNode.traffic_rate ?? 1,
        traffic_cap: updatedNode.traffic_cap || 0,
        is_manual: updatedNode.is_manual ? 1 : 0,
        sni: updatedNode.sni || '',
        allow_insecure: updatedNode.allow_insecure ? 1 : 0,
      } : null,
    });
  }
  res.redirect('/admin#nodes');
}

router.post('/nodes/:id/update-basic', updateNodeBasicInfo);

router.get('/nodes/:id/info', (req, res) => {
  const id = parseIntId(req.params.id);
  if (!id) return res.status(400).json({ error: '参数错误' });
  const node = db.getNodeById(id);
  if (!node) return res.status(404).json({ error: '节点不存在' });
  res.json({
    traffic_cap: node.traffic_cap || 0,
    traffic_rate: node.traffic_rate ?? 1,
    node_id: node.id,
    ssh_host: node.ssh_host || node.host || '',
    is_manual: node.is_manual ? 1 : 0,
    agent_token: node.agent_token || '',
    sni: node.sni || '',
    ws_path: node.ws_path || '',
    allow_insecure: node.allow_insecure ? 1 : 0,
  });
});

router.post('/nodes/:id/traffic-cap', (req, res) => {
  const id = parseIntId(req.params.id);
  if (!id) return res.status(400).json({ error: '参数错误' });
  // 节点流量上限上限：10000 TB（10 PB），防止数值溢出
  const MAX_NODE_TRAFFIC_TB = 10000;
  let capTb = parseFloat(req.body.cap_tb || 0);
  if (!Number.isFinite(capTb) || capTb < 0) capTb = 0;
  if (capTb > MAX_NODE_TRAFFIC_TB) capTb = MAX_NODE_TRAFFIC_TB;
  const cap = Math.round(capTb * 1099511627776);
  db.updateNode(id, { traffic_cap: cap });
  // 同机节点同步
  const node = db.getNodeById(id);
  if (node) {
    const sshHost = node.ssh_host || node.host;
    db.getAllNodes().filter(n => n.id !== id && (n.ssh_host || n.host) === sshHost).forEach(n => db.updateNode(n.id, { traffic_cap: cap }));
  }
  db.addAuditLog(req.user.id, 'node_traffic_cap', `设置流量上限: ${node?.name} → ${req.body.cap_tb || 0} TB`, req.clientIp || req.ip);
  res.json({ ok: true });
});

router.post('/nodes/:id/update-level', (req, res) => {
  const id = parseIntId(req.params.id);
  if (!id) return res.status(400).json({ error: '参数错误' });
  const node = db.getNodeById(id);
  const level = parseInt(req.body.level) || 0;
  if (node) {
    db.updateNode(node.id, { min_level: Math.max(0, Math.min(3, level)) });
    db.addAuditLog(req.user.id, 'node_update_level', `${node.name} 等级: Lv.${level}`, req.clientIp || req.ip);
    emitSyncNode(db.getNodeById(id));
  }
  res.json({ ok: true });
});

router.post('/nodes/:id/restart-xray', asyncHandler(async (req, res) => {
  const id = parseIntId(req.params.id);
  if (!id) return res.status(400).json({ error: '参数错误' });
  const node = db.getNodeById(id);
  if (!node) return res.status(404).json({ error: '节点不存在' });
  if (!agentWs.isAgentOnline(node.id)) {
    return res.json({ success: false, error: 'Agent 不在线' });
  }
  const cmdType = node.protocol === 'hy2' ? 'restart_hysteria' : 'restart_xray';
  const serviceName = node.protocol === 'hy2' ? 'Hysteria' : 'Xray';
  const result = await agentWs.sendCommand(node.id, { type: cmdType });
  db.addAuditLog(req.user.id, 'restart_xray', `重启 ${serviceName}: ${node.name}`, req.clientIp || req.ip);
  res.json(result);
}));

router.buildNodesOnlineSnapshot = buildNodesOnlineSnapshot;
module.exports = router;
