process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');

const GB = 1073741824;

test('TG bot native inline-keyboard shop flow works end-to-end without web URL buttons', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vless-tgshop-test-'));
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
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  `);

  const settings = { invite_code_price_gb: '100', invite_registration_enabled: 'true' };
  rawDb.prepare("INSERT INTO users (id, username, telegram_id, trust_level, traffic_limit) VALUES (2, 'alice', '222', 2, ?)").run(200 * GB);

  const dbPath = require.resolve('../src/services/database');
  const farmPath = require.resolve('../src/services/farm');
  const shopPath = require.resolve('../src/services/shop');
  const tgbotPath = require.resolve('../src/services/tgbot');
  const prev = [dbPath, farmPath, shopPath, tgbotPath].map((p) => [p, require.cache[p]]);

  for (const p of [farmPath, shopPath, tgbotPath]) delete require.cache[p];
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      getDb: () => rawDb,
      getSetting: (k) => settings[k] ?? null,
      setSetting: (k, v) => { settings[k] = String(v); },
      getInvitePriceGb: () => 100,
      getUserById: (id) => rawDb.prepare('SELECT * FROM users WHERE id = ?').get(id),
      getUserTraffic: () => ({ total_up: 0, total_down: 0, billed_total: 0 }),
      isTrafficExceeded: () => false,
      unfreezeUser: () => {},
      addAuditLog: () => {},
    },
  };

  t.after(async () => {
    for (const [p, m] of prev) {
      if (m) require.cache[p] = m;
      else delete require.cache[p];
    }
    rawDb.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const shop = require('../src/services/shop');
  const tgbot = require('../src/services/tgbot');
  shop.ensureTables();
  shop.createItem({
    id: 'muse-account',
    name: 'Muse.ai 账号',
    type: 'cdk',
    icon: '🎬',
    description: '已绑卡测试账号 <script>',
    priceGb: 50,
    dailyLimit: 1,
    totalLimit: 1,
    maxQty: 1,
    sortOrder: 40,
    enabled: true,
  });
  shop.importCdkCodes('muse-account', 'user@muse.ai pass<123>');

  const longId = 'ultra-long-custom-product-identifier-exceeding-telegram-64-byte-callback-limit';
  shop.createItem({
    id: longId,
    name: '超长ID商品',
    type: 'manual',
    priceGb: 1,
    stock: 2,
    maxQty: 2,
    sortOrder: 50,
    enabled: true,
  });

  const alice = rawDb.prepare('SELECT * FROM users WHERE id = 2').get();

  // 1. Shop list view has no web URL button and all callback_data <= 64 bytes
  const listView = tgbot._test.buildShopListView(alice);
  assert.ok(listView.text.includes('流量商品兑换'));
  assert.ok(listView.text.includes('SVIP 9折'));
  for (const row of listView.reply_markup.inline_keyboard) {
    for (const btn of row) {
      assert.equal(btn.url, undefined, 'Should not include any web URL button');
      if (btn.callback_data) {
        assert.ok(Buffer.byteLength(btn.callback_data, 'utf8') <= 64, `callback_data too long: ${btn.callback_data}`);
      }
    }
  }

  // 2. Long item ID encodes/resolves cleanly within 64 bytes
  const longRef = tgbot._test.encodeShopItemRef(longId);
  assert.ok(longRef.startsWith('h:'));
  assert.ok(Buffer.byteLength(`tg:shop:c:99:${longRef}`, 'utf8') <= 64);
  const longItemView = tgbot._test.buildShopItemView(alice, longRef);
  assert.ok(longItemView.text.includes('超长ID商品'));

  // 3. Item view shows presets for seed and single button for CDK, escapes HTML
  const seedView = tgbot._test.buildShopItemView(alice, 'seed-dew-lotus');
  assert.ok(seedView.reply_markup.inline_keyboard[0].some((b) => b.callback_data === 'tg:shop:c:5:seed-dew-lotus'));
  const museView = tgbot._test.buildShopItemView(alice, 'muse-account');
  assert.ok(museView.text.includes('&lt;script&gt;'));
  assert.equal(museView.reply_markup.inline_keyboard[0][0].callback_data, 'tg:shop:c:1:muse-account');

  // 4. Confirm view shows discount total (50 * 0.9 = 45 GB) and remaining estimate
  const confirmView = tgbot._test.buildShopConfirmView(alice, 'muse-account', 1);
  assert.ok(confirmView.text.includes('45 GB'));
  assert.equal(confirmView.reply_markup.inline_keyboard[0][0].callback_data, 'tg:shop:b:1:muse-account');

  // 5. Purchase CDK & render result view (HTML escaped inside <code>)
  const purchase = shop.purchaseItem(2, 'muse-account', 1, { ip: 'tg', ua: 'tgbot' });
  assert.equal(purchase.ok, true);
  const resView = tgbot._test.buildShopPurchaseResultView(purchase);
  assert.ok(resView.text.includes('<code>user@muse.ai pass&lt;123&gt;</code>'));
  assert.ok(resView.reply_markup.inline_keyboard.flat().every((b) => !b.url));

  // 6. Orders view shows compact summary + detail button (no long CDK crammed inline)
  const ordersView = tgbot._test.buildShopOrdersView(alice, 1);
  assert.ok(ordersView.text.includes('我的兑换记录'));
  assert.ok(!ordersView.text.includes('user@muse.ai pass&lt;123&gt;'));
  const detailBtn = ordersView.reply_markup.inline_keyboard.flat().find((b) => b.callback_data && b.callback_data.startsWith('tg:shop:d:'));
  assert.ok(detailBtn);
  assert.ok(Buffer.byteLength(detailBtn.callback_data, 'utf8') <= 64);

  // 6b. Single order detail view renders full CDK, strictly isolates users, and splits || into lines
  const detailView = tgbot._test.buildShopOrderDetailView(alice, purchase.order.id, 1);
  assert.ok(detailView.text.includes('订单详情'));
  assert.ok(detailView.text.includes('user@muse.ai pass&lt;123&gt;'));
  assert.equal(shop.getUserOrderById(999, purchase.order.id), null);

  assert.equal(tgbot._test.formatCdkText('邮箱: a@b.com || 密码: 123 || 备注: 已绑卡'), '邮箱: a@b.com\n密码: 123\n备注: 已绑卡');

  // 6c. Very long CDK (>2800 chars) emits full content via extraMessages without truncation
  const veryLongCdk = Array.from({ length: 120 }, (_, i) => `LINE-${i + 1}: account-detail-payload-1234567890`).join(' || ');
  shop.createItem({ id: 'long-cdk', name: '长文本卡密', type: 'cdk', priceGb: 0, enabled: true });
  shop.importCdkCodes('long-cdk', veryLongCdk);
  const longPurchase = shop.purchaseItem(2, 'long-cdk', 1, { ip: 'tg', ua: 'tgbot' });
  const longDetail = tgbot._test.buildShopOrderDetailView(alice, longPurchase.order.id, 1);
  assert.ok(Array.isArray(longDetail.extraMessages) && longDetail.extraMessages.length >= 2);
  const combinedExtra = longDetail.extraMessages.join('\n');
  assert.ok(combinedExtra.includes('LINE-1:'));
  assert.ok(combinedExtra.includes('LINE-120:'));

  // 7. Confirm no leftover url: .../shop links in tgbot.js
  const src = await fsp.readFile(tgbotPath, 'utf8');
  assert.ok(!src.includes('/shop`'));
});
