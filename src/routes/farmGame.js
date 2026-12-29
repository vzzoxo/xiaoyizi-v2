const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../services/database');
const farm = require('../services/farm');
const shop = require('../services/shop');
const { verifyTgInitData } = require('../utils/tgGame');
const { csrfProtection } = require('../middleware/csrf');
const { getClientIp } = require('../utils/clientIp');

const router = express.Router();

const farmApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { ok: false, error: '操作过于频繁，请稍后再试' },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    if (req.user?.id) return `farm:user:${req.user.id}`;
    return `farm:ip:${req.clientIp || getClientIp(req)}`;
  },
});

// TG WebApp 使用 initData HMAC 鉴权；网页 Session 路径强制校验 CSRF
function csrfIfSession(req, res, next) {
  if (req.body && typeof req.body.initData === 'string' && req.body.initData.trim()) {
    return next();
  }
  return csrfProtection(req, res, next);
}

router.use('/farm/api', express.json(), farmApiLimiter, csrfIfSession);

// 农场页面（支持 TG WebApp 与网站直接访问）
router.get('/farm-game', (req, res) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'self' https://web.telegram.org https://desktop.telegram.org");
  res.render('farm-game', { nonce: res.locals.nonce || '' });
});

// 仙姑灵签总开关（默认关闭，代码保留；如需重新开放，设置 settings.fortune_enabled='true' 或 FORTUNE_ENABLED=true）
function isFortuneEnabled() {
  try {
    if (process.env.FORTUNE_ENABLED === 'true') return true;
    return db.getSetting && db.getSetting('fortune_enabled') === 'true';
  } catch (_) {
    return false;
  }
}

// 仙姑灵签页面（关闭时拦截直接访问，保留完整代码以便日后重开）
router.get('/fortune', (req, res) => {
  if (!isFortuneEnabled()) {
    return res.status(404).type('text/plain; charset=utf-8').send('仙姑灵签暂未开放');
  }
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'self' https://web.telegram.org https://desktop.telegram.org");
  let fortuneStats = { uniqueUsers: 0, totalDraws: 0, totalBonusBytes: 0 };
  try {
    fortuneStats = require('../services/fortune').getGlobalStats();
  } catch {}
  res.render('fortune', { nonce: res.locals.nonce || '', fortuneStats });
});

// 支持 TG initData 认证 + 网站登录 Session 双认证
function resolveUser(req) {
  const initData = req.body?.initData;
  if (initData) {
    const tgUser = verifyTgInitData(initData);
    if (!tgUser || tgUser.id == null) return { error: '验证失败' };
    const user = db.getDb().prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(tgUser.id));
    if (!user) return { error: '未绑定账号，请先在机器人里绑定' };
    if (user.is_blocked) return { error: '账号已被封禁' };
    return { user };
  }
  if (req.isAuthenticated && req.isAuthenticated() && req.user?.id) {
    const user = db.getDb().prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!user) return { error: '用户不存在' };
    if (user.is_blocked) return { error: '账号已被封禁' };
    if (!user.telegram_id) return { error: '请先绑定 Telegram 账号后再进行签到和种菜', unboundTg: true };
    return { user };
  }
  return { error: '请先登录网站面板或在 Telegram 机器人中打开农场' };
}

// 组装返回给前端的完整状态
function buildPayload(user) {
  const st = farm.getState(user);
  const remainingBytes = shop.getUserRemainingBytes(user);
  const seedShopItems = shop.getItemsForUser(user)
    .filter(it => it.type === 'farm_seed')
    .map(it => {
      const cfg = it.config || {};
      const cropId = cfg.cropId || (it.id === 'seed-dew-lotus' ? 'dew_lotus' : 'lotus');
      const cropDef = (st.crops || []).find(c => c.id === cropId) || null;
      return {
        id: it.id,
        cropId,
        name: it.name,
        basePriceGb: Number(it.basePriceGb ?? it.priceGb) || 0,
        priceGb: Number(it.priceGb) || 0,
        discountRate: Number(it.discountRate || 1),
        discountLabel: it.discountLabel || '',
        availableStock: Number(it.availableStock),
        dailyLimit: Number(it.dailyLimit) || 0,
        totalLimit: Number(it.totalLimit) || 0,
        maxQty: Number(it.maxQty) || 20,
        todayBought: Number(it.todayBought) || 0,
        totalBought: Number(it.totalBought) || 0,
        ownedCount: Number(st.seedBag?.[cropId] || 0),
        hours: Number(cfg.hours || cropDef?.hours || 0),
        yieldGb: Number(cfg.yieldGb || cropDef?.yieldGb || 0),
        canBuy: !!it.canBuy,
        blockReason: it.blockReason || '',
      };
    });
  return {
    ok: true,
    group: Math.min(Math.max(user.trust_level || 0, 0), 3),
    unlocked: st.unlocked,
    totalPlots: farm.TOTAL_PLOTS,
    seeds: st.seeds,
    totalSeeds: st.totalSeeds,
    seedBag: st.seedBag,
    seedCap: st.seedCap,
    fertilizer: st.fertilizer,
    fertilizerCap: st.fertilizerCap,
    fertilizerDailyMin: st.fertilizerDailyMin,
    fertilizerDailyMax: st.fertilizerDailyMax,
    fertilizerReduceHours: st.fertilizerReduceHours,
    fertilizerMaxPerPlot: st.fertilizerMaxPerPlot,
    stealProtectMinutes: st.stealProtectMinutes,
    crops: st.crops,
    seedShopItems,
    remainingBytes,
    infinite: user.traffic_limit < 0,
    cropHours: farm.CROP.hours,
    cropYieldGb: st.cropYieldGb,
    cropName: st.cropName,
    cropEmoji: st.cropEmoji,
    stealPerGb: farm.STEAL_PER_GB,
    stealMaxGb: farm.STEAL_MAX_PER_PLOT_GB,
    stealDailyLimit: farm.STEAL_DAILY_LIMIT,
    stealLeftToday: st.stealLeftToday,
    matureCount: st.matureCount,
    plots: st.plots.map(p => ({
      slot: p.slot,
      locked: p.locked,
      planted: !!p.crop,
      cropId: p.crop ? p.crop.id : null,
      cropName: p.crop ? p.crop.name : '',
      cropShortName: p.crop ? p.crop.shortName : '',
      cropEmoji: p.crop ? p.crop.emoji : '',
      cropHours: p.crop ? p.crop.hours : 0,
      cropYieldGb: p.crop ? p.crop.yieldGb : 0,
      mature: p.crop ? p.mature : false,
      protected: p.crop ? !!p.protected : false,
      protectRemainSec: p.crop ? (p.protectRemainSec || 0) : 0,
      fertilizedCount: p.crop ? (p.fertilizedCount || 0) : 0,
      canFertilize: p.crop ? !!p.canFertilize : false,
      remainingSec: p.crop ? p.remainingSec : 0,
      totalSec: p.crop ? p.totalSec : 0,
      expectedGb: p.crop ? p.expectedGb : 0,
      stolenGb: p.crop ? p.stolenGb : 0,
    })),
  };
}

// 状态
router.post('/farm/api/state', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  res.json(buildPayload(r.user));
});

// 播种（消耗 1 颗指定作物种子，默认 lotus 兼容旧调用）
router.post('/farm/api/plant', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  const slot = Number(req.body?.slot);
  const cropId = req.body?.cropId ? String(req.body.cropId) : 'lotus';
  const result = farm.plant(r.user, slot, cropId);
  const payload = buildPayload(db.getDb().prepare('SELECT * FROM users WHERE id = ?').get(r.user.id));
  res.json({ ...payload, action: result });
});

// 施肥（消耗 1 袋肥料，减少成熟时间 2 小时，不限次数）
router.post('/farm/api/fertilize', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  const slot = Number(req.body?.slot);
  const result = farm.fertilize(r.user, slot);
  const payload = buildPayload(db.getDb().prepare('SELECT * FROM users WHERE id = ?').get(r.user.id));
  res.json({ ...payload, action: result });
});

// 农场内直接购种（支持 TG initData + 网页 Session 双认证，仅限启用中的 farm_seed 商品，复用 shop.purchaseItem 原子扣费）
router.post('/farm/api/buy-seed', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });

  const requestedItemId = req.body?.itemId ? String(req.body.itemId).trim() : '';
  const requestedCropId = req.body?.cropId ? String(req.body.cropId).trim() : '';
  const qty = req.body?.qty != null ? Number(req.body.qty) : 1;

  shop.ensureTables();
  const seedItems = shop.getItemsForUser(r.user).filter(it => it.type === 'farm_seed');
  const target = requestedItemId
    ? seedItems.find(it => it.id === requestedItemId)
    : seedItems.find(it => (it.config && it.config.cropId) === requestedCropId);

  if (!target) {
    const payload = buildPayload(db.getDb().prepare('SELECT * FROM users WHERE id = ?').get(r.user.id));
    return res.json({ ...payload, action: { ok: false, error: '该种子暂未上架或已下架' } });
  }

  const ip = req.clientIp || getClientIp(req) || '';
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  const result = shop.purchaseItem(r.user.id, target.id, qty, { ip, ua });
  const freshUser = db.getDb().prepare('SELECT * FROM users WHERE id = ?').get(r.user.id) || r.user;
  const payload = buildPayload(freshUser);
  return res.json({ ...payload, action: result });
});

// 收获单块
router.post('/farm/api/harvest', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  const slot = Number(req.body?.slot);
  const result = farm.harvest(r.user, slot);
  const payload = buildPayload(db.getDb().prepare('SELECT * FROM users WHERE id = ?').get(r.user.id));
  res.json({ ...payload, action: result });
});

// 一键收获
router.post('/farm/api/harvest-all', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  const result = farm.harvestAll(r.user);
  const payload = buildPayload(db.getDb().prepare('SELECT * FROM users WHERE id = ?').get(r.user.id));
  res.json({ ...payload, action: result });
});

// 随机访问一个邻居农场（无好友系统，纯随机串门偷菜）
router.post('/farm/api/visit', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  res.json(farm.getRandomFarm(r.user));
});

// 偷一块邻居的成熟作物
router.post('/farm/api/steal', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  const victimId = Number(req.body?.victimId);
  const slot = Number(req.body?.slot);
  res.json(farm.steal(r.user, victimId, slot));
});

// 每日签到（TG 与网站共用同一套签到记录与发种子逻辑）
router.post('/farm/api/checkin', express.json(), (req, res) => {
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  const { executeCheckinForUser } = require('../services/tgbot');
  const checkinRes = executeCheckinForUser(r.user);
  const freshUser = db.getDb().prepare('SELECT * FROM users WHERE id = ?').get(r.user.id);
  const payload = buildPayload(freshUser);
  res.json({ ...payload, checkin: checkinRes });
});

// 每月求签状态
router.post('/farm/api/fortune/state', express.json(), (req, res) => {
  if (!isFortuneEnabled()) {
    return res.status(403).json({ ok: false, disabled: true, error: '仙姑灵签暂未开放' });
  }
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  const fortune = require('../services/fortune');
  res.json(fortune.getState(r.user));
});

// 每月求签摇签
router.post('/farm/api/fortune/draw', express.json(), (req, res) => {
  if (!isFortuneEnabled()) {
    return res.status(403).json({ ok: false, disabled: true, error: '仙姑灵签暂未开放' });
  }
  const r = resolveUser(req);
  if (r.error) return res.json({ ok: false, unboundTg: !!r.unboundTg, error: r.error });
  const fortune = require('../services/fortune');
  res.json(fortune.drawFortune(r.user));
});

module.exports = router;
