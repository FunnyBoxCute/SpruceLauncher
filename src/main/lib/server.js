'use strict';

/**
 * 一键开服：为某个版本创建 / 启动 Minecraft 服务端。
 *
 * 支持原版、Fabric、Quilt、Forge、NeoForge：
 *   - 原版：从官方版本清单下载 server.jar
 *   - Fabric / Quilt：调用官方安装器生成服务端启动文件与依赖库
 *   - Forge / NeoForge：调用官方安装器 --installServer，生成 libraries + 启动参数文件
 * 服务端目录默认 <游戏目录>/servers/<版本名>，可自行选择；配置保存在目录里的 spruce-server.json。
 * 启动后日志、状态通过 server:event 推送给界面，控制台支持输入指令（stop / list / op 等）。
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const P = require('./paths');
const M = require('./mojang');
const H = require('./http');
const I = require('./install');
const J = require('./java');
const Legacy = require('./legacy');
const EA = require('./erroranalyze');
const Platform = require('./platform');
const { getConfig } = require('./store');

const SUPPORTED_LOADERS = ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge'];
const FABRIC_INSTALLER_META = 'https://meta.fabricmc.net/v2/versions/installer';
const QUILT_INSTALLER_META = 'https://meta.quiltmc.org/v3/versions/installer';
const META_FILE = 'spruce-server.json';

/** dir 对应的运行时记录；停止后保留 logs 供界面查看 */
const runtime = new Map();
/** 正在准备（下载 / 安装）的目录，避免并发启动同一个服务端 */
const preparing = new Set();

function keyOf(dir) {
  const resolved = path.resolve(String(dir || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function normalizeDir(dir) {
  const s = String(dir || '').trim();
  if (!s) throw new Error('请指定服务端目录');
  const resolved = path.resolve(s);
  return resolved;
}

function safeDirName(versionId) {
  let v = String(versionId || 'server').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/[. ]+$/g, '').trim();
  if (!v) v = 'server';
  if (v.length > 64) v = v.slice(0, 64).replace(/[. ]+$/g, '');
  return v;
}

function serversRoot() {
  return path.join(getConfig().gameDir, 'servers');
}

function defaultServerDir(versionId) {
  return path.join(serversRoot(), safeDirName(versionId));
}

function isSupportedLoader(loader) {
  return SUPPORTED_LOADERS.includes(String(loader || ''));
}

function versionInfo(versionId) {
  const id = String(versionId || '').trim();
  if (!id) throw new Error('请选择要开服的版本');
  const v = M.listInstalled().find((x) => x.id === id);
  if (!v) throw new Error(`版本 ${id} 不存在或未安装`);
  return {
    versionId: v.id,
    gameVersion: v.gameVersion || v.id,
    loader: v.loader || 'vanilla',
    loaderVersion: v.loaderVersion || '',
  };
}

// ---------------- 纯函数：配置与校验 ----------------

function validateConfig(payload = {}) {
  const port = Number(payload.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1–65535 之间的整数');
  const memoryMb = Number(payload.memoryMb);
  if (!Number.isFinite(memoryMb) || memoryMb < 512 || memoryMb > 65536) throw new Error('服务端内存需要在 512 到 65536 MB 之间');
  if (payload.acceptEula !== true) throw new Error('需要先阅读并同意 Minecraft EULA（https://aka.ms/MinecraftEULA）');
  return {
    port,
    memoryMb: Math.round(memoryMb),
    onlineMode: payload.onlineMode !== false,
    motd: String(payload.motd == null ? '' : payload.motd).replace(/[\r\n]/g, ' ').trim().slice(0, 120) || 'A Minecraft Server',
  };
}

function sanitizeMotd(s) {
  return String(s == null ? '' : s).replace(/[\r\n]/g, ' ').trim().slice(0, 120);
}

/** 更新 server.properties 中的键值，保留其余行与注释；baseText 为空时写入标准头部 */
function buildServerProperties(baseText, opts = {}) {
  const updates = {};
  if (opts.port != null) updates['server-port'] = String(Number(opts.port));
  if (opts.onlineMode != null) updates['online-mode'] = opts.onlineMode ? 'true' : 'false';
  if (opts.motd != null) updates['motd'] = sanitizeMotd(opts.motd) || 'A Minecraft Server';
  if (opts.maxPlayers != null) updates['max-players'] = String(Number(opts.maxPlayers));
  const src = String(baseText || '');
  const lines = src ? src.split(/\r?\n/) : [];
  const seen = new Set();
  const out = [];
  for (const line of lines) {
    const m = /^([^#!\s][^=]*)=(.*)$/.exec(line);
    if (m && Object.prototype.hasOwnProperty.call(updates, m[1].trim())) {
      const k = m[1].trim();
      out.push(`${k}=${updates[k]}`);
      seen.add(k);
    } else {
      out.push(line);
    }
  }
  for (const [k, v] of Object.entries(updates)) {
    if (!seen.has(k)) out.push(`${k}=${v}`);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return `${out.join('\n')}\n`;
}

// ---------------- 目录与文件工具 ----------------

function readServerMeta(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, META_FILE), 'utf8'));
    if (j && typeof j === 'object') return j;
  } catch { /* ignore */ }
  return null;
}

function writeServerMeta(dir, meta) {
  P.ensureDir(dir);
  fs.writeFileSync(path.join(dir, META_FILE), JSON.stringify(meta, null, 2));
}

function preparedKeyOf(gameVersion, loader, loaderVersion) {
  return `${gameVersion}|${loader || 'vanilla'}|${loaderVersion || ''}`;
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    try { srv.listen(port, '0.0.0.0'); } catch { resolve(false); }
  });
}

async function findFreePort(start = 25565) {
  for (let p = start; p < start + 60 && p <= 65535; p += 1) {
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(p)) return p;
  }
  return start;
}

function findExistingJar(dir, candidates) {
  for (const c of candidates) {
    if (fs.existsSync(path.join(dir, c))) return c;
  }
  return '';
}

function listJarNames(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.jar$/i.test(e.name))
      .map((e) => e.name);
  } catch { return []; }
}

function listVersionDirs(rootAbs) {
  try {
    return fs.readdirSync(rootAbs, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return []; }
}

/** 查找 Forge / NeoForge 安装器生成的启动参数文件（相对目录，使用 /） */
function findArgsFile(dir, loader) {
  const roots = loader === 'neoforge'
    ? ['libraries/net/neoforged/neoforge', 'libraries/net/neoforged/forge']
    : ['libraries/net/minecraftforge/forge'];
  const names = Platform.isWindows() ? ['win_args.txt', 'args.txt'] : ['unix_args.txt', 'args.txt'];
  const hits = [];
  for (const relRoot of roots) {
    const absRoot = path.join(dir, relRoot);
    for (const ver of listVersionDirs(absRoot)) {
      for (const n of names) {
        const rel = `${relRoot}/${ver}/${n}`;
        if (fs.existsSync(path.join(dir, rel))) hits.push({ rel, mtime: fs.statSync(path.join(dir, rel)).mtimeMs });
      }
    }
  }
  if (!hits.length) return '';
  hits.sort((a, b) => b.mtime - a.mtime);
  return hits[0].rel;
}

/**
 * 判断目录中的服务端启动文件：
 *   { type: 'jar', jar } | { type: 'args', file } | null
 */
function resolveLaunchSpec(dir, loader) {
  const ldr = loader || 'vanilla';
  if (!fs.existsSync(dir)) return null;
  if (ldr === 'vanilla') {
    const jar = findExistingJar(dir, ['server.jar']);
    return jar ? { type: 'jar', jar } : null;
  }
  if (ldr === 'fabric') {
    const jar = findExistingJar(dir, ['fabric-server-launch.jar', 'fabric-server-launcher.jar'])
      || listJarNames(dir).find((n) => /^fabric-server-launch.*\.jar$/i.test(n)) || '';
    return jar ? { type: 'jar', jar } : null;
  }
  if (ldr === 'quilt') {
    const jar = findExistingJar(dir, ['quilt-server-launch.jar'])
      || listJarNames(dir).find((n) => /^quilt-server-launch.*\.jar$/i.test(n)) || '';
    return jar ? { type: 'jar', jar } : null;
  }
  if (ldr === 'forge' || ldr === 'neoforge') {
    const argsFile = findArgsFile(dir, ldr);
    if (argsFile) return { type: 'args', file: argsFile };
    const jars = listJarNames(dir).filter((n) => {
      if (!/^(forge|neoforge|minecraft_server).*\.jar$/i.test(n)) return false;
      return !/(installer|sources|javadoc|shim|userdev|client|patch|mappings)/i.test(n);
    });
    if (jars.length) {
      jars.sort((a, b) => a.length - b.length || a.localeCompare(b));
      return { type: 'jar', jar: jars[0] };
    }
    return null;
  }
  return null;
}

function cleanupServerFiles(dir) {
  for (const name of ['libraries', 'server.jar', 'fabric-server-launch.jar', 'fabric-server-launcher.jar', 'quilt-server-launch.jar', 'run.bat', 'run.sh', 'user_jvm_args.txt', 'start-server.bat', 'start-server.sh']) {
    try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const n of listJarNames(dir)) {
    if (/^(forge|neoforge|quilt-server-launch|fabric-server-launch)/i.test(n)) {
      try { fs.rmSync(path.join(dir, n), { force: true }); } catch { /* ignore */ }
    }
  }
}

// ---------------- Java 与子进程 ----------------

function requiredJavaMajor(versionId, gameVersion) {
  try {
    const merged = M.resolveMerged(versionId);
    return Legacy.effectiveJavaMajor(versionId, merged, 8) || 8;
  } catch { /* ignore */ }
  try {
    const vj = M.readVersionJson(gameVersion);
    return Legacy.effectiveJavaMajor(gameVersion, vj || {}, 8) || 8;
  } catch { return 8; }
}

async function ensureJava(requiredMajor, onProgress) {
  let java = await J.pick(requiredMajor);
  if (java) return java;
  onProgress({ stage: 'java', percent: 4, message: `本机没有 Java ${requiredMajor}，正在自动下载运行时…` });
  const dl = await J.downloadJava(requiredMajor, {
    onProgress: (p) => {
      const pct = p && p.phase !== 'extract' && p.total ? Math.min(1, (p.received || 0) / Math.max(1, p.total)) : 0;
      onProgress({ stage: 'java', percent: 4 + Math.round(pct * 8), message: p && p.phase === 'extract' ? '解压 Java 运行时' : `下载 Java ${requiredMajor} 运行时…` });
    },
  });
  try { if (typeof J.clearCache === 'function') J.clearCache(); } catch { /* ignore */ }
  java = (await J.versionOf(dl.path)) || { path: dl.path, major: requiredMajor, version: String(requiredMajor) };
  if (!java || !java.path) throw new Error(`自动下载 Java ${requiredMajor} 失败，请先在设置里安装 Java ${requiredMajor}`);
  return java;
}

function runJava(javaPath, args, { cwd, onOutput, timeoutMs = 15 * 60 * 1000, label = '服务端' } = {}) {
  return new Promise((resolve, reject) => {
    // 安装器在 Windows 下默认按系统代码页输出，统一强制 UTF-8 避免日志乱码
    const fullArgs = ['-Dfile.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8', ...args];
    const child = spawn(javaPath, fullArgs, { cwd, windowsHide: true });
    let log = '';
    let last = '';
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const onData = (buf) => {
      const s = buf.toString();
      log += s;
      const lines = s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (lines.length) {
        last = lines[lines.length - 1].slice(0, 180);
        if (typeof onOutput === 'function') onOutput(last, s);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(() => reject(new Error(`服务端安装器运行超时${last ? `：${last}` : ''}`)));
    }, timeoutMs);
    child.on('error', (err) => {
      finish(() => reject(new Error(`无法运行服务端安装器：${err && err.message ? err.message : err}`)));
    });
    child.on('close', (code) => {
      finish(() => {
        if (code === 0) resolve({ code, log });
        else {
          const analysis = EA.analyzeInstallerLog(log, { label, exitCode: code, action: '安装服务端' });
          const err = new Error(analysis.message || `服务端安装器退出码 ${code}${last ? `：${last}` : ''}`);
          err.analysis = analysis;
          reject(err);
        }
      });
    });
  });
}

// ---------------- 获取原版 JSON / 安装器 ----------------

async function getVanillaJson(gameVersion) {
  const manifest = await M.getManifest();
  const entry = (manifest.versions || []).find((v) => v.id === gameVersion);
  if (!entry || !entry.url) throw new Error(`找不到 Minecraft ${gameVersion} 的官方版本信息`);
  return H.json(entry.url, { errorContext: { action: '获取服务端版本信息', label: 'Minecraft' } });
}

function mapPct(base, span, inner) {
  return Math.max(0, Math.min(100, Math.round(base + ((Number(inner) || 0) / 100) * span)));
}

function downloadProgress(base, span) {
  return (p) => {
    const ratio = p && p.total ? Math.min(1, (p.received || 0) / Math.max(1, p.total)) : 0;
    return Math.round(base + ratio * span);
  };
}

async function downloadInstaller(url, dest, label, onProgress, base, span) {
  P.ensureDir(path.dirname(dest));
  await H.download(url, dest, {
    timeout: 900000,
    retries: 3,
    errorContext: { action: '下载安装器', label },
    onProgress: (p) => onProgress({ stage: 'download', percent: mapPct(base, span, downloadProgress(0, 100)(p)), message: `下载 ${label} 安装器` }),
  });
}

async function fabricInstaller() {
  const list = await H.json(FABRIC_INSTALLER_META, { errorContext: { action: '获取 Fabric 安装器信息', label: 'Fabric' } });
  const arr = Array.isArray(list) ? list : [];
  const pick = arr.find((x) => x && x.stable) || arr[0];
  if (!pick || !pick.url) throw new Error('没有找到可用的 Fabric 安装器');
  return { url: pick.url, version: pick.version || 'latest' };
}

async function quiltInstaller() {
  const list = await H.json(QUILT_INSTALLER_META, { errorContext: { action: '获取 Quilt 安装器信息', label: 'Quilt' } });
  const arr = Array.isArray(list) ? list : [];
  const pick = arr[0];
  if (!pick || !pick.url) throw new Error('没有找到可用的 Quilt 安装器');
  return { url: pick.url, version: pick.version || 'latest', sha1: pick.hashes && pick.hashes.sha1 };
}

async function resolveLoaderVersion(gameVersion, loader, loaderVersion) {
  if (loaderVersion) return loaderVersion;
  const list = await I.fetchLoaderVersions(gameVersion, loader);
  const pick = (list || []).find((v) => v.stable !== false) || (list || [])[0];
  if (!pick) throw new Error(`没有找到适用于 Minecraft ${gameVersion} 的 ${loader} 版本`);
  return String(pick.version);
}

// ---------------- 准备服务端 ----------------

async function prepareServer(ctx, onProgress, emitRaw) {
  const { dir, gameVersion, loader, loaderVersion, java } = ctx;
  const report = (percent, message, stage = 'prepare') => onProgress({ percent, message, stage });
  P.ensureDir(dir);
  const key = preparedKeyOf(gameVersion, loader, loaderVersion);
  const meta = readServerMeta(dir) || {};
  const existing = resolveLaunchSpec(dir, loader);
  if (!ctx.forceReinstall && meta.preparedKey === key && existing) {
    report(86, '服务端文件已就绪', 'ready');
  } else {
    if (ctx.forceReinstall || (meta.preparedKey && meta.preparedKey !== key)) cleanupServerFiles(dir);
    else if (!existing) cleanupServerFiles(dir);

    if (loader === 'vanilla') {
      report(8, `获取 Minecraft ${gameVersion} 服务端信息…`);
      const json = await getVanillaJson(gameVersion);
      const dl = json && json.downloads && json.downloads.server;
      if (!dl || !dl.url) throw new Error(`Minecraft ${gameVersion} 没有可下载的官方服务端`);
      report(12, `下载 Minecraft ${gameVersion} 服务端…`);
      await H.download(dl.url, path.join(dir, 'server.jar'), {
        sha1: dl.sha1,
        size: dl.size,
        timeout: 900000,
        retries: 4,
        errorContext: { action: '下载服务端', label: 'Minecraft' },
        onProgress: (p) => report(mapPct(12, 68, p && p.total ? ((p.received || 0) / Math.max(1, p.total)) * 100 : 0), `下载 Minecraft ${gameVersion} 服务端…`),
      });
    } else if (loader === 'fabric') {
      const inst = await fabricInstaller();
      const cache = path.join(P.ensureDir(path.join(P.dataRoot(), 'installers')), `fabric-installer-${inst.version}.jar`);
      if (!fs.existsSync(cache)) {
        report(10, '下载 Fabric 安装器…');
        await downloadInstaller(inst.url, cache, 'Fabric', (p) => report(p.percent, p.message), 10, 12);
      }
      report(24, '运行 Fabric 服务端安装器（下载依赖库，可能需要几分钟）…');
      const args = ['-Djava.awt.headless=true', '-jar', cache, 'server', '-dir', dir, '-mcversion', gameVersion, '-loader', loaderVersion, '-downloadMinecraft'];
      await runJava(java.path, args, {
        cwd: dir, label: 'Fabric',
        onOutput: (last) => report(60, `Fabric 安装器：${last}`),
      });
    } else if (loader === 'quilt') {
      const inst = await quiltInstaller();
      const cache = path.join(P.ensureDir(path.join(P.dataRoot(), 'installers')), `quilt-installer-${inst.version}.jar`);
      if (!fs.existsSync(cache)) {
        report(10, '下载 Quilt 安装器…');
        await downloadInstaller(inst.url, cache, 'Quilt', (p) => report(p.percent, p.message), 10, 12);
      }
      report(24, '运行 Quilt 服务端安装器（下载依赖库，可能需要几分钟）…');
      // Quilt 安装器的 --install-dir 遇到带空格的路径会拆词报 Invalid option，统一在目标目录内用 --install-dir=.
      const args = ['-Djava.awt.headless=true', '-jar', cache, 'install', 'server', gameVersion, loaderVersion, '--install-dir=.', '--create-scripts', '--download-server'];
      await runJava(java.path, args, {
        cwd: dir, label: 'Quilt',
        onOutput: (last) => report(60, `Quilt 安装器：${last}`),
      });
    } else if (loader === 'forge' || loader === 'neoforge') {
      report(8, `获取 ${loader} 版本列表…`);
      const list = await I.fetchLoaderVersions(gameVersion, loader);
      const entry = (list || []).find((v) => String(v.version) === String(loaderVersion))
        || (list || []).find((v) => String(v.full) === String(loaderVersion))
        || (list || []).find((v) => v.stable !== false)
        || (list || [])[0];
      if (!entry || !entry.url) throw new Error(`没有找到适用于 Minecraft ${gameVersion} 的 ${loader} 安装器`);
      const cache = path.join(P.ensureDir(path.join(P.dataRoot(), 'installers')), `${loader}-${entry.version}-installer.jar`);
      if (!fs.existsSync(cache)) {
        report(10, `下载 ${loader} ${entry.version} 安装器…`);
        await downloadInstaller(entry.url, cache, loader === 'forge' ? 'Forge' : 'NeoForge', (p) => report(p.percent, p.message), 10, 14);
      }
      report(26, `运行 ${loader} 服务端安装器（下载依赖库，可能需要几分钟）…`);
      const args = ['-Djava.awt.headless=true', '-jar', cache, '--installServer', dir];
      await runJava(java.path, args, {
        cwd: dir, label: loader === 'forge' ? 'Forge' : 'NeoForge',
        onOutput: (last) => report(60, `${loader === 'forge' ? 'Forge' : 'NeoForge'} 安装器：${last}`),
      });
    } else {
      throw new Error(`暂不支持 ${loader} 服务端`);
    }

    const spec = resolveLaunchSpec(dir, loader);
    if (!spec) throw new Error(`${loader} 服务端安装完成，但没有找到启动文件，请查看日志或重试`);
    const nextMeta = { ...(readServerMeta(dir) || {}), preparedKey: key, loader, gameVersion, loaderVersion, prepAt: Date.now() };
    writeServerMeta(dir, nextMeta);
    report(86, '服务端文件安装完成', 'ready');
  }
  emitRaw && emitRaw({ stage: 'ready' });
}

// ---------------- 启动 / 停止 / 指令 ----------------

function stripAnsi(s) {
  return String(s || '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
}

function launchArgsFor(spec, memoryMb, dir) {
  const mem = `-Xmx${memoryMb}M`;
  const xms = `-Xms${Math.min(512, memoryMb)}M`;
  const base = [xms, mem, '-Dfile.encoding=UTF-8', '-Dlog4j2.formatMsgNoLookups=true', '-Djava.awt.headless=true'];
  if (spec.type === 'jar') return [...base, '-jar', spec.jar, 'nogui'];
  if (spec.type === 'args') return [...base, `@${spec.file}`, 'nogui'];
  return [...base, 'nogui'];
}

function writeStartScript(dir, javaPath, spec, memoryMb) {
  const args = launchArgsFor(spec, memoryMb, dir);
  const quote = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
  const argLine = args.map((a) => (/^[A-Za-z0-9_./@:=+-]+$/.test(a) ? a : quote(a))).join(' ');
  try {
    if (Platform.isWindows()) {
      const content = `@echo off\r\ncd /d "%~dp0"\r\n${quote(javaPath)} ${argLine}\r\npause\r\n`;
      fs.writeFileSync(path.join(dir, 'start-server.bat'), content, 'utf8');
    } else {
      const content = `#!/bin/sh\ncd "$(dirname "$0")"\nexec ${quote(javaPath)} ${argLine} "$@"\n`;
      const f = path.join(dir, 'start-server.sh');
      fs.writeFileSync(f, content, 'utf8');
      try { fs.chmodSync(f, 0o755); } catch { /* ignore */ }
    }
  } catch { /* 启动脚本只是附加功能，失败不影响一键开服 */ }
}

function getRuntime(dir) {
  return runtime.get(keyOf(dir)) || null;
}

function publicState(dir) {
  const rt = getRuntime(dir);
  if (!rt || !rt.child) return { state: 'stopped', pid: 0 };
  return { state: rt.state, pid: rt.pid || 0 };
}

function isActive(rt) {
  return Boolean(rt && rt.child && !rt.exited);
}

async function startServer(payload = {}, hooks = {}) {
  const onProgress = typeof hooks.onProgress === 'function' ? hooks.onProgress : () => {};
  const emit = typeof hooks.onEvent === 'function' ? hooks.onEvent : () => {};
  const info = versionInfo(payload.versionId);
  const cfg = getConfig();
  const dir = normalizeDir(payload.dir || defaultServerDir(info.versionId));
  const key = keyOf(dir);
  const existingRt = runtime.get(key);
  if (isActive(existingRt)) throw new Error('该服务端已在运行');
  if (preparing.has(key)) throw new Error('该服务端正准备中，请稍候');
  const conf = validateConfig(payload);

  let loader = isSupportedLoader(payload.loader) ? payload.loader : (isSupportedLoader(info.loader) ? info.loader : 'vanilla');
  if (loader !== 'vanilla' && loader !== info.loader) {
    throw new Error(`服务端类型 ${loader} 与当前版本（${info.loader}）不匹配，只能选择原版或 ${info.loader}`);
  }
  let loaderVersion = loader === 'vanilla' ? '' : String(payload.loaderVersion || info.loaderVersion || '');
  if (loader !== 'vanilla' && !loaderVersion) loaderVersion = await resolveLoaderVersion(info.gameVersion, loader, '');

  preparing.add(key);
  try {
    P.ensureDir(dir);
    const required = requiredJavaMajor(info.versionId, info.gameVersion);
    onProgress({ dir, stage: 'java', percent: 2, message: `检查 Java ${required} 运行时…` });
    const java = await ensureJava(required, (p) => onProgress({ dir, ...p }));

    const prepCtx = {
      dir,
      gameVersion: info.gameVersion,
      loader,
      loaderVersion,
      java,
      forceReinstall: Boolean(payload.forceReinstall),
    };
    await prepareServer(prepCtx, (p) => onProgress({ dir, ...p }), (extra) => emit({ dir, type: 'progress', ...extra }));

    // EULA 与基础配置（放在安装器之后写入，避免被安装器生成的默认文件覆盖）
    fs.writeFileSync(path.join(dir, 'eula.txt'), `#By changing the setting below to TRUE you are indicating your agreement to our EULA (https://aka.ms/MinecraftEULA).\neula=true\n`, 'utf8');
    const propsFile = path.join(dir, 'server.properties');
    let baseProps = '';
    try { if (fs.existsSync(propsFile)) baseProps = fs.readFileSync(propsFile, 'utf8'); } catch { /* ignore */ }
    if (!baseProps) baseProps = '#Minecraft server properties\n';
    fs.writeFileSync(propsFile, buildServerProperties(baseProps, {
      port: conf.port, onlineMode: conf.onlineMode, motd: conf.motd,
    }), 'utf8');

    const spec = resolveLaunchSpec(dir, loader);
    if (!spec) throw new Error(`未找到 ${loader} 服务端启动文件，请尝试勾选「重新安装服务端文件」后再试`);
    writeStartScript(dir, java.path, spec, conf.memoryMb);

    const oldMeta = readServerMeta(dir) || {};
    const meta = {
      ...oldMeta,
      format: 'spruce-server',
      versionId: info.versionId,
      gameVersion: info.gameVersion,
      loader,
      loaderVersion,
      port: conf.port,
      memoryMb: conf.memoryMb,
      onlineMode: conf.onlineMode,
      motd: conf.motd,
      preparedKey: preparedKeyOf(info.gameVersion, loader, loaderVersion),
      javaPath: java.path,
      updatedAt: Date.now(),
      createdAt: oldMeta.createdAt || Date.now(),
    };
    writeServerMeta(dir, meta);

    onProgress({ dir, stage: 'launch', percent: 96, message: '正在启动服务端…' });
    const args = launchArgsFor(spec, conf.memoryMb, dir);
    const env = { ...process.env };
    delete env.JAVA_TOOL_OPTIONS;

    const logDir = P.ensureDir(P.logsDir());
    const logFile = path.join(logDir, `server-${safeDirName(info.versionId)}-${Date.now()}.log`);
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    logStream.write(`# ${new Date().toISOString()}\n# Server: ${info.versionId} (${info.gameVersion} / ${loader} ${loaderVersion})\n# Java: ${java.path}\n# Command: ${args.join(' ')}\n\n`);

    const rt = {
      dir,
      key,
      child: null,
      state: 'starting',
      pid: 0,
      logs: [],
      stopping: false,
      exited: false,
      logFile,
      waiters: [],
      startedAt: Date.now(),
    };
    const child = spawn(java.path, args, { cwd: dir, env, windowsHide: true });
    rt.child = child;
    rt.pid = child.pid || 0;
    runtime.set(key, rt);

    const pushLine = (stream, raw) => {
      const text = stripAnsi(raw);
      if (!text.trim()) return;
      for (const line of text.split(/\n/)) {
        if (!line.trim()) continue;
        const entry = { stream, text: line };
        rt.logs.push(entry);
        if (rt.logs.length > 800) rt.logs.splice(0, rt.logs.length - 800);
        emit({ dir, type: 'log', stream, line, text: line });
        if (rt.state === 'starting' && /Done \(\d+(?:\.\d+)?s\)!|For help, type "help"/i.test(line)) {
          rt.state = 'running';
          emit({ dir, type: 'state', state: 'running', pid: rt.pid });
        }
      }
    };
    const forward = (stream) => (buf) => {
      const s = buf.toString();
      logStream.write(s);
      pushLine(stream, s);
    };
    child.stdout.on('data', forward('out'));
    child.stderr.on('data', forward('err'));
    const finalize = (code, signal) => {
      if (rt.exited) return;
      rt.exited = true;
      rt.child = null;
      const wasStopping = rt.stopping;
      rt.state = 'stopped';
      logStream.write(`\n[进程结束] code=${code} signal=${signal}${wasStopping ? ' stopped-by-launcher' : ''}\n`);
      logStream.end();
      emit({ dir, type: 'state', state: 'stopped', pid: 0 });
      emit({ dir, type: 'exit', code: code === null || code === undefined ? (wasStopping ? 0 : -1) : code, stopped: wasStopping, signal: signal || null });
      for (const w of rt.waiters.splice(0)) { try { w(); } catch { /* ignore */ } }
    };
    child.on('error', (err) => {
      logStream.write(`\n[启动失败] ${err && (err.stack || err.message)}\n`);
      emit({ dir, type: 'log', stream: 'err', text: `[启动失败] ${err && err.message ? err.message : err}`, line: `[启动失败] ${err && err.message ? err.message : err}` });
      finalize(-1, null);
    });
    child.on('close', (code, signal) => finalize(code, signal));
    emit({ dir, type: 'state', state: 'starting', pid: rt.pid });
    onProgress({ dir, stage: 'launch', percent: 100, message: '服务端已启动，正在等待加载完成…' });
    return {
      ok: true,
      dir,
      pid: rt.pid,
      state: rt.state,
      java,
      launch: { type: spec.type, file: spec.jar || spec.file || '' },
      port: conf.port,
      logFile,
    };
  } finally {
    preparing.delete(key);
  }
}

function activeRuntimeOf(dir) {
  const rt = getRuntime(dir);
  return isActive(rt) ? rt : null;
}

async function stopServer(payload = {}) {
  const dir = normalizeDir(payload.dir);
  const rt = activeRuntimeOf(dir);
  if (!rt) return { ok: true, running: false, message: '服务端未在运行' };
  rt.stopping = true;
  try { rt.child.stdin.write('stop\n'); } catch { /* ignore */ }
  const exited = await new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(t1); clearTimeout(t2); resolve(v); } };
    rt.waiters.push(() => finish(true));
    // 先等 12 秒优雅保存并退出，超时后强制结束进程树
    const t1 = setTimeout(() => {
      try {
        if (Platform.isWindows()) {
          const k = spawn('taskkill', ['/PID', String(rt.pid), '/T', '/F'], { windowsHide: true });
          k.on('error', () => { try { rt.child && rt.child.kill(); } catch { /* ignore */ } });
        } else {
          try { rt.child && rt.child.kill('SIGTERM'); } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }, 12000);
    const t2 = setTimeout(() => finish(false), 18000);
  });
  if (!exited) {
    return { ok: true, running: true, forced: true, message: '已尝试强制结束服务端，请稍候查看状态' };
  }
  return { ok: true, running: false, forced: Boolean(payload.force) };
}

function sendCommand(payload = {}) {
  const dir = normalizeDir(payload.dir);
  const rt = activeRuntimeOf(dir);
  if (!rt) throw new Error('服务端未在运行');
  const cmd = String(payload.command == null ? '' : payload.command).replace(/[\r\n]+/g, ' ').trim();
  if (!cmd) throw new Error('请输入要发送的指令');
  rt.child.stdin.write(`${cmd}\n`);
  return { ok: true, command: cmd };
}

function readLatestLog(dir) {
  try {
    const f = path.join(dir, 'logs', 'latest.log');
    if (!fs.existsSync(f)) return [];
    const st = fs.statSync(f);
    const size = Math.min(st.size, 512 * 1024);
    const buf = Buffer.alloc(size);
    const fd = fs.openSync(f, 'r');
    try { fs.readSync(fd, buf, 0, size, st.size - size); } catch { /* ignore */ } finally { fs.closeSync(fd); }
    return buf.toString('utf8').split(/\r?\n/).map((l) => stripAnsi(l)).filter((l) => l.trim()).slice(-160).map((text) => ({ stream: 'out', text }));
  } catch { return []; }
}

function logsFor(dir) {
  const rt = getRuntime(dir);
  if (rt && rt.logs && rt.logs.length) return rt.logs.slice(-300);
  return readLatestLog(dir);
}

async function overview(payload = {}) {
  const info = versionInfo(payload.versionId);
  const root = serversRoot();
  const servers = [];
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const d = path.join(root, ent.name);
      const meta = readServerMeta(d);
      if (!meta || meta.versionId !== info.versionId) continue;
      const st = publicState(d);
      servers.push({
        dir: d, name: ent.name, meta, state: st.state, pid: st.pid,
        updatedAt: meta.updatedAt || 0,
        running: st.state === 'starting' || st.state === 'running',
      });
    }
  } catch { /* ignore */ }
  servers.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  let dir;
  if (payload.dir) dir = normalizeDir(payload.dir);
  else if (servers.length) dir = servers[0].dir;
  else dir = defaultServerDir(info.versionId);

  const meta = readServerMeta(dir) || null;
  const st = publicState(dir);
  const running = st.state === 'starting' || st.state === 'running';
  let suggestedPort = meta && Number.isInteger(Number(meta.port)) ? Number(meta.port) : 0;
  if (!suggestedPort) suggestedPort = await findFreePort(25565);
  const loaders = ['vanilla'];
  if (isSupportedLoader(info.loader) && info.loader !== 'vanilla') loaders.push(info.loader);

  return {
    version: info,
    defaultDir: defaultServerDir(info.versionId),
    dir,
    meta,
    port: suggestedPort,
    state: st.state,
    pid: st.pid,
    running,
    loaders,
    logs: logsFor(dir),
    servers,
    preparing: preparing.has(keyOf(dir)),
    eulaUrl: 'https://aka.ms/MinecraftEULA',
  };
}

function stopAllSync() {
  for (const rt of runtime.values()) {
    if (!isActive(rt)) continue;
    rt.stopping = true;
    try { rt.child.stdin.write('stop\n'); } catch { /* ignore */ }
    try {
      if (Platform.isWindows()) {
        spawnSync('taskkill', ['/PID', String(rt.pid), '/T', '/F'], { windowsHide: true, timeout: 4000 });
      } else {
        try { rt.child.kill('SIGTERM'); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }
}

module.exports = {
  SUPPORTED_LOADERS,
  isSupportedLoader,
  sanitizeMotd,
  validateConfig,
  buildServerProperties,
  safeDirName,
  defaultServerDir,
  resolveLaunchSpec,
  launchArgsFor,
  overview,
  startServer,
  stopServer,
  sendCommand,
  stopAllSync,
};
