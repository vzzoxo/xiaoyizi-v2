'use strict';

// 10 地区 TLS 1.3 + HTTP/2 (h2) 候选池（经国内机器与海外双端实测通过，优先冷门高校/教育域名）
const SNI_POOLS = Object.freeze({
  US: Object.freeze([
    'www.stevens.edu', 'www.caltech.edu', 'www.cornell.edu', 'www.pomona.edu',
    'www.reed.edu', 'www.carleton.edu', 'www.macalester.edu', 'www.grinnell.edu',
    'www.clarkson.edu', 'www.swarthmore.edu',
  ]),
  JP: Object.freeze([
    'www.hokudai.ac.jp', 'www.nagoya-u.ac.jp', 'www.chuo-u.ac.jp', 'www.tsukuba.ac.jp',
    'www.kobe-u.ac.jp', 'www.kumamoto-u.ac.jp', 'www.uec.ac.jp', 'www.ritsumei.ac.jp',
    'www.meiji.ac.jp', 'www.sophia.ac.jp',
  ]),
  KR: Object.freeze([
    'www.naver.com', 'www.sktelecom.com', 'www.lguplus.com', 'www.korea.ac.kr',
    'www.yonsei.ac.kr', 'www.pusan.ac.kr', 'www.knu.ac.kr', 'www.cnu.ac.kr',
    'www.skku.edu', 'www.kookmin.ac.kr',
  ]),
  SG: Object.freeze([
    'www.nus.edu.sg', 'www.ntu.edu.sg', 'www.smu.edu.sg', 'www.suss.edu.sg',
    'www.nie.edu.sg', 'www.sp.edu.sg', 'www.tp.edu.sg', 'www.nyp.edu.sg',
    'www.rp.edu.sg', 'www.lasalle.edu.sg',
  ]),
  AU: Object.freeze([
    'www.unsw.edu.au', 'www.uwa.edu.au', 'www.qut.edu.au', 'www.curtin.edu.au',
    'www.deakin.edu.au', 'www.latrobe.edu.au', 'www.rmit.edu.au', 'www.adelaide.edu.au',
    'www.mq.edu.au', 'www.vu.edu.au',
  ]),
  CA: Object.freeze([
    'www.utoronto.ca', 'www.mcgill.ca', 'www.ubc.ca', 'www.uwaterloo.ca',
    'www.uvic.ca', 'www.sfu.ca', 'www.dal.ca', 'www.carleton.ca',
    'www.umanitoba.ca', 'www.queensu.ca',
  ]),
  HK: Object.freeze([
    'www.hku.hk', 'www.cuhk.edu.hk', 'www.cityu.edu.hk', 'www.ln.edu.hk',
    'www.hkmu.edu.hk', 'www.hsu.edu.hk', 'www.twc.edu.hk', 'www.chuhai.edu.hk',
    'www.sfu.edu.hk', 'www.hkapa.edu',
  ]),
  UK: Object.freeze([
    'www.aber.ac.uk', 'www.stir.ac.uk', 'www.hw.ac.uk', 'www.uea.ac.uk',
    'www.reading.ac.uk', 'www.lancaster.ac.uk', 'www.lboro.ac.uk', 'www.bath.ac.uk',
    'www.exeter.ac.uk', 'www.york.ac.uk',
  ]),
  FR: Object.freeze([
    'www.unistra.fr', 'www.univ-montp3.fr', 'www.polytechnique.edu', 'www.centralesupelec.fr',
    'www.em-lyon.com', 'www.edhec.edu', 'www.skema.edu', 'www.neoma-bs.fr',
    'www.tbs-education.fr', 'www.univ-paris1.fr',
  ]),
  SE: Object.freeze([
    'www.kth.se', 'www.uu.se', 'www.liu.se', 'www.bth.se',
    'www.hh.se', 'www.ju.se', 'www.hhs.se', 'www.hv.se',
    'www.miun.se', 'www.kmh.se',
  ]),
});

const SAFE_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

const REGION_MATCHERS = [
  ['JP', /🇯🇵|\b(JP|JPN|Japan)\b|日本|东京|大阪|Tokyo|Osaka/i],
  ['KR', /🇰🇷|\b(KR|KOR|Korea|South Korea)\b|韩国|首尔|Seoul/i],
  ['SG', /🇸🇬|\b(SG|SGP|Singapore)\b|新加坡/i],
  ['HK', /🇭🇰|\b(HK|HKG|Hong Kong)\b|香港/i],
  ['AU', /🇦🇺|\b(AU|AUS|Australia)\b|澳大利亚|澳洲|悉尼|墨尔本|Sydney|Melbourne/i],
  ['CA', /🇨🇦|\b(CA|CAN|Canada)\b|加拿大|多伦多|温哥华|Montreal|Toronto|Vancouver/i],
  ['UK', /🇬🇧|\b(GB|UK|GBR|United Kingdom|Britain|England)\b|英国|伦敦|London/i],
  ['FR', /🇫🇷|\b(FR|FRA|France)\b|法国|巴黎|Paris/i],
  ['SE', /🇸🇪|\b(SE|SWE|Sweden)\b|瑞典|斯德哥尔摩|Stockholm/i],
  ['US', /🇺🇸|\b(US|USA|United States|America)\b|美国|洛杉矶|西雅图|纽约|硅谷|芝加哥|弗吉尼亚|俄亥俄|Oregon|Virginia|Ohio|California|New York|Seattle|Los Angeles|Chicago|Dallas|Miami|San Jose/i],
];

function resolveRegionCode(geo, fallbackText = '') {
  const haystack = [
    geo?.country,
    geo?.emoji,
    geo?.cityCN,
    geo?.city,
    geo?.region,
    fallbackText,
  ].filter(Boolean).join(' ');

  for (const [code, re] of REGION_MATCHERS) {
    if (re.test(haystack)) return code;
  }
  return 'US';
}

function getPoolForRegion(regionCode) {
  return SNI_POOLS[regionCode] || SNI_POOLS.US;
}

function rankCandidatesByLeastUsed(regionCode, existingSnis = []) {
  const pool = [...getPoolForRegion(regionCode)];
  const counts = new Map();
  for (const raw of existingSnis) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) continue;
    counts.set(s, (counts.get(s) || 0) + 1);
  }
  // 同次数之间随机打散，避免新节点总是落在同一域名
  const decorated = pool.map((domain) => ({
    domain,
    count: counts.get(domain.toLowerCase()) || 0,
    rand: Math.random(),
  }));
  decorated.sort((a, b) => (a.count - b.count) || (a.rand - b.rand));
  return decorated.map((d) => d.domain);
}

function pickLeastUsedSni(regionCode, existingSnis = []) {
  return rankCandidatesByLeastUsed(regionCode, existingSnis)[0];
}

function collectExistingSnis(db, column = 'sni') {
  try {
    const nodes = typeof db?.getAllNodes === 'function' ? db.getAllNodes() : [];
    return nodes
      .map((n) => (column === 'hy2_sni' ? n?.hy2_sni : n?.sni))
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

/**
 * 在目标 VPS 上对最少使用的候选域名做轻量 TLS 1.3 + HTTP/2 延迟实测，
 * 优先选出实测连通且 TTFB 最低的域名；若探测不可用或全部失败则回退到最少使用候选。
 */
const DEFAULT_REALITY_SNI = 'www.bing.com';

async function selectSniForNode(ssh, geo, db, column = 'sni', nodeName = '') {
  const regionCode = resolveRegionCode(geo, nodeName);
  if (column === 'sni') {
    return { sni: DEFAULT_REALITY_SNI, regionCode, probed: false };
  }
  const existing = collectExistingSnis(db, column);
  const ranked = rankCandidatesByLeastUsed(regionCode, existing);
  const fallback = ranked[0];
  if (!ssh || typeof ssh.execCommand !== 'function') {
    return { sni: fallback, regionCode, probed: false };
  }

  // 仅实测前 5 个最少使用的候选域名，控制部署额外耗时在 ~3-5s 内
  const sample = ranked.filter((d) => SAFE_HOSTNAME_RE.test(d)).slice(0, 5);
  if (sample.length === 0) return { sni: fallback, regionCode, probed: false };

  const script = sample
    .map((d) => `t=$(curl -sS -o /dev/null --tlsv1.3 --http2 --connect-timeout 2 --max-time 3 -w '%{ssl_verify_result} %{time_starttransfer}' 'https://${d}/' 2>/dev/null || echo '1 99'); echo "${d} $t"`)
    .join('; ');

  try {
    const res = await ssh.execCommand(script, { execOptions: { timeout: 20000 } });
    const lines = String(res?.stdout || '').trim().split(/\r?\n/);
    let best = null;
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const [domain, verify, ttfbRaw] = parts;
      if (!SAFE_HOSTNAME_RE.test(domain) || !sample.includes(domain)) continue;
      if (verify !== '0') continue;
      const ttfb = parseFloat(ttfbRaw);
      if (!Number.isFinite(ttfb) || ttfb <= 0 || ttfb >= 10) continue;
      if (!best || ttfb < best.ttfb) best = { domain, ttfb };
    }
    if (best) {
      return { sni: best.domain, regionCode, probed: true, ttfb: best.ttfb };
    }
  } catch (_) {
    // 忽略探测异常，直接回退
  }
  return { sni: fallback, regionCode, probed: false };
}

module.exports = {
  DEFAULT_REALITY_SNI,
  SNI_POOLS,
  SAFE_HOSTNAME_RE,
  resolveRegionCode,
  getPoolForRegion,
  rankCandidatesByLeastUsed,
  pickLeastUsedSni,
  selectSniForNode,
};
