const TelegramBot = require('node-telegram-bot-api');
const crypto = require('crypto');
const db = require('./database');
const logger = require('./logger');
const { formatBytes } = require('../utils/formatBytes');
const { getGroupLabel } = require('../utils/userGroup');
const { getRegionEmoji } = require('../utils/regions');
const { getTzDateParts, shiftIsoDate, today, weekKey } = require('../utils/tgGame');
const { formatDateTimeInTimeZone, toSqlUtc, getShanghaiDayWindowUtc } = require('../utils/time');
const { buildOnlineAgentSet } = require('../utils/agentMap');
const { getOnlineCache, resolveOnlineSnapshot } = require('./health');
const agentWs = require('./agent-ws');
const farm = require('./farm');
const fortune = require('./fortune');

const TOKEN = process.env.TG_BOT_TOKEN;
let bot = null;
const DOMAIN = process.env.PANEL_DOMAIN || 'vip.sd';
let _botUsername = null;

const MENU = {
  checkin: '📌 签到',
  farm: '🌾 农场',
  shop: '🛍️ 商品',
  tickets: '🎫 工单',
  fortune: '🎋 求签',
  me: '👤 我的',
  sub: '🔗 订阅',
  bind: '🔐 绑定账号',
  help: 'ℹ️ 功能介绍',
  support: '🧭 面板入口',
};

const MY_ACTIONS = {
  checkin: 'tg:my:checkin',
  traffic: 'tg:my:traffic',
  nodes: 'tg:my:nodes',
  sub: 'tg:my:sub',
  shop: 'tg:my:shop',
  tickets: 'tg:my:tickets',
  admin: 'tg:my:admin',
  adminRefresh: 'tg:my:admin_refresh',
  adminTop: 'tg:my:admin_top',
  adminSecurity: 'tg:my:admin_sec',
  adminNodes: 'tg:my:admin_nodes',
  adminShop: 'tg:my:admin_shop',
};

function getNodeEmoji(name) {
  return getRegionEmoji(normalizeNodeName(name));
}

function getBotUsername() { return _botUsername; }

// ─── 工具函数 ───
function getUserByTgId(tgId) {
  return db.getDb().prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(tgId));
}

function getActorId(msg) {
  return msg?.actor?.id ?? msg?.from?.id ?? null;
}

function countCurrentStreak(userId, endDate = today()) {
  if (!db.getDb().prepare('SELECT 1 FROM tg_checkin WHERE user_id = ? AND date = ?').get(userId, endDate)) {
    return 0;
  }
  let streak = 1;
  for (let i = 1; i <= 365; i++) {
    const prev = shiftIsoDate(endDate, -i);
    const has = db.getDb().prepare('SELECT 1 FROM tg_checkin WHERE user_id = ? AND date = ?').get(userId, prev);
    if (!has) break;
    streak += 1;
  }
  return streak;
}

function isPrivateChat(msg) {
  return msg.chat.type === 'private';
}

function sendPrivateOnly(msg) {
  return bot.sendMessage(
    msg.chat.id,
    '🔒 该功能仅限私聊使用，请私聊我获取敏感信息。',
    { reply_to_message_id: msg.message_id }
  );
}

function chatOptions(msg, extra = {}) {
  return { ...extra };
}

function clearKeyboardOptions(extra = {}) {
  return {
    ...extra,
    reply_markup: { remove_keyboard: true },
  };
}

function isAdminUser(user) {
  return !!(user && Number(user.is_admin) === 1);
}

function myInlineKeyboard(user) {
  const base = getPanelUrl();
  const rows = [
    [
      { text: '📌 每日签到', callback_data: MY_ACTIONS.checkin },
      { text: '🌾 进入农场', web_app: { url: `${base}/farm-game` } },
    ],
    [
      { text: '🔗 我的订阅', callback_data: MY_ACTIONS.sub },
      { text: '📊 7天流量', callback_data: MY_ACTIONS.traffic },
    ],
    [
      { text: '🛍️ 商品兑换', callback_data: MY_ACTIONS.shop },
      { text: '🎫 工单支持', url: `${base}/tickets` },
    ],
  ];
  if (isAdminUser(user)) {
    rows.push([
      { text: '📡 节点状态', callback_data: MY_ACTIONS.nodes },
      { text: '🛠 管理总览', callback_data: MY_ACTIONS.admin },
    ]);
  }
  return { inline_keyboard: rows };
}

function getPanelUrl() {
  return `https://${DOMAIN}`;
}

function normalizeNodeName(name) {
  return String(name || '')
    .replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, '')
    .replace(/🏠/g, '')
    .trim();
}

function isFortuneEnabled() {
  try {
    if (process.env.FORTUNE_ENABLED === 'true') return true;
    return db.getSetting && db.getSetting('fortune_enabled') === 'true';
  } catch (_) {
    return false;
  }
}

function sendWelcome(msg, bound = !!getUserByTgId(getActorId(msg))) {
  const user = bound ? getUserByTgId(getActorId(msg)) : null;
  if (!bound || !user) {
    const text =
      '✨ <b>欢迎来到小姨子的诱惑</b>\n\n' +
      '请先绑定面板账号，解锁全部功能：\n' +
      '• <b>每日签到</b> — 随机领取 <b>1-5 GB</b> 流量 + <b>1-3 袋</b>肥料\n' +
      '• <b>商品兑换</b> — 用流量兑换农场种子、邀请码等\n' +
      '• <b>开心农场</b> — 青莲 8h / 宝莲 20h 收获更多流量\n' +
      '• <b>订阅与工单</b> — 一键获取订阅与实时通知\n\n' +
      '💡 请登录网站面板，在「设置 → Telegram」点击绑定。';
    return bot.sendMessage(msg.chat.id, text, {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: '🔐 前往面板绑定', url: `${getPanelUrl()}/settings#tg` }]] },
    });
  }

  const group = getGroupLabel(user.trust_level);
  const fortuneHint = isFortuneEnabled() ? '\n• /fortune — 月度灵签福利' : '';
  const adminHint = isAdminUser(user) ? '\n• /adminstats — 管理员运营总览' : '';
  const text =
    `✨ <b>欢迎回来，${escapeTgHtml(user.username)}</b>\n` +
    `🏷️ 当前等级：${escapeTgHtml(group)}\n\n` +
    `<b>快捷功能</b>\n` +
    `• /checkin — 每日签到随机领 <b>1-5 GB</b> 流量 + <b>1-3 袋</b>肥料\n` +
    `• /farm — 进入农场种菜收流量\n` +
    `• /shop — 流量兑换种子、邀请码\n` +
    `• /sub — 获取我的订阅链接\n` +
    `• /traffic — 查看最近 7 天流量\n` +
    `• /tickets — 工单支持与进度查询` +
    `${fortuneHint}${adminHint}\n\n` +
    `点击下方按钮即可直达 👇`;
  return bot.sendMessage(msg.chat.id, text, {
    parse_mode: 'HTML',
    reply_markup: myInlineKeyboard(user),
  });
}

function escapeTgHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getAdminDailyStats() {
  const d = db.getDb();
  const day = today();
  const yesterday = shiftIsoDate(day, -1);
  const monthPrefix = day.slice(0, 7);
  const monthStart = `${monthPrefix}-01`;
  const { startSql, endSql } = getShanghaiDayWindowUtc(day);
  const nowSql = toSqlUtc(new Date());
  const last24hSql = toSqlUtc(new Date(Date.now() - 24 * 3600 * 1000));

  // 签到人数 + 理论种子权重（保留字段供单测校验）
  const checkin = d.prepare(`
    SELECT
      COUNT(*) AS users,
      COALESCE(SUM(c.amount), 0) AS bytes,
      COALESCE(SUM(
        CASE
          WHEN u.trust_level >= 3 THEN 4
          WHEN u.trust_level >= 2 THEN 3
          WHEN u.trust_level >= 1 THEN 2
          ELSE 1
        END
      ), 0) AS seeds
    FROM tg_checkin c
    JOIN users u ON u.id = c.user_id
    WHERE c.date = ?
  `).get(day);

  // 注册用户及账号状态（使用 UTC 窗口查询，可走索引）
  let userAgg;
  try {
    userAgg = d.prepare(`
      SELECT
        COUNT(*) AS totalUsers,
        COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END), 0) AS newUsers,
        COALESCE(SUM(CASE WHEN telegram_id IS NOT NULL AND telegram_id != '' THEN 1 ELSE 0 END), 0) AS bindUsers,
        COALESCE(SUM(CASE WHEN COALESCE(is_blocked, 0) = 1 THEN 1 ELSE 0 END), 0) AS blockedUsers,
        COALESCE(SUM(CASE WHEN COALESCE(is_blocked, 0) = 0 AND COALESCE(is_frozen, 0) = 1 THEN 1 ELSE 0 END), 0) AS frozenUsers,
        COALESCE(SUM(CASE WHEN last_login >= ? THEN 1 ELSE 0 END), 0) AS login24hUsers
      FROM users
    `).get(startSql, endSql, last24hSql);
  } catch (_) {
    userAgg = d.prepare(`
      SELECT
        COUNT(*) AS totalUsers,
        COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END), 0) AS newUsers,
        COALESCE(SUM(CASE WHEN telegram_id IS NOT NULL AND telegram_id != '' THEN 1 ELSE 0 END), 0) AS bindUsers,
        COALESCE(SUM(CASE WHEN COALESCE(is_blocked, 0) = 1 THEN 1 ELSE 0 END), 0) AS blockedUsers,
        COALESCE(SUM(CASE WHEN COALESCE(is_blocked, 0) = 0 AND COALESCE(is_frozen, 0) = 1 THEN 1 ELSE 0 END), 0) AS frozenUsers
      FROM users
    `).get(startSql, endSql);
  }
  const totalUsers = Number(userAgg?.totalUsers || 0);
  const blockedUsers = Number(userAgg?.blockedUsers || 0);
  const frozenUsers = Number(userAgg?.frozenUsers || 0);
  const activeUsers = Math.max(0, totalUsers - blockedUsers - frozenUsers);
  const login24hUsers = Number(userAgg?.login24hUsers || 0);

  // 节点与实时在线 + Agent 失联检测
  let allNodes = [];
  try { allNodes = db.getAllNodes() || []; } catch (_) {}
  const totalNodes = allNodes.length;
  const onlineNodes = allNodes.filter((n) => n.is_active).length;
  const offlineNodeNames = allNodes.filter((n) => !n.is_active).map((n) => n.name || `#${n.id}`);

  let onlineUsers = 0;
  let agentOnlineCount = 0;
  let agentDisconnectedNames = [];
  try {
    const onlineAgents = buildOnlineAgentSet(agentWs.getConnectedAgents(), allNodes);
    agentOnlineCount = onlineAgents.size;
    agentDisconnectedNames = allNodes
      .filter((n) => n.is_active && !onlineAgents.has(Number(n.id)))
      .map((n) => n.name || `#${n.id}`);
    if (typeof resolveOnlineSnapshot === 'function') {
      onlineUsers = resolveOnlineSnapshot(allNodes).totalOnline;
    } else {
      const onlineCache = getOnlineCache();
      const nodeUsersMap = onlineCache?.full?.nodeUsers;
      if (nodeUsersMap instanceof Map) {
        const activeSet = new Set();
        for (const n of allNodes) {
          if (!n.is_active) continue;
          const setOnNode = nodeUsersMap.get(Number(n.id));
          if (setOnNode) {
            for (const uid of setOnNode) activeSet.add(Number(uid));
          }
        }
        onlineUsers = activeSet.size;
      } else {
        onlineUsers = Number(onlineCache?.summary?.online || 0);
      }
    }
  } catch (_) {}

  // 整站流量（今日 / 昨日 / 本月 / 累计）+ 今日用流人数 + 今日 Top10
  const todayT = db.getTodayTraffic() || { total_up: 0, total_down: 0 };
  const globalT = db.getGlobalTraffic() || { total_up: 0, total_down: 0 };
  const yestT = d.prepare('SELECT COALESCE(SUM(uplink), 0) AS up, COALESCE(SUM(downlink), 0) AS down FROM traffic_daily WHERE date = ?').get(yesterday);
  const monthT = d.prepare('SELECT COALESCE(SUM(uplink), 0) AS up, COALESCE(SUM(downlink), 0) AS down FROM traffic_daily WHERE date >= ? AND date <= ?').get(monthStart, day);

  let todayTrafficUsers = 0;
  let todayTopUsers = [];
  try {
    const tuRow = d.prepare(`
      SELECT COUNT(DISTINCT user_id) AS c
      FROM traffic_daily
      WHERE date = ? AND (uplink + downlink) > 0
    `).get(day);
    todayTrafficUsers = Number(tuRow?.c || 0);
    todayTopUsers = d.prepare(`
      SELECT t.user_id,
             COALESCE(u.username, '#' || t.user_id) AS username,
             SUM(t.uplink + t.downlink) AS bytes
      FROM traffic_daily t
      LEFT JOIN users u ON u.id = t.user_id
      WHERE t.date = ?
      GROUP BY t.user_id
      HAVING bytes > 0
      ORDER BY bytes DESC
      LIMIT 10
    `).all(day).map((r) => ({
      userId: Number(r.user_id),
      username: String(r.username || `#${r.user_id}`),
      bytes: Number(r.bytes || 0),
    }));
  } catch (_) {}

  // 小游戏活跃（本月灵签 + 今日偷菜 + 当前种植地块）
  let monthFortuneDraws = 0;
  let monthFortuneBonusBytes = 0;
  try {
    const fr = d.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(bonus_bytes), 0) AS b FROM tg_fortune_draws WHERE month = ?').get(monthPrefix);
    monthFortuneDraws = Number(fr?.c || 0);
    monthFortuneBonusBytes = Number(fr?.b || 0);
  } catch (_) {}

  let todaySteals = 0;
  try {
    const sr = d.prepare('SELECT COUNT(*) AS c FROM tg_farm_steals WHERE day = ?').get(day);
    todaySteals = Number(sr?.c || 0);
  } catch (_) {}

  let plantingPlots = 0;
  let dewPlots = 0;
  let lotusPlots = 0;
  try {
    const pr = d.prepare(`
      SELECT COUNT(*) AS c,
             COALESCE(SUM(CASE WHEN crop = 'dew_lotus' THEN 1 ELSE 0 END), 0) AS dew,
             COALESCE(SUM(CASE WHEN crop != 'dew_lotus' THEN 1 ELSE 0 END), 0) AS lotus
      FROM tg_farm_plots
    `).get();
    plantingPlots = Number(pr?.c || 0);
    dewPlots = Number(pr?.dew || 0);
    lotusPlots = Number(pr?.lotus || 0);
  } catch (_) {}

  // 商品与邀请码库存池统计
  let shopItemCount = 0;
  let todayShopOrders = 0;
  let todayShopSpentGb = 0;
  let pendingShopOrders = 0;
  let invitePoolAvailable = 0;
  let shopItemSnapshots = [];
  try {
    shopItemCount = Number(d.prepare('SELECT COUNT(*) AS c FROM shop_items WHERE enabled = 1').get()?.c || 0);
    const so = d.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END), 0) AS todayOrders,
        COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN total_price_gb ELSE 0 END), 0) AS todaySpent,
        COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pendingOrders
      FROM shop_orders
    `).get(startSql, endSql, startSql, endSql);
    todayShopOrders = Number(so?.todayOrders || 0);
    todayShopSpentGb = Math.round(Number(so?.todaySpent || 0) * 100) / 100;
    pendingShopOrders = Number(so?.pendingOrders || 0);
    invitePoolAvailable = Number(d.prepare(`
      SELECT COUNT(*) AS c
      FROM shop_cdk_pool p
      JOIN shop_items i ON i.id = p.item_id
      WHERE i.type = 'invite_code' AND p.status = 'available'
    `).get()?.c || 0);
    const rawItems = d.prepare('SELECT id, name, icon, type, price_gb, stock, enabled FROM shop_items ORDER BY sort_order ASC, id ASC LIMIT 10').all();
    shopItemSnapshots = rawItems.map((it) => {
      let avail = Number(it.stock);
      if (it.type === 'cdk' || it.type === 'invite_code') {
        avail = Number(d.prepare("SELECT COUNT(*) AS c FROM shop_cdk_pool WHERE item_id = ? AND status = 'available'").get(it.id)?.c || 0);
      }
      const sold = Number(d.prepare("SELECT COALESCE(SUM(qty), 0) AS c FROM shop_orders WHERE item_id = ? AND status IN ('delivered', 'pending')").get(it.id)?.c || 0);
      return { id: it.id, name: it.name, icon: it.icon || '📦', type: it.type, priceGb: Number(it.price_gb || 0), avail, sold, enabled: !!it.enabled };
    });
  } catch (_) {}

  // 工单统计
  let openTickets = 0;
  let repliedTickets = 0;
  let todayTickets = 0;
  let pendingTicketList = [];
  try {
    const tr = d.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0) AS openCount,
        COALESCE(SUM(CASE WHEN status = 'replied' THEN 1 ELSE 0 END), 0) AS repliedCount,
        COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END), 0) AS todayCount
      FROM tickets
    `).get(startSql, endSql);
    openTickets = Number(tr?.openCount || 0);
    repliedTickets = Number(tr?.repliedCount || 0);
    todayTickets = Number(tr?.todayCount || 0);
    if (openTickets > 0) {
      pendingTicketList = d.prepare(`
        SELECT t.ticket_no, t.title, COALESCE(u.username, '#' || t.user_id) AS username
        FROM tickets t
        LEFT JOIN users u ON u.id = t.user_id
        WHERE t.status = 'open'
        ORDER BY t.last_message_at DESC, t.id DESC
        LIMIT 5
      `).all();
    }
  } catch (_) {}

  // 订阅风控 & 多节点并发观察（今日）
  let todaySubAllows = 0;
  let todaySubDenies = 0;
  let todaySubAutoResets = 0;
  let todaySubDenyReasons = [];
  try {
    const sr = d.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN result = 'allow' THEN 1 ELSE 0 END), 0) AS allows,
        COALESCE(SUM(CASE WHEN result = 'deny' THEN 1 ELSE 0 END), 0) AS denies,
        COALESCE(SUM(CASE WHEN reason = 'token_auto_reset_ua' THEN 1 ELSE 0 END), 0) AS resets
      FROM sub_access_event
      WHERE created_at >= ? AND created_at < ?
    `).get(startSql, endSql);
    todaySubAllows = Number(sr?.allows || 0);
    todaySubDenies = Number(sr?.denies || 0);
    todaySubAutoResets = Number(sr?.resets || 0);
    if (todaySubDenies > 0) {
      todaySubDenyReasons = d.prepare(`
        SELECT reason, COUNT(*) AS cnt
        FROM sub_access_event
        WHERE created_at >= ? AND created_at < ? AND result = 'deny'
        GROUP BY reason
        ORDER BY cnt DESC
        LIMIT 5
      `).all(startSql, endSql).map((r) => ({ reason: String(r.reason || 'unknown'), count: Number(r.cnt || 0) }));
    }
  } catch (_) {}

  let todayObserveEvents = 0;
  try {
    const or = d.prepare('SELECT COUNT(*) AS c FROM user_multi_node_observe_event WHERE created_at >= ? AND created_at < ?').get(startSql, endSql);
    todayObserveEvents = Number(or?.c || 0);
  } catch (_) {}

  // 邀请码统计
  let inviteEnabled = true;
  try { inviteEnabled = db.getSetting?.('invite_registration_enabled') !== 'false'; } catch (_) {}
  let todayInviteCreated = 0;
  let todayInviteRedeemed = 0;
  let activeInviteCodes = 0;
  try {
    const ir = d.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END), 0) AS createdToday,
        COALESCE(SUM(CASE WHEN used_at >= ? AND used_at < ? THEN 1 ELSE 0 END), 0) AS usedToday,
        COALESCE(SUM(CASE WHEN used_at IS NULL AND expires_at > ? THEN 1 ELSE 0 END), 0) AS activeCount
      FROM invite_codes
    `).get(startSql, endSql, startSql, endSql, nowSql);
    todayInviteCreated = Number(ir?.createdToday || 0);
    todayInviteRedeemed = Number(ir?.usedToday || 0);
    activeInviteCodes = Number(ir?.activeCount || 0);
  } catch (_) {}

  return {
    day,
    updatedAt: formatDateTimeInTimeZone(new Date(), 'Asia/Shanghai', true) || day,
    totalNodes,
    onlineNodes,
    offlineNodeNames,
    agentOnlineCount,
    agentDisconnectedNames,
    onlineUsers,
    totalUsers,
    newUsers: Number(userAgg?.newUsers || 0),
    bindUsers: Number(userAgg?.bindUsers || 0),
    activeUsers,
    frozenUsers,
    blockedUsers,
    login24hUsers,
    checkinUsers: Number(checkin?.users || 0),
    checkinBytes: Number(checkin?.bytes || 0),
    checkinSeeds: Number(checkin?.seeds || 0),
    plantingPlots,
    dewPlots,
    lotusPlots,
    shopItemCount,
    todayShopOrders,
    todayShopSpentGb,
    pendingShopOrders,
    invitePoolAvailable,
    shopItemSnapshots,
    monthFortuneDraws,
    monthFortuneBonusBytes,
    todaySteals,
    todayTrafficBytes: (todayT.total_up || 0) + (todayT.total_down || 0),
    yesterdayTrafficBytes: (yestT?.up || 0) + (yestT?.down || 0),
    monthTrafficBytes: (monthT?.up || 0) + (monthT?.down || 0),
    globalTrafficBytes: (globalT.total_up || 0) + (globalT.total_down || 0),
    todayTrafficUsers,
    todayTopUsers,
    openTickets,
    repliedTickets,
    todayTickets,
    pendingTicketList,
    todaySubAllows,
    todaySubDenies,
    todaySubAutoResets,
    todaySubDenyReasons,
    todayObserveEvents,
    inviteEnabled,
    todayInviteCreated,
    todayInviteRedeemed,
    activeInviteCodes,
  };
}

const SUB_DENY_REASON_LABELS = {
  token_auto_reset_ua: '24h UA超限自动重置',
  unknown_ua: '未知客户端拦截',
  token_rate_limited: '单Token限流',
  token_temporarily_blocked: 'Token临时封禁',
  token_abuse_detected: '多IP滥用拦截',
  ip_rate_limited: 'IP限流',
  empty_ua: '空UA拦截',
  invalid_token: '无效Token',
};

function formatNodeStatusLine(stats) {
  if (stats.totalNodes === 0) return '暂无节点';
  const issues = [];
  if (stats.offlineNodeNames.length > 0) {
    const preview = stats.offlineNodeNames.slice(0, 4).map(escapeTgHtml).join('、');
    const extra = stats.offlineNodeNames.length > 4 ? ` 等${stats.offlineNodeNames.length}台` : '';
    issues.push(`🔴 离线: ${preview}${extra}`);
  }
  const disc = stats.agentDisconnectedNames || [];
  if (disc.length > 0) {
    const preview = disc.slice(0, 4).map(escapeTgHtml).join('、');
    const extra = disc.length > 4 ? ` 等${disc.length}台` : '';
    issues.push(`🟠 Agent失联: ${preview}${extra}`);
  }
  if (issues.length === 0) {
    return `🟢 ${stats.onlineNodes} / ${stats.totalNodes} 全部在线`;
  }
  return `⚠️ ${stats.onlineNodes} / ${stats.totalNodes} 启用（${issues.join(' | ')}）`;
}

function formatAdminStatsMessage(stats, view = 'overview') {
  const panelUrl = getPanelUrl();

  if (view === 'top') {
    const topLines = (stats.todayTopUsers || []).length
      ? stats.todayTopUsers.map((u, i) => `${i + 1}. <b>${escapeTgHtml(u.username)}</b> — ${formatBytes(u.bytes)}`).join('\n')
      : '今日暂无用户流量记录';
    const text = [
      '🔥 <b>今日流量 Top10</b>',
      `🕒 ${escapeTgHtml(stats.updatedAt)}（北京）`,
      '',
      `• 今日整站：<b>${formatBytes(stats.todayTrafficBytes)}</b>（用流 ${stats.todayTrafficUsers} 人）`,
      '',
      topLines,
    ].join('\n');
    return {
      text,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🔄 刷新Top10', callback_data: MY_ACTIONS.adminTop },
            { text: '← 返回总览', callback_data: MY_ACTIONS.adminRefresh },
          ],
          [{ text: '🖥 打开管理后台', url: `${panelUrl}/admin#traffic` }],
        ],
      },
    };
  }

  if (view === 'security') {
    const tkLines = (stats.pendingTicketList || []).length
      ? stats.pendingTicketList.map((t) => `• [<code>${escapeTgHtml(t.ticket_no)}</code>] ${escapeTgHtml(t.username)}：${escapeTgHtml(t.title)}`).join('\n')
      : '暂无待处理工单';
    const denyLines = (stats.todaySubDenyReasons || []).length
      ? stats.todaySubDenyReasons.map((r) => `• ${escapeTgHtml(SUB_DENY_REASON_LABELS[r.reason] || r.reason)}：${r.count} 次`).join('\n')
      : '今日暂无订阅拦截';
    const text = [
      '🛡️ <b>工单与风控明细（今日）</b>',
      `🕒 ${escapeTgHtml(stats.updatedAt)}（北京）`,
      '',
      `<b>🎫 待处理工单（${stats.openTickets} 单 · 已回复 ${stats.repliedTickets} 单）</b>`,
      tkLines,
      '',
      `<b>🔐 订阅风控（放行 ${stats.todaySubAllows} · 拦截 ${stats.todaySubDenies}）</b>`,
      denyLines,
      '',
      `• 多节点并发观察（今日）：${stats.todayObserveEvents} 次`,
      `• 邀请码：今日兑换 ${stats.todayInviteCreated} · 已用 ${stats.todayInviteRedeemed} · 可用余量 ${stats.activeInviteCodes}`,
    ].join('\n');
    return {
      text,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🔄 刷新明细', callback_data: MY_ACTIONS.adminSecurity },
            { text: '← 返回总览', callback_data: MY_ACTIONS.adminRefresh },
          ],
          [
            { text: '🎫 处理工单', url: `${panelUrl}/admin#tickets` },
            { text: '🛡️ 安全中心', url: `${panelUrl}/admin#abuse` },
          ],
        ],
      },
    };
  }

  if (view === 'nodes') {
    const offList = stats.offlineNodeNames || [];
    const discList = stats.agentDisconnectedNames || [];
    const offBlock = offList.length
      ? offList.map((n) => `• 🔴 ${escapeTgHtml(n)}`).join('\n')
      : '无停用/离线节点';
    const discBlock = discList.length
      ? discList.map((n) => `• 🟠 ${escapeTgHtml(n)}`).join('\n')
      : '已启用节点 Agent 全部在线';
    const text = [
      '📡 <b>节点与 Agent 明细</b>',
      `🕒 ${escapeTgHtml(stats.updatedAt)}（北京）`,
      '',
      `• 节点启用：${stats.onlineNodes} / ${stats.totalNodes} | Agent 在线：${stats.agentOnlineCount} | 实时在线：${stats.onlineUsers} 人`,
      '',
      `<b>🔴 停用 / 离线节点（${offList.length}）</b>`,
      offBlock,
      '',
      `<b>🟠 已启用但 Agent 失联（${discList.length}）</b>`,
      discBlock,
    ].join('\n');
    return {
      text,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🔄 刷新节点', callback_data: MY_ACTIONS.adminNodes },
            { text: '← 返回总览', callback_data: MY_ACTIONS.adminRefresh },
          ],
          [{ text: '🌐 管理节点', url: `${panelUrl}/admin#nodes` }],
        ],
      },
    };
  }

  if (view === 'shop') {
    const snap = stats.shopItemSnapshots || [];
    const itemLines = snap.length
      ? snap.map((it) => {
          const st = it.enabled ? '' : '[下架] ';
          const stockText = it.avail < 0 ? '不限' : `余 ${it.avail}`;
          return `• ${escapeTgHtml(it.icon)} ${st}<b>${escapeTgHtml(it.name)}</b> — <code>${it.priceGb} GB</code>（${stockText} · 已售 ${it.sold}）`;
        }).join('\n')
      : '暂无商品';
    const text = [
      '🛍️ <b>商品与订单明细</b>',
      `🕒 ${escapeTgHtml(stats.updatedAt)}（北京）`,
      '',
      `• 上架商品：${stats.shopItemCount || 0} 件`,
      `• 今日订单：<b>${stats.todayShopOrders || 0}</b> 单（回收 <b>${stats.todayShopSpentGb || 0} GB</b>）`,
      `• 待人工发货：${stats.pendingShopOrders > 0 ? '🟠 ' : ''}<b>${stats.pendingShopOrders || 0}</b> 单`,
      `• 邀请码库存池：余 <b>${stats.invitePoolAvailable || 0}</b> 个`,
      '',
      '<b>📦 商品列表</b>',
      itemLines,
    ].join('\n');
    return {
      text,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🔄 刷新商品', callback_data: MY_ACTIONS.adminShop },
            { text: '← 返回总览', callback_data: MY_ACTIONS.adminRefresh },
          ],
          [{ text: '🛍️ 管理商品', url: `${panelUrl}/admin#shop` }],
        ],
      },
    };
  }

  const nodeLine = formatNodeStatusLine(stats);
  const top3 = (stats.todayTopUsers || []).slice(0, 3);
  const top3Line = top3.length
    ? `• 今日 Top3：${top3.map((u) => `${escapeTgHtml(u.username)}(${formatBytes(u.bytes)})`).join(' · ')}`
    : null;
  const ticketBadge = stats.openTickets > 0 ? '🔴 ' : '';
  const pendingShopBadge = stats.pendingShopOrders > 0 ? ` · 🟠待发货 <b>${stats.pendingShopOrders}</b>` : '';
  const checkinBytes = Number(stats.checkinBytes || 0);
  const checkinGb = checkinBytes > 0
    ? +((checkinBytes / 1073741824).toFixed(1).replace(/\.0$/, ''))
    : 0;
  const plotDetail = (stats.dewPlots || stats.lotusPlots) ? `（青莲 ${stats.dewPlots} · 宝莲 ${stats.lotusPlots}）` : '';

  const lines = [
    '🛠 <b>管理总览</b>',
    `🕒 ${escapeTgHtml(stats.updatedAt)}（北京）`,
    '',
    '<b>📡 节点与实时在线</b>',
    `• 节点状态：${nodeLine}`,
    `• 实时在线：<b>${stats.onlineUsers}</b> 人（Agent ${stats.agentOnlineCount}/${stats.totalNodes} · 今日用流 ${stats.todayTrafficUsers} 人）`,
    '',
    '<b>👥 用户与农场</b>',
    `• 注册用户：${stats.totalUsers} 人（今日 +${stats.newUsers} · 24h登录 ${stats.login24hUsers} · TG绑定 ${stats.bindUsers}）`,
    `• 账号状态：正常 ${stats.activeUsers} · 冻结 ${stats.frozenUsers} · 封禁 ${stats.blockedUsers}`,
    `• 今日农场：签到 ${stats.checkinUsers} 人（+${checkinGb} GB） · 在种 ${stats.plantingPlots} 块${plotDetail} · 偷菜 ${stats.todaySteals} 次`,
  ];
  if (isFortuneEnabled()) {
    lines.push(`• 本月灵签：${stats.monthFortuneDraws} 次（+${formatBytes(stats.monthFortuneBonusBytes)}）`);
  }
  lines.push(
    '',
    '<b>🛍️ 商品与邀请码（今日）</b>',
    `• 商品订单：<b>${stats.todayShopOrders || 0}</b> 单（回收 ${stats.todayShopSpentGb || 0} GB）${pendingShopBadge}`,
    `• 邀请码：库存池余 <b>${stats.invitePoolAvailable || 0}</b> · 今日售出 ${stats.todayInviteCreated} · 已注册 ${stats.todayInviteRedeemed} · 已兑未用 ${stats.activeInviteCodes}`,
    '',
    '<b>🎫 工单与风控（今日）</b>',
    `• 工单状态：${ticketBadge}待处理 <b>${stats.openTickets}</b> · 已回复 ${stats.repliedTickets} · 今日 +${stats.todayTickets}`,
    `• 订阅风控：放行 ${stats.todaySubAllows} · 拦截 ${stats.todaySubDenies}（自动重置 ${stats.todaySubAutoResets}）· 并发观察 ${stats.todayObserveEvents}`,
    '',
    '<b>📊 流量概览</b>',
    `• 今日整站：<b>${formatBytes(stats.todayTrafficBytes)}</b>（昨日 ${formatBytes(stats.yesterdayTrafficBytes)}）`
  );
  if (top3Line) lines.push(top3Line);
  lines.push(`• 本月 / 累计：${formatBytes(stats.monthTrafficBytes)} / ${formatBytes(stats.globalTrafficBytes)}`);

  const reply_markup = {
    inline_keyboard: [
      [
        { text: '🔄 刷新数据', callback_data: MY_ACTIONS.adminRefresh },
        { text: stats.openTickets > 0 ? `🎫 处理工单(${stats.openTickets})` : '🎫 查看工单', url: `${panelUrl}/admin#tickets` },
        { text: '🖥 管理后台', url: `${panelUrl}/admin` },
      ],
      [
        { text: '🔥 流量Top10', callback_data: MY_ACTIONS.adminTop },
        { text: '🛡️ 风控/工单', callback_data: MY_ACTIONS.adminSecurity },
        { text: '📡 节点明细', callback_data: MY_ACTIONS.adminNodes },
      ],
      [
        { text: stats.pendingShopOrders > 0 ? `🛍️ 商品明细(待发${stats.pendingShopOrders})` : '🛍️ 商品明细', callback_data: MY_ACTIONS.adminShop },
        { text: '⚙️ 管理商品', url: `${panelUrl}/admin#shop` },
      ],
    ],
  };
  return { text: lines.join('\n'), reply_markup };
}

async function handleAdminStats(msg, { edit = false, view = 'overview' } = {}) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);
  if (!isAdminUser(user)) return bot.sendMessage(msg.chat.id, '⛔ 仅管理员可查看这个入口', chatOptions(msg));

  const stats = getAdminDailyStats();
  const { text, reply_markup } = formatAdminStatsMessage(stats, view);
  if (edit && msg.message_id) {
    try {
      return await bot.editMessageText(text, {
        chat_id: msg.chat.id,
        message_id: msg.message_id,
        parse_mode: 'HTML',
        reply_markup,
      });
    } catch (err) {
      if (String(err?.message || '').includes('message is not modified')) return null;
      throw err;
    }
  }
  return bot.sendMessage(
    msg.chat.id,
    text,
    chatOptions(msg, { parse_mode: 'HTML', reply_markup })
  );
}

function sendBindPrompt(msg) {
  const panelUrl = getPanelUrl();
  return bot.sendMessage(
    msg.chat.id,
    `🔐 请先绑定账号\n\n1. 登录面板：${panelUrl}\n2. 点击个人页里的 Telegram 图标\n3. 跳转机器人后完成绑定`,
    clearKeyboardOptions()
  );
}

// 签到时若用户因长期未签到被冻结，自动解冻
function _tryUnfreezeAfterCheckin(userId) {
  const user = db.getUserById(userId);
  if (user && user.is_frozen && user.freeze_reason === 'tg_inactive') {
    db.unfreezeUser(userId);
    db.addAuditLog(null, 'tg_inactive_unfreeze', `签到后自动解冻: ${user.username}`, 'system');
    try { require('./configEvents').emitSyncAll(); } catch (_) {}
  }
}

function runCheckin(userId, d, bytes) {
  const stmtInsert = db.getDb().prepare('INSERT OR IGNORE INTO tg_checkin (user_id, date, amount) VALUES (?, ?, ?)');
  const stmtUser = db.getDb().prepare('SELECT id, username, trust_level, traffic_limit FROM users WHERE id = ?');
  const stmtTraffic = db.getDb().prepare('UPDATE users SET traffic_limit = ? WHERE id = ?');
  const stmtCheckins = db.getDb().prepare('SELECT COUNT(*) as c FROM tg_checkin WHERE user_id = ?');
  const stmtSetGroup = db.getDb().prepare('UPDATE users SET trust_level = ? WHERE id = ?');
  const stmtAudit = db.getDb().prepare("INSERT INTO audit_log (user_id, action, detail, ip, created_at) VALUES (?, ?, ?, ?, datetime('now'))");

  return db.getDb().transaction(() => {
    const user = stmtUser.get(userId);
    if (!user) return { ok: false, reason: 'missing_user' };
    const inserted = stmtInsert.run(userId, d, bytes);
    if (!inserted.changes) return { ok: false, reason: 'already_checked_in' };

    if (user.traffic_limit >= 0) {
      stmtTraffic.run(Math.max(0, user.traffic_limit + bytes), userId);
    }

    const totalCheckins = stmtCheckins.get(userId).c;
    const currentLevel = user.trust_level || 0;
    let newLevel = currentLevel;
    if (totalCheckins >= 30 && currentLevel < 3) newLevel = 3;
    else if (totalCheckins >= 15 && currentLevel < 2) newLevel = 2;
    else if (totalCheckins >= 7 && currentLevel < 1) newLevel = 1;

    if (newLevel > currentLevel) {
      const groupLabel = getGroupLabel(newLevel);
      stmtSetGroup.run(newLevel, userId);
      stmtAudit.run(userId, 'set_group', `累计签到${totalCheckins}天自动升级: ${groupLabel}`, 'tg_checkin');
    }

    return { ok: true, totalCheckins, currentLevel, newLevel };
  })();
}

const DAILY_CHECKIN_MIN_GB = 1;
const DAILY_CHECKIN_MAX_GB = 5;
const DAILY_CHECKIN_GB = DAILY_CHECKIN_MAX_GB; // 兼容旧引用
const DAILY_CHECKIN_BYTES = DAILY_CHECKIN_GB * 1073741824;

function rollDailyCheckinGb(min = DAILY_CHECKIN_MIN_GB, max = DAILY_CHECKIN_MAX_GB) {
  const lo = Math.max(1, Math.floor(Number(min) || 1));
  const hi = Math.max(lo, Math.floor(Number(max) || lo));
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

function executeCheckinForUser(user) {
  if (!user || !user.id) return { ok: false, error: '用户不存在' };
  if (user.is_blocked) return { ok: false, error: '账号已被封禁' };
  if (!user.telegram_id) {
    return { ok: false, unboundTg: true, error: '请先绑定 Telegram 账号后再进行签到' };
  }

  const d = today();
  const totalCheckinsBefore = db.getDb().prepare('SELECT COUNT(*) as c FROM tg_checkin WHERE user_id = ?').get(user.id).c;
  const streakBefore = countCurrentStreak(user.id, d);
  // 每日随机发放 1-5 GB 流量 + 随机 1-3 袋农场肥料
  const rolledGb = rollDailyCheckinGb();
  const rolledBytes = rolledGb * 1073741824;
  const result = runCheckin(user.id, d, rolledBytes);
  if (result.ok) { _tryUnfreezeAfterCheckin(user.id); }
  if (!result.ok) {
    const text = `📌 今天已经签到过了\n\n🔥 连续签到：${streakBefore} 天\n📦 累计签到：${totalCheckinsBefore} 天\n💡 明日再来签到随机领 ${DAILY_CHECKIN_MIN_GB}-${DAILY_CHECKIN_MAX_GB} GB 流量与 1-3 袋肥料～`;
    return {
      ok: false,
      alreadyCheckedIn: true,
      streak: streakBefore,
      totalCheckins: totalCheckinsBefore,
      message: text,
      error: '今天已经签到过了',
    };
  }

  // 每日签到随机赠送 1-3 袋农场肥料（背包上限 100 袋，每袋加速 2 小时）
  let fertilizerGranted = 0;
  let fertilizerCount = 0;
  let fertilizerCap = 100;
  let fertilizerCapped = false;
  let fertLine = '';
  try {
    const farm = require('./farm');
    farm.ensureTables();
    fertilizerCap = farm.FERTILIZER_CAP;
    const rolled = farm.rollDailyFertilizer();
    const fertRes = farm.addFertilizer(user.id, rolled, farm.FERTILIZER_CAP);
    fertilizerGranted = fertRes.added;
    fertilizerCount = fertRes.count;
    fertilizerCapped = fertRes.capped;
    if (fertilizerGranted > 0) {
      const capNote = fertilizerCapped ? '，背包已满' : '';
      fertLine = `\n🧪 农场肥料：+${fertilizerGranted} 袋（当前 ${fertilizerCount}/${farm.FERTILIZER_CAP}${capNote}，每袋减 ${farm.FERTILIZER_REDUCE_HOURS} 小时）`;
    } else if (fertilizerCapped) {
      fertLine = `\n🧪 农场肥料：背包已满（${fertilizerCount}/${farm.FERTILIZER_CAP}）`;
    }
  } catch (_) {}

  const updatedUser = db.getUserById(user.id);
  const isInfinite = !!updatedUser && updatedUser.traffic_limit < 0;
  const streak = countCurrentStreak(user.id, d);
  const upgradeMsg = result.newLevel > result.currentLevel ? `\n🎊 用户组升级：${getGroupLabel(result.newLevel)}` : '';

  let progressLine = '';
  const effectiveLevel = result.newLevel > result.currentLevel ? result.newLevel : result.currentLevel;
  if (effectiveLevel < 1) progressLine = `📈 距离升级 🌿 VIP 还需签到 ${Math.max(0, 7 - result.totalCheckins)} 天`;
  else if (effectiveLevel < 2) progressLine = `📈 距离升级 👑 SVIP 还需签到 ${Math.max(0, 15 - result.totalCheckins)} 天`;
  else if (effectiveLevel < 3) progressLine = `📈 距离升级 💎 SSVIP 还需签到 ${Math.max(0, 30 - result.totalCheckins)} 天`;
  else progressLine = '🏆 已达最高等级 💎 SSVIP';

  const grantLine = isInfinite
    ? '🎁 已记录今日签到（无限流量无需追加配额）'
    : `🎁 获得流量：+${rolledGb} GB`;

  const text = `📌 今日签到成功\n\n${grantLine}${fertLine}\n🔥 连续签到：${streak} 天\n📦 累计签到：${result.totalCheckins} 天${upgradeMsg}\n\n${progressLine}\n\n🛍️ 前往面板「商品」可兑换农场种子、邀请码等好礼`;
  return {
    ok: true,
    alreadyCheckedIn: false,
    streak,
    totalCheckins: result.totalCheckins,
    grantedGb: isInfinite ? 0 : rolledGb,
    grantedBytes: isInfinite ? 0 : rolledBytes,
    infinite: isInfinite,
    fertilizerGranted,
    fertilizerCount,
    fertilizerCap,
    fertilizerCapped,
    fertLine,
    upgraded: result.newLevel > result.currentLevel,
    newGroupLabel: result.newLevel > result.currentLevel ? getGroupLabel(result.newLevel) : null,
    progressLine,
    grantLine,
    message: text,
  };
}

function handleCheckin(msg) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);
  const res = executeCheckinForUser(user);
  const base = getPanelUrl();
  return bot.sendMessage(msg.chat.id, res.message || res.error || '签到失败', chatOptions(msg, {
    reply_markup: {
      inline_keyboard: [[
        { text: '🛍️ 商品兑换', callback_data: MY_ACTIONS.shop },
        { text: '🌾 进入农场', web_app: { url: `${base}/farm-game` } },
      ]],
    },
  }));
}

function handleMe(msg) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);

  const traffic = db.getUserTraffic(user.id);
  const used = (traffic.total_up || 0) + (traffic.total_down || 0);
  const billedUsed = traffic.billed_total != null ? traffic.billed_total : used;
  const limit = user.traffic_limit;
  const remaining = limit < 0 ? -1 : Math.max(0, limit - billedUsed);
  const status = user.is_frozen ? '❄️ 已冻结' : user.is_blocked ? '🚫 已封禁' : '✅ 正常';
  const expiry = user.expires_at ? user.expires_at.slice(0, 10) : '永不过期';
  const group = getGroupLabel(user.trust_level);
  const totalCheckins = db.getDb().prepare('SELECT COUNT(*) as c FROM tg_checkin WHERE user_id = ?').get(user.id).c;
  const streak = countCurrentStreak(user.id, today());

  let seedsLine = '';
  try {
    farm.ensureTables();
    const bag = farm.getSeedBag(user.id);
    seedsLine = `\n🌱 农场种子: 青莲 ${bag.dew_lotus} · 宝莲 ${bag.lotus}`;
  } catch (_) {}

  let fortuneLine = '';
  if (isFortuneEnabled()) {
    try {
      const elig = fortune.getCheckinEligibility(user.id);
      fortuneLine = elig.eligible
        ? `\n🎋 本月求签: ✅ 已解锁（上月签 ${elig.prevCheckins}/${elig.requiredCheckins} 天）`
        : `\n🎋 本月求签: 🔒 未解锁（上月签 ${elig.prevCheckins}/${elig.requiredCheckins} 天 · 本月 ${elig.currentMonthCheckins} 天）`;
    } catch (_) {}
  }

  let nextGoal = '';
  const level = user.trust_level || 0;
  if (level < 1) nextGoal = `\n📅 再签 ${Math.max(0, 7 - totalCheckins)} 天升 🌿 VIP`;
  else if (level < 2) nextGoal = `\n📅 再签 ${Math.max(0, 15 - totalCheckins)} 天升 👑 SVIP`;
  else if (level < 3) nextGoal = `\n📅 再签 ${Math.max(0, 30 - totalCheckins)} 天升 💎 SSVIP`;

  return bot.sendMessage(
    msg.chat.id,
    `👤 <b>${escapeTgHtml(user.username)}</b>\n🏷️ 用户组: ${escapeTgHtml(group)}\n\n📊 状态: ${status}\n📅 到期: ${expiry}\n\n📈 已用流量: ${formatBytes(used)}\n💰 剩余流量: ${remaining < 0 ? '∞' : formatBytes(remaining)}\n\n📌 累计签到: ${totalCheckins} 天 · 连续 ${streak} 天${seedsLine}${fortuneLine}${nextGoal}`,
    chatOptions(msg, { parse_mode: 'HTML', reply_markup: myInlineKeyboard(user) })
  );
}

function handleTraffic(msg) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);

  const days = db.getUserTrafficDailyAgg(user.id, 7);
  if (!days || days.length === 0) return bot.sendMessage(msg.chat.id, '📊 最近 7 天没有流量记录', chatOptions(msg));

  const maxBytes = Math.max(...days.map((d) => d.total_up + d.total_down), 1);
  const BAR_LEN = 12;
  const lines = days.map((d) => {
    const total = d.total_up + d.total_down;
    const len = Math.round((total / maxBytes) * BAR_LEN);
    const bar = '█'.repeat(len) + '░'.repeat(BAR_LEN - len);
    return `${d.date.slice(5)} ${bar} ${formatBytes(total)}`;
  });

  return bot.sendMessage(msg.chat.id, `📊 <b>最近 7 天流量</b>\n\n<code>${lines.join('\n')}</code>`, chatOptions(msg, { parse_mode: 'HTML' }));
}

const SHOP_ACTIONS = {
  list: 'tg:shop:list',
  viewPrefix: 'tg:shop:v:',
  confirmPrefix: 'tg:shop:c:',
  buyPrefix: 'tg:shop:b:',
  ordersPrefix: 'tg:shop:o:',
  detailPrefix: 'tg:shop:d:',
};
const _tgShopBusyUsers = new Set();

function formatCdkText(raw) {
  const s = String(raw ?? '');
  if (!s.includes('||')) return s;
  return s.split(/\s*\|\|\s*/).map((part) => part.trim()).filter(Boolean).join('\n');
}

function renderTgCodeBlock(raw) {
  const formatted = formatCdkText(raw);
  const esc = escapeTgHtml(formatted);
  return formatted.includes('\n') ? `<pre>${esc}</pre>` : `<code>${esc}</code>`;
}

function splitPlainTextChunks(text, maxLen = 3500) {
  const s = String(text || '');
  if (s.length <= maxLen) return [s];
  const chunks = [];
  const lines = s.split('\n');
  let cur = '';
  for (const line of lines) {
    if (line.length > maxLen) {
      if (cur) { chunks.push(cur); cur = ''; }
      for (let i = 0; i < line.length; i += maxLen) {
        chunks.push(line.slice(i, i + maxLen));
      }
      continue;
    }
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length > maxLen) {
      chunks.push(cur);
      cur = line;
    } else {
      cur = next;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function shopBlockLabel(reason) {
  if (reason === 'invite_disabled') return '邀请注册已关闭';
  if (reason === 'out_of_stock') return '暂已售罄';
  if (reason === 'daily_limit') return '今日已达限购';
  if (reason === 'total_limit') return '已达累计限购';
  if (reason === 'insufficient_traffic') return '剩余流量不足';
  if (reason === 'infinite_unsupported') return '无限配额账号暂不支持扣流量兑换';
  if (reason === 'user_restricted') return '当前账号处于冻结或封禁状态';
  return '暂不可兑换';
}

function encodeShopItemRef(itemId) {
  const id = String(itemId || '');
  if (Buffer.byteLength(`tg:shop:c:99:${id}`, 'utf8') <= 64) return id;
  return 'h:' + crypto.createHash('sha1').update(id).digest('hex').slice(0, 12);
}

function resolveShopItemByRef(items, ref) {
  const key = String(ref || '');
  if (key.startsWith('h:')) {
    const hash = key.slice(2);
    return (items || []).find((it) => crypto.createHash('sha1').update(String(it.id)).digest('hex').slice(0, 12) === hash) || null;
  }
  return (items || []).find((it) => String(it.id) === key) || null;
}

function formatShopLimitText(item) {
  const parts = [];
  if (item.dailyLimit > 0) parts.push(`每日限 ${item.dailyLimit}`);
  if (item.totalLimit > 0) parts.push(`累计限 ${item.totalLimit}`);
  return parts.length ? parts.join(' · ') : '不限购';
}

function formatShopStockText(item) {
  if (item.availableStock < 0) return '库存充足';
  if (item.availableStock === 0) return '已售罄';
  return `余 ${item.availableStock}`;
}

function buildShopListView(user) {
  const shop = require('./shop');
  const items = shop.getItemsForUser(user);
  const remaining = shop.getUserRemainingBytes(user);
  const remLabel = remaining < 0 ? '∞' : formatBytes(remaining);
  const discountHint = items.find((it) => it.discountLabel)?.discountLabel || '';

  const lines = [
    '🛍️ <b>流量商品兑换</b>',
    `💰 剩余可用流量：<b>${remLabel}</b>${discountHint ? ` · 享 <b>${escapeTgHtml(discountHint)}</b>` : ''}`,
    '',
  ];
  const keyboard = [];
  if (!items.length) {
    lines.push('暂未上架商品，敬请期待～');
  } else {
    for (const it of items) {
      const priceText = it.priceGb === 0 ? '免费' : `${it.priceGb} GB`;
      const origPart = (it.discountRate < 1 && it.basePriceGb > it.priceGb) ? ` <s>${it.basePriceGb}G</s>` : '';
      const stockText = formatShopStockText(it);
      const statusSuffix = it.availableStock === 0 ? ' · 已售罄' : '';
      lines.push(`• ${escapeTgHtml(it.icon || '📦')} <b>${escapeTgHtml(it.name)}</b> — <code>${priceText}</code>${origPart}（${stockText}）`);
      const ref = encodeShopItemRef(it.id);
      keyboard.push([{
        text: `${it.icon || '📦'} ${it.name} · ${priceText}${statusSuffix}`,
        callback_data: `${SHOP_ACTIONS.viewPrefix}${ref}`,
      }]);
    }
    lines.push('', '点击下方商品即可查看详情并直接兑换 👇');
  }

  keyboard.push([
    { text: '🧾 我的订单', callback_data: `${SHOP_ACTIONS.ordersPrefix}1` },
    { text: '🔄 刷新', callback_data: SHOP_ACTIONS.list },
  ]);

  return { text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard } };
}

function buildShopItemView(user, itemRef) {
  const shop = require('./shop');
  const items = shop.getItemsForUser(user);
  const item = resolveShopItemByRef(items, itemRef);
  if (!item) {
    return {
      text: '⚠️ 该商品已下架或不存在，请刷新列表。',
      reply_markup: { inline_keyboard: [[{ text: '← 返回商品列表', callback_data: SHOP_ACTIONS.list }]] },
    };
  }
  const remaining = shop.getUserRemainingBytes(user);
  const remLabel = remaining < 0 ? '∞' : formatBytes(remaining);
  const priceText = item.priceGb === 0 ? '免费' : `${item.priceGb} GB / 件`;
  const origPart = (item.discountRate < 1 && item.basePriceGb > item.priceGb)
    ? `（原价 <s>${item.basePriceGb} GB</s> · ${escapeTgHtml(item.discountLabel || '')}）`
    : '';
  const ref = encodeShopItemRef(item.id);
  const ownedLine = item.ownedCount != null ? `\n🎒 当前拥有：<b>${item.ownedCount}</b> 颗` : '';
  const descLine = item.description ? `\n\n📝 ${escapeTgHtml(item.description)}` : '';

  const text =
    `${escapeTgHtml(item.icon || '📦')} <b>${escapeTgHtml(item.name)}</b>` +
    descLine +
    `\n\n💎 单价：<b>${priceText}</b>${origPart}` +
    `\n📦 库存：${formatShopStockText(item)}` +
    `\n📌 限购：${formatShopLimitText(item)}` +
    ownedLine +
    `\n💰 剩余流量：<b>${remLabel}</b>` +
    (item.canBuy ? '\n\n请选择兑换数量 👇' : `\n\n⚠️ ${escapeTgHtml(shopBlockLabel(item.blockReason))}`);

  const keyboard = [];
  if (item.canBuy) {
    const maxQty = Math.max(1, Number(item.maxQty) || 1);
    if (maxQty === 1) {
      const btnLabel = item.priceGb === 0 ? '✅ 免费兑换' : `🛒 兑换（-${item.priceGb} GB）`;
      keyboard.push([{ text: btnLabel, callback_data: `${SHOP_ACTIONS.confirmPrefix}1:${ref}` }]);
    } else {
      const presets = maxQty <= 4
        ? Array.from({ length: maxQty }, (_, i) => i + 1)
        : [1, 5, 10, 20].filter((n) => n < maxQty).concat(maxQty).filter((v, i, a) => a.indexOf(v) === i);
      const row = presets.map((n) => ({
        text: `${n} 件`,
        callback_data: `${SHOP_ACTIONS.confirmPrefix}${n}:${ref}`,
      }));
      for (let i = 0; i < row.length; i += 4) {
        keyboard.push(row.slice(i, i + 4));
      }
    }
  }
  keyboard.push([{ text: '← 返回商品列表', callback_data: SHOP_ACTIONS.list }]);
  return { text, reply_markup: { inline_keyboard: keyboard } };
}

function buildShopConfirmView(user, itemRef, rawQty) {
  const shop = require('./shop');
  const items = shop.getItemsForUser(user);
  const item = resolveShopItemByRef(items, itemRef);
  const qty = Math.max(1, Math.floor(Number(rawQty) || 1));
  if (!item) {
    return {
      text: '⚠️ 该商品已下架或不存在。',
      reply_markup: { inline_keyboard: [[{ text: '← 返回商品列表', callback_data: SHOP_ACTIONS.list }]] },
    };
  }
  const totalGb = Math.round(Number(item.priceGb || 0) * qty * 100) / 100;
  const remaining = shop.getUserRemainingBytes(user);
  const remLabel = remaining < 0 ? '∞' : formatBytes(remaining);
  const costBytes = Math.round(totalGb * shop.GB);
  const afterBytes = remaining < 0 ? -1 : Math.max(0, remaining - costBytes);
  const afterLabel = afterBytes < 0 ? '∞' : formatBytes(afterBytes);
  const ref = encodeShopItemRef(item.id);
  const affordable = totalGb === 0 || (remaining >= 0 && remaining >= costBytes);

  if (!item.canBuy || !affordable) {
    const errText = !item.canBuy ? shopBlockLabel(item.blockReason) : `可用剩余流量不足 ${totalGb} GB`;
    return {
      text: `⚠️ 暂时无法兑换 <b>${escapeTgHtml(item.name)} × ${qty}</b>\n原因：${escapeTgHtml(errText)}\n💰 当前剩余：<b>${remLabel}</b>`,
      reply_markup: {
        inline_keyboard: [
          [{ text: '← 返回详情', callback_data: `${SHOP_ACTIONS.viewPrefix}${ref}` }],
          [{ text: '← 返回商品列表', callback_data: SHOP_ACTIONS.list }],
        ],
      },
    };
  }

  const text =
    `🛒 <b>确认兑换</b>\n\n` +
    `• 商品：${escapeTgHtml(item.icon || '📦')} <b>${escapeTgHtml(item.name)}</b>\n` +
    `• 数量：<b>${qty}</b> 件\n` +
    `• 消耗流量：<b>${totalGb === 0 ? '免费' : `${totalGb} GB`}</b>\n` +
    `• 当前剩余：${remLabel}${totalGb > 0 ? ` → 约 <b>${afterLabel}</b>` : ''}\n\n` +
    `⚠️ 兑换后立即扣费并发货，不可退还。`;

  return {
    text,
    reply_markup: {
      inline_keyboard: [
        [
          { text: totalGb === 0 ? '✅ 确认免费兑换' : `✅ 确认兑换 (-${totalGb} GB)`, callback_data: `${SHOP_ACTIONS.buyPrefix}${qty}:${ref}` },
        ],
        [
          { text: '← 返回详情', callback_data: `${SHOP_ACTIONS.viewPrefix}${ref}` },
          { text: '取消', callback_data: SHOP_ACTIONS.list },
        ],
      ],
    },
  };
}

function buildShopPurchaseResultView(res) {
  const base = getPanelUrl();
  if (!res || !res.ok) {
    return {
      text: `❌ <b>兑换失败</b>\n${escapeTgHtml(res?.error || '请稍后重试')}`,
      reply_markup: { inline_keyboard: [[{ text: '← 返回商品列表', callback_data: SHOP_ACTIONS.list }]] },
    };
  }
  const o = res.order || {};
  const p = o.payload || {};
  const costText = o.totalPriceGb > 0 ? `-${o.totalPriceGb} GB` : '免费';
  const remLabel = res.remainingBytes < 0 ? '∞' : formatBytes(Math.max(0, Number(res.remainingBytes || 0)));

  const lines = [
    '🎉 <b>兑换成功</b>',
    '',
    `• 订单号：<code>${escapeTgHtml(o.orderNo)}</code>`,
    `• 商品：<b>${escapeTgHtml(o.itemName)} × ${o.qty}</b>（${costText}）`,
    `• 剩余流量：<b>${remLabel}</b>`,
    '',
  ];
  const buttons = [];

  const extraMessages = [];
  if (o.itemType === 'farm_seed') {
    lines.push(`🌱 已存入农场背包 · 当前拥有 ${escapeTgHtml(p.cropEmoji || '')} <b>${escapeTgHtml(p.cropName || '')} × ${p.seedsNow ?? ''}</b> 颗`);
    buttons.push([{ text: '🌾 进入农场播种', web_app: { url: `${base}/farm-game` } }]);
  } else if (o.itemType === 'invite_code') {
    const codes = Array.isArray(p.codes) && p.codes.length ? p.codes : (p.code ? [p.code] : []);
    lines.push('🎟️ <b>邀请码（点击可复制）</b>');
    for (const c of codes) {
      lines.push(`<code>${escapeTgHtml(c)}</code>`);
      lines.push(`${base}/auth/email-register?inviteCode=${encodeURIComponent(c)}`);
    }
  } else if (o.itemType === 'cdk' && Array.isArray(p.codes) && p.codes.length) {
    const formattedList = p.codes.map((c) => formatCdkText(c));
    const totalRawLen = formattedList.reduce((acc, s) => acc + s.length, 0);
    if (totalRawLen > 2800) {
      lines.push('🔑 <b>发货内容较长，已完整发送到下方消息 👇</b>');
      for (const chunk of splitPlainTextChunks(formattedList.join('\n\n'), 3400)) {
        extraMessages.push(`<pre>${escapeTgHtml(chunk)}</pre>`);
      }
    } else {
      lines.push('🔑 <b>发货内容（点击可复制，请妥善保管）</b>');
      for (const c of p.codes) {
        lines.push(renderTgCodeBlock(c));
      }
    }
    lines.push('', '💡 后续可随时在「我的订单 → 查看详情」中回看。');
  } else if (o.status === 'pending') {
    lines.push('⏳ 订单已提交，等待管理员发货；发货后可在「我的订单」中查看。');
  }

  buttons.push([
    { text: '🧾 我的订单', callback_data: `${SHOP_ACTIONS.ordersPrefix}1` },
    { text: '🛍️ 继续兑换', callback_data: SHOP_ACTIONS.list },
  ]);

  let text = lines.join('\n');
  if (text.length > 3950) {
    const fallbackBody = Array.isArray(p.codes) ? p.codes.map(formatCdkText).join('\n\n') : '';
    text = lines.slice(0, 6).join('\n') + '\n\n🔑 发货内容较长，完整内容见下方消息 👇';
    if (fallbackBody && extraMessages.length === 0) {
      for (const chunk of splitPlainTextChunks(fallbackBody, 3400)) {
        extraMessages.push(`<pre>${escapeTgHtml(chunk)}</pre>`);
      }
    }
  }
  return { text, reply_markup: { inline_keyboard: buttons }, extraMessages };
}

function buildShopOrdersView(user, page = 1) {
  const shop = require('./shop');
  const data = shop.listUserOrders(user.id, page, 5);
  const rows = data.rows || [];
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / (data.pageSize || 5)));

  const lines = [`🧾 <b>我的兑换记录</b>（共 ${data.total || 0} 单）`, ''];
  const keyboard = [];
  if (!rows.length) {
    lines.push('暂无兑换记录～');
  } else {
    for (const r of rows) {
      const st = r.status === 'delivered' ? '✅ 已发货' : (r.status === 'pending' ? '⏳ 待发货' : escapeTgHtml(r.status));
      const cost = r.totalPriceGb > 0 ? `-${r.totalPriceGb} GB` : '免费';
      const timeStr = r.createdAt ? formatDateTimeInTimeZone(r.createdAt, 'Asia/Shanghai') : '';
      lines.push(`• <b>${escapeTgHtml(r.itemName)} × ${r.qty}</b>（${cost} · ${st}）`);
      lines.push(`  <code>${escapeTgHtml(r.orderNo)}</code> · ${escapeTgHtml(timeStr)}`);
      const shortNo = String(r.orderNo || r.id).slice(-4);
      const shortName = String(r.itemName || '订单').slice(0, 14);
      keyboard.push([{
        text: `🔍 详情 · ${shortName} (#${shortNo})`,
        callback_data: `${SHOP_ACTIONS.detailPrefix}${r.id}:${data.page}`,
      }]);
    }
    lines.push('', '点击下方订单查看完整卡密 / 发货详情 👇');
  }

  if (totalPages > 1) {
    const nav = [];
    if (data.page > 1) nav.push({ text: '← 上一页', callback_data: `${SHOP_ACTIONS.ordersPrefix}${data.page - 1}` });
    nav.push({ text: `${data.page} / ${totalPages}`, callback_data: `${SHOP_ACTIONS.ordersPrefix}${data.page}` });
    if (data.page < totalPages) nav.push({ text: '下一页 →', callback_data: `${SHOP_ACTIONS.ordersPrefix}${data.page + 1}` });
    keyboard.push(nav);
  }
  keyboard.push([{ text: '← 返回商品列表', callback_data: SHOP_ACTIONS.list }]);

  return { text: lines.join('\n').trim(), reply_markup: { inline_keyboard: keyboard } };
}

function buildShopOrderDetailView(user, orderId, backPage = 1) {
  const shop = require('./shop');
  const base = getPanelUrl();
  const order = shop.getUserOrderById(user.id, orderId);
  const backBtn = { text: '← 返回我的订单', callback_data: `${SHOP_ACTIONS.ordersPrefix}${Math.max(1, backPage)}` };
  if (!order) {
    return {
      text: '⚠️ 未找到该订单记录。',
      reply_markup: { inline_keyboard: [[backBtn]] },
      extraMessages: [],
    };
  }

  const st = order.status === 'delivered' ? '✅ 已发货' : (order.status === 'pending' ? '⏳ 待发货' : escapeTgHtml(order.status));
  const cost = order.totalPriceGb > 0 ? `-${order.totalPriceGb} GB` : '免费';
  const createdStr = order.createdAt ? formatDateTimeInTimeZone(order.createdAt, 'Asia/Shanghai') : '-';
  const fulfilledStr = order.fulfilledAt ? formatDateTimeInTimeZone(order.fulfilledAt, 'Asia/Shanghai') : '-';
  const p = order.payload || {};

  const lines = [
    '🧾 <b>订单详情</b>',
    '',
    `• 订单号：<code>${escapeTgHtml(order.orderNo)}</code>`,
    `• 商品：<b>${escapeTgHtml(order.itemName)} × ${order.qty}</b>`,
    `• 消耗流量：<b>${cost}</b>`,
    `• 状态：${st}`,
    `• 下单时间：${escapeTgHtml(createdStr)}`,
    ...(order.fulfilledAt ? [`• 发货时间：${escapeTgHtml(fulfilledStr)}`] : []),
    ...(order.adminNote ? [`• 管理员备注：${escapeTgHtml(order.adminNote)}`] : []),
    '',
  ];
  const extraMessages = [];

  if (order.itemType === 'invite_code') {
    const list = Array.isArray(order.inviteCodes) && order.inviteCodes.length
      ? order.inviteCodes
      : (p.code ? [{ code: p.code, status: order.inviteStatus || 'active', usedByUsername: order.inviteUsedByUsername || '' }] : []);
    lines.push('🎟️ <b>邀请码（点击可复制）</b>');
    for (const ic of list) {
      const icSt = ic.status === 'used'
        ? `已使用（${escapeTgHtml(ic.usedByUsername || '账号已注销')}）`
        : ic.status === 'expired' ? '已过期' : '可使用';
      lines.push(`<code>${escapeTgHtml(ic.code)}</code> · ${icSt}`);
      if (ic.status === 'active') {
        lines.push(`${base}/auth/email-register?inviteCode=${encodeURIComponent(ic.code)}`);
      }
    }
  } else if (order.itemType === 'cdk' && Array.isArray(p.codes) && p.codes.length) {
    const formattedList = p.codes.map((c) => formatCdkText(c));
    const totalLen = formattedList.reduce((acc, s) => acc + s.length, 0);
    if (totalLen > 2800) {
      lines.push(`🔑 <b>发货内容（共 ${p.codes.length} 条，内容较长见下方消息 👇）</b>`);
      for (const chunk of splitPlainTextChunks(formattedList.join('\n\n'), 3400)) {
        extraMessages.push(`<pre>${escapeTgHtml(chunk)}</pre>`);
      }
    } else {
      lines.push(`🔑 <b>发货内容（共 ${p.codes.length} 条，点击可复制）</b>`);
      for (const c of p.codes) {
        lines.push(renderTgCodeBlock(c));
      }
    }
  } else if (order.itemType === 'farm_seed') {
    lines.push(`🌱 已存入农场背包：${escapeTgHtml(p.cropEmoji || '')} <b>${escapeTgHtml(p.cropName || '')} × ${order.qty}</b>`);
  } else if (p.delivery) {
    const dStr = formatCdkText(p.delivery);
    if (dStr.length > 2800) {
      lines.push('📦 <b>发货内容较长，见下方消息 👇</b>');
      for (const chunk of splitPlainTextChunks(dStr, 3400)) {
        extraMessages.push(`<pre>${escapeTgHtml(chunk)}</pre>`);
      }
    } else {
      lines.push('📦 <b>发货内容（点击可复制）</b>');
      lines.push(renderTgCodeBlock(p.delivery));
    }
  } else if (order.status === 'pending') {
    lines.push('⏳ 等待管理员人工发货中，请稍后刷新查看。');
  }

  const keyboard = [];
  if (order.itemType === 'farm_seed') {
    keyboard.push([{ text: '🌾 进入农场播种', web_app: { url: `${base}/farm-game` } }]);
  }
  keyboard.push([backBtn, { text: '🛍️ 商品列表', callback_data: SHOP_ACTIONS.list }]);
  return { text: lines.join('\n').trim(), reply_markup: { inline_keyboard: keyboard }, extraMessages };
}

async function sendOrEditShop(msg, view, edit = false) {
  let sent;
  if (edit && msg.message_id) {
    try {
      sent = await bot.editMessageText(view.text, {
        chat_id: msg.chat.id,
        message_id: msg.message_id,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: view.reply_markup,
      });
    } catch (err) {
      if (String(err?.message || '').includes('message is not modified')) return null;
      throw err;
    }
  } else {
    sent = await bot.sendMessage(msg.chat.id, view.text, chatOptions(msg, {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: view.reply_markup,
    }));
  }
  if (Array.isArray(view.extraMessages) && view.extraMessages.length > 0) {
    for (const extra of view.extraMessages) {
      await bot.sendMessage(msg.chat.id, extra, chatOptions(msg, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }));
    }
  }
  return sent;
}

async function handleShop(msg, { edit = false } = {}) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);
  if (!isPrivateChat(msg)) {
    return bot.sendMessage(msg.chat.id, '🛍️ 为保护账号/卡密隐私，请在机器人<b>私聊</b>中发送 /shop 进行兑换。', chatOptions(msg, { parse_mode: 'HTML' }));
  }
  return sendOrEditShop(msg, buildShopListView(user), edit);
}

async function handleShopCallback(msg, data) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);
  if (!isPrivateChat(msg)) return null;

  if (data === SHOP_ACTIONS.list) {
    return sendOrEditShop(msg, buildShopListView(user), true);
  }
  if (data.startsWith(SHOP_ACTIONS.ordersPrefix)) {
    const page = Math.max(1, parseInt(data.slice(SHOP_ACTIONS.ordersPrefix.length), 10) || 1);
    return sendOrEditShop(msg, buildShopOrdersView(user, page), true);
  }
  if (data.startsWith(SHOP_ACTIONS.detailPrefix)) {
    const rest = data.slice(SHOP_ACTIONS.detailPrefix.length);
    const colon = rest.indexOf(':');
    const orderId = colon > 0 ? parseInt(rest.slice(0, colon), 10) : parseInt(rest, 10);
    const backPage = colon > 0 ? Math.max(1, parseInt(rest.slice(colon + 1), 10) || 1) : 1;
    return sendOrEditShop(msg, buildShopOrderDetailView(user, orderId, backPage), true);
  }
  if (data.startsWith(SHOP_ACTIONS.viewPrefix)) {
    const ref = data.slice(SHOP_ACTIONS.viewPrefix.length);
    return sendOrEditShop(msg, buildShopItemView(user, ref), true);
  }
  if (data.startsWith(SHOP_ACTIONS.confirmPrefix)) {
    const rest = data.slice(SHOP_ACTIONS.confirmPrefix.length);
    const colon = rest.indexOf(':');
    const qty = colon > 0 ? parseInt(rest.slice(0, colon), 10) : 1;
    const ref = colon > 0 ? rest.slice(colon + 1) : rest;
    return sendOrEditShop(msg, buildShopConfirmView(user, ref, qty), true);
  }
  if (data.startsWith(SHOP_ACTIONS.buyPrefix)) {
    if (_tgShopBusyUsers.has(user.id)) return null;
    _tgShopBusyUsers.add(user.id);
    try {
      const rest = data.slice(SHOP_ACTIONS.buyPrefix.length);
      const colon = rest.indexOf(':');
      const qty = colon > 0 ? parseInt(rest.slice(0, colon), 10) : 1;
      const ref = colon > 0 ? rest.slice(colon + 1) : rest;
      const shop = require('./shop');
      const item = resolveShopItemByRef(shop.getItemsForUser(user), ref);
      if (!item) {
        return sendOrEditShop(msg, {
          text: '⚠️ 商品已下架或不存在，请刷新列表。',
          reply_markup: { inline_keyboard: [[{ text: '← 返回商品列表', callback_data: SHOP_ACTIONS.list }]] },
        }, true);
      }
      const res = shop.purchaseItem(user.id, item.id, qty, { ip: 'tg', ua: 'tgbot' });
      return sendOrEditShop(msg, buildShopPurchaseResultView(res), true);
    } finally {
      _tgShopBusyUsers.delete(user.id);
    }
  }
  return null;
}

function handleTickets(msg) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);
  let activeLine = '当前没有进行中的工单，遇到问题可随时提交。';
  try {
    const row = db.getDb().prepare(
      "SELECT ticket_no, title, status FROM tickets WHERE user_id = ? AND status != 'closed' ORDER BY id DESC LIMIT 1"
    ).get(user.id);
    if (row) {
      const stLabel = row.status === 'replied' ? '已回复' : (row.status === 'open' || row.status === 'pending') ? '等待管理员处理' : row.status;
      activeLine = `进行中工单：<code>${escapeTgHtml(row.ticket_no)}</code>\n标题：${escapeTgHtml(row.title || '')}\n状态：<b>${escapeTgHtml(stLabel)}</b>`;
    }
  } catch (_) {}
  return bot.sendMessage(
    msg.chat.id,
    `🎫 <b>工单支持中心</b>\n\n${activeLine}\n\n管理员回复后我会第一时间在这里通知你。`,
    chatOptions(msg, {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: '🎫 打开工单中心', url: `${getPanelUrl()}/tickets` }]] },
    })
  );
}

function handleNodes(msg) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);

  // 普通用户仅展示聚合健康状态，不暴露单个节点（与网页端策略保持一致）
  if (!isAdminUser(user)) {
    const allNodes = db.getAllNodes(true);
    const healthy = allNodes.filter((n) => n && n.is_active).length;
    const statusText = healthy > 0 ? '✅ 全网服务运行平稳' : '⚠️ 当前服务维护中';
    return bot.sendMessage(
      msg.chat.id,
      `📡 <b>全网服务状态</b>\n\n${statusText}\n系统已自动为你调度最优线路，无需手动切换节点，更新订阅即可同步最新配置。`,
      chatOptions(msg, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: '📈 查看实时探针', url: `${getPanelUrl()}/monitor` }]] },
      })
    );
  }

  const nodes = db.getAllNodes(true);
  if (!nodes.length) return bot.sendMessage(msg.chat.id, '暂无可用节点', chatOptions(msg));

  const fmtNode = (n) => {
    const icon = n.is_active ? '🟢' : '🔴';
    const emoji = getNodeEmoji(n.name);
    const name = escapeTgHtml(normalizeNodeName(n.name));
    return `${icon} ${emoji} ${name}`;
  };

  const vlessNodes = nodes.filter((n) => n.protocol === 'vless');
  const hy2Nodes = nodes.filter((n) => n.protocol === 'hy2');

  const sections = [];
  if (vlessNodes.length) sections.push(`🌐 <b>VLESS</b>\n${vlessNodes.map(fmtNode).join('\n')}`);
  if (hy2Nodes.length) sections.push(`⚡ <b>Hysteria2</b>\n${hy2Nodes.map(fmtNode).join('\n')}`);

  if (!sections.length) return bot.sendMessage(msg.chat.id, '暂无可用节点', chatOptions(msg));

  return bot.sendMessage(msg.chat.id, `📡 <b>节点状态（管理员视图）</b>\n\n${sections.join('\n\n')}`, chatOptions(msg, { parse_mode: 'HTML' }));
}

function handleSub(msg) {
  if (!isPrivateChat(msg)) return sendPrivateOnly(msg);
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);

  const token = user.sub_token;
  if (!token) return bot.sendMessage(msg.chat.id, '❌ 订阅令牌不存在，请联系管理员', chatOptions(msg));

  const { appendSignature } = require('../utils/subSignature');
  const base = getPanelUrl();
  const vlessUrl = appendSignature(`${base}/sub/${token}`, token, 'sub');
  const sub6Url = appendSignature(`${base}/sub6/${token}`, token, 'sub6');
  const hy2Url = appendSignature(`${base}/subhy2/${token}`, token, 'subhy2');
  const allUrl = appendSignature(`${base}/suball/${token}`, token, 'suball');

  // 仅当后台开启 IPv6 订阅可见时，才显示 IPv6 链接
  const showIpv6 = db.getSetting('sub_visible_ss') !== 'false';
  const ipv6Section = showIpv6 ? `\n\n🌐 IPv6: <code>${sub6Url}</code>` : '';

  return bot.sendMessage(
    msg.chat.id,
    `🔗 <b>订阅链接</b>\n\n🎯 组合: <code>${allUrl}</code>\n\n🌐 VLESS: <code>${vlessUrl}</code>${ipv6Section}\n\n⚡ Hysteria2: <code>${hy2Url}</code>\n\n⚠️ 请勿泄露，客户端会自动识别格式`,
    chatOptions(msg, { parse_mode: 'HTML' })
  );
}

// ─── 命令处理 ───

const BIND_TOKEN_TTL_MS = 30 * 60 * 1000;
const _bindTokenIssuedAt = new Map(); // token -> expiresAt

if (!TOKEN) {
  module.exports = {
    init() {},
    shutdown() {},
    generateBindToken,
    getBotUsername,
    probeAndUnbindBlockers: async () => ({ checked: 0, blocked: 0 }),
    executeCheckinForUser,
    _test: {
      today, weekKey, shiftIsoDate, countCurrentStreak, getTzDateParts, getAdminDailyStats, formatAdminStatsMessage, handleAdminStats,
      buildShopListView, buildShopItemView, buildShopConfirmView, buildShopPurchaseResultView, buildShopOrdersView, buildShopOrderDetailView,
      encodeShopItemRef, resolveShopItemByRef, formatCdkText,
    },
  };
  return;
}

bot = new TelegramBot(TOKEN, {
  polling: {
    interval: 1000,
    autoStart: true,
    params: { timeout: 30 },
  },
  request: {
    family: 4,
    timeout: 45000,
  },
});

// 严格按 update_id 去重，彻底杜绝同一条 TG 消息/回调被重复处理
let _lastProcessedUpdateId = 0;
const _origProcessUpdate = bot.processUpdate.bind(bot);
bot.processUpdate = function (update) {
  if (update && typeof update.update_id === 'number') {
    if (update.update_id <= _lastProcessedUpdateId) return;
    _lastProcessedUpdateId = update.update_id;
  }
  return _origProcessUpdate(update);
};


// 绑定 TG 后发放注册赠送流量（防刷账本控制，同身份/同 TG 仅发放一次），并触发节点同步；返回提示文案后缀

function _afterTgBindGrant(userId) {
  try { db.addAuditLog(userId, 'tg_bind', '绑定 TG', 'tg_bind'); } catch (_) {}
  try {
    const res = db.grantTgBindGift(userId);
    if (res && res.granted) {
      try { require('./configEvents').emitSyncAll(); } catch (_) {}
      try { db.addAuditLog(userId, 'tg_bind_gift', '绑定 TG 发放注册赠送流量', 'tg_bind'); } catch (_) {}
      const bytes = Number(res.bytes || 0);
      if (bytes === 0) return '';
      const label = bytes < 0 ? '超大流量' : `${Math.round(bytes / 1073741824)}GB 流量`;
      return `\n🎁 已到账 ${label}！`;
    } else if (res && res.alreadyClaimed) {
      return `\n⚠️ 提示：该账号（或 Telegram）此前已领取过新人赠送流量，无法重复领取。请通过每日 /checkin 签到或农场种植获取流量。`;
    }
  } catch (_) { /* 忽略发放失败，不影响绑定 */ }
  return '';
}

function isBindTokenValid(token, userRow = null) {
  if (!token) return false;
  const now = Date.now();
  for (const [k, exp] of _bindTokenIssuedAt) {
    if (now > exp) _bindTokenIssuedAt.delete(k);
  }
  const memExp = _bindTokenIssuedAt.get(token);
  if (typeof memExp === 'number' && now > memExp) {
    _bindTokenIssuedAt.delete(token);
    return false;
  }
  if (userRow && userRow.tg_bind_token === token) {
    const dbExp = Number(userRow.tg_bind_token_expires_at);
    return Number.isFinite(dbExp) && dbExp > 0 && now <= dbExp;
  }
  const row = db.getDb().prepare('SELECT tg_bind_token_expires_at FROM users WHERE tg_bind_token = ?').get(token);
  if (!row) return false;
  const dbExp = Number(row.tg_bind_token_expires_at);
  return Number.isFinite(dbExp) && dbExp > 0 && now <= dbExp;
}

function bindTgAtomically(userId, token, tgId) {
  const d = db.getDb();
  const now = Date.now();
  try {
    const res = d.prepare(
      'UPDATE users SET telegram_id = ?, tg_bind_token = NULL, tg_bind_token_expires_at = NULL WHERE id = ? AND telegram_id IS NULL AND tg_bind_token = ? AND tg_bind_token_expires_at IS NOT NULL AND tg_bind_token_expires_at >= ?'
    ).run(tgId, userId, token, now);
    if (res.changes === 1) {
      _bindTokenIssuedAt.delete(token);
      return { ok: true };
    }
    return { ok: false, reason: 'already_bound_or_invalid' };
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE constraint failed')) {
      return { ok: false, reason: 'tg_taken' };
    }
    throw err;
  }
}

// /start (含深度链接绑定)
bot.onText(/^\/start(?:@\w+)?(?:\s+(.+))?$/, (msg, match) => {
  if (!isPrivateChat(msg)) return;
  const param = (match[1] || '').trim();
  if (param.startsWith('bind_')) {
    // 深度链接绑定
    const token = param.slice(5);
    const tgId = String(msg.from.id);
    if (!isBindTokenValid(token)) return bot.sendMessage(msg.chat.id, '❌ 绑定令牌已过期，请从面板重新获取', chatOptions(msg));
    const user = db.getDb().prepare('SELECT * FROM users WHERE tg_bind_token = ?').get(token);
    const existing = getUserByTgId(tgId);
    if (existing) {
      if (user && existing.id !== user.id) {
        return bot.sendMessage(msg.chat.id, `❌ 该 Telegram 已绑定其他账号（${existing.username}），请先在原账号解绑后再换绑`, chatOptions(msg));
      }
      return bot.sendMessage(msg.chat.id, `✅ 已绑定账号: ${existing.username}`, chatOptions(msg));
    }
    if (!user) return bot.sendMessage(msg.chat.id, '❌ 无效的绑定令牌，请从面板重新获取', chatOptions(msg));
    if (user.telegram_id) return bot.sendMessage(msg.chat.id, '❌ 该账号已绑定其他 Telegram', chatOptions(msg));
    const bindRes = bindTgAtomically(user.id, token, tgId);
    if (!bindRes.ok) {
      return bot.sendMessage(msg.chat.id, bindRes.reason === 'tg_taken' ? '❌ 该 Telegram 已绑定其他账号' : '❌ 绑定令牌已失效，请从面板重新获取', chatOptions(msg));
    }
    const giftLine = _afterTgBindGrant(user.id);
    return bot.sendMessage(msg.chat.id, `✅ 绑定成功！\n账号: ${user.username}${giftLine}\n\n发送 /checkin 每日签到随机领 ${DAILY_CHECKIN_MIN_GB}-${DAILY_CHECKIN_MAX_GB} GB 流量与 1-3 袋肥料，或点击下方按钮快速开始：`, chatOptions(msg, {
      reply_markup: myInlineKeyboard(user),
    }));
  }

  return sendWelcome(msg);
});

// /bind <token>
bot.onText(/^\/bind(?:@\w+)?(?:\s+(.+))?$/, (msg, match) => {
  if (!isPrivateChat(msg)) return;
  const tgId = String(msg.from.id);
  const token = (match[1] || '').trim();
  if (token && !isBindTokenValid(token)) return bot.sendMessage(msg.chat.id, '❌ 绑定令牌已过期，请从面板重新获取', chatOptions(msg));
  const user = token ? db.getDb().prepare('SELECT * FROM users WHERE tg_bind_token = ?').get(token) : null;
  const existing = getUserByTgId(tgId);
  if (existing) {
    if (user && existing.id !== user.id) {
      return bot.sendMessage(msg.chat.id, `❌ 该 Telegram 已绑定其他账号（${existing.username}），请先在原账号解绑后再换绑`, chatOptions(msg));
    }
    return bot.sendMessage(msg.chat.id, `✅ 已绑定账号: ${existing.username}`, chatOptions(msg));
  }

  if (!token) return sendBindPrompt(msg);

  if (!user) return bot.sendMessage(msg.chat.id, '❌ 无效的绑定令牌', chatOptions(msg));
  if (user.telegram_id) return bot.sendMessage(msg.chat.id, '❌ 该账号已绑定其他 Telegram', chatOptions(msg));

  const bindRes = bindTgAtomically(user.id, token, tgId);
  if (!bindRes.ok) {
    return bot.sendMessage(msg.chat.id, bindRes.reason === 'tg_taken' ? '❌ 该 Telegram 已绑定其他账号' : '❌ 绑定令牌已失效，请从面板重新获取', chatOptions(msg));
  }
  const giftLine = _afterTgBindGrant(user.id);
  return bot.sendMessage(msg.chat.id, `✅ 绑定成功！\n账号: ${user.username}${giftLine}`, chatOptions(msg));
});

function runBotHandler(promise, label) {
  if (promise && typeof promise.catch === 'function') {
    promise.catch((err) => logger.warn({ err: err?.message || err, handler: label }, 'TG Bot 命令处理异常'));
  }
}

// /checkin
bot.onText(/^\/checkin(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleCheckin(msg), 'checkin'); });
bot.onText(/^\/farm(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(sendFarm(msg), 'farm'); });
bot.onText(/^\/shop(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleShop(msg), 'shop'); });
bot.onText(/^\/tickets(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleTickets(msg), 'tickets'); });
bot.onText(/^\/fortune(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleFortune(msg), 'fortune'); });

// /me
bot.onText(/^\/me(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleMe(msg), 'me'); });

bot.onText(/^\/adminstats(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleAdminStats(msg), 'adminstats'); });

// /lucky


// /traffic
bot.onText(/^\/traffic(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleTraffic(msg), 'traffic'); });

// /nodes
bot.onText(/^\/nodes(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleNodes(msg), 'nodes'); });

// /sub
bot.onText(/^\/sub(?:@\w+)?(?:\s|$)/, (msg) => { if (!isPrivateChat(msg)) return; runBotHandler(handleSub(msg), 'sub'); });


bot.on('message', (msg) => {
  if (!isPrivateChat(msg)) return; // 仅响应私聊，群聊静默
  const text = String(msg.text || '').trim();
  if (!text || text.startsWith('/')) return;

  if (text === MENU.checkin) return void handleCheckin(msg);
  if (text === MENU.farm) return void sendFarm(msg);
  if (text === MENU.shop) return void handleShop(msg);
  if (text === MENU.tickets) return void handleTickets(msg);
  if (text === MENU.fortune) return void handleFortune(msg);
  if (text === MENU.me) return void handleMe(msg);
  if (text === MENU.sub) return void handleSub(msg);
  if (text === MENU.bind) return void sendBindPrompt(msg);
  if (text === MENU.help) return void sendWelcome(msg);
  if (text === MENU.support) {
    return void bot.sendMessage(msg.chat.id, `🧭 面板入口：${getPanelUrl()}`, chatOptions(msg));
  }
});

// ===== 农场：种菜收流量 =====
function sendFarm(msg) {
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);
  let statusLines = '';
  try {
    const st = farm.getState(user);
    const planted = st.plots.filter((p) => p.crop).length;
    const bag = st.seedBag || { dew_lotus: 0, lotus: 0 };
    statusLines =
      `\n\n🌱 种子库存：青莲 <b>${bag.dew_lotus || 0}</b> · 宝莲 <b>${bag.lotus || 0}</b>` +
      `\n🪴 地块状态：种植中 <b>${planted}/${st.unlocked}</b>` +
      (st.matureCount > 0 ? ` · <b>可收获 ${st.matureCount} 块</b>` : '');
  } catch (_) {}
  const base = getPanelUrl();
  return bot.sendMessage(
    msg.chat.id,
    `🌾 <b>开心农场</b>\n\n青莲 8h 收 2.5 GB · 宝莲 20h 收 5 GB${statusLines}\n\n点击下方按钮进入农场：`,
    chatOptions(msg, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[
          { text: '🌾 进入农场', web_app: { url: `${base}/farm-game` } },
          { text: '🛍️ 去购种', callback_data: MY_ACTIONS.shop },
        ]],
      },
    })
  );
}

// ===== 仙姑灵签：每月求签直赠流量 =====
function handleFortune(msg) {
  if (!isFortuneEnabled()) {
    return bot.sendMessage(msg.chat.id, '🎋 仙姑灵签暂未开放，敬请期待～', chatOptions(msg));
  }
  const user = getUserByTgId(getActorId(msg));
  if (!user) return sendBindPrompt(msg);

  const res = fortune.drawFortune(user);
  if (!res.ok && !res.alreadyDrawn) {
    if (res.ineligible && res.eligibility) {
      const e = res.eligibility;
      return bot.sendMessage(
        msg.chat.id,
        `🔒 <b>上月 TG 签到未满 ${e.requiredCheckins} 天，暂不可求签</b>\n\n` +
          `需上月（${e.prevMonth}）TG 签到满 <b>${e.requiredCheckins}</b> 天才可求签\n` +
          `📌 上月已签：<b>${e.prevCheckins} / ${e.requiredCheckins}</b> 天\n` +
          `📅 本月（${e.currentMonth}）已签：<b>${e.currentMonthCheckins} / ${e.requiredCheckins}</b> 天\n\n` +
          `💡 发送 /checkin 每日签到满 ${e.requiredCheckins} 天，下月 1 日即可解锁仙姑灵签！`,
        chatOptions(msg, {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: '🎋 查看灵签进度', web_app: { url: `${getPanelUrl()}/fortune` } }]] },
        })
      );
    }
    return bot.sendMessage(msg.chat.id, `🎋 ${res.error || '求签失败'}`, chatOptions(msg, {
      reply_markup: { inline_keyboard: [[{ text: '🎋 查看灵签', web_app: { url: `${getPanelUrl()}/fortune` } }]] },
    }));
  }

  const rec = res.record;
  const header = res.alreadyDrawn
    ? `🎋 <b>你在 ${rec.month} 月已求过签</b>`
    : `🏮 <b>仙姑灵签 · 诚心祈福成功！</b>`;

  const trafficBlock = rec.beforeRemainingBytes < 0
    ? `💧 当前剩余流量：<b>∞ (无限流量)</b>`
    : `💧 求签前剩余：<b>${formatBytes(rec.beforeRemainingBytes)}</b>\n` +
      `🎁 灵签直赠流量：<b>+${formatBytes(rec.bonusBytes)}</b>\n` +
      `✨ 求签后剩余：<b>${formatBytes(rec.afterRemainingBytes)}</b>`;

  const footer = res.alreadyDrawn
    ? `\n\n⏳ 每月限求 1 次，下月 1 日 00:00 重置`
    : `\n\n🎉 灵签赠流已直接到账！下月 1 日可再次求签`;

  const text =
    `${header}\n\n` +
    `【<b>${escapeTgHtml(rec.badge)} · ${escapeTgHtml(rec.title)}</b>】\n` +
    `<blockquote>${escapeTgHtml(rec.poem)}</blockquote>\n\n` +
    `${trafficBlock}${footer}`;

  return bot.sendMessage(msg.chat.id, text, chatOptions(msg, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[{ text: '🎋 查看灵签卷轴', web_app: { url: `${getPanelUrl()}/fortune` } }]] },
  }));
}

bot.on('callback_query', async (query) => {
  const msg = query.message ? { ...query.message, actor: query.from } : null;
  const data = query.data;
  if (!msg || !data) return;
  if (!isPrivateChat(msg)) { try { await bot.answerCallbackQuery(query.id); } catch (_) {} return; } // 仅私聊

  try {
    if (data === MY_ACTIONS.checkin) await handleCheckin(msg);
    else if (data === MY_ACTIONS.traffic) await handleTraffic(msg);
    else if (data === MY_ACTIONS.nodes) await handleNodes(msg);
    else if (data === MY_ACTIONS.sub) await handleSub(msg);
    else if (data === MY_ACTIONS.shop) await handleShop(msg);
    else if (data.startsWith('tg:shop:')) await handleShopCallback(msg, data);
    else if (data === MY_ACTIONS.tickets) await handleTickets(msg);
    else if (data === MY_ACTIONS.admin) await handleAdminStats(msg);
    else if (data === MY_ACTIONS.adminRefresh) await handleAdminStats(msg, { edit: true });
    else if (data === MY_ACTIONS.adminTop) await handleAdminStats(msg, { edit: true, view: 'top' });
    else if (data === MY_ACTIONS.adminSecurity) await handleAdminStats(msg, { edit: true, view: 'security' });
    else if (data === MY_ACTIONS.adminNodes) await handleAdminStats(msg, { edit: true, view: 'nodes' });
    else if (data === MY_ACTIONS.adminShop) await handleAdminStats(msg, { edit: true, view: 'shop' });
    await bot.answerCallbackQuery(query.id);
  } catch (err) {
    await bot.answerCallbackQuery(query.id, { text: '操作失败，请稍后重试' }).catch(() => {});
    logger.warn({ err: err.message, data }, 'TG callback failed');
  }
});

// 错误处理 — 遇到 429 限流时暂停 polling 等待恢复
// 注意：node-telegram-bot-api 内部 _polling() 的 .finally() 会在普通网络错误后自动重连，
// 切勿再次调用 startPolling({ restart: true })，否则会在同一进程内分裂出多个并发轮询循环导致 409 Conflict 和重复回消息。
let _pollingRestartTimer = null;
let _pollingWatchdogTimer = null;
bot.on('polling_error', (err) => {
  const msg = err.message || '';
  logger.error({ err: msg }, 'TG Bot polling error');
  if (msg.includes('429')) {
    if (_pollingRestartTimer) return;
    const wait = parseInt(msg.match(/retry after (\d+)/)?.[1], 10) || 10;
    logger.warn({ wait }, 'TG 429 限流，暂停 polling');
    _pollingRestartTimer = setTimeout(() => {
      _pollingRestartTimer = null;
      if (!bot.isPolling()) {
        bot.startPolling({ restart: false }).catch(() => {});
      }
    }, wait * 1000);
    bot.stopPolling().catch(() => {});
  }
});

function init() {
  bot.getMe().then((me) => {
    _botUsername = me.username;
    const commands = [
      { command: 'start', description: '打开主菜单与快捷入口' },
      { command: 'checkin', description: '每日签到随机领 1-5GB 流量+肥料' },
      { command: 'me', description: '个人中心与快捷入口' },
      { command: 'farm', description: '进入农场种菜收流量' },
      { command: 'shop', description: '流量商品兑换' },
      { command: 'sub', description: '获取我的订阅链接' },
      { command: 'traffic', description: '查看近 7 天流量' },
      { command: 'tickets', description: '工单支持与进度' },
      { command: 'adminstats', description: '管理员运营总览' },
      ...(isFortuneEnabled() ? [{ command: 'fortune', description: '每月求签直领流量' }] : []),
    ];
    const shortDesc = '每日签到随机领 1-5GB 流量与肥料 · 商品兑换 · 开心农场 · 订阅与工单通知助手';
    const fullDesc = '小姨子的诱惑专属 Telegram 助手：\n• 每日签到随机领取 1-5 GB 流量 + 1-3 袋肥料\n• 流量商品兑换（种子 / 邀请码 / 虚拟商品）\n• 开心农场双作物种植收获\n• 订阅获取、7 天流量图、工单回复实时推送';
    return Promise.all([
      bot.setMyCommands(commands),
      bot.setMyCommands(commands, { scope: { type: 'all_private_chats' } }),
      bot.setChatMenuButton({ menu_button: { type: 'commands' } }),
      bot.setMyShortDescription ? bot.setMyShortDescription({ short_description: shortDesc }).catch(() => {}) : Promise.resolve(),
      bot.setMyDescription ? bot.setMyDescription({ description: fullDesc }).catch(() => {}) : Promise.resolve(),
    ]);
  }).catch((err) => {
    logger.warn({ err: err.message }, 'TG menu setup failed');
  });
  logger.info('TG Bot 已启动');
}

function generateBindToken(userId) {
  const token = require('crypto').randomBytes(16).toString('hex');
  const now = Date.now();
  const expiresAt = now + BIND_TOKEN_TTL_MS;
  for (const [k, exp] of _bindTokenIssuedAt) {
    if (now > exp) _bindTokenIssuedAt.delete(k);
  }
  db.getDb().prepare('UPDATE users SET tg_bind_token = ?, tg_bind_token_expires_at = ? WHERE id = ?').run(token, expiresAt, userId);
  _bindTokenIssuedAt.set(token, expiresAt);
  return token;
}

// 静默探测拉黑/停用机器人的已绑定用户（发 typing 状态，用户无感），并解绑（telegram_id 置空）
// 使其纳入「未绑定」横幅提示与 7 天自动清理。供每日定时任务调用。
async function probeAndUnbindBlockers() {
  if (!bot) return { checked: 0, blocked: 0 };
  const rows = db.getDb().prepare("SELECT id, username, telegram_id FROM users WHERE telegram_id IS NOT NULL AND telegram_id != '' AND is_blocked = 0").all();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const blocked = [];
  for (const u of rows) {
    const chatId = String(u.telegram_id);
    try {
      await bot.sendChatAction(chatId, 'typing');
    } catch (err) {
      const body = err && err.response && err.response.body;
      const code = body && body.error_code;
      if (code === 429) {
        const wait = (body.parameters && body.parameters.retry_after ? body.parameters.retry_after : 2) + 1;
        await sleep(wait * 1000);
        try { await bot.sendChatAction(chatId, 'typing'); }
        catch (e2) { if (e2 && e2.response && e2.response.body && e2.response.body.error_code === 403) blocked.push(u); }
      } else if (code === 403) {
        blocked.push(u);
      }
      // 其它错误（网络等）忽略，避免误解绑
    }
    await sleep(60);
  }
  if (blocked.length > 0) {
    const d = db.getDb();
    const upd = d.prepare('UPDATE users SET telegram_id = NULL WHERE id = ? AND telegram_id = ?');
    const actuallyUnbound = [];
    d.transaction(() => {
      for (const u of blocked) {
        if (upd.run(u.id, String(u.telegram_id)).changes > 0) actuallyUnbound.push(u);
      }
    })();
    if (actuallyUnbound.length > 0) {
      db.addAuditLog(null, 'unbind_tg_blocker', `定时探测解绑 ${actuallyUnbound.length} 个拉黑机器人的用户: ${actuallyUnbound.map((u) => u.username).join(', ')}`, 'system');
      logger.info({ count: actuallyUnbound.length, users: actuallyUnbound.map((u) => u.username) }, '定时探测解绑拉黑机器人用户');
    }
    return { checked: rows.length, blocked: actuallyUnbound.length };
  }
  return { checked: rows.length, blocked: blocked.length };
}

function shutdown() {
  if (_pollingRestartTimer) {
    clearTimeout(_pollingRestartTimer);
    _pollingRestartTimer = null;
  }
  if (_pollingWatchdogTimer) {
    clearInterval(_pollingWatchdogTimer);
    _pollingWatchdogTimer = null;
  }
  if (bot) {
    try { bot.stopPolling({ cancel: true }).catch(() => {}); } catch (_) {}
  }
}

module.exports = {
  init,
  shutdown,
  generateBindToken,
  getBotUsername,
  probeAndUnbindBlockers,
  executeCheckinForUser,
  _test: {
    today, weekKey, shiftIsoDate, countCurrentStreak, getTzDateParts,
    buildShopListView, buildShopItemView, buildShopConfirmView, buildShopPurchaseResultView, buildShopOrdersView, buildShopOrderDetailView,
    encodeShopItemRef, resolveShopItemByRef, formatCdkText,
  },
};
