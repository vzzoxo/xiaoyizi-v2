/* admin/shop.js — 管理后台商品与订单管理 */
(function () {
  let state = {
    items: [],
    orders: [],
    ordersPage: 1,
    ordersPageSize: 20,
    ordersTotal: 0,
    editingItemId: null,
    cdkItemId: null,
    fulfillOrderId: null,
    poolItemId: null,
    poolItemName: '',
    poolPage: 1,
    poolRows: [],
    busy: false,
  };

  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function typeLabel(t) {
    if (t === 'farm_seed') return '农场种子';
    if (t === 'invite_code') return '邀请码';
    if (t === 'cdk') return '卡密(CDK)';
    return '人工发货';
  }
  function fmtTime(iso) {
    if (!iso) return '-';
    const raw = String(iso).trim();
    const norm = raw.includes('T') ? raw : (raw.replace(' ', 'T') + (raw.endsWith('Z') ? '' : 'Z'));
    const d = new Date(norm);
    if (Number.isNaN(d.getTime())) return raw;
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(d);
  }
  function csrf() { return window._csrf || ''; }
  function copyText(text, okMsg) {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => showToast(okMsg || '✅ 已复制')).catch(() => showToast('复制失败'));
  }

  function withBtnBusy(btn, fn) {
    return async () => {
      if (state.busy) return;
      state.busy = true;
      if (btn) btn.disabled = true;
      try {
        await fn();
      } catch (_) {
        showToast('网络错误，请稍后重试');
      } finally {
        state.busy = false;
        if (btn) btn.disabled = false;
      }
    };
  }

  function renderSummary(s) {
    if (!s) return;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('ashop-stat-items', s.itemCount ?? 0);
    set('ashop-stat-disabled', s.disabledItemCount > 0 ? `(已下架 ${s.disabledItemCount})` : '');
    set('ashop-stat-today', s.todayOrders ?? 0);
    set('ashop-stat-spent', (s.todaySpentGb ?? 0) + ' GB');
    set('ashop-stat-pending', s.pendingOrders ?? 0);

    const badge = document.getElementById('admin-shop-badge');
    if (badge) {
      const cnt = Number(s.pendingOrders || 0);
      badge.textContent = cnt > 99 ? '99+' : String(cnt);
      badge.classList.toggle('hidden', cnt <= 0);
    }
  }

  async function refreshShopBadge() {
    try {
      const r = await fetch('/admin/api/shop/summary', { cache: 'no-store' });
      const d = await r.json();
      if (r.ok && d.ok) renderSummary(d.summary);
    } catch (_) {}
  }

  function openModal(el) {
    if (!el) return;
    el.classList.remove('hidden');
  }
  function closeModal(el) {
    if (!el) return;
    el.classList.add('hidden');
  }

  function renderItems(items) {
    state.items = Array.isArray(items) ? items : [];
    const tbody = document.getElementById('ashop-items-tbody');
    if (!tbody) return;
    if (state.items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="py-6 text-center" style="color:var(--vp-text-faint)">暂无商品</td></tr>';
      return;
    }
    tbody.innerHTML = state.items.map(it => {
      const usesPool = it.type === 'cdk' || it.type === 'invite_code';
      const stockText = it.type === 'cdk'
        ? `${it.availableStock} 卡密`
        : it.type === 'invite_code'
          ? `${it.availableStock} 邀请码`
          : (it.stock < 0 ? '不限' : String(it.stock));
      const limitParts = [];
      if (it.dailyLimit > 0) limitParts.push(`日限 ${it.dailyLimit}`);
      if (it.totalLimit > 0) limitParts.push(`总限 ${it.totalLimit}`);
      if (limitParts.length === 0) limitParts.push('不限购');
      const limitSub = `单次≤${it.maxQty || 1} · 排序 ${it.sortOrder ?? 100}`;
      const statusBadge = it.enabled
        ? '<span class="vp-badge vp-badge-ok">上架中</span>'
        : '<span class="vp-badge vp-badge-neutral">已下架</span>';
      const pendingHint = it.pendingCount > 0
        ? `<div style="font-size:10.5px;color:#b45309">待发货 ${it.pendingCount} 单</div>`
        : '';
      const extraBtn = it.type === 'cdk'
        ? `<button type="button" class="vp-btn vp-btn-sm" data-ashop-cdk="${esc(it.id)}" data-ashop-name="${esc(it.name)}">导入卡密</button>`
        : it.type === 'invite_code'
          ? `<button type="button" class="vp-btn vp-btn-primary vp-btn-sm" data-ashop-gen-inv="${esc(it.id)}" data-ashop-name="${esc(it.name)}">生成邀请码</button>`
          : '';
      const poolBtn = usesPool
        ? `<button type="button" class="vp-btn vp-btn-sm" data-ashop-pool="${esc(it.id)}" data-ashop-name="${esc(it.name)}">库存码</button>`
        : '';
      return `<tr style="border-bottom:1px solid rgba(29,29,31,0.06)">
        <td class="py-2.5 pr-3 whitespace-nowrap"><strong>${esc(it.icon)} ${esc(it.name)}</strong><div style="font-size:11px;color:var(--vp-text-faint)" class="vp-mono">${esc(it.id)}</div>${pendingHint}</td>
        <td class="py-2.5 pr-3 whitespace-nowrap">${esc(typeLabel(it.type))}</td>
        <td class="py-2.5 pr-3 vp-mono whitespace-nowrap"><strong>${esc(it.priceGb)}</strong></td>
        <td class="py-2.5 pr-3 vp-mono whitespace-nowrap">${esc(stockText)} / ${esc(it.soldCount)}</td>
        <td class="py-2.5 pr-3 whitespace-nowrap"><div>${esc(limitParts.join(' · '))}</div><div style="font-size:10.5px;color:var(--vp-text-faint)" class="vp-mono">${esc(limitSub)}</div></td>
        <td class="py-2.5 pr-3 whitespace-nowrap">${statusBadge}</td>
        <td class="py-2.5 text-right whitespace-nowrap">
          <div style="display:flex;gap:6px;justify-content:flex-end;align-items:center;flex-wrap:nowrap">
            <button type="button" class="vp-btn vp-btn-sm" data-ashop-edit="${esc(it.id)}">编辑</button>
            ${extraBtn}
            ${poolBtn}
            <button type="button" class="vp-btn vp-btn-sm" data-ashop-toggle="${esc(it.id)}" data-cur-en="${it.enabled ? '1' : '0'}">${it.enabled ? '下架' : '上架'}</button>
            <button type="button" class="vp-btn vp-btn-danger vp-btn-sm" data-ashop-del="${esc(it.id)}" data-ashop-name="${esc(it.name)}" data-ashop-pending="${it.pendingCount || 0}">删除</button>
          </div>
        </td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('[data-ashop-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const it = state.items.find(x => x.id === btn.dataset.ashopEdit);
        if (it) openItemModal(it);
      });
    });

    tbody.querySelectorAll('[data-ashop-toggle]').forEach(btn => {
      btn.addEventListener('click', withBtnBusy(btn, async () => {
        const nextEn = btn.dataset.curEn !== '1';
        const r = await fetch('/admin/api/shop/items/' + encodeURIComponent(btn.dataset.ashopToggle), {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
          body: JSON.stringify({ enabled: nextEn }),
        }).then(x => x.json());
        if (r.ok) { showToast(nextEn ? '✅ 已上架' : '已下架'); renderItems(r.items); renderSummary(r.summary); }
        else showToast(r.error || '操作失败');
      }));
    });

    tbody.querySelectorAll('[data-ashop-gen-inv]').forEach(btn => {
      btn.addEventListener('click', withBtnBusy(btn, async () => {
        const raw = await window._prompt(`为「${btn.dataset.ashopName}」生成邀请码数量（1 - 1000）：`, { value: '100' });
        if (raw == null || raw === '') return;
        const count = Number(raw);
        if (!Number.isInteger(count) || count < 1 || count > 1000) return showToast('请输入 1 - 1000 的整数');
        const r = await fetch('/admin/api/shop/items/' + encodeURIComponent(btn.dataset.ashopGenInv) + '/generate-invites', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
          body: JSON.stringify({ count }),
        }).then(x => x.json());
        if (r.ok) { showToast(`✅ 已生成 ${r.added} 个邀请码（当前库存 ${r.available}）`); renderItems(r.items); renderSummary(r.summary); }
        else showToast(r.error || '生成失败');
      }));
    });

    tbody.querySelectorAll('[data-ashop-del]').forEach(btn => {
      btn.addEventListener('click', withBtnBusy(btn, async () => {
        const pendingCnt = Number(btn.dataset.ashopPending || 0);
        const warn = pendingCnt > 0 ? `\n⚠️ 注意：该商品当前仍有 ${pendingCnt} 笔待发货订单！` : '';
        const ok = await window._confirm(`确定删除商品「${btn.dataset.ashopName}」吗？${warn}\n未售出的卡密/邀请码库存将一并清理，历史订单保留。`);
        if (!ok) return;
        const r = await fetch('/admin/api/shop/items/' + encodeURIComponent(btn.dataset.ashopDel), {
          method: 'DELETE', headers: { 'X-CSRF-Token': csrf() },
        }).then(x => x.json());
        if (r.ok) { showToast('✅ 商品已删除'); renderItems(r.items); renderSummary(r.summary); }
        else showToast(r.error || '删除失败');
      }));
    });

    tbody.querySelectorAll('[data-ashop-cdk]').forEach(btn => {
      btn.addEventListener('click', () => openCdkModal(btn.dataset.ashopCdk, btn.dataset.ashopName));
    });

    tbody.querySelectorAll('[data-ashop-pool]').forEach(btn => {
      btn.addEventListener('click', () => openPoolModal(btn.dataset.ashopPool, btn.dataset.ashopName));
    });
  }

  function renderOrders(data) {
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    state.orders = rows;
    state.ordersTotal = Number(data?.total || 0);
    state.ordersPage = Number(data?.page || 1);
    state.ordersPageSize = Number(data?.pageSize || 20);

    const tbody = document.getElementById('ashop-orders-tbody');
    const pager = document.getElementById('ashop-orders-pager');
    if (!tbody) return;
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="py-6 text-center" style="color:var(--vp-text-faint)">暂无匹配订单</td></tr>';
      if (pager) pager.innerHTML = '';
      return;
    }
    tbody.innerHTML = rows.map(r => {
      const badge = r.status === 'pending'
        ? '<span class="vp-badge vp-badge-warn">待发货</span>'
        : r.status === 'delivered'
          ? '<span class="vp-badge vp-badge-ok">已发货</span>'
          : `<span class="vp-badge vp-badge-neutral">${esc(r.status)}</span>`;
      const action = r.status === 'pending'
        ? `<button type="button" class="vp-btn vp-btn-primary vp-btn-sm" data-ashop-fulfill="${r.id}">发货</button><button type="button" class="vp-btn vp-btn-sm" data-ashop-detail="${r.id}">详情</button>`
        : `<button type="button" class="vp-btn vp-btn-sm" data-ashop-detail="${r.id}">详情</button>`;
      return `<tr style="border-bottom:1px solid rgba(29,29,31,0.06)">
        <td class="py-2 pr-3 vp-mono whitespace-nowrap">${esc(r.orderNo)}</td>
        <td class="py-2 pr-3 whitespace-nowrap">${esc(r.username)}</td>
        <td class="py-2 pr-3 whitespace-nowrap">${esc(r.itemName)} × ${esc(r.qty)}</td>
        <td class="py-2 pr-3 vp-mono whitespace-nowrap">${esc(r.totalPriceGb)} GB</td>
        <td class="py-2 pr-3 whitespace-nowrap">${badge}</td>
        <td class="py-2 pr-3 vp-mono whitespace-nowrap" style="font-size:11px">${esc(fmtTime(r.createdAt))}</td>
        <td class="py-2 text-right whitespace-nowrap"><div style="display:flex;gap:6px;justify-content:flex-end">${action}</div></td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('[data-ashop-fulfill]').forEach(btn => {
      btn.addEventListener('click', () => {
        const order = state.orders.find(x => String(x.id) === btn.dataset.ashopFulfill);
        if (order) openFulfillModal(order);
      });
    });

    tbody.querySelectorAll('[data-ashop-detail]').forEach(btn => {
      btn.addEventListener('click', () => {
        const order = state.orders.find(x => String(x.id) === btn.dataset.ashopDetail);
        if (order) openDetailModal(order);
      });
    });

    if (pager) {
      const totalPages = Math.max(1, Math.ceil(state.ordersTotal / state.ordersPageSize));
      if (totalPages <= 1 && state.ordersTotal <= state.ordersPageSize) {
        pager.innerHTML = `<span style="font-size:11.5px;color:var(--vp-text-faint)">共 ${state.ordersTotal} 笔</span>`;
      } else {
        pager.innerHTML = `
          <button type="button" class="vp-btn vp-btn-sm" id="ashop-ord-prev" ${state.ordersPage <= 1 ? 'disabled' : ''}>上一页</button>
          <span class="vp-mono" style="font-size:12px;color:var(--vp-text-muted)">${state.ordersPage} / ${totalPages}（共 ${state.ordersTotal} 笔）</span>
          <button type="button" class="vp-btn vp-btn-sm" id="ashop-ord-next" ${state.ordersPage >= totalPages ? 'disabled' : ''}>下一页</button>
        `;
        document.getElementById('ashop-ord-prev')?.addEventListener('click', () => loadOrders(state.ordersPage - 1));
        document.getElementById('ashop-ord-next')?.addEventListener('click', () => loadOrders(state.ordersPage + 1));
      }
    }
  }

  async function loadOrders(page = 1) {
    const status = document.getElementById('ashop-order-filter')?.value || '';
    const q = document.getElementById('ashop-order-search')?.value?.trim() || '';
    const params = new URLSearchParams({ page: String(page), pageSize: String(state.ordersPageSize) });
    if (status) params.set('status', status);
    if (q) params.set('q', q);
    try {
      const ordersRes = await fetch('/admin/api/shop/orders?' + params.toString(), { cache: 'no-store' }).then(r => r.json());
      if (ordersRes.ok) renderOrders(ordersRes);
    } catch (_) {
      showToast('加载订单失败');
    }
  }

  async function loadAdminShop(orderPage = state.ordersPage) {
    try {
      const status = document.getElementById('ashop-order-filter')?.value || '';
      const q = document.getElementById('ashop-order-search')?.value?.trim() || '';
      const params = new URLSearchParams({ page: String(orderPage), pageSize: String(state.ordersPageSize) });
      if (status) params.set('status', status);
      if (q) params.set('q', q);
      const [itemsRes, ordersRes] = await Promise.all([
        fetch('/admin/api/shop/items', { cache: 'no-store' }).then(r => r.json()),
        fetch('/admin/api/shop/orders?' + params.toString(), { cache: 'no-store' }).then(r => r.json()),
      ]);
      if (itemsRes.ok) { renderSummary(itemsRes.summary); renderItems(itemsRes.items); }
      if (ordersRes.ok) renderOrders(ordersRes);
    } catch (_) {
      showToast('加载商品数据失败');
    }
  }
  window.loadAdminShop = loadAdminShop;

  document.getElementById('btn-shop-refresh')?.addEventListener('click', () => loadAdminShop(state.ordersPage));
  document.getElementById('ashop-order-filter')?.addEventListener('change', () => loadOrders(1));
  let searchTimer = null;
  document.getElementById('ashop-order-search')?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadOrders(1), 250);
  });

  // ───────── 新增 / 编辑商品弹窗 ─────────
  const itemModal = document.getElementById('ashop-item-modal');
  const typeSel = document.getElementById('ashop-f-type');
  function syncModalTypeFields(isEdit) {
    const t = typeSel?.value || 'invite_code';
    const invExtra = document.getElementById('ashop-f-invite-extra');
    const initWrap = document.getElementById('ashop-f-init-count-wrap');
    const stockWrap = document.getElementById('ashop-f-stock-wrap');
    const priceRow = document.getElementById('ashop-f-price-row');
    const iconInp = document.getElementById('ashop-f-icon');
    const usesPool = t === 'invite_code' || t === 'cdk';
    if (invExtra) {
      invExtra.style.display = t === 'invite_code' ? 'grid' : 'none';
      invExtra.style.gridTemplateColumns = isEdit ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))';
    }
    if (initWrap) initWrap.style.display = isEdit ? 'none' : 'block';
    if (stockWrap) stockWrap.style.display = usesPool ? 'none' : 'block';
    if (priceRow) priceRow.style.gridTemplateColumns = usesPool ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))';
    if (!isEdit && iconInp && (iconInp.value === '📦' || iconInp.value === '🎟️')) {
      iconInp.value = t === 'invite_code' ? '🎟️' : '📦';
    }
  }
  typeSel?.addEventListener('change', () => syncModalTypeFields(Boolean(state.editingItemId)));

  function resetItemForm() {
    state.editingItemId = null;
    document.getElementById('ashop-item-modal-title').textContent = '新增商品';
    document.getElementById('ashop-item-save').textContent = '创建商品';
    document.getElementById('ashop-f-name').value = '';
    typeSel.disabled = false;
    typeSel.value = 'invite_code';
    document.getElementById('ashop-f-icon').value = '🎟️';
    document.getElementById('ashop-f-price').value = '100';
    document.getElementById('ashop-f-stock').value = '-1';
    document.getElementById('ashop-f-sort').value = '100';
    document.getElementById('ashop-f-daily').value = '1';
    document.getElementById('ashop-f-total').value = '0';
    document.getElementById('ashop-f-maxqty').value = '1';
    document.getElementById('ashop-f-init-count').value = '100';
    document.getElementById('ashop-f-ttl-days').value = '30';
    document.getElementById('ashop-f-desc').value = '';
    syncModalTypeFields(false);
  }

  function openItemModal(item) {
    if (!item) {
      resetItemForm();
      openModal(itemModal);
      return;
    }
    state.editingItemId = item.id;
    document.getElementById('ashop-item-modal-title').textContent = `编辑商品（${item.id}）`;
    document.getElementById('ashop-item-save').textContent = '保存修改';
    document.getElementById('ashop-f-name').value = item.name || '';
    typeSel.value = item.type || 'manual';
    typeSel.disabled = true;
    document.getElementById('ashop-f-icon').value = item.icon || '📦';
    document.getElementById('ashop-f-price').value = String(item.priceGb ?? 0);
    document.getElementById('ashop-f-stock').value = String(item.stock ?? -1);
    document.getElementById('ashop-f-sort').value = String(item.sortOrder ?? 100);
    document.getElementById('ashop-f-daily').value = String(item.dailyLimit ?? 0);
    document.getElementById('ashop-f-total').value = String(item.totalLimit ?? 0);
    document.getElementById('ashop-f-maxqty').value = String(item.maxQty ?? 1);
    document.getElementById('ashop-f-ttl-days').value = String(item.config?.ttlDays ?? 30);
    document.getElementById('ashop-f-desc').value = item.description || '';
    syncModalTypeFields(true);
    openModal(itemModal);
  }

  document.getElementById('btn-shop-new-item')?.addEventListener('click', () => openItemModal(null));
  document.getElementById('ashop-item-close')?.addEventListener('click', () => closeModal(itemModal));
  document.getElementById('ashop-item-cancel')?.addEventListener('click', () => closeModal(itemModal));
  itemModal?.addEventListener('click', (e) => { if (e.target === itemModal) closeModal(itemModal); });

  const saveItemBtn = document.getElementById('ashop-item-save');
  saveItemBtn?.addEventListener('click', withBtnBusy(saveItemBtn, async () => {
    const isEdit = Boolean(state.editingItemId);
    const itemType = typeSel?.value || 'manual';
    const priceRaw = document.getElementById('ashop-f-price')?.value;
    if (priceRaw === '' || !Number.isFinite(Number(priceRaw)) || Number(priceRaw) < 0) {
      return showToast('请输入有效的价格（≥ 0）');
    }
    const payload = {
      name: document.getElementById('ashop-f-name')?.value?.trim(),
      icon: document.getElementById('ashop-f-icon')?.value?.trim() || (itemType === 'invite_code' ? '🎟️' : '📦'),
      priceGb: Number(priceRaw),
      dailyLimit: Number(document.getElementById('ashop-f-daily')?.value || 0),
      totalLimit: Number(document.getElementById('ashop-f-total')?.value || 0),
      maxQty: Number(document.getElementById('ashop-f-maxqty')?.value || 1),
      sortOrder: Number(document.getElementById('ashop-f-sort')?.value ?? 100),
      description: document.getElementById('ashop-f-desc')?.value?.trim() || '',
    };
    if (!payload.name) return showToast('请输入商品名称');
    if (itemType !== 'invite_code' && itemType !== 'cdk') {
      const stockRaw = document.getElementById('ashop-f-stock')?.value;
      payload.stock = stockRaw === '' ? -1 : Number(stockRaw);
    }
    if (itemType === 'invite_code') {
      const ttlRaw = document.getElementById('ashop-f-ttl-days')?.value;
      payload.ttlDays = ttlRaw === '' ? 30 : Number(ttlRaw);
    }

    if (!isEdit) {
      payload.type = itemType;
      payload.category = itemType === 'invite_code' ? 'invite' : 'virtual';
      if (itemType === 'invite_code') {
        payload.initialCount = Number(document.getElementById('ashop-f-init-count')?.value || 0);
      }
    }

    const url = isEdit
      ? '/admin/api/shop/items/' + encodeURIComponent(state.editingItemId)
      : '/admin/api/shop/items';
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify(payload),
    }).then(x => x.json());
    if (r.ok) {
      if (isEdit) {
        showToast('✅ 商品已更新');
      } else {
        showToast(r.generated > 0 ? `✅ 商品已创建，并生成 ${r.generated} 个邀请码` : '✅ 商品已创建');
        resetItemForm();
      }
      closeModal(itemModal);
      renderItems(r.items);
      renderSummary(r.summary);
    } else {
      showToast(r.error || (isEdit ? '更新失败' : '创建失败'));
    }
  }));

  // ───────── 批量导入卡密弹窗（按行解析，避免破坏含空格/逗号的卡密） ─────────
  const cdkModal = document.getElementById('ashop-cdk-modal');
  const cdkInput = document.getElementById('ashop-cdk-input');
  const cdkCount = document.getElementById('ashop-cdk-count');
  function updateCdkCount() {
    const lines = String(cdkInput?.value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (cdkCount) cdkCount.textContent = `当前 ${lines.length} 条`;
  }
  function openCdkModal(itemId, itemName) {
    state.cdkItemId = itemId;
    document.getElementById('ashop-cdk-title').textContent = `导入卡密 · ${itemName}`;
    if (cdkInput) cdkInput.value = '';
    updateCdkCount();
    openModal(cdkModal);
  }
  cdkInput?.addEventListener('input', updateCdkCount);
  document.getElementById('ashop-cdk-close')?.addEventListener('click', () => closeModal(cdkModal));
  document.getElementById('ashop-cdk-cancel')?.addEventListener('click', () => closeModal(cdkModal));
  cdkModal?.addEventListener('click', (e) => { if (e.target === cdkModal) closeModal(cdkModal); });

  const cdkSaveBtn = document.getElementById('ashop-cdk-save');
  cdkSaveBtn?.addEventListener('click', withBtnBusy(cdkSaveBtn, async () => {
    const raw = String(cdkInput?.value || '');
    const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!lines.length) return showToast('请至少输入一条卡密');
    const r = await fetch('/admin/api/shop/items/' + encodeURIComponent(state.cdkItemId) + '/cdk', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify({ codes: lines }),
    }).then(x => x.json());
    if (r.ok) {
      const skipText = r.skipped > 0 ? `，跳过重复 ${r.skipped} 条` : '';
      showToast(`✅ 新增 ${r.added} 条${skipText}（当前可用 ${r.available}）`);
      closeModal(cdkModal);
      if (r.items) renderItems(r.items);
      if (r.summary) renderSummary(r.summary);
    } else {
      showToast(r.error || '导入失败');
    }
  }));

  // ───────── 人工发货弹窗 ─────────
  const fulfillModal = document.getElementById('ashop-fulfill-modal');
  function openFulfillModal(order) {
    state.fulfillOrderId = order.id;
    document.getElementById('ashop-fulfill-title').textContent = `订单发货 · ${order.orderNo}`;
    document.getElementById('ashop-fulfill-meta').textContent = `${order.username} · ${order.itemName} × ${order.qty}（${order.totalPriceGb} GB）`;
    document.getElementById('ashop-fulfill-content').value = '';
    document.getElementById('ashop-fulfill-note').value = order.adminNote || '';
    openModal(fulfillModal);
  }
  document.getElementById('ashop-fulfill-close')?.addEventListener('click', () => closeModal(fulfillModal));
  document.getElementById('ashop-fulfill-cancel')?.addEventListener('click', () => closeModal(fulfillModal));
  fulfillModal?.addEventListener('click', (e) => { if (e.target === fulfillModal) closeModal(fulfillModal); });

  const fulfillSaveBtn = document.getElementById('ashop-fulfill-save');
  fulfillSaveBtn?.addEventListener('click', withBtnBusy(fulfillSaveBtn, async () => {
    const delivery = document.getElementById('ashop-fulfill-content')?.value?.trim();
    const adminNote = document.getElementById('ashop-fulfill-note')?.value?.trim() || '';
    if (!delivery) return showToast('请输入发货内容');
    const r = await fetch('/admin/api/shop/orders/' + state.fulfillOrderId + '/fulfill', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify({ delivery, adminNote }),
    }).then(x => x.json());
    if (r.ok) {
      showToast('✅ 已完成发货');
      closeModal(fulfillModal);
      if (r.summary) renderSummary(r.summary);
      loadOrders(state.ordersPage);
    } else {
      showToast(r.error || '发货失败');
    }
  }));

  // ───────── 订单详情弹窗 ─────────
  const detailModal = document.getElementById('ashop-order-detail-modal');
  function openDetailModal(order) {
    const p = order.payload || {};
    const statusText = order.status === 'pending' ? '待发货' : order.status === 'delivered' ? '已发货' : order.status;
    let payloadHtml = '';
    if (order.itemType === 'invite_code') {
      const codes = Array.isArray(p.codes) && p.codes.length ? p.codes : (p.code ? [p.code] : []);
      if (codes.length) {
        payloadHtml = `<div class="vp-sub-surface" style="margin-top:10px;padding:10px;display:flex;flex-direction:column;gap:6px">
          <div style="font-size:11px;color:var(--vp-text-faint)">发放邀请码（${codes.length} 个）${p.expiresAt ? ' · 有效期至 ' + esc(fmtTime(p.expiresAt)) : ''}</div>
          ${codes.map(c => `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><code class="vp-mono" style="font-weight:700;color:#15803d;word-break:break-all">${esc(c)}</code><button type="button" class="vp-btn vp-btn-sm" data-copy-val="${esc(c)}">复制</button></div>`).join('')}
        </div>`;
      }
    } else if (order.itemType === 'cdk' && Array.isArray(p.codes) && p.codes.length) {
      payloadHtml = `<div class="vp-sub-surface" style="margin-top:10px;padding:10px;display:flex;flex-direction:column;gap:6px">
        <div style="font-size:11px;color:var(--vp-text-faint)">发放卡密（${p.codes.length} 条）</div>
        ${p.codes.map(c => `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><code class="vp-mono" style="font-weight:600;word-break:break-all">${esc(c)}</code><button type="button" class="vp-btn vp-btn-sm" data-copy-val="${esc(c)}">复制</button></div>`).join('')}
      </div>`;
    } else if (order.itemType === 'farm_seed') {
      payloadHtml = `<div class="vp-sub-surface" style="margin-top:10px;padding:10px">种子已入账：<strong>${esc(p.cropEmoji || '')} ${esc(p.cropName || '')} × ${esc(order.qty)}</strong></div>`;
    } else if (p.delivery) {
      payloadHtml = `<div class="vp-sub-surface" style="margin-top:10px;padding:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
          <span style="font-size:11px;color:var(--vp-text-faint)">发货内容</span>
          <button type="button" class="vp-btn vp-btn-sm" data-copy-val="${esc(p.delivery)}">复制</button>
        </div>
        <pre class="vp-mono" style="margin:0;white-space:pre-wrap;word-break:break-all;font-size:12px;color:#1d1d1f">${esc(p.delivery)}</pre>
      </div>`;
    } else if (p.note) {
      payloadHtml = `<div class="vp-sub-surface" style="margin-top:10px;padding:10px">${esc(p.note)}</div>`;
    }

    const body = document.getElementById('ashop-detail-body');
    body.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 12px">
        <div><span style="color:var(--vp-text-faint)">订单号：</span><span class="vp-mono">${esc(order.orderNo)}</span></div>
        <div><span style="color:var(--vp-text-faint)">状态：</span><strong>${esc(statusText)}</strong></div>
        <div><span style="color:var(--vp-text-faint)">用户：</span>${esc(order.username)}</div>
        <div><span style="color:var(--vp-text-faint)">类型：</span>${esc(typeLabel(order.itemType))}</div>
        <div><span style="color:var(--vp-text-faint)">商品：</span>${esc(order.itemName)} × ${esc(order.qty)}</div>
        <div><span style="color:var(--vp-text-faint)">实扣流量：</span><span class="vp-mono">${esc(order.totalPriceGb)} GB</span></div>
        <div><span style="color:var(--vp-text-faint)">下单时间：</span><span class="vp-mono">${esc(fmtTime(order.createdAt))}</span></div>
        <div><span style="color:var(--vp-text-faint)">发货时间：</span><span class="vp-mono">${esc(order.fulfilledAt ? fmtTime(order.fulfilledAt) : '-')}</span></div>
      </div>
      ${order.adminNote ? `<div style="margin-top:10px"><span style="color:var(--vp-text-faint)">管理员备注：</span>${esc(order.adminNote)}</div>` : ''}
      ${payloadHtml}
    `;
    body.querySelectorAll('[data-copy-val]').forEach(b => {
      b.addEventListener('click', () => copyText(b.dataset.copyVal, '✅ 已复制'));
    });
    openModal(detailModal);
  }
  document.getElementById('ashop-detail-close')?.addEventListener('click', () => closeModal(detailModal));
  document.getElementById('ashop-detail-ok')?.addEventListener('click', () => closeModal(detailModal));
  detailModal?.addEventListener('click', (e) => { if (e.target === detailModal) closeModal(detailModal); });

  // ───────── 卡密 / 邀请码池弹窗 ─────────
  const poolModal = document.getElementById('ashop-pool-modal');
  const poolFilter = document.getElementById('ashop-pool-filter');
  async function loadPool(page = 1) {
    if (!state.poolItemId) return;
    state.poolPage = page;
    const status = poolFilter?.value || 'available';
    const listEl = document.getElementById('ashop-pool-list');
    const pagerEl = document.getElementById('ashop-pool-pager');
    try {
      const r = await fetch(`/admin/api/shop/items/${encodeURIComponent(state.poolItemId)}/pool?status=${encodeURIComponent(status)}&page=${page}&pageSize=50`, { cache: 'no-store' }).then(x => x.json());
      if (!r.ok) { showToast(r.error || '加载失败'); return; }
      state.poolRows = r.rows || [];
      document.getElementById('ashop-pool-meta').textContent = `共 ${r.total} 条`;
      if (!state.poolRows.length) {
        listEl.innerHTML = '<div class="py-8 text-center" style="font-size:12.5px;color:var(--vp-text-faint)">暂无记录</div>';
        pagerEl.innerHTML = '';
        return;
      }
      listEl.innerHTML = state.poolRows.map(row => {
        const badge = row.status === 'available'
          ? '<span class="vp-badge vp-badge-ok">未售出</span>'
          : '<span class="vp-badge vp-badge-neutral">已售出</span>';
        const meta = row.status === 'claimed'
          ? `<span style="font-size:11px;color:var(--vp-text-faint)">${esc(row.claimedUsername || '')} · ${esc(fmtTime(row.claimedAt))}</span>`
          : `<span style="font-size:11px;color:var(--vp-text-faint)">${esc(fmtTime(row.createdAt))}</span>`;
        const delBtn = row.status === 'available'
          ? `<button type="button" class="vp-btn vp-btn-danger vp-btn-sm" data-pool-del="${row.id}">删除</button>`
          : '';
        return `<div class="vp-sub-surface" style="padding:8px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <code class="vp-mono" style="font-size:12px;font-weight:600;word-break:break-all">${esc(row.code)}</code>
              ${badge}
            </div>
            <div style="margin-top:2px">${meta}</div>
          </div>
          <div style="display:flex;gap:6px">
            <button type="button" class="vp-btn vp-btn-sm" data-pool-copy="${esc(row.code)}">复制</button>
            ${delBtn}
          </div>
        </div>`;
      }).join('');
      listEl.querySelectorAll('[data-pool-copy]').forEach(b => {
        b.addEventListener('click', () => copyText(b.dataset.poolCopy, '✅ 已复制'));
      });
      listEl.querySelectorAll('[data-pool-del]').forEach(b => {
        b.addEventListener('click', withBtnBusy(b, async () => {
          const ok = await window._confirm('确定删除这条未售出库存码吗？');
          if (!ok) return;
          const dr = await fetch(`/admin/api/shop/items/${encodeURIComponent(state.poolItemId)}/pool/${b.dataset.poolDel}`, {
            method: 'DELETE', headers: { 'X-CSRF-Token': csrf() },
          }).then(x => x.json());
          if (dr.ok) {
            showToast(`✅ 已删除（当前库存 ${dr.available}）`);
            if (dr.items) renderItems(dr.items);
            if (dr.summary) renderSummary(dr.summary);
            loadPool(state.poolPage);
          } else {
            showToast(dr.error || '删除失败');
          }
        }));
      });
      const totalPages = Math.max(1, Math.ceil((r.total || 0) / (r.pageSize || 50)));
      if (totalPages <= 1) {
        pagerEl.innerHTML = '';
      } else {
        pagerEl.innerHTML = `
          <button type="button" class="vp-btn vp-btn-sm" id="ashop-pool-prev" ${page <= 1 ? 'disabled' : ''}>上一页</button>
          <span class="vp-mono" style="font-size:12px;color:var(--vp-text-muted)">${page} / ${totalPages}</span>
          <button type="button" class="vp-btn vp-btn-sm" id="ashop-pool-next" ${page >= totalPages ? 'disabled' : ''}>下一页</button>
        `;
        document.getElementById('ashop-pool-prev')?.addEventListener('click', () => loadPool(page - 1));
        document.getElementById('ashop-pool-next')?.addEventListener('click', () => loadPool(page + 1));
      }
    } catch (_) {
      showToast('加载库存池失败');
    }
  }
  function openPoolModal(itemId, itemName) {
    state.poolItemId = itemId;
    state.poolItemName = itemName;
    document.getElementById('ashop-pool-title').textContent = `库存明细 · ${itemName}`;
    if (poolFilter) poolFilter.value = 'available';
    openModal(poolModal);
    loadPool(1);
  }
  poolFilter?.addEventListener('change', () => loadPool(1));
  document.getElementById('ashop-pool-copy-all')?.addEventListener('click', () => {
    const joined = state.poolRows.map(r => r.code).join('\n');
    if (!joined) return showToast('当前页无可复制内容');
    copyText(joined, `✅ 已复制 ${state.poolRows.length} 条`);
  });
  document.getElementById('ashop-pool-close')?.addEventListener('click', () => closeModal(poolModal));
  poolModal?.addEventListener('click', (e) => { if (e.target === poolModal) closeModal(poolModal); });

  // 首屏刷一次角标；若直接停留在 #shop，补触发完整加载
  refreshShopBadge();
  if (location.hash.slice(1) === 'shop') {
    loadAdminShop(1);
  }
})();
