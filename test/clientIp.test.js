const test = require('node:test');
const assert = require('node:assert/strict');
const { getClientIp, normalizeIp, parseIpAllowlist, isIpAllowed, isPrivateOrLoopback } = require('../src/utils/clientIp');

test('normalizeIp strips IPv4-mapped IPv6 prefix', () => {
  assert.equal(normalizeIp('::ffff:203.0.113.7'), '203.0.113.7');
});

test('parseIpAllowlist parses comma separated list', () => {
  const list = parseIpAllowlist(' 127.0.0.1, ::ffff:10.0.0.2 , 2001:db8::1 ');
  assert.deepEqual(list, ['127.0.0.1', '10.0.0.2', '2001:db8::1']);
});

test('isIpAllowed handles empty and explicit allowlist', () => {
  assert.equal(isIpAllowed('203.0.113.8', []), true);
  assert.equal(isIpAllowed('203.0.113.8', ['203.0.113.8']), true);
  assert.equal(isIpAllowed('203.0.113.8', ['198.51.100.9']), false);
});

test('getClientIp returns req.ip for express request', () => {
  const req = { ip: '198.51.100.7', headers: { 'x-forwarded-for': '203.0.113.9' } };
  assert.equal(getClientIp(req), '198.51.100.7');
});

test('getClientIp prefers Cloudflare client ip when cf headers are present', () => {
  const req = {
    ip: '172.69.176.158',
    headers: {
      'cf-connecting-ip': '203.0.113.77',
      'cf-ray': 'abcd-SJC',
      'x-forwarded-for': '172.69.176.158',
    },
  };
  assert.equal(getClientIp(req), '203.0.113.77');
});

test('getClientIp ignores cf-connecting-ip without Cloudflare signal on public direct connection', () => {
  const req = {
    connection: { remoteAddress: '198.51.100.20' },
    headers: { 'cf-connecting-ip': '203.0.113.9' },
  };
  assert.equal(getClientIp(req), '198.51.100.20');
});

test('getClientIp trusts forwarded headers only from local/private proxy hop', () => {
  const req = {
    connection: { remoteAddress: '127.0.0.1' },
    headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.2' },
  };
  assert.equal(getClientIp(req), '203.0.113.9');
});

test('getClientIp ignores spoofed forwarded headers on public direct connection', () => {
  const req = {
    connection: { remoteAddress: '198.51.100.20' },
    headers: { 'x-forwarded-for': '203.0.113.9' },
  };
  assert.equal(getClientIp(req), '198.51.100.20');
});

test('getClientIp ignores spoofed cf-connecting-ip + cf-ray from non-Cloudflare IP', () => {
  const reqExpress = {
    ip: '198.51.100.20',
    headers: {
      'cf-connecting-ip': '127.0.0.1',
      'cf-ray': 'fake-ray',
    },
  };
  assert.equal(getClientIp(reqExpress), '198.51.100.20');

  const reqRaw = {
    connection: { remoteAddress: '198.51.100.20' },
    headers: {
      'cf-connecting-ip': '127.0.0.1',
      'cf-ray': 'fake-ray',
    },
  };
  assert.equal(getClientIp(reqRaw), '198.51.100.20');
});

test('isPrivateOrLoopback blocks full fe80::/10 and hex IPv4-mapped private IPv6', () => {
  assert.equal(isPrivateOrLoopback('fe80::1'), true);
  assert.equal(isPrivateOrLoopback('fe81::1'), true);
  assert.equal(isPrivateOrLoopback('febf::1'), true);
  assert.equal(isPrivateOrLoopback('::ffff:7f00:1'), true);
  assert.equal(isPrivateOrLoopback('::ffff:a9fe:a9fe'), true);
  assert.equal(isPrivateOrLoopback('2001:db8::1'), false);
  assert.equal(isPrivateOrLoopback('8.8.8.8'), false);
});
