const express = require('express');
const db = require('../services/database');
const { formatBytes } = require('../utils/formatBytes');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { buildNodesOnlineSnapshot } = require('./admin/adminNodes');
const { USER_GROUPS } = require('../utils/userGroup');
const { buildAwsBindingRows } = require('../utils/awsPeer');

const router = express.Router();
router.use(requireAuth, requireAdmin);

router.get('/', (req, res) => {
  const tgEvents = {};
  ['tg_on_node_down','tg_on_node_blocked','tg_on_rotate','tg_on_abuse','tg_on_traffic','tg_on_register','tg_on_deploy','tg_on_ops'].forEach(k => {
    tgEvents[k] = db.getSetting(k) === 'true';
  });
  tgEvents.tg_on_ticket = db.getSetting('tg_on_ticket') !== 'false';
  const { allNodes, onlineAgents, nodeOnlineCount, nodeOnlineUsers, totalOnlineUsers } = buildNodesOnlineSnapshot();

  let tgBotUsername = '';
  try {
    const tgbot = require('../services/tgbot');
    tgBotUsername = (tgbot.getBotUsername && tgbot.getBotUsername()) || '';
  } catch (_) {}

  res.render('admin', {
    users: [],
    nodes: allNodes,
    awsBindableNodes: buildAwsBindingRows(allNodes),
    onlineAgents,
    nodeOnlineCount,
    nodeOnlineUsers,
    totalOnlineUsers,
    logs: { rows: [], total: 0 },
    globalTraffic: db.getGlobalTraffic(),
    todayTraffic: db.getTodayTraffic(),
    usersTraffic: { rows: [], total: 0 },
    formatBytes,
    tgBotEnvConfigured: Boolean(process.env.TG_BOT_TOKEN),
    tgBotConfigured: Boolean(process.env.TG_BOT_TOKEN || db.getSetting('tg_bot_token')),
    tgBotUsername,
    tgChatId: db.getSetting('tg_chat_id') || '',
    smtpEnabled: db.getSetting('smtp_enabled') === 'true',
    smtpHost: db.getSetting('smtp_host') || '',
    smtpPort: parseInt(db.getSetting('smtp_port') || '587', 10) || 587,
    smtpSecure: db.getSetting('smtp_secure') === 'true',
    smtpUser: db.getSetting('smtp_user') || '',
    smtpFromName: db.getSetting('smtp_from_name') || 'Xiaoyizi 安全中心',
    smtpFromEmail: db.getSetting('smtp_from_email') || '',
    tgEvents,
    announcement: db.getSetting('announcement') || '',
    autoDeleteUnboundEnabled: db.getSetting('auto_delete_unbound_tg_enabled') === 'true',
    autoDeleteUnboundDays: parseInt(db.getSetting('auto_delete_unbound_tg_days'), 10) || 7,
    inviteRegistrationOpen: db.getSetting('invite_registration_enabled') !== 'false',
    inviteCodePriceGb: db.getInvitePriceGb(),
    inviteAdminSummary: db.getInviteAdminSummary(),
    allowedEmailDomains: db.getSetting('allowed_email_domains') || '',
    userCount: db.getUserCount(),
    tgBoundUserCount: db.getTgBoundUserCount(),
    defaultTrafficLimit: parseInt(db.getSetting('default_traffic_limit')),
    defaultUserGroup: Math.max(0, Math.min(3, parseInt(db.getSetting('default_user_group'), 10) || 0)),
    USER_GROUPS,
    subVisibleVless: db.getSetting('sub_visible_vless') !== 'false',
    subVisibleSs: db.getSetting('sub_visible_ss') !== 'false',
    subVisibleHy2: db.getSetting('sub_visible_hy2') !== 'false',
  });
});

module.exports = router;
