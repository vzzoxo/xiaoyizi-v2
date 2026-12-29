const net = require('net');

// Official Cloudflare IPv4/IPv6 ranges (https://www.cloudflare.com/ips/)
const CLOUDFLARE_V4_CIDRS = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
  '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
  '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];
const CLOUDFLARE_V6_CIDRS = [
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
  '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];
const cloudflareBlockList = new net.BlockList();
for (const cidr of CLOUDFLARE_V4_CIDRS) {
  const [addr, prefix] = cidr.split('/');
  cloudflareBlockList.addSubnet(addr, Number(prefix), 'ipv4');
}
for (const cidr of CLOUDFLARE_V6_CIDRS) {
  const [addr, prefix] = cidr.split('/');
  cloudflareBlockList.addSubnet(addr, Number(prefix), 'ipv6');
}

function isCloudflareIp(ip) {
  const normalized = normalizeIp(ip);
  const ver = net.isIP(normalized);
  if (ver === 4) return cloudflareBlockList.check(normalized, 'ipv4');
  if (ver === 6) return cloudflareBlockList.check(normalized, 'ipv6');
  return false;
}

function normalizeIp(ip) {
  let raw = String(ip || '').trim();
  if (!raw) return '';

  // [IPv6]:port -> IPv6
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end > 1) raw = raw.slice(1, end);
  }

  // 去掉 IPv6 zone id（fe80::1%eth0）
  const zoneIdx = raw.indexOf('%');
  if (zoneIdx > 0) raw = raw.slice(0, zoneIdx);

  // 203.0.113.7:54321 -> 203.0.113.7
  const ipv4Port = raw.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (ipv4Port) raw = ipv4Port[1];

  const mappedV4 = raw.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mappedV4) return mappedV4[1];
  const mappedHex = raw.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return raw;
}

function getFirstHeaderIp(headerValue) {
  if (!headerValue) return '';
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const first = String(raw).split(',')[0].trim();
  const normalized = normalizeIp(first);
  return net.isIP(normalized) ? normalized : '';
}

const privateBlockList = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  privateBlockList.addSubnet(addr, prefix, 'ipv4');
}
for (const [addr, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]) {
  privateBlockList.addSubnet(addr, prefix, 'ipv6');
}

function isPrivateOrLoopback(ip) {
  const normalized = normalizeIp(ip).toLowerCase();
  if (!normalized) return false;
  const ver = net.isIP(normalized);
  if (ver === 4) return privateBlockList.check(normalized, 'ipv4');
  if (ver === 6) return privateBlockList.check(normalized, 'ipv6');
  return false;
}

function getForwardedIp(req) {
  const headers = req?.headers || {};
  return (
    getFirstHeaderIp(headers['cf-connecting-ip']) ||
    getFirstHeaderIp(headers['x-real-ip']) ||
    getFirstHeaderIp(headers['x-forwarded-for']) ||
    ''
  );
}

function getCloudflareClientIp(req, peerIp = '') {
  const headers = req?.headers || {};
  const cfIp = getFirstHeaderIp(headers['cf-connecting-ip']);
  if (!cfIp) return '';
  // 仅在存在 Cloudflare 特征头且来源属于 Cloudflare IP 段（或显式启用 TRUST_CLOUDFLARE_HEADERS）时采用
  const hasCfSignal = Boolean(headers['cf-ray'] || headers['cf-worker'] || headers['cf-visitor']);
  if (!hasCfSignal) return '';
  const explicitTrust = String(process.env.TRUST_CLOUDFLARE_HEADERS || '').toLowerCase() === 'true';
  if (explicitTrust || (peerIp && isCloudflareIp(peerIp))) return cfIp;
  return '';
}

function getClientIp(req) {
  const remote = normalizeIp(req?.connection?.remoteAddress || req?.socket?.remoteAddress || '');
  const forwarded = getForwardedIp(req);

  // Express 场景：req.ip 已按 trust proxy 规则处理；仅当其为 Cloudflare 节点（或显式信任）时采用 CF-Connecting-IP
  const trustedExpressIp = normalizeIp(req?.ip || '');
  if (trustedExpressIp) {
    const cfClientIp = getCloudflareClientIp(req, trustedExpressIp);
    if (cfClientIp && cfClientIp !== trustedExpressIp) return cfClientIp;
    return trustedExpressIp;
  }

  // 原生 HTTP/WebSocket Upgrade 场景：仅当直连来源为 Cloudflare 节点（或显式信任）时采用 CF-Connecting-IP
  const cfClientIp = getCloudflareClientIp(req, remote);
  if (cfClientIp && (remote ? !isPrivateOrLoopback(remote) : false)) return cfClientIp;

  // 仅在本地/内网反代转发时采用转发头，避免公网直连伪造
  if (forwarded && isPrivateOrLoopback(remote)) return forwarded;
  return remote || forwarded || '';
}

function parseIpAllowlist(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map(v => normalizeIp(v))
    .filter(Boolean);
}

function isIpAllowed(ip, allowlist) {
  const normalized = normalizeIp(ip);
  if (!normalized) return false;
  if (!Array.isArray(allowlist) || allowlist.length === 0) return true;
  return allowlist.includes(normalized);
}

module.exports = {
  getClientIp,
  normalizeIp,
  parseIpAllowlist,
  isIpAllowed,
  isPrivateOrLoopback,
  isCloudflareIp,
};
