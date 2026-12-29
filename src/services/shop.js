// 商品兑换中心 —— 流量经济统一入口（可扩展虚拟商品/卡密/人工发货）
const crypto = require('crypto');
const db = require('./database');
const farm = require('./farm');
const { toSqlUtc, getShanghaiDayWindowUtc } = require('../utils/time');

const GB = 1073741824;

function parseJsonSafe(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (_) { return fallback; }
}

function normalizePriceGb(val, fallback = 0) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n * 100) / 100;
}

function parseStrictPriceGb(val) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') {
    return { ok: false, error: '价格必须是大于等于 0 的数字' };
  }
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0 || n > 1000000) {
    return { ok: false, error: '价格必须是 0 - 1000000 之间的数字' };
  }
  return { ok: true, value: Math.round(n * 100) / 100 };
}

function parseStrictStock(val) {
  if (val === '' || val === null || val === undefined) {
    return { ok: true, value: -1 };
  }
  if (typeof val === 'boolean') {
    return { ok: false, error: '库存必须是大于等于 -1 的整数' };
  }
  const n = Number(val);
  if (!Number.isInteger(n) || n < -1) {
    return { ok: false, error: '库存必须是大于等于 -1 的整数（-1 表示无限）' };
  }
  return { ok: true, value: n };
}

function isInviteRegistrationEnabled() {
  return !(db.getSetting && db.getSetting('invite_registration_enabled') === 'false');
}

function genOrderNo() {
  const ts = Date.now().toString(36).toUpperCase();
  const rnd = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SH${ts}${rnd}`;
}

function ensureTables() {
  const d = db.getDb();
  d.exec(`
    CREATE TABLE IF NOT EXISTS shop_items (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'virtual',
      type TEXT NOT NULL DEFAULT 'manual',
      icon TEXT NOT NULL DEFAULT '📦',
      description TEXT NOT NULL DEFAULT '',
      price_gb REAL NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT -1,
      daily_limit INTEGER NOT NULL DEFAULT 0,
      total_limit INTEGER NOT NULL DEFAULT 0,
      max_qty INTEGER NOT NULL DEFAULT 1,
      config_json TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS shop_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      item_id TEXT NOT NULL,
      item_name TEXT NOT NULL,
      item_type TEXT NOT NULL,
      qty INTEGER NOT NULL DEFAULT 1,
      unit_price_gb REAL NOT NULL DEFAULT 0,
      total_price_gb REAL NOT NULL DEFAULT 0,
      cost_bytes INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'delivered',
      payload_json TEXT NOT NULL DEFAULT '{}',
      admin_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      fulfilled_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_shop_orders_user_time ON shop_orders(user_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_shop_orders_item_user ON shop_orders(item_id, user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_shop_orders_status ON shop_orders(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS shop_cdk_pool (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id TEXT NOT NULL,
      code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'available',
      order_id INTEGER,
      claimed_by INTEGER,
      claimed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(item_id, code)
    );
    CREATE INDEX IF NOT EXISTS idx_shop_cdk_item_status ON shop_cdk_pool(item_id, status, id);
    CREATE TABLE IF NOT EXISTS shop_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // 仅在首次初始化（shop_items 为空且未打过标记）时写入默认商品，避免管理员删除默认商品后自动“复活”
  const seeded = d.prepare("SELECT value FROM shop_meta WHERE key = 'defaults_seeded'").get();
  if (seeded) return;

  const existingCount = Number(d.prepare('SELECT COUNT(*) AS c FROM shop_items').get()?.c || 0);
  if (existingCount > 0) {
    d.prepare("INSERT OR REPLACE INTO shop_meta (key, value) VALUES ('defaults_seeded', '1')").run();
    return;
  }

  const seedStmt = d.prepare(`
    INSERT OR IGNORE INTO shop_items
      (id, name, category, type, icon, description, price_gb, stock, daily_limit, total_limit, max_qty, config_json, sort_order, enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  seedStmt.run(
    'seed-dew-lotus',
    '露珠青莲种子',
    'seed',
    'farm_seed',
    '🌿',
    '8 小时成熟，收获 2.5 GB 流量；成熟后 30 分钟内为保护期禁止偷取，保护期后每茬最多被偷 1 次（0.5G/次），不限购。',
    1,
    -1,
    0,
    0,
    20,
    JSON.stringify({ cropId: 'dew_lotus', hours: 8, yieldGb: 2.5 }),
    10,
    1
  );
  seedStmt.run(
    'seed-lotus',
    '月华宝莲种子',
    'seed',
    'farm_seed',
    '🌙',
    '20 小时成熟，收获 5 GB 流量；成熟后 30 分钟内为保护期禁止偷取，保护期后每茬最多被偷 2 次（0.5G/次），不限购。',
    2,
    -1,
    0,
    0,
    20,
    JSON.stringify({ cropId: 'lotus', hours: 20, yieldGb: 5 }),
    20,
    1
  );
  const liveInvitePrice = db.getInvitePriceGb ? db.getInvitePriceGb() : 100;
  seedStmt.run(
    'invite-code',
    '邀请码',
    'invite',
    'invite_code',
    '🎟️',
    '邮箱注册入场凭证，30 天内有效，兑换后立即发放。',
    liveInvitePrice,
    -1,
    1,
    0,
    1,
    JSON.stringify({ usesLiveInvitePrice: true, ttlDays: 30 }),
    30,
    1
  );
  d.prepare("INSERT OR REPLACE INTO shop_meta (key, value) VALUES ('defaults_seeded', '1')").run();
}

function generateInviteCodeValue() {
  return crypto.randomBytes(6).toString('base64url').toUpperCase();
}

function getUserRemainingBytes(user) {
  if (!user) return 0;
  const limit = Number(user.traffic_limit);
  if (limit < 0) return -1;
  const traffic = db.getUserTraffic ? db.getUserTraffic(user.id) : { billed_total: 0, total_up: 0, total_down: 0 };
  const billed = traffic && traffic.billed_total != null
    ? Number(traffic.billed_total)
    : (Number(traffic?.total_up || 0) + Number(traffic?.total_down || 0));
  return Math.max(0, limit - billed);
}

const GROUP_DISCOUNT_RATES = {
  0: { rate: 1, label: '' },          // 普通：原价
  1: { rate: 1, label: '' },          // VIP：原价
  2: { rate: 0.9, label: 'SVIP 9折' }, // SVIP：9 折
  3: { rate: 0.8, label: 'SSVIP 8折' }, // SSVIP：8 折
};

function getGroupDiscountInfo(trustLevel) {
  const g = Math.max(0, Math.min(3, parseInt(trustLevel, 10) || 0));
  return GROUP_DISCOUNT_RATES[g] || { rate: 1, label: '' };
}

function getEffectiveItemPriceGb(item, user) {
  const basePrice = normalizePriceGb(item.price_gb, 0);
  if (basePrice <= 0 || !user) return basePrice;
  const { rate } = getGroupDiscountInfo(user.trust_level);
  return normalizePriceGb(basePrice * rate, 0);
}

function getAvailableStock(item) {
  const d = db.getDb();
  if (item.type === 'cdk' || item.type === 'invite_code') {
    const r = d.prepare("SELECT COUNT(*) AS c FROM shop_cdk_pool WHERE item_id = ? AND status = 'available'").get(item.id);
    return Number(r?.c || 0);
  }
  return Number(item.stock);
}

function getUserItemCounts(userId, itemId, now = new Date()) {
  const d = db.getDb();
  const { startSql, endSql } = getShanghaiDayWindowUtc(now);
  const todayRow = d.prepare(`
    SELECT COALESCE(SUM(qty), 0) AS c
    FROM shop_orders
    WHERE user_id = ? AND item_id = ? AND status IN ('delivered', 'pending')
      AND created_at >= ? AND created_at < ?
  `).get(userId, itemId, startSql, endSql);
  const totalRow = d.prepare(`
    SELECT COALESCE(SUM(qty), 0) AS c
    FROM shop_orders
    WHERE user_id = ? AND item_id = ? AND status IN ('delivered', 'pending')
  `).get(userId, itemId);
  return {
    todayBought: Number(todayRow?.c || 0),
    totalBought: Number(totalRow?.c || 0),
  };
}

function getItemsForUser(user, now = new Date()) {
  ensureTables();
  farm.ensureTables();
  const d = db.getDb();
  const freshUser = user?.id ? (d.prepare('SELECT * FROM users WHERE id = ?').get(user.id) || user) : null;
  const remainingBytes = freshUser ? getUserRemainingBytes(freshUser) : 0;
  const seedBag = freshUser ? farm.getSeedBag(freshUser.id) : { dew_lotus: 0, lotus: 0 };
  const isAdmin = !!(freshUser && freshUser.is_admin);
  const inviteRegEnabled = isInviteRegistrationEnabled();

  const rows = d.prepare(`
    SELECT * FROM shop_items
    WHERE enabled = 1
    ORDER BY sort_order ASC, created_at ASC, id ASC
  `).all();

  return rows.map((row) => {
    const cfg = parseJsonSafe(row.config_json, {});
    const basePriceGb = normalizePriceGb(row.price_gb, 0);
    const discountInfo = freshUser ? getGroupDiscountInfo(freshUser.trust_level) : { rate: 1, label: '' };
    const priceGb = getEffectiveItemPriceGb(row, freshUser);
    const availableStock = getAvailableStock(row);
    const counts = freshUser ? getUserItemCounts(freshUser.id, row.id, now) : { todayBought: 0, totalBought: 0 };

    let ownedCount = null;
    if (row.type === 'farm_seed' && cfg.cropId) {
      ownedCount = Number(seedBag[cfg.cropId] || 0);
    }

    let canBuy = !!freshUser;
    let blockReason = '';
    if (!freshUser || freshUser.is_blocked || freshUser.is_frozen) {
      canBuy = false;
      blockReason = 'user_restricted';
    } else if (row.type === 'invite_code' && !inviteRegEnabled) {
      canBuy = false;
      blockReason = 'invite_disabled';
    } else if (availableStock === 0) {
      canBuy = false;
      blockReason = 'out_of_stock';
    } else if (row.daily_limit > 0 && counts.todayBought >= row.daily_limit && !isAdmin) {
      canBuy = false;
      blockReason = 'daily_limit';
    } else if (row.total_limit > 0 && counts.totalBought >= row.total_limit && !isAdmin) {
      canBuy = false;
      blockReason = 'total_limit';
    } else if (priceGb > 0 && remainingBytes < 0) {
      canBuy = false;
      blockReason = 'infinite_unsupported';
    } else if (priceGb > 0 && remainingBytes < Math.round(priceGb * GB)) {
      canBuy = false;
      blockReason = 'insufficient_traffic';
    }

    return {
      id: row.id,
      name: row.name,
      category: row.category,
      type: row.type,
      icon: row.icon,
      description: row.description,
      priceGb,
      basePriceGb,
      discountRate: discountInfo.rate,
      discountLabel: discountInfo.label,
      stock: Number(row.stock),
      availableStock,
      dailyLimit: Number(row.daily_limit),
      totalLimit: Number(row.total_limit),
      maxQty: Number(row.max_qty) || 1,
      config: cfg,
      sortOrder: Number(row.sort_order),
      todayBought: counts.todayBought,
      totalBought: counts.totalBought,
      ownedCount,
      canBuy,
      blockReason,
    };
  });
}

function purchaseItem(userId, itemId, rawQty = 1, meta = {}) {
  ensureTables();
  farm.ensureTables();
  const d = db.getDb();
  const itemKey = String(itemId || '').trim();
  if (!itemKey) return { ok: false, error: '商品不存在', reason: 'invalid_item' };

  const qty = Math.floor(Number(rawQty));
  if (!Number.isInteger(qty) || qty < 1) {
    return { ok: false, error: '兑换数量无效', reason: 'invalid_qty' };
  }

  const now = meta.now instanceof Date ? meta.now : new Date();
  const nowSql = toSqlUtc(now);
  const dayWin = getShanghaiDayWindowUtc(now);
  let totalPriceGbForErr = 0;

  // 所有商品（farm_seed / invite_code / cdk / manual）：单事务内重新取价/限购并原子扣费与发货
  const tx = d.transaction(() => {
    const freshUser = d.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!freshUser || freshUser.is_blocked || freshUser.is_frozen) {
      return { ok: false, reason: 'user_restricted', error: '当前账号处于冻结或封禁状态，暂不可兑换' };
    }
    const freshItem = d.prepare('SELECT * FROM shop_items WHERE id = ? AND enabled = 1').get(itemKey);
    if (!freshItem) return { ok: false, reason: 'item_not_found', error: '商品已下架或不存在' };

    const maxQty = Math.max(1, Number(freshItem.max_qty) || 1);
    if (qty > maxQty) {
      return { ok: false, reason: 'exceeds_max_qty', error: `单次最多兑换 ${maxQty} 件` };
    }

    const user = freshUser;
    const item = freshItem;
    const isAdmin = !!freshUser.is_admin;
    const cfg = parseJsonSafe(freshItem.config_json, {});
    const unitPriceGb = getEffectiveItemPriceGb(freshItem, freshUser);
    const totalPriceGb = Math.round(unitPriceGb * qty * 100) / 100;
    totalPriceGbForErr = totalPriceGb;
    const costBytes = Math.round(totalPriceGb * GB);

    if (freshItem.type === 'invite_code' && !isInviteRegistrationEnabled()) {
      return { ok: false, reason: 'invite_disabled', error: '邀请码注册功能已关闭，暂不可兑换' };
    }

    if (!isAdmin && freshItem.daily_limit > 0) {
      const todayBought = Number(d.prepare(`
        SELECT COALESCE(SUM(qty), 0) AS c
        FROM shop_orders
        WHERE user_id = ? AND item_id = ? AND status IN ('delivered', 'pending')
          AND created_at >= ? AND created_at < ?
      `).get(user.id, item.id, dayWin.startSql, dayWin.endSql)?.c || 0);
      if (todayBought + qty > freshItem.daily_limit) {
        return { ok: false, reason: 'daily_limit', error: `该商品每人每天限兑 ${freshItem.daily_limit} 件（今日已兑 ${todayBought} 件）` };
      }
    }

    if (!isAdmin && freshItem.total_limit > 0) {
      const totalBought = Number(d.prepare(`
        SELECT COALESCE(SUM(qty), 0) AS c
        FROM shop_orders
        WHERE user_id = ? AND item_id = ? AND status IN ('delivered', 'pending')
      `).get(user.id, item.id)?.c || 0);
      if (totalBought + qty > freshItem.total_limit) {
        return { ok: false, reason: 'total_limit', error: `该商品每人累计限兑 ${freshItem.total_limit} 件（已兑 ${totalBought} 件）` };
      }
    }

    // 检查并预留库存
    let claimedCdks = [];
    const usesPool = freshItem.type === 'cdk' || freshItem.type === 'invite_code';
    if (usesPool) {
      claimedCdks = d.prepare(`
        SELECT id, code FROM shop_cdk_pool
        WHERE item_id = ? AND status = 'available'
        ORDER BY id ASC
        LIMIT ?
      `).all(freshItem.id, qty);
      if (claimedCdks.length < qty) {
        return {
          ok: false,
          reason: 'out_of_stock',
          error: freshItem.type === 'invite_code' ? '邀请码库存不足，请稍后再来' : '卡密库存不足，请稍后再来',
        };
      }
    } else if (Number(freshItem.stock) >= 0) {
      const decStock = d.prepare('UPDATE shop_items SET stock = stock - ?, updated_at = ? WHERE id = ? AND stock >= ?')
        .run(qty, nowSql, freshItem.id, qty);
      if (decStock.changes !== 1) {
        return { ok: false, reason: 'out_of_stock', error: '库存不足，请稍后再来' };
      }
    }

    // 校验并扣除流量
    let remainingBytes = getUserRemainingBytes(freshUser);
    if (costBytes > 0) {
      if (freshUser.traffic_limit < 0) {
        if (Number(freshItem.stock) >= 0 && !usesPool) {
          throw new Error('ROLLBACK_INFINITE');
        }
        return { ok: false, reason: 'infinite_unsupported', error: '无限流量账号暂不支持扣除流量兑换' };
      }
      const traffic = db.getUserTraffic ? db.getUserTraffic(freshUser.id) : { billed_total: 0, total_up: 0, total_down: 0 };
      const billedTotal = traffic && traffic.billed_total != null
        ? Number(traffic.billed_total)
        : (Number(traffic?.total_up || 0) + Number(traffic?.total_down || 0));
      remainingBytes = Math.max(0, Number(freshUser.traffic_limit) - billedTotal);
      if (remainingBytes < costBytes) {
        if (Number(freshItem.stock) >= 0 && !usesPool) {
          throw new Error('ROLLBACK_INSUFFICIENT');
        }
        return { ok: false, reason: 'insufficient_traffic', error: `可用剩余流量不足 ${totalPriceGb} GB` };
      }
      const minLimitRequired = billedTotal + costBytes;
      const upd = d.prepare(`
        UPDATE users
        SET traffic_limit = traffic_limit - ?
        WHERE id = ? AND traffic_limit >= ?
      `).run(costBytes, freshUser.id, minLimitRequired);
      if (upd.changes !== 1) {
        if (Number(freshItem.stock) >= 0 && !usesPool) {
          throw new Error('ROLLBACK_INSUFFICIENT');
        }
        return { ok: false, reason: 'insufficient_traffic', error: `可用剩余流量不足 ${totalPriceGb} GB` };
      }
      remainingBytes -= costBytes;
    }

    const orderNo = genOrderNo();
    let status = 'delivered';
    let payload = {};
    let fulfilledAt = nowSql;

    if (freshItem.type === 'farm_seed') {
      const cropId = cfg.cropId && farm.CROPS[cfg.cropId] ? cfg.cropId : 'lotus';
      const crop = farm.CROPS[cropId];
      const newCount = farm.addSeeds(freshUser.id, cropId, qty);
      payload = {
        cropId,
        cropName: crop.name,
        cropEmoji: crop.emoji,
        qty,
        seedsNow: newCount,
      };
    } else if (freshItem.type === 'invite_code') {
      const rawTtl = cfg.ttlDays != null ? Number(cfg.ttlDays) : 30;
      const ttlDays = Number.isFinite(rawTtl) && rawTtl >= 0 ? Math.floor(rawTtl) : 30;
      const expiresAt = ttlDays === 0
        ? '9999-12-31 23:59:59'
        : toSqlUtc(new Date(now.getTime() + ttlDays * 86400000));
      const insInv = d.prepare(`
        INSERT INTO invite_codes (inviter_user_id, code, expires_at, created_at)
        VALUES (?, ?, ?, ?)
      `);
      const codes = claimedCdks.map(c => c.code);
      for (const code of codes) {
        insInv.run(freshUser.id, code, expiresAt, nowSql);
      }
      payload = { code: codes[0], codes, expiresAt };
    } else if (freshItem.type === 'cdk') {
      payload = { codes: claimedCdks.map(c => c.code) };
    } else {
      status = 'pending';
      fulfilledAt = null;
      payload = { note: '已提交兑换申请，等待管理员发货' };
    }

    const info = d.prepare(`
      INSERT INTO shop_orders
        (order_no, user_id, item_id, item_name, item_type, qty, unit_price_gb, total_price_gb, cost_bytes, status, payload_json, created_at, fulfilled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderNo, freshUser.id, freshItem.id, freshItem.name, freshItem.type,
      qty, unitPriceGb, totalPriceGb, costBytes, status, JSON.stringify(payload),
      nowSql, fulfilledAt
    );
    const orderId = Number(info.lastInsertRowid);

    if (usesPool && claimedCdks.length > 0) {
      const markCdk = d.prepare("UPDATE shop_cdk_pool SET status = 'claimed', order_id = ?, claimed_by = ?, claimed_at = ? WHERE id = ? AND status = 'available'");
      for (const c of claimedCdks) {
        const mr = markCdk.run(orderId, freshUser.id, nowSql, c.id);
        if (mr.changes !== 1) throw new Error('ROLLBACK_CDK_RACE');
      }
    }

    return {
      ok: true,
      order: {
        id: orderId,
        orderNo,
        itemId: freshItem.id,
        itemName: freshItem.name,
        itemType: freshItem.type,
        qty,
        unitPriceGb,
        totalPriceGb,
        costBytes,
        status,
        payload,
      },
      remainingBytes,
      seedBag: freshItem.type === 'farm_seed' ? farm.getSeedBag(freshUser.id) : null,
    };
  });

  let result;
  try {
    result = tx();
  } catch (e) {
    if (e && e.message === 'ROLLBACK_INFINITE') {
      return { ok: false, reason: 'infinite_unsupported', error: '无限流量账号暂不支持扣除流量兑换' };
    }
    if (e && e.message === 'ROLLBACK_INSUFFICIENT') {
      return { ok: false, reason: 'insufficient_traffic', error: `可用剩余流量不足 ${totalPriceGbForErr} GB` };
    }
    if (e && e.message === 'ROLLBACK_CDK_RACE') {
      return { ok: false, reason: 'out_of_stock', error: '卡密库存不足，请重试' };
    }
    throw e;
  }

  if (result.ok) {
    try {
      db.addAuditLog(userId, 'shop_purchase', `兑换 ${result.order.itemName} x${qty} (-${result.order.totalPriceGb} GB) [${result.order.orderNo}]`, meta.ip || 'web', meta.ua || '');
    } catch (_) {}
    if (result.order && Number(result.order.costBytes || 0) > 0) {
      try { require('./configEvents').emitSyncAll(); } catch (_) {}
    }
  }
  return result;
}

function listUserOrders(userId, page = 1, pageSize = 10) {
  ensureTables();
  const d = db.getDb();
  const p = Math.max(1, Math.floor(Number(page) || 1));
  const ps = Math.min(50, Math.max(1, Math.floor(Number(pageSize) || 10)));
  const offset = (p - 1) * ps;
  const total = Number(d.prepare('SELECT COUNT(*) AS c FROM shop_orders WHERE user_id = ?').get(userId)?.c || 0);
  const rows = d.prepare(`
    SELECT id, order_no, item_id, item_name, item_type, qty, unit_price_gb, total_price_gb, cost_bytes, status, payload_json, admin_note, created_at, fulfilled_at
    FROM shop_orders
    WHERE user_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT ? OFFSET ?
  `).all(userId, ps, offset).map(r => ({
    id: r.id,
    orderNo: r.order_no,
    itemId: r.item_id,
    itemName: r.item_name,
    itemType: r.item_type,
    qty: r.qty,
    unitPriceGb: r.unit_price_gb,
    totalPriceGb: r.total_price_gb,
    costBytes: r.cost_bytes,
    status: r.status,
    payload: parseJsonSafe(r.payload_json, {}),
    adminNote: r.admin_note || '',
    createdAt: r.created_at,
    fulfilledAt: r.fulfilled_at,
  }));

  // 为邀请码订单补全真实使用/过期状态与被邀请人完整用户名（兼容多码 payload.codes，绝不暴露邮箱/IP/流量）
  const getOrderInviteCodes = (r) => {
    if (r.itemType !== 'invite_code' || !r.payload) return [];
    if (Array.isArray(r.payload.codes) && r.payload.codes.length > 0) {
      return r.payload.codes.map(c => String(c || '').trim()).filter(Boolean);
    }
    if (r.payload.code) return [String(r.payload.code).trim()].filter(Boolean);
    return [];
  };
  const inviteCodes = [...new Set(rows.flatMap(getOrderInviteCodes))];
  if (inviteCodes.length > 0) {
    try {
      const ph = inviteCodes.map(() => '?').join(',');
      const icRows = d.prepare(`
        SELECT ic.code, ic.expires_at, ic.used_at, ic.used_by_user_id, u.username AS used_by_username
        FROM invite_codes ic
        LEFT JOIN users u ON u.id = ic.used_by_user_id
        WHERE ic.code IN (${ph})
      `).all(...inviteCodes);
      const icMap = new Map(icRows.map(ic => [ic.code, ic]));
      const nowMs = Date.now();
      for (const r of rows) {
        const codes = getOrderInviteCodes(r);
        if (codes.length === 0) continue;
        r.inviteCodes = codes.map((code) => {
          const ic = icMap.get(code);
          if (!ic) return { code, status: 'expired', usedAt: null, usedByUsername: '', expiresAt: null };
          if (ic.used_at) {
            return {
              code,
              status: 'used',
              usedAt: ic.used_at,
              usedByUsername: ic.used_by_username || '',
              expiresAt: ic.expires_at || null,
            };
          }
          const expRaw = String(ic.expires_at || '').trim();
          const expNorm = expRaw.includes('T') ? expRaw : (expRaw.replace(' ', 'T') + (expRaw.endsWith('Z') ? '' : 'Z'));
          const expMs = Date.parse(expNorm);
          const status = (Number.isFinite(expMs) && expMs <= nowMs) ? 'expired' : 'active';
          return { code, status, usedAt: null, usedByUsername: '', expiresAt: ic.expires_at || null };
        });
        const primary = r.inviteCodes[0];
        r.inviteStatus = primary.status;
        if (primary.status === 'used') {
          r.inviteUsedAt = primary.usedAt;
          r.inviteUsedByUsername = primary.usedByUsername;
        } else if (primary.status === 'active') {
          r.inviteExpiresAt = primary.expiresAt;
        }
      }
    } catch (_) {}
  }

  return { rows, total, page: p, pageSize: ps };
}

function countUserOrders(userId) {
  ensureTables();
  const r = db.getDb().prepare('SELECT COUNT(*) AS c FROM shop_orders WHERE user_id = ?').get(userId);
  return Number(r?.c || 0);
}

function getUserOrderById(userId, orderId) {
  ensureTables();
  const d = db.getDb();
  const id = Math.floor(Number(orderId));
  if (!Number.isInteger(id) || id <= 0) return null;
  const r = d.prepare(`
    SELECT id, order_no, item_id, item_name, item_type, qty, unit_price_gb, total_price_gb, cost_bytes, status, payload_json, admin_note, created_at, fulfilled_at
    FROM shop_orders
    WHERE id = ? AND user_id = ?
  `).get(id, userId);
  if (!r) return null;
  const order = {
    id: r.id,
    orderNo: r.order_no,
    itemId: r.item_id,
    itemName: r.item_name,
    itemType: r.item_type,
    qty: r.qty,
    unitPriceGb: r.unit_price_gb,
    totalPriceGb: r.total_price_gb,
    costBytes: r.cost_bytes,
    status: r.status,
    payload: parseJsonSafe(r.payload_json, {}),
    adminNote: r.admin_note || '',
    createdAt: r.created_at,
    fulfilledAt: r.fulfilled_at,
  };
  if (order.itemType === 'invite_code' && order.payload) {
    const codes = Array.isArray(order.payload.codes) && order.payload.codes.length > 0
      ? order.payload.codes.map(c => String(c || '').trim()).filter(Boolean)
      : (order.payload.code ? [String(order.payload.code).trim()].filter(Boolean) : []);
    if (codes.length > 0) {
      try {
        const ph = codes.map(() => '?').join(',');
        const icRows = d.prepare(`
          SELECT ic.code, ic.expires_at, ic.used_at, ic.used_by_user_id, u.username AS used_by_username
          FROM invite_codes ic
          LEFT JOIN users u ON u.id = ic.used_by_user_id
          WHERE ic.code IN (${ph})
        `).all(...codes);
        const icMap = new Map(icRows.map(ic => [ic.code, ic]));
        const nowMs = Date.now();
        order.inviteCodes = codes.map((code) => {
          const ic = icMap.get(code);
          if (!ic) return { code, status: 'expired', usedAt: null, usedByUsername: '', expiresAt: null };
          if (ic.used_at) {
            return { code, status: 'used', usedAt: ic.used_at, usedByUsername: ic.used_by_username || '', expiresAt: ic.expires_at || null };
          }
          const expRaw = String(ic.expires_at || '').trim();
          const expNorm = expRaw.includes('T') ? expRaw : (expRaw.replace(' ', 'T') + (expRaw.endsWith('Z') ? '' : 'Z'));
          const expMs = Date.parse(expNorm);
          const status = (Number.isFinite(expMs) && expMs <= nowMs) ? 'expired' : 'active';
          return { code, status, usedAt: null, usedByUsername: '', expiresAt: ic.expires_at || null };
        });
        const primary = order.inviteCodes[0];
        order.inviteStatus = primary.status;
        if (primary.status === 'used') {
          order.inviteUsedAt = primary.usedAt;
          order.inviteUsedByUsername = primary.usedByUsername;
        } else if (primary.status === 'active') {
          order.inviteExpiresAt = primary.expiresAt;
        }
      } catch (_) {}
    }
  }
  return order;
}

// ───────── 管理后台方法 ─────────
function listAllItemsAdmin() {
  ensureTables();
  const d = db.getDb();
  const rows = d.prepare('SELECT * FROM shop_items ORDER BY sort_order ASC, created_at ASC, id ASC').all();

  const statsRows = d.prepare(`
    SELECT
      item_id,
      COALESCE(SUM(CASE WHEN status IN ('delivered', 'pending') THEN qty ELSE 0 END), 0) AS sold_count,
      COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count
    FROM shop_orders
    GROUP BY item_id
  `).all();
  const statsMap = new Map(statsRows.map(s => [s.item_id, s]));

  const poolRows = d.prepare(`
    SELECT item_id, COUNT(*) AS avail_count
    FROM shop_cdk_pool
    WHERE status = 'available'
    GROUP BY item_id
  `).all();
  const poolMap = new Map(poolRows.map(p => [p.item_id, Number(p.avail_count || 0)]));

  return rows.map(row => {
    const cfg = parseJsonSafe(row.config_json, {});
    const usesPool = row.type === 'cdk' || row.type === 'invite_code';
    const availableStock = usesPool ? (poolMap.get(row.id) || 0) : Number(row.stock);
    const st = statsMap.get(row.id);
    const soldCount = Number(st?.sold_count || 0);
    const pendingCount = Number(st?.pending_count || 0);
    return {
      id: row.id,
      name: row.name,
      category: row.category,
      type: row.type,
      icon: row.icon,
      description: row.description,
      priceGb: normalizePriceGb(row.price_gb, 0),
      stock: Number(row.stock),
      availableStock,
      dailyLimit: Number(row.daily_limit),
      totalLimit: Number(row.total_limit),
      maxQty: Number(row.max_qty) || 1,
      config: cfg,
      sortOrder: Number(row.sort_order),
      enabled: !!row.enabled,
      soldCount,
      pendingCount,
      updatedAt: row.updated_at,
    };
  });
}

function createItem(data = {}) {
  ensureTables();
  const name = String(data.name || '').trim().slice(0, 64);
  if (!name) return { ok: false, error: '商品名称不能为空' };
  const rawId = String(data.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const id = rawId || ('item-' + crypto.randomBytes(4).toString('hex'));
  const allowedTypes = ['farm_seed', 'invite_code', 'cdk', 'manual'];
  const type = allowedTypes.includes(data.type) ? data.type : 'manual';
  const category = String(data.category || (type === 'farm_seed' ? 'seed' : type === 'invite_code' ? 'invite' : 'virtual')).trim().slice(0, 24);
  const icon = String(data.icon || '📦').trim().slice(0, 8);
  const description = String(data.description || '').trim().slice(0, 300);
  const priceRes = parseStrictPriceGb(data.priceGb === undefined ? 0 : data.priceGb);
  if (!priceRes.ok) return priceRes;
  const priceGb = priceRes.value;
  const stockRes = parseStrictStock(data.stock);
  if (!stockRes.ok) return stockRes;
  const dailyLimit = Math.max(0, Math.floor(Number(data.dailyLimit) || 0));
  const totalLimit = Math.max(0, Math.floor(Number(data.totalLimit) || 0));
  const maxQty = Math.min(99, Math.max(1, Math.floor(Number(data.maxQty) || 1)));
  const rawSort = data.sortOrder === '' || data.sortOrder == null ? 100 : Number(data.sortOrder);
  const sortOrder = Number.isFinite(rawSort) ? Math.floor(rawSort) : 100;
  const enabled = data.enabled === false || data.enabled === 0 ? 0 : 1;
  const configObj = parseJsonSafe(data.config, {});
  if (type === 'invite_code') {
    const rawTtl = data.ttlDays != null && data.ttlDays !== '' ? Number(data.ttlDays) : (configObj.ttlDays != null ? Number(configObj.ttlDays) : 30);
    if (!Number.isFinite(rawTtl) || rawTtl < 0 || rawTtl > 3650) {
      return { ok: false, error: '邀请码有效期需为 0 - 3650 天的整数' };
    }
    configObj.ttlDays = Math.floor(rawTtl);
    if (configObj.usesLiveInvitePrice == null) configObj.usesLiveInvitePrice = false;
  }
  const configJson = JSON.stringify(configObj);
  const effectiveStock = (type === 'invite_code' || type === 'cdk') ? -1 : stockRes.value;

  try {
    db.getDb().prepare(`
      INSERT INTO shop_items
        (id, name, category, type, icon, description, price_gb, stock, daily_limit, total_limit, max_qty, config_json, sort_order, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, category, type, icon, description, priceGb, effectiveStock, dailyLimit, totalLimit, maxQty, configJson, sortOrder, enabled);
  } catch (e) {
    if (String(e.message || '').includes('UNIQUE')) return { ok: false, error: '商品 ID 已存在' };
    throw e;
  }

  let generated = 0;
  if (type === 'invite_code') {
    const initCount = Math.floor(Number(data.initialCount) || 0);
    if (initCount > 0) {
      const genRes = generateInviteCodes(id, initCount);
      if (genRes.ok) generated = genRes.added;
    }
  }
  return { ok: true, id, generated };
}

function updateItem(id, data = {}) {
  ensureTables();
  const d = db.getDb();
  const existing = d.prepare('SELECT * FROM shop_items WHERE id = ?').get(String(id || '').trim());
  if (!existing) return { ok: false, error: '商品不存在' };

  const usesPool = existing.type === 'invite_code' || existing.type === 'cdk';
  const name = data.name !== undefined ? String(data.name || '').trim().slice(0, 64) : existing.name;
  if (!name) return { ok: false, error: '商品名称不能为空' };
  const icon = data.icon !== undefined ? (String(data.icon || '').trim().slice(0, 8) || existing.icon) : existing.icon;
  const description = data.description !== undefined ? String(data.description || '').trim().slice(0, 300) : existing.description;

  let priceGb = Number(existing.price_gb);
  if (data.priceGb !== undefined) {
    const priceRes = parseStrictPriceGb(data.priceGb);
    if (!priceRes.ok) return priceRes;
    priceGb = priceRes.value;
  }

  let stock = usesPool ? -1 : Number(existing.stock);
  if (!usesPool && data.stock !== undefined) {
    const stockRes = parseStrictStock(data.stock);
    if (!stockRes.ok) return stockRes;
    stock = stockRes.value;
  }

  let dailyLimit = Number(existing.daily_limit);
  if (data.dailyLimit !== undefined) {
    const n = data.dailyLimit === '' || data.dailyLimit === null ? 0 : Number(data.dailyLimit);
    if (!Number.isInteger(n) || n < 0) return { ok: false, error: '每日限购必须为大于等于 0 的整数' };
    dailyLimit = n;
  }

  let totalLimit = Number(existing.total_limit);
  if (data.totalLimit !== undefined) {
    const n = data.totalLimit === '' || data.totalLimit === null ? 0 : Number(data.totalLimit);
    if (!Number.isInteger(n) || n < 0) return { ok: false, error: '累计限购必须为大于等于 0 的整数' };
    totalLimit = n;
  }

  let maxQty = Number(existing.max_qty) || 1;
  if (data.maxQty !== undefined) {
    const n = Number(data.maxQty);
    if (!Number.isInteger(n) || n < 1 || n > 99) return { ok: false, error: '单次最大数量需为 1 - 99 的整数' };
    maxQty = n;
  }

  let sortOrder = Number(existing.sort_order);
  if (data.sortOrder !== undefined) {
    const n = data.sortOrder === '' || data.sortOrder === null ? 100 : Number(data.sortOrder);
    if (!Number.isFinite(n)) return { ok: false, error: '排序值无效' };
    sortOrder = Math.floor(n);
  }

  const enabled = data.enabled !== undefined ? (data.enabled && data.enabled !== 'false' && data.enabled !== '0' ? 1 : 0) : existing.enabled;

  const cfg = parseJsonSafe(existing.config_json, {});
  const oldTtl = cfg.ttlDays != null ? Number(cfg.ttlDays) : 30;
  let newTtl = oldTtl;
  if (existing.type === 'invite_code' && data.ttlDays !== undefined && data.ttlDays !== '') {
    const n = Number(data.ttlDays);
    if (!Number.isInteger(n) || n < 0 || n > 3650) return { ok: false, error: '邀请码有效期需为 0 - 3650 天的整数' };
    cfg.ttlDays = n;
    newTtl = n;
  }

  const changes = [];
  if (name !== existing.name) changes.push(`名称 ${existing.name}->${name}`);
  if (priceGb !== normalizePriceGb(existing.price_gb, 0)) changes.push(`价格 ${normalizePriceGb(existing.price_gb, 0)}->${priceGb} GB`);
  if (!usesPool && stock !== Number(existing.stock)) changes.push(`库存 ${existing.stock}->${stock}`);
  if (dailyLimit !== Number(existing.daily_limit)) changes.push(`日限 ${existing.daily_limit}->${dailyLimit}`);
  if (totalLimit !== Number(existing.total_limit)) changes.push(`总限 ${existing.total_limit}->${totalLimit}`);
  if (maxQty !== (Number(existing.max_qty) || 1)) changes.push(`单次上限 ${Number(existing.max_qty) || 1}->${maxQty}`);
  if (sortOrder !== Number(existing.sort_order)) changes.push(`排序 ${existing.sort_order}->${sortOrder}`);
  if (enabled !== Number(existing.enabled)) changes.push(enabled ? '上架' : '下架');
  if (existing.type === 'invite_code' && newTtl !== oldTtl) changes.push(`有效期 ${oldTtl}->${newTtl}天`);
  if (description !== existing.description) changes.push('描述已更新');
  if (icon !== existing.icon) changes.push(`图标 ${existing.icon}->${icon}`);

  // 若默认邀请码商品改价且 > 0，顺带同步旧设置项 invite_code_price_gb 以免后台「设置」显示旧价
  if (existing.type === 'invite_code' && cfg.usesLiveInvitePrice && data.priceGb !== undefined && db.setSetting) {
    if (priceGb > 0) db.setSetting('invite_code_price_gb', String(priceGb));
  }

  d.prepare(`
    UPDATE shop_items
    SET name = ?, icon = ?, description = ?, price_gb = ?, stock = ?, daily_limit = ?, total_limit = ?, max_qty = ?, config_json = ?, sort_order = ?, enabled = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(name, icon, description, priceGb, stock, dailyLimit, totalLimit, maxQty, JSON.stringify(cfg), sortOrder, enabled, existing.id);

  return { ok: true, id: existing.id, changes };
}

function syncLiveInvitePrice(rawPriceGb) {
  ensureTables();
  const priceRes = parseStrictPriceGb(rawPriceGb);
  if (!priceRes.ok || priceRes.value <= 0) return { ok: false, updated: 0 };
  const d = db.getDb();
  const rows = d.prepare("SELECT id, config_json FROM shop_items WHERE type = 'invite_code'").all();
  const upd = d.prepare("UPDATE shop_items SET price_gb = ?, updated_at = datetime('now') WHERE id = ?");
  let updated = 0;
  for (const r of rows) {
    const cfg = parseJsonSafe(r.config_json, {});
    if (cfg && cfg.usesLiveInvitePrice) {
      updated += upd.run(priceRes.value, r.id).changes;
    }
  }
  return { ok: true, updated };
}

function deleteItem(id) {
  ensureTables();
  const d = db.getDb();
  const itemId = String(id || '').trim();
  const existing = d.prepare('SELECT id, name FROM shop_items WHERE id = ?').get(itemId);
  if (!existing) return { ok: false, error: '商品不存在' };
  const pendingOrders = Number(d.prepare("SELECT COUNT(*) AS c FROM shop_orders WHERE item_id = ? AND status = 'pending'").get(itemId)?.c || 0);
  const tx = d.transaction(() => {
    d.prepare("DELETE FROM shop_cdk_pool WHERE item_id = ? AND status = 'available'").run(itemId);
    d.prepare('DELETE FROM shop_items WHERE id = ?').run(itemId);
  });
  tx();
  return { ok: true, id: itemId, name: existing.name, pendingOrders };
}

function listPoolCodes(itemId, page = 1, pageSize = 50, status = 'available') {
  ensureTables();
  const d = db.getDb();
  const item = d.prepare('SELECT id, name, type FROM shop_items WHERE id = ?').get(String(itemId || '').trim());
  if (!item) return { ok: false, error: '商品不存在' };
  if (item.type !== 'cdk' && item.type !== 'invite_code') {
    return { ok: false, error: '该商品不使用卡密/邀请码池' };
  }
  const p = Math.max(1, Math.floor(Number(page) || 1));
  const ps = Math.min(200, Math.max(1, Math.floor(Number(pageSize) || 50)));
  const offset = (p - 1) * ps;
  const st = ['available', 'claimed', 'all'].includes(status) ? status : 'available';
  const where = st === 'all' ? 'WHERE p.item_id = ?' : 'WHERE p.item_id = ? AND p.status = ?';
  const args = st === 'all' ? [item.id] : [item.id, st];
  const total = Number(d.prepare(`SELECT COUNT(*) AS c FROM shop_cdk_pool p ${where}`).get(...args)?.c || 0);
  const rows = d.prepare(`
    SELECT p.id, p.code, p.status, p.order_id, p.claimed_by, p.claimed_at, p.created_at, u.username AS claimed_username
    FROM shop_cdk_pool p
    LEFT JOIN users u ON u.id = p.claimed_by
    ${where}
    ORDER BY p.id ASC
    LIMIT ? OFFSET ?
  `).all(...args, ps, offset).map(r => ({
    id: r.id,
    code: r.code,
    status: r.status,
    orderId: r.order_id,
    claimedBy: r.claimed_by,
    claimedUsername: r.claimed_username || (r.claimed_by ? `#${r.claimed_by}` : ''),
    claimedAt: r.claimed_at,
    createdAt: r.created_at,
  }));
  return { ok: true, item, rows, total, page: p, pageSize: ps };
}

function deletePoolCode(itemId, codeId) {
  ensureTables();
  const d = db.getDb();
  const id = Math.floor(Number(codeId));
  const itemKey = String(itemId || '').trim();
  const item = d.prepare('SELECT id, type FROM shop_items WHERE id = ?').get(itemKey);
  if (!item) return { ok: false, error: '商品不存在' };
  const row = d.prepare('SELECT id, status FROM shop_cdk_pool WHERE id = ? AND item_id = ?').get(id, itemKey);
  if (!row) return { ok: false, error: '记录不存在' };
  if (row.status !== 'available') return { ok: false, error: '仅允许删除未售出的码' };
  d.prepare("DELETE FROM shop_cdk_pool WHERE id = ? AND item_id = ? AND status = 'available'").run(id, itemKey);
  const available = getAvailableStock(item);
  return { ok: true, id, available };
}

function generateInviteCodes(itemId, rawCount) {
  ensureTables();
  const d = db.getDb();
  const item = d.prepare('SELECT id, type FROM shop_items WHERE id = ?').get(String(itemId || '').trim());
  if (!item) return { ok: false, error: '商品不存在' };
  if (item.type !== 'invite_code') return { ok: false, error: '仅邀请码类型商品支持批量生成' };

  const count = Math.floor(Number(rawCount));
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    return { ok: false, error: '生成数量需为 1 - 1000 的整数' };
  }

  const checkInv = d.prepare('SELECT 1 FROM invite_codes WHERE code = ? LIMIT 1');
  const checkPool = d.prepare('SELECT 1 FROM shop_cdk_pool WHERE code = ? LIMIT 1');
  const ins = d.prepare("INSERT OR IGNORE INTO shop_cdk_pool (item_id, code, status) VALUES (?, ?, 'available')");

  const tx = d.transaction(() => {
    let added = 0;
    let attempts = 0;
    const maxAttempts = count * 10;
    while (added < count && attempts < maxAttempts) {
      attempts++;
      const code = generateInviteCodeValue();
      if (checkInv.get(code) || checkPool.get(code)) continue;
      added += ins.run(item.id, code).changes;
    }
    return added;
  });
  const added = tx();
  const available = getAvailableStock(item);
  return { ok: true, added, available };
}

function importCdkCodes(itemId, rawCodes) {
  ensureTables();
  const d = db.getDb();
  const item = d.prepare('SELECT id, type FROM shop_items WHERE id = ?').get(String(itemId || '').trim());
  if (!item) return { ok: false, error: '商品不存在' };
  if (item.type !== 'cdk') return { ok: false, error: '仅卡密(cdk)类型商品支持导入卡密' };

  const lines = (Array.isArray(rawCodes) ? rawCodes : String(rawCodes || '').split(/\r?\n/))
    .map(s => String(s || '').trim())
    .filter(Boolean);
  if (lines.length === 0) return { ok: false, error: '未检测到有效卡密' };

  const ins = d.prepare("INSERT OR IGNORE INTO shop_cdk_pool (item_id, code, status) VALUES (?, ?, 'available')");
  const tx = d.transaction(() => {
    let added = 0;
    for (const code of lines) {
      added += ins.run(item.id, code).changes;
    }
    return added;
  });
  const added = tx();
  const available = getAvailableStock(item);
  return { ok: true, added, skipped: lines.length - added, available };
}

function listOrdersAdmin(page = 1, pageSize = 20, status = '', search = '') {
  ensureTables();
  const d = db.getDb();
  const p = Math.max(1, Math.floor(Number(page) || 1));
  const ps = Math.min(100, Math.max(1, Math.floor(Number(pageSize) || 20)));
  const offset = (p - 1) * ps;
  const st = String(status || '').trim();
  const q = String(search || '').trim();
  const clauses = [];
  const args = [];
  if (st) {
    clauses.push('o.status = ?');
    args.push(st);
  }
  if (q) {
    const like = `%${q}%`;
    clauses.push('(o.order_no LIKE ? OR u.username LIKE ? OR o.item_name LIKE ? OR o.item_id LIKE ?)');
    args.push(like, like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = Number(d.prepare(`
    SELECT COUNT(*) AS c
    FROM shop_orders o
    LEFT JOIN users u ON u.id = o.user_id
    ${where}
  `).get(...args)?.c || 0);
  const rows = d.prepare(`
    SELECT o.*, u.username
    FROM shop_orders o
    LEFT JOIN users u ON u.id = o.user_id
    ${where}
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT ? OFFSET ?
  `).all(...args, ps, offset).map(r => ({
    id: r.id,
    orderNo: r.order_no,
    userId: r.user_id,
    username: r.username || `#${r.user_id}`,
    itemId: r.item_id,
    itemName: r.item_name,
    itemType: r.item_type,
    qty: r.qty,
    unitPriceGb: r.unit_price_gb,
    totalPriceGb: r.total_price_gb,
    status: r.status,
    payload: parseJsonSafe(r.payload_json, {}),
    adminNote: r.admin_note || '',
    createdAt: r.created_at,
    fulfilledAt: r.fulfilled_at,
  }));
  return { rows, total, page: p, pageSize: ps };
}

function fulfillOrder(orderId, content, adminNote = '') {
  ensureTables();
  const d = db.getDb();
  const id = Math.floor(Number(orderId));
  const order = d.prepare('SELECT * FROM shop_orders WHERE id = ?').get(id);
  if (!order) return { ok: false, error: '订单不存在' };
  if (order.status !== 'pending') {
    return { ok: false, error: '仅待发货订单可执行发货操作' };
  }
  const payload = parseJsonSafe(order.payload_json, {});
  if (content != null && String(content).trim()) {
    payload.delivery = String(content).trim();
  }
  const note = String(adminNote || '').trim().slice(0, 300);
  const upd = d.prepare(`
    UPDATE shop_orders
    SET status = 'delivered', payload_json = ?, admin_note = ?, fulfilled_at = datetime('now')
    WHERE id = ? AND status = 'pending'
  `).run(JSON.stringify(payload), note, id);
  if (upd.changes !== 1) {
    return { ok: false, error: '订单状态已变更，请刷新后重试' };
  }
  return { ok: true, id, payload };
}

function getShopSummary() {
  ensureTables();
  const d = db.getDb();
  const { startSql, endSql } = getShanghaiDayWindowUtc(new Date());
  const itemCount = Number(d.prepare('SELECT COUNT(*) AS c FROM shop_items WHERE enabled = 1').get()?.c || 0);
  const totalItemCount = Number(d.prepare('SELECT COUNT(*) AS c FROM shop_items').get()?.c || 0);
  const disabledItemCount = Math.max(0, totalItemCount - itemCount);
  const totalOrders = Number(d.prepare('SELECT COUNT(*) AS c FROM shop_orders').get()?.c || 0);
  const pendingOrders = Number(d.prepare("SELECT COUNT(*) AS c FROM shop_orders WHERE status = 'pending'").get()?.c || 0);
  const todayOrders = Number(d.prepare("SELECT COUNT(*) AS c FROM shop_orders WHERE status IN ('delivered', 'pending') AND created_at >= ? AND created_at < ?").get(startSql, endSql)?.c || 0);
  const todaySpentGb = Number(d.prepare("SELECT COALESCE(SUM(total_price_gb), 0) AS s FROM shop_orders WHERE status IN ('delivered', 'pending') AND created_at >= ? AND created_at < ?").get(startSql, endSql)?.s || 0);
  return {
    itemCount,
    totalItemCount,
    disabledItemCount,
    totalOrders,
    pendingOrders,
    todayOrders,
    todaySpentGb: Math.round(todaySpentGb * 100) / 100,
  };
}

module.exports = {
  GB,
  ensureTables,
  getItemsForUser,
  purchaseItem,
  listUserOrders,
  getUserOrderById,
  countUserOrders,
  getUserRemainingBytes,
  listAllItemsAdmin,
  createItem,
  updateItem,
  syncLiveInvitePrice,
  deleteItem,
  importCdkCodes,
  generateInviteCodes,
  listPoolCodes,
  deletePoolCode,
  listOrdersAdmin,
  fulfillOrder,
  getShopSummary,
};
