'use strict';

(function () {
  const C = {};
  const modalStack = [];

  function toastRoot() {
    return document.getElementById('toastRoot');
  }

  function defaultToastDuration() {
    try {
      const st = window.App && window.App.state && window.App.state.settings;
      const n = Number(st && st.toastDuration);
      if (Number.isFinite(n) && n >= 500) return n;
    } catch { /* ignore */ }
    return 2000;
  }

  C.toast = function ({ type = 'info', title = '', text = '', duration = undefined, progress = false } = {}) {
    const root = toastRoot();
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.innerHTML = `
      <span class="toast-body">
        <span class="toast-title"></span>
        <span class="toast-text"></span>
        ${progress ? '<div class="progress-track" style="margin-top:8px;height:4px"><div class="progress-fill" style="width:0%"></div></div>' : ''}
      </span>
      <button type="button" class="toast-close" aria-label="关闭通知" title="关闭通知"><span data-icon="close" data-icon-size="12"></span></button>`;
    el.querySelector('.toast-title').textContent = title || '';
    el.querySelector('.toast-text').textContent = text || '';
    root.appendChild(el);
    // 主题包音效：通知按类型触发 notify / success / error（进度通知不触发）
    if (!progress) {
      try {
        if (window.Sfx) window.Sfx.play(type === 'error' ? 'error' : type === 'success' ? 'success' : 'notify');
      } catch { /* ignore */ }
    }
    let timer = null;
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      el.classList.add('out');
      setTimeout(() => el.remove(), 240);
    }
    mountIcons(el);
    const closeBtn = el.querySelector('.toast-close');
    if (closeBtn) closeBtn.addEventListener('click', (e) => { e.stopPropagation(); close(); });
    function update({ title: t, text: x, percent, type: ty } = {}) {
      if (t !== undefined) el.querySelector('.toast-title').textContent = t;
      if (x !== undefined) el.querySelector('.toast-text').textContent = x;
      if (ty) el.className = `toast toast-${ty}`;
      if (percent !== undefined) {
        const fill = el.querySelector('.progress-fill');
        if (fill) fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
      }
    }
    const dur = duration === undefined || duration === null ? defaultToastDuration() : Number(duration);
    if (dur > 0) timer = setTimeout(close, dur);
    return { el, close, update };
  };

  C.modal = function ({ title = '', sub = '', body = '', width = '', onMount = null, onClose = null, closeOnBackdrop = true } = {}) {
    const root = document.getElementById('modalRoot');
    const wrap = document.createElement('div');
    wrap.className = 'modal';
    wrap.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-card ${width === 'wide' ? 'wide' : ''}">
        <div class="modal-head">
          <div style="min-width:0">
            <h2 class="modal-title"></h2>
            <p class="modal-sub"></p>
          </div>
          <button class="modal-close" aria-label="关闭">×</button>
        </div>
        <div class="modal-body"></div>
      </div>`;
    wrap.querySelector('.modal-title').textContent = title;
    const subEl = wrap.querySelector('.modal-sub');
    subEl.textContent = sub || '';
    if (!sub) subEl.style.display = 'none';
    wrap.querySelector('.modal-body').innerHTML = body;
    root.appendChild(wrap);
    root.classList.add('open');

    const card = wrap.querySelector('.modal-card');
    let closed = false;
    function close(result) {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      wrap.classList.remove('open');
      wrap.classList.add('closing');
      setTimeout(() => {
        wrap.remove();
        if (!root.querySelector('.modal')) root.classList.remove('open');
      }, 260);
      if (onClose) onClose(result);
    }
    function onKey(e) {
      if (e.key === 'Escape' && root.lastElementChild === wrap) close();
    }
    wrap.querySelector('.modal-close').addEventListener('click', () => close());
    if (closeOnBackdrop) {
      wrap.querySelector('.modal-backdrop').addEventListener('click', () => close());
    }
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => wrap.classList.add('open'));
    if (onMount) onMount(card, close);
    return {
      card,
      close,
      setBody(html) { card.querySelector('.modal-body').innerHTML = html; },
      setSub(text) { subEl.textContent = text; subEl.style.display = text ? '' : 'none'; },
    };
  };

  C.confirm = function ({ title = '确认操作', text = '', okText = '确定', cancelText = '取消', danger = false } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const m = C.modal({
        title,
        body: `<p style="margin:0;color:var(--ink-2);font-size:11.5px;line-height:1.7">${window.U.esc(text)}</p>
          <div class="modal-actions">
            <button class="btn btn-ghost" data-confirm-cancel>${window.U.esc(cancelText)}</button>
            <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm-ok>${window.U.esc(okText)}</button>
          </div>`,
        onMount(card, close) {
          card.querySelector('[data-confirm-cancel]').addEventListener('click', () => close());
          card.querySelector('[data-confirm-ok]').addEventListener('click', () => { done = true; close(); resolve(true); });
        },
        onClose() { if (!done) resolve(false); },
        width: '',
      });
      return m;
    });
  };

  C.empty = function (_icon, title, text = '') {
    return `<div class="empty">
      <div class="empty-title">${window.U.esc(title)}</div>
      ${text ? `<div class="empty-text">${window.U.esc(text)}</div>` : ''}
    </div>`;
  };

  C.badge = function (text, cls = 'badge-old') {
    return `<span class="badge ${cls}">${window.U.esc(text)}</span>`;
  };

  C.loading = function (text = '加载中…') {
    return `<div class="empty"><span class="spinner" style="color:var(--green)"></span><div>${window.U.esc(text)}</div></div>`;
  };

  C.progressToast = function (title, text) {
    return C.toast({ type: 'info', title, text, duration: 0, progress: true });
  };

  C.contextMenu = function (x, y, items = []) {
    const old = document.getElementById('contextMenu');
    if (old) old.remove();
    const el = document.createElement('div');
    el.id = 'contextMenu';
    el.className = 'context-menu';
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('click', onDoc);
      document.removeEventListener('keydown', onKey);
      el.remove();
    }
    function onDoc(e) { if (!el.contains(e.target)) close(); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    for (const item of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = item.label;
      if (item.disabled) b.disabled = true;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        close();
        if (!item.disabled && item.action) item.action();
      });
      el.appendChild(b);
    }
    document.body.appendChild(el);
    const rect = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
    setTimeout(() => {
      document.addEventListener('click', onDoc);
      document.addEventListener('keydown', onKey);
    }, 0);
    return { close };
  };

  window.Components = C;
})();
