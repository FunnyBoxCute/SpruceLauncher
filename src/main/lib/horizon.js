'use strict';

/**
 * Horizon（Rust 版我的世界 / RUST MC）接入层。
 *
 * 思路：官方启动器 horizon-launcher 自带完整的命令行（versions / install / play / mods / packs / instance），
 * 由它负责下载游戏构建、校验签名、准备资源、登录账号与启动游戏。我们只负责：
 *   - 下载并校验官方启动器运行时（便携 zip + 官方 SHA256SUMS）
 *   - 把「Rust版MC <日期>」登记成云杉的一个普通版本（版本目录里放一个带 horizon 字段的 json 标记）
 *   - 启动时调用官方 CLI 的 play，模组 / 光影安装调用官方 CLI 的 mods install / packs on
 *   - 模组目录读取 https://horizon-rust.github.io/horizon-mods/index.json 做本地搜索与详情
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const P = require('./paths');
const Cancel = require('./cancel');
const { getConfig } = require('./store');

const REPO = 'horizon-rust/horizon';
const RELEASES_BASE = `https://api.github.com/repos/${REPO}/releases`;
const INDEX_URL = 'https://horizon-rust.github.io/horizon-mods/index.json';
const GAME_BASE = '26.4.1';
const VERSION_PREFIX = 'Horizon-';

// GitHub 加速镜像：与自动更新（selfupdate.js）共用同一组默认前缀；设置项 updateProxy 非空时优先自定义前缀。
const MIRROR_PREFIXES = [
  'https://hk.gh-proxy.com/',
  'https://cdn.gh-proxy.com/',
  'https://edgeone.gh-proxy.com/',
  'https://gh-proxy.com/',
  'https://ghfast.top/',
];

function mirrorPrefix() {
  const cfg = getConfig() || {};
  const s = String(cfg.updateProxy || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  return s.endsWith('/') ? s : `${s}/`;
}

/** 下载候选地址：GitHub 资源走自定义前缀或内置镜像，最后回退官方直连；其它域名原样返回 */
function mirrorCandidates(url) {
  const src = String(url || '');
  if (!src) return [];
  if (!/^https:\/\/(?:github\.com|objects\.githubusercontent\.com|raw\.githubusercontent\.com)\//i.test(src)) return [src];
  const out = [];
  const push = (u) => { if (u && !out.includes(u)) out.push(u); };
  const custom = mirrorPrefix();
  if (custom) push(`${custom}${src}`);
  else for (const prefix of MIRROR_PREFIXES) push(`${prefix}${src}`);
  push(src);
  return out;
}

const KIND_LABELS = {
  mod: '模组', 'native-mod': '原生模组', shader: '光影', shaderpack: '光影',
  resourcepack: '资源包', modpack: '整合包', datapack: '数据包',
};

// ---------------- 基础工具 ----------------

function stripAnsi(s) {
  return String(s || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

function cleanCliError(stderr, stdout) {
  const pick = (t) => stripAnsi(t).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const lines = pick(stderr);
  if (lines.length) {
    const last = lines.filter((l) => !/^error:\s*$/i.test(l)).pop() || lines[lines.length - 1];
    return last.replace(/^error:\s*/i, '');
  }
  const out = pick(stdout);
  return out.length ? out[out.length - 1] : '';
}

function parseJsonLoose(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const i = t.search(/[[{]/);
  if (i < 0) return null;
  try { return JSON.parse(t.slice(i)); } catch { return null; }
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function mb(n) {
  return (Number(n || 0) / 1048576).toFixed(1);
}

/** Electron 主进程里 Node fetch 可能连不上 GitHub，优先用 Chromium 的 net.fetch，再回退全局 fetch */
async function rawFetch(url, { timeout = 30000, signal: outerSignal, headers } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const onOuterAbort = () => ctrl.abort();
  if (outerSignal) {
    if (outerSignal.aborted) ctrl.abort();
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    const init = { signal: ctrl.signal };
    if (headers) init.headers = headers;
    let net = null;
    try { net = require('electron').net; } catch { /* 非 Electron 环境（离线测试） */ }
    if (net && typeof net.fetch === 'function') {
      try { return await net.fetch(url, init); } catch (err) { if (outerSignal && outerSignal.aborted) throw err; /* 回退全局 fetch */ }
    }
    return await fetch(url, init);
  } finally {
    clearTimeout(timer);
    if (outerSignal) { try { outerSignal.removeEventListener('abort', onOuterAbort); } catch { /* ignore */ } }
  }
}

async function fetchJsonWithRetry(url, { attempts = 5, timeout = 15000 } = {}) {
  let lastErr = null;
  for (let i = 0; i < attempts; i += 1) {
    Cancel.check();
    try {
      const res = await rawFetch(url, { timeout, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SpruceLauncher' } });
      if (!res.ok) {
        const e = new Error(res.status === 403 ? 'GitHub 拒绝了请求（HTTP 403，可能触发了访问频率限制，请稍后再试）' : `HTTP ${res.status}`);
        e.status = res.status;
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw e;
        lastErr = e;
      } else {
        return await res.json();
      }
    } catch (err) {
      lastErr = err;
      if (err && err.status && err.status >= 400 && err.status < 500 && err.status !== 429) break;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 800));
  }
  const msg = lastErr && lastErr.message ? lastErr.message : String(lastErr);
  if (/abort|timeout|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|connect/i.test(msg)) {
    throw new Error('无法连接 Horizon 更新服务（网络超时或被拦截），请检查网络或代理后重试');
  }
  throw new Error(`获取 Horizon 信息失败：${msg}`);
}

/**
 * 下载文件：写到 <dest>.part，失败自动重试并断点续传（GitHub Release 资产支持 Range），
 * 全部收完再原子改名为 dest。返回 { size }。
 */
async function downloadFile(url, dest, { onProgress, timeout = 900000, attempts = 5, label = 'Horizon 运行时' } = {}) {
  P.ensureDir(path.dirname(dest));
  const tmp = `${dest}.part`;
  let lastErr = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    Cancel.check();
    if (attempt > 0) await new Promise((r) => setTimeout(r, 900 * attempt));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let ws = null;
    try {
      let start = 0;
      try { start = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0; } catch { start = 0; }
      const headers = {};
      if (start > 0) headers.Range = `bytes=${start}-`;
      const res = await rawFetch(url, { timeout: 30000, signal: ctrl.signal, headers: Object.keys(headers).length ? headers : undefined });
      if (res.status === 416) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        lastErr = new Error('续传范围无效，重新下载');
        try { if (res.body && res.body.cancel) await res.body.cancel(); } catch { /* ignore */ }
        continue;
      }
      if (!res.ok) {
        const e = new Error(`下载失败（HTTP ${res.status}）`);
        e.fatal = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        throw e;
      }
      const append = start > 0 && res.status === 206;
      if (!append) start = 0;
      const len = Number(res.headers.get('content-length') || 0);
      let total = 0;
      const cr = res.headers.get('content-range');
      const m = cr && /\/(\d+)\s*$/.exec(cr);
      if (m) total = Number(m[1]);
      else if (len) total = start + len;
      ws = fs.createWriteStream(tmp, { flags: append ? 'a' : 'w' });
      const reader = res.body.getReader();
      let received = start;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (!ws.write(Buffer.from(value))) await new Promise((r) => ws.once('drain', r));
        if (onProgress) onProgress({ received, total: total || received });
        if (Cancel.isCancelled && Cancel.isCancelled()) {
          ws.destroy();
          try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
          throw Cancel.makeError('已取消下载');
        }
      }
      await new Promise((resolve, reject) => { ws.on('error', reject); ws.end(() => resolve()); });
      ws = null;
      if (total && received < total) throw new Error(`连接中断（已收 ${mb(received)} / ${mb(total)} MB）`);
      if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
      fs.renameSync(tmp, dest);
      return { size: received, total };
    } catch (err) {
      try { if (ws) ws.destroy(); } catch { /* ignore */ }
      if (Cancel.isCancelError && Cancel.isCancelError(err)) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        throw err;
      }
      lastErr = err && err.name === 'AbortError' ? new Error('下载超时') : err;
      if (err && err.fatal) break;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`下载${label}失败：${(lastErr && lastErr.message) || lastErr || '未知错误'}`);
}

/** 依次尝试镜像 / 自定义前缀 / 官方直连读取文本（SHA256SUMS 等小文件） */
async function fetchTextWithMirrors(url, { timeout = 20000, attempts = 2 } = {}) {
  for (const cand of mirrorCandidates(url)) {
    for (let i = 0; i < attempts; i += 1) {
      Cancel.check();
      try {
        const res = await rawFetch(cand, { timeout });
        if (res && res.ok) {
          const text = await res.text();
          if (text && text.trim()) return text;
        }
      } catch (err) {
        if (Cancel.isCancelError && Cancel.isCancelError(err)) throw err;
      }
    }
  }
  return '';
}

/**
 * 通过镜像候选依次下载到 dest：每个候选校验 SHA-256（若提供），失败/内容不对就换下一个镜像，
 * 最后回退 GitHub 官方直连。返回 { size, mirror }。
 */
async function downloadWithMirrors(url, dest, { expectedSha = '', onProgress, label = 'Horizon 运行时', attempts = 2, timeout = 900000 } = {}) {
  const candidates = mirrorCandidates(url);
  let lastErr = null;
  for (const cand of candidates) {
    Cancel.check();
    try {
      await downloadFile(cand, dest, { onProgress, attempts, timeout, label });
      if (expectedSha) {
        const actual = sha256File(dest);
        if (actual !== expectedSha) {
          throw new Error(`SHA-256 校验失败（期望 ${expectedSha.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`);
        }
      }
      const size = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
      return { size, mirror: cand !== url };
    } catch (err) {
      if (Cancel.isCancelError && Cancel.isCancelError(err)) throw err;
      lastErr = err;
      try { fs.rmSync(`${dest}.part`, { force: true }); } catch { /* ignore */ }
      try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
    }
  }
  throw lastErr || new Error(`下载${label}失败`);
}

// ---------------- 运行时（官方 horizon-launcher） ----------------

function runtimeRoot() {
  return path.join(P.dataRoot(), 'horizon', 'runtime');
}
function runtimeMarkerFile() {
  return path.join(runtimeRoot(), 'runtime.json');
}

function platformAsset() {
  const arch = process.arch;
  if (process.platform === 'win32') {
    return arch === 'arm64'
      ? { name: 'horizon-launcher-windows-arm64.zip', exe: 'horizon-launcher.exe', kind: 'zip' }
      : { name: 'horizon-launcher-windows-x64.zip', exe: 'horizon-launcher.exe', kind: 'zip' };
  }
  if (process.platform === 'darwin') {
    return arch === 'arm64'
      ? { name: 'horizon-launcher-macos-arm64.zip', exe: 'horizon-launcher', kind: 'zip' }
      : { name: 'horizon-launcher-macos-x64.zip', exe: 'horizon-launcher', kind: 'zip' };
  }
  if (arch === 'arm64') return { name: 'horizon-launcher-linux-arm64.tar.gz', exe: 'horizon-launcher', kind: 'tgz' };
  return { name: 'horizon-launcher-linux-x86_64.tar.gz', exe: 'horizon-launcher', kind: 'tgz' };
}

function readRuntimeMarker() {
  try { return JSON.parse(fs.readFileSync(runtimeMarkerFile(), 'utf8')); } catch { return null; }
}

function runtimeExePath() {
  const m = readRuntimeMarker();
  if (!m || !m.exe) return '';
  const p = path.join(runtimeRoot(), m.exe);
  return fs.existsSync(p) ? p : '';
}

function runtimeInfo() {
  const exe = runtimeExePath();
  if (!exe) return { ready: false, version: '', tag: '' };
  const m = readRuntimeMarker() || {};
  return { ready: true, version: m.version || '', tag: m.tag || '' };
}

let runtimePromise = null;

function findBinary(dir, exeName) {
  let best = '';
  const walk = (d, depth) => {
    if (best || depth > 6) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isFile() && e.name === exeName) { best = full; return; }
    }
    for (const e of entries) {
      if (e.isDirectory()) walk(path.join(d, e.name), depth + 1);
      if (best) return;
    }
  };
  walk(dir, 0);
  return best;
}

async function ensureRuntime(onProgress) {
  const existing = runtimeExePath();
  if (existing) {
    const m = readRuntimeMarker();
    return { exe: existing, version: (m && m.version) || '', tag: (m && m.tag) || '' };
  }
  if (runtimePromise) return runtimePromise;
  runtimePromise = (async () => {
    const asset = platformAsset();
    if (onProgress) onProgress({ stage: 'meta', received: 0, total: 0, message: '查询 Horizon 运行时版本…' });
    const releases = await fetchJsonWithRetry(`${RELEASES_BASE}?per_page=30`);
    const rel = Array.isArray(releases) ? releases.find((r) => /^launcher@/.test(String(r.tag_name || ''))) : null;
    if (!rel) throw new Error('没有找到 Horizon 官方启动器发布记录');
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const fileAsset = assets.find((a) => a.name === asset.name);
    const sumsAsset = assets.find((a) => a.name === 'SHA256SUMS');
    if (!fileAsset) throw new Error(`Horizon 官方启动器没有提供当前平台的包（${asset.name}）`);
    let expectedSha = '';
    if (sumsAsset) {
      const text = await fetchTextWithMirrors(sumsAsset.browser_download_url, { timeout: 20000, attempts: 2 }).catch(() => '');
      if (text) {
        const line = text.split(/\r?\n/).find((l) => l.trim().endsWith(asset.name));
        if (line) expectedSha = line.trim().split(/\s+/)[0].toLowerCase();
      }
    }
    const dlDir = P.ensureDir(path.join(runtimeRoot(), 'download'));
    const archive = path.join(dlDir, asset.name);
    if (onProgress) onProgress({ stage: 'download', received: 0, total: Number(fileAsset.size) || 0, message: '下载 Horizon 运行时…' });
    if (!fs.existsSync(archive) || (expectedSha && sha256File(archive) !== expectedSha)) {
      const dl = await downloadWithMirrors(fileAsset.browser_download_url, archive, {
        expectedSha,
        label: ' Horizon 运行时',
        timeout: 600000,
        attempts: 2,
        onProgress: (p) => { if (onProgress) onProgress({ stage: 'download', received: p.received, total: p.total || Number(fileAsset.size) || 0, message: `下载 Horizon 运行时 ${mb(p.received)} / ${mb(p.total || fileAsset.size)} MB` }); },
      });
      const finalTotal = dl.size || Number(fileAsset.size) || 0;
      if (onProgress) onProgress({ stage: 'download', received: finalTotal, total: finalTotal, message: `Horizon 运行时下载完成${dl.mirror ? '（镜像加速）' : ''}` });
    } else if (expectedSha) {
      const actual = sha256File(archive);
      if (actual !== expectedSha) throw new Error(`Horizon 运行时校验失败（SHA-256 不一致：期望 ${expectedSha.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`);
    }
    Cancel.check();
    if (onProgress) onProgress({ stage: 'extract', message: '解压 Horizon 运行时…' });
    const appDir = path.join(runtimeRoot(), 'app');
    try { fs.rmSync(appDir, { recursive: true, force: true }); } catch { /* ignore */ }
    P.ensureDir(appDir);
    if (asset.kind === 'zip') {
      const zip = new AdmZip(archive);
      zip.extractAllTo(appDir, true);
    } else {
      const Archive = require('./archive');
      const buf = fs.readFileSync(archive);
      Archive.extractTarGz(buf, appDir);
    }
    const found = findBinary(appDir, asset.exe);
    if (!found) throw new Error('Horizon 运行时解压后没有找到可执行文件');
    try { fs.chmodSync(found, 0o755); } catch { /* ignore */ }
    const relExe = path.relative(runtimeRoot(), found).replace(/\\/g, '/');
    const marker = { tag: rel.tag_name, version: String(rel.tag_name).replace(/^launcher@/, ''), exe: relExe, asset: asset.name, installedAt: Date.now() };
    fs.writeFileSync(runtimeMarkerFile(), JSON.stringify(marker, null, 2));
    try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { exe: found, version: marker.version, tag: marker.tag };
  })();
  try {
    return await runtimePromise;
  } finally {
    runtimePromise = null;
  }
}

function runCli(args, { timeout = 120000, cwd, onSpawn } = {}) {
  return new Promise((resolve) => {
    const exe = runtimeExePath();
    if (!exe) { resolve({ code: -1, stdout: '', stderr: 'Horizon 运行时尚未就绪' }); return; }
    let child;
    try {
      child = spawn(exe, args, { cwd: cwd || runtimeRoot(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: err.message || String(err) });
      return;
    }
    if (onSpawn) { try { onSpawn(child); } catch { /* ignore */ } }
    let out = '';
    let errOut = '';
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        else child.kill('SIGKILL');
      } catch { /* ignore */ }
      finish({ code: -1, stdout: out, stderr: `${errOut}\n[超时 ${Math.round(timeout / 1000)} 秒]` });
    }, timeout);
    child.stdout.on('data', (b) => { out += b.toString(); });
    child.stderr.on('data', (b) => { errOut += b.toString(); });
    child.on('error', (e) => finish({ code: -1, stdout: out, stderr: `${errOut}\n${e.message || e}` }));
    child.on('close', (code) => finish({ code: code == null ? -1 : code, stdout: out, stderr: errOut }));
  });
}

async function cliJson(args, opts = {}) {
  const r = await runCli(args, opts);
  if (r.code !== 0) {
    const msg = cleanCliError(r.stderr, r.stdout) || `horizon-launcher ${args[0]} 执行失败（退出码 ${r.code}）`;
    throw new Error(msg);
  }
  const parsed = parseJsonLoose(r.stdout);
  if (parsed === null) throw new Error(`Horizon 返回了无法解析的内容：${String(r.stdout).slice(0, 120)}`);
  return parsed;
}

// ---------------- 版本列表 ----------------

let versionsCache = null; // { at, items }

function nightlyFromRelease(rel) {
  const tag = String(rel.tag_name || '');
  if (tag !== 'nightly' && !/^nightly-\d{4}-\d{2}-\d{2}(?:-[0-9a-f]{7,40})?$/.test(tag)) return null;
  const name = String(rel.name || '');
  const dm = /(\d{4}-\d{2}-\d{2})/.exec(name) || /(\d{4}-\d{2}-\d{2})/.exec(tag);
  const date = dm ? dm[1] : String(rel.published_at || '').slice(0, 10);
  const bm = /·\s*([0-9a-f]{7,40})/i.exec(name) || /-([0-9a-f]{7,40})$/i.exec(tag);
  const build = bm ? bm[1] : String(rel.target_commitish || '').slice(0, 7);
  if (!date) return null;
  return { ghTag: tag, date, build, label: name || `Nightly ${date}`, prerelease: Boolean(rel.prerelease), publishedAt: rel.published_at || '' };
}

async function listVersions({ force = false } = {}) {
  if (!force && versionsCache && Date.now() - versionsCache.at < 5 * 60 * 1000) return versionsCache.items;
  const byDate = new Map();
  for (let page = 1; page <= 3; page += 1) {
    let list;
    try {
      list = await fetchJsonWithRetry(`${RELEASES_BASE}?per_page=100&page=${page}`, { attempts: 3 });
    } catch (err) { if (page === 1) throw err; break; }
    if (!Array.isArray(list) || !list.length) break;
    for (const rel of list) {
      const n = nightlyFromRelease(rel);
      if (!n) continue;
      // 同一天优先保留滚动标签 nightly（它总是最新构建），其次保留已带 commit 的正式日期标签
      const prev = byDate.get(n.date);
      if (!prev) byDate.set(n.date, n);
      else if (n.ghTag === 'nightly' && prev.ghTag !== 'nightly') byDate.set(n.date, n);
    }
    // 只要有足够多的日期就不必再翻页（列表按时间倒序，前面已覆盖最新）
    if (byDate.size >= 14) break;
    const oldest = list[list.length - 1];
    if (!oldest || String(oldest.tag_name || '').startsWith('launcher@')) {
      // 本页末尾已经是纯 launcher 旧版本，再翻页只会更旧
      if (page >= 2) break;
    }
  }
  const items = [...byDate.values()]
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .map((n) => ({
      version: n.date,
      label: n.label,
      build: n.build,
      date: n.date,
      ghTag: n.ghTag,
      stable: !n.prerelease || n.ghTag === 'nightly',
      prerelease: Boolean(n.prerelease) && n.ghTag !== 'nightly',
      installer: false,
      publishedAt: n.publishedAt,
    }));
  versionsCache = { at: Date.now(), items };
  return items;
}

// ---------------- 版本安装（创建 Spruce 版本 + Horizon 实例） ----------------

/** 版本 ID：加载器-游戏版本号（Horizon-26.4.1） */
function horizonVersionId(gameVersion) {
  return `${VERSION_PREFIX}${String(gameVersion || GAME_BASE).trim()}`;
}

// ---------------- 全局版本登记（Horizon 数据与游戏目录无关，换游戏目录也能看到与启动） ----------------

function registryFile() {
  return path.join(P.dataRoot(), 'horizon', 'versions.json');
}

function registryList() {
  try {
    const arr = JSON.parse(fs.readFileSync(registryFile(), 'utf8'));
    return Array.isArray(arr) ? arr.filter((e) => e && e.id) : [];
  } catch { return []; }
}

function registrySave(list) {
  try {
    P.ensureDir(path.dirname(registryFile()));
    fs.writeFileSync(registryFile(), JSON.stringify(Array.isArray(list) ? list : [], null, 2));
  } catch { /* ignore */ }
}

function registryUpsert(entry) {
  if (!entry || !entry.id) return;
  const list = registryList().filter((e) => e.id !== entry.id);
  list.push({ ...entry });
  registrySave(list);
}

function registryRemove(id) {
  const list = registryList();
  const next = list.filter((e) => e.id !== id);
  if (next.length !== list.length) registrySave(next);
}

function markerFromEntry(e) {
  return {
    id: e.id, type: 'release',
    horizon: {
      tag: e.tag || '', date: e.date || '', label: e.label || '', game: e.game || GAME_BASE,
      instance: e.instance || '', instanceName: e.instanceName || '', runtime: e.runtime || '',
    },
  };
}

/** 读取某个 Horizon 版本的 marker（优先当前游戏目录里的版本 json，其次全局登记） */
function markerFor(versionId) {
  const id = String(versionId || '');
  if (!id) return null;
  try {
    const j = require('./mojang').readVersionJson(id);
    if (j && j.horizon) return j;
  } catch { /* ignore */ }
  const e = registryList().find((x) => x.id === id);
  return e ? markerFromEntry(e) : null;
}

function isHorizonVersion(versionId) {
  const id = String(versionId || '');
  if (!id) return false;
  if (registryList().some((e) => e.id === id)) return true;
  try {
    const j = require('./mojang').readVersionJson(id);
    return Boolean(j && j.horizon);
  } catch { return false; }
}

/** Horizon 实例的存档目录：默认实例在数据根目录 saves，自有实例在实例目录 saves */
function instanceSavesDir(instanceId) {
  const base = process.env.APPDATA ? path.join(process.env.APPDATA, 'horizon') : '';
  if (!base) return '';
  const id = String(instanceId || '').trim();
  if (id) {
    const own = path.join(base, 'instances', id);
    if (fs.existsSync(own)) return path.join(own, 'saves');
  }
  return path.join(base, 'saves');
}

function targetOf(versionId) {
  try {
    const list = targets();
    return list.find((t) => t.versionId === versionId) || null;
  } catch { return null; }
}

function targets() {
  const M = require('./mojang');
  const out = [];
  let installed = [];
  try { installed = M.listInstalled(); } catch { installed = []; }
  for (const v of installed) {
    if (v.loader !== 'horizon') continue;
    const j = markerFor(v.id) || {};
    const h = j.horizon || {};
    if (!h.instance) continue;
    out.push({ versionId: v.id, instance: h.instance, tag: h.tag || '', date: h.date || v.loaderVersion || '', label: h.label || '' });
  }
  return out;
}

async function ensureInstance(name, tag, onProgress) {
  const list = await cliJson(['instance', 'list', '--json']);
  let inst = (Array.isArray(list) ? list : []).find((i) => i.name === name || i.id === String(name).toLowerCase());
  if (!inst) {
    if (onProgress) onProgress({ message: '创建 Horizon 实例…' });
    const r = await runCli(['instance', 'create', name, '--json'], { timeout: 180000 });
    if (r.code === 0) {
      inst = parseJsonLoose(r.stdout);
    } else {
      const l2 = await cliJson(['instance', 'list', '--json']);
      inst = (Array.isArray(l2) ? l2 : []).find((i) => i.name === name);
      if (!inst) throw new Error('创建 Horizon 实例失败：' + cleanCliError(r.stderr, r.stdout));
    }
  }
  if (inst && inst.version !== tag) {
    if (onProgress) onProgress({ message: '将 Horizon 实例固定到所选版本…' });
    await cliJson(['instance', 'version', inst.id, tag, '--json'], { timeout: 300000 });
    inst = { ...inst, version: tag };
  }
  return inst;
}

async function installVersion(loaderVersion, { onProgress, instanceName } = {}) {
  const report = (p) => { if (onProgress) onProgress(p); };
  const M = require('./mojang');
  Cancel.check();
  const wanted = String(loaderVersion || '').trim();
  const isDate = /^\d{4}-\d{2}-\d{2}$/.test(wanted);

  report({ stage: 'runtime', percent: 2, message: '准备 Horizon 运行时…' });
  await ensureRuntime((p) => {
    const frac = p.total ? Math.min(1, (p.received || 0) / p.total) : 0;
    report({ stage: 'runtime', percent: 2 + Math.round(frac * 12), message: p.message || '下载 Horizon 运行时…' });
  });
  Cancel.check();

  report({ stage: 'meta', percent: 15, message: '读取 Horizon 版本列表…' });
  const versions = await cliJson(['versions', '--json'], { timeout: 180000 });
  const list = Array.isArray(versions) ? versions : [];
  let entry = null;
  if (wanted) {
    entry = list.find((v) => v.tag === wanted || v.name === wanted)
      || (isDate ? (list.find((v) => v.date === wanted && !v.prerelease) || list.find((v) => v.date === wanted)) : null);
  }
  if (!entry) entry = list.find((v) => !v.prerelease) || list[0];
  if (!entry) throw new Error('没有可用的 Horizon 版本，请稍后再试');

  const date = entry.date || wanted;
  const root = P.versionsDir(getConfig().gameDir);
  const reg = registryList();
  // 命名「Horizon-游戏版本号」；同一天已装过（全局登记/版本目录）则复用其版本 ID，被其它日期占用则追加序号
  let vid = (reg.find((e) => e.date === date) || {}).id || '';
  if (!vid) {
    const base = horizonVersionId();
    let candidate = base;
    let n = 2;
    for (let guard = 0; guard < 50; guard += 1) {
      let m = null;
      try { m = JSON.parse(fs.readFileSync(path.join(root, candidate, `${candidate}.json`), 'utf8')); } catch { m = null; }
      if (m && m.horizon) {
        if (String(m.horizon.date || '') === date) { vid = candidate; break; }
        candidate = `${base} (${n})`; n += 1; continue;
      }
      if (!m && !reg.some((e) => e.id === candidate)) { vid = candidate; break; }
      candidate = `${base} (${n})`; n += 1;
    }
    if (!vid) vid = base;
  }
  const dir = path.join(root, vid);
  const jsonFile = path.join(dir, `${vid}.json`);

  // 已有同名 Spruce 版本则直接复用（补齐 Horizon 实例）
  let marker = null;
  if (fs.existsSync(jsonFile)) {
    try { marker = JSON.parse(fs.readFileSync(jsonFile, 'utf8')); } catch { marker = null; }
  }
  if (!marker) {
    if (!entry.installed) {
      report({ stage: 'loader', percent: 18, message: `下载 Horizon 游戏构建 ${entry.name || date}（约 100MB，首次较慢）…` });
      const r = await runCli(['install', entry.tag, '--download-only', '--json'], { timeout: 3600000 });
      if (r.code !== 0) throw new Error('Horizon 游戏构建下载失败：' + (cleanCliError(r.stderr, r.stdout) || `退出码 ${r.code}`));
      report({ stage: 'loader', percent: 72, message: '校验已安装的构建…' });
      const installedList = await cliJson(['versions', '--installed', '--json'], { timeout: 120000 }).catch(() => []);
      if (Array.isArray(installedList) && !installedList.some((v) => v.tag === entry.tag)) {
        throw new Error('Horizon 报告安装完成，但没有找到已安装的构建');
      }
    }
    Cancel.check();
    report({ stage: 'instance', percent: 80, message: '创建 Horizon 运行实例…' });
    const inst = await ensureInstance(instanceName || `Spruce-${date}`, entry.tag, (p) => report({ stage: 'instance', percent: 86, message: p.message || '配置 Horizon 实例…' }));
    const now = new Date().toISOString();
    marker = {
      id: vid,
      type: 'release',
      time: now,
      releaseTime: now,
      horizon: {
        tag: entry.tag,
        date,
        label: entry.name || `Nightly ${date}`,
        game: GAME_BASE,
        instance: inst.id,
        instanceName: inst.name || '',
        runtime: (readRuntimeMarker() || {}).version || '',
      },
    };
    P.ensureDir(dir);
    fs.writeFileSync(jsonFile, JSON.stringify(marker, null, 2));
  } else if (!marker.horizon || !marker.horizon.instance) {
    const inst = await ensureInstance(instanceName || `Spruce-${date}`, entry.tag);
    marker.horizon = { ...(marker.horizon || {}), tag: entry.tag, date, game: GAME_BASE, instance: inst.id, instanceName: inst.name || '' };
    fs.writeFileSync(jsonFile, JSON.stringify(marker, null, 2));
  }
  registryUpsert({
    id: vid,
    date: (marker.horizon && marker.horizon.date) || date,
    tag: (marker.horizon && marker.horizon.tag) || entry.tag || '',
    label: (marker.horizon && marker.horizon.label) || entry.name || `Nightly ${date}`,
    game: (marker.horizon && marker.horizon.game) || GAME_BASE,
    instance: (marker.horizon && marker.horizon.instance) || '',
    instanceName: (marker.horizon && marker.horizon.instanceName) || '',
    runtime: (marker.horizon && marker.horizon.runtime) || '',
    modifiedAt: Date.now(),
  });
  report({ stage: 'done', percent: 100, message: `Horizon ${date} 安装完成` });
  return {
    id: vid,
    loader: 'horizon',
    loaderVersion: date,
    gameVersion: GAME_BASE,
    horizon: marker.horizon,
  };
}

// ---------------- 账号 ----------------

async function accountStatus() {
  const a = await cliJson(['account', 'list', '--json'], { timeout: 60000 }).catch(() => null);
  const accs = a && Array.isArray(a.accounts) ? a.accounts : [];
  const sel = accs.find((x) => x.selected) || accs[0] || null;
  return { signedIn: Boolean(sel), name: sel ? sel.name : '' };
}

/** 启动参数：已登录 → play；未登录 → 走官方 device-code 登录（输出会显示在启动器日志里） */
async function buildLaunchSpec(target) {
  const acc = await accountStatus();
  if (acc.signedIn) {
    const args = ['play', '--instance', target.instance];
    if (target.tag) args.push('--version', target.tag);
    return { mode: 'play', args, account: acc.name };
  }
  return { mode: 'signin', args: ['account', 'sign-in'], account: '', note: 'Horizon 尚未登录正版账号：请按下方日志里的链接与验证码在浏览器完成登录，完成后回来再次点击启动。' };
}

// ---------------- 模组目录（官方索引） ----------------

let indexCache = null; // { at, data }

function indexCacheFile() {
  return path.join(P.cacheDir(), 'horizon-mods-index.json');
}

async function loadIndex({ force = false } = {}) {
  if (!force && indexCache && Date.now() - indexCache.at < 10 * 60 * 1000) return indexCache.data;
  // 先尝试磁盘缓存（10 分钟内视为新鲜）
  if (!force) {
    try {
      const f = indexCacheFile();
      if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 10 * 60 * 1000) {
        const data = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (data && Array.isArray(data.projects)) { indexCache = { at: Date.now(), data }; return data; }
      }
    } catch { /* ignore */ }
  }
  let lastErr = null;
  for (let i = 0; i < 3; i += 1) {
    Cancel.check();
    try {
      const res = await rawFetch(INDEX_URL, { timeout: 30000, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !Array.isArray(data.projects)) throw new Error('索引格式异常');
      try { P.ensureDir(P.cacheDir()); fs.writeFileSync(indexCacheFile(), JSON.stringify(data)); } catch { /* 缓存写入失败不影响使用 */ }
      indexCache = { at: Date.now(), data };
      return data;
    } catch (err) {
      lastErr = err;
      if (err && err.name === 'AbortError') break;
      await new Promise((r) => setTimeout(r, 700));
    }
  }
  // 网络失败时退回旧缓存
  try {
    const old = JSON.parse(fs.readFileSync(indexCacheFile(), 'utf8'));
    if (old && Array.isArray(old.projects)) { indexCache = { at: Date.now() - 9 * 60 * 1000, data: old }; return old; }
  } catch { /* ignore */ }
  throw new Error('无法获取 Horizon 模组目录（网络超时或被拦截），请检查网络后重试');
}

function kindGroup(type) {
  switch (String(type || 'mod')) {
    case 'shader': return ['shader', 'shaderpack'];
    case 'resourcepack': return ['resourcepack'];
    case 'modpack': return ['modpack'];
    case 'datapack': return ['datapack'];
    default: return ['mod', 'native-mod'];
  }
}

function latestVersionOf(p) {
  const vs = Array.isArray(p.versions) ? p.versions : [];
  if (!vs.length) return null;
  let best = vs[0];
  for (const v of vs) if (String(v.published || '') >= String(best.published || '')) best = v;
  return best;
}

function cardOf(p) {
  const authors = Array.isArray(p.authors) ? p.authors : [];
  const latest = latestVersionOf(p) || {};
  const catTags = Array.isArray(p.categories) && p.categories.length ? p.categories : (p.tags || []);
  return {
    id: p.id,
    slug: p.id,
    title: p.name || p.id,
    author: authors.length ? (authors.length > 2 ? `${authors.slice(0, 2).join(', ')} 等 ${authors.length} 人` : authors.join(', ')) : '未知作者',
    description: p.summary || '',
    categories: catTags.slice(0, 3).map((c) => KIND_LABELS[c] || String(c)),
    downloads: Number(p.downloads) || 0,
    follows: Number(p.stars) || 0,
    iconUrl: p.icon || '',
    horizonKind: p.kind,
    horizonKindLabel: KIND_LABELS[p.kind] || p.kind,
    latestVersion: latest.version || '',
  };
}

async function searchIndex({ query = '', kind = 'mod', offset = 0, limit = 20, sort = 'default' } = {}) {
  const idx = await loadIndex();
  const kinds = kindGroup(kind);
  let list = idx.projects.filter((p) => kinds.includes(p.kind));
  const q = String(query || '').trim().toLowerCase();
  if (q) {
    const words = q.split(/\s+/).filter(Boolean);
    list = list.filter((p) => {
      const hay = `${p.name || ''} ${p.id || ''} ${p.summary || ''} ${(p.tags || []).join(' ')} ${(p.authors || []).join(' ')}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }
  const num = (v) => Number(v) || 0;
  if (sort === 'newest') {
    list = list.slice().sort((a, b) => String((latestVersionOf(b) || {}).published || '').localeCompare(String((latestVersionOf(a) || {}).published || '')) || num(b.downloads) - num(a.downloads));
  } else if (sort === 'follows') {
    list = list.slice().sort((a, b) => num(b.stars) - num(a.stars) || num(b.downloads) - num(a.downloads));
  } else {
    list = list.slice().sort((a, b) => num(b.downloads) - num(a.downloads) || String(a.name || '').localeCompare(String(b.name || '')));
  }
  const total = list.length;
  const lim = Math.max(1, Math.min(50, Number(limit) || 20));
  let start = Math.max(0, Math.floor(Number(offset) || 0));
  if (start > total) start = 0;
  return { hits: list.slice(start, start + lim).map(cardOf), total, offset: start, limit: lim };
}

async function getProject(projectId) {
  const idx = await loadIndex();
  const p = idx.projects.find((x) => x.id === projectId);
  if (!p) throw new Error(`Horizon 模组目录里没有找到 ${projectId}`);
  const card = cardOf(p);
  const versions = (Array.isArray(p.versions) ? p.versions : []).slice()
    .sort((a, b) => String(b.published || '').localeCompare(String(a.published || '')))
    .map((v) => ({
      id: v.version,
      name: v.version,
      versionNumber: v.version,
      gameVersions: [v.game ? `MC ${v.game}` : '', v.api ? `API ${v.api}` : ''].filter(Boolean),
      loaders: [KIND_LABELS[p.kind] || p.kind, v.side === 'client' ? '客户端' : v.side === 'server' ? '服务端' : '客户端+服务端'].filter(Boolean),
      datePublished: v.published || '',
      changelog: v.changelog || '',
      file: v.file ? { name: v.file.name, size: v.file.size, sha256: v.file.sha256, url: v.file.url } : null,
    }));
  const parts = [p.summary || '', p.description || ''].filter(Boolean);
  return {
    ...card,
    description: parts.join('\n\n'),
    categories: (p.tags || []).slice(0, 6).map((t) => String(t)),
    source_url: p.source || `https://playhorizon.dev/mods/${p.id}`,
    page: `https://playhorizon.dev/mods/${p.id}`,
    versions,
    license: p.license || '',
  };
}

// ---------------- 模组 / 光影安装 ----------------

function packKindOf(proj) {
  const k = proj && proj.kind;
  if (k === 'shader' || k === 'shaderpack') return 'shader';
  if (k === 'resourcepack') return 'resource';
  return '';
}

/**
 * 光影 / 资源包：自己通过镜像候选下载（GitHub 资源走加速前缀并校验 SHA-256），
 * 再用官方 CLI 的 `packs add` 本地安装并启用，绕开官方 CLI 直连 GitHub Releases 的不稳定。
 */
async function installPackViaMirror(proj, target, report) {
  const packKind = packKindOf(proj);
  if (!packKind) return null;
  const ver = latestVersionOf(proj);
  const f = ver && ver.file;
  if (!f || !f.url || !f.name) return null;
  const title = proj.name || proj.id || '';
  const safe = String(f.name).replace(/[^\w.\-+@]/g, '_');
  const dir = path.join(P.cacheDir(), 'horizon', 'packs');
  P.ensureDir(dir);
  const dest = path.join(dir, safe);
  const total = Number(f.size) || 0;
  const hasMirror = mirrorCandidates(f.url).length > 1;
  report({ phase: 'fetch', percent: 6, name: title, message: `下载 ${f.name}${hasMirror ? '（镜像优先）' : ''}…` });
  const got = await downloadWithMirrors(f.url, dest, {
    expectedSha: String(f.sha256 || '').toLowerCase(),
    label: ` ${title}`,
    timeout: 600000,
    attempts: 2,
    onProgress: (p) => {
      const tot = p.total || total || 0;
      const pct = tot ? 6 + Math.floor((p.received / tot) * 60) : 20;
      report({ phase: 'fetch', percent: Math.min(70, pct), name: title, message: `下载 ${f.name} ${mb(p.received)} / ${mb(tot)} MB${hasMirror ? '（镜像优先）' : ''}` });
    },
  });
  Cancel.check();
  report({ phase: 'install', percent: 76, name: title, message: '安装到 Horizon 实例…' });
  const add = await runCli(['packs', 'add', dest, '--instance', target.instance, '--json'], { timeout: 180000 });
  try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
  if (add.code !== 0) throw new Error(cleanCliError(add.stderr, add.stdout) || `安装失败（退出码 ${add.code}）`);
  const parsed = parseJsonLoose(add.stdout);
  const arr = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
  const items = [];
  const enabled = [];
  for (const it of arr) {
    const file = String((it && it.file) || f.name).replace(/\\/g, '/');
    const kind = it && it.kind === 'resource' ? 'resource' : (it && it.kind === 'shader' ? 'shader' : packKind);
    const itemTitle = (it && it.title) || title;
    const full = `${kind === 'shader' ? 'shaderpacks' : 'resourcepacks'}/${file}`;
    items.push({ file: full, title: itemTitle, kind, version: (ver && ver.version) || '', mirror: Boolean(got.mirror) });
    report({ phase: 'enable', percent: 88, name: title, message: kind === 'shader' ? '启用光影包…' : '启用资源包…' });
    const on = await runCli(['packs', 'on', file, '--kind', kind, '--instance', target.instance, '--json'], { timeout: 120000 });
    enabled.push({ file: full, kind, ok: on.code === 0, title: itemTitle });
  }
  if (!items.length) throw new Error('Horizon 没有返回安装结果');
  return { items, enabled, mirror: Boolean(got.mirror), version: (ver && ver.version) || '' };
}

// ---------------- 实例文件夹里的模组（安装 / 启用 / 启动前检测） ----------------

function horizonDataRoot() {
  return process.env.APPDATA ? path.join(process.env.APPDATA, 'horizon') : '';
}

/** 某个 Horizon 实例的目录（%APPDATA%/horizon/instances/<instance>） */
function instanceDir(instance) {
  const root = horizonDataRoot();
  const id = String(instance || '').trim();
  if (!root || !id || id.includes('..') || /[\\/]/.test(id)) return '';
  return path.join(root, 'instances', id);
}

function modsTxtPath(instance) {
  const dir = instanceDir(instance);
  return dir ? path.join(dir, 'horizon-mods.txt') : '';
}

/** 读取 horizon-mods.txt：mod.<id>:true / false */
function readModsTxt(instance) {
  const file = modsTxtPath(instance);
  const map = new Map();
  if (!file) return map;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return map; }
  for (const raw of text.split(/\r?\n/)) {
    const m = /^mod\.([A-Za-z0-9_.-]+)\s*:\s*(true|false)\s*$/i.exec(raw.trim());
    if (m) map.set(m[1], m[2].toLowerCase() === 'true');
  }
  return map;
}

/** 写入某模组的开关（保留其它行与注释） */
function setModEnabled(instance, id, enabled) {
  const file = modsTxtPath(instance);
  const key = String(id || '').trim();
  if (!file || !key) throw new Error('模组信息无效');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
  const lines = text ? text.replace(/\r\n/g, '\n').split('\n') : [];
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  const re = new RegExp('^mod\\.' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:', 'i');
  const out = [];
  let replaced = false;
  for (const raw of lines) {
    if (re.test(raw.trim())) {
      if (!replaced) { out.push(`mod.${key}:${enabled ? 'true' : 'false'}`); replaced = true; }
      continue;
    }
    out.push(raw);
  }
  if (!replaced) out.push(`mod.${key}:${enabled ? 'true' : 'false'}`);
  P.ensureDir(path.dirname(file));
  fs.writeFileSync(file, out.join('\n') + '\n');
  return true;
}

/** 解析 .hmod / horizon-mod.toml 里的清单字段 */
function parseModManifest(text) {
  const src = String(text || '');
  const pick = (key) => {
    const m = new RegExp('^\\s*' + key + '\\s*=\\s*"([^"]*)"', 'm').exec(src);
    return m ? m[1] : '';
  };
  const authorsM = /^\s*authors\s*=\s*\[([^\]]*)\]/m.exec(src);
  const authors = authorsM ? (authorsM[1].match(/"([^"]+)"/g) || []).map((s) => s.slice(1, -1)) : [];
  return {
    id: pick('id'),
    name: pick('name'),
    version: pick('version'),
    authors,
    api: pick('api'),
    native: /^\s*\[native(?:\.|\]|\s)/m.test(src),
  };
}

/** 从 .hmod 文件或带 horizon-mod.toml 的文件夹读取清单（无清单返回 null） */
function readModManifestFromFile(file) {
  const lower = String(file || '').toLowerCase();
  try {
    if (lower.endsWith('.hmod') || lower.endsWith('.zip')) {
      const zip = new AdmZip(file);
      const entry = zip.getEntry('horizon-mod.toml');
      if (!entry) return null;
      return parseModManifest(zip.readAsText(entry));
    }
    const st = fs.statSync(file);
    if (st.isDirectory()) {
      const toml = path.join(file, 'horizon-mod.toml');
      if (fs.existsSync(toml)) return parseModManifest(fs.readFileSync(toml, 'utf8'));
    }
  } catch { /* 损坏的包按无清单处理 */ }
  return null;
}

/** 扫描实例两个模组文件夹：返回 [{id,name,version,native,folder,file,enabled}] */
function scanInstanceMods(instance) {
  const dir = instanceDir(instance);
  if (!dir || !fs.existsSync(dir)) return [];
  const enabledMap = readModsTxt(instance);
  const out = [];
  const seen = new Set();
  const scanFolder = (folderName, nativeFolder) => {
    const root = path.join(dir, folderName);
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(root, ent.name);
      let manifest = null;
      if (ent.isDirectory()) manifest = readModManifestFromFile(full);
      else if (/\.hmod$/i.test(ent.name)) manifest = readModManifestFromFile(full);
      else continue;
      if (!manifest || !manifest.id || seen.has(manifest.id)) continue;
      seen.add(manifest.id);
      out.push({
        id: manifest.id,
        name: manifest.name || manifest.id,
        version: manifest.version || '',
        authors: manifest.authors || [],
        native: Boolean(manifest.native || nativeFolder),
        folder: folderName,
        file: `${folderName}/${ent.name}`,
        enabled: enabledMap.get(manifest.id) === true,
      });
    }
  };
  scanFolder('horizon-mods', false);
  scanFolder('horizon-native-mods', true);
  return out;
}

/** 把一条模组记录合并进实例的 mod-browser.json（官方 mods list 能看见） */
function upsertBrowserEntry(instance, entry) {
  const dir = instanceDir(instance);
  if (!dir || !entry || !entry.project) return;
  const file = path.join(dir, 'mod-browser.json');
  let data = { entries: [] };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && Array.isArray(j.entries)) data = j;
  } catch { /* 没有就新建 */ }
  const idx = data.entries.findIndex((e) => e && e.project === entry.project);
  if (idx >= 0) data.entries[idx] = { ...data.entries[idx], ...entry };
  else data.entries.push(entry);
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); } catch { /* ignore */ }
}

/** 把校验过的模组文件放进实例并启用（原生 → horizon-native-mods，内容 → horizon-mods） */
function placeModFile(instance, { proj, manifest, sourcePath, fileName, version, sha256 }) {
  const dir = instanceDir(instance);
  if (!dir) throw new Error('找不到 Horizon 实例目录，请确认已安装 Horizon 实例');
  const id = manifest.id;
  const isNative = Boolean(manifest.native || (proj && proj.kind === 'native-mod'));
  const folder = isNative ? 'horizon-native-mods' : 'horizon-mods';
  const base = String(fileName || '').replace(/[\\/]/g, '_');
  const outName = isNative
    ? (/^[\w.+-]+\.hmod$/i.test(base) ? base : `${id}-${version || manifest.version || '0'}.hmod`)
    : `${id}.hmod`;
  const targetDir = P.ensureDir(path.join(dir, folder));
  const targetFile = path.join(targetDir, outName);
  const cacheResolved = path.resolve(sourcePath);
  if (path.resolve(targetFile) !== cacheResolved) {
    const tmp = `${targetFile}.tmp`;
    fs.copyFileSync(sourcePath, tmp);
    fs.renameSync(tmp, targetFile);
  }
  setModEnabled(instance, id, true);
  upsertBrowserEntry(instance, {
    source: 'horizon',
    project: proj ? proj.id : id,
    slug: proj ? proj.id : id,
    title: (proj && proj.name) || manifest.name || id,
    kind: 'mod',
    version: version || manifest.version || '',
    number: version || manifest.version || '',
    file: `${folder}/${outName}`,
    checksum: sha256 ? `SHA-256:${sha256}` : '',
    page: `https://playhorizon.dev/mods/${proj ? proj.id : id}`,
    dependency: false,
    verdict: proj && proj.key ? 'Signed' : 'Unsigned',
  });
  return { id, file: `${folder}/${outName}`, title: (proj && proj.name) || manifest.name || id, native: isNative };
}

/** 镜像下载 + 本地安装内容 / 原生模组（原生模组随后走官方 native-build 编译） */
async function installModFromMirror(proj, target, report) {
  const kind = proj && proj.kind;
  if (kind !== 'mod' && kind !== 'native-mod') return null;
  const ver = latestVersionOf(proj);
  const f = ver && ver.file;
  if (!f || !f.url || !f.name) return null;
  const title = proj.name || proj.id || '';
  const safe = String(f.name).replace(/[^\w.\-+@]/g, '_');
  const dir = path.join(P.cacheDir(), 'horizon', 'mods');
  P.ensureDir(dir);
  const dest = path.join(dir, safe);
  const total = Number(f.size) || 0;
  const hasMirror = mirrorCandidates(f.url).length > 1;
  report({ phase: 'fetch', percent: 6, name: title, message: `下载 ${f.name}${hasMirror ? '（镜像优先）' : ''}…` });
  const got = await downloadWithMirrors(f.url, dest, {
    expectedSha: String(f.sha256 || '').toLowerCase(),
    label: ` ${title}`,
    timeout: 600000,
    attempts: 2,
    onProgress: (p) => {
      const tot = p.total || total || 0;
      const pct = tot ? 6 + Math.floor((p.received / tot) * 60) : 20;
      report({ phase: 'fetch', percent: Math.min(70, pct), name: title, message: `下载 ${f.name} ${mb(p.received)} / ${mb(tot)} MB${hasMirror ? '（镜像优先）' : ''}` });
    },
  });
  Cancel.check();
  const manifest = readModManifestFromFile(dest);
  if (!manifest || !manifest.id) throw new Error('下载的模组包缺少 horizon-mod.toml，无法安装');
  if (proj.id && manifest.id !== proj.id) throw new Error(`模组包 id（${manifest.id}）与目录项目（${proj.id}）不一致`);
  const placed = placeModFile(target.instance, { proj, manifest, sourcePath: dest, fileName: safe, version: (ver && ver.version) || manifest.version || '', sha256: String(f.sha256 || '').toLowerCase() });
  try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
  report({ phase: 'install', percent: 78, name: title, message: `已安装到 ${placed.file} 并启用` });
  let built = null;
  let buildNote = '';
  if (placed.native) {
    report({ phase: 'build', percent: 82, name: title, message: '正在编译原生模组（官方 native-build，首次会下载工具链，可能较慢）…' });
    try {
      const r = await runCli(['native-build', '--instance', target.instance, '--trust-native-code'], { timeout: 45 * 60 * 1000 });
      built = r.code === 0;
      if (!built) buildNote = cleanCliError(r.stderr, r.stdout) || `编译失败（退出码 ${r.code}）`;
    } catch (err) {
      built = false;
      buildNote = (err && err.message) || String(err);
    }
  }
  report({ phase: 'done', percent: 100, name: title, message: built === false ? '已安装，但原生模组编译失败' : '安装完成' });
  return {
    projectId: proj.id, title, target, mirror: Boolean(got.mirror), version: (ver && ver.version) || manifest.version || '',
    items: [{ file: placed.file, title, kind: placed.native ? 'native-mod' : 'mod', version: (ver && ver.version) || manifest.version || '', dependency: false }],
    enabled: [], native: placed.native, built, buildNote,
  };
}

/** 启动前检查：实例模组文件夹里存在但还没启用（mod.<id>:true）的模组 */
function pendingMods(versionId) {
  const target = targetOf(versionId);
  if (!target) return { target: null, mods: [] };
  return { target, mods: scanInstanceMods(target.instance).filter((m) => !m.enabled) };
}

/** 启用文件夹里的模组（写入 horizon-mods.txt）；含原生模组时调用官方 native-build 编译 */
async function enableFolderMods(versionId, ids, { onProgress } = {}) {
  const target = targetOf(versionId);
  if (!target) throw new Error('请先安装并选择一个 Horizon 版本');
  const all = scanInstanceMods(target.instance);
  const want = Array.isArray(ids) && ids.length ? ids.map(String) : all.filter((m) => !m.enabled).map((m) => m.id);
  const picked = all.filter((m) => want.includes(m.id));
  if (!picked.length) return { enabled: [], native: false, built: true, buildNote: '' };
  for (const m of picked) setModEnabled(target.instance, m.id, true);
  const hasNative = picked.some((m) => m.native);
  let built = true;
  let buildNote = '';
  if (hasNative) {
    if (onProgress) onProgress({ phase: 'build', percent: 40, message: '正在编译原生模组（官方 native-build）…' });
    try {
      const r = await runCli(['native-build', '--instance', target.instance, '--trust-native-code'], { timeout: 45 * 60 * 1000 });
      built = r.code === 0;
      if (!built) buildNote = cleanCliError(r.stderr, r.stdout) || `编译失败（退出码 ${r.code}）`;
    } catch (err) {
      built = false;
      buildNote = (err && err.message) || String(err);
    }
  }
  return { enabled: picked.map((m) => m.id), native: hasNative, built, buildNote };
}

async function installMod({ projectId, versionId } = {}, { onProgress } = {}) {
  const report = (p) => { if (onProgress) onProgress(p); };
  const target = targetOf(versionId);
  if (!target) throw new Error('请先安装并选择一个 Horizon 版本，再把模组装进去');
  if (!projectId) throw new Error('缺少要安装的项目');
  await ensureRuntime();
  let proj = null;
  try {
    const idx = await loadIndex();
    proj = idx.projects.find((x) => x.id === projectId) || null;
  } catch { /* 索引取不到也让官方 CLI 自己尝试 */ }
  const title = proj ? (proj.name || projectId) : projectId;
  // 光影 / 资源包：镜像下载 + 本地 packs add 优先；失败再回退官方 CLI
  if (packKindOf(proj)) {
    try {
      report({ phase: 'fetch', percent: 4, name: title, message: '准备下载…' });
      const viaMirror = await installPackViaMirror(proj, target, report);
      if (viaMirror) {
        report({ phase: 'done', percent: 100, name: title, message: '安装完成' });
        return { projectId, title, target, items: viaMirror.items, enabled: viaMirror.enabled, mirror: viaMirror.mirror, version: viaMirror.version };
      }
    } catch (err) {
      if (Cancel.isCancelError && Cancel.isCancelError(err)) throw err;
      report({ phase: 'fetch', percent: 5, name: title, message: '镜像下载未成功，改由 Horizon 官方 CLI 尝试…' });
    }
  }
  // 内容 / 原生模组：镜像下载（GitHub 官方地址走加速前缀并校验大小与 SHA-256）+ 写入实例官方目录
  if (proj && (proj.kind === 'mod' || proj.kind === 'native-mod')) {
    try {
      report({ phase: 'fetch', percent: 4, name: title, message: '准备下载…' });
      const viaMirror = await installModFromMirror(proj, target, report);
      if (viaMirror) return viaMirror;
    } catch (err) {
      if (Cancel.isCancelError && Cancel.isCancelError(err)) throw err;
      report({ phase: 'fetch', percent: 5, name: title, message: '镜像下载未成功，改由 Horizon 官方 CLI 尝试…' });
    }
  }
  report({ phase: 'fetch', percent: 5, name: title, message: '向 Horizon 官方目录请求下载…' });
  Cancel.check();
  const r = await runCli(['mods', 'install', projectId, '--instance', target.instance, '--source', 'horizon', '--json'], { timeout: 3600000 });
  if (r.code !== 0) throw new Error(cleanCliError(r.stderr, r.stdout) || `安装失败（退出码 ${r.code}）`);
  const parsed = parseJsonLoose(r.stdout);
  const items = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
  const enabled = [];
  for (const it of items) {
    const file = String((it && it.file) || '').replace(/\\/g, '/');
    if (/^shaderpacks\//i.test(file)) {
      report({ phase: 'enable', percent: 88, name: title, message: '启用光影包…' });
      const on = await runCli(['packs', 'on', file.split('/').pop(), '--kind', 'shader', '--instance', target.instance, '--json'], { timeout: 120000 });
      enabled.push({ file, kind: 'shader', ok: on.code === 0, title: it.title || title });
    } else if (/^resourcepacks\//i.test(file)) {
      report({ phase: 'enable', percent: 88, name: title, message: '启用资源包…' });
      const on = await runCli(['packs', 'on', file.split('/').pop(), '--kind', 'resource', '--instance', target.instance, '--json'], { timeout: 120000 });
      enabled.push({ file, kind: 'resource', ok: on.code === 0, title: it.title || title });
    }
  }
  report({ phase: 'done', percent: 100, name: title, message: '安装完成' });
  return { projectId, title, target, items, enabled };
}

async function installed(versionId) {
  const target = targetOf(versionId);
  if (!target) return { mods: [], packs: [] };
  await ensureRuntime();
  const mods = await cliJson(['mods', 'list', '--instance', target.instance, '--json'], { timeout: 120000 }).catch(() => []);
  const packs = await cliJson(['packs', 'list', '--instance', target.instance, '--json'], { timeout: 120000 }).catch(() => []);
  return { mods: Array.isArray(mods) ? mods : [], packs: Array.isArray(packs) ? packs : [] };
}

module.exports = {
  GAME_BASE, VERSION_PREFIX, INDEX_URL, MIRROR_PREFIXES, mirrorPrefix, mirrorCandidates, downloadWithMirrors,
  platformAsset, runtimeRoot, runtimeExePath, runtimeInfo, ensureRuntime,
  listVersions, installVersion, horizonVersionId, targets, targetOf, ensureInstance,
  registryList, registryUpsert, registryRemove, markerFor, isHorizonVersion, instanceSavesDir,
  accountStatus, buildLaunchSpec, runCli, cliJson,
  loadIndex, searchIndex, getProject, kindGroup, cardOf, installMod, installed,
  instanceDir, readModsTxt, setModEnabled, parseModManifest, readModManifestFromFile,
  scanInstanceMods, placeModFile, installModFromMirror, pendingMods, enableFolderMods,
  cleanCliError, parseJsonLoose, kindLabels: KIND_LABELS,
};
