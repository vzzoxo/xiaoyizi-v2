const crypto = require('crypto');
const { toSqlUtc, dateKeyInTimeZone, parseDateInput, getShanghaiDayWindowUtc } = require('../../utils/time');

const TICKET_CATEGORIES = {
  node: {
    key: 'node',
    label: '节点连接',
    needsNodeInfo: true,
    selfCheckTips: [
      '请先在「探针」或面板节点列表确认目标节点当前为在线状态',
      '请确认本地设备系统时间已启用自动校时（误差需在 30 秒内）',
      '请确认当前账号未冻结且剩余可用流量大于 0',
    ],
  },
  subscription: {
    key: 'subscription',
    label: '订阅导入',
    needsNodeInfo: true,
    selfCheckTips: [
      '请确认订阅链接完整复制，未包含多余空格或换行',
      '如提示客户端不支持或拉取失败，请先尝试更新客户端到最新版并重新导入',
      '同一订阅请勿在 24 小时内使用过多不同客户端/浏览器频繁打开',
    ],
  },
  account: {
    key: 'account',
    label: '账号与TG',
    needsNodeInfo: false,
    selfCheckTips: [
      '如需自助换绑 Telegram，可直接在当前设置页点击「解绑并换绑」（每 7 天 1 次）',
      '使用第三方登录的账号无需设置密码；邮箱注册用户可通过登录页「忘记密码」重置',
      '若提示绑定异常，请先向机器人发送 /start 后再试',
    ],
  },
  traffic: {
    key: 'traffic',
    label: '流量与签到',
    needsNodeInfo: false,
    selfCheckTips: [
      '流量耗尽或超额冻结后，可通过每日签到、求签或农场补充流量自动恢复',
      '求签需满足上月 TG 签到次数达标；兑换邀请码会直接扣除对应流量',
      '刚恢复流量后若节点未立即通畅，请等待 1~2 分钟配置同步',
    ],
  },
  other: {
    key: 'other',
    label: '建议反馈',
    needsNodeInfo: false,
    selfCheckTips: [
      '请尽量准确描述具体场景、报错文字或希望改进的功能点',
      '如涉及特定节点或客户端，请在正文补充环境信息以便快速排查',
    ],
  },
};

const REPLY_COOLDOWN_MS = 30 * 1000;
const TITLE_MIN_LEN = 4;
const TITLE_MAX_LEN = 80;
const CREATE_CONTENT_MIN_LEN = 10;
const REPLY_CONTENT_MIN_LEN = 2;
const CONTENT_MAX_LEN = 1000;

let _getDb;

function init(deps) {
  _getDb = deps.getDb;
}

function getTicketCategories() {
  return Object.values(TICKET_CATEGORIES).map((c) => ({
    key: c.key,
    label: c.label,
    needsNodeInfo: c.needsNodeInfo,
    selfCheckTips: [...c.selfCheckTips],
  }));
}

function getCategoryMeta(category) {
  return TICKET_CATEGORIES[String(category || '').trim()] || null;
}

function buildPreview(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > 80 ? clean.slice(0, 80) + '...' : clean;
}

function parseDiagnosticJson(raw) {
  try {
    const obj = JSON.parse(raw || '{}');
    return (obj && typeof obj === 'object') ? obj : {};
  } catch (_) {
    return {};
  }
}

function formatTicketRow(row) {
  if (!row) return null;
  const meta = getCategoryMeta(row.category);
  return {
    ...row,
    categoryLabel: meta ? meta.label : (row.category || '其他'),
    diagnostic: parseDiagnosticJson(row.diagnostic_json),
  };
}

function getActiveTicketByUser(userId) {
  const d = _getDb();
  const row = d.prepare(`
    SELECT * FROM tickets
    WHERE user_id = ? AND status != 'closed'
    ORDER BY id DESC LIMIT 1
  `).get(userId);
  return formatTicketRow(row);
}

function getTicketSummaryByUser(userId) {
  const d = _getDb();
  const counts = d.prepare(`
    SELECT
      COUNT(*) AS total_count,
      SUM(CASE WHEN status != 'closed' THEN 1 ELSE 0 END) AS open_count,
      SUM(CASE WHEN unread_user = 1 THEN 1 ELSE 0 END) AS unread_count
    FROM tickets
    WHERE user_id = ?
  `).get(userId) || {};
  const active = getActiveTicketByUser(userId);
  return {
    totalCount: Number(counts.total_count || 0),
    openCount: Number(counts.open_count || 0),
    unreadCount: Number(counts.unread_count || 0),
    activeTicket: active ? {
      id: active.id,
      ticket_no: active.ticket_no,
      title: active.title,
      status: active.status,
      category: active.category,
      categoryLabel: active.categoryLabel,
      unread_user: active.unread_user,
      last_message_at: active.last_message_at,
    } : null,
  };
}

function listTicketsByUser(userId, limit = 50) {
  const d = _getDb();
  const rows = d.prepare(`
    SELECT * FROM tickets
    WHERE user_id = ?
    ORDER BY CASE WHEN status != 'closed' THEN 0 ELSE 1 END ASC, last_message_at DESC, id DESC
    LIMIT ?
  `).all(userId, Math.max(1, Math.min(100, Number(limit) || 50)));
  return rows.map(formatTicketRow);
}

function getTicketDetailForUser(ticketId, userId) {
  const d = _getDb();
  const row = d.prepare('SELECT * FROM tickets WHERE id = ? AND user_id = ?').get(ticketId, userId);
  if (!row) return null;
  if (row.unread_user) {
    d.prepare('UPDATE tickets SET unread_user = 0 WHERE id = ?').run(row.id);
    row.unread_user = 0;
  }
  const messages = d.prepare(`
    SELECT id, ticket_id, sender_type, sender_id, sender_name, content, created_at
    FROM ticket_messages
    WHERE ticket_id = ?
    ORDER BY id ASC
  `).all(row.id);
  return {
    ticket: formatTicketRow(row),
    messages,
  };
}

function createTicketForUser({
  userId,
  senderName,
  category,
  title,
  content,
  nodeId = null,
  nodeName = '',
  clientApp = '',
  diagnosticSnapshot = {},
}) {
  const meta = getCategoryMeta(category);
  if (!meta) return { ok: false, status: 400, code: 'INVALID_CATEGORY', error: '请选择有效的工单分类' };

  const cleanTitle = String(title || '').trim();
  const cleanContent = String(content || '').trim();
  if (cleanTitle.length < TITLE_MIN_LEN || cleanTitle.length > TITLE_MAX_LEN) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_TITLE',
      error: `工单标题需在 ${TITLE_MIN_LEN}~${TITLE_MAX_LEN} 个字之间`,
    };
  }
  if (cleanContent.length < CREATE_CONTENT_MIN_LEN || cleanContent.length > CONTENT_MAX_LEN) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_CONTENT',
      error: `问题描述需在 ${CREATE_CONTENT_MIN_LEN}~${CONTENT_MAX_LEN} 个字之间`,
    };
  }

  const d = _getDb();
  const nowSql = toSqlUtc(new Date());
  const dateCompact = dateKeyInTimeZone(new Date(), 'Asia/Shanghai').replace(/-/g, '');
  const cleanNodeId = (nodeId && Number.isInteger(Number(nodeId)) && Number(nodeId) > 0) ? Number(nodeId) : null;
  const cleanNodeName = String(nodeName || '').trim().slice(0, 80);
  const cleanClientApp = String(clientApp || '').trim().slice(0, 40);
  const cleanDiagJson = JSON.stringify(diagnosticSnapshot || {});
  const cleanSender = String(senderName || '').trim().slice(0, 60) || '用户';
  const preview = buildPreview(cleanContent);

  const tx = d.transaction(() => {
    const existing = d.prepare(`
      SELECT id, ticket_no, title, status FROM tickets
      WHERE user_id = ? AND status != 'closed'
      ORDER BY id DESC LIMIT 1
    `).get(userId);
    if (existing) {
      return {
        ok: false,
        status: 409,
        code: 'ACTIVE_TICKET_EXISTS',
        error: `您当前还有未关闭的工单（${existing.ticket_no}），请先在原工单中继续沟通或关闭后再新建`,
        existingTicket: existing,
      };
    }

    const tempNo = 'TMP-' + crypto.randomUUID();
    const info = d.prepare(`
      INSERT INTO tickets (
        ticket_no, user_id, category, title, node_id, node_name, client_app,
        diagnostic_json, status, unread_user, unread_admin,
        last_message_at, last_message_preview, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, 1, ?, ?, ?, ?)
    `).run(
      tempNo, userId, meta.key, cleanTitle, cleanNodeId, cleanNodeName, cleanClientApp,
      cleanDiagJson, nowSql, preview, nowSql, nowSql
    );
    const ticketId = Number(info.lastInsertRowid);
    const ticketNo = `TK-${dateCompact}-${String(ticketId).padStart(4, '0')}`;
    d.prepare('UPDATE tickets SET ticket_no = ? WHERE id = ?').run(ticketNo, ticketId);

    d.prepare(`
      INSERT INTO ticket_messages (ticket_id, sender_type, sender_id, sender_name, content, created_at)
      VALUES (?, 'user', ?, ?, ?, ?)
    `).run(ticketId, userId, cleanSender, cleanContent, nowSql);

    const row = d.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
    const messages = d.prepare('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC').all(ticketId);
    return {
      ok: true,
      ticket: formatTicketRow(row),
      messages,
    };
  });

  return tx();
}

function replyTicketByUser({ ticketId, userId, senderName, content }) {
  const cleanContent = String(content || '').trim();
  if (cleanContent.length < REPLY_CONTENT_MIN_LEN || cleanContent.length > CONTENT_MAX_LEN) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_CONTENT',
      error: `回复内容需在 ${REPLY_CONTENT_MIN_LEN}~${CONTENT_MAX_LEN} 个字之间`,
    };
  }

  const d = _getDb();
  const nowMs = Date.now();
  const nowSql = toSqlUtc(new Date(nowMs));
  const cleanSender = String(senderName || '').trim().slice(0, 60) || '用户';
  const preview = buildPreview(cleanContent);

  const tx = d.transaction(() => {
    const ticket = d.prepare('SELECT * FROM tickets WHERE id = ? AND user_id = ?').get(ticketId, userId);
    if (!ticket) {
      return { ok: false, status: 404, code: 'NOT_FOUND', error: '工单不存在' };
    }
    if (ticket.status === 'closed') {
      return { ok: false, status: 400, code: 'TICKET_CLOSED', error: '该工单已关闭，无法继续回复' };
    }

    const lastUserMsg = d.prepare(`
      SELECT created_at FROM ticket_messages
      WHERE ticket_id = ? AND sender_type = 'user'
      ORDER BY id DESC LIMIT 1
    `).get(ticket.id);
    if (lastUserMsg && lastUserMsg.created_at) {
      const parsed = parseDateInput(lastUserMsg.created_at);
      if (parsed) {
        const diff = nowMs - parsed.getTime();
        if (diff >= 0 && diff < REPLY_COOLDOWN_MS) {
          const waitSeconds = Math.max(1, Math.ceil((REPLY_COOLDOWN_MS - diff) / 1000));
          return {
            ok: false,
            status: 429,
            code: 'COOLDOWN',
            waitSeconds,
            error: `发送过于频繁，请 ${waitSeconds} 秒后再回复`,
          };
        }
      }
    }

    d.prepare(`
      INSERT INTO ticket_messages (ticket_id, sender_type, sender_id, sender_name, content, created_at)
      VALUES (?, 'user', ?, ?, ?, ?)
    `).run(ticket.id, userId, cleanSender, cleanContent, nowSql);

    d.prepare(`
      UPDATE tickets
      SET status = 'open',
          unread_admin = 1,
          unread_user = 0,
          last_message_at = ?,
          last_message_preview = ?,
          updated_at = ?
      WHERE id = ?
    `).run(nowSql, preview, nowSql, ticket.id);

    const updated = d.prepare('SELECT * FROM tickets WHERE id = ?').get(ticket.id);
    const messages = d.prepare('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC').all(ticket.id);
    return {
      ok: true,
      ticket: formatTicketRow(updated),
      messages,
    };
  });

  return tx();
}

function closeTicketByUser({ ticketId, userId }) {
  const d = _getDb();
  const nowSql = toSqlUtc(new Date());
  const tx = d.transaction(() => {
    const ticket = d.prepare('SELECT * FROM tickets WHERE id = ? AND user_id = ?').get(ticketId, userId);
    if (!ticket) {
      return { ok: false, status: 404, code: 'NOT_FOUND', error: '工单不存在' };
    }
    if (ticket.status === 'closed') {
      return { ok: true, alreadyClosed: true, ticket: formatTicketRow(ticket) };
    }
    d.prepare(`
      UPDATE tickets
      SET status = 'closed',
          closed_by = 'user',
          closed_at = ?,
          unread_user = 0,
          unread_admin = 0,
          updated_at = ?
      WHERE id = ?
    `).run(nowSql, nowSql, ticket.id);
    const updated = d.prepare('SELECT * FROM tickets WHERE id = ?').get(ticket.id);
    return { ok: true, ticket: formatTicketRow(updated) };
  });
  return tx();
}

function getAdminTicketSummary() {
  const d = _getDb();
  const { startSql, endSql } = getShanghaiDayWindowUtc();
  const row = d.prepare(`
    SELECT
      SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_count,
      SUM(CASE WHEN status = 'replied' THEN 1 ELSE 0 END) AS replied_count,
      SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed_count,
      SUM(CASE WHEN unread_admin = 1 AND status != 'closed' THEN 1 ELSE 0 END) AS unread_count,
      SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS today_count
    FROM tickets
  `).get(startSql, endSql) || {};
  return {
    openCount: Number(row.open_count || 0),
    repliedCount: Number(row.replied_count || 0),
    closedCount: Number(row.closed_count || 0),
    unreadCount: Number(row.unread_count || 0),
    todayCount: Number(row.today_count || 0),
  };
}

function listAdminTickets({ status = 'all', category = 'all', search = '', page = 1, pageSize = 20 } = {}) {
  const d = _getDb();
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeSize = Math.max(1, Math.min(50, parseInt(pageSize, 10) || 20));
  const where = [];
  const params = [];

  if (['open', 'replied', 'closed'].includes(status)) {
    where.push('t.status = ?');
    params.push(status);
  } else if (status === 'active') {
    where.push("t.status != 'closed'");
  }

  if (category && category !== 'all' && getCategoryMeta(category)) {
    where.push('t.category = ?');
    params.push(category);
  }

  const q = String(search || '').trim();
  if (q) {
    const escaped = q.replace(/[\\%_]/g, '\\$&');
    const like = `%${escaped}%`;
    where.push("(t.ticket_no LIKE ? ESCAPE '\\' OR t.title LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number(d.prepare(`
    SELECT COUNT(*) AS cnt
    FROM tickets t
    LEFT JOIN users u ON u.id = t.user_id
    ${whereSql}
  `).get(...params)?.cnt || 0);

  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const clampedPage = Math.min(safePage, totalPages);
  const offset = (clampedPage - 1) * safeSize;

  const rows = d.prepare(`
    SELECT t.*,
           u.username AS user_username,
           u.name AS user_name,
           u.trust_level AS user_trust_level,
           u.is_frozen AS user_is_frozen,
           u.freeze_reason AS user_freeze_reason,
           u.telegram_id AS user_telegram_id,
           u.traffic_limit AS user_traffic_limit
    FROM tickets t
    LEFT JOIN users u ON u.id = t.user_id
    ${whereSql}
    ORDER BY
      CASE t.status WHEN 'open' THEN 0 WHEN 'replied' THEN 1 ELSE 2 END ASC,
      t.unread_admin DESC,
      t.last_message_at DESC,
      t.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, safeSize, offset);

  return {
    rows: rows.map((r) => ({
      ...formatTicketRow(r),
      userTgBound: Boolean(r.user_telegram_id),
    })),
    total,
    page: clampedPage,
    pageSize: safeSize,
    totalPages,
    summary: getAdminTicketSummary(),
  };
}

function getAdminTicketDetail(ticketId) {
  const d = _getDb();
  const row = d.prepare(`
    SELECT t.*,
           u.username AS user_username,
           u.name AS user_name,
           u.email AS user_email,
           u.trust_level AS user_trust_level,
           u.is_frozen AS user_is_frozen,
           u.freeze_reason AS user_freeze_reason,
           u.telegram_id AS user_telegram_id,
           u.traffic_limit AS user_traffic_limit
    FROM tickets t
    LEFT JOIN users u ON u.id = t.user_id
    WHERE t.id = ?
  `).get(ticketId);
  if (!row) return null;

  if (row.unread_admin) {
    d.prepare('UPDATE tickets SET unread_admin = 0 WHERE id = ?').run(row.id);
    row.unread_admin = 0;
  }

  const messages = d.prepare(`
    SELECT id, ticket_id, sender_type, sender_id, sender_name, content, created_at
    FROM ticket_messages
    WHERE ticket_id = ?
    ORDER BY id ASC
  `).all(row.id);

  return {
    ticket: {
      ...formatTicketRow(row),
      userTgBound: Boolean(row.user_telegram_id),
    },
    messages,
  };
}

function replyTicketByAdmin({ ticketId, adminId, adminName = '管理员', content, closeAfter = false }) {
  const cleanContent = String(content || '').trim();
  if (cleanContent.length < 1 || cleanContent.length > CONTENT_MAX_LEN) {
    return { ok: false, status: 400, code: 'INVALID_CONTENT', error: `回复内容需在 1~${CONTENT_MAX_LEN} 个字之间` };
  }

  const d = _getDb();
  const nowSql = toSqlUtc(new Date());
  const cleanAdmin = String(adminName || '管理员').trim().slice(0, 60) || '管理员';
  const preview = buildPreview(cleanContent);

  const tx = d.transaction(() => {
    const ticket = d.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
    if (!ticket) {
      return { ok: false, status: 404, code: 'NOT_FOUND', error: '工单不存在' };
    }
    if (ticket.status === 'closed') {
      return { ok: false, status: 409, code: 'TICKET_CLOSED', error: '该工单已关闭，无法继续回复' };
    }

    d.prepare(`
      INSERT INTO ticket_messages (ticket_id, sender_type, sender_id, sender_name, content, created_at)
      VALUES (?, 'admin', ?, ?, ?, ?)
    `).run(ticket.id, adminId || null, cleanAdmin, cleanContent, nowSql);

    if (closeAfter) {
      d.prepare(`
        UPDATE tickets
        SET status = 'closed',
            closed_by = 'admin',
            closed_at = ?,
            unread_user = 1,
            unread_admin = 0,
            last_message_at = ?,
            last_message_preview = ?,
            updated_at = ?
        WHERE id = ?
      `).run(nowSql, nowSql, preview, nowSql, ticket.id);
    } else {
      d.prepare(`
        UPDATE tickets
        SET status = 'replied',
            closed_by = '',
            closed_at = NULL,
            unread_user = 1,
            unread_admin = 0,
            last_message_at = ?,
            last_message_preview = ?,
            updated_at = ?
        WHERE id = ?
      `).run(nowSql, preview, nowSql, ticket.id);
    }

    const updated = d.prepare('SELECT * FROM tickets WHERE id = ?').get(ticket.id);
    const messages = d.prepare('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC').all(ticket.id);
    return {
      ok: true,
      ticket: formatTicketRow(updated),
      messages,
    };
  });

  return tx();
}

function closeTicketByAdmin(ticketId) {
  const d = _getDb();
  const nowSql = toSqlUtc(new Date());
  const tx = d.transaction(() => {
    const ticket = d.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
    if (!ticket) {
      return { ok: false, status: 404, code: 'NOT_FOUND', error: '工单不存在' };
    }
    if (ticket.status === 'closed') {
      return { ok: true, alreadyClosed: true, ticket: formatTicketRow(ticket) };
    }
    d.prepare(`
      UPDATE tickets
      SET status = 'closed',
          closed_by = 'admin',
          closed_at = ?,
          unread_admin = 0,
          updated_at = ?
      WHERE id = ?
    `).run(nowSql, nowSql, ticket.id);
    const updated = d.prepare('SELECT * FROM tickets WHERE id = ?').get(ticket.id);
    return { ok: true, ticket: formatTicketRow(updated) };
  });
  return tx();
}

module.exports = {
  init,
  getTicketCategories,
  getCategoryMeta,
  getActiveTicketByUser,
  getTicketSummaryByUser,
  listTicketsByUser,
  getTicketDetailForUser,
  createTicketForUser,
  replyTicketByUser,
  closeTicketByUser,
  getAdminTicketSummary,
  listAdminTickets,
  getAdminTicketDetail,
  replyTicketByAdmin,
  closeTicketByAdmin,
};
