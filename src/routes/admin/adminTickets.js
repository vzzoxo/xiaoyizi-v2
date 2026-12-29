const express = require('express');
const db = require('../../services/database');
const { notify } = require('../../services/notify');

const router = express.Router();

router.get('/tickets/summary', (req, res) => {
  res.json({ ok: true, summary: db.getAdminTicketSummary() });
});

router.get('/tickets', (req, res) => {
  const { status = 'all', category = 'all', search = '', page = 1 } = req.query;
  const result = db.listAdminTickets({
    status,
    category,
    search,
    page: parseInt(page, 10) || 1,
    pageSize: 20,
  });
  res.json({
    ok: true,
    ...result,
    categories: db.getTicketCategories(),
  });
});

router.get('/tickets/:id', (req, res) => {
  const ticketId = parseInt(req.params.id, 10);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    return res.status(400).json({ ok: false, error: '无效工单编号' });
  }
  const detail = db.getAdminTicketDetail(ticketId);
  if (!detail) {
    return res.status(404).json({ ok: false, error: '工单不存在' });
  }
  res.json({
    ok: true,
    ticket: detail.ticket,
    messages: detail.messages,
    summary: db.getAdminTicketSummary(),
  });
});

router.post('/tickets/:id/reply', (req, res) => {
  const ticketId = parseInt(req.params.id, 10);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    return res.status(400).json({ ok: false, error: '无效工单编号' });
  }
  const content = String(req.body?.content || '').trim();
  const closeAfter = Boolean(req.body?.closeAfter);
  const adminName = req.user?.name || req.user?.username || '管理员';

  const result = db.replyTicketByAdmin({
    ticketId,
    adminId: req.user?.id || null,
    adminName,
    content,
    closeAfter,
  });
  if (!result.ok) {
    return res.status(result.status || 400).json(result);
  }

  try {
    db.addAuditLog(req.user?.id || null, 'ticket_reply', `回复工单 ${result.ticket.ticket_no}${closeAfter ? ' 并关闭' : ''}`);
  } catch (_) {}

  const targetUser = db.getUserById(result.ticket.user_id);
  if (targetUser && targetUser.telegram_id) {
    void notify.ticketAdminReply(targetUser, result.ticket, content).catch(() => {});
  }

  res.json({
    ok: true,
    ticket: result.ticket,
    messages: result.messages,
    summary: db.getAdminTicketSummary(),
  });
});

router.post('/tickets/:id/close', (req, res) => {
  const ticketId = parseInt(req.params.id, 10);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    return res.status(400).json({ ok: false, error: '无效工单编号' });
  }
  const result = db.closeTicketByAdmin(ticketId);
  if (!result.ok) {
    return res.status(result.status || 400).json(result);
  }
  try {
    db.addAuditLog(req.user?.id || null, 'ticket_close', `关闭工单 ${result.ticket.ticket_no}`);
  } catch (_) {}
  res.json({
    ok: true,
    ticket: result.ticket,
    summary: db.getAdminTicketSummary(),
  });
});

module.exports = router;
