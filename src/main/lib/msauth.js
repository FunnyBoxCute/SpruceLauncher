'use strict';

// 微软账号「内嵌登录窗口」授权码流程：
// 在启动器内打开微软官方登录页（oauth20_authorize.srf），拦截跳转到
// https://login.live.com/oauth20_desktop.srf?code=... 的授权码，再换取令牌。
// 相比设备码流程，这种方式支持「邮箱验证码 / 免密码」账号与密码账号，
// 因为它是完整的浏览器会话，而不是受限的设备码授权。

const { BrowserWindow, shell } = require('electron');
const A = require('./auth');

const CLIENT_ID = '00000000402b5328';
const SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';
const AUTHORIZE_URL = 'https://login.live.com/oauth20_authorize.srf';
const REDIRECT_URI = 'https://login.live.com/oauth20_desktop.srf';
const TOKEN_URL = 'https://login.live.com/oauth20_token.srf';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let loginWin = null;
let current = null; // { done(result), cancelled }

function buildAuthorizeUrl() {
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    scope: SCOPE,
    redirect_uri: REDIRECT_URI,
  });
  return `${AUTHORIZE_URL}?${q.toString()}`;
}

function matchRedirect(url) {
  if (!url || !/^https:\/\/login\.live\.com\/oauth20_desktop\.srf/i.test(url)) return null;
  try {
    const u = new URL(url);
    const code = u.searchParams.get('code');
    if (code) return { code };
    const error = u.searchParams.get('error');
    if (error) {
      return {
        error,
        errorDescription: u.searchParams.get('error_description') || '',
      };
    }
  } catch { /* 非预期地址，忽略 */ }
  return null;
}

function mapAuthError(result) {
  const err = String(result.error || '');
  const desc = String(result.errorDescription || '');
  if (err === 'access_denied') return '你取消了微软账号授权';
  if (err === 'interaction_required') return '微软要求额外验证，请重新打开登录窗口再试一次';
  if (/user interaction is required|could not be authenticated/i.test(desc)) {
    return '微软拒绝了这次登录，请重新打开登录窗口，并换用「邮箱验证码」或「密码」方式重新登录';
  }
  return desc || err || '微软登录失败';
}

function settle(result) {
  if (!current) return;
  const c = current;
  current = null;
  try { c.done(result); } catch { /* ignore */ }
  const w = loginWin;
  loginWin = null;
  if (w && !w.isDestroyed()) {
    try { w.close(); } catch { /* ignore */ }
  }
}

function isMicrosoftHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return /(^|\.)(live\.com|microsoft\.com|microsoftonline\.com|msftauth\.net|msauth\.net|aka\.ms|microsoftusercontent\.com)$/.test(host);
  } catch { return false; }
}

async function exchangeCode(code) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': UA,
    },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      code,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URI,
      scope: SCOPE,
    }).toString(),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = {}; }
  if (!res.ok || !data.access_token) {
    const e = new Error(mapAuthError({ error: data.error, errorDescription: data.error_description }));
    e.code = data.error ? String(data.error).toUpperCase() : 'MSA_TOKEN_FAILED';
    throw e;
  }
  return data; // { access_token, refresh_token, expires_in, ... }
}

/**
 * 打开内嵌微软登录窗口并开始授权。
 * 立即返回 { started: true }；后续进度/结果通过 onEvent 推送：
 *   { type: 'progress', message }
 *   { type: 'done', account }
 *   { type: 'cancelled' }
 *   { type: 'error', code, message }
 */
function startMicrosoftBrowserLogin(parent, onEvent) {
  if (loginWin && !loginWin.isDestroyed()) {
    throw new Error('已经打开了微软登录窗口，请先完成或关闭它');
  }
  const emit = (ev) => { try { if (onEvent) onEvent(ev); } catch { /* ignore */ } };

  const hasParent = Boolean(parent && !parent.isDestroyed());
  const win = new BrowserWindow({
    width: 520,
    height: 760,
    minWidth: 420,
    minHeight: 560,
    parent: hasParent ? parent : undefined,
    modal: hasParent,
    show: false,
    center: true,
    autoHideMenuBar: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: '登录微软账号',
    backgroundColor: '#ffffff',
    webPreferences: {
      partition: 'spruce-ms-login',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
    },
  });
  loginWin = win;
  const wc = win.webContents;
  try { wc.setUserAgent(UA); } catch { /* ignore */ }

  wc.setWindowOpenHandler(({ url }) => {
    if (isMicrosoftHost(url)) {
      try { wc.loadURL(url); } catch { /* ignore */ }
    } else if (/^https?:\/\//i.test(url)) {
      try { shell.openExternal(url); } catch { /* ignore */ }
    }
    return { action: 'deny' };
  });

  let resolveResult;
  const resultPromise = new Promise((resolve) => { resolveResult = resolve; });
  current = { done: resolveResult };

  const handleUrl = (url) => {
    const hit = matchRedirect(url);
    if (!hit) return false;
    settle(hit);
    return true;
  };
  wc.on('will-redirect', (e, url) => { if (handleUrl(url)) e.preventDefault(); });
  wc.on('will-navigate', (e, url) => { if (handleUrl(url)) e.preventDefault(); });
  wc.on('did-navigate', (_e, url) => { handleUrl(url); });
  wc.on('did-finish-load', () => {
    if (current) emit({ type: 'progress', message: '请在微软登录窗口中完成登录…' });
  });
  wc.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
    if (isMainFrame && code !== -3 && current) {
      settle({ error: 'network_error', errorDescription: `无法加载微软登录页面（${desc || code}）` });
    }
  });

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (loginWin === win) loginWin = null;
    if (current) settle({ canceled: true });
  });

  (async () => {
    try {
      emit({ type: 'progress', message: '正在打开微软登录窗口…' });
      wc.loadURL(buildAuthorizeUrl()).catch(() => { /* did-fail-load 会处理 */ });
      const result = await resultPromise;
      if (!result || result.canceled) {
        emit({ type: 'cancelled' });
        return;
      }
      if (result.error) {
        emit({ type: 'error', code: 'MSA_AUTH_ERROR', message: mapAuthError(result) });
        return;
      }
      emit({ type: 'progress', message: '登录成功，正在获取登录令牌…' });
      const msa = await exchangeCode(result.code);
      await A.completeMicrosoftLogin(msa, emit);
    } catch (err) {
      emit({ type: 'error', code: (err && err.code) || 'MSA_BROWSER_FAILED', message: (err && err.message) || String(err) });
    }
  })();

  return { started: true };
}

function cancelMicrosoftBrowserLogin() {
  if (current) {
    current.cancelled = true;
    settle({ canceled: true });
    return true;
  }
  return false;
}

function isBrowserLoginOpen() {
  return Boolean(loginWin && !loginWin.isDestroyed());
}

module.exports = {
  startMicrosoftBrowserLogin,
  cancelMicrosoftBrowserLogin,
  isBrowserLoginOpen,
};
