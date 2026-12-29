const tg = window.Telegram && window.Telegram.WebApp;
try { if (tg) { tg.ready(); tg.expand(); } } catch (e) {}

function resolveInitData() {
  if (tg && tg.initData) return tg.initData;
  try {
    const hash = window.location.hash ? window.location.hash.slice(1) : '';
    if (hash) {
      const p = new URLSearchParams(hash).get('tgWebAppData');
      if (p) return p;
    }
  } catch (e) {}
  return '';
}

const initData = resolveInitData();
if (!initData) {
  const backBtn = document.getElementById('btnBackPanel');
  if (backBtn) backBtn.style.display = 'inline-flex';
}

const GROUPS = ['普通', 'VIP', 'SVIP', 'SSVIP'];
let state = null;
let neighbor = null;
let actionLocked = false;
let toastTimer = null;
let pendingPlantSlot = null;
let pendingFertSlot = null;
const buyQtyMap = {}; // itemId -> qty

// 肥料图标尚未生成或加载失败时平滑回退到 emoji（严格遵守 CSP，无内联 onerror）
function bindImgFallback(imgId, emoji) {
  const img = document.getElementById(imgId);
  if (!img) return;
  img.addEventListener('error', function () {
    const span = document.createElement('span');
    span.textContent = emoji;
    span.style.lineHeight = '1';
    img.replaceWith(span);
  }, { once: true });
}
bindImgFallback('fertPillIcon', '🧪');
bindImgFallback('fertHeroIcon', '🧪');

function toast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
}

function fmtRemain(sec) {
  if (sec <= 0) return '即将成熟';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return h + '小时' + m + '分';
  if (m > 0) return m + '分' + s + '秒';
  return s + '秒';
}

// 4 阶段生长（按每块作物自身总时长计算，区分露珠青莲 dew_stage* 与月华宝莲 stage*）
function cropImgPrefix(cropId) {
  return cropId === 'dew_lotus' ? 'dew_stage' : 'stage';
}

function growStage(p) {
  const fallbackTotal = (state && state.cropHours ? state.cropHours * 3600 : 72000);
  const total = p.totalSec || fallbackTotal;
  const elapsed = Math.max(0, total - (p.remainingSec || 0));
  const ratio = Math.min(1, elapsed / total);
  const P = '/img/farm/' + cropImgPrefix(p.cropId);
  if (p.mature) return { icon: p.cropId === 'dew_lotus' ? '💠' : '🌾', img: P + '4.png', label: '已成熟', sway: false, ripe: true, pct: 100 };
  if (ratio < 0.25) return { icon: '🌰', img: P + '0.png', label: '种子期', sway: false, pct: ratio * 100 };
  if (ratio < 0.50) return { icon: '🌱', img: P + '1.png', label: '幼苗期', sway: true, pct: ratio * 100 };
  if (ratio < 0.75) return { icon: '🌿', img: P + '2.png', label: '生长期', sway: true, pct: ratio * 100 };
  return { icon: '🌾', img: P + '3.png', label: '成熟前', sway: true, pct: ratio * 100 };
}

// 作物图标：无内联事件以严格兼容 CSP，加载失败时回退 emoji
function createCropIcon(imgSrc, emoji, extraClass) {
  const img = document.createElement('img');
  img.className = 'icon' + (extraClass || '');
  img.src = imgSrc + '?v=7';
  img.alt = '';
  img.addEventListener('error', function () {
    const fallback = document.createElement('div');
    fallback.className = 'icon' + (extraClass || '');
    fallback.textContent = emoji;
    img.replaceWith(fallback);
  }, { once: true });
  return img;
}

function createCropPill(p) {
  const pill = document.createElement('div');
  const isDew = p.cropId === 'dew_lotus';
  pill.className = 'crop-pill ' + (isDew ? 'dew' : 'lotus');
  pill.textContent = p.cropShortName || (isDew ? '青莲' : '宝莲');
  return pill;
}

const csrfMeta = document.querySelector('meta[name="csrf-token"]');
const csrfToken = csrfMeta ? (csrfMeta.getAttribute('content') || '') : '';

async function api(path, body) {
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    const r = await fetch(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(Object.assign({ initData: initData }, body || {})),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, error: '网络错误' };
  }
}

function render() {
  if (!state) return;
  const bag = state.seedBag || { dew_lotus: 0, lotus: state.seeds || 0 };
  const dewEl = document.getElementById('seedDew');
  if (dewEl) dewEl.textContent = bag.dew_lotus || 0;
  const lotusEl = document.getElementById('seedLotus');
  if (lotusEl) lotusEl.textContent = bag.lotus || 0;
  const fertEl = document.getElementById('itemFertilizer');
  if (fertEl) fertEl.textContent = state.fertilizer ?? 0;
  document.getElementById('unlocked').textContent = state.unlocked;
  document.getElementById('total').textContent = state.totalPlots;
  document.getElementById('grouplabel').textContent = GROUPS[state.group] || '-';
  const spEl = document.getElementById('stealper');
  if (spEl) spEl.textContent = state.stealPerGb ?? 0.5;
  const slEl = document.getElementById('stealleft');
  if (slEl) slEl.textContent = state.stealLeftToday ?? '-';
  const limEl = document.getElementById('steallimit');
  if (limEl) limEl.textContent = state.stealDailyLimit ?? 5;

  const infHint = document.getElementById('infiniteHint');
  if (infHint) infHint.classList.toggle('hidden', !state.infinite);

  const mainBar = document.getElementById('mainActBar');
  if (mainBar) mainBar.classList.remove('hidden');

  const btnHarvestAll = document.getElementById('btnHarvestAll');
  if (btnHarvestAll) {
    if ((state.matureCount || 0) > 0) {
      btnHarvestAll.classList.remove('hidden');
      btnHarvestAll.textContent = '🌾 一键收获 (' + state.matureCount + '块)';
    } else {
      btnHarvestAll.classList.add('hidden');
    }
  }

  const grid = document.getElementById('grid');
  grid.innerHTML = '';
  state.plots.forEach(function (p) {
    const d = document.createElement('div');
    if (p.locked) {
      d.className = 'plot locked';
      d.innerHTML = '<div class="icon">🔒</div><div class="nm">未解锁</div><div class="st">升级会员开通</div>';
    } else if (!p.planted) {
      d.className = 'plot empty';
      d.innerHTML = '<div class="badge">' + (p.slot + 1) + '</div><div class="st" style="margin-top:58px;opacity:.9">+ 点击播种</div>';
      d.addEventListener('click', function () { openSeedPicker(p.slot); });
    } else if (p.mature) {
      const isDew = p.cropId === 'dew_lotus';
      d.className = 'plot mature' + (isDew ? ' crop-dew' : '');
      const label = state.infinite ? '✨ 点击收获' : ('✨ 收获 +' + p.expectedGb + 'GB');
      d.innerHTML = '<div class="badge">' + (p.slot + 1) + '</div>'
        + '<div class="timer ripe">' + label + '</div>';
      d.appendChild(createCropIcon('/img/farm/' + cropImgPrefix(p.cropId) + '4.png', p.cropEmoji || '🌾'));
      d.addEventListener('click', function () { harvest(p.slot); });
    } else {
      const g = growStage(p);
      const isDew = p.cropId === 'dew_lotus';
      d.className = 'plot' + (isDew ? ' crop-dew' : '');
      d.innerHTML = '<div class="badge">' + (p.slot + 1) + '</div>'
        + '<div class="timer" data-timer-slot="' + p.slot + '">⏳ ' + fmtRemain(p.remainingSec) + '</div>'
        + '<div class="gbar"><i data-bar-slot="' + p.slot + '" style="width:' + g.pct.toFixed(0) + '%"></i></div>';
      d.appendChild(createCropIcon(g.img, g.icon, g.sway ? ' sprout' : ''));
      d.addEventListener('click', function () { openFertModal(p.slot); });
    }
    grid.appendChild(d);
  });
}

// ───────── 播种选择弹窗 ─────────
const seedPickerModal = document.getElementById('seedPickerModal');

function closeSeedPicker() {
  pendingPlantSlot = null;
  if (seedPickerModal) seedPickerModal.classList.remove('show');
}

function openSeedPicker(slot) {
  if (actionLocked || !state) return;
  pendingPlantSlot = slot;
  const titleEl = document.getElementById('seedPickerTitle');
  if (titleEl) titleEl.textContent = '选择种子 · 地块 #' + (slot + 1);

  const list = document.getElementById('seedOptionList');
  if (list) {
    list.innerHTML = '';
    const bag = state.seedBag || { dew_lotus: 0, lotus: state.seeds || 0 };
    const crops = (Array.isArray(state.crops) && state.crops.length > 0)
      ? state.crops
      : [
          { id: 'dew_lotus', name: '露珠青莲', emoji: '🌿', hours: 8, yieldGb: 2.5, desc: '8 小时成熟 · 收 2.5 GB · 成熟保护 30 分钟' },
          { id: 'lotus', name: '月华宝莲', emoji: '🌙', hours: 20, yieldGb: 5, desc: '20 小时成熟 · 收 5 GB · 成熟保护 30 分钟' },
        ];

    crops.forEach(function (c) {
      const isDew = c.id === 'dew_lotus';
      const count = Number(bag[c.id] || 0);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seed-option ' + (isDew ? 'dew' : 'lotus') + (count <= 0 ? ' empty' : '');

      const stageBox = document.createElement('div');
      stageBox.className = 'seed-stage-box';

      const bloomImg = document.createElement('img');
      bloomImg.className = 'seed-bloom-img';
      bloomImg.src = '/img/farm/' + (isDew ? 'icon_dew_bloom.png' : 'icon_lotus_bloom.png') + '?v=1';
      bloomImg.alt = c.name;

      const gem = document.createElement('div');
      gem.className = 'seed-gem-badge';
      const seedImg = document.createElement('img');
      seedImg.src = '/img/farm/' + (isDew ? 'icon_dew_seed.png' : 'icon_lotus_seed.png') + '?v=1';
      seedImg.alt = '';
      gem.appendChild(seedImg);

      stageBox.appendChild(bloomImg);
      stageBox.appendChild(gem);

      const name = document.createElement('div');
      name.className = 'seed-opt-name';
      name.textContent = c.name;

      const tags = document.createElement('div');
      tags.className = 'seed-opt-tags';
      const t1 = document.createElement('span');
      t1.className = 'seed-tag';
      t1.textContent = c.hours + ' 小时';
      const t2 = document.createElement('span');
      t2.className = 'seed-tag';
      t2.textContent = '+' + c.yieldGb + ' GB';
      tags.appendChild(t1);
      tags.appendChild(t2);

      const cta = document.createElement('div');
      cta.className = 'seed-opt-cta';
      cta.textContent = count > 0 ? ('余 ' + count + ' 颗 · 播种') : '暂无库存';

      btn.appendChild(stageBox);
      btn.appendChild(name);
      btn.appendChild(tags);
      btn.appendChild(cta);

      btn.addEventListener('click', function () {
        if (count <= 0) {
          closeSeedPicker();
          openBuySeedModal();
          return;
        }
        const targetSlot = pendingPlantSlot;
        closeSeedPicker();
        plant(targetSlot, c.id);
      });

      list.appendChild(btn);
    });
  }

  if (seedPickerModal) seedPickerModal.classList.add('show');
}

// ───────── 购买种子弹窗（支持 TG initData 与网页 Session 双端直购） ─────────
const buySeedModal = document.getElementById('buySeedModal');

function fmtTrafficGb(bytes) {
  if (bytes == null) return '-';
  if (Number(bytes) < 0) return '无限';
  const gb = Number(bytes) / 1073741824;
  return (gb >= 100 ? gb.toFixed(1) : gb.toFixed(2)) + ' GB';
}

function fmtPriceGb(n) {
  const v = Number(n || 0);
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, '');
}

function getBuyBlockText(reason) {
  if (reason === 'out_of_stock') return '暂缺货';
  if (reason === 'daily_limit') return '今日已达上限';
  if (reason === 'total_limit') return '已达限购';
  if (reason === 'infinite_unsupported') return '无限流量不可购';
  if (reason === 'insufficient_traffic') return '流量不足';
  if (reason === 'user_restricted') return '账号受限';
  return '暂不可购';
}

function syncBuySeedBalance() {
  const balEl = document.getElementById('buySeedBalance');
  if (balEl && state) balEl.textContent = fmtTrafficGb(state.remainingBytes);
}

function closeBuySeedModal() {
  if (buySeedModal) buySeedModal.classList.remove('show');
}

function renderBuySeedList() {
  syncBuySeedBalance();
  const list = document.getElementById('buySeedList');
  if (!list || !state) return;
  list.innerHTML = '';

  const items = Array.isArray(state.seedShopItems) ? state.seedShopItems : [];
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'buy-seed-empty';
    empty.textContent = '暂无上架的种子商品';
    list.appendChild(empty);
    return;
  }

  const remBytes = Number(state.remainingBytes);
  const bag = state.seedBag || { dew_lotus: 0, lotus: state.seeds || 0 };

  items.forEach(function (it) {
    const isDew = it.cropId === 'dew_lotus';
    const maxQty = Math.max(1, Number(it.maxQty) || 20);
    let qty = Number(buyQtyMap[it.id] || 1);
    if (!Number.isInteger(qty) || qty < 1) qty = 1;
    if (qty > maxQty) qty = maxQty;
    buyQtyMap[it.id] = qty;

    const card = document.createElement('div');
    card.className = 'buy-seed-card ' + (isDew ? 'dew' : 'lotus');

    const iconWrap = document.createElement('div');
    iconWrap.className = 'buy-seed-icon-wrap';
    const img = document.createElement('img');
    img.src = '/img/farm/' + (isDew ? 'icon_dew_seed.png' : 'icon_lotus_seed.png') + '?v=1';
    img.alt = it.name;
    iconWrap.appendChild(img);

    const name = document.createElement('div');
    name.className = 'seed-opt-name';
    name.textContent = it.cropId === 'dew_lotus' ? '露珠青莲' : (it.cropId === 'lotus' ? '月华宝莲' : it.name);

    const pricePill = document.createElement('div');
    pricePill.className = 'buy-seed-price';
    const curSpan = document.createElement('span');
    curSpan.textContent = fmtPriceGb(it.priceGb) + ' GB/颗';
    pricePill.appendChild(curSpan);
    if (Number(it.discountRate || 1) < 1 && Number(it.basePriceGb || 0) > Number(it.priceGb || 0)) {
      const origSpan = document.createElement('span');
      origSpan.className = 'buy-seed-orig';
      origSpan.textContent = fmtPriceGb(it.basePriceGb) + 'G';
      pricePill.appendChild(origSpan);
      const discSpan = document.createElement('span');
      discSpan.className = 'buy-seed-disc';
      discSpan.textContent = Math.round(Number(it.discountRate) * 10) + '折';
      pricePill.appendChild(discSpan);
    }

    const owned = document.createElement('div');
    owned.className = 'buy-seed-owned';
    const ownedCount = Number(bag[it.cropId] != null ? bag[it.cropId] : (it.ownedCount || 0));
    owned.textContent = (it.hours ? (it.hours + 'h 收 ' + it.yieldGb + 'G · ') : '') + '余 ' + ownedCount + ' 颗';

    const qtyRow = document.createElement('div');
    qtyRow.className = 'buy-qty-row';
    const btnMinus = document.createElement('button');
    btnMinus.type = 'button';
    btnMinus.className = 'buy-qty-btn';
    btnMinus.textContent = '−';
    const qtyVal = document.createElement('span');
    qtyVal.className = 'buy-qty-val';
    qtyVal.textContent = String(qty);
    const btnPlus = document.createElement('button');
    btnPlus.type = 'button';
    btnPlus.className = 'buy-qty-btn';
    btnPlus.textContent = '+';

    const submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.className = 'buy-seed-submit';

    function updateCardControls() {
      const q = Number(buyQtyMap[it.id] || 1);
      const totalGb = +(Number(it.priceGb || 0) * q).toFixed(2);
      const needBytes = Math.round(totalGb * 1073741824);
      const stockCap = it.availableStock >= 0 ? it.availableStock : maxQty;
      const dailyCap = it.dailyLimit > 0 ? Math.max(0, it.dailyLimit - (it.todayBought || 0)) : maxQty;
      const totalCap = it.totalLimit > 0 ? Math.max(0, it.totalLimit - (it.totalBought || 0)) : maxQty;
      const effMax = Math.max(1, Math.min(maxQty, stockCap || 1, dailyCap || 1, totalCap || 1));

      qtyVal.textContent = String(q);
      btnMinus.disabled = q <= 1;
      btnPlus.disabled = q >= effMax || !it.canBuy;

      const enough = !(Number(it.priceGb || 0) > 0 && (remBytes < 0 || remBytes < needBytes));
      if (!it.canBuy) {
        submitBtn.disabled = true;
        submitBtn.textContent = getBuyBlockText(it.blockReason);
      } else if (!enough) {
        submitBtn.disabled = true;
        submitBtn.textContent = remBytes < 0 ? '无限流量不可购' : ('流量不足 (' + fmtPriceGb(totalGb) + 'G)');
      } else {
        submitBtn.disabled = false;
        submitBtn.textContent = '兑换 · ' + fmtPriceGb(totalGb) + ' GB';
      }
    }

    btnMinus.addEventListener('click', function () {
      const cur = Number(buyQtyMap[it.id] || 1);
      if (cur > 1) {
        buyQtyMap[it.id] = cur - 1;
        updateCardControls();
      }
    });
    btnPlus.addEventListener('click', function () {
      const cur = Number(buyQtyMap[it.id] || 1);
      if (cur < maxQty) {
        buyQtyMap[it.id] = cur + 1;
        updateCardControls();
      }
    });
    submitBtn.addEventListener('click', function () {
      buySeed(it.id, it.cropId, Number(buyQtyMap[it.id] || 1), submitBtn);
    });

    qtyRow.appendChild(btnMinus);
    qtyRow.appendChild(qtyVal);
    qtyRow.appendChild(btnPlus);

    card.appendChild(iconWrap);
    card.appendChild(name);
    card.appendChild(pricePill);
    card.appendChild(owned);
    card.appendChild(qtyRow);
    card.appendChild(submitBtn);
    updateCardControls();
    list.appendChild(card);
  });
}

function openBuySeedModal() {
  if (!state) return;
  renderBuySeedList();
  if (buySeedModal) buySeedModal.classList.add('show');
}

async function buySeed(itemId, cropId, qty, btn) {
  if (actionLocked) return;
  actionLocked = true;
  if (btn) btn.disabled = true;
  try {
    const r = await api('/farm/api/buy-seed', { itemId: itemId, cropId: cropId, qty: qty });
    if (r.ok) {
      state = r;
      render();
    }
    if (r.action && r.action.ok) {
      buyQtyMap[itemId] = 1;
      toast('✅ 已购入 ' + qty + ' 颗种子，花费 ' + fmtPriceGb(r.action.order ? r.action.order.totalPriceGb : 0) + ' GB');
      try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
    } else {
      toast((r.action && r.action.error) || r.error || '购种失败');
    }
    renderBuySeedList();
  } finally {
    actionLocked = false;
  }
}

async function plant(slot, cropId) {
  if (actionLocked || slot == null) return;
  actionLocked = true;
  try {
    const r = await api('/farm/api/plant', { slot: slot, cropId: cropId });
    if (r.action && !r.action.ok) {
      toast(r.action.error || '播种失败');
    } else if (!r.ok) {
      toast(r.error || '播种失败');
    } else {
      const cname = (r.action && r.action.crop && r.action.crop.name) ? r.action.crop.name : '作物';
      toast('🌱 已种下 ' + cname);
      try { tg && tg.HapticFeedback && tg.HapticFeedback.impactOccurred('light'); } catch (e) {}
    }
    if (r.ok) { state = r; render(); }
  } finally {
    actionLocked = false;
  }
}

const fertModal = document.getElementById('fertModal');

function closeFertModal() {
  pendingFertSlot = null;
  if (fertModal) fertModal.classList.remove('show');
}

function openFertModal(slot) {
  if (actionLocked || !state) return;
  const p = (state.plots || []).find(function (x) { return x.slot === slot; });
  if (!p || !p.planted || p.mature) return;
  pendingFertSlot = slot;

  const reduceHours = Number(state.fertilizerReduceHours || 2);
  const reduceSec = reduceHours * 3600;
  const cap = Number(state.fertilizerCap || 100);
  const dailyMin = Number(state.fertilizerDailyMin || 1);
  const dailyMax = Number(state.fertilizerDailyMax || 3);
  const count = Number(state.fertilizer || 0);
  const maxPerPlot = Number(state.fertilizerMaxPerPlot ?? 0);
  const usedCount = Number(p.fertilizedCount || 0);
  const alreadyFert = maxPerPlot > 0 && usedCount >= maxPerPlot;
  const protectMins = Number(state.stealProtectMinutes || 30);

  const titleEl = document.getElementById('fertModalTitle');
  if (titleEl) titleEl.textContent = '作物施肥 · 地块 #' + (slot + 1);
  const nameEl = document.getElementById('fertCropName');
  if (nameEl) nameEl.textContent = (p.cropName || '作物');
  const remEl = document.getElementById('fertRemainTag');
  if (remEl) remEl.textContent = '剩余 ' + fmtRemain(p.remainingSec);
  const stockEl = document.getElementById('fertStockTag');
  if (stockEl) stockEl.textContent = '肥料 ' + count + ' / ' + cap;
  const tipEl = document.getElementById('fertTip');
  const btn = document.getElementById('btnConfirmFert');

  if (alreadyFert) {
    if (tipEl) tipEl.textContent = '这茬作物已经施过肥啦，收获重种后可再次施肥。';
    if (btn) { btn.disabled = true; btn.textContent = '已施肥（每茬限 ' + maxPerPlot + ' 次）'; }
  } else if (count <= 0) {
    if (tipEl) tipEl.textContent = '当前没有肥料了，每日签到随机赠送 ' + dailyMin + '-' + dailyMax + ' 袋肥料。';
    if (btn) { btn.disabled = true; btn.textContent = '肥料不足'; }
  } else if ((p.remainingSec || 0) <= reduceSec) {
    if (tipEl) tipEl.textContent = '当前剩余不足 ' + reduceHours + ' 小时，使用后将立即成熟并享 ' + protectMins + ' 分钟防偷保护！';
    if (btn) { btn.disabled = false; btn.textContent = '🧪 立即催熟（享 ' + protectMins + ' 分钟保护）'; }
  } else {
    const usedNote = usedCount > 0 ? ('（本茬已施 ' + usedCount + ' 袋，可继续加速）') : '';
    if (tipEl) tipEl.textContent = '消耗 1 袋肥料，立即减少 ' + reduceHours + ' 小时成熟时间' + usedNote + '。';
    if (btn) { btn.disabled = false; btn.textContent = '🧪 施肥（-' + reduceHours + ' 小时）'; }
  }

  if (fertModal) fertModal.classList.add('show');
}

async function applyFertilize() {
  if (actionLocked || pendingFertSlot == null) return;
  const slot = pendingFertSlot;
  const btn = document.getElementById('btnConfirmFert');
  actionLocked = true;
  if (btn) btn.disabled = true;
  try {
    const r = await api('/farm/api/fertilize', { slot: slot });
    if (r.ok) { state = r; render(); }
    if (r.action && r.action.ok) {
      if (r.action.maturedNow) {
        closeFertModal();
        toast('✨ 催熟成功！享 ' + (r.action.protectMinutes || 30) + ' 分钟防偷保护');
      } else {
        toast('🧪 施肥成功，已减少 ' + Math.round((r.action.reducedSec || 7200) / 60) + ' 分钟（余 ' + r.action.fertilizerLeft + ' 袋）');
        actionLocked = false;
        openFertModal(slot);
        return;
      }
      try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
    } else {
      toast((r.action && r.action.error) || r.error || '施肥失败');
      if (r.ok) {
        actionLocked = false;
        openFertModal(slot);
        return;
      }
    }
  } finally {
    actionLocked = false;
  }
}

async function harvest(slot) {
  if (actionLocked) return;
  actionLocked = true;
  try {
    const r = await api('/farm/api/harvest', { slot: slot });
    if (r.action && r.action.ok) {
      toast(r.action.infinite ? '✅ 收获成功（无限流量无需追加配额）' : ('✅ 收获 +' + r.action.gainedGb + 'GB'));
      try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
    } else {
      toast((r.action && r.action.error) || r.error || '收获失败');
    }
    if (r.ok) { state = r; render(); }
  } finally {
    actionLocked = false;
  }
}

async function harvestAll() {
  if (actionLocked) return;
  const btn = document.getElementById('btnHarvestAll');
  actionLocked = true;
  if (btn) btn.disabled = true;
  try {
    const r = await api('/farm/api/harvest-all', {});
    if (r.action && r.action.ok) {
      toast(r.action.infinite
        ? ('🌾 已收获 ' + r.action.count + ' 块作物（无限流量无需追加配额）')
        : ('🌾 收获' + r.action.count + '块 +' + r.action.gainedGb + 'GB'));
      try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
    } else {
      toast('没有可收获的作物');
    }
    if (r.ok) { state = r; render(); }
  } finally {
    if (btn) btn.disabled = false;
    actionLocked = false;
  }
}

// ───────── 邻居农场 / 偷菜 ─────────
const nFarm = document.getElementById('nFarm');

function closeNeighbor() {
  nFarm.classList.remove('show');
  neighbor = null;
  load();
}

function renderNeighbor() {
  if (!neighbor) return;
  document.getElementById('nName').textContent = neighbor.victimName || '邻居';
  document.getElementById('nPer').textContent = neighbor.stealPerGb;
  const nMax = document.getElementById('nMax');
  if (nMax) nMax.textContent = neighbor.stealMaxGb ?? 1;
  document.getElementById('nLeft').textContent = neighbor.stealLeftToday;

  const ng = document.getElementById('ngrid');
  ng.innerHTML = '';
  (neighbor.plots || []).forEach(function (p) {
    const d = document.createElement('div');
    if (p.locked) {
      d.className = 'plot locked';
      d.innerHTML = '<div class="icon">🔒</div><div class="nm">未解锁</div><div class="st">邻居还没开通</div>';
    } else if (!p.planted) {
      d.className = 'plot empty';
      d.innerHTML = '<div class="badge">' + (p.slot + 1) + '</div><div class="st" style="margin-top:56px;opacity:.75">空地一块</div>';
    } else if (p.mature) {
      if (p.protected) {
        const mins = Math.max(1, Math.ceil((p.protectRemainSec || 0) / 60));
        d.className = 'plot taken';
        d.innerHTML = '<div class="badge">' + (p.slot + 1) + '</div>'
          + '<div class="ntag">🛡️ 保护中</div>'
          + '<div class="timer">约 ' + mins + ' 分钟后可偷</div>';
        d.appendChild(createCropIcon('/img/farm/' + cropImgPrefix(p.cropId) + '4.png', p.cropEmoji || '🌾'));
      } else if (p.stolenByMe || p.stealableLeftGb <= 0) {
        d.className = 'plot taken';
        d.innerHTML = '<div class="badge">' + (p.slot + 1) + '</div>'
          + '<div class="ntag">' + (p.stolenByMe ? '你偷过啦' : '已被偷光') + '</div>';
        d.appendChild(createCropIcon('/img/farm/' + cropImgPrefix(p.cropId) + '4.png', p.cropEmoji || '🌾'));
      } else {
        d.className = 'plot mature' + (p.cropId === 'dew_lotus' ? ' crop-dew' : '');
        d.innerHTML = '<div class="badge">' + (p.slot + 1) + '</div>'
          + '<div class="ntag">可偷 ' + p.stealableLeftGb + 'GB</div>'
          + '<div class="timer ripe">🥬 偷 +' + neighbor.stealPerGb + 'GB</div>';
        d.appendChild(createCropIcon('/img/farm/' + cropImgPrefix(p.cropId) + '4.png', p.cropEmoji || '🌾'));
        d.addEventListener('click', function () { steal(p.slot); });
      }
    } else {
      const g = growStage(p);
      d.className = 'plot' + (p.cropId === 'dew_lotus' ? ' crop-dew' : '');
      d.innerHTML = '<div class="badge">' + (p.slot + 1) + '</div>'
        + '<div class="timer" data-ntimer-slot="' + p.slot + '">⏳ ' + fmtRemain(p.remainingSec) + '</div>'
        + '<div class="gbar"><i data-nbar-slot="' + p.slot + '" style="width:' + g.pct.toFixed(0) + '%"></i></div>';
      d.appendChild(createCropIcon(g.img, g.icon, g.sway ? ' sprout' : ''));
    }
    ng.appendChild(d);
  });
}

async function visitNeighbor() {
  if (actionLocked) return;
  actionLocked = true;
  try {
    const r = await api('/farm/api/visit', {});
    if (!r.ok) { toast(r.error || '没有可逛的农场'); return; }
    neighbor = r;
    renderNeighbor();
    nFarm.classList.add('show');
    nFarm.scrollTop = 0;
  } finally {
    actionLocked = false;
  }
}

async function steal(slot) {
  if (!neighbor || actionLocked) return;
  actionLocked = true;
  try {
    const r = await api('/farm/api/steal', { victimId: neighbor.victimId, slot: slot });
    if (r.ok) {
      toast(r.infinite
        ? ('🥬 偷菜成功（无限流量无需追加配额）！今天还能偷 ' + r.stealLeftToday + ' 次')
        : ('🥬 偷到 +' + r.gainedGb + 'GB！今天还能偷 ' + r.stealLeftToday + ' 次'));
      try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
      const p = (neighbor.plots || []).find(function (x) { return x.slot === slot; });
      if (p) {
        p.stealableLeftGb = Math.max(0, +(p.stealableLeftGb - neighbor.stealPerGb).toFixed(2));
        p.stolenByMe = true;
      }
      neighbor.stealLeftToday = r.stealLeftToday;
      if (state) state.stealLeftToday = r.stealLeftToday;
      renderNeighbor();
      if (r.stealLeftToday <= 0) { toast('今天偷菜次数已用完，明天再来～'); }
    } else {
      toast(r.error || '偷菜失败');
      actionLocked = false;
      await visitNeighbor();
      return;
    }
  } finally {
    actionLocked = false;
  }
}

function renderUnbound(msg) {
  const grid = document.getElementById('grid');
  if (grid) {
    grid.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'unbound-card';
    const h3 = document.createElement('h3');
    h3.textContent = '尚未绑定 Telegram 账号';
    const para = document.createElement('p');
    para.textContent = msg || '每日签到随机领 1-5 GB 流量与 1-3 袋肥料，农场种菜收获需要先绑定 Telegram 账号。';
    const link = document.createElement('a');
    link.href = '/';
    link.textContent = '去面板绑定 TG';
    card.appendChild(h3);
    card.appendChild(para);
    card.appendChild(link);
    grid.appendChild(card);
  }
  const backBtn = document.getElementById('btnBackPanel');
  if (backBtn) backBtn.style.display = 'none';
  const mainBar = document.getElementById('mainActBar');
  if (mainBar) mainBar.classList.add('hidden');
}

function tickCountdowns() {
  let needReload = false;
  if (state && Array.isArray(state.plots) && !neighbor) {
    state.plots.forEach(function (p) {
      if (p.planted && !p.mature && p.remainingSec > 0) {
        p.remainingSec -= 1;
        const timerEl = document.querySelector('[data-timer-slot="' + p.slot + '"]');
        if (timerEl) timerEl.textContent = '⏳ ' + fmtRemain(p.remainingSec);
        const barEl = document.querySelector('[data-bar-slot="' + p.slot + '"]');
        if (barEl) barEl.style.width = growStage(p).pct.toFixed(0) + '%';
        if (p.remainingSec <= 0) needReload = true;
      }
    });
  }
  if (neighbor && Array.isArray(neighbor.plots)) {
    neighbor.plots.forEach(function (p) {
      if (p.planted && !p.mature && p.remainingSec > 0) {
        p.remainingSec -= 1;
        const timerEl = document.querySelector('[data-ntimer-slot="' + p.slot + '"]');
        if (timerEl) timerEl.textContent = '⏳ ' + fmtRemain(p.remainingSec);
        const barEl = document.querySelector('[data-nbar-slot="' + p.slot + '"]');
        if (barEl) barEl.style.width = growStage(p).pct.toFixed(0) + '%';
        if (p.remainingSec <= 0) {
          p.mature = true;
          p.stealableLeftGb = neighbor.stealMaxGb != null ? neighbor.stealMaxGb : 1;
        }
      }
    });
  }
  if (needReload && !actionLocked) load();
}

const btnHarvestAllEl = document.getElementById('btnHarvestAll');
if (btnHarvestAllEl) btnHarvestAllEl.addEventListener('click', harvestAll);
const btnVisitEl = document.getElementById('btnVisit');
if (btnVisitEl) btnVisitEl.addEventListener('click', visitNeighbor);
const nNextEl = document.getElementById('nNext');
if (nNextEl) nNextEl.addEventListener('click', visitNeighbor);
const nDoneEl = document.getElementById('nDone');
if (nDoneEl) nDoneEl.addEventListener('click', closeNeighbor);
const btnCloseSeedModal = document.getElementById('btnCloseSeedModal');
if (btnCloseSeedModal) btnCloseSeedModal.addEventListener('click', closeSeedPicker);
const btnCancelSeedModal = document.getElementById('btnCancelSeedModal');
if (btnCancelSeedModal) btnCancelSeedModal.addEventListener('click', closeSeedPicker);
const btnGoBuyFromPicker = document.getElementById('btnGoBuyFromPicker');
if (btnGoBuyFromPicker) {
  btnGoBuyFromPicker.addEventListener('click', function () {
    closeSeedPicker();
    openBuySeedModal();
  });
}
if (seedPickerModal) {
  seedPickerModal.addEventListener('click', function (e) {
    if (e.target === seedPickerModal) closeSeedPicker();
  });
}
const btnOpenBuySeed = document.getElementById('btnOpenBuySeed');
if (btnOpenBuySeed) btnOpenBuySeed.addEventListener('click', openBuySeedModal);
const btnCloseBuySeedModal = document.getElementById('btnCloseBuySeedModal');
if (btnCloseBuySeedModal) btnCloseBuySeedModal.addEventListener('click', closeBuySeedModal);
const btnDoneBuySeedModal = document.getElementById('btnDoneBuySeedModal');
if (btnDoneBuySeedModal) btnDoneBuySeedModal.addEventListener('click', closeBuySeedModal);
if (buySeedModal) {
  buySeedModal.addEventListener('click', function (e) {
    if (e.target === buySeedModal) closeBuySeedModal();
  });
}

const btnCloseFertModal = document.getElementById('btnCloseFertModal');
if (btnCloseFertModal) btnCloseFertModal.addEventListener('click', closeFertModal);
const btnConfirmFert = document.getElementById('btnConfirmFert');
if (btnConfirmFert) btnConfirmFert.addEventListener('click', applyFertilize);
if (fertModal) {
  fertModal.addEventListener('click', function (e) {
    if (e.target === fertModal) closeFertModal();
  });
}

async function load() {
  const r = await api('/farm/api/state', {});
  if (!r.ok) {
    if (r.unboundTg) {
      renderUnbound(r.error);
      return;
    }
    const grid = document.getElementById('grid');
    if (grid) { grid.innerHTML = ''; const d = document.createElement('div'); d.className = 'loading'; d.textContent = r.error || '加载失败'; grid.appendChild(d); }
    return;
  }
  state = r;
  render();
}

load();
setInterval(tickCountdowns, 1000);
setInterval(function () { if (!neighbor) load(); }, 30000);
