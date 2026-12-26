'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const P = require('./paths');
const Platform = require('./platform');

// 陶瓦联机（Terracotta）：内置下载到启动器目录，提供一键启动、创建/加入房间控制
const FALLBACK_TAG = 'v0.4.2';
let child = null;
let port = 0;
let starting = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function installDir() {
  const base = P.portableBase();
  return base ? path.join(base, 'terracotta') : path.join(P.dataRoot(), 'terracotta');
}

function findExe() {
  try {
    const dir = installDir();
    if (!fs.existsSync(dir)) return '';
    const entries = fs.readdirSync(dir);
    const isWin = Platform.isWindows();
    const exactName = isWin ? 'terracotta.exe' : 'terracotta';
    const exact = entries.find((n) => n.toLowerCase() === exactName);
    if (exact) return path.join(dir, exact);
    const any = entries.find((n) => new RegExp(`^terracotta.*${isWin ? '\\.exe$' : '[^.]*$'}`, 'i').test(n));
    return any ? path.join(dir, any) : '';
  } catch { return ''; }
}

async function httpJson(portNum, urlPath, timeout = 2500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(`http://127.0.0.1:${portNum}${urlPath}`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// 从 %TEMP%/terracotta/terracotta.lock 读取端口（2 字节大端）
function readLockPort() {
  try {
    const lock = path.join(os.tmpdir(), 'terracotta', 'terracotta.lock');
    if (!fs.existsSync(lock)) return 0;
    const buf = fs.readFileSync(lock);
    if (buf.length >= 2) return buf.readUInt16BE(0);
  } catch { /* ignore */ }
  return 0;
}

async function detectRunningPort() {
  const candidates = [];
  if (port) candidates.push(port);
  const lp = readLockPort();
  if (lp && !candidates.includes(lp)) candidates.push(lp);
  for (const p of candidates) {
    try {
      const meta = await httpJson(p, '/meta', 1200);
      if (meta && meta.version) return p;
    } catch { /* not running */ }
  }
  return 0;
}

function parseTar(tar) {
  const entries = [];
  let off = 0;
  while (off + 512 <= tar.length) {
    const hdr = tar.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    let name = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    if (prefix) name = `${prefix}/${name}`;
    const sizeStr = hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr, 8) || 0;
    const type = String.fromCharCode(hdr[156] || 48);
    const dataStart = off + 512;
    if (type === '0' || type === '\0') entries.push({ name, data: tar.subarray(dataStart, dataStart + size) });
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

async function downloadBuffer(url, onProgress) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'SpruceLauncher/1.0.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    const chunks = [];
    let received = 0;
    let lastEmit = 0;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) {
          chunks.push(Buffer.from(value));
          received += value.length;
          const now = Date.now();
          if (onProgress && (now - lastEmit > 120)) {
            lastEmit = now;
            onProgress({ received, total, percent: total ? Math.min(99, Math.round((received / total) * 100)) : 0 });
          }
        }
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      chunks.push(buf);
      received = buf.length;
    }
    const data = Buffer.concat(chunks);
    if (total && data.length !== total) throw new Error('下载不完整');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveAsset() {
  const fallbackVersion = FALLBACK_TAG.replace(/^v/i, '');
  const fallbackName = Platform.terracottaAssetName(fallbackVersion);
  let tag = FALLBACK_TAG;
  let name = fallbackName;
  try {
    const pattern = new RegExp(Platform.terracottaAssetPattern(), 'i');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch('https://api.github.com/repos/burningtnt/Terracotta/releases/latest', {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'SpruceLauncher/1.0.0', Accept: 'application/vnd.github+json' },
      });
      if (res.ok) {
        const rel = await res.json();
        const asset = (rel.assets || []).find((a) => pattern.test(a.name || ''));
        if (asset) { tag = rel.tag_name || tag; name = asset.name; }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch { /* 使用内置兜底版本 */ }
  return {
    tag,
    name,
    urls: [
      `https://cnb.cool/HMCL-Terracotta/Terracotta/-/releases/download/${tag}/${name}`,
      `https://github.com/burningtnt/Terracotta/releases/download/${tag}/${name}`,
    ],
  };
}

async function download(onProgress) {
  const dir = P.ensureDir(installDir());
  const { tag, name, urls } = await resolveAsset();
  if (onProgress) onProgress({ phase: 'start', percent: 0, received: 0, total: 0, tag });
  let lastErr;
  let buf = null;
  for (const url of urls) {
    try {
      buf = await downloadBuffer(url, (p) => {
        if (onProgress) onProgress({ phase: 'download', percent: p.percent, received: p.received, total: p.total, tag });
      });
      if (buf && buf.length > 1024) break;
    } catch (err) {
      lastErr = err;
      buf = null;
    }
  }
  if (!buf) throw new Error(`下载陶瓦联机失败：${(lastErr && lastErr.message) || '网络不可用'}`);
  if (onProgress) onProgress({ phase: 'extract', percent: 99, received: buf.length, total: buf.length, tag });
  let tar;
  try { tar = zlib.gunzipSync(buf); } catch (err) { throw new Error('陶瓦联机压缩包解析失败'); }
  const entries = parseTar(tar);
  if (!entries.length) throw new Error('陶瓦联机压缩包为空');
  let wroteExe = false;
  const isWin = Platform.isWindows();
  for (const entry of entries) {
    const base = path.basename(entry.name || '');
    if (!base || base === '.' || base === '..') continue;
    const lower = base.toLowerCase();
    let outName = '';
    let executable = false;
    if (isWin) {
      if (lower.endsWith('.exe')) { outName = 'terracotta.exe'; wroteExe = true; executable = true; }
      else if (lower.endsWith('.dll')) outName = base;
      else continue;
    } else if (lower === 'terracotta' || /^terracotta[^.]*$/.test(lower)) {
      outName = 'terracotta'; wroteExe = true; executable = true;
    } else if (lower.endsWith('.dylib') || lower.endsWith('.so') || /\.so\.\d+$/.test(lower)) {
      outName = base;
    } else {
      continue;
    }
    const tmp = path.join(dir, `${outName}.tmp`);
    await fsp.writeFile(tmp, entry.data);
    await fsp.rename(tmp, path.join(dir, outName)).catch(async () => {
      await fsp.rm(path.join(dir, outName), { force: true });
      await fsp.rename(tmp, path.join(dir, outName));
    });
    if (executable && !isWin) {
      try { await fsp.chmod(path.join(dir, outName), 0o755); } catch { /* ignore */ }
    }
  }
  if (!wroteExe) throw new Error('陶瓦联机压缩包中未找到主程序');
  if (onProgress) onProgress({ phase: 'done', percent: 100, received: buf.length, total: buf.length, tag });
  return await status();
}

async function status() {
  const exe = findExe();
  let running = false;
  let portNum = 0;
  let version = '';
  if (exe) {
    portNum = await detectRunningPort();
    running = Boolean(portNum);
    if (running) {
      port = portNum;
      try {
        const meta = await httpJson(portNum, '/meta', 1500);
        version = (meta && meta.version) || '';
      } catch { /* ignore */ }
    }
  } else if (!starting) {
    running = false;
  }
  return { installed: Boolean(exe), exe, running, port: running ? portNum : 0, version, dir: installDir() };
}

async function start() {
  if (starting) return starting;
  starting = (async () => {
    const exe = findExe();
    if (!exe) throw new Error('未安装陶瓦联机，请先下载');
    const existing = await detectRunningPort();
    if (existing) { port = existing; return await status(); }
    const dir = installDir();
    const portFile = path.join(dir, `.port-${Date.now()}.json`);
    try { fs.rmSync(portFile, { force: true }); } catch { /* ignore */ }
    child = spawn(exe, ['--hmcl', portFile], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    let info = null;
    for (let i = 0; i < 70; i += 1) {
      await sleep(150);
      try {
        if (fs.existsSync(portFile)) {
          const raw = fs.readFileSync(portFile, 'utf8');
          if (raw.trim()) { info = JSON.parse(raw); if (info && info.port) break; }
        }
      } catch { /* retry */ }
    }
    try { fs.rmSync(portFile, { force: true }); } catch { /* ignore */ }
    if (!info || !info.port) throw new Error('陶瓦联机启动超时，请重试');
    port = Number(info.port);
    return await status();
  })();
  try {
    return await starting;
  } finally {
    starting = null;
  }
}

async function stop() {
  let p = port || readLockPort();
  if (p) {
    try { await httpJson(p, '/panic?peaceful=true', 2500); } catch { /* already stopped */ }
  }
  await sleep(400);
  const alive = await detectRunningPort();
  if (alive) {
    // 仍未退出时兜底结束进程
    try {
      if (Platform.isWindows()) {
        const { execFile } = require('child_process');
        await new Promise((resolve) => execFile('taskkill', ['/IM', 'terracotta.exe', '/F'], { windowsHide: true, timeout: 3000 }, () => resolve()));
      } else if (child && child.pid) {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        await sleep(400);
      }
    } catch { /* ignore */ }
  }
  port = 0;
  child = null;
  return await status();
}

async function api(action, params = {}) {
  const p = await detectRunningPort();
  if (!p) throw new Error('陶瓦联机未启动');
  port = p;
  let url = '';
  if (action === 'state') url = '/state';
  else if (action === 'meta') url = '/meta';
  else if (action === 'reset') url = '/state/ide';
  else if (action === 'create') {
    const q = new URLSearchParams();
    if (params.room) q.set('room', String(params.room).trim());
    if (params.player) q.set('player', String(params.player).trim());
    url = `/state/scanning?${q.toString()}`;
  } else if (action === 'join') {
    const q = new URLSearchParams();
    q.set('room', String(params.room || '').trim());
    if (params.player) q.set('player', String(params.player).trim());
    url = `/state/guesting?${q.toString()}`;
  } else {
    throw new Error('未知操作');
  }
  if (action === 'create' || action === 'join' || action === 'reset') {
    // 控制接口只返回 200 状态码，不一定带 JSON
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(`http://127.0.0.1:${p}${url}`, { signal: ctrl.signal });
      if (!res.ok) throw new Error(action === 'join' ? '邀请码无效或当前状态不可加入' : `请求失败 HTTP ${res.status}`);
    } finally { clearTimeout(timer); }
    await sleep(250);
    return await httpJson(p, '/state', 2500);
  }
  return await httpJson(p, url, 4000);
}

module.exports = { installDir, findExe, status, download, start, stop, api };
