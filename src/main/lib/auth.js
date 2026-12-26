'use strict';

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const P = require('./paths');
const H = require('./http');
const S = require('./store');

const CLIENT_ID = '00000000402b5328';
const SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';
const DEVICE_CODE_URL = 'https://login.live.com/oauth20_connect.srf';
const TOKEN_URL = 'https://login.live.com/oauth20_token.srf';
const XBL_USER_URL = 'https://user.auth.xboxlive.com/user/authenticate';
const XSTS_URL = 'https://xsts.auth.xboxlive.com/xsts/authorize';
const MC_LOGIN_URL = 'https://api.minecraftservices.com/authentication/login_with_xbox';
const MC_PROFILE_URL = 'https://api.minecraftservices.com/minecraft/profile';
const AUTHLIB_LATEST = 'https://authlib-injector.yushi.moe/artifact/latest.json';

let activeFlow = null;

function now() { return Date.now(); }

async function postForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': H.UA,
    },
    body: new URLSearchParams(params).toString(),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { ok: res.ok, status: res.status, data };
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': H.UA,
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { ok: res.ok, status: res.status, data };
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': H.UA, ...headers },
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { ok: res.ok, status: res.status, data };
}

function dashed(uuid) {
  const s = String(uuid || '').replace(/-/g, '');
  if (s.length !== 32) return s;
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

function offlineUuid(name) {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return dashed(hex);
}

const AV = require('./avatar');

async function avatarInfo({ skinUrl = '', uuid = '' } = {}) {
  try {
    return await AV.resolveAvatar({ skinUrl, uuid, size: 96 });
  } catch {
    return { avatarUrl: '', skinUrl: skinUrl || '' };
  }
}

function pngInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) throw new Error('文件不是有效的 PNG');
  const sig = buf.subarray(0, 8).toString('hex');
  if (sig !== '89504e470d0a1a0a') throw new Error('文件不是有效的 PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function readSkinFile(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length > 2 * 1024 * 1024) throw new Error('皮肤文件不能超过 2MB');
  const info = pngInfo(buf);
  const ok = (info.width === 64 && info.height === 64) || (info.width === 64 && info.height === 32);
  if (!ok) throw new Error(`皮肤尺寸必须是 64×64 或 64×32，当前为 ${info.width}×${info.height}`);
  return {
    path: filePath,
    dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
    width: info.width,
    height: info.height,
    size: buf.length,
  };
}

function accountPublic(account) {
  return S.publicAccount(account);
}

function saveAccount(account) {
  const merged = {
    createdAt: now(),
    ...account,
    updatedAt: now(),
  };
  S.upsertAccount(merged);
  return merged;
}

// ---------------- Microsoft / Xbox ----------------

// 把微软 OAuth 错误翻译成可操作的中文提示。
// 典型场景：设备码流程配合「邮箱验证码 / 免密码」登录会被微软以 invalid_grant 拒绝，
// 必须在网页登录页选择「登录选项 → 使用密码」才能完成授权。
function msaErrorInfo(d) {
  const code = String((d && d.error) || '');
  const desc = String((d && d.error_description) || '');
  if (code === 'invalid_grant' && /user interaction is required|could not be authenticated/i.test(desc)) {
    return {
      code: 'PASSWORD_LOGIN_REQUIRED',
      message: '微软拒绝了这次登录：请改用微软账号密码登录（在登录页点击「登录选项 / Sign-in options」→「使用密码 / Use my password」），不要使用邮箱验证码或免密码方式。',
    };
  }
  if (code === 'invalid_grant') {
    return { code: 'INVALID_GRANT', message: '登录已失效或被微软拒绝，请重新获取登录代码再试一次' };
  }
  if (code === 'bad_verification_code') {
    return { code: 'BAD_VERIFICATION_CODE', message: '登录代码无效或已被使用，请重新获取代码' };
  }
  if (code === 'expired_token') {
    return { code: 'EXPIRED_TOKEN', message: '登录代码已过期，请重新获取' };
  }
  if (code === 'authorization_declined') {
    return { code: 'DECLINED', message: '你取消了登录' };
  }
  if (code === 'temporarily_unavailable' || code === 'server_error') {
    return { code: 'TEMPORARILY_UNAVAILABLE', message: '微软登录服务暂时繁忙，请稍后再试' };
  }
  return { code: code || 'MSA_ERROR', message: desc || code || '微软登录失败' };
}

function xboxErrorText(xerr) {
  const map = {
    2148916233: '该微软账号还没有创建 Xbox 档案，请先到 xbox.com 创建',
    2148916235: '该账号所在地区不支持 Xbox Live',
    2148916236: '需要在 Xbox 页面完成成人验证',
    2148916237: '需要在 Xbox 页面完成成人验证',
    2148916238: '这是儿童账号，需要加入家庭组后才能使用',
  };
  return map[Number(xerr)] || `Xbox 验证失败（XErr ${xerr}）`;
}

async function xboxUserAuth(msaToken) {
  let last;
  for (const prefix of ['t', 'd']) {
    const { ok, status, data } = await postJson(XBL_USER_URL, {
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: `${prefix}=${msaToken}`,
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    });
    if (ok && data.Token) {
      const uhs = data.DisplayClaims && data.DisplayClaims.xui && data.DisplayClaims.xui[0]
        ? data.DisplayClaims.xui[0].uhs : '';
      return { token: data.Token, uhs };
    }
    last = { status, data };
  }
  throw new Error(`Xbox Live 用户验证失败：${JSON.stringify(last && last.data)}`);
}

async function xstsAuth(xblToken) {
  const { ok, status, data } = await postJson(XSTS_URL, {
    Properties: { SandboxId: 'RETAIL', UserTokens: [xblToken] },
    RelyingParty: 'rp://api.minecraftservices.com/',
    TokenType: 'JWT',
  });
  if (!ok) {
    if (data && data.XErr) throw new Error(xboxErrorText(data.XErr));
    throw new Error(`XSTS 验证失败（HTTP ${status}）`);
  }
  const claim = data.DisplayClaims && data.DisplayClaims.xui && data.DisplayClaims.xui[0] || {};
  return { token: data.Token, uhs: claim.uhs, xuid: claim.xid || '' };
}

async function loginWithXbox(xstsToken, uhs) {
  const { ok, status, data } = await postJson(MC_LOGIN_URL, {
    identityToken: `XBL3.0 x=${uhs};${xstsToken}`,
  });
  if (!ok || !data.access_token) {
    throw new Error(`Minecraft 登录失败（HTTP ${status}）：${data && (data.errorMessage || data.error || '')}`);
  }
  return data;
}

async function getMinecraftProfile(accessToken) {
  const { ok, status, data } = await getJson(MC_PROFILE_URL, {
    Authorization: `Bearer ${accessToken}`,
  });
  if (status === 404) {
    const e = new Error('该微软账号没有购买 Minecraft Java 版，或档案尚未创建');
    e.code = 'NO_GAME';
    throw e;
  }
  if (!ok || !data.id) {
    const e = new Error(`获取 Minecraft 档案失败（HTTP ${status}）`);
    e.code = 'PROFILE_FAILED';
    throw e;
  }
  return data;
}

async function completeMicrosoft(msa, onEvent) {
  const xbl = await xboxUserAuth(msa.access_token);
  const xsts = await xstsAuth(xbl.token);
  const mc = await loginWithXbox(xsts.token, xsts.uhs);
  const profile = await getMinecraftProfile(mc.access_token);
  const uuid = dashed(profile.id);
  const av = await avatarInfo({ skinUrl: AV.skinUrlFromProfile(profile), uuid });
  const account = {
    id: `ms-${uuid}`,
    type: 'microsoft',
    name: profile.name,
    uuid,
    accessToken: mc.access_token,
    refreshToken: msa.refresh_token || '',
    expiresAt: now() + (Number(mc.expires_in) || 86400) * 1000,
    xuid: xsts.xuid,
    skinUrl: av.skinUrl,
    avatarUrl: av.avatarUrl,
  };
  const saved = saveAccount(account);
  if (onEvent) onEvent({ type: 'done', account: accountPublic(saved) });
  return accountPublic(saved);
}

async function startMicrosoftLogin(onEvent) {
  if (activeFlow) throw new Error('已有登录流程进行中');
  const { ok, data } = await postForm(DEVICE_CODE_URL, {
    client_id: CLIENT_ID,
    scope: SCOPE,
    response_type: 'device_code',
  });
  if (!ok || !data.device_code) {
    throw new Error(`获取微软登录代码失败：${data.error_description || data.error || '未知错误'}`);
  }
  const flow = {
    cancelled: false,
    deviceCode: data.device_code,
    interval: Math.max(5, Number(data.interval) || 5) * 1000,
    expiresAt: now() + (Number(data.expires_in) || 900) * 1000,
  };
  activeFlow = flow;
  const payload = {
    userCode: data.user_code,
    verificationUri: data.verification_uri || 'https://www.microsoft.com/link',
    expiresIn: Number(data.expires_in) || 900,
    interval: flow.interval,
  };
  if (onEvent) onEvent({ type: 'code', ...payload });

  (async () => {
    try {
      while (!flow.cancelled && now() < flow.expiresAt) {
        await H.sleep(flow.interval);
        if (flow.cancelled) break;
        const r = await postForm(TOKEN_URL, {
          client_id: CLIENT_ID,
          device_code: flow.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        });
        const d = r.data || {};
        if (d.access_token) {
          if (onEvent) onEvent({ type: 'progress', message: '登录成功，正在验证 Xbox 账号…' });
          await completeMicrosoft(d, onEvent);
          return;
        }
        if (d.error === 'authorization_pending') {
          if (onEvent) onEvent({ type: 'progress', message: '等待你在浏览器中完成登录…' });
          continue;
        }
        if (d.error === 'slow_down') {
          flow.interval += 5000;
          continue;
        }
        if (d.error === 'expired_token') {
          if (onEvent) onEvent({ type: 'error', code: 'EXPIRED_TOKEN', message: '登录代码已过期，请重新获取' });
          return;
        }
        if (d.error === 'authorization_declined') {
          if (onEvent) onEvent({ type: 'error', code: 'DECLINED', message: '你取消了登录' });
          return;
        }
        if (d.error) {
          const info = msaErrorInfo(d);
          if (onEvent) onEvent({ type: 'error', code: info.code, message: info.message });
          return;
        }
      }
      if (flow.cancelled) {
        if (onEvent) onEvent({ type: 'cancelled' });
      } else if (now() >= flow.expiresAt) {
        if (onEvent) onEvent({ type: 'error', message: '登录代码已过期，请重新获取' });
      }
    } catch (err) {
      if (onEvent) onEvent({ type: 'error', message: err.message });
    } finally {
      if (activeFlow === flow) activeFlow = null;
    }
  })();

  return payload;
}

function cancelMicrosoftLogin() {
  if (activeFlow) {
    activeFlow.cancelled = true;
    return true;
  }
  return false;
}

async function refreshMicrosoft(account) {
  if (!account.refreshToken) {
    const e = new Error('登录已过期，请重新使用微软账号登录');
    e.code = 'NEED_RELOGIN';
    throw e;
  }
  const { ok, data } = await postForm(TOKEN_URL, {
    client_id: CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: account.refreshToken,
    scope: SCOPE,
  });
  if (!ok || !data.access_token) {
    const e = new Error('微软登录已过期，请重新登录');
    e.code = 'NEED_RELOGIN';
    throw e;
  }
  const xbl = await xboxUserAuth(data.access_token);
  const xsts = await xstsAuth(xbl.token);
  const mc = await loginWithXbox(xsts.token, xsts.uhs);
  const profile = await getMinecraftProfile(mc.access_token);
  const uuid = dashed(profile.id);
  const skinUrl = AV.skinUrlFromProfile(profile) || account.skinUrl || '';
  // 本地头像已缓存且皮肤 URL 未变时直接复用，避免每次刷新都重新下载皮肤
  const avatarUrl = account.skinUrl === skinUrl && String(account.avatarUrl || '').startsWith('data:image/png')
    ? account.avatarUrl
    : (await avatarInfo({ skinUrl, uuid })).avatarUrl;
  const updated = {
    ...account,
    id: `ms-${uuid}`,
    name: profile.name,
    uuid,
    accessToken: mc.access_token,
    refreshToken: data.refresh_token || account.refreshToken,
    expiresAt: now() + (Number(mc.expires_in) || 86400) * 1000,
    xuid: xsts.xuid,
    skinUrl,
    avatarUrl,
  };
  saveAccount(updated);
  return updated;
}

async function completeMicrosoftLogin(msa, onEvent) {
  if (onEvent) onEvent({ type: 'progress', message: '登录成功，正在验证 Xbox 账号…' });
  return completeMicrosoft(msa, onEvent);
}

// ---------------- Authlib / Yggdrasil ----------------

function normalizeAuthlibServer(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('请填写 Authlib 服务器地址');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  s = s.replace(/\/+$/, '');
  s = s.replace(/\/(authserver|sessionserver)$/i, '');
  return s;
}

async function fetchAuthlibMeta(server) {
  const { ok, data } = await getJson(`${server}/`, { Accept: 'application/json' });
  if (!ok || !data || typeof data !== 'object') {
    throw new Error('无法获取 Authlib 服务器信息，请检查地址');
  }
  return data;
}

async function authlibLogin(serverInput, username, password) {
  const server = normalizeAuthlibServer(serverInput);
  if (!username || !password) throw new Error('请填写用户名和密码');
  let meta;
  try { meta = await fetchAuthlibMeta(server); } catch (err) { throw err; }
  const { ok, status, data } = await postJson(`${server}/authserver/authenticate`, {
    agent: { name: 'Minecraft', version: 1 },
    username,
    password,
    requestUser: true,
  });
  if (!ok || !data.accessToken) {
    const msg = data && (data.errorMessage || data.error) || `HTTP ${status}`;
    throw new Error(`Authlib 登录失败：${msg}`);
  }
  const profile = data.selectedProfile || (data.availableProfiles && data.availableProfiles[0]);
  if (!profile) throw new Error('该账号没有可用的游戏角色');
  const uuid = dashed(profile.id);
  let skinUrl = '';
  try {
    const pr = await getJson(`${server}/sessionserver/session/minecraft/profile/${profile.id}`);
    if (pr.ok && pr.data && Array.isArray(pr.data.properties)) {
      const tex = pr.data.properties.find((p) => p.name === 'textures');
      if (tex) {
        const decoded = JSON.parse(Buffer.from(tex.value, 'base64').toString('utf8'));
        skinUrl = decoded.textures && decoded.textures.SKIN && decoded.textures.SKIN.url || '';
      }
    }
  } catch { /* 皮肤不是必需的 */ }
  let prefetched = '';
  try { prefetched = Buffer.from(JSON.stringify(meta), 'utf8').toString('base64'); } catch { /* ignore */ }
  const av = await avatarInfo({ skinUrl, uuid });
  const account = {
    id: `authlib-${server.replace(/^https?:\/\//, '').replace(/[^\w.-]/g, '_')}-${uuid}`,
    type: 'authlib',
    name: profile.name || username,
    uuid,
    accessToken: data.accessToken,
    clientToken: data.clientToken || crypto.randomUUID(),
    expiresAt: 0,
    authlibServer: server,
    authlibPrefetched: prefetched,
    skinUrl: av.skinUrl || skinUrl,
    avatarUrl: av.avatarUrl,
  };
  const saved = saveAccount(account);
  return accountPublic(saved);
}

async function refreshAuthlib(account) {
  const server = account.authlibServer;
  const { ok, data } = await postJson(`${server}/authserver/refresh`, {
    accessToken: account.accessToken,
    clientToken: account.clientToken,
  });
  if (!ok || !data.accessToken) {
    const e = new Error('Authlib 登录已失效，请重新登录');
    e.code = 'NEED_RELOGIN';
    throw e;
  }
  const updated = {
    ...account,
    accessToken: data.accessToken,
    clientToken: data.clientToken || account.clientToken,
  };
  saveAccount(updated);
  return updated;
}

async function ensureAuthlibInjector(account, onProgress) {
  const latest = await H.json(AUTHLIB_LATEST);
  const version = latest.version || 'latest';
  const dir = P.ensureDir(path.join(P.dataRoot(), 'authlib-injector'));
  const jar = path.join(dir, `authlib-injector-${version}.jar`);
  const sha256 = latest.checksums && latest.checksums.sha256;
  if (!fs.existsSync(jar)) {
    if (onProgress) onProgress({ message: '下载 authlib-injector…' });
    await H.download(latest.download_url, jar, { sha256 });
  }
  let prefetched = account.authlibPrefetched;
  if (!prefetched) {
    try {
      const meta = await fetchAuthlibMeta(account.authlibServer);
      prefetched = Buffer.from(JSON.stringify(meta), 'utf8').toString('base64');
    } catch { /* 可以不带预取 */ }
  }
  return { jar, prefetched };
}

// ---------------- 离线 ----------------

function createOfflineAccount(name) {
  const clean = String(name || '').trim();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(clean)) {
    throw new Error('离线用户名需为 3-16 位字母、数字或下划线');
  }
  const uuid = offlineUuid(clean);
  const account = {
    id: `offline-${uuid}`,
    type: 'offline',
    name: clean,
    uuid,
    accessToken: '0',
    expiresAt: 0,
    avatarUrl: '',
  };
  const saved = saveAccount(account);
  return accountPublic(saved);
}

// ---------------- 皮肤 / 披风（微软正版） ----------------

const MC_SERVICES = 'https://api.minecraftservices.com';

function notSupportedError() {
  const e = new Error('该账号类型不支持在启动器内更换皮肤 / 披风，请到对应服务器网页操作');
  e.code = 'NOT_SUPPORTED';
  return e;
}

async function ensureMicrosoftToken(account) {
  if (!account || account.type !== 'microsoft') throw notSupportedError();
  if (!account.expiresAt || account.expiresAt - now() < 120000) {
    return refreshMicrosoft(account);
  }
  return account;
}

async function parseMcResponse(res) {
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return data;
}

async function mcRequest(account, path, options = {}, allowRetry = true) {
  let acc = await ensureMicrosoftToken(account);
  const headers = {
    'User-Agent': H.UA,
    Authorization: `Bearer ${acc.accessToken}`,
    ...(options.headers || {}),
  };
  let res = await fetch(`${MC_SERVICES}${path}`, { ...options, headers });
  if (res.status === 401 && allowRetry) {
    acc = await refreshMicrosoft(acc);
    res = await fetch(`${MC_SERVICES}${path}`, {
      ...options,
      headers: { ...headers, Authorization: `Bearer ${acc.accessToken}` },
    });
  }
  const data = await parseMcResponse(res);
  if (!res.ok) {
    const e = new Error(data.errorMessage || data.developerMessage || data.error || `HTTP ${res.status}`);
    e.code = res.status === 401 ? 'NEED_RELOGIN' : 'MC_API_ERROR';
    throw e;
  }
  return { data, account: acc };
}

async function syncProfile(account, profile) {
  const uuid = dashed((profile && profile.id) || account.uuid);
  const skinUrl = AV.skinUrlFromProfile(profile) || account.skinUrl || '';
  const av = await avatarInfo({ skinUrl, uuid });
  const updated = {
    ...account,
    uuid,
    name: (profile && profile.name) || account.name,
    skinUrl: av.skinUrl || skinUrl,
    avatarUrl: av.avatarUrl,
  };
  saveAccount(updated);
  return updated;
}

// 启动时后台修复仍使用第三方头像链接的历史账号，迁移为本地 data URL 头像（并发去重）
let repairAvatarsPromise = null;
function repairStoredAvatars() {
  if (repairAvatarsPromise) return repairAvatarsPromise;
  repairAvatarsPromise = doRepairStoredAvatars().finally(() => { repairAvatarsPromise = null; });
  return repairAvatarsPromise;
}

async function doRepairStoredAvatars() {
  const state = S.loadAccounts();
  let changed = false;
  for (const acc of state.accounts || []) {
    if (acc.type === 'offline') {
      if (acc.avatarUrl) {
        S.upsertAccount({ ...acc, avatarUrl: '' });
        changed = true;
      }
      continue;
    }
    if (!AV.needsRepair(acc)) continue;
    const plain = String(acc.uuid || '').replace(/-/g, '');
    const skinUrl = acc.skinUrl || await AV.skinUrlForUuid(plain);
    const av = await avatarInfo({ skinUrl, uuid: acc.uuid });
    if (av.avatarUrl) {
      S.upsertAccount({ ...acc, skinUrl: av.skinUrl || skinUrl, avatarUrl: av.avatarUrl });
      changed = true;
    }
  }
  return changed;
}

async function uploadSkin(account, filePath, variant = 'classic') {
  if (variant !== 'classic' && variant !== 'slim') {
    throw new Error('皮肤模型只能是 classic 或 slim');
  }
  readSkinFile(filePath); // 校验尺寸与格式
  const buf = fs.readFileSync(filePath);
  let acc = await ensureMicrosoftToken(account);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const form = new FormData();
    form.append('variant', variant);
    form.append('file', new Blob([buf], { type: 'image/png' }), 'skin.png');
    const res = await fetch(`${MC_SERVICES}/minecraft/profile/skins`, {
      method: 'POST',
      headers: { 'User-Agent': H.UA, Authorization: `Bearer ${acc.accessToken}` },
      body: form,
    });
    const data = await parseMcResponse(res);
    if (res.status === 401 && attempt === 0) {
      acc = await refreshMicrosoft(acc);
      continue;
    }
    if (!res.ok) {
      const e = new Error(data.errorMessage || data.developerMessage || data.error || `皮肤上传失败（HTTP ${res.status}）`);
      e.code = res.status === 401 ? 'NEED_RELOGIN' : 'MC_API_ERROR';
      throw e;
    }
    const updated = await syncProfile(acc, data);
    return { account: accountPublic(updated) };
  }
  throw new Error('皮肤上传失败');
}

async function resetSkin(account) {
  const { data, account: acc } = await mcRequest(account, '/minecraft/profile/skins/active', { method: 'DELETE' });
  const updated = await syncProfile(acc, data);
  return { account: accountPublic(updated) };
}

async function getCapes(account) {
  const { data } = await mcRequest(account, '/minecraft/profile');
  const list = Array.isArray(data.capes) ? data.capes : [];
  const capes = await Promise.all(list.map(async (c) => {
    const url = String(c.url || '').replace(/^http:/i, 'https:');
    const frontUrl = await AV.capeFrontDataUrl(url);
    return {
      id: c.id,
      alias: c.alias || c.id || '披风',
      state: c.state || 'INACTIVE',
      url,
      frontUrl,
    };
  }));
  return { capes, activeId: (capes.find((c) => c.state === 'ACTIVE') || {}).id || null };
}

async function setCape(account, capeId) {
  const options = capeId
    ? {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capeId }),
    }
    : { method: 'DELETE' };
  const { account: acc } = await mcRequest(account, '/minecraft/profile/capes/active', options);
  const result = await getCapes(acc);
  return result;
}

// ---------------- 对外 ----------------

async function ensureReady(account, onProgress) {
  if (!account) throw new Error('请先登录账号');
  let acc = account;
  if (acc.type === 'microsoft') {
    if (!acc.expiresAt || acc.expiresAt - now() < 120000) {
      if (onProgress) onProgress({ message: '正在刷新微软登录…' });
      acc = await refreshMicrosoft(acc);
    }
  } else if (acc.type === 'authlib') {
    const inj = await ensureAuthlibInjector(acc, onProgress);
    acc = { ...acc, authlibInjector: inj.jar, authlibPrefetched: inj.prefetched || acc.authlibPrefetched };
  }
  return acc;
}

module.exports = {
  CLIENT_ID,
  startMicrosoftLogin,
  cancelMicrosoftLogin,
  completeMicrosoftLogin,
  createOfflineAccount,
  authlibLogin,
  refreshAuthlib,
  ensureReady,
  refreshMicrosoft,
  uploadSkin,
  resetSkin,
  getCapes,
  setCape,
  readSkinFile,
  normalizeAuthlibServer,
  offlineUuid,
  dashed,
  repairStoredAvatars,
};
