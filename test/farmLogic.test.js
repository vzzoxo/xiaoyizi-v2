process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const ejs = require('ejs');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

test('farm service atomic planting, mature-only visit filtering, steal safety, and farm-game.ejs CSP', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-farm-logic-'));
  const rawDb = new Database(path.join(dir, 'panel.db'));
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      telegram_id TEXT,
      trust_level INTEGER DEFAULT 0,
      is_blocked INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      freeze_reason TEXT,
      traffic_limit INTEGER DEFAULT 0,
      traffic_used INTEGER DEFAULT 0
    );
  `);

  // User 1: SVIP (3 unlocked plots), limited traffic
  rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, traffic_limit) VALUES (1, 'farmer1', '2001', 2, 10737418240)`).run();
  // User 2: neighbor with mature crops
  rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, traffic_limit) VALUES (2, 'neighbor2', '2002', 1, 10737418240)`).run();
  // User 3: blocked neighbor with mature crops (must never appear in visit or allow steal)
  rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, is_blocked, traffic_limit) VALUES (3, 'blocked3', '2003', 1, 1, 10737418240)`).run();
  // Users 4..43: 40 neighbors with ONLY immature crops
  const insUser = rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, traffic_limit) VALUES (?, ?, ?, 1, 10737418240)`);
  for (let id = 4; id <= 43; id++) {
    insUser.run(id, `immature_${id}`, String(2000 + id));
  }

  const dbPath = require.resolve('../src/services/database');
  const farmPath = require.resolve('../src/services/farm');
  const prevDb = require.cache[dbPath];
  const prevFarm = require.cache[farmPath];

  delete require.cache[farmPath];
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      getDb: () => rawDb,
      isTrafficExceeded: () => false,
      unfreezeUser: () => {},
      addAuditLog: () => {},
    },
  };

  t.after(async () => {
    if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
    if (prevFarm) require.cache[farmPath] = prevFarm; else delete require.cache[farmPath];
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const farm = require('../src/services/farm');
  farm.ensureTables();

  const farmer1 = rawDb.prepare('SELECT * FROM users WHERE id = 1').get();

  // 1. Atomic plant: 1 seed cannot plant 2 plots, and planting occupied plot preserves seed
  farm.setSeeds(1, 1);
  const p1 = farm.plant(farmer1, 0);
  assert.equal(p1.ok, true);
  assert.equal(p1.seedsLeft, 0);
  const p2 = farm.plant(farmer1, 1);
  assert.equal(p2.ok, false);
  assert.equal(farm.getSeeds(1), 0);

  // Planting occupied plot with seeds = 2 must fail and NOT consume any seed
  farm.setSeeds(1, 2);
  const pDup = farm.plant(farmer1, 0);
  assert.equal(pDup.ok, false);
  assert.equal(farm.getSeeds(1), 2);

  // 2. Freshly matured crop (5s post-maturity) is in 30-min protection period (cannot be visited or stolen)
  const now = Date.now();
  const freshlyMatureAt = now - (farm.CROP.hours * 3600 * 1000 + 5000);
  const stealableAt = now - (farm.CROP.hours * 3600 * 1000 + farm.STEAL_PROTECT_MS + 5000);
  const insPlot = rawDb.prepare('INSERT INTO tg_farm_plots (user_id, slot, crop, planted_at) VALUES (?, 0, ?, ?)');
  insPlot.run(2, 'lotus', freshlyMatureAt);
  insPlot.run(3, 'lotus', stealableAt); // blocked user
  for (let id = 4; id <= 43; id++) {
    insPlot.run(id, 'lotus', now); // immature
  }

  assert.equal(farm.STEAL_PROTECT_MINUTES, 30);
  const protVisit = farm.getRandomFarm(farmer1);
  assert.equal(protVisit.ok, false);
  const protSteal = farm.steal(farmer1, 2, 0);
  assert.equal(protSteal.ok, false);
  assert.match(protSteal.error, /保护期/);

  // Once past 30-min protection, getRandomFarm reliably finds neighbor 2 (skipping blocked user 3 and 40 immature users)
  rawDb.prepare('UPDATE tg_farm_plots SET planted_at = ? WHERE user_id = 2 AND slot = 0').run(stealableAt);

  for (let i = 0; i < 5; i++) {
    const visit = farm.getRandomFarm(farmer1);
    assert.equal(visit.ok, true);
    assert.equal(visit.victimId, 2);
  }

  // 3. steal rejects blocked target and enforces zero-sum + limit (0.5 GB per steal, max 1 GB per plot)
  const blockedSteal = farm.steal(farmer1, 3, 0);
  assert.equal(blockedSteal.ok, false);

  const okSteal = farm.steal(farmer1, 2, 0);
  assert.equal(okSteal.ok, true);
  assert.equal(okSteal.gainedGb, 0.5);

  const neighbor2 = rawDb.prepare('SELECT * FROM users WHERE id = 2').get();
  const harv = farm.harvest(neighbor2, 0);
  assert.equal(harv.ok, true);
  assert.equal(harv.gainedGb, 4.5); // 5 GB - 0.5 GB stolen

  // 3b. Dual crop: dew_lotus (8h -> 2.5 GB) uses tg_farm_seed_bag independently of lotus
  farm.addSeeds(1, 'dew_lotus', 1);
  assert.equal(farm.getSeedCount(1, 'dew_lotus'), 1);
  assert.equal(farm.getSeedCount(1, 'lotus'), 2);
  const pDew = farm.plant(farmer1, 1, 'dew_lotus');
  assert.equal(pDew.ok, true);
  assert.equal(pDew.cropId, 'dew_lotus');
  assert.equal(farm.getSeedCount(1, 'dew_lotus'), 0);
  assert.equal(farm.getSeedCount(1, 'lotus'), 2);
  // Simulate 9h elapsed -> dew_lotus is mature (2.5 GB) even though 20h hasn't passed
  rawDb.prepare('UPDATE tg_farm_plots SET planted_at = ? WHERE user_id = 1 AND slot = 1')
    .run(now - (9 * 3600 * 1000));
  const harvDew = farm.harvest(farmer1, 1);
  assert.equal(harvDew.ok, true);
  assert.equal(harvDew.gainedGb, 2.5);

  // 3c. getRandomFarm finds dew_lotus mature at 8.5h while lotus at 8.5h is immature
  rawDb.prepare('INSERT INTO tg_farm_plots (user_id, slot, crop, planted_at) VALUES (2, 1, ?, ?)')
    .run('dew_lotus', now - (8.5 * 3600 * 1000));
  const visitDew = farm.getRandomFarm(farmer1);
  assert.equal(visitDew.ok, true);
  assert.equal(visitDew.victimId, 2);
  const dewPlot = visitDew.plots.find(p => p.slot === 1);
  assert.equal(dewPlot.mature, true);
  assert.equal(dewPlot.cropId, 'dew_lotus');

  // 4. getRandomFarm returns dailyLimitReached when daily limit is hit (5 steals total)
  rawDb.prepare('INSERT INTO tg_farm_steals (thief_id, victim_id, slot, planted_at, stolen_gb, day, created_at) VALUES (?, ?, ?, ?, 0.5, ?, ?)')
    .run(1, 10, 0, stealableAt, require('../src/utils/tgGame').today(), now);
  for (let slot = 1; slot <= 3; slot++) {
    rawDb.prepare('INSERT INTO tg_farm_steals (thief_id, victim_id, slot, planted_at, stolen_gb, day, created_at) VALUES (?, ?, ?, ?, 0.5, ?, ?)')
      .run(1, 11, slot, stealableAt, require('../src/utils/tgGame').today(), now);
  }
  const overLimit = farm.getRandomFarm(farmer1);
  assert.equal(overLimit.ok, false);
  assert.equal(overLimit.dailyLimitReached, true);

  // 4b. Fertilizer: bag cap (100), daily random 1-3, reduce by 2h, unlimited uses per crop cycle, instant ripen keeps full 30-min protection
  assert.equal(farm.FERTILIZER_CAP, 100);
  assert.equal(farm.DAILY_FERTILIZER_MIN, 1);
  assert.equal(farm.DAILY_FERTILIZER_MAX, 3);
  assert.equal(farm.FERTILIZER_REDUCE_HOURS, 2);
  assert.equal(farm.FERTILIZER_MAX_PER_PLOT, 0);

  const rolledSet = new Set();
  for (let i = 0; i < 100; i++) {
    const n = farm.rollDailyFertilizer();
    assert.ok(Number.isInteger(n) && n >= 1 && n <= 3, `unexpected roll: ${n}`);
    rolledSet.add(n);
  }
  assert.deepEqual([...rolledSet].sort((a, b) => a - b), [1, 2, 3]);

  farm.setFertilizerCount(1, 99);
  const add1 = farm.addFertilizer(1, 3, farm.FERTILIZER_CAP);
  assert.equal(add1.added, 1);
  assert.equal(add1.count, 100);
  assert.equal(add1.capped, true);
  const add2 = farm.addFertilizer(1, 2, farm.FERTILIZER_CAP);
  assert.equal(add2.added, 0);
  assert.equal(add2.count, 100);
  assert.equal(add2.capped, true);

  // Set back to 20 for the remaining usage assertions below
  farm.setFertilizerCount(1, 20);

  // Use fertilizer twice in a row on farmer1 slot 0 (freshly planted lotus, ~20h left)
  const beforeRow = rawDb.prepare('SELECT planted_at FROM tg_farm_plots WHERE user_id = 1 AND slot = 0').get();
  const f1 = farm.fertilize(farmer1, 0);
  assert.equal(f1.ok, true);
  assert.equal(f1.maturedNow, false);
  assert.equal(f1.fertilizerLeft, 19);
  assert.equal(f1.fertilizedCount, 1);
  assert.ok(f1.reducedSec >= 7198 && f1.reducedSec <= 7202);

  const f1Second = farm.fertilize(farmer1, 0);
  assert.equal(f1Second.ok, true);
  assert.equal(f1Second.maturedNow, false);
  assert.equal(f1Second.fertilizerLeft, 18);
  assert.equal(f1Second.fertilizedCount, 2);
  const afterRow = rawDb.prepare('SELECT planted_at, fertilized_count FROM tg_farm_plots WHERE user_id = 1 AND slot = 0').get();
  assert.equal(afterRow.fertilized_count, 2);
  assert.equal(beforeRow.planted_at - afterRow.planted_at, farm.FERTILIZER_REDUCE_MS * 2);

  // Instant ripen: plant dew_lotus on slot 2 with only 30 min remaining, fertilize -> matures NOW with full 30-min protection
  farm.addSeeds(1, 'dew_lotus', 1);
  const pFertDew = farm.plant(farmer1, 2, 'dew_lotus');
  assert.equal(pFertDew.ok, true);
  const almostMaturePlantedAt = Date.now() - (farm.CROPS.dew_lotus.hours * 3600 * 1000 - 30 * 60 * 1000);
  rawDb.prepare('UPDATE tg_farm_plots SET planted_at = ? WHERE user_id = 1 AND slot = 2').run(almostMaturePlantedAt);

  const fInstant = farm.fertilize(farmer1, 2);
  assert.equal(fInstant.ok, true);
  assert.equal(fInstant.maturedNow, true);
  assert.equal(fInstant.protectMinutes, 30);
  assert.equal(farm.getFertilizerCount(1), 17);

  // Fertilizing an already-mature plot fails cleanly without consuming any fertilizer
  const fAlreadyMature = farm.fertilize(farmer1, 2);
  assert.equal(fAlreadyMature.ok, false);
  assert.match(fAlreadyMature.error, /已经成熟/);
  assert.equal(farm.getFertilizerCount(1), 17);

  const instantRow = rawDb.prepare('SELECT planted_at, notified_mature, fertilized_count FROM tg_farm_plots WHERE user_id = 1 AND slot = 2').get();
  assert.equal(instantRow.notified_mature, 1);
  assert.equal(instantRow.fertilized_count, 1);

  const st1 = farm.getState(farmer1);
  const plot2 = st1.plots.find(p => p.slot === 2);
  assert.equal(plot2.mature, true);
  assert.equal(plot2.protected, true);
  assert.ok(plot2.protectRemainSec > 29 * 60 && plot2.protectRemainSec <= 30 * 60);

  // Neighbor cannot steal the instant-ripened plot during its 30-min protection window
  const stealInstant = farm.steal(neighbor2, 1, 2);
  assert.equal(stealInstant.ok, false);
  assert.match(stealInstant.error, /保护期/);

  // Harvesting and replanting resets fertilized_count to 0 so the next cycle can be fertilized again
  const harvSlot2 = farm.harvest(farmer1, 2);
  assert.equal(harvSlot2.ok, true);
  farm.addSeeds(1, 'dew_lotus', 1);
  const replant2 = farm.plant(farmer1, 2, 'dew_lotus');
  assert.equal(replant2.ok, true);
  const replantRow = rawDb.prepare('SELECT fertilized_count FROM tg_farm_plots WHERE user_id = 1 AND slot = 2').get();
  assert.equal(replantRow.fertilized_count, 0);

  // Fertilizer count 0 fails cleanly without mutating plot
  farm.setFertilizerCount(1, 0);
  const fEmpty = farm.fertilize(farmer1, 2);
  assert.equal(fEmpty.ok, false);
  assert.match(fEmpty.error, /肥料不足/);
  assert.equal(rawDb.prepare('SELECT fertilized_count FROM tg_farm_plots WHERE user_id = 1 AND slot = 2').get().fertilized_count, 0);

  // 5. Render views/farm-game.ejs and assert harvest-all button, seed picker modal, fert modal & CSP compliance
  const viewPath = path.join(__dirname, '..', 'views', 'farm-game.ejs');
  const html = await ejs.renderFile(viewPath, { nonce: 'farm-nonce-1' });
  assert.ok(html.includes('<style nonce="farm-nonce-1">'));
  assert.ok(html.includes('id="btnHarvestAll"'));
  assert.ok(html.includes('id="mainActBar"'));
  assert.ok(html.includes('id="seedPickerModal"'));
  assert.ok(html.includes('id="fertModal"'));
  assert.ok(html.includes('id="itemFertilizer"'));
  const jsSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'farm-game.js'), 'utf8');
  assert.ok(!/\bonerror=/.test(jsSrc), 'farm-game.js must not use inline onerror attributes');
});

test('farm daily plant limit: max 2 plantings per plot per day without exposing remaining count or consuming seed', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-farm-limit-'));
  const rawDb = new Database(path.join(dir, 'panel.db'));
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      telegram_id TEXT,
      trust_level INTEGER DEFAULT 0,
      is_blocked INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      freeze_reason TEXT,
      traffic_limit INTEGER DEFAULT 0,
      traffic_used INTEGER DEFAULT 0
    );
  `);
  rawDb.prepare(`INSERT INTO users (id, username, telegram_id, trust_level, traffic_limit) VALUES (1, 'farmer1', '3001', 2, 10737418240)`).run();

  const dbPath = require.resolve('../src/services/database');
  const farmPath = require.resolve('../src/services/farm');
  const prevDb = require.cache[dbPath];
  const prevFarm = require.cache[farmPath];

  delete require.cache[farmPath];
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: { getDb: () => rawDb, getSetting: () => '' },
  };
  const farm = require('../src/services/farm');
  const { today } = require('../src/utils/tgGame');

  t.after(async () => {
    delete require.cache[farmPath];
    if (prevFarm) require.cache[farmPath] = prevFarm;
    if (prevDb) require.cache[dbPath] = prevDb;
    else delete require.cache[dbPath];
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const farmer = { id: 1, trust_level: 2, is_blocked: 0, is_frozen: 0, traffic_limit: 10737418240 };
  assert.equal(farm.PLANT_DAILY_LIMIT_PER_PLOT, 2);
  assert.equal(farm.FERTILIZER_CAP, 100);
  farm.addSeeds(1, 'dew_lotus', 5);
  farm.addSeeds(1, 'lotus', 2);

  // State should not expose remaining plant count fields to the player
  const st0 = farm.getState(farmer);
  assert.equal('plantLeftToday' in st0, false);
  assert.equal('plantLeftToday' in st0.plots[0], false);

  // Slot 0: 1st planting succeeds
  assert.equal(farm.plant(farmer, 0, 'dew_lotus').ok, true);
  assert.equal(farm.plantCountToday(1, 0), 1);

  // Mature & harvest slot 0, then 2nd planting (different crop) succeeds
  rawDb.prepare('UPDATE tg_farm_plots SET planted_at = ? WHERE user_id = 1 AND slot = 0')
    .run(Date.now() - farm.CROPS.dew_lotus.hours * 3600 * 1000 - 1000);
  assert.equal(farm.harvest(farmer, 0).ok, true);
  assert.equal(farm.plant(farmer, 0, 'lotus').ok, true);
  assert.equal(farm.plantCountToday(1, 0), 2);

  // Mature & harvest slot 0 again, then 3rd planting today fails WITHOUT consuming seed
  rawDb.prepare('UPDATE tg_farm_plots SET planted_at = ? WHERE user_id = 1 AND slot = 0')
    .run(Date.now() - farm.CROPS.lotus.hours * 3600 * 1000 - 1000);
  assert.equal(farm.harvest(farmer, 0).ok, true);

  const dewBefore = farm.getSeedCount(1, 'dew_lotus');
  const lotusBefore = farm.getSeedCount(1, 'lotus');
  const p3 = farm.plant(farmer, 0, 'dew_lotus');
  assert.equal(p3.ok, false);
  assert.match(p3.error, /已经播种 2 次/);
  assert.equal(farm.getSeedCount(1, 'dew_lotus'), dewBefore);
  assert.equal(farm.getSeedCount(1, 'lotus'), lotusBefore);
  assert.equal(farm.plantCountToday(1, 0), 2);

  // Slot 1 is independent of slot 0
  assert.equal(farm.plant(farmer, 1, 'dew_lotus').ok, true);
  assert.equal(farm.plantCountToday(1, 1), 1);

  // Fertilizing does not reset today's planting count
  farm.setFertilizerCount(1, 1);
  assert.equal(farm.fertilize(farmer, 1).ok, true);
  assert.equal(farm.plantCountToday(1, 1), 1);

  // Next day resets slot 0 counter
  rawDb.prepare('UPDATE tg_farm_plant_counts SET day = ? WHERE user_id = 1 AND slot = 0 AND day = ?')
    .run('2000-01-01', today());
  assert.equal(farm.plantCountToday(1, 0), 0);
  assert.equal(farm.plant(farmer, 0, 'dew_lotus').ok, true);
  assert.equal(farm.plantCountToday(1, 0), 1);
});
