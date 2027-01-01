'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const P = require('./paths');
const M = require('./mojang');
const J = require('./java');
const I = require('./install');
const Prefs = require('./gameprefs');
const Platform = require('./platform');
const Legacy = require('./legacy');
const { getConfig, setConfig } = require('./store');

const running = new Map();

function flattenArguments(list, features) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (typeof item === 'string') {
      out.push(item);
    } else if (item && typeof item === 'object' && item.value !== undefined) {
      if (M.allowed(item.rules, features)) {
        if (Array.isArray(item.value)) out.push(...item.value.map(String));
        else out.push(String(item.value));
      }
    }
  }
  return out;
}

function replaceAll(str, vars) {
  return String(str).replace(/\$\{([^}]+)\}/g, (m, key) => (vars[key] !== undefined ? String(vars[key]) : ''));
}

// 选择的 Java 是否满足版本要求：
// - 远古 / 老版本（要求 8 及以下）：Java 8 与 Java 7 都可用（不强制只用 Java 8）；不能用更高版本替代
// - 较新版本：允许 >= 要求的更高版本
function javaSatisfies(javaMajor, requiredMajor) {
  const major = Number(javaMajor) || 0;
  const req = Number(requiredMajor) || 8;
  if (req <= 8) return major === 8 || major === 7;
  return major >= req;
}

function findJarVersion(chain) {
  for (const item of chain) {
    const json = item.json;
    const jarId = json.jar || item.id;
    const jarPath = path.join(P.versionDir(getConfig().gameDir, jarId), `${jarId}.jar`);
    if (fs.existsSync(jarPath)) return { id: jarId, path: jarPath };
  }
  return null;
}

function buildClasspath(merged, libRoot, jarPath) {
  const entries = [];
  const seen = new Set();
  const seenCoords = new Set();
  for (const lib of merged.libraries || []) {
    if (!M.allowed(lib.rules)) continue;
    const coord = M.mavenLibKey(lib.name);
    if (coord && seenCoords.has(coord)) continue;
    const rel = I.libraryPathForClasspath(lib);
    if (!rel) continue;
    const abs = path.join(libRoot, rel);
    if (seen.has(abs)) continue;
    seen.add(abs);
    if (coord) seenCoords.add(coord);
    entries.push(abs);
  }
  if (jarPath) entries.push(jarPath);
  return entries.join(path.delimiter);
}

function findLoggingFile(chain) {
  for (const item of chain) {
    const file = item.json.logging && item.json.logging.client && item.json.logging.client.file;
    if (file && file.id) {
      const p = path.join(getConfig().gameDir, 'assets', 'log_configs', file.id);
      if (fs.existsSync(p)) return p;
    }
  }
  return '';
}

function betaModeError(message, code = 'BETA_MODE') {
  const e = new Error(message);
  e.code = code;
  return e;
}

// 下载账号当前皮肤（只用于 Beta模式 下给 1.8 以下版本准备 64×32 旧版皮肤）
async function fetchSkinBuffer(url) {
  const target = String(url || '').replace(/^http:\/\//i, 'https://');
  if (!target) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(target, {
      signal: ctrl.signal,
      headers: { 'User-Agent': `SpruceLauncher/${require('../../../package.json').version}` },
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length ? buf : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function launch(versionId, account, options = {}, onEvent = () => {}) {
  let hzRoot = M.readVersionJson(versionId);
  if (!hzRoot || !hzRoot.horizon) {
    try {
      const hzMarker = require('./horizon').markerFor(versionId);
      if (hzMarker && hzMarker.horizon) hzRoot = hzMarker;
    } catch { /* ignore */ }
  }
  const cfg = getConfig();
  if (hzRoot && hzRoot.horizon) {
    // Beta模式只面向 1.8 以下的 Java 版，拒绝启动高版本（含 Horizon）
    if (cfg.betaMode) throw betaModeError('Beta模式仅支持 1.8 以下的 Java 版，无法启动该版本。请先在「设置 → 更多」关闭 Beta模式后再启动。');
    return launchHorizon(versionId, hzRoot, options, onEvent);
  }
  if (!account) throw new Error('请先登录账号');
  const rootDir = cfg.gameDir;
  const isolated = Boolean(cfg.versionIsolation) && Boolean(versionId);
  const gameDir = isolated ? path.join(rootDir, 'versions', versionId) : rootDir;
  if (isolated) {
    for (const sub of ['', 'saves', 'mods', 'resourcepacks', 'config']) P.ensureDir(path.join(gameDir, sub));
  }
  // 首次启动（含新下载的版本）：默认语言中文并关闭垂直同步（每个版本只强制一次，之后尊重游戏内设置）
  const vmMeta = ((cfg.versionMeta || {})[versionId]) || {};
  const firstDefaults = !vmMeta.defaultsApplied;
  Prefs.applyDefaultOptions(gameDir, versionId, { force: firstDefaults });
  if (firstDefaults) {
    try {
      const vmeta = { ...(getConfig().versionMeta || {}) };
      vmeta[versionId] = { ...(vmeta[versionId] || {}), defaultsApplied: true };
      setConfig({ versionMeta: vmeta });
    } catch { /* ignore */ }
  }
  let merged = M.resolveMerged(versionId);
  const rootJson = M.readVersionJson(versionId);
  if (rootJson && M.detectLoader(rootJson, versionId) === 'vanilla' && !M.isVanillaVersionJson(rootJson)) {
    // 原版配置被其他加载器污染：启动前自动拉取干净原版 JSON 并重建合并结果
    try { await M.repairVanillaJson(versionId); merged = M.resolveMerged(versionId); } catch { /* 离线时继续使用合并过滤结果 */ }
  }
  const chain = M.resolveChain(versionId);
  // Beta模式：只允许启动正式版 1.8 以下的版本，高版本直接拒绝并提示关闭 Beta模式
  if (cfg.betaMode && !Legacy.isBelow18Version(versionId, merged)) {
    throw betaModeError(`Beta模式仅支持 1.8 以下的版本，无法启动 ${versionId}。请先在「设置 → 更多」关闭 Beta模式后再启动。`);
  }
  // Beta模式：对 1.7 之前版本（Beta / Alpha / Infdev / Classic / 1.0–1.6.x）启用旧版兼容
  const legacy = Legacy.isLegacyVersion(versionId, merged);
  const legacyCompat = legacy && Boolean(cfg.betaMode);
  let javaMajor = Legacy.effectiveJavaMajor(versionId, merged, 8);
  // Beta模式：只允许 Java 8 及以下（旧版兼容也只需要 Java 7 / 8）
  if (cfg.betaMode && javaMajor > 8) javaMajor = 8;
  let javaInfo = null;
  let javaMismatch = null;
  if (options.javaPath) {
    // 复用 Java 版本缓存（文件未变动时不重复执行 java -version），避免每次启动的固定等待
    const preferred = await J.versionOf(options.javaPath);
    // Beta模式：拒绝 Java 8 以上的 Java，并提示关闭 Beta模式（不再静默换成别的 Java）
    if (preferred && cfg.betaMode && preferred.major > 8) {
      throw betaModeError(`Beta模式仅支持 Java 8 及以下，当前选择的 Java ${preferred.major} 不能使用。请先关闭 Beta模式，或改选 Java 8。`, 'BETA_JAVA');
    }
    // 全局/单版本设置的 Java 可能与当前版本要求不符（例如旧版本自动下载后写入的 Java 17），
    // 此时不能直接使用，否则会出现 Unrecognized option 或 UnsupportedClassVersionError，改按版本要求匹配。
    if (preferred && javaSatisfies(preferred.major, javaMajor)) javaInfo = preferred;
    else if (preferred) javaMismatch = preferred;
  }
  if (!javaInfo) javaInfo = await J.pick(javaMajor);
  if (javaMismatch) {
    // 明确告知用户所选的 Java 与版本要求不匹配（而不是静默换一个 Java 启动）
    onEvent({
      type: 'java-mismatch',
      versionId,
      required: javaMajor,
      selected: { path: javaMismatch.path, major: javaMismatch.major, version: javaMismatch.version, vendor: javaMismatch.vendor },
      fallback: javaInfo ? { path: javaInfo.path, major: javaInfo.major, version: javaInfo.version, vendor: javaInfo.vendor } : null,
    });
  }
  if (!javaInfo) {
    // 首次启动（或本机没有符合要求的 Java 环境）时自动下载对应版本 JRE，下载完成后继续启动
    onEvent({ type: 'java-auto', phase: 'start', major: javaMajor });
    const dl = await J.downloadJava(javaMajor, {
      preferMirror: legacyCompat && javaMajor <= 8,
      onProgress: (p) => onEvent({ type: 'java-auto', phase: 'progress', major: javaMajor, ...p }),
    });
    J.clearCache();
    // 不把单次自动下载的 Java 写回全局 javaPath，避免后续启动其他版本时被旧 Java 固定；
    // 下载目录会被 Java 检测自动扫描并按版本要求挑选。
    javaInfo = (await J.versionOf(dl.path)) || { path: dl.path, major: javaMajor, version: String(javaMajor) };
    onEvent({ type: 'java-auto', phase: 'done', major: javaMajor });
  }

  const nativesDir = P.ensureDir(P.nativesDir(rootDir, versionId));
  I.extractNatives(versionId, merged.libraries || []);
  const jar = findJarVersion(chain);
  if (!jar) throw new Error('客户端 jar 缺失，请重新安装该版本');
  const classpath = buildClasspath(merged, P.librariesDir(rootDir), jar.path);
  const loggingFile = findLoggingFile(chain);

  // Beta模式：1.8 以下版本把账号的 64×64 皮肤转换成旧版 64×32 并写入版本 jar 的默认皮肤；
  // 关闭 Beta模式后再次启动该版本时还原游戏原始默认皮肤。
  let legacySkinNote = '';
  if (cfg.betaMode) {
    try {
      const skinUrl = account && account.skinUrl ? String(account.skinUrl) : '';
      const raw = skinUrl ? await fetchSkinBuffer(skinUrl) : null;
      const conv = raw ? Legacy.convertSkinPngToLegacy(raw) : null;
      if (conv) {
        const applied = Legacy.applyLegacySkinToJar({ jarPath: jar.path, versionId, skinBuffer: Buffer.from(conv.buffer) });
        if (applied.changed) {
          const from = `${conv.sourceWidth}×${conv.sourceHeight}`;
          legacySkinNote = `[Beta模式] 旧版皮肤：已把 ${from} 皮肤${conv.converted ? '转换为 64×32' : '（64×32）'}并写入默认皮肤（${applied.entries.join('、')}）\n`;
        } else if (applied.skipped) {
          legacySkinNote = `[Beta模式] 旧版皮肤未写入：${applied.skipped}\n`;
        }
      } else {
        legacySkinNote = '[Beta模式] 旧版皮肤：未获取到账号皮肤，已跳过\n';
      }
    } catch (err) {
      legacySkinNote = `[Beta模式] 旧版皮肤处理失败：${err && err.message ? err.message : err}\n`;
    }
  } else {
    try { Legacy.restoreLegacySkinJar({ jarPath: jar.path, versionId }); } catch { /* 还原失败不影响启动 */ }
  }

  // Beta模式：补齐 1.7 之前版本的图标 / 声音 / 语言资源（assets/virtual/<索引> 与实例目录 resources/）
  let legacyAssets = null;
  let legacyNote = '';
  if (legacyCompat) {
    try {
      legacyAssets = await Legacy.prepareLegacyAssets({ rootDir, gameDir, merged, versionId, onEvent });
      const parts = [];
      if (legacyAssets.repaired) parts.push(`补齐资源 ${legacyAssets.repaired}`);
      if (legacyAssets.failed) parts.push(`失败 ${legacyAssets.failed}`);
      if (legacyAssets.virtualMade) parts.push(`展开虚拟资源 ${legacyAssets.virtualMade}`);
      if (legacyAssets.resourcesMade) parts.push(`展开 resources ${legacyAssets.resourcesMade}`);
      if (parts.length) legacyNote = `[Beta模式] 旧版资源已修复/展开（${legacyAssets.indexId}）：${parts.join('，')}\n`;
    } catch (err) {
      legacyNote = `[Beta模式] 旧版资源准备失败：${err && err.message ? err.message : err}\n`;
    }
  }

  const features = { is_demo_user: false, has_custom_resolution: false, has_quick_plays_support: false, is_quick_play_singleplayer: false, is_quick_play_multiplayer: false, is_quick_play_realms: false };
  const vars = {
    auth_player_name: account.name,
    version_name: versionId,
    game_directory: gameDir,
    assets_root: P.assetsDir(rootDir),
    assets_index_name: merged.assets || (merged.assetIndex && merged.assetIndex.id) || 'legacy',
    auth_uuid: String(account.uuid || '').replace(/-/g, ''),
    auth_access_token: account.accessToken || '0',
    clientid: account.clientId || '',
    auth_xuid: account.xuid || '',
    user_type: account.type === 'microsoft' ? 'msa' : account.type === 'authlib' ? 'mojang' : 'legacy',
    version_type: merged.type || 'release',
    natives_directory: nativesDir,
    launcher_name: 'SpruceLauncher',
    launcher_version: require('../../../package.json').version,
    classpath,
    library_directory: P.librariesDir(rootDir),
    classpath_separator: path.delimiter,
    resolution_width: options.width || 854,
    resolution_height: options.height || 480,
    path: loggingFile,
    user_properties: '{}',
    auth_session: `token:${account.accessToken || '0'}:${String(account.uuid || '').replace(/-/g, '')}`,
    game_assets: (legacyAssets && legacyAssets.assetsDir) || path.join(P.assetsDir(rootDir), 'virtual', 'legacy'),
  };

  // 多人联机：直接加入服务器（1.20+ quickPlayMultiplayer，旧版本回退 --server/--port）
  const joinServer = options.server && options.server.address ? options.server : null;
  if (joinServer) {
    features.is_quick_play_multiplayer = true;
    vars.quickPlayMultiplayer = `${joinServer.address}:${Number(joinServer.port) || 25565}`;
  }

  const jvmArgsRaw = flattenArguments(merged.arguments && merged.arguments.jvm, features);
  const gameArgsRaw = flattenArguments(merged.arguments && merged.arguments.game, features);
  let jvmArgs;
  if (jvmArgsRaw.length) {
    jvmArgs = jvmArgsRaw.map((a) => replaceAll(a, vars));
  } else {
    jvmArgs = [
      `-Djava.library.path=${nativesDir}`,
      `-Dminecraft.launcher.brand=${vars.launcher_name}`,
      `-Dminecraft.launcher.version=${vars.launcher_version}`,
      '-cp', classpath,
    ];
  }
  // macOS：LWJGL / GLFW 需要主线程启动（新版清单自带该参数，旧版本或自定义清单在此补上）
  if (Platform.isMac() && !jvmArgs.includes('-XstartOnFirstThread')) {
    jvmArgs = ['-XstartOnFirstThread', ...jvmArgs];
  }
  let gameArgs;
  if (gameArgsRaw.length) {
    gameArgs = gameArgsRaw.map((a) => replaceAll(a, vars));
  } else if (merged.minecraftArguments) {
    gameArgs = merged.minecraftArguments.split(/\s+/).map((a) => replaceAll(a, vars));
  } else {
    gameArgs = [
      '--username', vars.auth_player_name,
      '--version', versionId,
      '--gameDir', gameDir,
      '--assetsDir', vars.assets_root,
      '--assetIndex', vars.assets_index_name,
      '--uuid', vars.auth_uuid,
      '--accessToken', vars.auth_access_token,
      '--userType', vars.user_type,
      '--versionType', vars.version_type,
    ];
  }

  if (joinServer && !gameArgs.includes('--quickPlayMultiplayer')) {
    gameArgs.push('--server', joinServer.address, '--port', String(Number(joinServer.port) || 25565));
  }

  const memory = Math.max(1024, Number(options.memoryMb || cfg.memoryMb || 4096));
  const extra = [
    `-Xmx${memory}M`,
    `-Xms${Math.min(1024, memory)}M`,
    '-Dfile.encoding=UTF-8',
    '-Djava.awt.headless=false',
    '-Dlog4j2.formatMsgNoLookups=true',
    '-Dminecraft.launcher.brand=SpruceLauncher',
    `-Dminecraft.launcher.version=${vars.launcher_version}`,
  ];
  const authlibArgs = [];
  if (account.type === 'authlib' && account.authlibInjector) {
    authlibArgs.push(`-javaagent:${account.authlibInjector}=${account.authlibServer}`);
    if (account.authlibPrefetched) {
      authlibArgs.push(`-Dauthlibinjector.yggdrasil.prefetched=${account.authlibPrefetched}`);
    }
    authlibArgs.push('-Dauthlibinjector.side=client');
  }
  const args = [...extra, ...authlibArgs, ...jvmArgs, merged.mainClass || 'net.minecraft.client.main.Main', ...gameArgs];

  const logDir = P.ensureDir(P.logsDir());
  const logFile = path.join(logDir, `launch-${versionId.replace(/[^\w.-]/g, '_')}-${Date.now()}.log`);
  const logStream = fs.createWriteStream(logFile, { flags: 'a' });
  logStream.write(`# ${new Date().toISOString()}\n# Java: ${javaInfo.path} (${javaInfo.version})\n# Version: ${versionId}${legacyCompat ? ' [Beta模式]' : ''}\n# Args: ${args.join(' ')}\n${legacyNote}${legacySkinNote}\n`);
  onEvent({ type: 'spawn', command: javaInfo.path, args, logFile, java: javaInfo, versionId });
  if (options.dryRun) {
    logStream.write('# DRY RUN - not spawning\n');
    logStream.end();
    return { pid: null, logFile, versionId, java: javaInfo, args, dryRun: true };
  }

  const env = { ...process.env };
  delete env.JAVA_TOOL_OPTIONS;
  const child = spawn(javaInfo.path, args, {
    cwd: gameDir,
    env,
    windowsHide: false,
    detached: true,
  });
  running.set(versionId, child);

  const forward = (kind) => (buf) => {
    const text = buf.toString();
    logStream.write(text);
    onEvent({ type: 'log', kind, text, versionId });
  };
  child.stdout.on('data', forward('out'));
  child.stderr.on('data', forward('err'));
  child.on('error', (err) => {
    if (child.spruceStopping) {
      logStream.write('\n[已由启动器结束]\n');
      logStream.end();
      onEvent({ type: 'exit', code: 0, stopped: true, versionId, logFile });
      running.delete(versionId);
      return;
    }
    logStream.write(`\n[启动失败] ${err.stack || err.message}\n`);
    onEvent({ type: 'exit', code: -1, error: err.message, versionId, logFile });
    running.delete(versionId);
  });
  child.on('close', (code, signal) => {
    const stopped = Boolean(child.spruceStopping);
    logStream.write(`\n[进程结束] code=${code} signal=${signal}${stopped ? ' stopped-by-launcher' : ''}\n`);
    logStream.end();
    onEvent({ type: 'exit', code: stopped ? 0 : (code === null ? -1 : code), signal, stopped, versionId, logFile });
    running.delete(versionId);
  });

  return { pid: child.pid, logFile, pidMapKey: versionId, java: javaInfo };
}

// Rust版MC（Horizon）：不经过 Java，交给官方 horizon-launcher CLI 启动对应实例
async function launchHorizon(versionId, rootJson, options = {}, onEvent = () => {}) {
  const HZ = require('./horizon');
  const rt = await HZ.ensureRuntime();
  const hz = rootJson.horizon || {};
  const target = { versionId, instance: hz.instance || '', tag: hz.tag || '', date: hz.date || '' };
  if (!target.instance) throw new Error('该 Horizon 版本缺少 Horizon 实例信息，请重新安装');
  const spec = await HZ.buildLaunchSpec(target);
  const args = spec.args;
  const logDir = P.ensureDir(P.logsDir());
  const logFile = path.join(logDir, `launch-${versionId.replace(/[^\w.-]/g, '_')}-${Date.now()}.log`);
  let logFd = fs.openSync(logFile, 'a');
  const writeLog = (text) => { if (logFd === null) return; try { fs.writeSync(logFd, text); } catch { /* ignore */ } };
  writeLog(`# ${new Date().toISOString()}\n# Horizon 运行时: ${rt.exe} (${rt.version || ''})\n# Version: ${versionId} → 实例 ${target.instance}${target.tag ? ` @ ${target.tag}` : ''}\n# Args: ${args.join(' ')}\n\n`);
  if (spec.note) writeLog(`${spec.note}\n`);
  onEvent({ type: 'spawn', command: rt.exe, args, logFile, versionId, horizon: true, mode: spec.mode });
  if (options.dryRun) {
    writeLog('# DRY RUN - not spawning\n');
    try { fs.closeSync(logFd); } catch { /* ignore */ }
    logFd = null;
    return { pid: null, logFile, versionId, args, horizon: true, dryRun: true, mode: spec.mode };
  }
  const env = { ...process.env };
  // 不使用 detached：Windows 下 DETACHED_PROCESS 会让 windowsHide 失效，horizon-launcher 的黑色控制台窗口会显示出来（误关窗口会连带结束游戏）。
  // 也不使用管道：启动器退出后管道读端关闭，Rust 写的 horizon-launcher 或游戏再向 stdout / stderr 打印会因 EPIPE 出错；
  // 改为把子进程 stdout / stderr 直接接到日志文件描述符（子进程及其游戏子进程都写入该文件），
  // 启动器这一侧再增量读取日志文件转发给界面显示，关闭启动器不影响正在运行的游戏。
  let readOffset = 0;
  try { readOffset = fs.statSync(logFile).size; } catch { readOffset = 0; }
  const pump = () => {
    try {
      const size = fs.statSync(logFile).size;
      if (size <= readOffset) return;
      const len = size - readOffset;
      const buf = Buffer.alloc(len);
      const rfd = fs.openSync(logFile, 'r');
      try { fs.readSync(rfd, buf, 0, len, readOffset); } finally { try { fs.closeSync(rfd); } catch { /* ignore */ } }
      readOffset = size;
      onEvent({ type: 'log', kind: 'out', text: buf.toString(), versionId });
    } catch { /* 日志读取失败不影响游戏 */ }
  };
  let child;
  try {
    child = spawn(rt.exe, args, { cwd: P.dataRoot(), env, windowsHide: true, detached: false, stdio: ['ignore', logFd, logFd] });
  } catch (err) {
    writeLog(`\n[启动失败] ${err.stack || err.message}\n`);
    try { fs.closeSync(logFd); } catch { /* ignore */ }
    logFd = null;
    throw err;
  }
  running.set(versionId, child);
  const tailTimer = setInterval(pump, 350);
  let finalized = false;
  const finalize = (code, signal, errInfo) => {
    if (finalized) return;
    finalized = true;
    clearInterval(tailTimer);
    pump();
    const stopped = Boolean(child.spruceStopping);
    if (errInfo) {
      if (stopped) writeLog('\n[已由启动器结束]\n');
      else writeLog(`\n[启动失败] ${errInfo.stack || errInfo.message}\n`);
    } else {
      writeLog(`\n[进程结束] code=${code} signal=${signal}${stopped ? ' stopped-by-launcher' : ''}\n`);
    }
    try { if (logFd !== null) fs.closeSync(logFd); } catch { /* ignore */ }
    logFd = null;
    if (errInfo && !stopped) onEvent({ type: 'exit', code: -1, error: errInfo.message, versionId, logFile });
    else onEvent({ type: 'exit', code: stopped ? 0 : (code === null ? -1 : code), signal, stopped, versionId, logFile });
    running.delete(versionId);
  };
  child.on('error', (err) => finalize(null, null, err));
  child.on('close', (code, signal) => finalize(code, signal, null));
  return { pid: child.pid, logFile, pidMapKey: versionId, horizon: true, mode: spec.mode, runtime: rt.version };
}

function stop(versionId) {
  const child = running.get(versionId);
  if (!child) return false;
  child.spruceStopping = true;
  try {
    if (Platform.isWindows()) {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      killer.on('error', () => { try { child.kill(); } catch { /* ignore */ } });
    } else {
      // 游戏进程以独立进程组启动（detached），结束整个进程组避免遗留子进程
      try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* ignore */ } }
    }
    return true;
  } catch {
    try { child.kill(); } catch { /* ignore */ }
    return true;
  }
}

function isRunning(versionId) {
  return running.has(versionId);
}

function runningIds() {
  return [...running.keys()];
}

function stopAll() {
  for (const id of runningIds()) stop(id);
}

module.exports = { launch, stop, isRunning, runningIds, stopAll, buildClasspath, flattenArguments, replaceAll, javaSatisfies };
