const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const db = require('../services/database');
const { sendMail, escapeHtml, getConfig: getMailConfig } = require('../services/mailer');
const { isValidEmail } = require('../utils/validators');
const { buildVlessLink, buildSsLink, buildHy2Link } = require('../utils/vless');
const { formatBytes } = require('../utils/formatBytes');
const { requireAuth } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const logger = require('../services/logger');
const { toSqlUtc, dateKeyDaysAgo, formatDateTimeInTimeZone } = require('../utils/time');
const { hashPassword, verifyPassword } = require('../utils/password');
const { getClientIp } = require('../utils/clientIp');
const { revokeUserSessions } = require('../utils/securityTokens');
const {
  getUserNodeUuidMap,
  buildSubUrl,
  canUserAccessNode,
} = require('../utils/routeHelpers');
const { getGroup, getGroupLabel, getGroupResetConfig } = require('../utils/userGroup');
const { getOnlineCache } = require('../services/health');
const { resolveVisibleOnlineSummary } = require('./stats');
const { emitSyncAll } = require('../services/configEvents');

const router = express.Router();

function getNowShanghaiParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  });
  const p = Object.fromEntries(fmt.formatToParts(date).filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  return {
    year: parseInt(p.year), month: parseInt(p.month), day: parseInt(p.day),
    hour: parseInt(p.hour), minute: parseInt(p.minute), second: parseInt(p.second)
  };
}

function shanghaiToUtcMs(year, month, day, hour = 0, minute = 0, second = 0) {
  return Date.UTC(year, month - 1, day, hour - 8, minute, second);
}

function nextUuidResetAtMs(now = new Date()) {
  const n = getNowShanghaiParts(now);
  const today3 = shanghaiToUtcMs(n.year, n.month, n.day, 3, 0, 0);
  if (now.getTime() < today3) return today3;
  const t = new Date(shanghaiToUtcMs(n.year, n.month, n.day, 12, 0, 0));
  t.setUTCDate(t.getUTCDate() + 1);
  const y = getNowShanghaiParts(t);
  return shanghaiToUtcMs(y.year, y.month, y.day, 3, 0, 0);
}

function nextTokenResetAtMs(user, subDays, now = new Date()) {
  if (subDays <= 0) return -1;
  const last = user.last_token_reset;
  if (!last || last === '2000-01-01') {
    const n = getNowShanghaiParts(now);
    const todayMs = shanghaiToUtcMs(n.year, n.month, n.day, 3, 0, 0);
    let next = new Date(todayMs);
    next.setUTCDate(next.getUTCDate() + subDays);
    return next.getTime();
  }
  const [y,m,d] = String(last).split('-').map(v => parseInt(v));
  if (!y || !m || !d) return nextUuidResetAtMs(now);
  const last3 = shanghaiToUtcMs(y, m, d, 3, 0, 0);
  let next = new Date(last3);
  next.setUTCDate(next.getUTCDate() + subDays);
  while (next.getTime() < now.getTime()) {
    next.setUTCDate(next.getUTCDate() + subDays);
  }
  return next.getTime();
}

function nextUuidResetAtMsForGroup(user, uuidDays, now = new Date()) {
  if (uuidDays <= 0) return -1;
  if (uuidDays === 1) return nextUuidResetAtMs(now);
  const db = require('../services/database');
  const level = Math.min(Math.max(user.trust_level || 0, 0), 3);
  const lastDate = db.getSetting(`group_${level}_last_uuid_rotate`);
  if (!lastDate) {
    // 没有历史记录，从今天起算
    const n = getNowShanghaiParts(now);
    const todayMs = shanghaiToUtcMs(n.year, n.month, n.day, 3, 0, 0);
    let next = new Date(todayMs);
    next.setUTCDate(next.getUTCDate() + uuidDays);
    return next.getTime();
  }
  const [y,m,d] = String(lastDate).split('-').map(v => parseInt(v));
  if (!y || !m || !d) return nextUuidResetAtMs(now);
  const last3 = shanghaiToUtcMs(y, m, d, 3, 0, 0);
  let next = new Date(last3);
  next.setUTCDate(next.getUTCDate() + uuidDays);
  while (next.getTime() < now.getTime()) {
    next.setUTCDate(next.getUTCDate() + uuidDays);
  }
  return next.getTime();
}

router.get('/', requireAuth, (req, res) => {
  const user = req.user;

  const nodes = db.getAllNodes(true).filter((n) => canUserAccessNode(req.user, n));

  const traffic = db.getUserTraffic(user.id);
  const globalTraffic = db.getGlobalTraffic();
  const uuidMap = getUserNodeUuidMap(user.id, nodes);

  const userNodes = nodes.map(n => {
    const userUuid = uuidMap.get(Number(n.id)) || '';
    let link;
    if (n.protocol === 'hy2') link = buildHy2Link({ ...n, _userId: user.id }, userUuid);
    else if (n.protocol === 'ss') link = buildSsLink(n, userUuid);
    else link = buildVlessLink(n, userUuid);
    return { ...n, link };
  });

  // 初始在线人数（复用 /api/panel-summary 同一口径，避免首屏先闪现 0 人）
  let initialOnlineCount = 0;
  try {
    initialOnlineCount = resolveVisibleOnlineSummary(user, getOnlineCache()).online || 0;
  } catch (_) { /* 忽略 */ }

  const nodeAiTags = {};
  try {
    const d = db.getDb();
    const deployNodes = d.prepare("SELECT DISTINCT detail FROM audit_log WHERE action = 'deploy'").all();
    deployNodes.forEach(r => {
      const match = (r.detail || '').match(/节点.*?[:：]\s*(.+)/);
      if (match) nodeAiTags[match[1]] = nodeAiTags[match[1]] || [];
    });
    const sevenDaysAgo = toSqlUtc(new Date(Date.now() - 7 * 86400000));
    const swapNodes = d.prepare(`
      SELECT DISTINCT detail FROM audit_log
      WHERE action IN ('auto_swap_ip','swap_ip','ip_rotated') AND created_at > ?
    `).all(sevenDaysAgo);
    nodes.forEach(n => {
      const tags = [];
      const swapMatch = swapNodes.some(r => (r.detail || '').includes(n.name) || (r.detail || '').includes(n.host));
      if (swapMatch) tags.push('ai_swap');
      if (tags.length) nodeAiTags[n.id] = tags;
    });
  } catch (err) {
    logger.debug({ err, userId: user?.id }, '读取节点 AI 标签失败，已忽略');
  }

  const groupCfg = getGroupResetConfig(db);
  const gl = Math.min(Math.max(user.trust_level || 0, 0), 3);
  const myUuidDays = groupCfg[gl].uuid_days;
  const mySubDays = groupCfg[gl].sub_days;
  const inviteStatus = db.getInviteGenerateStatusByUser(user.id, !!user.is_admin);
  const canUseInviteFeature = true;

  // 今日是否已签到（与 TG 机器人共用 tg_checkin 表及北京时间口径）
  let checkedInToday = false;
  try {
    const todayKey = dateKeyDaysAgo(0);
    const ck = db.getDb().prepare('SELECT 1 FROM tg_checkin WHERE user_id = ? AND date = ? LIMIT 1').get(user.id, todayKey);
    checkedInToday = !!ck;
  } catch (_) { /* 忽略（表未初始化或测试环境） */ }

  res.render('panel', {
    user, userNodes, traffic, globalTraffic, formatBytes,
    trafficLimit: user.traffic_limit,
    nodeAiTags,
    initialOnlineCount,
    checkedInToday,
    subUrl: buildSubUrl(req, user.sub_token, 'sub'),
    subUrl6: buildSubUrl(req, user.sub_token, 'sub6'),
    subHy2Url: buildSubUrl(req, user.sub_token, 'subhy2'),
    subAllUrl: buildSubUrl(req, user.sub_token, 'suball'),
    subVisibleVless: db.getSetting('sub_visible_vless') !== 'false',
    subVisibleSs: db.getSetting('sub_visible_ss') !== 'false',
    subVisibleHy2: db.getSetting('sub_visible_hy2') !== 'false',
    nextUuidResetAt: nextUuidResetAtMsForGroup(user, myUuidDays),
    nextSubResetAt: nextTokenResetAtMs(user, mySubDays),
    announcement: db.getSetting('announcement') || '',
    expiresAt: user.expires_at || null,
    userGroup: getGroup(user.trust_level),
    userGroupLabel: getGroupLabel(user.trust_level),
    tgBound: !!user.telegram_id,
    tgBotEnabled: !!process.env.TG_BOT_TOKEN,
    tgBindGiftLabel: (() => {
      const b = parseInt(db.getSetting('default_traffic_limit'), 10);
      return (!Number.isFinite(b) || b < 0) ? '超大' : `${Math.round(b / 1073741824)}GB`;
    })(),
    uuidResetLabel: myUuidDays > 0 ? `每${myUuidDays}天` : '不重置',
    subResetLabel: mySubDays > 0 ? `每${mySubDays}天` : '不重置',
    activeInvite: inviteStatus.activeInvite,
    activeInviteCodes: inviteStatus.activeCodes || (inviteStatus.activeInvite ? [inviteStatus.activeInvite] : []),
    usedInviteCount: inviteStatus.usedInviteCount || 0,
    invitePriceGb: inviteStatus.priceGb ?? 100,
    inviteBlockReason: inviteStatus.blockReason || '',
    inviteRemainingBytes: inviteStatus.remainingBytes ?? 0,
    nextInviteGenerateAt: inviteStatus.nextGenerateAt,
    canGenerateInvite: canUseInviteFeature && inviteStatus.canGenerate,
    canUseInviteFeature,
    inviteEnabled: db.getSetting('invite_registration_enabled') !== 'false',
    nodelocPaymentEnabled: !!(process.env.NODELOC_PAYMENT_ID && (process.env.NODELOC_PAYMENT_TOKEN || process.env.NODELOC_PAYMENT_SECRET)),
    formatDateTimeInTimeZone,
  });
});

const SUB_RESET_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TG_UNBIND_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

const SECURITY_ACTION_LABELS = {
  login_email: '邮箱登录',
  login_nodeloc: 'NodeLoc 登录',
  temp_login: '临时通道登录',
  password_change: '修改密码',
  password_reset: '重置密码',
  tg_bind: '绑定 Telegram',
  tg_unbind: '解绑 / 换绑 TG',
  sub_self_reset: '重置订阅与节点 UUID',
  profile_update: '修改个人昵称',
  email_bind: '绑定 / 验证邮箱',
  password_set: '设置登录密码',
};

function getAuditCooldownStatus(userId, action, windowMs) {
  try {
    const last = db.getDb().prepare('SELECT created_at FROM audit_log WHERE user_id = ? AND action = ? ORDER BY id DESC LIMIT 1').get(userId, action);
    if (last && last.created_at) {
      const lastMs = Date.parse(String(last.created_at).replace(' ', 'T') + 'Z');
      const elapsed = Date.now() - lastMs;
      if (Number.isFinite(lastMs) && elapsed >= 0 && elapsed < windowMs) {
        return {
          remainingMs: windowMs - elapsed,
          nextAllowedAt: new Date(lastMs + windowMs),
        };
      }
    }
  } catch (_) { /* 审计查询失败不阻断 */ }
  return { remainingMs: 0, nextAllowedAt: null };
}

function formatRemainingWait(ms) {
  const totalHours = Math.max(1, Math.ceil(ms / 3600000));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days > 0 && hours > 0) return `${days} 天 ${hours} 小时`;
  if (days > 0) return `${days} 天`;
  return `${hours} 小时`;
}

function summarizeUserAgent(rawUa) {
  const ua = String(rawUa || '').trim();
  if (!ua) return '未记录浏览器标识';
  let os = '未知系统';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = '浏览器';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\/|CriOS\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\/|CriOS\//i.test(ua)) browser = 'Safari';
  else if (/MicroMessenger/i.test(ua)) browser = '微信内置浏览器';
  else if (/Telegram/i.test(ua)) browser = 'Telegram';
  else if (/curl|wget|node/i.test(ua)) browser = '脚本客户端';

  return `${browser} · ${os}`;
}

function mapSecurityLogRow(r) {
  const rawUa = String(r.ua || '').trim().slice(0, 200);
  return {
    id: r.id,
    timeDisplay: formatDateTimeInTimeZone(r.created_at, 'Asia/Shanghai', true),
    action: r.action,
    actionLabel: SECURITY_ACTION_LABELS[r.action] || r.action || '安全操作',
    ip: String(r.ip || '').trim() || '未记录',
    browserLabel: summarizeUserAgent(rawUa),
    ua: rawUa,
  };
}

function buildUser7DayTraffic(userId) {
  const rows = db.getUserTrafficDailyAgg(userId, 7) || [];
  const map = new Map(rows.map((r) => [r.date, r]));
  const result = [];
  for (let i = 6; i >= 0; i--) {
    const date = dateKeyDaysAgo(i, 'Asia/Shanghai');
    const row = map.get(date);
    const up = Number(row?.total_up || 0);
    const down = Number(row?.total_down || 0);
    result.push({
      date,
      label: date.slice(5),
      up,
      down,
      total: up + down,
    });
  }
  return result;
}

router.get('/api/account/overview', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });

  const grp = getGroup(user.trust_level);
  const traffic = db.getUserTraffic(user.id) || { total_up: 0, total_down: 0, free_bytes: 0, billed_total: 0 };
  const used = Number(traffic.total_up || 0) + Number(traffic.total_down || 0);
  const billed = traffic.billed_total != null ? Number(traffic.billed_total) : used;
  const limit = Number(user.traffic_limit ?? -1);
  const remaining = limit < 0 ? -1 : Math.max(0, limit - billed);
  const daily7 = buildUser7DayTraffic(user.id);

  const tgCooldown = getAuditCooldownStatus(user.id, 'tg_unbind', TG_UNBIND_COOLDOWN_MS);
  const subCooldown = getAuditCooldownStatus(user.id, 'sub_self_reset', SUB_RESET_INTERVAL_MS);

  const secPageSize = 10;
  const rawLogs = typeof db.getUserSecurityLogs === 'function' ? db.getUserSecurityLogs(user.id, secPageSize, 0) : [];
  const secTotal = typeof db.countUserSecurityLogs === 'function' ? db.countUserSecurityLogs(user.id) : rawLogs.length;
  const securityLogs = rawLogs.map(mapSecurityLogRow);
  const securityLogsMeta = {
    total: secTotal,
    page: 1,
    pageSize: secPageSize,
    totalPages: Math.max(1, Math.ceil(secTotal / secPageSize)),
  };

  return res.json({
    ok: true,
    profile: {
      username: user.username,
      name: user.name || user.username,
      email: user.email || '',
      emailVerified: Boolean(user.email && (user.email_verified_at || user.auth_type === 'email')),
      authType: user.auth_type || 'email',
      groupName: grp.name,
      groupBadge: grp.badge || '',
      hasPassword: Boolean(user.password_hash),
      createdAtDisplay: formatDateTimeInTimeZone(user.created_at, 'Asia/Shanghai'),
      expiresAtDisplay: user.expires_at ? formatDateTimeInTimeZone(user.expires_at, 'Asia/Shanghai') : '永不过期',
    },
    tg: {
      bound: Boolean(user.telegram_id),
      telegramId: user.telegram_id ? String(user.telegram_id) : '',
      botEnabled: Boolean(process.env.TG_BOT_TOKEN),
      unbindRemainingMs: tgCooldown.remainingMs,
      nextUnbindAtDisplay: tgCooldown.nextAllowedAt ? formatDateTimeInTimeZone(tgCooldown.nextAllowedAt, 'Asia/Shanghai', true) : '',
    },
    subReset: {
      remainingMs: subCooldown.remainingMs,
      nextResetAtDisplay: subCooldown.nextAllowedAt ? formatDateTimeInTimeZone(subCooldown.nextAllowedAt, 'Asia/Shanghai', true) : '',
    },
    traffic: {
      summary: {
        up: Number(traffic.total_up || 0),
        down: Number(traffic.total_down || 0),
        used,
        billed,
        free: Number(traffic.free_bytes || 0),
        limit,
        remaining,
      },
      daily7,
    },
    securityLogs,
    securityLogsMeta,
    tickets: (() => {
      try {
        if (db.getTicketSummaryByUser && db.getTicketSummaryByUser.mock) {
          return db.getTicketSummaryByUser(user.id);
        }
        const d = typeof db.getDb === 'function' ? db.getDb() : null;
        if (d) {
          const hasTable = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tickets'").get();
          if (!hasTable) return { totalCount: 0, openCount: 0, unreadCount: 0, activeTicket: null };
          const counts = d.prepare(`
            SELECT
              COUNT(*) AS total_count,
              SUM(CASE WHEN status != 'closed' THEN 1 ELSE 0 END) AS open_count,
              SUM(CASE WHEN unread_user = 1 THEN 1 ELSE 0 END) AS unread_count
            FROM tickets WHERE user_id = ?
          `).get(user.id) || {};
          const active = d.prepare(`
            SELECT id, ticket_no, title, status, category, unread_user, last_message_at
            FROM tickets WHERE user_id = ? AND status != 'closed' ORDER BY id DESC LIMIT 1
          `).get(user.id) || null;
          return {
            totalCount: Number(counts.total_count || 0),
            openCount: Number(counts.open_count || 0),
            unreadCount: Number(counts.unread_count || 0),
            activeTicket: active,
          };
        }
        return typeof db.getTicketSummaryByUser === 'function' ? db.getTicketSummaryByUser(user.id) : null;
      } catch (_) {
        return null;
      }
    })(),
  });
});

router.get('/api/account/security-logs', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });
  const pageSize = Math.max(1, Math.min(30, parseInt(req.query.pageSize, 10) || 10));
  const reqPage = Math.max(1, parseInt(req.query.page, 10) || 1);
  const total = typeof db.countUserSecurityLogs === 'function' ? db.countUserSecurityLogs(user.id) : 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(reqPage, totalPages);
  const offset = (page - 1) * pageSize;
  const rows = typeof db.getUserSecurityLogs === 'function' ? db.getUserSecurityLogs(user.id, pageSize, offset) : [];
  return res.json({
    ok: true,
    page,
    pageSize,
    total,
    totalPages,
    items: rows.map(mapSecurityLogRow),
  });
});

router.post('/api/account/profile', requireAuth, csrfProtection, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });
  const name = String(req.body?.name || '').replace(/[\r\n\t]/g, ' ').trim();
  if (!name || name.length > 32) {
    return res.status(400).json({ ok: false, error: '昵称长度需为 1 ~ 32 个字符' });
  }
  db.getDb().prepare('UPDATE users SET name = ? WHERE id = ?').run(name, user.id);
  db.addAuditLog(user.id, 'profile_update', `修改昵称: ${name}`, req.clientIp || req.ip, req.get('user-agent') || '');
  return res.json({ ok: true, name });
});

const passwordChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : (req.clientIp || getClientIp(req))),
  message: { ok: false, error: '修改密码操作过于频繁，请 15 分钟后再试' },
  standardHeaders: true,
  legacyHeaders: false,
});

router.post('/api/account/change-password', requireAuth, csrfProtection, passwordChangeLimiter, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });
  if (!user.password_hash) {
    return res.status(400).json({ ok: false, error: '当前账号为第三方联合登录，无需在此修改密码' });
  }
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  const confirmPassword = String(req.body?.confirmPassword || '');

  if (!currentPassword) return res.status(400).json({ ok: false, error: '请输入当前密码' });
  if (currentPassword.length > 128) return res.status(400).json({ ok: false, error: '当前密码错误' });
  if (newPassword.length < 8 || newPassword.length > 128) {
    return res.status(400).json({ ok: false, error: '新密码长度需为 8 ~ 128 位' });
  }
  if (newPassword !== confirmPassword) {
    return res.status(400).json({ ok: false, error: '两次输入的新密码不一致' });
  }
  if (!verifyPassword(currentPassword, user.password_hash)) {
    return res.status(400).json({ ok: false, error: '当前密码错误' });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ ok: false, error: '新密码不能与当前密码相同' });
  }

  const nextHash = hashPassword(newPassword);
  db.getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextHash, user.id);
  revokeUserSessions(db.getDb(), user.id, req.sessionID || null);
  db.addAuditLog(user.id, 'password_change', `用户 ${user.username} 自助修改密码`, req.clientIp || req.ip, req.get('user-agent') || '');
  return res.json({ ok: true });
});

// ─── 联合登录用户：绑定 / 验证邮箱 + 设置初始登录密码 ───
const EMAIL_VERIFY_TTL_MS = 10 * 60 * 1000;
const EMAIL_VERIFY_COOLDOWN_MS = 60 * 1000;
const EMAIL_VERIFY_GLOBAL_HOURLY_LIMIT = 200;
const EMAIL_VERIFY_RECIPIENT_HOURLY_LIMIT = 10;
const _emailVerifyCodes = new Map(); // `${userId}:${email}` -> { code, expiresAt, attempts }
const _emailVerifyCooldowns = new Map(); // `${userId}:${email}` -> lastSentAt
const _emailVerifyRecipientTimes = new Map(); // email -> [timestamps]
let _emailVerifyGlobalCount = 0;
let _emailVerifyGlobalWindowStart = Date.now();

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of _emailVerifyCodes) {
    if (now > v.expiresAt) _emailVerifyCodes.delete(k);
  }
  for (const [k, ts] of _emailVerifyCooldowns) {
    if (now - ts >= EMAIL_VERIFY_COOLDOWN_MS) _emailVerifyCooldowns.delete(k);
  }
  for (const [k, times] of _emailVerifyRecipientTimes) {
    const valid = times.filter((t) => now - t < 3600000);
    if (valid.length === 0) _emailVerifyRecipientTimes.delete(k);
    else _emailVerifyRecipientTimes.set(k, valid);
  }
}, 5 * 60 * 1000).unref();

function checkEmailBindGlobalLimit() {
  const now = Date.now();
  if (now - _emailVerifyGlobalWindowStart > 3600000) {
    _emailVerifyGlobalCount = 0;
    _emailVerifyGlobalWindowStart = now;
  }
  if (_emailVerifyGlobalCount >= EMAIL_VERIFY_GLOBAL_HOURLY_LIMIT) return false;
  _emailVerifyGlobalCount++;
  return true;
}

function checkEmailBindRecipientLimit(email) {
  const now = Date.now();
  const times = (_emailVerifyRecipientTimes.get(email) || []).filter((t) => now - t < 3600000);
  if (times.length >= EMAIL_VERIFY_RECIPIENT_HOURLY_LIMIT) return false;
  times.push(now);
  _emailVerifyRecipientTimes.set(email, times);
  if (_emailVerifyRecipientTimes.size > 10000) {
    const oldest = _emailVerifyRecipientTimes.keys().next().value;
    if (oldest !== undefined) _emailVerifyRecipientTimes.delete(oldest);
  }
  return true;
}

const emailBindSendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : (req.clientIp || getClientIp(req))),
  message: { ok: false, error: '请求过于频繁，请 15 分钟后再试' },
  standardHeaders: true,
  legacyHeaders: false,
});

function isUserEmailVerified(user) {
  return Boolean(user && user.email && (user.email_verified_at || user.auth_type === 'email'));
}

function safeEqualCode(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

router.post('/api/account/email/send-code', requireAuth, csrfProtection, emailBindSendLimiter, async (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });
  if (isUserEmailVerified(user)) {
    return res.status(400).json({ ok: false, error: '当前邮箱已验证，无需重复操作' });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) {
    return res.status(400).json({ ok: false, error: '请输入有效的邮箱地址' });
  }
  const allowedRaw = db.getSetting('allowed_email_domains') || '';
  const allowed = allowedRaw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (allowed.length > 0) {
    const domain = email.split('@')[1] || '';
    if (!allowed.includes(domain)) {
      return res.status(400).json({ ok: false, error: `仅支持以下邮箱后缀：${allowed.join(', ')}` });
    }
  }
  const dup = db.getDb().prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id != ? LIMIT 1').get(email, user.id);
  if (dup) {
    return res.status(400).json({ ok: false, error: '该邮箱已被其他账号占用，请更换邮箱' });
  }

  const mailCfg = getMailConfig();
  if (!mailCfg || !mailCfg.enabled || !mailCfg.host || !mailCfg.user || !mailCfg.pass) {
    return res.status(400).json({ ok: false, error: '系统发信服务未启用，请联系管理员' });
  }

  const mapKey = `${user.id}:${email}`;
  const lastSentAt = _emailVerifyCooldowns.get(mapKey) || 0;
  if (Date.now() - lastSentAt < EMAIL_VERIFY_COOLDOWN_MS) {
    return res.status(429).json({ ok: false, error: '发送过于频繁，请 60 秒后再试' });
  }
  if (!checkEmailBindGlobalLimit()) {
    return res.status(429).json({ ok: false, error: '系统发信已达本小时上限，请稍后再试' });
  }
  if (!checkEmailBindRecipientLimit(email)) {
    return res.status(429).json({ ok: false, error: '该邮箱本小时发送次数已达上限，请稍后再试' });
  }

  const code = String(crypto.randomInt(100000, 1000000));
  if (_emailVerifyCodes.size >= 10000) {
    const oldest = _emailVerifyCodes.keys().next().value;
    if (oldest !== undefined) _emailVerifyCodes.delete(oldest);
  }
  if (_emailVerifyCooldowns.size >= 10000) {
    const oldest = _emailVerifyCooldowns.keys().next().value;
    if (oldest !== undefined) _emailVerifyCooldowns.delete(oldest);
  }
  _emailVerifyCodes.set(mapKey, { code, expiresAt: Date.now() + EMAIL_VERIFY_TTL_MS, attempts: 0 });
  _emailVerifyCooldowns.set(mapKey, Date.now());

  const safeCode = escapeHtml(code);
  try {
    await sendMail({
      to: email,
      subject: `邮箱绑定验证码：${code}`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;max-width:500px;margin:20px auto;padding:24px;border:1px solid #e5e7eb;border-radius:8px;color:#111827;line-height:1.6;">
        <p style="margin:0 0 12px;font-size:15px;font-weight:600;">您好：</p>
        <p style="margin:0 0 16px;font-size:14px;color:#374151;">您正在进行账号邮箱绑定 / 验证操作，本次验证码为：</p>
        <div style="margin:20px 0;padding:16px;background-color:#f3f4f6;border-radius:6px;text-align:center;">
          <span style="font-size:30px;font-weight:bold;letter-spacing:6px;color:#111827;font-family:Consolas,Monaco,monospace;">${safeCode}</span>
        </div>
        <p style="margin:0;font-size:12px;color:#6b7280;">验证码 10 分钟内有效，请勿向他人泄露。如非本人操作，请忽略此邮件。</p>
      </div>`,
      text: `您好：\n\n您正在进行账号邮箱绑定 / 验证操作，本次验证码为：${code}\n\n验证码 10 分钟内有效，请勿向他人泄露。`,
    });
    return res.json({ ok: true });
  } catch (err) {
    _emailVerifyCodes.delete(mapKey);
    _emailVerifyCooldowns.delete(mapKey);
    logger.warn({ err, email, userId: user.id }, '发送邮箱绑定验证码失败');
    return res.status(500).json({ ok: false, error: '验证码发送失败，请稍后重试' });
  }
});

router.post('/api/account/email/verify', requireAuth, csrfProtection, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });
  if (isUserEmailVerified(user)) {
    return res.status(400).json({ ok: false, error: '当前邮箱已验证' });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  if (!isValidEmail(email)) return res.status(400).json({ ok: false, error: '邮箱格式不正确' });
  if (!code) return res.status(400).json({ ok: false, error: '请输入验证码' });

  const mapKey = `${user.id}:${email}`;
  const stored = _emailVerifyCodes.get(mapKey);
  if (!stored || Date.now() > stored.expiresAt) {
    _emailVerifyCodes.delete(mapKey);
    return res.status(400).json({ ok: false, error: '验证码已过期，请重新发送' });
  }
  stored.attempts++;
  if (stored.attempts > 5) {
    _emailVerifyCodes.delete(mapKey);
    return res.status(400).json({ ok: false, error: '验证码错误次数过多，请重新发送' });
  }
  if (!safeEqualCode(stored.code, code)) {
    return res.status(400).json({ ok: false, error: '验证码错误' });
  }

  const dup = db.getDb().prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id != ? LIMIT 1').get(email, user.id);
  if (dup) {
    _emailVerifyCodes.delete(mapKey);
    return res.status(400).json({ ok: false, error: '该邮箱已被其他账号占用，请更换邮箱' });
  }

  try {
    db.getDb().prepare("UPDATE users SET email = ?, email_verified_at = datetime('now') WHERE id = ?").run(email, user.id);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE constraint failed')) {
      _emailVerifyCodes.delete(mapKey);
      return res.status(400).json({ ok: false, error: '该邮箱已被其他账号占用，请更换邮箱' });
    }
    throw err;
  }
  _emailVerifyCodes.delete(mapKey);
  db.addAuditLog(user.id, 'email_bind', `用户 ${user.username} 绑定并验证邮箱: ${email}`, req.clientIp || req.ip, req.get('user-agent') || '');
  return res.json({ ok: true, email, emailVerified: true });
});

router.post('/api/account/set-password', requireAuth, csrfProtection, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: '用户不存在' });
  if (user.password_hash) {
    return res.status(400).json({ ok: false, error: '已设置登录密码，请使用修改密码功能' });
  }
  if (!isUserEmailVerified(user)) {
    return res.status(400).json({ ok: false, error: '请先绑定并验证邮箱后再设置登录密码' });
  }
  const newPassword = String(req.body?.newPassword || '');
  const confirmPassword = String(req.body?.confirmPassword || '');
  if (newPassword.length < 8 || newPassword.length > 128) {
    return res.status(400).json({ ok: false, error: '密码长度需为 8 ~ 128 位' });
  }
  if (newPassword !== confirmPassword) {
    return res.status(400).json({ ok: false, error: '两次输入的密码不一致' });
  }

  const nextHash = hashPassword(newPassword);
  const upd = db.getDb().prepare("UPDATE users SET password_hash = ? WHERE id = ? AND (password_hash IS NULL OR TRIM(password_hash) = '')").run(nextHash, user.id);
  if (upd.changes !== 1) {
    return res.status(400).json({ ok: false, error: '密码状态已变更，请刷新页面后重试' });
  }
  db.addAuditLog(user.id, 'password_set', `用户 ${user.username} 设置邮箱登录密码`, req.clientIp || req.ip, req.get('user-agent') || '');
  return res.json({ ok: true });
});

router.post('/api/tg-unbind', requireAuth, csrfProtection, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user || !user.telegram_id) return res.json({ ok: false, error: '当前未绑定 Telegram' });

  const cooldown = getAuditCooldownStatus(user.id, 'tg_unbind', TG_UNBIND_COOLDOWN_MS);
  if (cooldown.remainingMs > 0) {
    return res.json({
      ok: false,
      error: `每 7 天仅限自助换绑 1 次，还需等待 ${formatRemainingWait(cooldown.remainingMs)}`,
      remainingMs: cooldown.remainingMs,
      nextAllowedAt: formatDateTimeInTimeZone(cooldown.nextAllowedAt, 'Asia/Shanghai', true),
    });
  }

  db.unbindTelegram(user.id);
  db.addAuditLog(user.id, 'tg_unbind', '用户自助解绑/换绑 Telegram', req.clientIp || req.ip, req.get('user-agent') || '');

  let url = '';
  let command = '';
  try {
    const { generateBindToken, getBotUsername } = require('../services/tgbot');
    const botUsername = getBotUsername();
    if (botUsername) {
      const token = generateBindToken(user.id);
      url = `https://t.me/${botUsername}?start=bind_${token}`;
      command = `/bind ${token}`;
    }
  } catch (_) {}

  return res.json({ ok: true, url, command });
});

router.post('/api/tg-bind-token', requireAuth, csrfProtection, (req, res) => {
  const { generateBindToken, getBotUsername } = require('../services/tgbot');
  const botUsername = getBotUsername();
  if (!botUsername) return res.json({ ok: false, error: 'TG Bot 未配置' });
  const token = generateBindToken(req.user.id);
  res.json({ ok: true, url: `https://t.me/${botUsername}?start=bind_${token}`, command: `/bind ${token}` });
});

// 用户主动重置订阅链接 + 节点 UUID（自助换线，防滥用：每 24 小时限一次，基于审计日志持久判断）
router.post('/api/reset-subscription', requireAuth, csrfProtection, (req, res) => {
  const userId = req.user.id;
  const user = db.getUserById(userId);
  if (!user) return res.json({ ok: false, error: '用户不存在' });

  const cooldown = getAuditCooldownStatus(userId, 'sub_self_reset', SUB_RESET_INTERVAL_MS);
  if (cooldown.remainingMs > 0) {
    const waitH = Math.ceil(cooldown.remainingMs / 3600000);
    return res.json({ ok: false, error: `每天只能重置一次，请约 ${waitH} 小时后再试` });
  }

  const clientIp = req.clientIp || req.ip;
  try {
    const newToken = db.resetSubToken(userId);
    const rotated = db.rotateUserAllNodeUuids(userId);
    try { db.clearSubAccessWindow(userId, 24); } catch (_) {}
    db.addAuditLog(userId, 'sub_self_reset', `用户主动重置订阅+UUID: ${user.username} new=${String(newToken).slice(0, 8)} uuid=${rotated}`, clientIp, req.get('user-agent') || '');
    // 立即推送全节点配置，使旧 UUID 失效、新 UUID 生效（与系统自动重置一致）
    try { emitSyncAll(); } catch (_) {}
    return res.json({ ok: true, rotated });
  } catch (err) {
    logger.error({ err, userId }, '用户自助重置订阅失败');
    return res.json({ ok: false, error: '重置失败，请稍后再试' });
  }
});

router.get('/settings', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id) || req.user;
  res.render('settings', {
    user,
    userGroup: getGroup(user.trust_level),
    nonce: res.locals.nonce || '',
  });
});

router.get('/monitor', requireAuth, (req, res) => {
  res.render('monitor', { user: req.user, nonce: res.locals.nonce || '' });
});

module.exports = router;
