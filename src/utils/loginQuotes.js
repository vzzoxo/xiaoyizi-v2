/**
 * 登录页内置 20 套励志/治愈语录，洗牌轮询保证连续访问不重复。
 */
const LOGIN_QUOTES = [
  {
    line1: '保持热爱',
    line2: '奔赴下一程山海',
    body: '慢慢来，比较快。不必急于一时去追赶别人的节奏，把眼前的每一件小事做好，时间自会给你温柔而笃定的答案。',
    tag1: '星光不负赶路人',
    tag2: '岁岁常欢愉',
  },
  {
    line1: '允许一切发生',
    line2: '然后继续向前',
    body: '人生没有白走的路，每一步都算数。顺境时保持清醒，低谷时蓄积力量，你比自己想象中更坚韧。',
    tag1: '凡事发生皆利于我',
    tag2: '稳步前行',
  },
  {
    line1: '把生活调成',
    line2: '自己喜欢的频道',
    body: '不必讨好所有人，也无需和任何人比较。照顾好情绪、吃好三餐、睡个安稳觉，这就是很好的开始。',
    tag1: '取悦自己',
    tag2: '自在生花',
  },
  {
    line1: '追光的人',
    line2: '终会光芒万丈',
    body: '那些在无人问津的日子里默默耕耘的时光，都在替你扎根。再坚持一下，春风会吹到你的窗前。',
    tag1: '静待花开',
    tag2: '未来可期',
  },
  {
    line1: '山高路远',
    line2: '看世界也找自己',
    body: '人生是一场旷野，不是一条轨道。偶尔迷路也没关系，沿途的晚霞和微风本身就是意义。',
    tag1: '松弛有度',
    tag2: '心有山海',
  },
  {
    line1: '日拱一卒',
    line2: '功不唐捐',
    body: '不必一下子改变整个人生，每天只前进百分之一，一年之后回头看，你早已站在新的高度。',
    tag1: '积跬步致千里',
    tag2: '久久为功',
  },
  {
    line1: '风会吹散阴霾',
    line2: '花会按时盛开',
    body: '所有的坏情绪都只是路过的云，抬头看看，天空其实一直很晴朗。把烦恼交给昨天，把期待留给今天。',
    tag1: '云散见日',
    tag2: '万物可爱',
  },
  {
    line1: '种一棵树',
    line2: '最好是现在',
    body: '与其反复犹豫最好的时机，不如此刻就迈出第一步。行动本身，就是治愈焦虑最好的良药。',
    tag1: '即刻出发',
    tag2: '行胜于言',
  },
  {
    line1: '温柔且坚定',
    line2: '自有万丈光芒',
    body: '真正的强大从不是咄咄逼人，而是历经风浪之后，依然能保持善良、从容与对世界的好奇。',
    tag1: '内心笃定',
    tag2: '清风自来',
  },
  {
    line1: '生活明朗',
    line2: '万物皆有回响',
    body: '你付出的每一份真诚、忍耐与努力，都不会悄无声息地消失，它们只是在等一个合适的时机奔向你。',
    tag1: '念念不忘',
    tag2: '必有回响',
  },
  {
    line1: '放慢脚步',
    line2: '听听内心的声音',
    body: '世界很吵，但你可以很安静。关掉不必要的喧嚣，留一点空白给自己，灵感与好运都会不期而遇。',
    tag1: '去繁就简',
    tag2: '安然自若',
  },
  {
    line1: '黑夜无论多长',
    line2: '黎明总会到来',
    body: '哪怕今天过得不那么顺利，也请原谅自己。好好休息一晚，明早的阳光会像崭新的一页一样铺展开来。',
    tag1: '向阳而生',
    tag2: '明日可期',
  },
  {
    line1: '与其仰望星辰',
    line2: '不如成为光本身',
    body: '每个人都有属于自己的花期，不必羡慕别人开得早，也不必焦虑自己开得晚，你的季节正在路上。',
    tag1: '自带光芒',
    tag2: '各有花期',
  },
  {
    line1: '凡是过往',
    line2: '皆为序章',
    body: '遗憾教会我们珍惜，跌倒教会我们平衡。翻过上一页，更精彩的故事永远写在后面。',
    tag1: '轻装上阵',
    tag2: '全新启程',
  },
  {
    line1: '心怀暖阳',
    line2: '无惧岁月漫长',
    body: '真正的好运，往往藏在规律的作息、乐观的心态和不慌不忙的坚持里。愿你眼底有光，脚下有路。',
    tag1: '温暖明亮',
    tag2: '平安喜乐',
  },
  {
    line1: '越努力',
    line2: '越幸运',
    body: '你现在流下的每一滴汗水，都是在为未来的选择权投票。保持专注，把时间花在值得的人和事上。',
    tag1: '专注当下',
    tag2: '厚积薄发',
  },
  {
    line1: '海压竹枝低复举',
    line2: '风吹山角晦还明',
    body: '暂时的低头不是认输，而是为了弹得更高。挺过眼前的风雨，视野会比从前开阔许多。',
    tag1: '韧性生长',
    tag2: '拨云见月',
  },
  {
    line1: '知足且上进',
    line2: '温柔且独立',
    body: '感恩已经拥有的小确幸，同时也不放弃对更好生活的追求。这是人生最舒服、也最长久的姿态。',
    tag1: '清醒自律',
    tag2: '恰到好处',
  },
  {
    line1: '山不见我',
    line2: '我自去见山',
    body: '与其原地等待机会敲门，不如主动推开窗看看外面的风向。世界很大，勇敢一点会有惊喜。',
    tag1: '主动奔赴',
    tag2: '不设上限',
  },
  {
    line1: '今日宜开心',
    line2: '万事皆胜意',
    body: '别把日子过得太紧绷，喝一杯温热的饮品，看一朵慢慢漂移的云。愿你所求皆如愿，所行化坦途。',
    tag1: '顺遂安康',
    tag2: '诸事顺意',
  },
];

let deck = [];
let lastServedIdx = -1;

function refillDeck() {
  deck = LOGIN_QUOTES.map((_, i) => i);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  // 避免新一轮第一条与上一轮最后一条重复
  if (deck.length > 1 && deck[deck.length - 1] === lastServedIdx) {
    const swap = Math.floor(Math.random() * (deck.length - 1));
    [deck[deck.length - 1], deck[swap]] = [deck[swap], deck[deck.length - 1]];
  }
}

function getNextLoginQuote(prevIdx) {
  if (deck.length === 0) refillDeck();
  let idx = deck.pop();
  if (LOGIN_QUOTES.length > 1 && (idx === lastServedIdx || idx === prevIdx)) {
    if (deck.length === 0) refillDeck();
    const alt = deck.pop();
    deck.unshift(idx);
    idx = alt;
  }
  lastServedIdx = idx;
  return { index: idx, quote: LOGIN_QUOTES[idx] };
}

module.exports = { LOGIN_QUOTES, getNextLoginQuote };
