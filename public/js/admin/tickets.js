/* tickets.js — 后台工单工作台 */
(function () {
  const tkState = {
    page: 1,
    totalPages: 1,
    rows: [],
    selectedId: null,
  };

  function escHtml(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtTkTime(sql) {
    if (!sql) return '-';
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

  function statusBadge(st) {
    if (st === 'replied') return { text: '已回复', cls: 'adm-tk-badge-green' };
    if (st === 'closed') return { text: '已关闭', cls: 'adm-tk-badge-gray' };
    return { text: '待处理', cls: 'adm-tk-badge-amber' };
  }

  function applySummary(summary) {
    const s = summary || {};
    const openEl = document.getElementById('adm-tk-stat-open');
    const repEl = document.getElementById('adm-tk-stat-replied');
    const todayEl = document.getElementById('adm-tk-stat-today');
    const closedEl = document.getElementById('adm-tk-stat-closed');
    if (openEl) openEl.textContent = String(s.openCount || 0);
    if (repEl) repEl.textContent = String(s.repliedCount || 0);
    if (todayEl) todayEl.textContent = String(s.todayCount || 0);
    if (closedEl) closedEl.textContent = String(s.closedCount || 0);

    const badge = document.getElementById('admin-ticket-badge');
    if (badge) {
      const cnt = Number(s.openCount || 0);
      badge.textContent = cnt > 99 ? '99+' : String(cnt);
      badge.classList.toggle('hidden', cnt <= 0);
    }
  }

  async function refreshAdminTicketBadge() {
    try {
      const r = await fetch('/admin/api/tickets/summary', { cache: 'no-store' });
      const d = await r.json();
      if (r.ok && d.ok) applySummary(d.summary);
    } catch (_) {}
  }

  function renderAdminList() {
    const listEl = document.getElementById('adm-tk-list');
    if (!listEl) return;
    if (!tkState.rows.length) {
      listEl.innerHTML = '<div class="text-center text-gray-500 text-xs py-12">暂无符合条件的工单</div>';
      return;
    }

    listEl.innerHTML = tkState.rows.map((row) => {
      const st = statusBadge(row.status);
      const selected = Number(tkState.selectedId) === Number(row.id);
      return '<button type="button" class="adm-tk-row adm-tk-row-card' + (selected ? ' active' : '') + '" data-id="' + escHtml(row.id) + '">' +
        '<div class="flex items-center justify-between gap-2">' +
          '<span class="font-mono text-[11px] text-gray-400">' + escHtml(row.ticket_no) + '</span>' +
          '<div class="flex items-center gap-1.5">' +
            (row.unread_admin ? '<span class="w-2 h-2 rounded-full bg-rose-500" title="未读"></span>' : '') +
            '<span class="adm-tk-badge ' + st.cls + '">' + st.text + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="text-white text-xs font-semibold mt-1 truncate">' + escHtml(row.title) + '</div>' +
        '<div class="text-[11px] text-gray-300 mt-1 truncate">' + escHtml(row.last_message_preview || '') + '</div>' +
        '<div class="flex items-center justify-between gap-2 mt-1.5 text-[11px] text-gray-400">' +
          '<span>👤 ' + escHtml(row.user_username || ('#' + row.user_id)) + ' · ' + escHtml(row.categoryLabel || row.category) + '</span>' +
          '<span>' + escHtml(fmtTkTime(row.last_message_at)) + '</span>' +
        '</div>' +
      '</button>';
    }).join('');

    listEl.querySelectorAll('.adm-tk-row').forEach((btn) => {
      btn.addEventListener('click', () => openAdminTicketDetail(Number(btn.dataset.id)));
    });
  }

  function renderAdminDetail(ticket, messages) {
    tkState.selectedId = ticket.id;
    document.getElementById('adm-tk-empty')?.classList.add('hidden');
    const detail = document.getElementById('adm-tk-detail');
    if (detail) {
      detail.classList.remove('hidden');
      detail.classList.add('flex');
    }

    const st = statusBadge(ticket.status);
    document.getElementById('adm-tk-no').textContent = ticket.ticket_no;
    const stEl = document.getElementById('adm-tk-status-badge');
    stEl.textContent = st.text;
    stEl.className = 'adm-tk-badge ' + st.cls;
    document.getElementById('adm-tk-cat-badge').textContent = ticket.categoryLabel || ticket.category;
    document.getElementById('adm-tk-title').textContent = ticket.title;
    const isClosed = ticket.status === 'closed';
    document.getElementById('btn-adm-tk-close')?.classList.toggle('hidden', isClosed);
    document.getElementById('adm-tk-reply-box')?.classList.toggle('hidden', isClosed);
    const closedBanner = document.getElementById('adm-tk-closed-banner');
    if (closedBanner) {
      closedBanner.classList.toggle('hidden', !isClosed);
      if (isClosed) {
        const who = ticket.closed_by === 'admin' ? '管理员' : (ticket.closed_by === 'user' ? '用户' : '');
        const when = ticket.closed_at ? fmtTkTime(ticket.closed_at) : '';
        const meta = [who ? ('由' + who + '关闭') : '', when].filter(Boolean).join(' · ');
        closedBanner.textContent = meta ? ('该工单已关闭（' + meta + '）') : '该工单已关闭';
      }
    }

    const diag = ticket.diagnostic || {};
    const diagItems = [
      '<div>用户: <strong class="text-white">' + escHtml(ticket.user_username || ('#' + ticket.user_id)) + '</strong> (' + escHtml(diag.groupName || '-') + ')</div>',
      '<div>账号状态: ' + (ticket.user_is_frozen ? '<span class="text-rose-400">已冻结 (' + escHtml(ticket.user_freeze_reason || '-') + ')</span>' : '<span class="text-emerald-400">正常</span>') + ' · TG: ' + (ticket.userTgBound ? '已绑定' : '未绑定') + '</div>',
      '<div>剩余流量: <strong class="text-cyan-300">' + escHtml(diag.remainingText || '-') + '</strong> (已用 ' + escHtml(diag.usedText || '-') + ')</div>',
      '<div>环境: ' + escHtml(ticket.node_name || '未指定节点') + ' / ' + escHtml(ticket.client_app || '未选客户端') + '</div>',
    ];
    if (diag.lastSubUa) {
      diagItems.push('<div class="adm-tk-diag-wide" title="' + escHtml(diag.lastSubUa) + '">最近拉取 UA: ' + escHtml(diag.lastSubUa) + '</div>');
    }
    document.getElementById('adm-tk-diag').innerHTML = diagItems.join('');

    const msgBox = document.getElementById('adm-tk-messages');
    msgBox.innerHTML = (messages || []).map((m) => {
      const isAdmin = m.sender_type === 'admin';
      return '<div class="adm-tk-msg-row ' + (isAdmin ? 'is-admin' : 'is-user') + '">' +
        '<div class="text-[11px] text-gray-400 mb-1">' +
          (isAdmin ? '🛡️ ' + escHtml(m.sender_name || '管理员') : '👤 ' + escHtml(m.sender_name || ticket.user_username || '用户')) +
          ' · ' + escHtml(fmtTkTime(m.created_at)) +
        '</div>' +
        '<div class="adm-tk-msg-bubble ' + (isAdmin ? 'adm-tk-msg-admin' : 'adm-tk-msg-user') + '">' + escHtml(m.content) + '</div>' +
      '</div>';
    }).join('');
    msgBox.scrollTop = msgBox.scrollHeight;
    renderAdminList();
  }

  async function openAdminTicketDetail(id) {
    try {
      const r = await fetch('/admin/api/tickets/' + id, { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        showToast(d.error || '加载详情失败');
        return;
      }
      if (d.summary) applySummary(d.summary);
      const item = tkState.rows.find((x) => Number(x.id) === Number(id));
      if (item) item.unread_admin = 0;
      renderAdminDetail(d.ticket, d.messages);
    } catch (_) {
      showToast('网络错误');
    }
  }

  async function loadAdminTickets(page) {
    tkState.page = Math.max(1, Number(page) || 1);
    const status = document.getElementById('adm-tk-status')?.value || 'all';
    const category = document.getElementById('adm-tk-category')?.value || 'all';
    const search = document.getElementById('adm-tk-search')?.value?.trim() || '';
    const qs = new URLSearchParams({
      status,
      category,
      search,
      page: String(tkState.page),
    });
    try {
      const r = await fetch('/admin/api/tickets?' + qs.toString(), { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        showToast(d.error || '加载工单列表失败');
        return;
      }
      tkState.rows = d.rows || [];
      tkState.page = d.page || 1;
      tkState.totalPages = d.totalPages || 1;
      applySummary(d.summary);
      document.getElementById('adm-tk-total-text').textContent = '共 ' + (d.total || 0) + ' 条';
      renderAdminList();

      const pager = document.getElementById('adm-tk-pager');
      if (pager) {
        pager.innerHTML =
          '<span>第 ' + tkState.page + ' / ' + tkState.totalPages + ' 页</span>' +
          '<div class="flex gap-2">' +
            '<button type="button" id="adm-tk-prev" class="adm-tk-pager-btn" ' + (tkState.page <= 1 ? 'disabled' : '') + '>上一页</button>' +
            '<button type="button" id="adm-tk-next" class="adm-tk-pager-btn" ' + (tkState.page >= tkState.totalPages ? 'disabled' : '') + '>下一页</button>' +
          '</div>';
        document.getElementById('adm-tk-prev')?.addEventListener('click', () => loadAdminTickets(tkState.page - 1));
        document.getElementById('adm-tk-next')?.addEventListener('click', () => loadAdminTickets(tkState.page + 1));
      }

      if (tkState.selectedId && tkState.rows.some((x) => Number(x.id) === Number(tkState.selectedId))) {
        openAdminTicketDetail(tkState.selectedId);
      } else if (tkState.rows.length > 0 && !tkState.selectedId) {
        openAdminTicketDetail(tkState.rows[0].id);
      }
    } catch (_) {
      showToast('网络错误');
    }
  }

  async function sendAdminReply(closeAfter) {
    if (!tkState.selectedId) return;
    const inp = document.getElementById('adm-tk-reply-input');
    const content = inp?.value?.trim() || '';
    if (!content) {
      showToast('请先输入回复内容');
      return;
    }
    const btn1 = document.getElementById('btn-adm-tk-reply');
    const btn2 = document.getElementById('btn-adm-tk-reply-close');
    if (btn1) btn1.disabled = true;
    if (btn2) btn2.disabled = true;
    try {
      const r = await fetch('/admin/api/tickets/' + tkState.selectedId + '/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window._csrf || '' },
        body: JSON.stringify({ content, closeAfter: Boolean(closeAfter) }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        showToast(d.error || '回复失败');
        return;
      }
      inp.value = '';
      if (d.summary) applySummary(d.summary);
      showToast(closeAfter ? '✅ 已回复并关闭工单' : '✅ 回复已发送');
      renderAdminDetail(d.ticket, d.messages);
      loadAdminTickets(tkState.page);
    } catch (_) {
      showToast('网络错误');
    } finally {
      if (btn1) btn1.disabled = false;
      if (btn2) btn2.disabled = false;
    }
  }

  document.getElementById('btn-adm-tk-search')?.addEventListener('click', () => loadAdminTickets(1));
  document.getElementById('btn-adm-tk-refresh')?.addEventListener('click', () => loadAdminTickets(tkState.page));
  document.getElementById('adm-tk-status')?.addEventListener('change', () => loadAdminTickets(1));
  document.getElementById('adm-tk-category')?.addEventListener('change', () => loadAdminTickets(1));
  document.getElementById('adm-tk-search')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loadAdminTickets(1);
  });

  document.querySelectorAll('#adm-tk-quick-replies .adm-qr-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById('adm-tk-reply-input');
      if (inp) {
        inp.value = btn.dataset.tpl || '';
        inp.focus();
      }
    });
  });

  document.getElementById('btn-adm-tk-reply')?.addEventListener('click', () => sendAdminReply(false));
  document.getElementById('btn-adm-tk-reply-close')?.addEventListener('click', () => sendAdminReply(true));

  document.getElementById('btn-adm-tk-close')?.addEventListener('click', async () => {
    if (!tkState.selectedId) return;
    if (!await _confirm('确认关闭该工单？')) return;
    try {
      const r = await fetch('/admin/api/tickets/' + tkState.selectedId + '/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window._csrf || '' },
        body: '{}',
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        showToast(d.error || '关闭失败');
        return;
      }
      if (d.summary) applySummary(d.summary);
      showToast('✅ 工单已关闭');
      openAdminTicketDetail(tkState.selectedId);
      loadAdminTickets(tkState.page);
    } catch (_) {
      showToast('网络错误');
    }
  });

  window.loadAdminTickets = loadAdminTickets;
  window.refreshAdminTicketBadge = refreshAdminTicketBadge;

  refreshAdminTicketBadge();
  if (location.hash === '#tickets') loadAdminTickets(1);
})();
