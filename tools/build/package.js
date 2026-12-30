#!/usr/bin/env node
'use strict';

/**
 * 云杉启动器三平台打包脚本（Windows / macOS / Linux）
 *
 * 用法：
 *   node tools/build/package.js --platform darwin [--arch arm64|x64] [--out dist]
 *   node tools/build/package.js --platform linux  [--arch x64|arm64]
 *   node tools/build/package.js --platform win32  [--arch x64|arm64]
 *
 * 说明：
 * - 需要先 `npm install`（脚本使用 adm-zip 解开官方 Electron 发行包，并把运行依赖 adm-zip 与 7z-wasm 复制进应用负载）；
 *   也可用 --adm-zip / --7z-wasm 指定对应模块目录。
 * - Electron 发行包默认从 npmmirror 镜像下载并缓存到 tools/build/.cache/，可用 --electron-zip 指定本地文件。
 * - macOS：组装 `云杉启动器.app`（重命名主程序与 Helper、写入 Info.plist、生成 icns、放入资源），
 *   输出 .app 与保留权限的 tar.gz；在 macOS 主机上还会自动做 ad-hoc 签名并给出正式签名 / 公证命令。
 * - Windows：输出便携目录（SpruceLauncher.exe + resources/app），可继续用 tools/installer/spruce-installer.iss 生成安装包。
 * - Linux：输出目录与 tar.gz（基础兼容，尚未完整实测）。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const APP_NAME = '云杉启动器';
const WIN_EXE = 'SpruceLauncher';
const MAC_EXE = 'SpruceLauncher';
const LINUX_EXE = 'spruce-launcher';
const BUNDLE_ID = 'top.fuhua0209.spruce-launcher';
const PLATFORMS = ['win32', 'darwin', 'linux'];
const ARCHS = ['x64', 'arm64'];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i += 1; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const PLATFORM = args.platform || process.platform;
const ARCH = args.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
const OUT_DIR = path.resolve(ROOT, args.out || 'dist');
const CACHE_DIR = path.join(__dirname, '.cache');
const ELECTRON_VERSION = args['electron-version'] || (pkg.devDependencies && String(pkg.devDependencies.electron).replace(/^[^\d]*/, '')) || '44.9.0';
const MIRROR = String(args.mirror || 'https://npmmirror.com/mirrors/electron').replace(/\/+$/, '');
const GITHUB_MIRROR = 'https://github.com/electron/electron/releases/download';

if (!PLATFORMS.includes(PLATFORM)) throw new Error(`不支持的平台：${PLATFORM}（可选 ${PLATFORMS.join(' / ')}）`);
if (!ARCHS.includes(ARCH)) throw new Error(`不支持的架构：${ARCH}（可选 ${ARCHS.join(' / ')}）`);

function loadAdmZip() {
  const candidates = [];
  if (args['adm-zip']) candidates.push(path.resolve(args['adm-zip']));
  candidates.push('adm-zip');
  for (const c of candidates) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const mod = require(c);
      return mod.default || mod;
    } catch { /* try next */ }
  }
  throw new Error('缺少 adm-zip：请先在项目根目录运行 npm install（或用 --adm-zip 指定 adm-zip 模块目录）');
}
const AdmZip = loadAdmZip();

function log(msg) { console.log(`[package] ${msg}`); }
function human(n) {
  if (n > 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n > 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
}

function copyDir(src, dest, filter) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (filter && !filter(s, entry)) continue;
    if (entry.isDirectory()) copyDir(s, d, filter);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

// ---------------- 压缩包解压（保留权限与符号链接信息） ----------------

/**
 * 解压 Electron 发行包。自行处理条目而不是直接 extractAllTo：
 * Windows 上解压会把符号链接写成普通文本文件，导致 macOS 的 Framework 结构损坏。
 * 返回压缩包内的符号链接清单（{ rel, target }），供 tar.gz 与 macOS 主机创建真实链接。
 */
function extractElectron(zipPath, destDir) {
  const zip = new AdmZip(zipPath);
  const symlinks = [];
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });
  for (const entry of zip.getEntries()) {
    const rel = String(entry.entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.endsWith('/')) continue;
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) continue;
    const mode = ((entry.header && entry.header.attr) >>> 16) & 0xFFFF;
    if ((mode & 0xF000) === 0xA000) {
      symlinks.push({ rel, target: entry.getData().toString('utf8').trim() });
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
    if (process.platform !== 'win32' && mode) {
      try { fs.chmodSync(target, mode & 0o777); } catch { /* ignore */ }
    }
  }
  return symlinks;
}

function createSymlinks(baseDir, symlinks, mapRel) {
  if (process.platform === 'win32') return 0;
  let made = 0;
  for (const s of symlinks) {
    const rel = mapRel ? mapRel(s.rel) : s.rel;
    if (!rel) continue;
    const linkPath = path.join(baseDir, rel);
    try {
      fs.mkdirSync(path.dirname(linkPath), { recursive: true });
      try { fs.rmSync(linkPath, { force: true }); } catch { /* ignore */ }
      fs.symlinkSync(s.target, linkPath);
      made += 1;
    } catch { /* ignore */ }
  }
  return made;
}

// ---------------- Electron 发行包获取 ----------------

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function fetchText(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

async function downloadFile(url, dest, label) {
  log(`下载 ${label}：${url}`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15 * 60 * 1000);
  const tmp = `${dest}.part`;
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    const out = fs.createWriteStream(tmp);
    let got = 0;
    let lastReport = 0;
    for await (const chunk of res.body) {
      out.write(chunk);
      got += chunk.length;
      const now = Date.now();
      if (now - lastReport > 5000) {
        lastReport = now;
        const pct = total ? ` ${Math.round((got / total) * 100)}%` : '';
        log(`  ${human(got)}${total ? ` / ${human(total)}` : ''}${pct}`);
      }
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    fs.renameSync(tmp, dest);
    return got;
  } catch (err) {
    rmrf(tmp);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function ensureElectronZip() {
  if (args['electron-zip']) {
    const local = path.resolve(args['electron-zip']);
    if (!fs.existsSync(local)) throw new Error(`找不到本地 Electron 压缩包：${local}`);
    return local;
  }
  const fileName = `electron-v${ELECTRON_VERSION}-${PLATFORM}-${ARCH}.zip`;
  const cached = path.join(CACHE_DIR, fileName);
  if (fs.existsSync(cached) && fs.statSync(cached).size > 10 * 1024 * 1024) {
    log(`使用缓存的 Electron 包：${cached}`);
    return cached;
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const urls = [
    `${MIRROR}/${ELECTRON_VERSION}/${fileName}`,
    `${GITHUB_MIRROR}/v${ELECTRON_VERSION}/${fileName}`,
  ];
  // 校验和（可选）：下载官方 SHASUMS256.txt 后核对
  let expected = '';
  try {
    const sums = await fetchText(`${MIRROR}/${ELECTRON_VERSION}/SHASUMS256.txt`);
    const line = sums.split(/\r?\n/).find((l) => l.trim().endsWith(fileName));
    if (line) expected = line.trim().split(/\s+/)[0].toLowerCase();
  } catch { /* 镜像没有校验和文件时跳过 */ }

  let lastErr;
  for (const url of urls) {
    try {
      await downloadFile(url, cached, fileName);
      if (expected) {
        const actual = sha256File(cached);
        if (actual !== expected) {
          rmrf(cached);
          throw new Error(`校验失败（期望 ${expected.slice(0, 12)}… 实际 ${actual.slice(0, 12)}…）`);
        }
        log('SHA-256 校验通过');
      }
      return cached;
    } catch (err) {
      lastErr = err;
      log(`下载失败：${err.message}`);
    }
  }
  throw new Error(`无法下载 Electron ${ELECTRON_VERSION}（${PLATFORM}-${ARCH}）：${lastErr ? lastErr.message : '未知错误'}\n可用 --electron-zip 指定本地压缩包`);
}

// ---------------- 应用负载（resources/app） ----------------

function writeRuntimePackageJson(dest) {
  const runtimePkg = {
    name: pkg.name,
    productName: pkg.productName || APP_NAME,
    version: pkg.version,
    homepage: pkg.homepage,
    description: pkg.description,
    main: pkg.main,
    author: pkg.author,
    license: pkg.license,
    dependencies: pkg.dependencies || {},
    engines: pkg.engines || undefined,
  };
  fs.writeFileSync(dest, `${JSON.stringify(runtimePkg, null, 2)}\n`, 'utf8');
}

function findAdmZipDir() {
  if (args['adm-zip']) return path.resolve(args['adm-zip']);
  try {
    const resolved = require.resolve('adm-zip/package.json');
    return path.dirname(resolved);
  } catch {
    throw new Error('找不到 adm-zip 模块目录：请先在项目根目录运行 npm install（或用 --adm-zip 指定）');
  }
}

// 7z-wasm：运行只需要 7zz.umd.js + 7zz.wasm + package.json 与许可证文本（CLI 用到的 readline-sync 不打包）
function findSevenZipWasmDir() {
  if (args['7z-wasm']) return path.resolve(args['7z-wasm']);
  try {
    return path.dirname(require.resolve('7z-wasm/package.json'));
  } catch {
    throw new Error('找不到 7z-wasm 模块目录：请先在项目根目录运行 npm install（或用 --7z-wasm 指定）');
  }
}

function copyRuntimeDeps(appDir) {
  const nodeModules = path.join(appDir, 'node_modules');
  const admZipDir = findAdmZipDir();
  copyDir(admZipDir, path.join(nodeModules, 'adm-zip'));

  const sevenDir = findSevenZipWasmDir();
  const sevenDest = path.join(nodeModules, '7z-wasm');
  fs.mkdirSync(sevenDest, { recursive: true });
  for (const file of ['package.json', '7zz.umd.js', '7zz.wasm', 'License.txt', 'unRarLicense.txt']) {
    const src = path.join(sevenDir, file);
    if (!fs.existsSync(src)) throw new Error(`7z-wasm 目录缺少文件：${file}`);
    fs.copyFileSync(src, path.join(sevenDest, file));
  }
}

function populateAppPayload(appDir) {
  rmrf(appDir);
  fs.mkdirSync(appDir, { recursive: true });
  copyDir(path.join(ROOT, 'src'), path.join(appDir, 'src'));
  for (const file of ['LICENSE', 'README.md', 'THIRD-PARTY-NOTICES.md']) {
    const p = path.join(ROOT, file);
    if (fs.existsSync(p)) fs.copyFileSync(p, path.join(appDir, file));
  }
  const buildDir = path.join(ROOT, 'build');
  if (fs.existsSync(buildDir)) copyDir(buildDir, path.join(appDir, 'build'));
  copyRuntimeDeps(appDir);
  writeRuntimePackageJson(path.join(appDir, 'package.json'));
}

// ---------------- macOS 图标 (.icns) ----------------

function readIcoPngs(icoPath) {
  const out = {};
  if (!fs.existsSync(icoPath)) return out;
  const b = fs.readFileSync(icoPath);
  if (b.length < 6 || b.readUInt16LE(0) !== 0 || b.readUInt16LE(2) !== 1) return out;
  const count = b.readUInt16LE(4);
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    if (off + 16 > b.length) break;
    const size = b[off] || 256;
    const dataSize = b.readUInt32LE(off + 8);
    const dataOff = b.readUInt32LE(off + 12);
    if (dataOff + dataSize > b.length) continue;
    const data = b.subarray(dataOff, dataOff + dataSize);
    const isPng = data.length > 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
    if (isPng && !out[size]) out[size] = Buffer.from(data);
  }
  return out;
}

function buildIcns() {
  const pngs = readIcoPngs(path.join(ROOT, 'tools', 'installer', 'setup-icon.ico'));
  const fallback = path.join(ROOT, 'src', 'renderer', 'assets', 'icon-app.png');
  if (!pngs[256] && fs.existsSync(fallback)) pngs[256] = fs.readFileSync(fallback);
  const chunks = [];
  const map = [[16, 'icp4'], [32, 'icp5'], [64, 'icp6'], [128, 'ic07'], [256, 'ic08']];
  for (const [size, type] of map) {
    const data = pngs[size];
    if (!data) continue;
    const head = Buffer.alloc(8);
    head.write(type, 0, 4, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    chunks.push(head, data);
  }
  if (!chunks.length) throw new Error('无法生成 icns：缺少图标源文件');
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 4, 'ascii');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

// ---------------- macOS 组装 ----------------

function macVersion(v) {
  const m = String(v || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return '1.0.0';
  return `${Number(m[1] || 0)}.${Number(m[2] || 0)}.${Number(m[3] || 0)}`;
}

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function plistSet(xml, key, value) {
  const re = new RegExp(`(<key>${key}</key>\\s*)<string>[^<]*</string>`);
  if (re.test(xml)) return xml.replace(re, `$1<string>${xmlEscape(value)}</string>`);
  return xml.replace(/<\/dict>\s*<\/plist>\s*$/, `  <key>${key}</key>\n  <string>${xmlEscape(value)}</string>\n</dict>\n</plist>`);
}

function buildDarwin(zipPath, workDir) {
  const extractDir = path.join(workDir, 'extract');
  const rawLinks = extractElectron(zipPath, extractDir);
  const srcApp = path.join(extractDir, 'Electron.app');
  if (!fs.existsSync(srcApp)) throw new Error('Electron 压缩包中没有找到 Electron.app');
  // 原压缩包内的符号链接以 Electron.app/ 开头，改名后转为相对应用包内部的路径
  const appLinks = rawLinks
    .filter((l) => l.rel.startsWith('Electron.app/'))
    .map((l) => ({ rel: l.rel.slice('Electron.app/'.length), target: l.target }));

  const outBase = path.join(OUT_DIR, `macos-${ARCH}`);
  rmrf(outBase);
  fs.mkdirSync(outBase, { recursive: true });
  const appPath = path.join(outBase, `${APP_NAME}.app`);
  fs.renameSync(srcApp, appPath);
  const contents = path.join(appPath, 'Contents');
  const resources = path.join(contents, 'Resources');
  const frameworks = path.join(contents, 'Frameworks');
  const macosDir = path.join(contents, 'MacOS');

  // 1) 主可执行文件改名
  const oldExe = path.join(macosDir, 'Electron');
  const newExe = path.join(macosDir, MAC_EXE);
  if (!fs.existsSync(oldExe)) throw new Error('Electron.app/Contents/MacOS/Electron 不存在');
  fs.renameSync(oldExe, newExe);

  // 2) 主 Info.plist
  const plistPath = path.join(contents, 'Info.plist');
  let plist = fs.readFileSync(plistPath, 'utf8');
  plist = plistSet(plist, 'CFBundleExecutable', MAC_EXE);
  plist = plistSet(plist, 'CFBundleName', APP_NAME);
  plist = plistSet(plist, 'CFBundleDisplayName', APP_NAME);
  plist = plistSet(plist, 'CFBundleIdentifier', BUNDLE_ID);
  plist = plistSet(plist, 'CFBundleShortVersionString', macVersion(pkg.version));
  plist = plistSet(plist, 'CFBundleVersion', macVersion(pkg.version));
  plist = plistSet(plist, 'CFBundleIconFile', 'icon.icns');
  plist = plistSet(plist, 'LSMinimumSystemVersion', '10.15.0');
  plist = plistSet(plist, 'NSHighResolutionCapable', 'true').replace(/(<key>NSHighResolutionCapable<\/key>\s*)<string>true<\/string>/, '$1<true/>');
  plist = plistSet(plist, 'SpruceVersion', String(pkg.version));
  fs.writeFileSync(plistPath, plist, 'utf8');

  // 3) 图标：替换 electron.icns
  const oldIcon = path.join(resources, 'electron.icns');
  if (fs.existsSync(oldIcon)) fs.rmSync(oldIcon, { force: true });
  fs.writeFileSync(path.join(resources, 'icon.icns'), buildIcns());

  // 4) Helper 应用改名（Electron 要求 Helper 名称与主可执行文件一致：SpruceLauncher Helper.app 等）
  if (fs.existsSync(frameworks)) {
    for (const name of fs.readdirSync(frameworks)) {
      const m = name.match(/^Electron Helper(.*)\.app$/);
      if (!m) continue;
      const suffix = m[1]; // '' | ' (GPU)' | ' (Renderer)' | ' (Plugin)'
      const helperPath = path.join(frameworks, name);
      const oldBase = `Electron Helper${suffix}`;
      const newBase = `${MAC_EXE} Helper${suffix}`;
      const helperContents = path.join(helperPath, 'Contents');
      const helperMacos = path.join(helperContents, 'MacOS');
      const helperExeOld = path.join(helperMacos, oldBase);
      if (fs.existsSync(helperExeOld)) fs.renameSync(helperExeOld, path.join(helperMacos, newBase));
      const helperPlistPath = path.join(helperContents, 'Info.plist');
      if (fs.existsSync(helperPlistPath)) {
        let hp = fs.readFileSync(helperPlistPath, 'utf8');
        hp = hp.replace(new RegExp(`<string>${oldBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</string>`, 'g'), `<string>${newBase}</string>`);
        const idSuffix = suffix === ' (GPU)' ? '.gpu' : suffix === ' (Renderer)' ? '.renderer' : suffix === ' (Plugin)' ? '.plugin' : '';
        hp = hp.replace(/com\.github\.Electron(\.helper[.\w-]*)?/g, `${BUNDLE_ID}.helper${idSuffix}`);
        hp = plistSet(hp, 'CFBundleExecutable', newBase);
        fs.writeFileSync(helperPlistPath, hp, 'utf8');
      }
      fs.renameSync(helperPath, path.join(frameworks, `${newBase}.app`));
    }
  }

  // 5) 资源：移除默认应用入口，放入本程序
  for (const junk of ['default_app.asar', 'app', 'app.asar']) {
    rmrf(path.join(resources, junk));
  }
  populateAppPayload(path.join(resources, 'app'));

  // 6) 可执行权限 + 符号链接（仅类 Unix 主机可在磁盘上创建；tar.gz 始终带符号链接，解压到 macOS 后完整）
  try { fs.chmodSync(newExe, 0o755); } catch { /* ignore */ }
  const linked = createSymlinks(appPath, appLinks, null);

  // 7) 归档（tar.gz 保留权限位与符号链接）
  const archiveName = `spruce-launcher-${pkg.version}-macos-${ARCH}.tar.gz`;
  const archivePath = path.join(OUT_DIR, archiveName);
  writeTarGz(appPath, archivePath, `${APP_NAME}.app`, (rel) => isMacExecutable(rel), appLinks);
  log(`macOS 应用包：${appPath}`);
  log(`macOS 归档：${archivePath}（${human(fs.statSync(archivePath).size)}，符号链接 ${appLinks.length} 个）`);
  if (process.platform === 'win32') {
    log('提示：在 Windows 上组装的 .app 目录缺少符号链接（无法直接运行）；请把 tar.gz 解压到 macOS 使用，或在 macOS 主机上运行本脚本。');
  } else {
    log(`已在磁盘创建 ${linked} 个符号链接`);
  }

  if (process.platform === 'darwin') {
    try {
      execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
      log('已完成 ad-hoc 签名（本地运行足够；正式分发见下方说明）');
    } catch (err) {
      log(`ad-hoc 签名失败（可跳过，稍后手动签名）：${err.message}`);
    }
  } else {
    log('当前不是 macOS 主机：未执行签名 / 公证（需在 macOS 上运行本脚本或手动执行 codesign）');
  }
  log('');
  log('macOS 使用提示：');
  log(`  · 解压后如无法直接打开，请执行：xattr -dr com.apple.quarantine "${APP_NAME}.app"`);
  log(`  · 本地临时签名：codesign --force --deep --sign - "${APP_NAME}.app"`);
  log(`  · 正式分发需 Apple Developer ID：`);
  log(`      codesign --force --deep --options runtime --sign "Developer ID Application: <名字> (TEAMID)" "${APP_NAME}.app"`);
  log('      xcrun notarytool submit <zip> --apple-id <AppleID> --team-id <TEAMID> --password <App专用密码> --wait');
  log('      xcrun stapler staple "' + APP_NAME + '.app"');
}

function isMacExecutable(relPath) {
  const p = relPath.replace(/\\/g, '/');
  if (/(^|\/)Contents\/MacOS\/[^/]+$/.test(p)) return true;
  if (/\.(dylib|so|jnilib)(\.\d+)*$/.test(p)) return true;
  if (/\.framework\/Versions\/[^/]+\/[^/.]+$/.test(p)) return true;
  // Framework 内部可执行文件（如 Versions/A/Electron Framework、Versions/A/Helpers/chrome_crashpad_handler）
  if (/\.framework\/Versions\/[^/]+\/(Electron Framework|Helpers\/[^/]+)$/.test(p)) return true;
  return false;
}

// ---------------- Linux 组装 ----------------

function isLinuxExecutable(relPath) {
  const p = relPath.replace(/\\/g, '/');
  if (p === LINUX_EXE) return true;
  if (/\.(so|so\.\d+)$/.test(p)) return true;
  if (/(^|\/)(chrome-sandbox|chrome_crashpad_handler|libEGL\.so|libGLESv2\.so)$/.test(p)) return true;
  return false;
}

function buildLinux(zipPath, workDir) {
  const extractDir = path.join(workDir, 'extract');
  const links = extractElectron(zipPath, extractDir);
  const srcBin = path.join(extractDir, 'electron');
  if (!fs.existsSync(srcBin)) throw new Error('Electron 压缩包中没有找到 electron 可执行文件');

  const folderName = `spruce-launcher-${pkg.version}-linux-${ARCH}`;
  const outBase = path.join(OUT_DIR, folderName);
  rmrf(outBase);
  fs.mkdirSync(outBase, { recursive: true });
  for (const name of fs.readdirSync(extractDir)) {
    const s = path.join(extractDir, name);
    const d = path.join(outBase, name);
    if (name === 'electron') fs.renameSync(s, path.join(outBase, LINUX_EXE));
    else if (name === 'resources') {
      fs.mkdirSync(d, { recursive: true });
      for (const r of fs.readdirSync(s)) {
        if (r === 'default_app.asar' || r === 'app' || r === 'app.asar') continue;
        const rs = path.join(s, r);
        const rd = path.join(d, r);
        if (fs.statSync(rs).isDirectory()) copyDir(rs, rd);
        else fs.copyFileSync(rs, rd);
      }
    } else if (fs.statSync(s).isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
  populateAppPayload(path.join(outBase, 'resources', 'app'));
  const iconSrc = path.join(ROOT, 'build', 'icon.png');
  const iconDst = path.join(outBase, 'spruce-launcher.png');
  if (fs.existsSync(iconSrc)) fs.copyFileSync(iconSrc, iconDst);
  else if (fs.existsSync(path.join(ROOT, 'src', 'renderer', 'assets', 'icon-app.png'))) {
    fs.copyFileSync(path.join(ROOT, 'src', 'renderer', 'assets', 'icon-app.png'), iconDst);
  }
  const desktop = `[Desktop Entry]
Type=Application
Name=云杉启动器
Comment=Minecraft Java 启动器
Exec=sh -c 'cd "$(dirname "$1")" && ./${LINUX_EXE}' _ %k
Icon=spruce-launcher
Terminal=false
Categories=Game;
`;
  fs.writeFileSync(path.join(outBase, 'spruce-launcher.desktop'), desktop, 'utf8');
  try { fs.chmodSync(path.join(outBase, LINUX_EXE), 0o755); } catch { /* ignore */ }
  try { fs.chmodSync(path.join(outBase, 'chrome-sandbox'), 0o4755); } catch { /* ignore */ }

  createSymlinks(outBase, links, null);
  const archivePath = path.join(OUT_DIR, `${folderName}.tar.gz`);
  writeTarGz(outBase, archivePath, folderName, isLinuxExecutable, links);
  log(`Linux 目录：${outBase}`);
  log(`Linux 归档：${archivePath}（${human(fs.statSync(archivePath).size)}）`);
  log('提示：Linux 为实验性支持，尚未完整实测；tar.gz 已保留可执行权限，解压后运行 spruce-launcher 即可。');
}

// ---------------- Windows 组装 ----------------

function buildWin32(zipPath, workDir) {
  const extractDir = path.join(workDir, 'extract');
  extractElectron(zipPath, extractDir);
  const srcExe = path.join(extractDir, 'electron.exe');
  if (!fs.existsSync(srcExe)) throw new Error('Electron 压缩包中没有找到 electron.exe');

  const folderName = `spruce-launcher-${pkg.version}-windows-${ARCH}`;
  const outBase = path.join(OUT_DIR, folderName);
  rmrf(outBase);
  fs.mkdirSync(outBase, { recursive: true });
  for (const name of fs.readdirSync(extractDir)) {
    const s = path.join(extractDir, name);
    const d = path.join(outBase, name);
    if (name === 'electron.exe') fs.renameSync(s, path.join(outBase, `${WIN_EXE}.exe`));
    else if (name === 'resources') {
      fs.mkdirSync(d, { recursive: true });
      for (const r of fs.readdirSync(s)) {
        if (r === 'default_app.asar' || r === 'app' || r === 'app.asar') continue;
        const rs = path.join(s, r);
        const rd = path.join(d, r);
        if (fs.statSync(rs).isDirectory()) copyDir(rs, rd);
        else fs.copyFileSync(rs, rd);
      }
    } else if (fs.statSync(s).isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
  populateAppPayload(path.join(outBase, 'resources', 'app'));
  log(`Windows 便携目录：${outBase}`);
  log('提示：需要安装包时可把该目录作为 runtime，用 Inno Setup 执行：');
  log(`  ISCC.exe /DRuntimeDir="${outBase}" /DOutputDir="${path.join(OUT_DIR, 'release')}" tools/installer/spruce-installer.iss`);
}

// ---------------- tar.gz 写出（保留权限位） ----------------

function tarHeader(name, size, mode, type, linkname) {
  const hdr = Buffer.alloc(512, 0);
  const nameBuf = Buffer.isBuffer(name) ? name : Buffer.from(name, 'utf8');
  nameBuf.copy(hdr, 0, 0, Math.min(100, nameBuf.length));
  if (linkname) Buffer.from(linkname, 'utf8').copy(hdr, 157, 0, 100);
  hdr.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
  hdr.write('0000000\0', 108, 8, 'ascii');
  hdr.write('0000000\0', 116, 8, 'ascii');
  hdr.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  const mtime = Math.floor(Date.now() / 1000).toString(8).padStart(11, '0');
  hdr.write(`${mtime}\0`, 136, 12, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr.write(type, 156, 1, 'ascii');
  hdr.write('ustar\0', 257, 6, 'ascii');
  hdr.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const b of hdr) sum += b;
  hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return hdr;
}

function pushTarEntry(chunks, name, size, mode, type, data, linkname) {
  const nameBuf = Buffer.from(name, 'utf8');
  // 超过 100 字节的路径使用 GNU LongLink（L 头）保存完整名称
  if (nameBuf.length > 100) {
    const longData = Buffer.concat([nameBuf, Buffer.from([0])]);
    chunks.push(tarHeader('././@LongLink', longData.length, 0o644, 'L'));
    chunks.push(longData);
    const lpad = (512 - (longData.length % 512)) % 512;
    if (lpad) chunks.push(Buffer.alloc(lpad, 0));
    chunks.push(tarHeader(nameBuf.subarray(0, 100), size, mode, type, linkname));
  } else {
    chunks.push(tarHeader(nameBuf, size, mode, type, linkname));
  }
  if (data && data.length) {
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
}

function writeTarGz(baseDir, outFile, topName, isExec, symlinks = []) {
  const chunks = [];
  const prefix = `${topName}/`;
  const walk = (absDir, relDir) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const abs = path.join(absDir, e.name);
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        pushTarEntry(chunks, `${rel}/`, 0, 0o755, '5');
        walk(abs, rel);
      } else if (e.isFile()) {
        const data = fs.readFileSync(abs);
        const exec = isExec(rel.slice(prefix.length));
        pushTarEntry(chunks, rel, data.length, exec ? 0o755 : 0o644, '0', data);
      }
    }
  };
  if (fs.statSync(baseDir).isFile()) {
    const data = fs.readFileSync(baseDir);
    pushTarEntry(chunks, topName, data.length, 0o755, '0', data);
  } else {
    pushTarEntry(chunks, prefix, 0, 0o755, '5');
    walk(baseDir, topName);
  }
  // 符号链接（macOS Framework / Linux .so 依赖链接）
  for (const link of symlinks) {
    const name = `${topName}/${String(link.rel).replace(/\\/g, '/')}`;
    pushTarEntry(chunks, name, 0, 0o755, '2', null, link.target);
  }
  chunks.push(Buffer.alloc(1024, 0));
  const tar = Buffer.concat(chunks);
  const gz = zlib.gzipSync(tar, { level: 9 });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, gz);
  return gz.length;
}

// ---------------- 入口 ----------------

(async () => {
  log(`目标：${PLATFORM}-${ARCH}，Electron ${ELECTRON_VERSION}，输出目录 ${OUT_DIR}`);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const zipPath = await ensureElectronZip();
  log(`Electron 包：${zipPath}（${human(fs.statSync(zipPath).size)}）`);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spruce-package-'));
  try {
    if (PLATFORM === 'darwin') buildDarwin(zipPath, workDir);
    else if (PLATFORM === 'linux') buildLinux(zipPath, workDir);
    else buildWin32(zipPath, workDir);
    log('完成');
  } finally {
    rmrf(workDir);
  }
})().catch((err) => {
  console.error(`[package] 失败：${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
