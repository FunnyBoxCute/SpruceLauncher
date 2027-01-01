'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const Http = require('./http');
const P = require('./paths');

const INSTALLER_URL = 'https://launcher.mojang.com/download/MinecraftInstaller.exe';
const STORE_URL = 'ms-windows-store://pdp/?productid=9NBLGGH2JHXJ';

function exec(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 20000, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      resolve({ err, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

// 从 AppxManifest.xml 中读取 Application Id（启动 shell:AppsFolder 时需要）
function readAppId(installLocation) {
  try {
    const manifest = path.join(installLocation, 'appxmanifest.xml');
    if (!fs.existsSync(manifest)) return '';
    const xml = fs.readFileSync(manifest, 'utf8');
    const m = xml.match(/<Application\b[^>]*\bId\s*=\s*["']([^"']+)["']/i);
    const all = [...xml.matchAll(/<Application\b[^>]*\bId\s*=\s*["']([^"']+)["']/gi)].map((x) => x[1]);
    return (all.find((id) => /^Game$/i.test(id)) || m && m[1] || all[0] || 'Game');
  } catch {
    return 'Game';
  }
}

function familyFromFullName(fullName) {
  // Microsoft.MinecraftUWP_1.2.3.4_x64__8wekyb3d8bbwe -> Microsoft.MinecraftUWP_8wekyb3d8bbwe
  if (!fullName) return '';
  const parts = String(fullName).split('_');
  if (parts.length < 5) return '';
  return `${parts[0]}_${parts[parts.length - 1]}`;
}

async function detectWindows() {
  const ps = [
    '$OutputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8;',
    'Get-AppxPackage | Where-Object { $_.Name -like "*Minecraft*" } |',
    'Select-Object Name,Version,InstallLocation,PackageFullName,PackageFamilyName | ConvertTo-Json -Compress',
  ].join(' ');
  const { err, stdout, stderr } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  if (err) {
    return { platform: 'windows', installed: false, error: (stderr || err.message || '').slice(0, 300), editions: [] };
  }
  let list = [];
  const text = stdout.trim();
  if (text) {
    try {
      const parsed = JSON.parse(text);
      list = Array.isArray(parsed) ? parsed : [parsed];
    } catch { list = []; }
  }
  const editions = list.filter((p) => p && p.Name).map((p) => ({
    name: p.Name,
    version: p.Version,
    path: p.InstallLocation,
    packageFullName: p.PackageFullName,
    packageFamilyName: p.PackageFamilyName || familyFromFullName(p.PackageFullName),
    appId: p.InstallLocation ? readAppId(p.InstallLocation) : 'Game',
    kind: /Beta/i.test(p.Name) ? 'beta' : /Education/i.test(p.Name) ? 'education' : 'release',
  }));

  // 商店版数据目录兜底
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    path.join(local, 'Packages', 'Microsoft.MinecraftUWP_8wekyb3d8bbwe'),
    path.join(local, 'Packages', 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir) && !editions.some((e) => e.path && e.path.toLowerCase().includes(dir.toLowerCase()))) {
      const name = dir.includes('Beta') ? 'Microsoft.MinecraftWindowsBeta' : 'Microsoft.MinecraftUWP';
      if (!editions.some((e) => e.name === name)) {
        editions.push({ name, version: '', path: '', dataDir: dir, kind: name.includes('Beta') ? 'beta' : 'release' });
      }
    }
  }
  const main = editions.find((e) => e.kind === 'release') || null;
  const prev = editions.find((e) => e.kind === 'beta') || null;
  const has = (e) => Boolean(e && (e.packageFamilyName || e.path || e.dataDir));
  const preview = has(prev) ? {
    installed: true,
    name: prev.name || 'Microsoft.MinecraftWindowsBeta',
    version: prev.version || '',
    path: prev.path || '',
    packageFamilyName: prev.packageFamilyName || 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe',
    appId: prev.appId || 'Game',
    dataDir: prev.dataDir || '',
  } : { installed: false };
  const any = main && has(main) ? main : (preview.installed ? preview : null);
  return {
    platform: 'windows',
    installed: Boolean(any),
    name: any ? any.name : '',
    version: any ? any.version : '',
    path: any ? any.path : '',
    packageFamilyName: any ? any.packageFamilyName : '',
    appId: any ? any.appId : 'Game',
    preview,
    storeUrl: STORE_URL,
    editions,
  };
}

function statusCacheFile() {
  return path.join(P.cacheDir(), 'bedrock-status.json');
}

function writeStatusCache(info) {
  try {
    P.ensureDir(P.cacheDir());
    const eds = Array.isArray(info && info.editions) ? info.editions : [];
    const has = (e) => Boolean(e && (e.packageFamilyName || e.path || e.dataDir));
    const rel = eds.find((e) => e.kind === 'release' && has(e))
      || (info && info.installed && !/beta/i.test(String(info.name || '')) ? info : null);
    const pre = (info && info.preview && info.preview.installed) ? info.preview : (eds.find((e) => e.kind === 'beta' && has(e)) || null);
    fs.writeFileSync(statusCacheFile(), JSON.stringify({
      installed: Boolean(rel),
      version: String((rel && rel.version) || ''),
      name: String((rel && rel.name) || ''),
      path: String((rel && rel.path) || ''),
      preview: pre ? {
        installed: true,
        version: String(pre.version || ''),
        name: String(pre.name || ''),
        path: String(pre.path || ''),
        packageFamilyName: String(pre.packageFamilyName || 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe'),
        appId: pre.appId || 'Game',
      } : { installed: false },
      cachedAt: Date.now(),
    }));
  } catch { /* ignore */ }
}

function cachedStatus() {
  try { return JSON.parse(fs.readFileSync(statusCacheFile(), 'utf8')); } catch { return { installed: false }; }
}

async function detect() {
  if (process.platform !== 'win32') {
    return {
      platform: process.platform,
      installed: false, version: '', path: '', editions: [],
      note: '基岩版检测目前仅支持 Windows（商店版 / MSIX）',
    };
  }
  try {
    const info = await detectWindows();
    writeStatusCache(info);
    return info;
  } catch (err) {
    const info = { platform: 'windows', installed: false, editions: [], error: err.message };
    writeStatusCache(info);
    return info;
  }
}

function spawnDetached(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(cmd, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: false,
        ...opts,
      });
      child.once('error', reject);
      child.unref();
      resolve({ pid: child.pid });
    } catch (err) { reject(err); }
  });
}

function findExecutable(installLocation) {
  if (!installLocation) return '';
  const candidates = ['Minecraft.Windows.exe', 'GameLaunchHelper.exe'];
  for (const name of candidates) {
    const p = path.join(installLocation, name);
    if (fs.existsSync(p)) return p;
  }
  return '';
}

/**
 * 启动 Windows 基岩版：
 * 1) shell:AppsFolder\{PackageFamilyName}!{AppId}（UWP/MSIX 标准入口）
 * 2) minecraft: 协议
 * 3) 直启 Minecraft.Windows.exe / GameLaunchHelper.exe
 */
async function launch(info, edition) {
  const b = info || await detect();
  const isPreview = String(edition || '').toLowerCase() === 'preview';
  const t = isPreview ? (b && b.preview) : b;
  const editionTag = isPreview ? 'preview' : 'release';
  if (!t || !t.installed) throw new Error(isPreview
    ? '未检测到已安装的 Minecraft 预览版（BedrockPre），请先在 Microsoft Store 安装 Minecraft Preview'
    : '未检测到已安装的 Minecraft 基岩版，请先下载官方安装程序');
  const errors = [];

  if (t.packageFamilyName) {
    const appId = t.appId || 'Game';
    try {
      await spawnDetached('explorer.exe', [`shell:AppsFolder\\${t.packageFamilyName}!${appId}`]);
      return { ok: true, method: 'AppsFolder', target: `${t.packageFamilyName}!${appId}`, edition: editionTag };
    } catch (err) { errors.push(`AppsFolder: ${err.message}`); }
  }

  try {
    await spawnDetached('cmd.exe', ['/c', 'start', '', 'minecraft:']);
    return { ok: true, method: 'protocol', target: 'minecraft:', edition: editionTag };
  } catch (err) { errors.push(`protocol: ${err.message}`); }

  const exe = findExecutable(t.path);
  if (exe) {
    try {
      await spawnDetached(exe, []);
      return { ok: true, method: 'executable', target: exe, edition: editionTag };
    } catch (err) { errors.push(`exe: ${err.message}`); }
  }
  throw new Error(`启动基岩版失败：${errors.join('；') || '未找到可用入口'}`);
}

function installerPath() {
  return path.join(P.dataRoot(), 'downloads', 'MinecraftInstaller.exe');
}

async function downloadInstaller(onProgress) {
  const dest = installerPath();
  await Http.download(INSTALLER_URL, dest, {
    onProgress: (p) => { if (onProgress) onProgress({ ...p, path: dest }); },
  });
  return dest;
}

async function runInstaller(filePath) {
  const exe = filePath || installerPath();
  if (!fs.existsSync(exe)) throw new Error('安装包不存在，请先下载');
  return spawnDetached(exe, [], { windowsHide: false });
}

async function latest() {
  return {
    available: true,
    installerUrl: INSTALLER_URL,
    storeUrl: STORE_URL,
    mcpedlUrl: 'https://mcpedl.com/',
    path: installerPath(),
    downloaded: fs.existsSync(installerPath()),
    sizeHint: '约 33 MB',
    note: '使用 Mojang 官方 Windows 基岩版安装程序（MinecraftInstaller.exe）下载并安装。',
  };
}

// ---------------- 基岩版历史版本（MCAPPX 版本库 + Xbox CDN 镜像节点） ----------------
// 数据来源：mcappx.com（https://data.mcappx.com/v2/bedrock.json），按其要求标注来源
const MCAPPX_DATA = 'https://data.mcappx.com/v2/bedrock.json';
// 实测可用的 CDN 节点作为镜像选项（原始地址 host 为 assets1.xboxlive.cn 时该节点对部分文件返回 403，故不作为默认）
const CDN_MIRRORS = [
  { key: 'cn', label: '中国大陆节点 1（d1.xboxlive.cn）', host: 'd1.xboxlive.cn' },
  { key: 'cn2', label: '中国大陆节点 2（assets2.xboxlive.cn）', host: 'assets2.xboxlive.cn' },
  { key: 'cn3', label: '中国大陆节点 3（d2.xboxlive.cn）', host: 'd2.xboxlive.cn' },
  { key: 'global', label: '全球节点（assets1.xboxlive.com）', host: 'assets1.xboxlive.com' },
];
const ALLOWED_CDN_HOSTS = new Set([
  'assets1.xboxlive.cn', 'd1.xboxlive.cn', 'assets2.xboxlive.cn', 'd2.xboxlive.cn',
  'assets1.xboxlive.com', 'd1.xboxlive.com', 'assets2.xboxlive.com', 'd2.xboxlive.com',
]);
const bedrockCacheFile = () => path.join(P.cacheDir(), 'bedrock-versions.json');
const bedrockDownloadsDir = () => path.join(P.dataRoot(), 'downloads', 'bedrock');

function parseBedrockSource(raw) {
  const src = (raw && raw['From_mcappx.com']) || {};
  const versions = [];
  for (const [version, info] of Object.entries(src)) {
    if (!info || typeof info !== 'object') continue;
    const variations = [];
    for (const v of Array.isArray(info.Variations) ? info.Variations : []) {
      if (!v || Number(v.ArchivalStatus) !== 3) continue;
      const rawUrl = (Array.isArray(v.MetaData) ? v.MetaData : [v.MetaData])
        .map((x) => String(x || '').trim())
        .find((x) => /^https?:\/\/[^/]+\.xboxlive\.(?:cn|com)\/.+\.(?:msixvc|appx|msixbundle|appxbundle)(?:\?.*)?$/i.test(x));
      if (!rawUrl) continue;
      let u;
      try { u = new URL(rawUrl); } catch { continue; }
      if (!ALLOWED_CDN_HOSTS.has(u.hostname.toLowerCase())) continue;
      const arch = String(v.Arch || '').toLowerCase();
      if (!arch) continue;
      variations.push({
        arch,
        osbuild: String(v.OSbuild || ''),
        md5: String(v.MD5 || '').toLowerCase(),
        url: u.href,
        filename: decodeURIComponent(u.pathname.split('/').pop() || `${version}_${arch}.msixvc`),
      });
    }
    if (!variations.length) continue;
    versions.push({
      version: String(version),
      type: String(info.Type || ''),
      buildType: String(info.BuildType || ''),
      packageId: String(info.ID || ''),
      date: String(info.Date || ''),
      variations,
    });
  }
  versions.sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.version.localeCompare(a.version, 'en', { numeric: true }));
  return { creationTime: (raw && raw.CreationTime) || '', source: 'mcappx.com', versions };
}

async function listVersions({ force = false } = {}) {
  const file = bedrockCacheFile();
  try {
    if (!force && fs.existsSync(file)) {
      const age = Date.now() - fs.statSync(file).mtimeMs;
      if (age < 12 * 60 * 60 * 1000) {
        const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (cached && Array.isArray(cached.versions) && cached.versions.length) {
          return { ...cached, mirrors: CDN_MIRRORS };
        }
      }
    }
  } catch { /* ignore */ }
  try {
    const raw = await Http.json(MCAPPX_DATA, { retries: 1, timeout: 20000 });
    const parsed = parseBedrockSource(raw);
    P.ensureDir(P.cacheDir());
    fs.writeFileSync(file, JSON.stringify(parsed));
    return { ...parsed, mirrors: CDN_MIRRORS };
  } catch (err) {
    try {
      const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (cached && Array.isArray(cached.versions)) return { ...cached, mirrors: CDN_MIRRORS };
    } catch { /* ignore */ }
    throw err;
  }
}

async function downloadVersion({ version, arch = 'x64', mirror = 'cn', onProgress } = {}) {
  if (!version) throw new Error('请选择要下载的基岩版版本');
  const data = await listVersions();
  const item = data.versions.find((v) => v.version === String(version));
  if (!item) throw new Error(`版本库中没有可下载的 ${version}`);
  const variations = item.variations;
  const pick = variations.find((v) => v.arch === String(arch).toLowerCase())
    || variations.find((v) => v.arch === 'x64')
    || variations[0];
  if (!pick) throw new Error('该版本没有可用的安装包');
  let targetUrl = pick.url;
  const m = CDN_MIRRORS.find((x) => x.key === mirror) || CDN_MIRRORS[0];
  try {
    const u = new URL(pick.url);
    // Xbox CDN 原始地址为 http，部分镜像节点未配置对应 HTTPS 证书，保留原始协议
    u.protocol = 'http:';
    u.hostname = m.host;
    targetUrl = u.href;
  } catch { /* 保留原始地址 */ }
  const dest = path.join(bedrockDownloadsDir(), pick.filename);
  await Http.download(targetUrl, dest, {
    md5: pick.md5 || undefined,
    retries: 2,
    source: 'official',
    onProgress: (p) => { if (onProgress) onProgress({ ...p, version: item.version, arch: pick.arch, mirror: m.key, file: pick.filename, path: dest }); },
  });
  return { path: dest, file: pick.filename, version: item.version, arch: pick.arch, mirror: m.key, size: fs.existsSync(dest) ? fs.statSync(dest).size : 0 };
}

module.exports = {
  detect, launch, downloadInstaller, runInstaller, latest, installerPath, INSTALLER_URL, STORE_URL,
  listVersions, downloadVersion, CDN_MIRRORS, cachedStatus, writeStatusCache,
};
