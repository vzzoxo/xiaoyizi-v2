const db = require('./database');
const logger = require('./logger');
const { formatDateTimeInTimeZone, toSqlUtc } = require('../utils/time');

const SUB_GUARD_NOTIFY_WINDOW_MS = 24 * 60 * 60 * 1000;
const SUB_GUARD_NOTIFY_CACHE_MAX = 10000;
const _subGuardNotifyCache = new Map();

function trimSubGuardCache(now = Date.now()) {
  for (const [k, ts] of _subGuardNotifyCache) {
    if (now - ts >= SUB_GUARD_NOTIFY_WINDOW_MS) _subGuardNotifyCache.delete(k);
  }
  if (_subGuardNotifyCache.size <= SUB_GUARD_NOTIFY_CACHE_MAX) return;
  const sorted = [..._subGuardNotifyCache.entries()].sort((a, b) => a[1] - b[1]);
  const removeCount = _subGuardNotifyCache.size - SUB_GUARD_NOTIFY_CACHE_MAX;
  for (let i = 0; i < removeCount; i++) _subGuardNotifyCache.delete(sorted[i][0]);
}

function getSubGuardSettingsSnapshot() {
  const s = (k, def) => {
    try { return db.getSetting(k) ?? def; } catch (_) { return def; }
  };
  const mode = String(s('guard_mode', 'off') || 'off');
  const winSec = Math.max(1, Math.round((parseInt(s('guard_token_window_ms', '60000'), 10) || 60000) / 1000));
  const maxReq = Math.max(1, parseInt(s('guard_token_max_req', '20'), 10) || 20);
  const banMin = Math.max(1, Math.round((parseInt(s('guard_token_ban_ms', '900000'), 10) || 900000) / 60000));
  const autoReset = Math.max(0, parseInt(s('guard_auto_reset_ua_24h_limit', '0'), 10) || 0);
  return { mode, winSec, maxReq, banMin, autoReset };
}

function buildSubGuardRuleLines(snapshot = getSubGuardSettingsSnapshot()) {
  const { mode, winSec, maxReq, banMin, autoReset } = snapshot;
  const modeText = mode === 'enforce'
    ? '拦截非代理软件请求'
    : (mode === 'observe' ? '仅记录未知客户端（不拦截）' : '不拦截客户端类型');
  const rateText = (winSec === 60 ? '每分钟' : ('每 ' + winSec + ' 秒')) + '最多拉取 ' + maxReq + ' 次（超限临时封 ' + banMin + ' 分钟）';
  const resetText = autoReset > 0
    ? ('24h 内出现第 ' + (autoReset + 1) + ' 个客户端自动重置订阅和 UUID')
    : '24h 不自动重置订阅';
  return [modeText, rateText, resetText];
}

function formatSubGuardTriggerReason(reasonKey, snapshot = getSubGuardSettingsSnapshot()) {
  const { banMin } = snapshot;
  switch (reasonKey) {
    case 'token_auto_reset_ua':
      return '在 24 小时内使用客户端数量超出上限，原订阅链接及节点凭据已自动重置';
    case 'token_abuse_detected':
      return '短时间内存在高频切换行为，已触发临时保护（约 ' + banMin + ' 分钟后自动恢复）';
    case 'token_rate_limited':
    case 'ip_rate_limited':
    case 'token_temporarily_blocked':
    default:
      return '短时间内拉取频率过高，已触发临时限流保护（约 ' + banMin + ' 分钟后自动恢复）';
  }
}

function nowShanghaiText() {
  return formatDateTimeInTimeZone(new Date(), 'Asia/Shanghai', true);
}

const { decrypt } = require('../utils/crypto');

function getBotToken() {
  return process.env.TG_BOT_TOKEN || decrypt(db.getSetting('tg_bot_token')) || '';
}

function getConfig() {
  // 统一优先使用环境变量 TG_BOT_TOKEN（功能机器人与通知机器人合一），保留 DB 回退以兼容单元测试/旧配置
  const token = getBotToken();
  const chatId = db.getSetting('tg_chat_id');
  return (token && chatId) ? { token, chatId } : null;
}

function clipTgText(text, maxLen = 1400) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + '\n...（内容过长，请登录后台查看完整工单）';
}

function escTg(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// 给 fetch 调用加统一超时（默认 8s），避免 TG API 长时间无响应阻塞
const TG_FETCH_TIMEOUT_MS = 8000;
async function tgFetch(url, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TG_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally { clearTimeout(timer); }
}

async function send(text) {
  const cfg = getConfig();
  if (!cfg) return;
  try {
    const res = await tgFetch(`https://api.telegram.org/bot${cfg.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.chatId, text, parse_mode: 'HTML' })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      logger.warn({ status: res.status, body }, 'TG send failed');
    }
  } catch (e) { logger.error({ err: e.message }, 'TG send error'); }
}

async function sendToUser(telegramId, text) {
  // 直接发给指定 TG 用户（使用环境变量 TG_BOT_TOKEN 或数据库配置）
  const token = getBotToken();
  if (!token || !telegramId) return false;
  try {
    const res = await tgFetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: telegramId, text, parse_mode: 'HTML' })
    });
    const data = await res.json();
    if (!data.ok) {
      logger.warn({ telegramId, desc: data.description }, 'TG sendToUser failed');
      return false;
    }
    return true;
  } catch (e) {
    logger.warn({ err: e.message, telegramId }, 'TG sendToUser error');
    return false;
  }
}

// 通知类型
const notify = {
  nodeDown(nodeName) {
    if (db.getSetting('tg_on_node_down') !== 'true') return Promise.resolve();
    return send([
      '🔴 <b>节点已离线</b>',
      `🌐 节点：<b>${escTg(nodeName)}</b>`,
      '📌 说明：健康检测连续失败，已暂标离线，请留意恢复情况',
      `🕒 时间：${nowShanghaiText()}`,
    ].join('\n')).catch(() => {});
  },
  nodeUp(nodeName) {
    // 恢复通知复用 node_down 开关：关心掉线则同时关心恢复
    if (db.getSetting('tg_on_node_down') !== 'true') return Promise.resolve();
    return send([
      '🟢 <b>节点已恢复上线</b>',
      `🌐 节点：<b>${escTg(nodeName)}</b>`,
      '📌 说明：节点连接检测已恢复正常',
      `🕒 时间：${nowShanghaiText()}`,
    ].join('\n')).catch(() => {});
  },
  nodeBlocked(nodeName, action) {
    if (db.getSetting('tg_on_node_blocked') !== 'true') return Promise.resolve();
    return send([
      '🧱 <b>节点疑似被墙</b>',
      `🌐 节点：<b>${escTg(nodeName)}</b>`,
      `🛠️ 处理：${escTg(action || '等待管理员排查')}`,
      `🕒 时间：${nowShanghaiText()}`,
    ].join('\n')).catch(() => {});
  },
  nodeIpChanged(nodeName, oldIp, newIp) {
    // 复用节点离线开关：关心节点状态则同时关心 IP 变更
    if (db.getSetting('tg_on_node_down') !== 'true') return Promise.resolve();
    return send([
      '🔁 <b>节点 IP 已自动同步</b>',
      `🌐 节点：<b>${escTg(nodeName)}</b>`,
      `📍 变更：<code>${escTg(oldIp)}</code> → <code>${escTg(newIp)}</code>`,
      '📌 说明：检测到公网 IP 变动，面板记录已自动更新',
      `🕒 时间：${nowShanghaiText()}`,
    ].join('\n')).catch(() => {});
  },
  rotate(result) {
    if (db.getSetting('tg_on_rotate') !== 'true') return Promise.resolve();
    const ok = result?.success ?? 0;
    const fail = result?.failed ?? 0;
    const lines = [
      '🔄 <b>每日自动轮换完成</b>',
      `📡 节点同步：成功 <b>${ok}</b> 个${fail > 0 ? ` / 失败 <b>${fail}</b> 个` : ''}`,
      `🔑 凭据重置：UUID <b>${result?.uuidCount ?? 0}</b> · 订阅链接 <b>${result?.tokenCount ?? 0}</b>`,
      `🕒 时间：${nowShanghaiText()}`,
    ];
    return send(lines.join('\n')).catch(() => {});
  },
  abuse(username, ipCount) {
    if (db.getSetting('tg_on_abuse') !== 'true') return Promise.resolve();
    return send([
      '⚠️ <b>订阅拉取异常</b>',
      `👤 用户：<b>${escTg(username)}</b>`,
      `📊 详情：短时间内出现 <b>${ipCount}</b> 个不同 IP 拉取订阅`,
      '💡 建议：核查是否存在分享或转卖行为',
      `🕒 时间：${nowShanghaiText()}`,
    ].join('\n')).catch(() => {});
  },
  trafficExceed(username, bytes, detail = {}) {
    if (db.getSetting('tg_on_traffic') !== 'true') return Promise.resolve();
    const gb = (bytes / 1073741824).toFixed(2);
    const lines = [
      '📊 <b>用户流量超标提醒</b>',
      `👤 用户：<b>${escTg(username)}</b>`,
      `📈 今日已用：<b>${gb} GB</b>`,
    ];
    if (Number.isFinite(detail?.thresholdGb)) {
      lines.push(`⚠️ 预警阈值: ${detail.thresholdGb} GB`);
    }
    if (detail?.actionText) {
      lines.push(`🛠️ 执行策略: ${escTg(detail.actionText)}`);
    }
    lines.push(`🕒 时间：${nowShanghaiText()}`);
    return send(lines.join('\n')).catch(() => {});
  },
  userRegister(username, profile) {
    if (db.getSetting('tg_on_register') !== 'true') return Promise.resolve();
    const total = db.getUserCount();
    const { getGroupLabel } = require('../utils/userGroup');
    const lv = profile?.trust_level ?? 0;
    const method = profile?.register_method || (profile?.auth_type === 'email' ? '邮箱注册' : (profile?.auth_type || '未知'));
    const lines = [
      '👤 <b>新用户注册</b>',
      `• 用户名：<b>${escTg(username)}</b>`,
    ];
    if (profile?.name && profile.name !== username) lines.push(`• 昵称：${escTg(profile.name)}`);
    if (profile?.email) lines.push(`• 邮箱：<code>${escTg(profile.email)}</code>`);
    lines.push(`• 方式：${escTg(method)}`);
    if (profile?.invite_code) {
      const inviterPart = profile?.inviter_username ? ` (邀请人: ${profile.inviter_username})` : '';
      lines.push(`• 邀请码: <code>${escTg(profile.invite_code)}</code>${escTg(inviterPart)}`);
    }
    lines.push(`• 用户组: ${escTg(getGroupLabel(lv))}`);
    if (profile?.traffic_limit !== undefined && profile?.traffic_limit !== null) {
      const lim = Number(profile.traffic_limit);
      const limText = lim < 0
        ? '无限流量'
        : (lim === 0 ? '0 GB（历史已领体验流量）' : `${(lim / 1073741824).toFixed(lim % 1073741824 === 0 ? 0 : 2)} GB 体验流量`);
      lines.push(`• 初始流量: ${escTg(limText)}`);
    }
    lines.push(`• 当前总人数：<b>${total}</b>`);
    lines.push(`🕒 时间：${nowShanghaiText()}`);
    return send(lines.join('\n')).catch(() => {});
  },
  deploy(nodeName, success, detail) {
    if (db.getSetting('tg_on_deploy') !== 'true') return Promise.resolve();
    const lines = [
      success ? '🚀 <b>节点部署成功</b>' : '❌ <b>节点部署失败</b>',
      `🌐 节点：<b>${escTg(nodeName)}</b>`,
    ];
    if (detail && typeof detail === 'object') {
      if (detail.protocol) lines.push(`🧩 协议：<b>${escTg(detail.protocol)}</b>`);
      if (detail.endpoint) lines.push(`📍 地址：<code>${escTg(detail.endpoint)}</code>`);
      if (detail.path) lines.push(`🛣️ 路径：<code>${escTg(detail.path)}</code>`);
      if (detail.outbound) lines.push(`🔌 出口：${escTg(detail.outbound)}`);
      if (detail.users != null) lines.push(`👥 用户：<b>${escTg(detail.users)}</b> 个`);
      if (detail.extra) lines.push(`📌 备注：${escTg(detail.extra)}`);
      if (detail.error) lines.push(`📝 原因：${escTg(detail.error)}`);
    } else if (detail) {
      lines.push(`${success ? '📝 详情' : '📝 原因'}：${escTg(detail)}`);
    }
    lines.push(`🕒 时间：${nowShanghaiText()}`);
    return send(lines.join('\n')).catch(() => {});
  },
  ops(msg) {
    if (db.getSetting('tg_on_ops') !== 'true') return Promise.resolve();
    let text = String(msg || '').trim();
    if (text && !text.includes('🕒 时间')) {
      text += `\n🕒 时间：${nowShanghaiText()}`;
    }
    return send(text).catch(() => {});
  },
  abuseAlert(nodeName, alertType, detail) {
    // 复用 ops 通知开关
    if (db.getSetting('tg_on_ops') !== 'true') return Promise.resolve();
    const typeLabel = {
      'high_conn_count': '⚡ 连接数异常',
      'traffic_spike': '📈 流量速率异常',
    }[alertType] || `⚠️ ${escTg(alertType)}`;
    const lines = [
      '🚨 <b>节点滥用告警</b>',
      `🌐 节点：<b>${escTg(nodeName)}</b>`,
      `🏷️ 类型：${typeLabel}`,
    ];
    if (typeof detail === 'object' && detail) {
      if (detail.userId) lines.push(`👤 用户 ID：<code>${escTg(detail.userId)}</code>`);
      if (detail.totalConns) lines.push(`🔌 活跃连接：<b>${escTg(detail.totalConns)}</b>`);
      if (detail.rateMbps) lines.push(`📶 实时速率：<b>${escTg(detail.rateMbps)} Mbps</b>`);
    }
    lines.push(`🕒 时间：${nowShanghaiText()}`);
    return send(lines.join('\n')).catch(() => {});
  },
  // 给指定用户发流量预警（不走 ops 通道，发到用户私聊）
  async userTrafficAlert(user, usedGb, thresholdGb = null) {
    if (!user || !user.telegram_id) return false;
    const threshLine = Number.isFinite(thresholdGb) ? `（预警阈值 ${thresholdGb} GB）` : '，已超出预警阈值';
    const text = `⚠️ <b>流量预警</b>\n\n您今日已用 <b>${usedGb.toFixed(2)} GB</b>${escTg(threshLine)}。\n\n💡 如需核对用量，可发送 /traffic 查看近 7 天流量；如非本人使用，请尽快前往面板重置订阅。\n本人使用请忽略。`;
    return await sendToUser(user.telegram_id, text);
  },
  // 用户长期未签到即将删除注销预警通知（提前 1 天私聊预警）
  async warnNoCheckin(user, inactiveDays, deleteDays) {
    if (!user || !user.telegram_id) return false;
    const text = `⚠️ <b>账号即将注销预警</b>\n\n`
      + `亲爱的 <b>${escTg(user.username)}</b>：\n`
      + `系统检测到您已连续 <b>${inactiveDays} 天</b> 未在 Telegram 签到。\n\n`
      + `📌 <b>平台规则</b>：\n`
      + `根据平台保活规则，若连续 <b>${deleteDays} 天</b> 未签到，您的账号及节点订阅将在 <b>明日凌晨</b> 被系统自动注销清理。\n\n`
      + `💡 <b>如何保留账号？</b>\n`
      + `无需繁琐操作，直接在此处回复发送：<code>/checkin</code> 即可立即完成签到并重置保活周期！`;
    return await sendToUser(user.telegram_id, text);
  },
  // 订阅风控触发通知（仅 429 与 24h 多客户端重置，24h 内全账号最多通知 1 次，不暴露用户名/IP/UA）
  async userSubGuardAlert(user, reasonKey, opts = {}) {
    if (!user || !user.id || !user.telegram_id || user.is_blocked) return false;
    try {
      if (db.getSetting('guard_notify_user_tg') === 'false') return false;
      const botToken = getBotToken();
      if (!botToken) return false;
    } catch (_) {
      return false;
    }

    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    const cacheKey = String(user.id);
    const cachedAt = _subGuardNotifyCache.get(cacheKey);
    if (cachedAt && now - cachedAt < SUB_GUARD_NOTIFY_WINDOW_MS) {
      return false;
    }

    // 跨重启持久化兜底检查（若真实 DB 存在 audit_log）
    try {
      const d = typeof db.getDb === 'function' ? db.getDb() : null;
      if (d) {
        const cutoffSql = toSqlUtc(new Date(now - SUB_GUARD_NOTIFY_WINDOW_MS));
        const recent = d.prepare(
          "SELECT 1 FROM audit_log WHERE user_id = ? AND action = 'sub_guard_user_tg_notify' AND created_at >= ? LIMIT 1"
        ).get(user.id, cutoffSql);
        if (recent) {
          _subGuardNotifyCache.set(cacheKey, now);
          trimSubGuardCache(now);
          return false;
        }
      }
    } catch (_) { /* 单元测试或无 audit_log 时忽略 */ }

    // 并发重入前先行占位，防止同秒多次 429 连发多条私聊
    _subGuardNotifyCache.set(cacheKey, now);
    trimSubGuardCache(now);

    const snapshot = getSubGuardSettingsSnapshot();
    const triggerReason = formatSubGuardTriggerReason(reasonKey, snapshot);
    const ruleLines = buildSubGuardRuleLines(snapshot);

    const text =
      '🛡️ <b>订阅安全风控提醒</b>\n\n' +
      '系统检测到您的订阅<b>' + escTg(triggerReason) + '</b>，当前请求已被安全策略保护性处理。\n\n' +
      '<blockquote>📌 <b>当前系统规则</b>\n' + ruleLines.map((l) => '• ' + escTg(l)).join('\n') + '</blockquote>\n\n' +
      '💡 <b>处理建议</b>\n' +
      '<b>1.</b> 若为本人操作，请降低客户端自动更新频率，勿用浏览器直接打开，避免多设备短时频繁切换。\n' +
      '<b>2.</b> 若已触发自动重置，请前往网站后台重新复制最新订阅地址导入。\n' +
      '<b>3.</b> 若怀疑链接泄露或非本人操作，请立即登录网站后台手动点击「<b>重置订阅</b>」，使旧链接失效。\n\n' +
      '<b>为避免打扰，24 小时内订阅风控只通知一次。</b>';

    const ok = await sendToUser(user.telegram_id, text);
    if (ok) {
      try {
        db.addAuditLog?.(user.id, 'sub_guard_user_tg_notify', '已私聊发送订阅风控提醒: ' + reasonKey, 'system');
      } catch (_) {}
    } else {
      // 发送失败时释放占位，避免 24h 内不再重试提醒
      if (_subGuardNotifyCache.get(cacheKey) === now) {
        _subGuardNotifyCache.delete(cacheKey);
      }
    }
    return ok;
  },
  ticketCreated(ticket, user, content) {
    if (db.getSetting('tg_on_ticket') === 'false') return Promise.resolve();
    const diag = (ticket && ticket.diagnostic) || {};
    const groupText = diag.groupName || '默认用户组';
    const statusText = diag.isFrozen ? ('已冻结' + (diag.freezeReason ? '：' + diag.freezeReason : '')) : '正常';
    const lines = [
      `🎫 <b>收到新工单</b>  <code>${escTg(ticket?.ticket_no || '')}</code>`,
      `👤 用户：<b>${escTg(user?.username || '-')}</b>（${escTg(groupText)} · ${escTg(statusText)}）`,
      `📂 分类：${escTg(ticket?.categoryLabel || ticket?.category || '其他')}${diag.remainingText ? ` ｜ 剩余流量：${escTg(diag.remainingText)}` : ''}`,
    ];
    const extra = [];
    if (ticket?.node_name) extra.push(`🌐 节点：${escTg(ticket.node_name)}`);
    if (ticket?.client_app) extra.push(`📱 客户端：${escTg(ticket.client_app)}`);
    if (extra.length) lines.push(extra.join(' ｜ '));
    lines.push(`📌 标题：<b>${escTg(ticket?.title || '')}</b>`);
    lines.push(`<blockquote>${escTg(clipTgText(content, 1400))}</blockquote>`);
    lines.push(`🕒 时间：${nowShanghaiText()}`);
    return send(lines.join('\n')).catch(() => {});
  },
  ticketUserReply(ticket, user, content) {
    if (db.getSetting('tg_on_ticket') === 'false') return Promise.resolve();
    const lines = [
      `💬 <b>工单有新回复</b>  <code>${escTg(ticket?.ticket_no || '')}</code>`,
      `👤 用户：<b>${escTg(user?.username || '-')}</b> ｜ 分类：${escTg(ticket?.categoryLabel || ticket?.category || '其他')}`,
      `📌 标题：<b>${escTg(ticket?.title || '')}</b>`,
      `<blockquote>${escTg(clipTgText(content, 1400))}</blockquote>`,
      `🕒 时间：${nowShanghaiText()}`,
    ];
    return send(lines.join('\n')).catch(() => {});
  },
  ticketAdminReply(user, ticket, replyContent) {
    if (!user || !user.telegram_id) return Promise.resolve(false);
    const lines = [
      `💬 <b>您的工单收到管理员回复</b>`,
      `🎫 单号: <code>${escTg(ticket?.ticket_no || '')}</code>`,
      `📌 标题: ${escTg(ticket?.title || '')}`,
      `<blockquote>${escTg(clipTgText(replyContent, 900))}</blockquote>`,
      `💡 请登录面板「⚙️ 设置 → 🎫 工单支持」查看完整对话或关闭工单。`,
    ];
    return sendToUser(user.telegram_id, lines.join('\n')).catch(() => false);
  }
};

module.exports = {
  send,
  sendToUser,
  escTg,
  notify,
  _test: {
    _subGuardNotifyCache,
    buildSubGuardRuleLines,
    formatSubGuardTriggerReason,
  },
};
