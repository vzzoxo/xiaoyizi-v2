process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const ejs = require('ejs');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');

const GB = 1073741824;

test('shop service supports unlimited seeds, invite code, CDK auto-delivery, manual orders, and strict atomic checks', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-shop-test-'));
  const rawDb = new Database(path.join(dir, 'panel.db'));
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      telegram_id TEXT,
      trust_level INTEGER DEFAULT 1,
      is_admin INTEGER DEFAULT 0,
      is_blocked INTEGER DEFAULT 0,
      is_frozen INTEGER DEFAULT 0,
      freeze_reason TEXT,
      traffic_limit INTEGER DEFAULT 0,
      traffic_used INTEGER DEFAULT 0
    );
    CREATE TABLE invite_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inviter_user_id INTEGER,
      code TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  const settings = { invite_code_price_gb: '100', invite_registration_enabled: 'true' };
  const billedMap = new Map([[1, 0], [2, 0], [3, 0], [4, 0]]);
  rawDb.prepare(`INSERT INTO users (id, username, trust_level, is_admin, traffic_limit) VALUES
    (1, 'admin', 3, 1, ?),
    (2, 'alice', 2, 0, ?),
    (3, 'bob', 1, 0, ?),
    (4, 'unlim', 1, 0, -1)
  `).run(200 * GB, 120 * GB, 1.5 * GB);

  const inviteRepo = require('../src/services/repos/inviteRepo');
  inviteRepo.init({
    getDb: () => rawDb,
    getSetting: (k) => settings[k] ?? null,
    getUserById: (id) => rawDb.prepare('SELECT * FROM users WHERE id = ?').get(id),
    getUserTraffic: (id) => ({ total_up: 0, total_down: 0, billed_total: billedMap.get(id) || 0 }),
  });

  const dbPath = require.resolve('../src/services/database');
  const farmPath = require.resolve('../src/services/farm');
  const shopPath = require.resolve('../src/services/shop');
  const prevDb = require.cache[dbPath];
  const prevFarm = require.cache[farmPath];
  const prevShop = require.cache[shopPath];

  delete require.cache[farmPath];
  delete require.cache[shopPath];
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      getDb: () => rawDb,
      getSetting: (k) => settings[k] ?? null,
      setSetting: (k, v) => { settings[k] = String(v); },
      getInvitePriceGb: () => inviteRepo.getInvitePriceGb(),
      getInviteGenerateStatusByUser: (uid, isAdm, now) => inviteRepo.getInviteGenerateStatusByUser(uid, isAdm, now),
      generateInviteCodeForUser: (uid, isAdm, now) => inviteRepo.generateInviteCodeForUser(uid, isAdm, now),
      getUserById: (id) => rawDb.prepare('SELECT * FROM users WHERE id = ?').get(id),
      getUserTraffic: (id) => ({ total_up: 0, total_down: 0, billed_total: billedMap.get(id) || 0 }),
      isTrafficExceeded: () => false,
      unfreezeUser: () => {},
      addAuditLog: () => {},
    },
  };

  t.after(async () => {
    if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
    if (prevFarm) require.cache[farmPath] = prevFarm; else delete require.cache[farmPath];
    if (prevShop) require.cache[shopPath] = prevShop; else delete require.cache[shopPath];
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const farm = require('../src/services/farm');
  const shop = require('../src/services/shop');
  shop.ensureTables();
  farm.ensureTables();

  // 1. Default 3 items exist with unlimited seeds (Alice is SVIP=2 -> 90% discount!)
  const alice = rawDb.prepare('SELECT * FROM users WHERE id = 2').get();
  const items = shop.getItemsForUser(alice);
  assert.equal(items.length, 3);
  const dewItem = items.find(i => i.id === 'seed-dew-lotus');
  const lotusItem = items.find(i => i.id === 'seed-lotus');
  assert.equal(dewItem.basePriceGb, 1);
  assert.equal(dewItem.priceGb, 0.9);
  assert.equal(dewItem.discountLabel, 'SVIP 9折');
  assert.equal(dewItem.dailyLimit, 0);
  assert.equal(lotusItem.basePriceGb, 2);
  assert.equal(lotusItem.priceGb, 1.8);
  assert.equal(lotusItem.dailyLimit, 0);

  // 2. Alice (SVIP 9折) buys 5 dew_lotus seeds (4.5 GB) and 3 lotus seeds (5.4 GB) with no daily limit
  const r1 = shop.purchaseItem(2, 'seed-dew-lotus', 5);
  assert.equal(r1.ok, true);
  assert.equal(farm.getSeedCount(2, 'dew_lotus'), 5);
  const r2 = shop.purchaseItem(2, 'seed-lotus', 3);
  assert.equal(r2.ok, true);
  assert.equal(farm.getSeedCount(2, 'lotus'), 3);
  assert.equal(rawDb.prepare('SELECT traffic_limit FROM users WHERE id = 2').get().traffic_limit, 120 * GB - Math.round(4.5 * GB) - Math.round(5.4 * GB));

  // 3. Bob (VIP=1, full price, 1.5 GB) can buy 1 dew_lotus (1 GB), cannot buy 1 lotus (2 GB)
  assert.equal(shop.purchaseItem(3, 'seed-dew-lotus', 1).ok, true);
  const bobFail = shop.purchaseItem(3, 'seed-lotus', 1);
  assert.equal(bobFail.ok, false);
  assert.equal(bobFail.reason, 'insufficient_traffic');

  // 4. Unlimited user cannot buy paid item
  const unlimFail = shop.purchaseItem(4, 'seed-dew-lotus', 1);
  assert.equal(unlimFail.ok, false);
  assert.equal(unlimFail.reason, 'infinite_unsupported');

  // 5. Invite code pool: starts empty (0 stock), generating 100 makes stock=100, buying 1 drops to 99 and inserts into invite_codes
  assert.equal(shop.getItemsForUser(alice).find(i => i.id === 'invite-code').availableStock, 0);
  const invEmpty = shop.purchaseItem(2, 'invite-code', 1);
  assert.equal(invEmpty.ok, false);
  assert.equal(invEmpty.reason, 'out_of_stock');

  const gen100 = shop.generateInviteCodes('invite-code', 100);
  assert.equal(gen100.ok, true);
  assert.equal(gen100.added, 100);
  assert.equal(gen100.available, 100);
  assert.equal(shop.getItemsForUser(alice).find(i => i.id === 'invite-code').availableStock, 100);

  const inv1 = shop.purchaseItem(2, 'invite-code', 1);
  assert.equal(inv1.ok, true);
  assert.ok(inv1.order.payload.code);
  assert.equal(inv1.order.totalPriceGb, 90); // SVIP 9折 on 100G
  assert.equal(shop.getItemsForUser(alice).find(i => i.id === 'invite-code').availableStock, 99);
  const invRow = rawDb.prepare('SELECT * FROM invite_codes WHERE code = ?').get(inv1.order.payload.code);
  assert.ok(invRow);
  assert.equal(invRow.inviter_user_id, 2);
  assert.equal(rawDb.prepare('SELECT traffic_limit FROM users WHERE id = 2').get().traffic_limit, 120 * GB - Math.round(4.5 * GB) - Math.round(5.4 * GB) - 90 * GB);
  const inv2 = shop.purchaseItem(2, 'invite-code', 1);
  assert.equal(inv2.ok, false);
  assert.equal(inv2.reason, 'daily_limit');

  // Admin (SSVIP=3, 8折) MUST also pay traffic for invite codes (80 GB x 2 = 160 GB), consuming from pool stock (99 -> 97)
  const admInv1 = shop.purchaseItem(1, 'invite-code', 1);
  const admInv2 = shop.purchaseItem(1, 'invite-code', 1);
  assert.equal(admInv1.ok, true);
  assert.equal(admInv2.ok, true);
  assert.equal(admInv1.order.totalPriceGb, 80); // SSVIP 8折 on 100G
  assert.equal(rawDb.prepare('SELECT traffic_limit FROM users WHERE id = 1').get().traffic_limit, 40 * GB);
  assert.equal(shop.getItemsForUser(alice).find(i => i.id === 'invite-code').availableStock, 97);
  // Restore admin traffic for subsequent tests
  rawDb.prepare('UPDATE users SET traffic_limit = ? WHERE id = 1').run(10 * GB);

  // Admin can create a custom invite_code item with custom price and initialCount
  const customInv = shop.createItem({
    id: 'invite-vip-30d',
    name: '30天邀请码',
    type: 'invite_code',
    priceGb: 50,
    dailyLimit: 0,
    initialCount: 10,
    ttlDays: 30,
  });
  assert.equal(customInv.ok, true);
  assert.equal(customInv.generated, 10);
  const customView = shop.getItemsForUser(alice).find(i => i.id === 'invite-vip-30d');
  assert.equal(customView.basePriceGb, 50);
  assert.equal(customView.priceGb, 45); // SVIP 9折 on 50G
  assert.equal(customView.availableStock, 10);

  // deleteItem removes item and unused pool entries while preserving historical orders
  const delCustom = shop.deleteItem('invite-vip-30d');
  assert.equal(delCustom.ok, true);
  assert.equal(shop.getItemsForUser(alice).find(i => i.id === 'invite-vip-30d'), undefined);
  assert.equal(rawDb.prepare("SELECT COUNT(*) AS c FROM shop_cdk_pool WHERE item_id = 'invite-vip-30d'").get().c, 0);
  const delMissing = shop.deleteItem('invite-vip-30d');
  assert.equal(delMissing.ok, false);

  // Deleting a default item must NOT resurrect after calling ensureTables / listAllItemsAdmin
  const delDefault = shop.deleteItem('invite-code');
  assert.equal(delDefault.ok, true);
  shop.ensureTables();
  assert.equal(shop.listAllItemsAdmin().find(i => i.id === 'invite-code'), undefined);

  // 6. Future virtual CDK item + batch import + auto-delivery
  const createdCdk = shop.createItem({
    id: 'cf-card-1',
    name: 'CF 绑卡账号',
    category: 'virtual',
    type: 'cdk',
    priceGb: 5,
    dailyLimit: 0,
    maxQty: 1,
  });
  assert.equal(createdCdk.ok, true);
  const imp = shop.importCdkCodes('cf-card-1', 'CF-AAA-111\nCF-BBB-222\nCF-AAA-111');
  assert.equal(imp.ok, true);
  assert.equal(imp.added, 2);
  assert.equal(imp.available, 2);

  const buyCdk = shop.purchaseItem(2, 'cf-card-1', 1);
  assert.equal(buyCdk.ok, true);
  assert.deepEqual(buyCdk.order.payload.codes, ['CF-AAA-111']);
  assert.equal(buyCdk.order.totalPriceGb, 4.5); // SVIP 9折 on 5G
  const aliceAfterCdk = rawDb.prepare('SELECT traffic_limit FROM users WHERE id = 2').get().traffic_limit;
  assert.equal(aliceAfterCdk, 120 * GB - Math.round(4.5 * GB) - Math.round(5.4 * GB) - 90 * GB - Math.round(4.5 * GB));
  // Lower Alice to 4 GB remaining -> cannot buy second CDK (4.5 GB)
  rawDb.prepare('UPDATE users SET traffic_limit = ? WHERE id = 2').run(4 * GB);
  assert.equal(shop.purchaseItem(2, 'cf-card-1', 1).reason, 'insufficient_traffic');

  // 7. Manual fulfillment virtual item
  const createdManual = shop.createItem({
    id: 'drive-8g',
    name: '8GB 离线云盘',
    category: 'virtual',
    type: 'manual',
    priceGb: 2,
    stock: 1,
    dailyLimit: 0,
    maxQty: 1,
  });
  assert.equal(createdManual.ok, true);
  const buyManual = shop.purchaseItem(2, 'drive-8g', 1);
  assert.equal(buyManual.ok, true);
  assert.equal(buyManual.order.status, 'pending');
  assert.equal(shop.purchaseItem(1, 'drive-8g', 1).reason, 'out_of_stock');

  const ful = shop.fulfillOrder(buyManual.order.id, 'pan.example.com/s/1234', '已开通');
  assert.equal(ful.ok, true);
  const aliceOrders = shop.listUserOrders(2, 1, 10);
  const bobOrders = shop.listUserOrders(3, 1, 10);
  assert.equal(aliceOrders.total, 5);
  assert.equal(bobOrders.total, 1); // strict user isolation
  assert.equal(aliceOrders.rows.find(o => o.id === buyManual.order.id).payload.delivery, 'pan.example.com/s/1234');

  // Verify invite code order status enrichment: active -> used (with full username) -> expired
  const aliceInvOrderBefore = aliceOrders.rows.find(o => o.itemType === 'invite_code');
  assert.equal(aliceInvOrderBefore.inviteStatus, 'active');
  rawDb.prepare("UPDATE invite_codes SET used_at = datetime('now'), used_by_user_id = 3 WHERE code = ?").run(aliceInvOrderBefore.payload.code);
  const aliceInvOrderUsed = shop.listUserOrders(2, 1, 10).rows.find(o => o.id === aliceInvOrderBefore.id);
  assert.equal(aliceInvOrderUsed.inviteStatus, 'used');
  assert.equal(aliceInvOrderUsed.inviteUsedByUsername, 'bob');

  const admInvOrder = shop.listUserOrders(1, 1, 10).rows.find(o => o.itemType === 'invite_code');
  rawDb.prepare("UPDATE invite_codes SET expires_at = '2020-01-01 00:00:00' WHERE code = ?").run(admInvOrder.payload.code);
  const admInvOrderExp = shop.listUserOrders(1, 1, 10).rows.find(o => o.id === admInvOrder.id);
  assert.equal(admInvOrderExp.inviteStatus, 'expired');

  // 8. Smoke render views/shop.ejs
  const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'shop.ejs'), {
    title: '商品兑换',
    user: { id: 2, username: 'alice', is_admin: 0, trust_level: 2 },
    userGroup: { level: 2, name: 'SVIP', badge: '👑' },
    userGroupLabel: '👑 SVIP',
    formatBytes: (n) => `${n} B`,
    formatDateTimeInTimeZone: () => '',
    items: shop.getItemsForUser(alice),
    remainingBytes: 2 * GB,
    isInfinite: false,
    seedBag: farm.getSeedBag(2),
    orderCount: 5,
    inviteEnabled: true,
    activeInviteCodes: [],
    usedInviteCount: 0,
    invitePriceGb: 100,
    nextInviteGenerateAt: null,
    inviteBlockReason: '',
    csrfToken: 'csrf-1',
    nonce: 'nonce-1',
  });
  assert.ok(html.includes('href="/shop" class="active"'));
  assert.ok(html.includes('id="shop-items-grid"'));
  assert.ok(!html.includes('商品管理'));
  assert.ok(!html.includes('id="shop-invite-section"'));

  // 9. Strict validation, diff summary, stock coercion, and pool forcing
  assert.equal(shop.updateItem('drive-8g', { priceGb: '' }).ok, false);
  assert.equal(shop.updateItem('drive-8g', { priceGb: -5 }).ok, false);
  assert.equal(shop.updateItem('drive-8g', { stock: 'abc' }).ok, false);
  assert.equal(shop.updateItem('drive-8g', { maxQty: 0 }).ok, false);
  const stockReset = shop.updateItem('drive-8g', { stock: '' });
  assert.equal(stockReset.ok, true);
  assert.equal(rawDb.prepare("SELECT stock FROM shop_items WHERE id = 'drive-8g'").get().stock, -1);
  assert.ok(stockReset.changes.some(c => c.includes('库存')));

  // CDK item ignores stock override and stays -1
  const cdkUpd = shop.updateItem('cf-card-1', { stock: 99, priceGb: 6.25 });
  assert.equal(cdkUpd.ok, true);
  assert.equal(rawDb.prepare("SELECT stock, price_gb FROM shop_items WHERE id = 'cf-card-1'").get().stock, -1);
  assert.equal(rawDb.prepare("SELECT price_gb FROM shop_items WHERE id = 'cf-card-1'").get().price_gb, 6.25);
  assert.ok(cdkUpd.changes.some(c => c.includes('价格 5->6.25 GB')));

  // Fulfill cannot overwrite an already delivered order
  const reFul = shop.fulfillOrder(buyManual.order.id, 'hacked-overwrite', 'bad');
  assert.equal(reFul.ok, false);
  assert.equal(
    JSON.parse(rawDb.prepare('SELECT payload_json FROM shop_orders WHERE id = ?').get(buyManual.order.id).payload_json).delivery,
    'pan.example.com/s/1234'
  );

  // Admin order search by username, orderNo, itemName
  const byUser = shop.listOrdersAdmin(1, 20, '', 'bob');
  assert.equal(byUser.total, 1);
  assert.equal(byUser.rows[0].username, 'bob');
  const byItem = shop.listOrdersAdmin(1, 20, '', '云盘');
  assert.equal(byItem.total, 1);
  assert.equal(byItem.rows[0].itemId, 'drive-8g');

  // Pool listing and deleting only unused codes
  const availPool = shop.listPoolCodes('cf-card-1', 1, 20, 'available');
  assert.equal(availPool.ok, true);
  assert.equal(availPool.total, 1);
  assert.equal(availPool.rows[0].code, 'CF-BBB-222');
  const claimedPool = shop.listPoolCodes('cf-card-1', 1, 20, 'claimed');
  assert.equal(claimedPool.total, 1);
  assert.equal(shop.deletePoolCode('cf-card-1', claimedPool.rows[0].id).ok, false);
  const delAvail = shop.deletePoolCode('cf-card-1', availPool.rows[0].id);
  assert.equal(delAvail.ok, true);
  assert.equal(delAvail.available, 0);

  // Two-way live invite price sync + invite_registration_enabled disabled guard + multi-code invite order
  const liveInv = shop.createItem({
    id: 'invite-live-test',
    name: '动态价邀请码',
    type: 'invite_code',
    priceGb: 10,
    maxQty: 2,
    dailyLimit: 0,
    initialCount: 4,
    config: { usesLiveInvitePrice: true, ttlDays: 7 },
  });
  assert.equal(liveInv.ok, true);
  const synced = shop.syncLiveInvitePrice(1.5);
  assert.equal(synced.ok, true);
  assert.equal(synced.updated, 1);
  assert.equal(shop.listAllItemsAdmin().find(i => i.id === 'invite-live-test').priceGb, 1.5);

  settings.invite_registration_enabled = 'false';
  const aliceFresh = rawDb.prepare('SELECT * FROM users WHERE id = 2').get();
  const blockedView = shop.getItemsForUser(aliceFresh).find(i => i.id === 'invite-live-test');
  assert.equal(blockedView.canBuy, false);
  assert.equal(blockedView.blockReason, 'invite_disabled');
  const blockedBuy = shop.purchaseItem(2, 'invite-live-test', 1);
  assert.equal(blockedBuy.ok, false);
  assert.equal(blockedBuy.reason, 'invite_disabled');

  settings.invite_registration_enabled = 'true';
  // Restore Alice's traffic before buying 2 invite codes (2 * 1.5 * 0.9 = 2.7 GB)
  rawDb.prepare('UPDATE users SET traffic_limit = ? WHERE id = 2').run(10 * GB);
  const multiBuy = shop.purchaseItem(2, 'invite-live-test', 2);
  assert.equal(multiBuy.ok, true);
  assert.equal(multiBuy.order.payload.codes.length, 2);
  const [mc1, mc2] = multiBuy.order.payload.codes;
  rawDb.prepare("UPDATE invite_codes SET used_at = datetime('now'), used_by_user_id = 3 WHERE code = ?").run(mc2);
  const multiOrder = shop.listUserOrders(2, 1, 20).rows.find(o => o.id === multiBuy.order.id);
  assert.equal(multiOrder.inviteCodes.length, 2);
  assert.equal(multiOrder.inviteCodes.find(c => c.code === mc1).status, 'active');
  assert.equal(multiOrder.inviteCodes.find(c => c.code === mc2).status, 'used');
  assert.equal(multiOrder.inviteCodes.find(c => c.code === mc2).usedByUsername, 'bob');

  // Pending order warning on deleteItem + summary excludes refunded orders
  const pendItem = shop.createItem({ id: 'manual-pend', name: '待发货测试', type: 'manual', priceGb: 0, stock: 2 });
  assert.equal(pendItem.ok, true);
  const pendBuy = shop.purchaseItem(3, 'manual-pend', 1);
  assert.equal(pendBuy.ok, true);
  const adminItemView = shop.listAllItemsAdmin().find(i => i.id === 'manual-pend');
  assert.equal(adminItemView.pendingCount, 1);
  assert.equal(adminItemView.soldCount, 1);

  const sumBeforeRefund = shop.getShopSummary();
  rawDb.prepare("UPDATE shop_orders SET status = 'refunded' WHERE id = ?").run(multiBuy.order.id);
  const summary = shop.getShopSummary();
  assert.equal(summary.todayOrders, sumBeforeRefund.todayOrders - 1);
  assert.equal(summary.todaySpentGb, Math.round((sumBeforeRefund.todaySpentGb - multiBuy.order.totalPriceGb) * 100) / 100);
  assert.equal(summary.pendingOrders, 1);
  assert.equal(summary.totalItemCount, shop.listAllItemsAdmin().length);
  assert.equal(shop.deleteItem('manual-pend').pendingOrders, 1);

  // Smoke render views/partials/admin-shop.ejs
  const adminShopHtml = await ejs.renderFile(path.join(__dirname, '..', 'views', 'partials', 'admin-shop.ejs'), {});
  assert.ok(adminShopHtml.includes('id="ashop-cdk-modal"'));
  assert.ok(adminShopHtml.includes('id="ashop-fulfill-modal"'));
  assert.ok(adminShopHtml.includes('id="ashop-order-detail-modal"'));
  assert.ok(adminShopHtml.includes('id="ashop-pool-modal"'));
  assert.ok(adminShopHtml.includes('id="ashop-orders-pager"'));
  assert.ok(adminShopHtml.includes('step="0.01"'));
});
