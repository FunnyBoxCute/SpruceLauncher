'use strict';

(function () {
  const U = {};

  U.$ = (sel, root = document) => root.querySelector(sel);
  U.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  U.esc = function (value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  U.attr = function (value) {
    return U.esc(value).replace(/`/g, '&#96;');
  };

  U.formatBytes = function (bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  };

  U.formatNumber = function (n) {
    const v = Number(n) || 0;
    if (v >= 1e8) return `${(v / 1e8).toFixed(1)} 亿`;
    if (v >= 1e4) return `${(v / 1e4).toFixed(1)} 万`;
    return String(v);
  };

  U.formatDate = function (value, withTime = false) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
    const p = (x) => String(x).padStart(2, '0');
    const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return withTime ? `${date} ${p(d.getHours())}:${p(d.getMinutes())}` : date;
  };

  U.timeAgo = function (value) {
    const t = typeof value === 'number' ? value : new Date(value).getTime();
    if (!t) return '—';
    const diff = Date.now() - t;
    if (diff < 60e3) return '刚刚';
    if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
    if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} 小时前`;
    if (diff < 30 * 86400e3) return `${Math.floor(diff / 86400e3)} 天前`;
    return U.formatDate(t);
  };

  U.debounce = function (fn, ms = 250) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), ms);
    };
  };

  U.throttle = function (fn, ms = 120) {
    let last = 0;
    let timer = null;
    return function (...args) {
      const now = Date.now();
      if (now - last >= ms) {
        last = now;
        fn.apply(this, args);
      } else {
        clearTimeout(timer);
        timer = setTimeout(() => {
          last = Date.now();
          fn.apply(this, args);
        }, ms - (now - last));
      }
    };
  };

  U.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  U.errText = function (err) {
    let msg = err && err.message ? err.message : String(err || '未知错误');
    msg = msg.replace(/^Error invoking remote method '[^']+':\s*/i, '');
    msg = msg.replace(/^Error:\s*/i, '');
    return msg;
  };

  U.loaderName = function (loader) {
    return ({ vanilla: '原版', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt', optifine: 'OptiFine', liteloader: 'LiteLoader', cleanroom: 'Cleanroom', horizon: 'Horizon', bedrock: '基岩版' })[loader] || loader || '原版';
  };

  U.typeName = function (type) {
    return ({ release: '正式版', snapshot: '快照', old_beta: '旧 Beta', old_alpha: '旧 Alpha' })[type] || type || '未知';
  };

  U.typeClass = function (type) {
    if (type === 'release') return 'badge-release';
    if (type === 'snapshot') return 'badge-snapshot';
    return 'badge-old';
  };

  U.versionLabel = function (v) {
    if (!v) return '未选择';
    if (v.loader === 'vanilla') return v.id;
    return `${U.loaderName(v.loader)} ${v.loaderVersion || ''}`.trim();
  };

  U.renderAvatar = function (account, sizeClass = '') {
    const letter = account && account.name ? account.name.slice(0, 1).toUpperCase() : '?';
    const img = account && account.avatarUrl
      ? `<img src="${U.attr(account.avatarUrl)}" alt="" loading="lazy" data-letter="${U.attr(letter)}">`
      : '';
    return `<span class="avatar ${sizeClass}">${img || `<span class="avatar-letter">${U.esc(letter)}</span>`}</span>`;
  };

  U.debounceScroll = function (el, fn, ms = 80) {
    let timer = null;
    el.addEventListener('scroll', () => {
      clearTimeout(timer);
      timer = setTimeout(fn, ms);
    }, { passive: true });
  };

  U.isWindows = () => /win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent);

  // 是否为正式版 1.8 以下的版本（与主进程 legacy.isBelow18Version 规则一致，用于 Beta模式 启动前提示）
  U.isBelow18Version = function (id, meta) {
    const vid = String(id || '').trim();
    const info = meta || {};
    if (typeof info.below18 === 'boolean') return info.below18;
    const base = info._spruceBaseVersion;
    if (base && base !== vid && U.isBelow18Version(base, null)) return true;
    if (info.inheritsFrom && info.inheritsFrom !== vid && U.isBelow18Version(info.inheritsFrom, null)) return true;
    const type = String(info.type || '');
    if (type === 'old_beta' || type === 'old_alpha') return true;
    const sm = /^(\d{2})w(\d{2})[a-z]$/i.exec(vid);
    if (sm) return Number(sm[1]) < 14;
    const m = /^(\d+)\.(\d+)(?:[._-]|$)/.exec(vid);
    if (m) {
      const maj = Number(m[1]);
      const min = Number(m[2]);
      if (maj === 1) return min < 8;
      if (maj > 1) return false;
    }
    if (/^(?:rd-|c\d|a\d|b\d|inf-\d|infdev|indev|alpha|beta|classic|survival)/i.test(vid)) return true;
    const rt = Date.parse(info.releaseTime || info._releaseTime || '');
    if (Number.isFinite(rt) && rt > 0) return rt < Date.parse('2014-09-02T00:00:00Z');
    return false;
  };

  U.copyText = async function (text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  };

  window.U = U;
})();
