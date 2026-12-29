(function () {
  const bootEl = document.getElementById('ticket-boot-data');
  let boot = { nodes: [], categories: [], csrfToken: '' };
  try {
    boot = JSON.parse(bootEl ? bootEl.textContent : '{}');
  } catch (_) {}

  const state = {
    tickets: [],
    summary: { openCount: 0, unreadCount: 0, activeTicket: null },
    categories: boot.categories || [],
    nodes: boot.nodes || [],
    filter: 'all',
    selectedId: null,
    selectedCategory: (boot.categories && boot.categories[0]) ? boot.categories[0].key : 'node',
    mode: 'empty',
  };

  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtTime(sql) {
    if (!sql) return '';
    const d = new Date(String(sql).includes('T') ? sql : String(sql).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return String(sql);
    return d.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  function statusMeta(st) {
    if (st === 'replied') return { text: '管理员已回复', cls: 'tk-pill-green' };
    if (st === 'closed') return { text: '已关闭', cls: 'tk-pill-gray' };
    return { text: '待处理', cls: 'tk-pill-amber' };
  }

  function setMobileDetailOpen(open) {
    const layout = document.getElementById('tk-layout');
    if (layout) layout.classList.toggle('is-detail-open', Boolean(open));
  }

  function showPane(mode) {
    state.mode = mode;
    document.getElementById('tk-empty-pane')?.classList.toggle('hidden', mode !== 'empty');
    document.getElementById('tk-create-pane')?.classList.toggle('hidden', mode !== 'create');
    const detailPane = document.getElementById('tk-detail-pane');
    if (detailPane) {
      detailPane.classList.toggle('hidden', mode !== 'detail');
      detailPane.classList.toggle('flex', mode === 'detail');
    }
  }

  function renderNodeOptions() {
    const sel = document.getElementById('tk-node-select');
    if (!sel) return;
    const opts = ['<option value="">不指定 / 全部节点</option>'];
    for (const n of state.nodes) {
      opts.push('<option value="' + esc(n.id) + '">' + esc(n.name) + (n.region ? ' (' + esc(n.region) + ')' : '') + '</option>');
    }
    sel.innerHTML = opts.join('');
  }

  function renderCategories() {
    const wrap = document.getElementById('tk-cat-pills');
    const tipsEl = document.getElementById('tk-self-check-tips');
    const extraEl = document.getElementById('tk-node-extra');
    if (!wrap || !tipsEl) return;

    wrap.innerHTML = state.categories.map((c) =>
      '<button type="button" class="tk-cat-pill' + (c.key === state.selectedCategory ? ' active' : '') + '" data-cat="' + esc(c.key) + '">' + esc(c.label) + '</button>'
    ).join('');

    wrap.querySelectorAll('.tk-cat-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedCategory = btn.dataset.cat;
        const cb = document.getElementById('tk-self-checked');
        if (cb) cb.checked = false;
        renderCategories();
      });
    });

    const cur = state.categories.find((c) => c.key === state.selectedCategory) || state.categories[0];
    if (cur) {
      tipsEl.innerHTML = (cur.selfCheckTips || []).map((t, i) => '<li>' + (i + 1) + '. ' + esc(t) + '</li>').join('');
      if (extraEl) extraEl.classList.toggle('hidden', !cur.needsNodeInfo);
    }
  }

  function renderList() {
    const listEl = document.getElementById('tk-list-body');
    const countEl = document.getElementById('tk-list-count');
    if (!listEl) return;

    const filtered = state.tickets.filter((t) => {
      if (state.filter === 'active') return t.status !== 'closed';
      if (state.filter === 'closed') return t.status === 'closed';
      return true;
    });
    if (countEl) countEl.textContent = filtered.length + ' 单';

    if (filtered.length === 0) {
      listEl.innerHTML = '<div class="tk-empty-msg">暂无符合条件的工单</div>';
      return;
    }

    listEl.innerHTML = filtered.map((t) => {
      const sm = statusMeta(t.status);
      const isSelected = state.mode === 'detail' && Number(state.selectedId) === Number(t.id);
      return '<button type="button" class="tk-item' + (isSelected ? ' active' : '') + '" data-id="' + esc(t.id) + '">' +
        '<div class="flex items-center justify-between gap-2">' +
          '<span class="font-mono text-[11px] text-gray-400">' + esc(t.ticket_no) + '</span>' +
          '<div class="flex items-center gap-1.5">' +
            (t.unread_user ? '<span class="w-2 h-2 rounded-full bg-rose-500" title="有未读回复"></span>' : '') +
            '<span class="tk-pill ' + sm.cls + '">' + sm.text + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="text-white text-xs font-semibold mt-1.5 truncate">' + esc(t.title) + '</div>' +
        '<div class="flex items-center justify-between gap-2 mt-1.5 text-[11px] text-gray-400">' +
          '<span>' + esc(t.categoryLabel || t.category) + '</span>' +
          '<span>' + esc(fmtTime(t.last_message_at)) + '</span>' +
        '</div>' +
      '</button>';
    }).join('');

    listEl.querySelectorAll('.tk-item').forEach((btn) => {
      btn.addEventListener('click', () => openTicketDetail(Number(btn.dataset.id)));
    });
  }

  function updateCreateModeBlocker() {
    const active = state.summary?.activeTicket;
    const blocker = document.getElementById('tk-active-blocker');
    const blockerText = document.getElementById('tk-active-blocker-text');
    const form = document.getElementById('tk-create-form');
    const newBtn = document.getElementById('btn-new-ticket');
    if (newBtn) {
      newBtn.textContent = active ? '查看进行中工单' : '+ 新建工单';
    }
    if (blocker && blockerText && form) {
      if (active) {
        blocker.classList.remove('hidden');
        blockerText.textContent = active.ticket_no + ' · ' + active.title + '（关闭当前工单后才能新建下一单）';
        form.classList.add('hidden');
      } else {
        blocker.classList.add('hidden');
        blockerText.textContent = '';
        form.classList.remove('hidden');
      }
    }
  }

  function renderDetail(ticket, messages) {
    state.selectedId = ticket.id;
    showPane('detail');
    setMobileDetailOpen(true);

    const sm = statusMeta(ticket.status);
    document.getElementById('tk-detail-no').textContent = ticket.ticket_no;
    const stEl = document.getElementById('tk-detail-status');
    stEl.textContent = sm.text;
    stEl.className = 'tk-pill ' + sm.cls;
    document.getElementById('tk-detail-cat').textContent = ticket.categoryLabel || ticket.category;
    document.getElementById('tk-detail-title').textContent = ticket.title;

    const metaParts = ['创建于 ' + fmtTime(ticket.created_at)];
    if (ticket.node_name) metaParts.push('节点: ' + ticket.node_name);
    if (ticket.client_app) metaParts.push('客户端: ' + ticket.client_app);
    document.getElementById('tk-detail-meta').innerHTML = metaParts.map((m) => '<span>' + esc(m) + '</span>').join('');

    const isClosed = ticket.status === 'closed';
    document.getElementById('btn-close-ticket')?.classList.toggle('hidden', isClosed);
    document.getElementById('tk-closed-banner')?.classList.toggle('hidden', !isClosed);
    const replyForm = document.getElementById('tk-reply-form');
    if (replyForm) replyForm.classList.toggle('hidden', isClosed);

    const box = document.getElementById('tk-messages-box');
    if (box) {
      box.innerHTML = (messages || []).map((m) => {
        const isUser = m.sender_type === 'user';
        return '<div class="tk-msg-row ' + (isUser ? 'is-user' : 'is-admin') + '">' +
          '<div class="text-[11px] text-gray-400 mb-1">' +
            (isUser ? '我' : '🛡️ ' + esc(m.sender_name || '管理员')) + ' · ' + esc(fmtTime(m.created_at)) +
          '</div>' +
          '<div class="tk-msg-bubble">' + esc(m.content) + '</div>' +
        '</div>';
      }).join('');
      box.scrollTop = box.scrollHeight;
    }
    renderList();
  }

  async function openTicketDetail(id) {
    try {
      const res = await fetch('/api/tickets/' + id, { cache: 'no-store' });
      const d = await res.json();
      if (!res.ok || !d.ok) {
        toast(d.error || '加载工单详情失败', 2500, 'error');
        return;
      }
      const item = state.tickets.find((t) => Number(t.id) === Number(id));
      if (item && item.unread_user) {
        item.unread_user = 0;
        if (state.summary && state.summary.unreadCount > 0) state.summary.unreadCount -= 1;
      }
      renderDetail(d.ticket, d.messages);
    } catch (_) {
      toast('网络错误，请重试', 2500, 'error');
    }
  }

  async function loadTickets(selectId) {
    try {
      const res = await fetch('/api/tickets', { cache: 'no-store' });
      const d = await res.json();
      if (!res.ok || !d.ok) {
        toast(d.error || '加载工单失败', 2500, 'error');
        return;
      }
      state.tickets = d.tickets || [];
      state.summary = d.summary || {};
      if (Array.isArray(d.categories) && d.categories.length) state.categories = d.categories;

      updateCreateModeBlocker();
      renderCategories();
      renderList();

      const targetId = selectId || (state.summary.activeTicket ? state.summary.activeTicket.id : null);
      if (targetId) {
        await openTicketDetail(targetId);
      } else if (state.tickets.length > 0 && state.mode === 'empty') {
        await openTicketDetail(state.tickets[0].id);
      } else if (state.tickets.length === 0) {
        showPane('create');
      }
    } catch (_) {
      toast('网络错误，无法加载工单', 2500, 'error');
    }
  }

  document.getElementById('btn-new-ticket')?.addEventListener('click', () => {
    if (state.summary?.activeTicket) {
      openTicketDetail(state.summary.activeTicket.id);
      return;
    }
    state.selectedId = null;
    showPane('create');
    setMobileDetailOpen(true);
    updateCreateModeBlocker();
    renderList();
  });

  document.getElementById('btn-jump-active')?.addEventListener('click', () => {
    if (state.summary?.activeTicket) openTicketDetail(state.summary.activeTicket.id);
  });

  document.getElementById('btn-mobile-back')?.addEventListener('click', () => {
    setMobileDetailOpen(false);
  });

  document.querySelectorAll('#tk-filter-bar .tk-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter || 'all';
      document.querySelectorAll('#tk-filter-bar .tk-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderList();
    });
  });

  document.getElementById('tk-content-input')?.addEventListener('input', (e) => {
    const c = document.getElementById('tk-content-count');
    if (c) c.textContent = (e.target.value || '').length + ' / 1000';
  });
  document.getElementById('tk-reply-input')?.addEventListener('input', (e) => {
    const c = document.getElementById('tk-reply-count');
    if (c) c.textContent = (e.target.value || '').length + ' / 1000';
  });

  document.getElementById('tk-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const selfChecked = Boolean(document.getElementById('tk-self-checked')?.checked);
    const title = document.getElementById('tk-title-input')?.value?.trim() || '';
    const content = document.getElementById('tk-content-input')?.value?.trim() || '';
    const nodeId = document.getElementById('tk-node-select')?.value || '';
    const clientApp = document.getElementById('tk-client-select')?.value || '';

    if (!selfChecked) { toast('请先勾选确认已完成常见问题排查', 2500, 'error'); return; }
    if (title.length < 4 || title.length > 80) { toast('标题长度需在 4 ~ 80 个字之间', 2500, 'error'); return; }
    if (content.length < 10 || content.length > 1000) { toast('问题描述需在 10 ~ 1000 个字之间', 2500, 'error'); return; }

    const btn = document.getElementById('btn-submit-ticket');
    const done = btnLoading(btn, '提交中...');
    try {
      const res = await fetch('/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': boot.csrfToken || '' },
        body: JSON.stringify({
          category: state.selectedCategory,
          selfChecked,
          nodeId: nodeId ? Number(nodeId) : null,
          clientApp,
          title,
          content,
        }),
      });
      const d = await res.json();
      if (!res.ok || !d.ok) {
        toast(d.error || '提交失败', 3000, 'error');
        if (d.code === 'ACTIVE_TICKET_EXISTS') await loadTickets(d.existingTicket?.id);
        return;
      }
      document.getElementById('tk-title-input').value = '';
      document.getElementById('tk-content-input').value = '';
      document.getElementById('tk-content-count').textContent = '0 / 1000';
      document.getElementById('tk-self-checked').checked = false;
      toast('✅ 工单已提交，管理员将收到通知');
      await loadTickets(d.ticket.id);
    } catch (_) {
      toast('网络错误，请重试', 2500, 'error');
    } finally {
      done();
    }
  });

  document.getElementById('tk-reply-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.selectedId) return;
    const input = document.getElementById('tk-reply-input');
    const content = input?.value?.trim() || '';
    if (content.length < 2 || content.length > 1000) {
      toast('回复内容需在 2 ~ 1000 个字之间', 2500, 'error');
      return;
    }
    const btn = document.getElementById('btn-send-reply');
    const done = btnLoading(btn, '发送中...');
    try {
      const res = await fetch('/api/tickets/' + state.selectedId + '/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': boot.csrfToken || '' },
        body: JSON.stringify({ content }),
      });
      const d = await res.json();
      if (!res.ok || !d.ok) {
        toast(d.error || '发送失败', 2800, 'error');
        return;
      }
      input.value = '';
      document.getElementById('tk-reply-count').textContent = '0 / 1000';
      toast('✅ 回复已发送');
      await loadTickets(state.selectedId);
    } catch (_) {
      toast('网络错误，请重试', 2500, 'error');
    } finally {
      done();
    }
  });

  document.getElementById('btn-close-ticket')?.addEventListener('click', async () => {
    if (!state.selectedId) return;
    const ok = await _confirm('确认已解决并关闭当前工单？\n关闭后该工单将转为只读归档，您随后即可新建下一条工单。');
    if (!ok) return;
    const btn = document.getElementById('btn-close-ticket');
    const done = btnLoading(btn, '关闭中...');
    try {
      const res = await fetch('/api/tickets/' + state.selectedId + '/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': boot.csrfToken || '' },
        body: '{}',
      });
      const d = await res.json();
      if (!res.ok || !d.ok) {
        toast(d.error || '关闭失败', 2500, 'error');
        return;
      }
      toast('✅ 工单已关闭');
      await loadTickets(state.selectedId);
    } catch (_) {
      toast('网络错误，请重试', 2500, 'error');
    } finally {
      done();
    }
  });

  renderNodeOptions();
  renderCategories();
  loadTickets();
})();
