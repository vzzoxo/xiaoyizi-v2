const express = require('express');
const db = require('../services/database');
const farm = require('../services/farm');
const shop = require('../services/shop');
const { requireAuth } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { getClientIp } = require('../utils/clientIp');
const { formatBytes } = require('../utils/formatBytes');
const { getGroup, getGroupLabel } = require('../utils/userGroup');
const { formatDateTimeInTimeZone } = require('../utils/time');

const router = express.Router();

// 商品兑换中心页面
router.get('/shop', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id) || req.user;
  shop.ensureTables();
  farm.ensureTables();

  const items = shop.getItemsForUser(user);
  const remainingBytes = shop.getUserRemainingBytes(user);
  const seedBag = farm.getSeedBag(user.id);
  const inviteStatus = db.getInviteGenerateStatusByUser(user.id, !!user.is_admin);
  const orderCount = shop.countUserOrders(user.id);

  res.render('shop', {
    user,
    userGroup: getGroup(user.trust_level),
    userGroupLabel: getGroupLabel(user.trust_level),
    formatBytes,
    formatDateTimeInTimeZone,
    items,
    remainingBytes,
    isInfinite: Number(user.traffic_limit) < 0,
    seedBag,
    orderCount,
    inviteEnabled: db.getSetting('invite_registration_enabled') !== 'false',
    activeInviteCodes: inviteStatus.activeCodes || (inviteStatus.activeInvite ? [inviteStatus.activeInvite] : []),
    usedInviteCount: inviteStatus.usedInviteCount || 0,
    invitePriceGb: inviteStatus.priceGb ?? 100,
    nextInviteGenerateAt: inviteStatus.nextGenerateAt || null,
    inviteBlockReason: inviteStatus.blockReason || '',
  });
});

// 获取商品列表 + 用户实时资产状态
router.get('/api/shop/items', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id) || req.user;
  const items = shop.getItemsForUser(user);
  const remainingBytes = shop.getUserRemainingBytes(user);
  const seedBag = farm.getSeedBag(user.id);
  const inviteStatus = db.getInviteGenerateStatusByUser(user.id, !!user.is_admin);
  res.json({
    ok: true,
    items,
    remainingBytes,
    isInfinite: Number(user.traffic_limit) < 0,
    seedBag,
    orderCount: shop.countUserOrders(user.id),
    activeInviteCodes: inviteStatus.activeCodes || (inviteStatus.activeInvite ? [inviteStatus.activeInvite] : []),
    usedInviteCount: inviteStatus.usedInviteCount || 0,
    nextInviteGenerateAt: inviteStatus.nextGenerateAt || null,
    inviteBlockReason: inviteStatus.blockReason || '',
  });
});

// 兑换商品
router.post('/api/shop/purchase', requireAuth, csrfProtection, express.json(), (req, res) => {
  const itemId = String(req.body?.itemId || '').trim();
  const qty = req.body?.qty != null ? Number(req.body.qty) : 1;
  const ip = req.clientIp || getClientIp(req) || '';
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);

  const result = shop.purchaseItem(req.user.id, itemId, qty, { ip, ua });
  const freshUser = db.getUserById(req.user.id) || req.user;
  const items = shop.getItemsForUser(freshUser);
  const remainingBytes = shop.getUserRemainingBytes(freshUser);
  const seedBag = farm.getSeedBag(freshUser.id);
  const inviteStatus = db.getInviteGenerateStatusByUser(freshUser.id, !!freshUser.is_admin);

  const statusCode = result.ok ? 200 : (result.reason === 'item_not_found' ? 404 : 400);
  res.status(statusCode).json({
    ...result,
    items,
    remainingBytes,
    seedBag,
    orderCount: shop.countUserOrders(freshUser.id),
    activeInviteCodes: inviteStatus.activeCodes || (inviteStatus.activeInvite ? [inviteStatus.activeInvite] : []),
    usedInviteCount: inviteStatus.usedInviteCount || 0,
    nextInviteGenerateAt: inviteStatus.nextGenerateAt || null,
    inviteBlockReason: inviteStatus.blockReason || '',
  });
});

// 我的兑换记录（分页，严格按 req.user.id 隔离）
router.get('/api/shop/orders', requireAuth, (req, res) => {
  const page = Number(req.query?.page) || 1;
  const pageSize = Number(req.query?.pageSize) || 10;
  const data = shop.listUserOrders(req.user.id, page, pageSize);
  res.json({ ok: true, ...data });
});

module.exports = router;
