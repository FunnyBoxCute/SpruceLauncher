'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const P = require('./paths');
const H = require('./http');
const Cancel = require('./cancel');
const Platform = require('./platform');
const Archive = require('./archive');
const { getConfig } = require('./store');

let cache = null;
let cacheTime = 0;
const CACHE_TTL = 10 * 60 * 1000;

function cacheFile() {
  return path.join(P.cacheDir(), 'java.json');
}

function readDiskCacheAnyAge() {
  try {
    const data = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    if (!data || !Array.isArray(data.list)) return null;
    return data.list;
  } catch {
    return null;
  }
}

function readDiskCache() {
  try {
    const data = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    if (!data || !Array.isArray(data.list)) return null;
    if (Date.now() - Number(data.time || 0) > CACHE_TTL) return null;
    return data.list;
  } catch {
    return null;
  }
}

function writeDiskCache(list) {
  try {
    P.ensureDir(P.cacheDir());
    fs.writeFileSync(cacheFile(), JSON.stringify({ time: Date.now(), list }));
  } catch { /* ignore */ }
}

function parseVersion(text) {
  const m = /(?:java|openjdk) version "([^"]+)"/i.exec(text);
  if (!m) return null;
  const raw = m[1];
  const parts = raw.split(/[._+-]/);
  let major = parseInt(parts[0], 10);
  if (major === 1) major = parseInt(parts[1], 10);
  return { raw, major };
}

// 探测 Java 版本时给 JVM 加上小堆参数：java -version 默认按物理内存的 1/64 申请初始堆
// （16GB 内存约 256MB），同时探测多个 Java、或游戏正在运行内存紧张时，个别 JVM 会直接
// 启动失败（Could not reserve enough space / insufficient memory），导致已安装的 Java 被
// 误判成「没检测到」甚至从列表里消失。压到 16m/64m 后几乎不占内存，任何 Java 版本都支持。
const PROBE_ARGS = ['-Xms16m', '-Xmx64m', '-version'];

function execVersion(javaPath) {
  return new Promise((resolve) => {
    execFile(javaPath, PROBE_ARGS, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
      const out = `${stdout || ''}\n${stderr || ''}`;
      const v = parseVersion(out);
      if (!v) {
        resolve(null);
        return;
      }
      const lower = out.toLowerCase();
      let vendor = 'Java';
      if (lower.includes('temurin') || lower.includes('adoptium')) vendor = 'Eclipse Temurin';
      else if (lower.includes('zulu')) vendor = 'Zulu';
      else if (lower.includes('corretto')) vendor = 'Amazon Corretto';
      else if (lower.includes('microsoft')) vendor = 'Microsoft OpenJDK';
      else if (lower.includes('bellsoft') || lower.includes('liberica')) vendor = 'Liberica';
      else if (lower.includes('oracle')) vendor = 'Oracle';
      // 记录可执行文件修改时间：路径未变时可直接复用检测结果，不必每次启动都运行 java -version
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(javaPath).mtimeMs; } catch { /* ignore */ }
      resolve({ path: javaPath, version: v.raw, major: v.major, vendor, mtimeMs });
    });
  });
}

function addCandidate(list, p) {
  if (!p) return;
  try {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      if (!list.includes(p)) list.push(p);
    }
  } catch { /* ignore */ }
}

function javaExeIn(dir) {
  if (!dir) return null;
  const p = path.join(dir, 'bin', Platform.javaBinName());
  try {
    if (fs.existsSync(p)) return p;
  } catch { /* ignore */ }
  return null;
}

function scanDirs(base, list, depth = 2, filter) {
  try {
    if (!fs.existsSync(base)) return;
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(base, e.name);
      if (e.isDirectory()) {
        if (filter && !filter(e.name)) continue;
        const exe = javaExeIn(full);
        if (exe) addCandidate(list, exe);
        else if (depth > 1) scanDirs(full, list, depth - 1, filter);
      }
    }
  } catch { /* ignore */ }
}

function candidatePaths() {
  const list = [];
  const isWin = Platform.isWindows();
  addCandidate(list, process.env.JAVA_HOME && javaExeIn(process.env.JAVA_HOME));

  const cfg = (() => { try { return require('./store').getConfig(); } catch { return {}; } })();

  // 启动器自己下载的 JRE
  scanDirs(path.join(P.dataRoot(), 'java'), list, 4);

  if (isWin) {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    const roaming = process.env.APPDATA || '';
    const bases = [
      path.join(pf, 'Java'), path.join(pf, 'Eclipse Adoptium'), path.join(pf, 'Eclipse Foundation'),
      path.join(pf, 'Microsoft'), path.join(pf, 'BellSoft'), path.join(pf, 'Zulu'),
      path.join(pf, 'Amazon Corretto'), path.join(pf, 'OpenJDK'), path.join(pf, 'Semeru'),
      path.join(pf, 'Eclipse Temurin'), path.join(pf86, 'Java'),
      path.join(local, 'Programs', 'Eclipse Adoptium'), path.join(local, 'Programs', 'Java'),
      path.join(local, 'Programs', 'Microsoft'), path.join(local, 'Programs', 'BellSoft'),
      path.join(local, 'Programs', 'OpenJDK'), path.join(local, 'Programs', 'Zulu'),
      path.join(roaming, '.minecraft', 'runtime'),
      path.join(roaming, '.spruce', 'java'),
      path.join(P.dataRoot(), 'java'),
    ];
    for (const b of bases) scanDirs(b, list, 3);
    // Mojang 官方启动器 runtime 目录结构 runtime/java-runtime-xxx/windows-x64/bin
    const mcRuntime = path.join(roaming, '.minecraft', 'runtime');
    try {
      if (fs.existsSync(mcRuntime)) {
        for (const rt of fs.readdirSync(mcRuntime)) {
          for (const arch of fs.readdirSync(path.join(mcRuntime, rt))) {
            const exe = javaExeIn(path.join(mcRuntime, rt, arch));
            if (exe) addCandidate(list, exe);
          }
        }
      }
    } catch { /* ignore */ }
    if (cfg.javaPath) addCandidate(list, cfg.javaPath);
  } else {
    // macOS / Linux：扫描包管理器与各发行版常见安装目录（macOS 的 JDK 位于 xxx.jdk/Contents/Home/bin/java）
    for (const b of Platform.unixJavaRoots()) scanDirs(b, list, 5);
    for (const bin of Platform.unixJavaBinaries()) addCandidate(list, bin);
    if (process.env.JAVA_HOME) addCandidate(list, javaExeIn(process.env.JAVA_HOME));
    if (cfg.javaPath) addCandidate(list, cfg.javaPath);
  }
  return list;
}

async function detect(force = false) {
  if (!force && cache && Date.now() - cacheTime < CACHE_TTL) return cache;
  if (!force) {
    const disk = readDiskCache();
    if (disk) {
      cache = disk;
      cacheTime = Date.now();
      return cache;
    }
  }
  // 上一次已知的结果（可能来自内存或磁盘，不限时效）：仅用于「探测失败但文件没变」时兜底
  const prev = (Array.isArray(cache) && cache.length ? cache : null) || readDiskCacheAnyAge() || [];
  const list = candidatePaths();
  const results = [];
  // 并行检测各 Java（每个都要启动一次 JVM）。并发上限压到 3，并配合 PROBE_ARGS 的小堆参数，
  // 避免同时在内存紧张时把 JVM 挤崩而漏检。
  let cursor = 0;
  const workers = Array.from({ length: Math.min(3, list.length) }, async () => {
    while (cursor < list.length) {
      const p = list[cursor++];
      const v = await execVersion(p);
      if (v) results.push(v);
    }
  });
  await Promise.all(workers);
  // 没探测出来的候选：再串行补测一次（此时内存更宽裕），仍失败且文件未变动则沿用上次结果，
  // 保证不会因为一次瞬时失败把已装好的 Java 从列表里「弄丢」。
  const seenPaths = new Set(results.map((r) => path.resolve(r.path)));
  const missing = list.filter((p) => !seenPaths.has(path.resolve(p)));
  for (const p of missing) {
    if (seenPaths.has(path.resolve(p))) continue;
    const v = await execVersion(p);
    if (v) {
      results.push(v);
      seenPaths.add(path.resolve(v.path));
    }
  }
  for (const p of missing) {
    const key = path.resolve(p);
    if (seenPaths.has(key)) continue;
    const old = prev.find((j) => j && j.path && path.resolve(j.path) === key);
    if (!old) continue;
    try {
      const st = fs.statSync(p);
      if (st.isFile() && old.mtimeMs && st.mtimeMs === old.mtimeMs) {
        results.push({ ...old, path: p, recommended: Number(old.major) >= 21 });
        seenPaths.add(key);
      }
    } catch { /* ignore */ }
  }
  // 同一路径只保留一条（补测 / 兜底可能与并行结果重复）
  const unique = [];
  for (const r of results) {
    const key = path.resolve(r.path);
    if (unique.some((u) => path.resolve(u.path) === key)) continue;
    r.recommended = Number(r.major) >= 21;
    unique.push(r);
  }
  unique.sort((a, b) => (b.major - a.major) || String(a.path).localeCompare(String(b.path)));
  cache = unique;
  cacheTime = Date.now();
  writeDiskCache(unique);
  return unique;
}

// 纯函数：从已检测的 Java 列表中按版本要求挑选
// - 远古 / 老版本（要求 8 及以下）：优先精确匹配；Java 8 优先，其次接受 Java 7（Beta模式 兼容远古版本，不强制只用 Java 8）
// - 较新版本：精确匹配优先，否则取满足要求的最低更高版本
function chooseJava(list, requiredMajor) {
  if (!Array.isArray(list) || !list.length) return null;
  const req = requiredMajor || 8;
  if (req <= 8) {
    const order = req === 7 ? [7, 8] : [8, 7];
    for (const m of order) {
      const hit = list.find((j) => j.major === m);
      if (hit) return hit;
    }
    return null;
  }
  const exact = list.find((j) => j.major === req);
  if (exact) return exact;
  const higher = list.filter((j) => j.major >= req).sort((a, b) => a.major - b.major)[0];
  return higher || null;
}

// 按路径取 Java 版本：文件未变动（mtime 一致）时直接复用缓存，避免每次启动都运行 java -version
async function versionOf(javaPath) {
  if (!javaPath) return null;
  const key = path.resolve(String(javaPath));
  for (const list of [cache, readDiskCacheAnyAge()]) {
    if (!Array.isArray(list)) continue;
    const hit = list.find((j) => j && j.path && path.resolve(j.path) === key && j.mtimeMs);
    if (!hit) continue;
    try {
      if (fs.statSync(hit.path).mtimeMs === hit.mtimeMs) return hit;
    } catch { /* 文件已不存在，重新检测 */ }
  }
  const v = await execVersion(javaPath);
  if (v) {
    const base = (cache || readDiskCacheAnyAge() || []).filter((j) => j && j.path && path.resolve(j.path) !== key);
    base.push(v);
    base.sort((a, b) => (b.major || 0) - (a.major || 0));
    cache = base;
    cacheTime = cacheTime || Date.now();
    writeDiskCache(base);
  }
  return v;
}

async function pick(requiredMajor) {
  // 快速路径：先用已知缓存挑选（只确认文件仍存在），缓存无法满足时再完整扫描本机 Java
  const known = cache || readDiskCacheAnyAge() || [];
  const alive = known.filter((j) => {
    try { return Boolean(j && j.path && fs.existsSync(j.path)); } catch { return false; }
  });
  const fast = chooseJava(alive, requiredMajor);
  if (fast) return fast;
  const list = await detect();
  return chooseJava(list, requiredMajor);
}

async function downloadJava(major, { onProgress, preferMirror = false } = {}) {
  const apiOs = Platform.adoptiumOs();
  // Adoptium 不提供 macOS arm64 的 Java 8 构建：上古版本统一走 x64（Apple Silicon 可由 Rosetta 2 运行，且 LWJGL 2 原生库本身也是 x64）
  let arch = Platform.adoptiumArch();
  if (Number(major) === 8 && Platform.isMac()) arch = 'x64';
  const ext = Platform.jreArchiveExt();
  const config = getConfig();
  // Beta模式（远古版本）强制走国内镜像源，避免官方 API / GitHub 下载失败
  const prefer = preferMirror || ['bmclapi', 'smart'].includes(config.downloadSource);
  const dir = P.ensureDir(path.join(P.dataRoot(), 'java', `temurin-${major}`));
  const archivePath = path.join(P.dataRoot(), 'java', `temurin-${major}${ext}`);

  const fetchAdoptium = async () => {
    const api = `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${arch}&image_type=jre&os=${apiOs}&vendor=eclipse`;
    const assets = await H.json(api);
    if (!Array.isArray(assets) || !assets.length) throw new Error(`找不到适用于 Java ${major} 的运行时`);
    const pkg = assets[0].binary && assets[0].binary.package;
    if (!pkg || !pkg.link) throw new Error('该平台没有可用的 JRE 压缩包');
    return { link: pkg.link, sha256: pkg.checksum || '', label: 'Adoptium 官方' };
  };
  // 清华 TUNA Adoptium 镜像：无需 API，直接列目录取对应压缩包（Windows 为 zip，macOS / Linux 为 tar.gz）
  const fetchTuna = async () => {
    const base = `https://mirrors.tuna.tsinghua.edu.cn/Adoptium/${major}/jre/${arch}/${apiOs}/`;
    const html = await H.text(base, { retries: 1, timeout: 15000 });
    const escaped = ext.replace('.', '\\.');
    const names = [...String(html).matchAll(new RegExp(`href="(OpenJDK[^"]+?${escaped})"`, 'g'))].map((m) => m[1]);
    if (!names.length) throw new Error('TUNA 镜像没有找到对应的 JRE 压缩包');
    names.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    return { link: `${base}${encodeURIComponent(names[0])}`, sha256: '', label: '清华 TUNA 镜像' };
  };

  const sources = prefer ? [fetchTuna, fetchAdoptium] : [fetchAdoptium, fetchTuna];
  let lastErr;
  let downloaded = false;
  for (const resolve of sources) {
    try {
      const pkg = await resolve();
      await H.download(pkg.link, archivePath, {
        sha256: pkg.sha256 || undefined,
        onProgress: (p) => onProgress && onProgress({ ...p, phase: 'download', source: pkg.label }),
      });
      downloaded = true;
      break;
    } catch (err) {
      if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
      lastErr = err;
    }
  }
  if (!downloaded) throw new Error(`Java ${major} 下载失败：${lastErr ? lastErr.message : '没有可用下载源'}`);
  onProgress && onProgress({ done: 0, total: 1, phase: 'extract' });
  if (ext === '.zip') {
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(archivePath);
    zip.extractAllTo(dir, true);
  } else {
    // macOS / Linux 的 JRE 归档为 tar.gz：纯 JS 解压并保留可执行权限
    const Archive = require('./archive');
    Archive.extractTarGz(fs.readFileSync(archivePath), dir);
  }
  onProgress && onProgress({ done: 1, total: 1, phase: 'extract' });
  // 下载完成后立即清空检测结果缓存，保证随后的 pick/detect 能识别新装的 Java
  module.exports.clearCache();
  try { fs.rmSync(archivePath, { force: true }); } catch { /* ignore */ }
  const found = require('./archive').findJavaBinary(dir, process.platform);
  if (found) {
    if (!Platform.isWindows()) {
      try { fs.chmodSync(found, 0o755); } catch { /* ignore */ }
    }
    return { path: found, major, version: String(major) };
  }
  throw new Error('JRE 解压完成但未找到 java 可执行文件');
}

// Beta模式：确保本机有远古 Java（优先 Java 8，其次 Java 7）；都没有则从镜像源自动下载 Java 8
async function ensureLegacyJava({ onProgress } = {}) {
  const existing = await pick(8);
  if (existing) return { ready: true, existing: true, java: existing };
  if (typeof onProgress === 'function') onProgress({ phase: 'start', major: 8 });
  const dl = await downloadJava(8, { preferMirror: true, onProgress });
  module.exports.clearCache();
  const info = (await versionOf(dl.path)) || { path: dl.path, major: 8, version: dl.version || '8' };
  return { ready: true, existing: false, java: info };
}

module.exports = {
  detect, pick, downloadJava, ensureLegacyJava, execVersion, versionOf, chooseJava,
  PROBE_ARGS,
  clearCache: () => { cache = null; cacheTime = 0; try { fs.rmSync(cacheFile(), { force: true }); } catch { /* ignore */ } },
};
