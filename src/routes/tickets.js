const express = require('express');
const db = require('../services/database');
const { requireAuth } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { getGroup } = require('../utils/userGroup');
const { formatBytes } = require('../utils/formatBytes');
const { notify } = require('../services/notify');

const router = express.Router();

function buildDiagnosticSnapshot(user) {
  const group = getGroup(user.trust_level);
  const limit = Number(user.traffic_limit || 0);
  const traffic = (typeof db.getUserTraffic === 'function' ? db.getUserTraffic(user.id) : null) || {};
  const used = Number(traffic.total_up || 0) + Number(traffic.total_down || 0);
  const freeBytes = Number(traffic.free_bytes || 0);
  const billed = Math.max(0, used - freeBytes);
  const remaining = limit === -1 ? -1 : Math.max(0, limit - billed);

  let lastSubUa = '';
  try {
    if (typeof db.getDb === 'function') {
      const row = db.getDb().prepare('SELECT ua FROM sub_access_log WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(user.id);
      lastSubUa = String(row?.ua || '').slice(0, 100);
    }
  } catch (_) {}

  return {
    groupName: group?.name || '默认用户组',
    remainingText: limit === -1 ? '无限流量' : formatBytes(remaining),
    usedText: formatBytes(billed),
    limitText: limit === -1 ? '无限流量' : formatBytes(limit),
    isFrozen: Boolean(user.is_frozen),
    freezeReason: String(user.freeze_reason || ''),
    tgBound: Boolean(user.telegram_id),
    lastSubUa,
  };
}

const { canUserAccessNode } = require('../utils/routeHelpers');

router.get('/tickets', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id) || req.user;
  const isAdmin = !!user.is_admin;
  const nodes = (typeof db.getAllNodes === 'function' ? db.getAllNodes() : [])
    .filter((n) => n && n.is_active && (isAdmin || canUserAccessNode(user, n)))
    .map((n) => ({ id: n.id, name: n.name, region: n.region || '' }));
  res.render('tickets', {
    user,
    userGroup: getGroup(user.trust_level),
    nodes,
    categories: db.getTicketCategories(),
    nonce: res.locals.nonce || '',
  });
});

router.get('/api/tickets', requireAuth, (req, res) => {
  const tickets = db.listTicketsByUser(req.user.id);
  const summary = db.getTicketSummaryByUser(req.user.id);
  res.json({
    ok: true,
    tickets,
    summary,
    categories: db.getTicketCategories(),
  });
});

router.get('/api/tickets/:id', requireAuth, (req, res) => {
  const ticketId = parseInt(req.params.id, 10);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    return res.status(400).json({ ok: false, error: '无效工单编号' });
  }
  const detail = db.getTicketDetailForUser(ticketId, req.user.id);
  if (!detail) {
    return res.status(404).json({ ok: false, error: '工单不存在' });
  }
  res.json({ ok: true, ticket: detail.ticket, messages: detail.messages });
});

router.post('/api/tickets', requireAuth, csrfProtection, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });

  const { category, title, content, nodeId, clientApp, selfChecked } = req.body || {};
  if (!selfChecked) {
    return res.status(400).json({ ok: false, error: '请先勾选确认已完成常见问题排查' });
  }

  let resolvedNodeId = null;
  let resolvedNodeName = '';
  const parsedNodeId = parseInt(nodeId, 10);
  if (Number.isInteger(parsedNodeId) && parsedNodeId > 0 && typeof db.getAllNodes === 'function') {
    const matched = (db.getAllNodes() || []).find((n) => n && n.id === parsedNodeId && n.is_active && (user.is_admin || canUserAccessNode(user, n)));
    if (matched) {
      resolvedNodeId = matched.id;
      resolvedNodeName = matched.name || '';
    }
  }

  const diagnosticSnapshot = buildDiagnosticSnapshot(user);
  const result = db.createTicketForUser({
    userId: user.id,
    senderName: user.name || user.username,
    category,
    title,
    content,
    nodeId: resolvedNodeId,
    nodeName: resolvedNodeName,
    clientApp,
    diagnosticSnapshot,
  });

  if (!result.ok) {
    return res.status(result.status || 400).json(result);
  }

  void notify.ticketCreated(result.ticket, user, String(content || '').trim()).catch(() => {});
  res.json({ ok: true, ticket: result.ticket, messages: result.messages });
});

router.post('/api/tickets/:id/reply', requireAuth, csrfProtection, (req, res) => {
  const ticketId = parseInt(req.params.id, 10);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    return res.status(400).json({ ok: false, error: '无效工单编号' });
  }
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });

  const content = String(req.body?.content || '').trim();
  const result = db.replyTicketByUser({
    ticketId,
    userId: user.id,
    senderName: user.name || user.username,
    content,
  });
  if (!result.ok) {
    return res.status(result.status || 400).json(result);
  }

  void notify.ticketUserReply(result.ticket, user, content).catch(() => {});
  res.json({ ok: true, ticket: result.ticket, messages: result.messages });
});

router.post('/api/tickets/:id/close', requireAuth, csrfProtection, (req, res) => {
  const ticketId = parseInt(req.params.id, 10);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    return res.status(400).json({ ok: false, error: '无效工单编号' });
  }
  const result = db.closeTicketByUser({ ticketId, userId: req.user.id });
  if (!result.ok) {
    return res.status(result.status || 400).json(result);
  }
  res.json({ ok: true, ticket: result.ticket });
});

module.exports = router;
