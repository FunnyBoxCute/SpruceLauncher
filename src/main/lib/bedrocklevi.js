'use strict';

/**
 * 实验性：基岩版多版本实例引擎（LeviLauncher CLI）
 *
 * 思路与 Horizon 接入官方 horizon-launcher 相同：不重新实现系统级 GDK/MSIXVC 安装与原生加载器注入，
 * 而是在首次使用时从官方 GitHub Release 下载开源的 LeviLauncher.exe（约 39MB，固定 SHA-256 校验，
 * 支持镜像加速），通过它的无窗口命令行提供：
 *   - 下载任意版本的基岩版（GDK / UWP，正式 / 预览）并安装为独立隔离实例（版本隔离，可多版本共存）
 *   - 安装 / 切换 LeviLamina 加载器（叶子启动器加载器）
 *   - 安装 / 搜索 / 导入 / 启停 / 删除 LeviLamina 模组（.mcmod / .dll / .zip / 模组库）
 *   - 启动实例、删除实例、设为默认实例
 * 全部改动仅在配置项 bedrockEngine 开启（设置 → 更多）后可用。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const P = require('./paths');
const S = require('./store');
const HZ = require('./horizon');

const ENGINE_REPO = 'LiteLDev/LeviLauncher';
const ENGINE_TAG = 'v1.1.0';
const ENGINE_URL = `https://github.com/${ENGINE_REPO}/releases/download/${ENGINE_TAG}/LeviLauncher.exe`;
const ENGINE_SHA = '2bfa5d2666096eb7a25b32d4dcc5e5a17a117c3a78a68f35c3123cb1e277cc65';
const ENGINE_SIZE = 39242240;

function engineDir() {
  return path.join(P.dataRoot(), 'bedrock-engine');
}
function enginePath() {
  if (process.env.SPRUCE_LEVI_EXE) return process.env.SPRUCE_LEVI_EXE;
  return path.join(engineDir(), 'LeviLauncher.exe');
}
function markerFile() {
  return path.join(engineDir(), 'engine.json');
}

function isEnabled() {
  return process.platform === 'win32' && Boolean(S.getConfig() && S.getConfig().bedrockEngine);
}

function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
  return h.digest('hex');
}

function engineInfo() {
  if (process.env.SPRUCE_LEVI_EXE) {
    const exe = process.env.SPRUCE_LEVI_EXE;
    return fs.existsSync(exe)
      ? { installed: true, path: exe, version: 'test', size: fs.statSync(exe).size }
      : { installed: false, path: exe, version: '', size: 0 };
  }
  const exe = enginePath();
  let st = null;
  try { st = fs.statSync(exe); } catch { st = null; }
  if (!st || !st.isFile()) return { installed: false, path: exe, version: ENGINE_TAG, size: 0, reason: 'missing' };
  let m = null;
  try { m = JSON.parse(fs.readFileSync(markerFile(), 'utf8')); } catch { m = null; }
  if (!(m && m.sha === ENGINE_SHA && m.size === st.size && m.mtimeMs === st.mtimeMs)) {
    if (st.size !== ENGINE_SIZE) return { installed: false, path: exe, version: ENGINE_TAG, size: st.size, reason: 'size' };
    let actual = '';
    try { actual = sha256File(exe); } catch { actual = ''; }
    if (actual !== ENGINE_SHA) return { installed: false, path: exe, version: ENGINE_TAG, size: st.size, reason: 'hash' };
    try { fs.writeFileSync(markerFile(), JSON.stringify({ sha: actual, size: st.size, mtimeMs: st.mtimeMs, tag: ENGINE_TAG, verifiedAt: Date.now() })); } catch { /* ignore */ }
  }
  return { installed: true, path: exe, version: ENGINE_TAG, size: st.size };
}

let enginePromise = null;
function mb(n) {
  return (Number(n) / 1048576).toFixed(1);
}

/** 首次使用下载引擎（GitHub 资源走 updateProxy / 内置镜像，最后回退直连；校验 SHA-256） */
async function ensureEngine(onProgress) {
  const cur = engineInfo();
  if (cur.installed) return cur;
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const dir = P.ensureDir(engineDir());
    const dest = path.join(dir, 'LeviLauncher.exe');
    try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
    if (onProgress) onProgress({ stage: 'meta', received: 0, total: ENGINE_SIZE, message: '正在连接 GitHub 发布页…' });
    await HZ.downloadWithMirrors(ENGINE_URL, dest, {
      expectedSha: ENGINE_SHA,
      label: ' LeviLauncher 引擎',
      timeout: 600000,
      attempts: 2,
      onProgress: (p) => {
        if (!onProgress) return;
        const total = Number(p && p.total) || ENGINE_SIZE;
        const received = Number(p && p.received) || 0;
        onProgress({ stage: 'download', received, total, message: `下载 LeviLauncher 引擎 ${mb(received)} / ${mb(total)} MB` });
      },
    });
    const st = fs.statSync(dest);
    try { fs.writeFileSync(markerFile(), JSON.stringify({ sha: ENGINE_SHA, size: st.size, mtimeMs: st.mtimeMs, tag: ENGINE_TAG, verifiedAt: Date.now() })); } catch { /* ignore */ }
    if (onProgress) onProgress({ stage: 'done', received: ENGINE_SIZE, total: ENGINE_SIZE, message: '引擎就绪' });
    return engineInfo();
  })().finally(() => { enginePromise = null; });
  return enginePromise;
}

function parseErrorPayload(stderr, stdout) {
  const texts = [String(stderr || ''), String(stdout || '')];
  for (const raw of texts) {
    const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    const lines = clean.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      const idx = line.indexOf('{');
      if (idx < 0) continue;
      try {
        const obj = JSON.parse(line.slice(idx));
        const e = obj && obj.error ? obj.error : null;
        if (e && (e.message || e.code)) {
          const msg = String(e.message || e.code);
          const hint = e.hint ? `（${e.hint}）` : '';
          return { code: String(e.code || ''), message: msg + hint };
        }
      } catch { /* 继续找上一行 */ }
    }
  }
  const last = String(stderr || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).pop();
  return { code: '', message: last || '' };
}

function validateName(name) {
  const s = String(name || '').trim();
  if (!s) throw new Error('请输入实例名称');
  if (s.length > 48) throw new Error('实例名称不能超过 48 个字符');
  if (/[\\/:*?"<>|\x00-\x1f]/.test(s) || /^[-.]/.test(s) || /[. ]$/.test(s)) {
    throw new Error('实例名称不能包含 \\ / : * ? " < > | 等字符，也不能以 - 或 . 开头');
  }
  return s;
}

function validateRef(ref) {
  const s = String(ref || '').trim();
  if (!s || s.startsWith('-')) throw new Error('参数无效');
  return s;
}

/**
 * 运行引擎命令行（无窗口），返回解析后的 JSON（无 JSON 输出时返回文本）。
 * 进度信息从 stderr 逐行回调 onLine。
 */
function run(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const info = engineInfo();
    if (!info.installed) { reject(new Error('LeviLauncher 引擎尚未下载，请先点击「下载引擎」')); return; }
    const testArgs = process.env.SPRUCE_LEVI_TEST_ARGS ? [process.env.SPRUCE_LEVI_TEST_ARGS] : [];
    const exe = process.env.SPRUCE_LEVI_TEST_ARGS ? process.execPath : info.path;
    let child;
    try {
      child = spawn(exe, [...testArgs, ...args], { windowsHide: true, windowsVerbatimArguments: false, stdio: ['ignore', 'pipe', 'pipe'], cwd: P.dataRoot(), env: { ...process.env } });
    } catch (err) { reject(err); return; }
    let stdout = '';
    let stderr = '';
    let errBuf = '';
    let settled = false;
    let timer = null;
    if (opts.timeout) {
      timer = setTimeout(() => {
        if (settled) return;
        try {
          if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
          else child.kill('SIGKILL');
        } catch { /* ignore */ }
        settled = true;
        reject(new Error('操作超时'));
      }, opts.timeout);
    }
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(val);
    };
    child.stdout.on('data', (buf) => { stdout += buf.toString(); if (stdout.length > 8 * 1024 * 1024) stdout = stdout.slice(-4096); });
    child.stderr.on('data', (buf) => {
      const text = buf.toString();
      stderr += text;
      if (stderr.length > 2 * 1024 * 1024) stderr = stderr.slice(-8192);
      errBuf += text;
      const lines = errBuf.split(/\r?\n/);
      errBuf = lines.pop() || '';
      if (opts.onLine) for (const l of lines) { const t = l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim(); if (t) { try { opts.onLine(t); } catch { /* ignore */ } } }
    });
    child.on('error', (err) => finish(reject, new Error(`无法启动 LeviLauncher 引擎：${err.message}`)));
    child.on('close', (code) => {
      if (opts.onLine && errBuf.trim()) { try { opts.onLine(errBuf.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim()); } catch { /* ignore */ } }
      if (code === 0) {
        const text = stdout.trim();
        if (!text) { finish(resolve, null); return; }
        const i = text.search(/[[{]/);
        if (i >= 0) {
          try { finish(resolve, JSON.parse(text.slice(i))); return; } catch { /* 非 JSON */ }
        }
        finish(resolve, text);
      } else {
        const pe = parseErrorPayload(stderr, stdout);
        const err = new Error(pe.message || `LeviLauncher 引擎返回错误（退出码 ${code}）`);
        err.code = pe.code || `EXIT_${code}`;
        err.exitCode = code;
        finish(reject, err);
      }
    });
  });
}

const cli = run;

// ---------------- 对外功能 ----------------

async function rawInstances() {
  const list = await cli(['instance', 'list', '--json', '--no-input'], { timeout: 45000 }).catch(() => []);
  if (!Array.isArray(list)) return [];
  return list.map((it) => ({
    name: String(it.name || ''),
    gameVersion: String(it.gameVersion || ''),
    channel: String(it.channel || 'release'),
    type: String(it.type || 'gdk'),
    isolated: Boolean(it.isolated),
    registered: Boolean(it.registered),
    running: Boolean(it.running),
    loaderVersion: it.loaderVersion ? String(it.loaderVersion) : '',
    console: Boolean(it.console),
    path: String(it.path || ''),
    isDefault: Boolean(it.isDefault),
  }));
}

async function accountStatus() {
  try {
    const a = await cli(['account', 'status', '--json', '--no-input'], { timeout: 30000 });
    return { signedIn: Boolean(a && a.signedIn), gamertag: String((a && a.gamertag) || ''), elevated: Boolean(a && a.elevated) };
  } catch (err) {
    return { signedIn: false, gamertag: '', error: err.message };
  }
}

async function status() {
  const eng = engineInfo();
  if (!eng.installed) return { engine: eng, account: null, instances: [] };
  const [account, instances] = await Promise.all([accountStatus(), rawInstances()]);
  return { engine: eng, account, instances };
}

async function login(onLine) {
  await cli(['account', 'login', '--json'], { timeout: 10 * 60 * 1000, onLine });
  return accountStatus();
}

let buildsCache = null; // { at, data }
async function searchBuilds({ force = false } = {}) {
  if (!force && buildsCache && Date.now() - buildsCache.at < 10 * 60 * 1000) return buildsCache.data;
  const arr = await cli(['installer', 'search', '--json', '--no-input'], { timeout: 120000 });
  const list = (Array.isArray(arr) ? arr : []).map((x) => ({
    version: String(x.version || ''),
    channel: String(x.channel || 'release'),
    type: String(x.type || 'gdk'),
    released: String(x.released || ''),
    md5: String(x.md5 || ''),
    loaderVersions: Array.isArray(x.loaderVersions) ? x.loaderVersions.map(String) : [],
    installedAs: Array.isArray(x.installedAs) ? x.installedAs.map(String) : [],
    downloaded: Boolean(x.downloaded),
  }));
  buildsCache = { at: Date.now(), data: list };
  return list;
}

async function installBuild(opts = {}, onLine) {
  const version = String(opts.version || '').trim();
  if (!/^[0-9][0-9A-Za-z._-]*$/.test(version)) throw new Error('版本号无效');
  const args = ['install', version, '--json', '--yes', '--no-input'];
  if (opts.name && String(opts.name).trim()) args.push('--name', validateName(opts.name));
  const buildType = String(opts.type || '').toLowerCase();
  if (buildType === 'gdk' || buildType === 'uwp') args.push('--type', buildType);
  // UWP 版本不支持 LeviLamina（引擎只允许 GDK 安装 --loader）
  if (opts.loader && buildType !== 'uwp') args.push('--loader');
  if (opts.isolation === false) args.push('--shared-data');
  if (opts.mirror && /^https?:\/\//i.test(String(opts.mirror))) args.push('--mirror', String(opts.mirror));
  const res = await cli(args, { timeout: 45 * 60 * 1000, onLine });
  buildsCache = null;
  return res;
}

async function launch(name) {
  return cli(['launch', validateName(name), '--detach', '--json', '--yes', '--no-input'], { timeout: 180000 });
}

async function removeInstance(name) {
  const res = await cli(['instance', 'remove', validateName(name), '--yes', '--json', '--no-input'], { timeout: 300000 });
  buildsCache = null;
  return res;
}

async function setDefault(name) {
  return cli(['use', validateName(name), '--json', '--no-input'], { timeout: 30000 });
}

async function mods(name) {
  const list = await cli(['mod', 'list', '-i', validateName(name), '--json', '--no-input'], { timeout: 90000 });
  if (!Array.isArray(list)) return [];
  return list.map((m) => ({
    ref: String(m.ref || ''),
    name: String(m.name || ''),
    version: String(m.version || ''),
    latest: String(m.latest || ''),
    outdated: Boolean(m.outdated),
    source: String(m.source || 'local'),
    enabled: Boolean(m.enabled),
    state: String(m.state || (m.enabled ? 'on' : 'off')),
    mods: Array.isArray(m.mods) ? m.mods.map((f) => ({ folder: String(f.folder || ''), name: String(f.name || ''), version: String(f.version || ''), type: String(f.type || ''), enabled: Boolean(f.enabled) })) : [],
  }));
}

async function searchMods(payload = {}) {
  const text = String((payload && payload.query) || '').trim();
  if (!text) return [];
  const args = ['mod', 'search', text, '--json', '--no-input', '--limit', '20'];
  if (payload.instance) args.push('-i', validateName(payload.instance));
  if (payload.game) args.push('--game', String(payload.game));
  const arr = await cli(args, { timeout: 90000 });
  if (!Array.isArray(arr)) return [];
  return arr.map((m) => ({
    id: String(m.id || ''),
    name: String(m.name || ''),
    description: String(m.description || ''),
    author: String(m.author || m.owner || ''),
    latest: String(m.latest || ''),
    downloads: Number(m.downloads && m.downloads.total != null ? m.downloads.total : m.downloads) || 0,
    projectUrl: String(m.projectUrl || ''),
  }));
}

async function installMod(payload = {}, onLine) {
  const name = validateName(payload.instance);
  const pkg = String(payload.pkg || '').trim();
  if (!/^(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:#[A-Za-z0-9_.-]+)?(?:@[A-Za-z0-9_.+-]+)?|https?:\/\/\S+)$/.test(pkg)) {
    throw new Error('模组标识无效（应为 owner/repo 或网址）');
  }
  return cli(['mod', 'install', pkg, '-i', name, '--yes', '--json', '--no-input'], { timeout: 15 * 60 * 1000, onLine });
}

async function modAction(payload = {}, onLine) {
  const name = validateName(payload.instance);
  const action = String(payload.action || '');
  if (!['enable', 'disable', 'remove'].includes(action)) throw new Error('不支持的模组操作');
  const ref = validateRef(payload.ref);
  return cli(['mod', action, ref, '-i', name, '--yes', '--json', '--no-input'], { timeout: 180000, onLine });
}

async function loaderVersions(payload = {}) {
  const args = ['loader', 'versions', '--json', '--no-input'];
  if (payload.instance) args.push('-i', validateName(payload.instance));
  else if (payload.game) args.push('--game', String(payload.game));
  const arr = await cli(args, { timeout: 60000 });
  if (!Array.isArray(arr)) return [];
  return arr.map((v) => ({ version: String(v.version || ''), gameVersion: String(v.gameVersion || ''), prerelease: Boolean(v.prerelease), installed: Boolean(v.installed) }));
}

async function loaderInstall(payload = {}, onLine) {
  const name = validateName(payload.instance);
  const args = ['loader', 'install'];
  if (payload.version) args.push(validateRef(payload.version));
  args.push('-i', name, '--yes', '--json', '--no-input');
  return cli(args, { timeout: 10 * 60 * 1000, onLine });
}

async function importFiles(payload = {}, onLine) {
  const name = validateName(payload.instance);
  const files = (Array.isArray(payload.files) ? payload.files : []).map((f) => String(f || '').trim()).filter((f) => f && fs.existsSync(f));
  if (!files.length) throw new Error('没有可导入的文件');
  return cli(['import', ...files, '-i', name, '--overwrite', '--json', '--no-input'], { timeout: 5 * 60 * 1000, onLine });
}

module.exports = {
  ENGINE_REPO, ENGINE_TAG, ENGINE_URL, ENGINE_SHA, ENGINE_SIZE,
  engineDir, enginePath, engineInfo, ensureEngine, isEnabled,
  run, cli, status, accountStatus, login, searchBuilds, installBuild, launch, removeInstance, setDefault,
  mods, searchMods, installMod, modAction, loaderVersions, loaderInstall, importFiles,
  _parseErrorPayload: parseErrorPayload, _validateName: validateName,
};
