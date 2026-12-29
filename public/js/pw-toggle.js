(() => {
  'use strict';

  const EYE_OPEN_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2.06 12.35a1 1 0 0 1 0-.7C3.42 7.56 7.36 4.5 12 4.5s8.58 3.06 9.94 7.15a1 1 0 0 1 0 .7C20.58 16.44 16.64 19.5 12 19.5s-8.58-3.06-9.94-7.15Z"/>' +
    '<circle cx="12" cy="12" r="3"/>' +
    '</svg>';

  const EYE_OFF_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M9.88 9.88A3 3 0 0 0 14.12 14.12"/>' +
    '<path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c4.64 0 8.58 3.06 9.94 7.15a1 1 0 0 1 0 .7 10.5 10.5 0 0 1-1.92 3.31"/>' +
    '<path d="M6.61 6.61A10.48 10.48 0 0 0 2.06 11.65a1 1 0 0 0 0 .7C3.42 16.44 7.36 19.5 12 19.5a9.74 9.74 0 0 0 5.39-1.61"/>' +
    '<line x1="2" y1="2" x2="22" y2="22"/>' +
    '</svg>';

  function shouldSkip(input) {
    if (!input || input.dataset.pwToggleInit === '1') return true;
    if (input.dataset.noPwToggle !== undefined) return true;
    const parent = input.parentElement;
    if (!parent) return true;
    // Skip inputs that already have a dedicated toggle button (e.g. settings.ejs / email-register.ejs)
    if (parent.querySelector('[data-toggle-pw], .vp-pw-eye')) return true;
    return false;
  }

  function attachToggle(input) {
    if (shouldSkip(input)) return;
    input.dataset.pwToggleInit = '1';
    input.classList.add('vp-pw-input');

    const parent = input.parentElement;
    let host = parent;
    if (!parent.classList.contains('vp-auth-input-wrap') && !parent.classList.contains('vp-pw-wrap')) {
      const wrap = document.createElement('span');
      wrap.className = 'vp-pw-wrap';
      parent.insertBefore(wrap, input);
      wrap.appendChild(input);
      host = wrap;
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vp-pw-eye';
    btn.setAttribute('aria-label', '显示密码');
    btn.setAttribute('aria-pressed', 'false');
    btn.title = '显示密码';
    btn.innerHTML = EYE_OPEN_SVG;

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const willShow = input.type === 'password';
      const pos = typeof input.selectionStart === 'number' ? input.selectionStart : null;
      input.type = willShow ? 'text' : 'password';
      btn.innerHTML = willShow ? EYE_OFF_SVG : EYE_OPEN_SVG;
      const label = willShow ? '隐藏密码' : '显示密码';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('aria-pressed', willShow ? 'true' : 'false');
      btn.title = label;
      try {
        input.focus({ preventScroll: true });
        if (pos !== null) input.setSelectionRange(pos, pos);
      } catch (_) {}
    });

    host.appendChild(btn);
  }

  function enhanceAll(root = document) {
    root.querySelectorAll('input[type="password"]').forEach(attachToggle);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => enhanceAll());
  } else {
    enhanceAll();
  }
})();
