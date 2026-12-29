// 农场种菜收流量 —— 双作物 + 商店购种机制
// 设计：
//   - 露珠青莲 (dew_lotus): 8h 成熟，收获 2.5 GB，售价 1 GB/颗（商品页兑换，不限购）
//   - 月华宝莲 (lotus):     20h 成熟，收获 5.0 GB，售价 2 GB/颗（商品页兑换，不限购）
//   - 偷菜（零和）：每次固定偷 0.5 GB；露珠青莲每茬最多被偷 0.5 GB（1 次），月华宝莲每茬最多被偷 1 GB（2 次），每人每天最多偷 5 次
//   - 兼容存量：tg_farm_seeds 继续存放月华宝莲(lotus)种子，tg_farm_seed_bag 存放其它作物(dew_lotus)种子
const db = require('./database');
const { today } = require('../utils/tgGame');

const GB = 1073741824;

// 双作物配置
const CROPS = {
  dew_lotus: {
    id: 'dew_lotus',
    emoji: '🌿',
    name: '露珠青莲',
    shortName: '青莲',
    hours: 8,
    yieldGb: 2.5,
    priceGb: 1,
    stealPerGb: 0.5,
    stealMaxGb: 0.5,
    desc: '8 小时成熟 · 收 2.5 GB · 成熟保护 30 分钟 · 最多被偷 1 次',
  },
  lotus: {
    id: 'lotus',
    emoji: '🌙',
    name: '月华宝莲',
    shortName: '宝莲',
    hours: 20,
    yieldGb: 5,
    priceGb: 2,
    stealPerGb: 0.5,
    stealMaxGb: 1,
    desc: '20 小时成熟 · 收 5 GB · 成熟保护 30 分钟',
  },
};

const CROP_ORDER = ['dew_lotus', 'lotus'];
// 兼容旧代码/测试别名
const CROP = CROPS.lotus;

function getCrop(cropId) {
  return (cropId && CROPS[cropId]) ? CROPS[cropId] : CROPS.lotus;
}

const PLOTS_BY_LEVEL = [1, 2, 3, 4];  // 普通/VIP/SVIP/SSVIP 解锁地块数
const TOTAL_PLOTS = 4;
const PLANT_DAILY_LIMIT_PER_PLOT = 2; // 每块地每天最多播种 2 次（Asia/Shanghai）

// 偷菜（零和）：偷走的流量从被偷者本茬收获里扣，不凭空增发
const STEAL_PER_GB = 0.5;          // 每次偷固定 0.5GB
const STEAL_MAX_PER_PLOT_GB = 1;   // 每块地一茬最多被偷 1GB（最多被偷 2 次）
const STEAL_DAILY_LIMIT = 5;       // 每人每天最多偷 5 次（封顶 2.5GB）
const STEAL_PROTECT_MINUTES = 30;  // 成熟后 30 分钟内为保护期，禁止偷取
const STEAL_PROTECT_MS = STEAL_PROTECT_MINUTES * 60 * 1000;

// 农场肥料（每日签到随机赠送，不上架商品页）
const FERTILIZER_ITEM_ID = 'fertilizer';
const FERTILIZER_REDUCE_HOURS = 2;
const FERTILIZER_REDUCE_MS = FERTILIZER_REDUCE_HOURS * 3600 * 1000;
const FERTILIZER_MAX_PER_PLOT = 0; // 0 = 不限次数，可对同一茬作物连续施肥加速
const FERTILIZER_CAP = 100;        // 背包上限 100 袋
const DAILY_FERTILIZER_MIN = 1;    // 每日签到最少赠送 1 袋
const DAILY_FERTILIZER_MAX = 3;    // 每日签到最多赠送 3 袋
const DAILY_FERTILIZER_GRANT = DAILY_FERTILIZER_MIN; // 兼容旧引用

function lvl(user) {
  const raw = (user && typeof user === 'object') ? user.trust_level : user;
  return Math.min(Math.max(Number(raw) || 0, 0), 3);
}
function unlockedPlots(user) { return PLOTS_BY_LEVEL[lvl(user)]; }
function seedCap(user) { return PLOTS_BY_LEVEL[lvl(user)]; }      // 保留旧导出兼容
function dailySeedGrant(user) { return PLOTS_BY_LEVEL[lvl(user)]; } // 保留旧导出兼容

// 建表（幂等）
function ensureTables() {
  db.getDb().exec(`
    CREATE TABLE IF NOT EXISTS tg_farm_plots (
      user_id INTEGER NOT NULL,
      slot INTEGER NOT NULL,
      crop TEXT NOT NULL,
      planted_at INTEGER NOT NULL,
      notified_mature INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, slot)
    );
    CREATE TABLE IF NOT EXISTS tg_farm_seeds (
      user_id INTEGER PRIMARY KEY,
      seeds INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS tg_farm_seed_bag (
      user_id INTEGER NOT NULL,
      crop_id TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, crop_id)
    );
    CREATE TABLE IF NOT EXISTS tg_farm_items (
      user_id INTEGER NOT NULL,
      item_id TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, item_id)
    );
    CREATE TABLE IF NOT EXISTS tg_farm_steals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thief_id INTEGER NOT NULL,        -- 偷菜者 user_id
      victim_id INTEGER NOT NULL,       -- 被偷者 user_id
      slot INTEGER NOT NULL,            -- 被偷的地块
      planted_at INTEGER NOT NULL,      -- 关键：绑定那一茬作物，换茬后即视为新作物
      stolen_gb REAL NOT NULL,
      day TEXT NOT NULL,                -- 偷菜当日(Asia/Shanghai)，用于每日次数统计
      created_at INTEGER NOT NULL,
      UNIQUE(thief_id, victim_id, slot, planted_at)   -- 同一小偷对同一茬只能偷一次
    );
    CREATE INDEX IF NOT EXISTS idx_farm_steals_victim
      ON tg_farm_steals (victim_id, slot, planted_at);
    CREATE INDEX IF NOT EXISTS idx_farm_plots_planted
      ON tg_farm_plots (planted_at);
    CREATE TABLE IF NOT EXISTS tg_farm_plant_counts (
      user_id INTEGER NOT NULL,
      slot INTEGER NOT NULL,
      day TEXT NOT NULL,                -- 播种当日(Asia/Shanghai)，每块地每日独立计数
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, slot, day)
    );
    CREATE INDEX IF NOT EXISTS idx_farm_steals_thief_day
      ON tg_farm_steals (thief_id, day);
    CREATE INDEX IF NOT EXISTS idx_farm_steals_day
      ON tg_farm_steals (day);
  `);
  try {
    db.getDb().exec('ALTER TABLE tg_farm_plots ADD COLUMN notified_mature INTEGER NOT NULL DEFAULT 0');
  } catch (_) {}
  try {
    db.getDb().exec('ALTER TABLE tg_farm_plots ADD COLUMN fertilized_count INTEGER NOT NULL DEFAULT 0');
  } catch (_) {}
}

// 某一茬作物（victim+slot+planted_at）已被偷走的总 GB
function _stolenFromPlot(victimId, slot, plantedAt) {
  const row = db.getDb().prepare(
    'SELECT COALESCE(SUM(stolen_gb), 0) AS g FROM tg_farm_steals WHERE victim_id = ? AND slot = ? AND planted_at = ?'
  ).get(victimId, slot, plantedAt);
  return row ? Number(row.g) : 0;
}

// 小偷今天已偷次数
function stealCountToday(thiefId) {
  const row = db.getDb().prepare(
    'SELECT COUNT(*) AS c FROM tg_farm_steals WHERE thief_id = ? AND day = ?'
  ).get(thiefId, today());
  return row ? row.c : 0;
}

// 某块地今天已播种次数（Asia/Shanghai）
function plantCountToday(userId, slot, day = today()) {
  const row = db.getDb().prepare(
    'SELECT count FROM tg_farm_plant_counts WHERE user_id = ? AND slot = ? AND day = ?'
  ).get(userId, slot, day);
  return row ? Number(row.count) : 0;
}

// 旧接口：读取/设置月华宝莲(lotus)种子库存
function getSeeds(userId) {
  const row = db.getDb().prepare('SELECT seeds FROM tg_farm_seeds WHERE user_id = ?').get(userId);
  return row ? Number(row.seeds) : 0;
}

function setSeeds(userId, n) {
  const val = Math.max(0, Math.floor(Number(n) || 0));
  db.getDb().prepare(`
    INSERT INTO tg_farm_seeds (user_id, seeds) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET seeds = ?
  `).run(userId, val, val);
}

// 新接口：读取/设置指定作物种子库存
function getSeedCount(userId, cropId) {
  const crop = getCrop(cropId);
  if (crop.id === 'lotus') return getSeeds(userId);
  const row = db.getDb().prepare(
    'SELECT count FROM tg_farm_seed_bag WHERE user_id = ? AND crop_id = ?'
  ).get(userId, crop.id);
  return row ? Number(row.count) : 0;
}

function addSeeds(userId, cropId, delta) {
  const crop = getCrop(cropId);
  const amt = Math.floor(Number(delta) || 0);
  if (amt === 0) return getSeedCount(userId, crop.id);
  ensureTables();
  const d = db.getDb();
  if (crop.id === 'lotus') {
    d.prepare(`
      INSERT INTO tg_farm_seeds (user_id, seeds) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET seeds = MAX(0, seeds + ?)
    `).run(userId, Math.max(0, amt), amt);
    return getSeeds(userId);
  }
  d.prepare(`
    INSERT INTO tg_farm_seed_bag (user_id, crop_id, count) VALUES (?, ?, ?)
    ON CONFLICT(user_id, crop_id) DO UPDATE SET count = MAX(0, count + ?)
  `).run(userId, crop.id, Math.max(0, amt), amt);
  return getSeedCount(userId, crop.id);
}

function getSeedBag(userId) {
  ensureTables();
  const lotus = getSeeds(userId);
  const rows = db.getDb().prepare('SELECT crop_id, count FROM tg_farm_seed_bag WHERE user_id = ?').all(userId);
  const bag = { dew_lotus: 0, lotus };
  for (const r of rows) {
    if (r.crop_id && r.crop_id !== 'lotus' && CROPS[r.crop_id]) {
      bag[r.crop_id] = Math.max(0, Number(r.count) || 0);
    }
  }
  return bag;
}

// 农场道具库存
function getItemCount(userId, itemId) {
  const row = db.getDb().prepare(
    'SELECT count FROM tg_farm_items WHERE user_id = ? AND item_id = ?'
  ).get(userId, String(itemId));
  return row ? Math.max(0, Number(row.count) || 0) : 0;
}

function getFertilizerCount(userId) {
  ensureTables();
  return getItemCount(userId, FERTILIZER_ITEM_ID);
}

function setFertilizerCount(userId, n) {
  ensureTables();
  const val = Math.max(0, Math.floor(Number(n) || 0));
  db.getDb().prepare(`
    INSERT INTO tg_farm_items (user_id, item_id, count) VALUES (?, ?, ?)
    ON CONFLICT(user_id, item_id) DO UPDATE SET count = ?
  `).run(userId, FERTILIZER_ITEM_ID, val, val);
  return val;
}

function rollDailyFertilizer(min = DAILY_FERTILIZER_MIN, max = DAILY_FERTILIZER_MAX) {
  const lo = Math.max(0, Math.floor(Number(min) || 0));
  const hi = Math.max(lo, Math.floor(Number(max) || lo));
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

function addFertilizer(userId, amount = DAILY_FERTILIZER_GRANT, cap = FERTILIZER_CAP) {
  ensureTables();
  const amt = Math.floor(Number(amount) || 0);
  const maxCap = Math.max(0, Math.floor(Number(cap) || 0));
  const d = db.getDb();
  return d.transaction(() => {
    const cur = getItemCount(userId, FERTILIZER_ITEM_ID);
    if (amt <= 0) {
      return { count: cur, added: 0, capped: maxCap > 0 && cur >= maxCap, cap: maxCap };
    }
    if (maxCap > 0 && cur >= maxCap) {
      return { count: cur, added: 0, capped: true, cap: maxCap };
    }
    const next = maxCap > 0 ? Math.min(maxCap, cur + amt) : (cur + amt);
    d.prepare(`
      INSERT INTO tg_farm_items (user_id, item_id, count) VALUES (?, ?, ?)
      ON CONFLICT(user_id, item_id) DO UPDATE SET count = ?
    `).run(userId, FERTILIZER_ITEM_ID, next, next);
    const added = next - cur;
    return { count: next, added, capped: added < amt, full: maxCap > 0 && next >= maxCap, cap: maxCap };
  })();
}

// 单块地状态
function plotInfo(user, slot, row, now) {
  const info = { slot, locked: slot >= unlockedPlots(user), crop: null };
  if (info.locked || !row) return info;
  const crop = getCrop(row.crop);
  const elapsedSec = Math.floor((now - row.planted_at) / 1000);
  const totalSec = crop.hours * 3600;
  const remainingSec = Math.max(0, totalSec - elapsedSec);
  info.crop = crop;
  info.cropId = crop.id;
  info.plantedAt = row.planted_at;
  info.mature = remainingSec <= 0;
  info.remainingSec = remainingSec;
  info.totalSec = totalSec;
  const protectUntil = row.planted_at + totalSec * 1000 + STEAL_PROTECT_MS;
  info.protectRemainSec = info.mature ? Math.max(0, Math.ceil((protectUntil - now) / 1000)) : 0;
  info.protected = info.mature && info.protectRemainSec > 0;
  const fertilizedCount = Math.max(0, Number(row.fertilized_count) || 0);
  info.fertilizedCount = fertilizedCount;
  info.canFertilize = !info.mature && (FERTILIZER_MAX_PER_PLOT <= 0 || fertilizedCount < FERTILIZER_MAX_PER_PLOT);

  const maxSteal = crop.stealMaxGb != null ? crop.stealMaxGb : STEAL_MAX_PER_PLOT_GB;
  const stolen = Math.min(maxSteal, _stolenFromPlot(user.id, slot, row.planted_at));
  info.expectedGb = +Math.max(0, crop.yieldGb - stolen).toFixed(2);
  info.stolenGb = +stolen.toFixed(2);

  return info;
}

// 农场状态
function getState(user) {
  ensureTables();
  const now = Date.now();
  const rows = db.getDb().prepare(
    'SELECT slot, crop, planted_at, COALESCE(fertilized_count, 0) AS fertilized_count FROM tg_farm_plots WHERE user_id = ?'
  ).all(user.id);
  const map = new Map(rows.map(r => [r.slot, r]));
  const plots = [];
  for (let s = 0; s < TOTAL_PLOTS; s++) plots.push(plotInfo(user, s, map.get(s), now));
  const seedBag = getSeedBag(user.id);
  const totalSeeds = CROP_ORDER.reduce((sum, id) => sum + (seedBag[id] || 0), 0);
  return {
    plots,
    unlocked: unlockedPlots(user),
    seeds: seedBag.lotus, // 兼容字段
    totalSeeds,
    seedBag,
    seedCap: seedCap(user),
    fertilizer: getItemCount(user.id, FERTILIZER_ITEM_ID),
    fertilizerCap: FERTILIZER_CAP,
    fertilizerDailyMin: DAILY_FERTILIZER_MIN,
    fertilizerDailyMax: DAILY_FERTILIZER_MAX,
    fertilizerReduceHours: FERTILIZER_REDUCE_HOURS,
    fertilizerMaxPerPlot: FERTILIZER_MAX_PER_PLOT,
    crops: CROP_ORDER.map(id => CROPS[id]),
    cropYieldGb: CROP.yieldGb,
    cropName: CROP.name,
    cropEmoji: CROP.emoji,
    stealPerGb: STEAL_PER_GB,
    stealMaxGb: STEAL_MAX_PER_PLOT_GB,
    stealDailyLimit: STEAL_DAILY_LIMIT,
    stealProtectMinutes: STEAL_PROTECT_MINUTES,
    stealLeftToday: Math.max(0, STEAL_DAILY_LIMIT - stealCountToday(user.id)),
    matureCount: plots.filter(p => p.crop && p.mature).length,
  };
}

function isAdminFrozen(user) {
  return !!(user && user.is_frozen && user.freeze_reason !== 'traffic_limit');
}

// 播种：消耗 1 颗指定作物种子（默认 lotus 兼容旧调用），全程单事务原子防并发超扣/重复种植
function plant(user, slot, cropId) {
  ensureTables();
  if (!user || !user.id) return { ok: false, error: '用户不存在' };
  if (user.is_blocked || isAdminFrozen(user)) return { ok: false, error: '账号已被封禁或冻结' };
  if (!Number.isInteger(slot) || slot < 0 || slot >= TOTAL_PLOTS) return { ok: false, error: '无效地块' };
  if (slot >= unlockedPlots(user)) return { ok: false, error: '该地块未解锁，升级会员可解锁更多地块' };

  const targetId = cropId ? String(cropId) : 'lotus';
  if (!CROPS[targetId]) return { ok: false, error: '无效作物类型' };
  const crop = CROPS[targetId];

  const d = db.getDb();
  const day = today();
  const limitMsg = `这块地今天已经播种 ${PLANT_DAILY_LIMIT_PER_PLOT} 次啦，明天再来种吧～`;
  const tx = d.transaction(() => {
    const occupied = d.prepare('SELECT 1 FROM tg_farm_plots WHERE user_id = ? AND slot = ?').get(user.id, slot);
    if (occupied) return { ok: false, error: '该地块已有作物' };

    if (PLANT_DAILY_LIMIT_PER_PLOT > 0) {
      const cntRow = d.prepare(
        'SELECT count FROM tg_farm_plant_counts WHERE user_id = ? AND slot = ? AND day = ?'
      ).get(user.id, slot, day);
      if (cntRow && Number(cntRow.count) >= PLANT_DAILY_LIMIT_PER_PLOT) {
        return { ok: false, error: limitMsg };
      }
    }

    let dec;
    if (crop.id === 'lotus') {
      dec = d.prepare('UPDATE tg_farm_seeds SET seeds = seeds - 1 WHERE user_id = ? AND seeds > 0').run(user.id);
    } else {
      dec = d.prepare('UPDATE tg_farm_seed_bag SET count = count - 1 WHERE user_id = ? AND crop_id = ? AND count > 0').run(user.id, crop.id);
    }
    if (dec.changes === 0) return { ok: false, error: `没有${crop.name}种子啦，请先前往「商品」用流量兑换～` };

    const ins = d.prepare('INSERT OR IGNORE INTO tg_farm_plots (user_id, slot, crop, planted_at, fertilized_count) VALUES (?, ?, ?, ?, 0)')
      .run(user.id, slot, crop.id, Date.now());
    if (ins.changes === 0) {
      throw new Error('PLOT_OCCUPIED');
    }

    if (PLANT_DAILY_LIMIT_PER_PLOT > 0) {
      const cntUpd = d.prepare(`
        INSERT INTO tg_farm_plant_counts (user_id, slot, day, count) VALUES (?, ?, ?, 1)
        ON CONFLICT(user_id, slot, day) DO UPDATE SET count = count + 1
        WHERE count < ?
      `).run(user.id, slot, day, PLANT_DAILY_LIMIT_PER_PLOT);
      if (cntUpd.changes === 0) {
        throw new Error('PLANT_DAILY_LIMIT');
      }
    }

    return {
      ok: true,
      crop,
      cropId: crop.id,
      seedsLeft: getSeedCount(user.id, crop.id),
      seedBag: getSeedBag(user.id),
    };
  });

  try {
    return tx();
  } catch (e) {
    if (e && e.message === 'PLOT_OCCUPIED') return { ok: false, error: '该地块已有作物' };
    if (e && e.message === 'PLANT_DAILY_LIMIT') return { ok: false, error: limitMsg };
    throw e;
  }
}

// 施肥：消耗 1 袋肥料，减少当前作物成熟时间 2 小时（FERTILIZER_MAX_PER_PLOT <= 0 表示不限次数）
// 若剩余不足 2 小时则立即成熟，且成熟时间钳制为当前时刻，完整保留 30 分钟保护期
function fertilize(user, slot) {
  ensureTables();
  if (!user || !user.id || user.is_blocked || isAdminFrozen(user)) return { ok: false, error: '账号不可用' };
  if (!Number.isInteger(slot) || slot < 0 || slot >= TOTAL_PLOTS) return { ok: false, error: '无效地块' };
  if (slot >= unlockedPlots(user)) return { ok: false, error: '该地块未解锁' };

  const d = db.getDb();
  const tx = d.transaction(() => {
    const row = d.prepare(
      'SELECT crop, planted_at, COALESCE(fertilized_count, 0) AS fertilized_count FROM tg_farm_plots WHERE user_id = ? AND slot = ?'
    ).get(user.id, slot);
    if (!row) return { ok: false, error: '该地块没有作物' };

    const crop = getCrop(row.crop);
    const totalMs = crop.hours * 3600 * 1000;
    const now = Date.now();
    if (now >= row.planted_at + totalMs) {
      return { ok: false, error: '作物已经成熟，直接收获就好啦～' };
    }
    if (FERTILIZER_MAX_PER_PLOT > 0 && Number(row.fertilized_count) >= FERTILIZER_MAX_PER_PLOT) {
      return { ok: false, error: `这茬作物已经施过肥啦，每茬最多施肥 ${FERTILIZER_MAX_PER_PLOT} 次` };
    }

    const dec = d.prepare(
      'UPDATE tg_farm_items SET count = count - 1 WHERE user_id = ? AND item_id = ? AND count > 0'
    ).run(user.id, FERTILIZER_ITEM_ID);
    if (dec.changes === 0) {
      return { ok: false, error: `肥料不足啦，每日签到随机赠送 ${DAILY_FERTILIZER_MIN}-${DAILY_FERTILIZER_MAX} 袋肥料～` };
    }

    const prevRemainMs = Math.max(0, row.planted_at + totalMs - now);
    const newPlantedAt = Math.max(now - totalMs, row.planted_at - FERTILIZER_REDUCE_MS);
    const maturedNow = (newPlantedAt + totalMs) <= now;
    const newRemainMs = Math.max(0, newPlantedAt + totalMs - now);
    const reducedSec = Math.max(0, Math.round((prevRemainMs - newRemainMs) / 1000));

    const upd = FERTILIZER_MAX_PER_PLOT > 0
      ? d.prepare(
          'UPDATE tg_farm_plots SET planted_at = ?, fertilized_count = COALESCE(fertilized_count, 0) + 1, notified_mature = CASE WHEN ? THEN 1 ELSE notified_mature END WHERE user_id = ? AND slot = ? AND COALESCE(fertilized_count, 0) < ?'
        ).run(newPlantedAt, maturedNow ? 1 : 0, user.id, slot, FERTILIZER_MAX_PER_PLOT)
      : d.prepare(
          'UPDATE tg_farm_plots SET planted_at = ?, fertilized_count = COALESCE(fertilized_count, 0) + 1, notified_mature = CASE WHEN ? THEN 1 ELSE notified_mature END WHERE user_id = ? AND slot = ?'
        ).run(newPlantedAt, maturedNow ? 1 : 0, user.id, slot);
    if (upd.changes === 0) {
      throw new Error('ALREADY_FERTILIZED');
    }

    return {
      ok: true,
      slot,
      cropId: crop.id,
      cropName: crop.name,
      maturedNow,
      reducedSec,
      remainingSec: Math.ceil(newRemainMs / 1000),
      protectMinutes: maturedNow ? STEAL_PROTECT_MINUTES : 0,
      fertilizedCount: Number(row.fertilized_count) + 1,
      fertilizerLeft: getItemCount(user.id, FERTILIZER_ITEM_ID),
    };
  });

  try {
    return tx();
  } catch (e) {
    if (e && e.message === 'ALREADY_FERTILIZED') {
      return { ok: false, error: `这茬作物已经施过肥啦，每茬最多施肥 ${FERTILIZER_MAX_PER_PLOT} 次` };
    }
    throw e;
  }
}

// 收获单块：按对应作物收益结算并扣除被偷部分
// 全程在单个事务内完成，并以 DELETE 行数作为唯一发放门闸
function _harvestOne(user, slot, now) {
  return db.getDb().transaction(() => {
    const row = db.getDb().prepare('SELECT crop, planted_at FROM tg_farm_plots WHERE user_id = ? AND slot = ?').get(user.id, slot);
    if (!row) return { gainedGb: 0, skipped: true };
    const crop = getCrop(row.crop);
    const matureAt = row.planted_at + crop.hours * 3600 * 1000;
    if (now < matureAt) return { gainedGb: 0, notMature: true };

    const maxSteal = crop.stealMaxGb != null ? crop.stealMaxGb : STEAL_MAX_PER_PLOT_GB;
    const stolen = Math.min(maxSteal, _stolenFromPlot(user.id, slot, row.planted_at));
    const netGb = +Math.max(0, crop.yieldGb - stolen).toFixed(2);
    const grantBytes = Math.round(netGb * GB);

    const del = db.getDb().prepare('DELETE FROM tg_farm_plots WHERE user_id = ? AND slot = ?').run(user.id, slot);
    if (del.changes === 0) return { gainedGb: 0, skipped: true };

    if (grantBytes > 0) {
      db.getDb().prepare('UPDATE users SET traffic_limit = traffic_limit + ? WHERE id = ? AND traffic_limit >= 0').run(grantBytes, user.id);
    }
    return { gainedGb: netGb, stolenGb: +stolen.toFixed(2), crop };
  })();
}

function harvest(user, slot) {
  ensureTables();
  if (!user || !user.id || user.is_blocked || isAdminFrozen(user)) return { ok: false, error: '账号已被封禁或冻结' };
  if (!Number.isInteger(slot) || slot < 0 || slot >= TOTAL_PLOTS) return { ok: false, error: '无效地块' };
  const res = _harvestOne(user, slot, Date.now());
  if (res.skipped) return { ok: false, error: '该地块无作物' };
  if (res.notMature) return { ok: false, error: '作物还没成熟哦' };
  _unfreezeIfNeeded(user.id);
  const fresh = db.getDb().prepare('SELECT traffic_limit FROM users WHERE id = ?').get(user.id);
  return {
    ok: true,
    gainedGb: res.gainedGb,
    cropName: res.crop ? res.crop.name : CROP.name,
    infinite: !!fresh && fresh.traffic_limit < 0,
  };
}

function harvestAll(user) {
  ensureTables();
  if (!user || !user.id || user.is_blocked || isAdminFrozen(user)) return { ok: false, error: '账号已被封禁或冻结' };
  const now = Date.now();
  const rows = db.getDb().prepare('SELECT slot FROM tg_farm_plots WHERE user_id = ? ORDER BY slot').all(user.id);
  let totalGb = 0, count = 0;
  for (const r of rows) {
    const res = _harvestOne(user, r.slot, now);
    if (res.gainedGb > 0) { totalGb += res.gainedGb; count++; }
  }
  if (count > 0) _unfreezeIfNeeded(user.id);
  const fresh = db.getDb().prepare('SELECT traffic_limit FROM users WHERE id = ?').get(user.id);
  return { ok: count > 0, count, gainedGb: +totalGb.toFixed(2), infinite: !!fresh && fresh.traffic_limit < 0 };
}

function _unfreezeIfNeeded(userId) {
  try {
    const user = db.getDb().prepare('SELECT id, username, is_frozen, freeze_reason FROM users WHERE id = ?').get(userId);
    if (user && user.is_frozen && user.freeze_reason === 'traffic_limit' && !db.isTrafficExceeded(userId)) {
      db.unfreezeUser(userId);
      db.addAuditLog(null, 'traffic_limit_unfreeze', `农场收获增加流量后自动解冻: ${user.username}`, 'system');
      try { require('./configEvents').emitSyncAll(); } catch (_) {}
    }
  } catch (_) { /* 忽略 */ }
}

// 邻居昵称打码，避免暴露真实身份
function _maskName(username) {
  if (!username) return '神秘邻居';
  const s = String(username);
  if (s.length <= 2) return s[0] + '*';
  return s.slice(0, 1) + '***' + s.slice(-1);
}

// 随机找一个“有成熟且未被偷满作物”的邻居农场（SQL 层精准过滤双作物成熟时间）
function getRandomFarm(viewer) {
  ensureTables();
  if (!viewer || !viewer.id) return { ok: false, error: '用户不存在' };
  const stealLeftToday = Math.max(0, STEAL_DAILY_LIMIT - stealCountToday(viewer.id));
  if (stealLeftToday <= 0) {
    return { ok: false, dailyLimitReached: true, error: `今天偷菜次数已用完（${STEAL_DAILY_LIMIT} 次），明天再来～` };
  }

  const now = Date.now();
  const dewMatureLimit = now - CROPS.dew_lotus.hours * 3600 * 1000 - STEAL_PROTECT_MS;
  const lotusMatureLimit = now - CROPS.lotus.hours * 3600 * 1000 - STEAL_PROTECT_MS;
  const d = db.getDb();

  const candidates = d.prepare(`
    SELECT DISTINCT p.user_id
    FROM tg_farm_plots p
    JOIN users u ON u.id = p.user_id
    WHERE p.user_id != ?
      AND (
        (p.crop = 'dew_lotus' AND p.planted_at <= ?)
        OR (p.crop != 'dew_lotus' AND p.planted_at <= ?)
      )
      AND COALESCE(u.is_blocked, 0) = 0
      AND NOT EXISTS (
        SELECT 1 FROM tg_farm_steals me
        WHERE me.thief_id = ? AND me.victim_id = p.user_id AND me.slot = p.slot AND me.planted_at = p.planted_at
      )
      AND (
        SELECT COALESCE(SUM(s.stolen_gb), 0)
        FROM tg_farm_steals s
        WHERE s.victim_id = p.user_id AND s.slot = p.slot AND s.planted_at = p.planted_at
      ) + ? <= CASE WHEN p.crop = 'dew_lotus' THEN ? ELSE ? END
    ORDER BY RANDOM()
    LIMIT 5
  `).all(viewer.id, dewMatureLimit, lotusMatureLimit, viewer.id, STEAL_PER_GB, CROPS.dew_lotus.stealMaxGb, CROPS.lotus.stealMaxGb);

  for (const c of candidates) {
    const victim = d.prepare('SELECT id, username, trust_level FROM users WHERE id = ? AND COALESCE(is_blocked, 0) = 0').get(c.user_id);
    if (!victim) continue;
    const rows = d.prepare('SELECT slot, crop, planted_at FROM tg_farm_plots WHERE user_id = ?').all(victim.id);
    if (rows.length === 0) continue;

    const stealStats = d.prepare(`
      SELECT p.slot,
             COALESCE(SUM(s.stolen_gb), 0) AS total_stolen,
             MAX(CASE WHEN s.thief_id = ? THEN 1 ELSE 0 END) AS stolen_by_me
      FROM tg_farm_plots p
      LEFT JOIN tg_farm_steals s
        ON s.victim_id = p.user_id AND s.slot = p.slot AND s.planted_at = p.planted_at
      WHERE p.user_id = ?
      GROUP BY p.slot
    `).all(viewer.id, victim.id);
    const stealMap = new Map(stealStats.map(r => [r.slot, r]));
    const rowMap = new Map(rows.map(r => [r.slot, r]));
    const unlocked = unlockedPlots(victim);

    const plots = [];
    let stealableCount = 0;
    for (let s = 0; s < TOTAL_PLOTS; s++) {
      const row = rowMap.get(s);
      const locked = s >= unlocked;
      if (locked || !row) {
        plots.push({
          slot: s, locked, planted: false, mature: false,
          cropId: null, cropName: '', cropEmoji: '',
          remainingSec: 0, totalSec: 0, expectedGb: 0,
          stolenByMe: false, stealableLeftGb: 0,
        });
        continue;
      }

      const crop = getCrop(row.crop);
      const totalSec = crop.hours * 3600;
      const elapsedSec = Math.floor((now - row.planted_at) / 1000);
      const remainingSec = Math.max(0, totalSec - elapsedSec);
      const mature = remainingSec <= 0;
      const protectUntil = row.planted_at + totalSec * 1000 + STEAL_PROTECT_MS;
      const protectRemainSec = mature ? Math.max(0, Math.ceil((protectUntil - now) / 1000)) : 0;
      const isProtected = mature && protectRemainSec > 0;
      const st = stealMap.get(s) || { total_stolen: 0, stolen_by_me: 0 };
      const maxSteal = crop.stealMaxGb != null ? crop.stealMaxGb : STEAL_MAX_PER_PLOT_GB;
      const stolenCapped = Math.min(maxSteal, Number(st.total_stolen) || 0);
      const expectedGb = +Math.max(0, crop.yieldGb - stolenCapped).toFixed(2);
      const stealableLeftGb = (mature && !isProtected) ? +Math.max(0, maxSteal - stolenCapped).toFixed(2) : 0;
      const stolenByMe = mature ? !!st.stolen_by_me : false;
      if (mature && !isProtected && stealableLeftGb >= STEAL_PER_GB && !stolenByMe) stealableCount++;

      plots.push({
        slot: s, locked: false, planted: true, mature,
        protected: isProtected,
        protectRemainSec,
        cropId: crop.id,
        cropName: crop.name,
        cropEmoji: crop.emoji,
        cropShortName: crop.shortName,
        remainingSec, totalSec, expectedGb,
        stolenByMe, stealableLeftGb,
      });
    }

    if (stealableCount > 0) {
      return {
        ok: true,
        victimId: victim.id,
        victimName: _maskName(victim.username),
        cropName: CROP.name,
        cropEmoji: CROP.emoji,
        cropYieldGb: CROP.yieldGb,
        unlocked,
        totalPlots: TOTAL_PLOTS,
        stealPerGb: STEAL_PER_GB,
        stealMaxGb: STEAL_MAX_PER_PLOT_GB,
        plots,
        stealLeftToday,
        dailyLimit: STEAL_DAILY_LIMIT,
      };
    }
  }
  return { ok: false, error: '现在没有可偷的邻居农场，过会儿再来逛逛～' };
}

// 偷一块地：零和——小偷 +0.5GB，被偷者本茬收获自动少 0.5GB
function steal(thief, victimId, slot) {
  ensureTables();
  if (!thief || !thief.id || thief.is_blocked || isAdminFrozen(thief)) return { ok: false, error: '账号已被封禁或冻结' };
  if (Number(thief.traffic_limit) < 0) return { ok: false, error: '无限流量账号无需偷菜，留给需要的邻友吧～' };
  victimId = Number(victimId);
  if (!Number.isInteger(victimId) || victimId === thief.id) return { ok: false, error: '无效目标' };
  if (!Number.isInteger(slot) || slot < 0 || slot >= TOTAL_PLOTS) return { ok: false, error: '无效地块' };
  if (stealCountToday(thief.id) >= STEAL_DAILY_LIMIT) {
    return { ok: false, error: `今天偷菜次数已用完（${STEAL_DAILY_LIMIT} 次），明天再来～` };
  }

  const now = Date.now();
  const day = today();
  const grantBytes = Math.round(STEAL_PER_GB * GB);
  const d = db.getDb();

  let result;
  try {
    result = d.transaction(() => {
      const freshThiefRow = d.prepare('SELECT traffic_limit FROM users WHERE id = ?').get(thief.id);
      if (!freshThiefRow || Number(freshThiefRow.traffic_limit) < 0) {
        return { error: '无限流量账号无需偷菜，留给需要的邻友吧～' };
      }
      const victim = d.prepare('SELECT id, trust_level, is_blocked FROM users WHERE id = ?').get(victimId);
      if (!victim || victim.is_blocked) return { error: '无效目标农场' };
      if (slot >= unlockedPlots(victim)) return { error: '无效地块' };

      const row = d.prepare('SELECT crop, planted_at FROM tg_farm_plots WHERE user_id = ? AND slot = ?').get(victimId, slot);
      if (!row) return { error: '这块地已经空了' };
      const crop = getCrop(row.crop);
      const matureAt = row.planted_at + crop.hours * 3600 * 1000;
      if (now < matureAt) return { error: '作物还没成熟，偷不了' };
      const protectUntil = matureAt + STEAL_PROTECT_MS;
      if (now < protectUntil) {
        const mins = Math.max(1, Math.ceil((protectUntil - now) / 60000));
        return { error: `作物成熟保护期内，约 ${mins} 分钟后才可偷取` };
      }

      const maxSteal = crop.stealMaxGb != null ? crop.stealMaxGb : STEAL_MAX_PER_PLOT_GB;
      const stolen = _stolenFromPlot(victimId, slot, row.planted_at);
      if (stolen + STEAL_PER_GB > maxSteal + 1e-9) return { error: '这块地已经被偷光啦' };

      if (stealCountToday(thief.id) >= STEAL_DAILY_LIMIT) return { error: `今天偷菜次数已用完（${STEAL_DAILY_LIMIT} 次）` };

      try {
        d.prepare(
          'INSERT INTO tg_farm_steals (thief_id, victim_id, slot, planted_at, stolen_gb, day, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(thief.id, victimId, slot, row.planted_at, STEAL_PER_GB, day, now);
      } catch (err) {
        if (err && (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || String(err.message || '').includes('UNIQUE constraint'))) {
          return { error: '你已经偷过这块地啦，换一块吧' };
        }
        throw err;
      }

      d.prepare('UPDATE users SET traffic_limit = traffic_limit + ? WHERE id = ? AND traffic_limit >= 0').run(grantBytes, thief.id);
      return { ok: true };
    })();
  } catch (_) {
    return { ok: false, error: '偷菜失败，请稍后再试' };
  }

  if (result.error) return { ok: false, error: result.error };
  _unfreezeIfNeeded(thief.id);
  const freshThief = d.prepare('SELECT traffic_limit FROM users WHERE id = ?').get(thief.id);
  return {
    ok: true,
    gainedGb: STEAL_PER_GB,
    infinite: !!freshThief && freshThief.traffic_limit < 0,
    stealLeftToday: Math.max(0, STEAL_DAILY_LIMIT - stealCountToday(thief.id)),
  };
}

let _checkingMature = false;
async function checkAndNotifyMatureCrops() {
  if (_checkingMature) return;
  _checkingMature = true;
  try {
    ensureTables();
    const d = db.getDb();
    const now = Date.now();
    const dewMatureLimit = now - CROPS.dew_lotus.hours * 3600 * 1000;
    const lotusMatureLimit = now - CROPS.lotus.hours * 3600 * 1000;

    const rows = d.prepare(`
      SELECT p.user_id, p.slot, p.crop, p.planted_at, u.telegram_id
      FROM tg_farm_plots p
      JOIN users u ON u.id = p.user_id
      WHERE (
        (p.crop = 'dew_lotus' AND p.planted_at <= ?)
        OR (p.crop != 'dew_lotus' AND p.planted_at <= ?)
      )
        AND p.notified_mature = 0
        AND u.telegram_id IS NOT NULL
        AND u.telegram_id != ''
    `).all(dewMatureLimit, lotusMatureLimit);

    if (rows.length === 0) return;

    const byUser = new Map();
    for (const r of rows) {
      if (!byUser.has(r.user_id)) byUser.set(r.user_id, { telegramId: r.telegram_id, crops: new Set(), plots: [] });
      const entry = byUser.get(r.user_id);
      const crop = getCrop(r.crop);
      entry.crops.add(`${crop.emoji} ${crop.name}`);
      entry.plots.push({ slot: r.slot, plantedAt: r.planted_at });
    }

    const { sendToUser } = require('./notify');
    const markStmt = d.prepare('UPDATE tg_farm_plots SET notified_mature = 1 WHERE user_id = ? AND slot = ? AND planted_at = ? AND notified_mature = 0');
    const rollbackStmt = d.prepare('UPDATE tg_farm_plots SET notified_mature = 0 WHERE user_id = ? AND slot = ? AND planted_at = ?');

    for (const [userId, info] of byUser.entries()) {
      const markedPlots = [];
      for (const p of info.plots) {
        if (markStmt.run(userId, p.slot, p.plantedAt).changes > 0) {
          markedPlots.push(p);
        }
      }
      if (markedPlots.length === 0) continue;

      const label = Array.from(info.crops).join('、');
      const text = `🌙 <b>农场成熟提醒</b>\n\n您在农场种植的 <b>${label}</b>（${markedPlots.length} 块）已经成熟啦！\n成熟后 <b>${STEAL_PROTECT_MINUTES} 分钟</b>内为保护期不会被偷，快去一键收获换取流量吧，过时小心被顺走哦～ 🌱`;
      const sent = await sendToUser(info.telegramId, text);
      if (!sent) {
        for (const p of markedPlots) {
          rollbackStmt.run(userId, p.slot, p.plantedAt);
        }
      }
    }
  } finally {
    _checkingMature = false;
  }
}

module.exports = {
  CROP, CROPS, CROP_ORDER, getCrop,
  TOTAL_PLOTS, PLOTS_BY_LEVEL, PLANT_DAILY_LIMIT_PER_PLOT,
  STEAL_PER_GB, STEAL_MAX_PER_PLOT_GB, STEAL_DAILY_LIMIT, STEAL_PROTECT_MINUTES, STEAL_PROTECT_MS,
  FERTILIZER_ITEM_ID, FERTILIZER_REDUCE_HOURS, FERTILIZER_REDUCE_MS,
  FERTILIZER_MAX_PER_PLOT, FERTILIZER_CAP, DAILY_FERTILIZER_MIN, DAILY_FERTILIZER_MAX, DAILY_FERTILIZER_GRANT,
  ensureTables, getState, plant, fertilize, harvest, harvestAll,
  getRandomFarm, steal, stealCountToday, plantCountToday,
  getSeeds, setSeeds, getSeedCount, addSeeds, getSeedBag,
  getItemCount, getFertilizerCount, setFertilizerCount, addFertilizer, rollDailyFertilizer,
  unlockedPlots, seedCap, dailySeedGrant,
  checkAndNotifyMatureCrops,
};
