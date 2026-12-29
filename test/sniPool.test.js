const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SNI_POOLS,
  SAFE_HOSTNAME_RE,
  resolveRegionCode,
  pickLeastUsedSni,
  selectSniForNode,
} = require('../src/utils/sniPool');

test('sniPool provides 10 unique safe non-default domains for all 9 regions', () => {
  const expectedRegions = ['US', 'JP', 'KR', 'SG', 'AU', 'CA', 'HK', 'UK', 'FR'];
  const banned = new Set(['www.microsoft.com', 'www.apple.com', 'www.cloudflare.com', 'www.amazon.com', 'www.google.com', 'bing.com']);

  for (const r of expectedRegions) {
    const pool = SNI_POOLS[r];
    assert.ok(Array.isArray(pool), `Missing pool for ${r}`);
    assert.equal(pool.length, 10, `Region ${r} must have 10 domains`);
    assert.equal(new Set(pool).size, 10, `Region ${r} has duplicate domains`);
    for (const d of pool) {
      assert.match(d, SAFE_HOSTNAME_RE, `Unsafe domain ${d}`);
      assert.equal(banned.has(d), false, `Overused default ${d} must not be in pool`);
    }
  }
});

test('resolveRegionCode maps country, emoji, city, and falls back to US', () => {
  assert.equal(resolveRegionCode({ country: 'Japan', city: 'Tokyo', emoji: '🇯🇵' }), 'JP');
  assert.equal(resolveRegionCode({ country: 'South Korea', city: 'Seoul' }), 'KR');
  assert.equal(resolveRegionCode({ country: 'Singapore' }), 'SG');
  assert.equal(resolveRegionCode({ country: 'Australia', cityCN: '悉尼' }), 'AU');
  assert.equal(resolveRegionCode({ country: 'Canada', city: 'Toronto' }), 'CA');
  assert.equal(resolveRegionCode({ country: 'Hong Kong' }), 'HK');
  assert.equal(resolveRegionCode({ country: 'United Kingdom' }), 'UK');
  assert.equal(resolveRegionCode({ country: 'France' }), 'FR');
  assert.equal(resolveRegionCode({ country: 'Sweden', cityCN: '斯德哥尔摩', emoji: '🇸🇪' }), 'SE');
  assert.equal(resolveRegionCode({ country: 'Unknown' }), 'US');
});

test('pickLeastUsedSni avoids heavily used domains in the same region', () => {
  const jpPool = SNI_POOLS.JP;
  const used = [...jpPool.slice(0, 9), ...jpPool.slice(0, 9)];
  assert.equal(pickLeastUsedSni('JP', used), jpPool[9]);
});

test('selectSniForNode picks fastest verified probe result and falls back cleanly', async () => {
  const fakeSsh = {
    async execCommand(cmd) {
      const matches = [...cmd.matchAll(/echo "([^"]+) \$t"/g)].map((m) => m[1]);
      const lines = matches.map((d, idx) => (idx === 2 ? `${d} 0 0.012` : `${d} 0 0.085`));
      return { stdout: lines.join('\n') };
    },
  };
  const choice = await selectSniForNode(fakeSsh, { country: 'Japan' }, { getAllNodes: () => [] }, 'sni');
  assert.equal(choice.regionCode, 'JP');
  assert.equal(choice.sni, 'www.bing.com');

  const hy2Choice = await selectSniForNode(fakeSsh, { country: 'Japan' }, { getAllNodes: () => [] }, 'hy2_sni');
  assert.equal(hy2Choice.regionCode, 'JP');
  assert.equal(hy2Choice.probed, true);
  assert.ok(SNI_POOLS.JP.includes(hy2Choice.sni));

  const failSsh = { async execCommand() { throw new Error('ssh fail'); } };
  const fb = await selectSniForNode(failSsh, { country: 'Singapore' }, { getAllNodes: () => [] }, 'hy2_sni');
  assert.equal(fb.regionCode, 'SG');
  assert.equal(fb.probed, false);
  assert.ok(SNI_POOLS.SG.includes(fb.sni));
});
