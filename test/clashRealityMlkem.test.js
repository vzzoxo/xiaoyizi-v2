const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vless = require('../src/utils/vless');

const realityNode = {
  id: 1,
  name: '🇭🇰 香港-Reality测试',
  host: '1.2.3.4',
  port: 443,
  uuid: '11111111-1111-1111-1111-111111111111',
  network: 'tcp',
  security: 'reality',
  sni: 'www.microsoft.com',
  reality_public_key: 'PUBKEY123',
  reality_short_id: 'abcd1234',
};

const wsTlsNode = {
  id: 2,
  name: '🇸🇬 新加坡-WS测试',
  host: '5.6.7.8',
  port: 443,
  uuid: '22222222-2222-2222-2222-222222222222',
  network: 'ws',
  security: 'tls',
  sni: 'sg.example.com',
  ws_path: '/ws',
  allow_insecure: 1,
};

test('generateClashSubForUser & generateClashAllSub include support-x25519mlkem768: true for Reality nodes', () => {
  const yaml1 = vless.generateClashSubForUser([realityNode]);
  const yaml2 = vless.generateClashAllSub([realityNode], []);
  assert.match(yaml1, /support-x25519mlkem768: true/);
  assert.match(yaml2, /support-x25519mlkem768: true/);
});

test('buildVlessLink includes encryption=none and sing-box output uses 1.13+ schema', () => {
  const uri = vless.buildVlessLink(realityNode);
  assert.match(uri, /encryption=none/);
  assert.match(uri, /security=reality/);

  const cfg = JSON.parse(vless.generateSingboxAllSub([realityNode, wsTlsNode], []));
  assert.equal(cfg.dns.servers[0].type, 'https');
  assert.equal(cfg.dns.servers[1].type, 'udp');
  assert.ok(cfg.inbounds.some(i => i.type === 'tun'));
  assert.equal(cfg.outbounds.some(o => o.type === 'block' || o.type === 'dns'), false);
  assert.equal(cfg.route.default_domain_resolver, 'dns-local');
  assert.ok(cfg.route.rules.some(r => r.action === 'hijack-dns' && r.protocol === 'dns'));
  assert.ok(cfg.route.rules.some(r => r.ip_is_private === true && r.outbound === 'direct'));
  assert.equal(cfg.route.rules.some(r => 'geoip' in r), false);

  const outReality = cfg.outbounds.find(o => o.tag === realityNode.name);
  assert.equal('network' in outReality, false);
  assert.equal(outReality.packet_encoding, 'xudp');

  const subSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'subscription.js'), 'utf8');
  assert.match(subSrc, /cd-sd-\$\{cfg\.route\}\.yaml/);
});
