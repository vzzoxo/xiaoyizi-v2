// 地区 emoji 映射（统一数据源，供 deploy.js / tgbot.js 共用）
const REGION_EMOJI = {
  'singapore': '🇸🇬', '新加坡': '🇸🇬',
  'tokyo': '🇯🇵', 'japan': '🇯🇵', 'osaka': '🇯🇵', 'chiyoda': '🇯🇵', '东京': '🇯🇵', '大阪': '🇯🇵', '千代田': '🇯🇵', '日本': '🇯🇵',
  'seoul': '🇰🇷', 'korea': '🇰🇷', '首尔': '🇰🇷', '韩国': '🇰🇷',
  'hong kong': '🇭🇰', 'hongkong': '🇭🇰', '香港': '🇭🇰',
  'taiwan': '🇹🇼', 'taipei': '🇹🇼', '台湾': '🇹🇼', '台北': '🇹🇼',
  'mumbai': '🇮🇳', 'india': '🇮🇳', '孟买': '🇮🇳', '印度': '🇮🇳',
  'sydney': '🇦🇺', 'australia': '🇦🇺', '悉尼': '🇦🇺', '澳大利亚': '🇦🇺',
  'london': '🇬🇧', 'uk': '🇬🇧', 'united kingdom': '🇬🇧', '伦敦': '🇬🇧', '英国': '🇬🇧',
  'frankfurt': '🇩🇪', 'germany': '🇩🇪', '法兰克福': '🇩🇪', '德国': '🇩🇪',
  'paris': '🇫🇷', 'france': '🇫🇷', '巴黎': '🇫🇷', '法国': '🇫🇷',
  'amsterdam': '🇳🇱', 'netherlands': '🇳🇱', '阿姆斯特丹': '🇳🇱', '荷兰': '🇳🇱',
  'virginia': '🇺🇸', 'ohio': '🇺🇸', 'oregon': '🇺🇸', 'california': '🇺🇸', 'portland': '🇺🇸', 'minkler': '🇺🇸', 'ashburn': '🇺🇸', 'san jose': '🇺🇸', 'santa clara': '🇺🇸',
  'los angeles': '🇺🇸', '洛杉矶': '🇺🇸',
  'us': '🇺🇸', 'united states': '🇺🇸', 'america': '🇺🇸', '美国': '🇺🇸', '弗吉尼亚': '🇺🇸', '俄亥俄': '🇺🇸', '俄勒冈': '🇺🇸', '波特兰': '🇺🇸', '明克勒': '🇺🇸', '阿什本': '🇺🇸', '圣何塞': '🇺🇸', '圣克拉拉': '🇺🇸',
  'vietnam': '🇻🇳', 'hanoi': '🇻🇳', 'ho chi minh': '🇻🇳', 'ho chi minh city': '🇻🇳', 'da nang': '🇻🇳', '越南': '🇻🇳', '河内': '🇻🇳', '胡志明': '🇻🇳', '岘港': '🇻🇳',
  'canada': '🇨🇦', 'toronto': '🇨🇦', '加拿大': '🇨🇦', '多伦多': '🇨🇦',
  'brazil': '🇧🇷', 'são paulo': '🇧🇷', 'sao paulo': '🇧🇷', '巴西': '🇧🇷', '圣保罗': '🇧🇷',
  'jakarta': '🇮🇩', 'indonesia': '🇮🇩', '雅加达': '🇮🇩', '印尼': '🇮🇩', '印度尼西亚': '🇮🇩',
  'bangkok': '🇹🇭', 'thailand': '🇹🇭', '曼谷': '🇹🇭', '泰国': '🇹🇭',
  'kuala lumpur': '🇲🇾', 'malaysia': '🇲🇾', '吉隆坡': '🇲🇾', '马来西亚': '🇲🇾',
  'manila': '🇵🇭', 'philippines': '🇵🇭', '马尼拉': '🇵🇭', '菲律宾': '🇵🇭',
  'dubai': '🇦🇪', '迪拜': '🇦🇪',
  'bahrain': '🇧🇭', '巴林': '🇧🇭',
  'stockholm': '🇸🇪', 'sweden': '🇸🇪', '斯德哥尔摩': '🇸🇪', '瑞典': '🇸🇪',
  'dublin': '🇮🇪', 'ireland': '🇮🇪', '都柏林': '🇮🇪', '爱尔兰': '🇮🇪',
  'milan': '🇮🇹', 'italy': '🇮🇹', '米兰': '🇮🇹', '意大利': '🇮🇹',
  'zurich': '🇨🇭', 'switzerland': '🇨🇭', '苏黎世': '🇨🇭', '瑞士': '🇨🇭',
  'warsaw': '🇵🇱', 'poland': '🇵🇱', '华沙': '🇵🇱', '波兰': '🇵🇱',
  'cape town': '🇿🇦', 'south africa': '🇿🇦', '开普敦': '🇿🇦', '南非': '🇿🇦',
};

const CITY_CN = {
  'singapore': '新加坡', 'tokyo': '东京', 'osaka': '大阪', 'chiyoda': '千代田', 'chiyoda city': '千代田',
  'seoul': '首尔', 'hong kong': '香港', 'hongkong': '香港',
  'taipei': '台北', 'mumbai': '孟买', 'sydney': '悉尼',
  'london': '伦敦', 'frankfurt': '法兰克福', 'paris': '巴黎',
  'amsterdam': '阿姆斯特丹', 'virginia': '弗吉尼亚', 'ohio': '俄亥俄',
  'oregon': '俄勒冈', 'california': '加利福尼亚', 'los angeles': '洛杉矶', 'portland': '波特兰', 'minkler': '明克勒', 'ashburn': '阿什本', 'san jose': '圣何塞', 'santa clara': '圣克拉拉', 'são paulo': '圣保罗',
  'toronto': '多伦多', 'jakarta': '雅加达', 'bangkok': '曼谷',
  'kuala lumpur': '吉隆坡', 'manila': '马尼拉',
  'dubai': '迪拜', 'stockholm': '斯德哥尔摩', 'dublin': '都柏林',
  'milan': '米兰', 'zurich': '苏黎世', 'warsaw': '华沙',
  'cape town': '开普敦', 'bahrain': '巴林',
  'hanoi': '河内', 'ho chi minh': '胡志明', 'ho chi minh city': '胡志明', 'da nang': '岘港',
};

function getRegionEmoji(text) {
  const key = String(text || '').toLowerCase();
  for (const [k, v] of Object.entries(REGION_EMOJI)) {
    if (key.includes(k)) return v;
  }
  return '🌐';
}

function getCityCN(city) {
  const key = (city || '').toLowerCase();
  for (const [k, v] of Object.entries(CITY_CN)) {
    if (key.includes(k)) return v;
  }
  return city || '未知';
}


const COUNTRY_CN = {
  // 常见国家/地区英文全称 & ISO 二字码（超过3个中文字一律使用简称）
  'singapore': '新加坡', 'sg': '新加坡',
  'japan': '日本', 'jp': '日本',
  'korea': '韩国', 'south korea': '韩国', 'republic of korea': '韩国', 'kr': '韩国',
  'hong kong': '香港', 'hongkong': '香港', 'hk': '香港',
  'taiwan': '台湾', 'tw': '台湾',
  'india': '印度', 'in': '印度',
  'australia': '澳洲', 'au': '澳洲',
  'united kingdom': '英国', 'uk': '英国', 'gb': '英国', 'great britain': '英国',
  'germany': '德国', 'de': '德国',
  'france': '法国', 'fr': '法国',
  'netherlands': '荷兰', 'nl': '荷兰',
  'united states': '美国', 'us': '美国', 'usa': '美国', 'america': '美国',
  'vietnam': '越南', 'vn': '越南',
  'canada': '加拿大', 'ca': '加拿大',
  'brazil': '巴西', 'br': '巴西',
  'indonesia': '印尼', 'id': '印尼',
  'thailand': '泰国', 'th': '泰国',
  'malaysia': '马来', 'my': '马来',
  'philippines': '菲律宾', 'ph': '菲律宾',
  'united arab emirates': '阿联酋', 'uae': '阿联酋', 'ae': '阿联酋',
  'bahrain': '巴林', 'bh': '巴林',
  'sweden': '瑞典', 'se': '瑞典',
  'ireland': '爱尔兰', 'ie': '爱尔兰',
  'italy': '意大利', 'it': '意大利',
  'switzerland': '瑞士', 'ch': '瑞士',
  'poland': '波兰', 'pl': '波兰',
  'south africa': '南非', 'za': '南非',
  'spain': '西班牙', 'es': '西班牙',
  'mexico': '墨西哥', 'mx': '墨西哥',
  'israel': '以色列', 'il': '以色列',
  'russia': '俄罗斯', 'ru': '俄罗斯',
  'turkey': '土耳其', 'türkiye': '土耳其', 'tr': '土耳其',
  'finland': '芬兰', 'fi': '芬兰',
  'norway': '挪威', 'no': '挪威',
  'denmark': '丹麦', 'dk': '丹麦',
  'new zealand': '新西兰', 'nz': '新西兰',
  'saudi arabia': '沙特', 'sa': '沙特',
  'portugal': '葡萄牙', 'pt': '葡萄牙',
  'austria': '奥地利', 'at': '奥地利',
  'belgium': '比利时', 'be': '比利时',
  'czechia': '捷克', 'czech republic': '捷克', 'cz': '捷克',
  'greece': '希腊', 'gr': '希腊',
  'ukraine': '乌克兰', 'ua': '乌克兰',
  'chile': '智利', 'cl': '智利',
  'argentina': '阿根廷', 'ar': '阿根廷',
  'colombia': '哥伦比', 'co': '哥伦比',
  'cambodia': '柬埔寨', 'kh': '柬埔寨',
  'laos': '老挝', 'la': '老挝',
  'myanmar': '缅甸', 'mm': '缅甸',
  'pakistan': '巴基', 'pk': '巴基',
  'bangladesh': '孟加拉', 'bd': '孟加拉',
  'egypt': '埃及', 'eg': '埃及',
  'nigeria': '尼日利', 'ng': '尼日利',
  'kenya': '肯尼亚', 'ke': '肯尼亚',
};

const COUNTRY_SHORT_MAP = {
  '印度尼西亚': '印尼',
  '澳大利亚': '澳洲',
  '马来西亚': '马来',
  '沙特阿拉伯': '沙特',
  '巴基斯坦': '巴基',
  '哥伦比亚': '哥伦比',
  '尼日利亚': '尼日利',
  '哈萨克斯坦': '哈萨克',
  '乌兹别克斯坦': '乌兹',
  '吉尔吉斯斯坦': '吉尔吉',
  '塔吉克斯坦': '塔吉克',
  '土库曼斯坦': '土库曼',
  '阿塞拜疆': '阿塞',
  '克罗地亚': '克罗',
  '保加利亚': '保加',
  '斯洛伐克': '斯洛',
  '斯洛文尼亚': '斯洛',
  '哥斯达黎加': '哥斯',
  '多米尼加': '多米',
  '捷克共和国': '捷克',
};

function shortenCountryName(name) {
  const s = String(name || '').trim();
  if (!s) return '未知';
  if (COUNTRY_SHORT_MAP[s]) return COUNTRY_SHORT_MAP[s];
  // 超过 3 个中文字截断为前 2 个字作简称
  if (/^[\u4e00-\u9fa5]{4,}$/.test(s)) return s.slice(0, 2);
  return s;
}

function getCountryCN(country, cityFallback = '') {
  const raw = String(country || '').trim();
  if (raw) {
    const lower = raw.toLowerCase();
    if (COUNTRY_CN[lower]) return COUNTRY_CN[lower];
    for (const [k, v] of Object.entries(COUNTRY_CN)) {
      if (k.length > 2 && lower.includes(k)) return v;
    }
    if (/[\u4e00-\u9fa5]/.test(raw)) return shortenCountryName(raw);
  }
  if (cityFallback) {
    const c = getCityCN(cityFallback);
    if (c && c !== '未知') return shortenCountryName(c);
  }
  return raw ? shortenCountryName(raw) : '未知';
}

module.exports = { REGION_EMOJI, CITY_CN, COUNTRY_CN, getRegionEmoji, getCityCN, getCountryCN, shortenCountryName };
