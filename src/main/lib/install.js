'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const P = require('./paths');
const H = require('./http');
const Cancel = require('./cancel');
const M = require('./mojang');
const J = require('./java');
const Prefs = require('./gameprefs');
const Legacy = require('./legacy');
const EA = require('./erroranalyze');
const { getConfig } = require('./store');

const MC_RESOURCES = 'https://resources.download.minecraft.net';
const FORGE_META = 'https://files.minecraftforge.net/net/minecraftforge/forge/maven-metadata.json';
const NEOFORGE_LIST = 'https://bmclapi2.bangbang93.com/neoforge/list/';
const OPTIFINE_LIST = 'https://bmclapi2.bangbang93.com/optifine/';
const LITELOADER_LIST = 'https://bmclapi2.bangbang93.com/liteloader/list';
const LITELOADER_VERSIONS = 'https://dl.liteloader.com/versions/versions.json';
const CLEANROOM_RELEASES = 'https://api.github.com/repos/CleanroomMC/Cleanroom/releases?per_page=30';
const CLEANROOM_DOWNLOAD_PAGE = 'https://download.cleanroommc.com/';
const CLEANROOM_JAVA = 25;

// 新下载的版本：预先写入默认语言（中文）并关闭垂直同步
function applyVersionDefaults(versionId) {
  try {
    const dir = P.ensureDir(P.versionGameDir(getConfig(), versionId));
    Prefs.applyDefaultOptions(dir, versionId);
  } catch { /* 写入失败不影响安装 */ }
}

function mavenPath(name) {
  if (!name) return null;
  const at = name.split('@');
  const ext = at[1] || 'jar';
  const parts = at[0].split(':');
  if (parts.length < 3) return null;
  const [group, artifact, version, classifier] = parts;
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.${ext}`;
  return {
    path: `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`,
    file,
    group, artifact, version,
  };
}

function libraryArtifact(lib) {
  const art = lib.downloads && lib.downloads.artifact;
  if (art && art.path) {
    return {
      path: art.path,
      url: art.url || `${lib.url || 'https://libraries.minecraft.net/'}${art.path}`,
      sha1: art.sha1,
      size: art.size,
    };
  }
  // 只有 classifiers 的库是纯原生库（例如 lwjgl-platform），不应再构造基础 jar
  if (lib.downloads && !art) return null;
  const mp = mavenPath(lib.name);
  if (!mp) return null;
  return {
    path: mp.path,
    url: `${lib.url || 'https://libraries.minecraft.net/'}${mp.path}`,
    sha1: lib.sha1,
    size: lib.size,
  };
}

function nativeArtifact(lib) {
  if (!lib.natives) return null;
  const os = M.osName();
  const classifierTpl = lib.natives[os];
  if (!classifierTpl) return null;
  const arch = process.arch === 'ia32' ? '32' : '64';
  const classifier = classifierTpl.replace('${arch}', arch);
  const dl = lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[classifier];
  if (dl) {
    return { path: dl.path, url: dl.url, sha1: dl.sha1, size: dl.size, classifier };
  }
  return null;
}

function libraryPathForClasspath(lib) {
  const art = libraryArtifact(lib);
  return art ? art.path : null;
}

function report(onProgress, payload) {
  if (typeof onProgress === 'function') {
    try { onProgress(payload); } catch { /* ignore */ }
  }
}

// 安装器失败：分析日志，输出「原因 + 建议」而不是整段堆栈；原始日志另存到 logs 目录
function installerFailure(label, log, ctx, exitCode) {
  const c = ctx || {};
  const info = { label: c.loader || label, exitCode: exitCode == null ? null : exitCode, timedOut: Boolean(c.timedOut), gameVersion: c.gameVersion || '' };
  const analysis = EA.analyzeInstallerLog(log, info);
  let logFile = '';
  try { logFile = EA.saveInstallerLog(log, info); } catch { logFile = ''; }
  if (logFile) {
    analysis.logFile = logFile;
    analysis.message = EA.formatAnalysis(analysis);
  }
  const err = new Error(analysis.message);
  err.analysis = analysis;
  err.code = 'INSTALLER_FAILED';
  if (exitCode != null) err.exitCode = exitCode;
  return err;
}

function installerSpawnFailure(label, err, ctx) {
  const c = ctx || {};
  const analysis = EA.explainSpawnError(err, { label: c.loader || label });
  const e = new Error(analysis.message);
  e.analysis = analysis;
  e.code = 'INSTALLER_SPAWN_FAILED';
  e.cause = err;
  return e;
}

async function downloadLibraries(libs, onProgress) {
  const tasks = [];
  for (const lib of libs) {
    if (!M.allowed(lib.rules)) continue;
    const art = libraryArtifact(lib);
    if (art) tasks.push({ kind: 'artifact', lib, ...art });
    const nat = nativeArtifact(lib);
    if (nat) tasks.push({ kind: 'native', lib, ...nat });
  }
  const root = P.librariesDir(getConfig().gameDir);
  let done = 0;
  await H.pool(tasks, 16, async (task) => {
    const dest = path.join(root, task.path);
    await H.download(task.url, dest, { sha1: task.sha1, size: task.size, retries: 4 });
  }, {
    onProgress: ({ done: d, total }) => {
      done = d;
      report(onProgress, { stage: 'libraries', current: d, total, percent: 4 + Math.round((d / Math.max(total, 1)) * 26) });
    },
  });
  return tasks.length;
}

function extractNatives(versionId, libs) {
  const dir = P.ensureDir(P.nativesDir(getConfig().gameDir, versionId));
  // 现代版本的 JVM 参数会把 natives 拆到 java / jna / lwjgl / netty 子目录
  for (const sub of ['java', 'jna', 'lwjgl', 'netty']) P.ensureDir(path.join(dir, sub));
  const marker = path.join(dir, '.spruce-extracted');
  const natives = libs.filter((l) => M.allowed(l.rules)).map(nativeArtifact).filter(Boolean);
  if (fs.existsSync(marker) && fs.readdirSync(dir).length > 1) return false;
  const libRoot = P.librariesDir(getConfig().gameDir);
  const excludes = [];
  for (const lib of libs) {
    if (lib.extract && Array.isArray(lib.extract.exclude)) excludes.push(...lib.extract.exclude);
  }
  const shouldExclude = (name) => {
    const n = name.replace(/\\/g, '/');
    if (n.startsWith('META-INF/')) return true;
    return excludes.some((pat) => {
      if (pat.endsWith('/')) return n.startsWith(pat);
      return n === pat || n.startsWith(`${pat}/`);
    });
  };
  for (const nat of natives) {
    const jarPath = path.join(libRoot, nat.path);
    if (!fs.existsSync(jarPath)) continue;
    try {
      const zip = new AdmZip(jarPath);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const name = entry.entryName;
        if (shouldExclude(name)) continue;
        const out = path.join(dir, name);
        if (!out.startsWith(dir)) continue;
        P.ensureDir(path.dirname(out));
        fs.writeFileSync(out, entry.getData());
      }
    } catch (err) {
      // 某个 native 包损坏不应阻断整个安装
      report(null, { stage: 'natives', message: `解压失败 ${path.basename(jarPath)}: ${err.message}` });
    }
  }
  fs.writeFileSync(marker, String(Date.now()));
  return true;
}

async function downloadAssets(json, versionId, onProgress) {
  const ai = json.assetIndex;
  if (!ai || !ai.url) return { total: 0 };
  const assetsRoot = P.assetsDir(getConfig().gameDir);
  const indexFile = path.join(assetsRoot, 'indexes', `${ai.id}.json`);
  await H.download(ai.url, indexFile, { sha1: ai.sha1, size: ai.size });
  let index;
  try { index = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch { return { total: 0 }; }
  const objects = index.objects || {};
  const byHash = new Map();
  for (const obj of Object.values(objects)) {
    if (obj && obj.hash && !byHash.has(obj.hash)) byHash.set(obj.hash, obj);
  }
  const list = [...byHash.values()];
  const objectsRoot = path.join(assetsRoot, 'objects');
  await H.pool(list, 16, async (obj) => {
    const sub = obj.hash.slice(0, 2);
    const dest = path.join(objectsRoot, sub, obj.hash);
    await H.download(`${MC_RESOURCES}/${sub}/${obj.hash}`, dest, { sha1: obj.hash, size: obj.size, retries: 4 });
  }, {
    onProgress: ({ done, total }) => {
      report(onProgress, {
        stage: 'assets', current: done, total,
        percent: 30 + Math.round((done / Math.max(total, 1)) * 58),
      });
    },
  });

  // 老版本资源映射
  if (index.virtual) {
    const virt = P.ensureDir(path.join(assetsRoot, 'virtual', ai.id));
    for (const [name, obj] of Object.entries(objects)) {
      const src = path.join(objectsRoot, obj.hash.slice(0, 2), obj.hash);
      const dst = path.join(virt, name);
      P.ensureDir(path.dirname(dst));
      if (!fs.existsSync(dst)) {
        try { fs.copyFileSync(src, dst); } catch { /* ignore */ }
      }
    }
  }
  if (index.map_to_resources) {
    const res = P.ensureDir(path.join(getConfig().gameDir, 'resources'));
    for (const [name, obj] of Object.entries(objects)) {
      const src = path.join(objectsRoot, obj.hash.slice(0, 2), obj.hash);
      const dst = path.join(res, name);
      P.ensureDir(path.dirname(dst));
      if (!fs.existsSync(dst)) {
        try { fs.copyFileSync(src, dst); } catch { /* ignore */ }
      }
    }
  }
  return { total: list.length, index };
}

// 自定义实例名称校验：允许中文 / 空格 / - _ . 等，禁止路径分隔符、Windows 保留名与首尾点号
const INSTANCE_FORBIDDEN_RE = /[<>:"/\\|?*\u0000-\u001f]/;
const INSTANCE_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
function validateInstanceName(name) {
  const n = String(name == null ? '' : name).trim();
  if (!n) return { ok: false, error: '请输入版本名称' };
  if (n.length > 64) return { ok: false, error: '版本名称不能超过 64 个字符' };
  if (n === '.' || n === '..' || INSTANCE_FORBIDDEN_RE.test(n)) {
    return { ok: false, error: '版本名称不能包含 \\ / : * ? " < > | 等字符' };
  }
  if (/[. ]$/.test(n)) return { ok: false, error: '版本名称不能以空格或点号结尾' };
  if (INSTANCE_RESERVED_RE.test(n)) return { ok: false, error: '这个名称是系统保留名，请换一个' };
  return { ok: true, name: n };
}

async function installVersion(versionId, { onProgress, instanceId } = {}) {
  Cancel.check();
  const cfg = getConfig();
  const root = cfg.gameDir;
  const instId = String(instanceId == null ? '' : instanceId).trim() || versionId;
  const dirPath = P.versionDir(root, instId);
  const existed = fs.existsSync(dirPath);
  const dir = P.ensureDir(dirPath);
  try {
    report(onProgress, { stage: 'start', percent: 0, message: `准备安装 ${instId}` });
    // 每个实例独立成套文件：指定自定义名称时下载到自己的目录，不使用已有的安装版本
    const json = await M.getVersion(versionId, { saveAs: instId, baseVersion: versionId });
    Cancel.check();
    report(onProgress, { stage: 'meta', percent: 1, message: '已获取版本信息' });

    // 客户端 jar
    if (json.downloads && json.downloads.client) {
      const c = json.downloads.client;
      report(onProgress, { stage: 'client', percent: 2, current: 0, total: c.size || 1, message: '下载客户端' });
      await H.download(c.url, path.join(dir, `${instId}.jar`), {
        sha1: c.sha1, size: c.size, retries: 4,
        onProgress: (p) => report(onProgress, {
          stage: 'client', percent: 2 + Math.round((p.received / Math.max(p.total || c.size || 1, 1)) * 2),
          current: p.received, total: p.total || c.size,
        }),
      });
    }

    // 日志配置
    if (json.logging && json.logging.client && json.logging.client.file) {
      const lf = json.logging.client.file;
      const dest = path.join(root, 'assets', 'log_configs', lf.id);
      try {
        await H.download(lf.url, dest, { sha1: lf.sha1, size: lf.size });
        json._loggingFile = dest;
        M.saveVersionJson(instId, json);
      } catch (err) {
        if (Cancel.isCancelError(err) || Cancel.isCancelled()) throw Cancel.makeError();
        /* 日志配置失败不阻断 */
      }
    }

    Cancel.check();
    report(onProgress, { stage: 'libraries', percent: 4, message: '下载依赖库', current: 0, total: 1 });
    await downloadLibraries(json.libraries || [], onProgress);

    Cancel.check();
    report(onProgress, { stage: 'assets', percent: 30, message: '校验资源文件', current: 0, total: 1 });
    await downloadAssets(json, instId, onProgress);

    Cancel.check();
    report(onProgress, { stage: 'natives', percent: 90, message: '解压原生库' });
    extractNatives(instId, json.libraries || []);

    Cancel.check();
    applyVersionDefaults(instId);
    report(onProgress, { stage: 'done', percent: 100, message: `${instId} 安装完成` });
    return { id: instId, gameVersion: versionId, json };
  } catch (err) {
    // 新建目录安装失败 / 取消时清理残留，避免留下半成品版本
    if (!existed) {
      try { fs.rmSync(dirPath, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    throw err;
  }
}

// ---------------- 加载器 ----------------

function cmpVersion(a, b) {
  const pa = String(a).split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = String(b).split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return y - x;
    return String(y).localeCompare(String(x));
  }
  return 0;
}

// ---------------- LiteLoader ----------------

function mapLiteLoaderEntries(items) {
  const seen = new Map();
  for (const it of items) {
    const b = it && (it.build || it);
    if (!b || !b.version) continue;
    const entry = {
      version: b.version,
      full: b.file || `liteloader-${b.version}.jar`,
      file: b.file || `liteloader-${b.version}.jar`,
      md5: b.md5 || '',
      stable: (b.stream || it.type || 'RELEASE') === 'RELEASE',
      installer: false,
      liteloader: true,
      libs: Array.isArray(b.libraries) ? b.libraries : [],
      tweakClass: b.tweakClass || 'com.mumfrey.liteloader.launch.LiteLoaderTweaker',
    };
    const old = seen.get(entry.version);
    if (!old || (!old.stable && entry.stable)) seen.set(entry.version, entry);
  }
  return [...seen.values()].sort((a, b) => (Number(b.stable) - Number(a.stable)) || cmpVersion(a.version, b.version));
}

async function fetchLiteLoaderVersions(gameVersion) {
  let items = [];
  try {
    const data = await H.json(`${LITELOADER_LIST}?mcversion=${encodeURIComponent(gameVersion)}`, { retries: 1, timeout: 20000, errorContext: { action: '获取版本列表' } });
    if (Array.isArray(data)) items = data;
    else if (data && (data.build || data.version)) items = [data];
  } catch (err) {
    if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
  }
  let list = mapLiteLoaderEntries(items.filter((it) => !it || !it.mcversion || it.mcversion === gameVersion));
  if (list.length) return list;
  // BMCLAPI 不可用时回退官方 versions.json
  const all = await H.json(LITELOADER_VERSIONS, { retries: 1, timeout: 20000, errorContext: { action: '获取版本列表' } });
  const info = all && all.versions && all.versions[gameVersion];
  if (!info) return [];
  const raw = [];
  for (const group of ['artefacts', 'snapshots']) {
    const holder = info[group] && info[group]['com.mumfrey:liteloader'];
    if (!holder) continue;
    for (const [key, val] of Object.entries(holder)) {
      if (key === 'latest' || !val || typeof val !== 'object') continue;
      raw.push(val);
    }
    if (holder.latest) raw.push(holder.latest);
  }
  return mapLiteLoaderEntries(raw);
}

// ---------------- Cleanroom ----------------

async function fetchCleanroomVersions() {
  const out = [];
  const seen = new Set();
  try {
    const releases = await H.json(CLEANROOM_RELEASES, {
      retries: 1, timeout: 25000, errorContext: { action: '获取版本列表' }, headers: { Accept: 'application/vnd.github+json' },
    });
    if (Array.isArray(releases)) {
      for (const r of releases) {
        if (!r || r.draft || !r.tag_name) continue;
        const asset = (r.assets || []).find((a) => /-installer\.jar$/i.test(a.name || ''));
        if (!asset || seen.has(r.tag_name)) continue;
        seen.add(r.tag_name);
        out.push({
          version: r.tag_name,
          full: r.tag_name,
          stable: !/alpha|beta|rc|snapshot/i.test(r.tag_name),
          installer: true,
          cleanroom: true,
          url: asset.browser_download_url,
          size: Number(asset.size) || 0,
        });
      }
    }
  } catch (err) {
    if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
  }
  if (!out.length) {
    // GitHub API 受限时回退官方下载页
    const html = await H.text(CLEANROOM_DOWNLOAD_PAGE, { retries: 1, timeout: 25000, errorContext: { action: '获取版本列表' } });
    const found = [];
    for (const m of String(html).matchAll(/cleanroom-([0-9A-Za-z._-]+)-installer\.jar/g)) {
      const ver = m[1];
      if (seen.has(ver)) continue;
      seen.add(ver);
      found.push(ver);
    }
    for (const ver of found.reverse()) {
      out.push({
        version: ver,
        full: ver,
        stable: !/alpha|beta|rc|snapshot/i.test(ver),
        installer: true,
        cleanroom: true,
        url: `https://github.com/CleanroomMC/Cleanroom/releases/download/${ver}/cleanroom-${ver}-installer.jar`,
        size: 0,
      });
    }
  }
  return out;
}

async function fetchLoaderVersions(gameVersion, loader) {
  if (loader === 'horizon') {
    return require('./horizon').listVersions();
  }
  if (loader === 'fabric') {
    const data = await H.json(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(gameVersion)}`, { errorContext: { action: '获取版本列表' } });
    return data.map((it) => ({
      version: it.loader.version,
      stable: Boolean(it.loader.stable),
      installer: false,
    })).sort((a, b) => cmpVersion(a.version, b.version));
  }
  if (loader === 'quilt') {
    const data = await H.json(`https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(gameVersion)}`, { errorContext: { action: '获取版本列表' } });
    return data.map((it) => ({
      version: it.loader.version,
      stable: !String(it.loader.version).includes('beta'),
      installer: false,
    })).sort((a, b) => cmpVersion(a.version, b.version));
  }
  if (loader === 'forge') {
    const data = await H.json(FORGE_META, { errorContext: { action: '获取版本列表' } });
    const arr = (data[gameVersion] || []).slice();
    return arr.map((full) => ({
      version: full.replace(`${gameVersion}-`, ''),
      full,
      stable: true,
      installer: true,
      url: `https://maven.minecraftforge.net/net/minecraftforge/forge/${full}/forge-${full}-installer.jar`,
    })).sort((a, b) => cmpVersion(a.version, b.version));
  }
  if (loader === 'neoforge') {
    const data = await H.json(`${NEOFORGE_LIST}${encodeURIComponent(gameVersion)}`, { errorContext: { action: '获取版本列表', label: 'NeoForge' } });
    return (data || []).map((it) => ({
      version: it.version,
      full: it.version,
      stable: !String(it.version).includes('beta'),
      installer: true,
      url: `https://bmclapi2.bangbang93.com${it.installerPath}`,
    })).sort((a, b) => cmpVersion(a.version, b.version));
  }
  if (loader === 'optifine') {
    const data = await H.json(`${OPTIFINE_LIST}${encodeURIComponent(gameVersion)}`, { retries: 1, errorContext: { action: '获取版本列表' } });
    const list = Array.isArray(data) ? data : [];
    const mapped = list.map((it) => {
      const filename = String(it.filename || `OptiFine_${gameVersion}_${it.type}_${it.patch}.jar`);
      const preview = /^preview_/i.test(filename) || /^pre/i.test(String(it.patch || ''));
      let label = filename.replace(/^preview_/i, '').replace(/^OptiFine_/i, '').replace(/\.jar$/i, '');
      if (it.mcversion && label.startsWith(`${it.mcversion}_`)) label = label.slice(String(it.mcversion).length + 1);
      label = label.replace(/_/g, ' ').trim() || `${it.type} ${it.patch}`;
      return {
        version: label,
        full: filename,
        stable: !preview,
        installer: true,
        optifine: true,
        url: `${OPTIFINE_LIST}${encodeURIComponent(gameVersion)}/${encodeURIComponent(it.type)}/${encodeURIComponent(it.patch)}`,
      };
    });
    // 正式版优先（保留接口顺序：新版本在前），预览版排在后面
    const stable = mapped.filter((v) => v.stable);
    const preview = mapped.filter((v) => !v.stable);
    const seen = new Set();
    return [...stable, ...preview].filter((v) => {
      if (seen.has(v.version)) return false;
      seen.add(v.version);
      return true;
    });
  }
  if (loader === 'liteloader') {
    return fetchLiteLoaderVersions(gameVersion);
  }
  if (loader === 'cleanroom') {
    if (String(gameVersion) !== '1.12.2') return [];
    return fetchCleanroomVersions();
  }
  throw new Error(`不支持的加载器：${loader}`);
}

/** Forge / NeoForge 安装器下载候选：按当前下载源在官方 Maven 与 BMCLAPI 镜像之间排序回退 */
function loaderInstallerCandidates(loader, gameVersion, entry) {
  const out = [];
  const push = (u) => { if (u && !out.includes(u)) out.push(u); };
  if (loader === 'forge') {
    const full = (entry && entry.full) || `${gameVersion}-${entry && entry.version}`;
    const official = `https://maven.minecraftforge.net/net/minecraftforge/forge/${full}/forge-${full}-installer.jar`;
    for (const u of H.mirrorCandidates(official)) push(u);
  } else {
    const v = encodeURIComponent(entry && entry.version);
    const official = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${v}/neoforge-${v}-installer.jar`;
    for (const u of H.mirrorCandidates(official)) push(u);
  }
  if (entry && entry.url) push(entry.url);
  return out.length ? out : [entry.url];
}

/** 从 Forge / NeoForge 安装器 jar 里读取依赖库清单并先用当前下载源（含镜像）预下载到 libraries，减少安装器直连官方 Maven */
async function prefetchInstallerLibraries(jar, label) {
  let zip;
  try { zip = new AdmZip(jar); } catch { return 0; }
  const readJson = (name) => {
    try {
      const e = zip.getEntry(name);
      return e ? JSON.parse(zip.readAsText(e)) : null;
    } catch { return null; }
  };
  const libs = [];
  const profile = readJson('install_profile.json');
  if (profile && Array.isArray(profile.libraries)) libs.push(...profile.libraries);
  if (profile && profile.versionInfo && Array.isArray(profile.versionInfo.libraries)) libs.push(...profile.versionInfo.libraries);
  const versionJson = readJson('version.json');
  if (versionJson && Array.isArray(versionJson.libraries)) libs.push(...versionJson.libraries);
  if (!libs.length) return 0;
  const seen = new Set();
  const uniq = libs.filter((l) => {
    const k = l && (l.name || JSON.stringify(l));
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  try {
    return await downloadLibraries(uniq, null);
  } catch {
    // 预下载只是加速：个别文件失败时交给安装器自行继续下载
    return 0;
  }
}

function ensureLauncherProfiles(root) {
  const file = path.join(root, 'launcher_profiles.json');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify({
      profiles: {},
      settings: { enableSnapshots: false, keepLauncherOpen: false, showMenu: false },
      version: 3,
    }, null, 2));
  }
  const store = path.join(root, 'launcher_profiles_microsoft_store.json');
  if (!fs.existsSync(store)) {
    fs.writeFileSync(store, JSON.stringify({
      profiles: {}, settings: { useMinecraftStore: true }, version: 3,
    }, null, 2));
  }
}

async function getFabricProfile(gameVersion, loaderVersion) {
  return H.json(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(gameVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`, { errorContext: { action: '获取加载器配置' } });
}

async function getQuiltProfile(gameVersion, loaderVersion) {
  return H.json(`https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(gameVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`, { errorContext: { action: '获取加载器配置' } });
}

async function runInstaller(installerJar, gameDir, javaPath, onProgress, label, argsOverride, ctx) {
  return new Promise((resolve, reject) => {
    const info = ctx || {};
    P.ensureDir(gameDir);
    ensureLauncherProfiles(gameDir);
    const args = Array.isArray(argsOverride) && argsOverride.length
      ? argsOverride.slice()
      : ['-Djava.awt.headless=true', '-jar', installerJar, '--installClient', gameDir];
    const child = spawn(javaPath, args, { cwd: gameDir, windowsHide: true });
    let log = '';
    let last = '';
    const onData = (buf) => {
      const s = buf.toString();
      log += s;
      const lines = s.split(/\r?\n/).filter(Boolean);
      if (lines.length) {
        last = lines[lines.length - 1].slice(0, 180);
        report(onProgress, { stage: 'installer', percent: 55, message: last });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(cancelTimer);
      fn();
    };
    const cancelTimer = setInterval(() => {
      if (!Cancel.isCancelled()) return;
      try { child.kill(); } catch { /* ignore */ }
      finish(() => reject(Cancel.makeError()));
    }, 300);
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(() => reject(installerFailure(label, log, { ...info, timedOut: true }, null)));
    }, 10 * 60 * 1000);
    child.on('error', (err) => {
      finish(() => {
        if (err && (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'EPERM' || /spawn/i.test(String(err.message || '')))) {
          reject(installerSpawnFailure(label, err, info));
        } else reject(err);
      });
    });
    child.on('close', (code) => {
      finish(() => {
        if (Cancel.isCancelled()) reject(Cancel.makeError());
        else if (code === 0) resolve(log);
        else reject(installerFailure(label, log, info, code));
      });
    });
  });
}

async function runOptiFineInstaller(installerJar, gameDir, javaPath, onProgress, label = 'OptiFine', ctx) {
  return new Promise((resolve, reject) => {
    const info = ctx || {};
    P.ensureDir(gameDir);
    ensureLauncherProfiles(gameDir);
    // 官方安装器 jar + 无头运行器（调用 optifine.Installer.doInstall，避免弹出 Swing 界面）
    const runner = path.join(__dirname, 'optifine-headless.jar');
    if (!fs.existsSync(runner)) {
      reject(new Error('缺少 OptiFine 无头安装组件，请重新安装启动器'));
      return;
    }
    const args = ['-Djava.awt.headless=true', '-cp', `${installerJar}${path.delimiter}${runner}`, 'SpruceOptiFineInstaller', gameDir];
    const child = spawn(javaPath, args, { cwd: gameDir, windowsHide: true });
    let log = '';
    let last = '';
    const onData = (buf) => {
      const s = buf.toString();
      log += s;
      const lines = s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (lines.length) {
        last = lines[lines.length - 1].slice(0, 180);
        report(onProgress, { stage: 'installer', percent: 55, message: last });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(cancelTimer);
      fn();
    };
    const cancelTimer = setInterval(() => {
      if (!Cancel.isCancelled()) return;
      try { child.kill(); } catch { /* ignore */ }
      finish(() => reject(Cancel.makeError()));
    }, 300);
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(() => reject(installerFailure(label, log, { ...info, timedOut: true }, null)));
    }, 10 * 60 * 1000);
    child.on('error', (err) => {
      finish(() => {
        if (err && (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'EPERM' || /spawn/i.test(String(err.message || '')))) {
          reject(installerSpawnFailure(label, err, info));
        } else reject(err);
      });
    });
    child.on('close', (code) => {
      finish(() => {
        if (Cancel.isCancelled()) reject(Cancel.makeError());
        else if (code === 0) resolve(log);
        else reject(installerFailure(label, log, info, code));
      });
    });
  });
}

async function installLoader(gameVersion, loader, loaderVersion, { onProgress, javaPath } = {}) {
  Cancel.check();
  if (loader === 'horizon') {
    return require('./horizon').installVersion(loaderVersion, { onProgress });
  }
  const cfg = getConfig();
  const root = cfg.gameDir;
  if (!M.isInstalled(gameVersion)) {
    report(onProgress, { stage: 'vanilla', percent: 0, message: `先安装原版 ${gameVersion}` });
    await installVersion(gameVersion, { onProgress });
  }
  let vanilla = M.readVersionJson(gameVersion);
  if (vanilla && !M.isVanillaVersionJson(vanilla)) {
    // 原版目录 JSON 曾被 Fabric 等加载器覆盖：自动备份并重新拉取干净原版 JSON，避免污染加载器安装器
    report(onProgress, { stage: 'meta', percent: 1, message: `检测到原版 ${gameVersion} 配置被修改，正在修复` });
    vanilla = await M.repairVanillaJson(gameVersion);
  }
  let requiredJava = Legacy.effectiveJavaMajor(gameVersion, vanilla, 8);
  if (loader === 'cleanroom') requiredJava = CLEANROOM_JAVA;
  let java = javaPath ? await J.execVersion(javaPath) : null;
  if (java && loader === 'cleanroom' && Number(java.major) < 21) java = null;
  if (!java) java = await J.pick(requiredJava);
  if (!java && loader === 'cleanroom' && getConfig().autoDownloadJava !== false) {
    report(onProgress, { stage: 'java', percent: 3, message: `下载 Java ${CLEANROOM_JAVA} 运行时（Cleanroom 需要）` });
    try {
      const dl = await J.downloadJava(CLEANROOM_JAVA, {
        onProgress: (p) => report(onProgress, {
          stage: 'java',
          percent: 3 + Math.round(((p && p.received ? p.received / Math.max(p.total || p.received, 1) : 0) * 5)),
          message: p && p.phase === 'extract' ? '解压 Java 运行时' : `下载 Java ${CLEANROOM_JAVA} 运行时`,
        }),
      });
      java = await J.execVersion(dl.path) || dl;
    } catch (err) {
      if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
      throw new Error(`Cleanroom 需要 Java ${CLEANROOM_JAVA}，自动下载失败：${err.message}`);
    }
  }
  if (!java) throw new Error(loader === 'cleanroom' ? `Cleanroom 需要 Java ${CLEANROOM_JAVA}，请先在「设置 → Java 运行时」中下载` : `未找到 Java ${requiredJava}，请先在「设置 → Java 运行时」中下载`);

  if (loader === 'fabric' || loader === 'quilt') {
    Cancel.check();
    report(onProgress, { stage: 'loader', percent: 10, message: `获取 ${loader} 配置` });
    const profile = loader === 'fabric'
      ? await getFabricProfile(gameVersion, loaderVersion)
      : await getQuiltProfile(gameVersion, loaderVersion);
    const id = profile.id;
    M.saveVersionJson(id, profile);
    Cancel.check();
    report(onProgress, { stage: 'libraries', percent: 20, message: '下载加载器依赖' });
    await downloadLibraries(profile.libraries || [], onProgress);
    Cancel.check();
    extractNatives(id, [...(vanilla.libraries || []), ...(profile.libraries || [])]);
    Cancel.check();
    applyVersionDefaults(id);
    // 整齐命名：fabric-loader-0.20.1-1.21.11 → 1.21.11-Fabric 0.20.1（Quilt 同理）
    const prettyId = M.renameVersion(id, M.prettyLoaderVersionId(loader, gameVersion, loaderVersion));
    report(onProgress, { stage: 'done', percent: 100, message: `${loader} ${loaderVersion} 安装完成` });
    return { id: prettyId || id, loader, loaderVersion, gameVersion };
  }

  if (loader === 'forge' || loader === 'neoforge') {
    Cancel.check();
    const versions = await fetchLoaderVersions(gameVersion, loader);
    const entry = versions.find((v) => v.version === loaderVersion) || versions[0];
    if (!entry) throw new Error(`没有找到 ${loader} 适用于 ${gameVersion} 的版本`);
    report(onProgress, { stage: 'loader', percent: 5, message: `下载 ${loader} ${entry.version} 安装器` });
    const installerDir = P.ensureDir(path.join(P.dataRoot(), 'installers'));
    const jar = path.join(installerDir, `${loader}-${entry.version}-installer.jar`);
    // Forge / NeoForge 安装器文件：按下载源优先级在官方 Maven 与 BMCLAPI 镜像之间回退
    await H.download(entry.url, jar, {
      timeout: 900000,
      candidates: loaderInstallerCandidates(loader, gameVersion, entry),
      errorContext: { action: '下载安装器', label: loader },
      onProgress: (p) => report(onProgress, {
        stage: 'loader', percent: 5 + Math.round(((p && p.received ? p.received : 0) / Math.max((p && p.total) || 1, 1)) * 20),
        message: '下载加载器安装器',
      }),
    });
    Cancel.check();
    // 先按当前下载源把安装器用到的依赖库预下载到 libraries（Forge / NeoForge 走 BMCLAPI 镜像加速）
    report(onProgress, { stage: 'loader', percent: 27, message: `从镜像预下载 ${label === 'forge' ? 'Forge' : 'NeoForge'} 依赖库` });
    try { await prefetchInstallerLibraries(jar, loader); } catch { /* 预下载失败不阻断 */ }
    Cancel.check();
    const before = new Set(M.listInstalled().map((v) => v.id));
    report(onProgress, { stage: 'installer', percent: 30, message: '运行安装器（可能需要几分钟）' });
    // NeoForge 安装器支持 --mirror：非官方下载源时让安装器自身也走 BMCLAPI 镜像
    const useMirror = String((getConfig() || {}).downloadSource || 'official') !== 'official';
    const args = loader === 'neoforge' && useMirror
      ? ['-Djava.awt.headless=true', '-jar', jar, '--installClient', root, '--mirror', `${H.BMCLAPI}/maven`]
      : undefined;
    await runInstaller(jar, root, java.path, onProgress, loader, args, { gameVersion, loader });
    Cancel.check();
    // 找到安装器新建的版本
    const after = M.listInstalled();
    let installed = after.find((v) => !before.has(v.id) && v.id.toLowerCase().includes(loader));
    if (!installed) {
      installed = after.find((v) => v.id.toLowerCase().includes(loader) && v.gameVersion === gameVersion);
    }
    if (!installed) throw new Error('安装器执行完成，但没有找到新版本，请查看日志');
    // 校验依赖与原生库
    report(onProgress, { stage: 'verify', percent: 92, message: '校验依赖库' });
    try {
      const merged = M.resolveMerged(installed.id);
      await downloadLibraries(merged.libraries || [], null);
      extractNatives(installed.id, merged.libraries || []);
    } catch { /* 不阻断 */ }
    applyVersionDefaults(installed.id);
    // 整齐命名：neoforge-26.1.2.130 → 26.1.2-NeoForge_26.1.2.130；forge-47.4.22 → 1.20.1-Forge_47.4.22
    const prettyId = M.renameVersion(installed.id, M.prettyLoaderVersionId(loader, gameVersion, entry.version));
    report(onProgress, { stage: 'done', percent: 100, message: `${loader} ${entry.version} 安装完成` });
    return { id: prettyId || installed.id, loader, loaderVersion: entry.version, gameVersion };
  }

  if (loader === 'optifine') {
    Cancel.check();
    const versions = await fetchLoaderVersions(gameVersion, 'optifine');
    const entry = versions.find((v) => v.version === loaderVersion)
      || versions.find((v) => v.full === loaderVersion)
      || versions[0];
    if (!entry) throw new Error(`没有找到 OptiFine 适用于 ${gameVersion} 的版本`);
    report(onProgress, { stage: 'loader', percent: 5, message: `下载 OptiFine ${entry.version} 安装包` });
    const installerDir = P.ensureDir(path.join(P.dataRoot(), 'installers'));
    const jar = path.join(installerDir, entry.full || `OptiFine_${gameVersion}_${String(entry.version).replace(/\s+/g, '_')}.jar`);
    await H.download(entry.url, jar, {
      timeout: 900000,
      errorContext: { action: '下载安装包', label: 'OptiFine' },
      onProgress: (p) => report(onProgress, {
        stage: 'loader', percent: 5 + Math.round(((p && p.received ? p.received : 0) / Math.max((p && p.total) || 1, 1)) * 20),
        message: '下载 OptiFine 安装包',
      }),
    });
    Cancel.check();
    const before = new Set(M.listInstalled().map((v) => v.id));
    report(onProgress, { stage: 'installer', percent: 30, message: '运行 OptiFine 安装器（为原版客户端打补丁，可能需要几十秒）' });
    await runOptiFineInstaller(jar, root, java.path, onProgress, 'OptiFine', { gameVersion, loader: 'optifine' });
    Cancel.check();
    const after = M.listInstalled();
    let installed = after.find((v) => !before.has(v.id) && /optifine/i.test(v.id) && v.gameVersion === gameVersion)
      || after.find((v) => !before.has(v.id) && /optifine/i.test(v.id))
      || after.find((v) => /optifine/i.test(v.id) && v.gameVersion === gameVersion);
    if (!installed) throw new Error('OptiFine 安装器执行完成，但没有找到新版本，请查看日志');
    report(onProgress, { stage: 'verify', percent: 92, message: '校验依赖库' });
    try {
      const merged = M.resolveMerged(installed.id);
      await downloadLibraries(merged.libraries || [], null);
      extractNatives(installed.id, merged.libraries || []);
    } catch { /* 不阻断 */ }
    applyVersionDefaults(installed.id);
    // 整齐命名：保留 OptiFine 版本号（HD_U_xxx），统一成 {游戏版本}-OptiFine_{版本}
    const om = /OptiFine_([A-Za-z0-9_]+)/i.exec(installed.id);
    const edition = om ? om[1] : String(entry.version || '').replace(/\s+/g, '_');
    const prettyId = M.renameVersion(installed.id, M.prettyLoaderVersionId('optifine', gameVersion, edition));
    report(onProgress, { stage: 'done', percent: 100, message: `OptiFine ${entry.version} 安装完成` });
    return { id: prettyId || installed.id, loader, loaderVersion: entry.version, gameVersion };
  }

  if (loader === 'liteloader') {
    Cancel.check();
    const versions = await fetchLiteLoaderVersions(gameVersion);
    const entry = versions.find((v) => v.version === loaderVersion)
      || versions.find((v) => v.full === loaderVersion)
      || versions[0];
    if (!entry) throw new Error(`没有找到 LiteLoader 适用于 ${gameVersion} 的版本`);
    const libRoot = P.librariesDir(root);
    const relPath = `com/mumfrey/liteloader/${entry.version}/${entry.file}`;
    const dest = path.join(libRoot, relPath);
    report(onProgress, { stage: 'loader', percent: 8, message: `下载 LiteLoader ${entry.version}` });
    const dirKey = entry.stable ? gameVersion : entry.version;
    const encodedFile = encodeURIComponent(entry.file);
    const candidates = [
      `https://bmclapi2.bangbang93.com/maven/com/mumfrey/liteloader/${encodeURIComponent(dirKey)}/${encodedFile}`,
      `https://bmclapi2.bangbang93.com/maven/com/mumfrey/liteloader/${encodeURIComponent(entry.version)}/${encodedFile}`,
      `https://dl.liteloader.com/versions/${encodedFile}`,
      `https://repo.mumfrey.com/content/repositories/snapshots/com/mumfrey/liteloader/${encodeURIComponent(entry.version)}/${encodedFile}`,
    ];
    let used = '';
    const errors = [];
    for (const url of candidates) {
      Cancel.check();
      try {
        await H.download(url, dest, {
          md5: entry.md5 || undefined, retries: 1,
          onProgress: (p) => report(onProgress, {
            stage: 'loader', percent: 8 + Math.round((p.received / Math.max(p.total || p.received || 1, 1)) * 17),
            message: `下载 LiteLoader ${entry.version}`,
          }),
        });
        used = url;
        break;
      } catch (err) {
        if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
        errors.push(`${url.slice(8, 78)} → ${String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 160)}`);
      }
    }
    if (!used) throw new Error(`下载 LiteLoader 核心失败：${errors.length ? errors.join('；') : '没有可用下载源'}`);

    Cancel.check();
    report(onProgress, { stage: 'libraries', percent: 30, message: '下载 LiteLoader 依赖库' });
    const deps = Array.isArray(entry.libs) && entry.libs.length ? entry.libs : [
      { name: 'net.minecraft:launchwrapper:1.12' },
      { name: 'org.ow2.asm:asm-all:5.0.3' },
    ];
    for (const lib of deps) {
      Cancel.check();
      const mp = mavenPath(lib.name);
      if (!mp) continue;
      const target = path.join(libRoot, mp.path);
      if (fs.existsSync(target)) continue;
      const base = String(lib.url || 'https://libraries.minecraft.net/').replace(/\/?$/, '/');
      await H.download(`${base}${mp.path}`, target, { retries: 3 });
    }

    Cancel.check();
    const id = M.prettyLoaderVersionId('liteloader', gameVersion, entry.version) || `${gameVersion}-LiteLoader_${entry.version}`;
    const baseJson = M.readVersionJson(gameVersion) || {};
    const tweak = entry.tweakClass || 'com.mumfrey.liteloader.launch.LiteLoaderTweaker';
    const json = {
      id,
      inheritsFrom: gameVersion,
      type: 'release',
      mainClass: 'net.minecraft.launchwrapper.Launch',
      libraries: [
        { name: `com.mumfrey:liteloader:${entry.version}`, downloads: { artifact: { path: relPath, url: used } } },
        ...deps.map((l) => (l.url ? { name: l.name, url: l.url } : { name: l.name })),
      ],
    };
    if (baseJson.minecraftArguments) {
      json.minecraftArguments = `${baseJson.minecraftArguments} --tweakClass ${tweak}`;
    } else if (baseJson.arguments && Array.isArray(baseJson.arguments.game)) {
      // 现代版本 JSON：mergeVersions 会拼接父 arguments；这里只追加 tweak 参数
      json.arguments = { game: ['--tweakClass', tweak] };
    } else {
      json.minecraftArguments = `--username \${auth_player_name} --version \${version_name} --gameDir \${game_directory} --assetsDir \${assets_root} --assetIndex \${assets_index_name} --uuid \${auth_uuid} --accessToken \${auth_access_token} --userType \${user_type} --versionType \${version_type} --tweakClass ${tweak}`;
    }
    if (baseJson.assetIndex) json.assetIndex = baseJson.assetIndex;
    if (baseJson.assets) json.assets = baseJson.assets;
    M.saveVersionJson(id, json);
    Cancel.check();
    const merged = M.resolveMerged(id);
    await downloadLibraries(merged.libraries || [], onProgress);
    Cancel.check();
    extractNatives(id, merged.libraries || []);
    applyVersionDefaults(id);
    report(onProgress, { stage: 'done', percent: 100, message: `LiteLoader ${entry.version} 安装完成` });
    return { id, loader, loaderVersion: entry.version, gameVersion };
  }

  if (loader === 'cleanroom') {
    Cancel.check();
    if (String(gameVersion) !== '1.12.2') throw new Error('Cleanroom 仅支持 Minecraft 1.12.2');
    const versions = await fetchCleanroomVersions();
    const entry = versions.find((v) => v.version === loaderVersion)
      || versions.find((v) => v.full === loaderVersion)
      || versions[0];
    if (!entry) throw new Error('没有找到可用的 Cleanroom 版本，请检查网络后重试');
    report(onProgress, { stage: 'loader', percent: 10, message: `下载 Cleanroom ${entry.version} 安装器` });
    const installerDir = P.ensureDir(path.join(P.dataRoot(), 'installers'));
    const jar = path.join(installerDir, `cleanroom-${entry.version}-installer.jar`);
    await H.download(entry.url, jar, {
      size: entry.size || undefined,
      retries: 3,
      timeout: 900000,
      errorContext: { action: '下载安装器', label: 'Cleanroom' },
      onProgress: (p) => report(onProgress, {
        stage: 'loader',
        percent: 10 + Math.round(((p && p.received ? p.received / Math.max(p.total || p.received, 1) : 0) * 18)),
        message: `下载 Cleanroom ${entry.version} 安装器`,
      }),
    });
    Cancel.check();
    const before = new Set(M.listInstalled().map((v) => v.id));
    report(onProgress, { stage: 'installer', percent: 30, message: '运行 Cleanroom 安装器（Java 25，可能需要几分钟）' });
    // Cleanroom 0.7+ 安装器使用子命令模式：client -d <游戏目录> --version <版本>，无头运行
    await runInstaller(jar, root, java.path, onProgress, 'Cleanroom', [
      '-Djava.awt.headless=true', '-jar', jar, 'client',
      '-d', root, '--version', String(entry.version),
      '--no-gui', '-y', '--java', java.path, '--no-provision-java',
    ], { gameVersion, loader: 'cleanroom' });
    Cancel.check();
    const after = M.listInstalled();
    let installed = after.find((v) => !before.has(v.id) && (v.loader === 'cleanroom' || /cleanroom/i.test(v.id)))
      || after.find((v) => (v.loader === 'cleanroom' || /cleanroom/i.test(v.id)) && v.gameVersion === gameVersion)
      || after.find((v) => (v.loader === 'cleanroom' || /cleanroom/i.test(v.id)) && String(v.id).toLowerCase().includes(String(entry.version).toLowerCase()));
    if (!installed) throw new Error('Cleanroom 安装器执行完成，但没有找到新版本，请查看日志');
    // 安装器只写入版本 JSON（并下载依赖库）：按 JSON 内的 downloads.client 补齐版本目录下的客户端 jar，
    // 这样版本才能被识别为已安装并正常启动。
    let vjson = M.readVersionJson(installed.id) || {};
    const cdownload = vjson.downloads && vjson.downloads.client;
    if (cdownload && cdownload.url) {
      const clientJar = path.join(P.versionDir(root, installed.id), `${installed.id}.jar`);
      if (!fs.existsSync(clientJar)) {
        report(onProgress, { stage: 'verify', percent: 86, message: '下载客户端文件' });
        await H.download(cdownload.url, clientJar, {
          sha1: cdownload.sha1, size: cdownload.size, retries: 4,
          onProgress: (p) => report(onProgress, {
            stage: 'verify', percent: 86 + Math.round(((p && p.received ? p.received : 0) / Math.max((p && p.total) || cdownload.size || 1, 1)) * 6),
            message: '下载客户端文件',
          }),
        });
      }
    }
    // Cleanroom 需要高版本 Java：确保 javaVersion 写入 JSON，启动时自动选择 Java 25 运行时
    try {
      vjson = M.readVersionJson(installed.id) || vjson;
      if (vjson && (!vjson.javaVersion || !Number(vjson.javaVersion.majorVersion) || Number(vjson.javaVersion.majorVersion) < 21)) {
        vjson.javaVersion = { component: 'java-runtime-delta', majorVersion: CLEANROOM_JAVA };
        M.saveVersionJson(installed.id, vjson);
      }
    } catch { /* ignore */ }
    report(onProgress, { stage: 'verify', percent: 92, message: '校验依赖库' });
    try {
      const merged = M.resolveMerged(installed.id);
      await downloadLibraries(merged.libraries || [], null);
      extractNatives(installed.id, merged.libraries || []);
    } catch { /* 不阻断 */ }
    applyVersionDefaults(installed.id);
    // 整齐命名：cleanroom-0.7.0 → 1.12.2-Cleanroom_0.7.0
    const cm = /cleanroom[-_](.+)$/i.exec(installed.id);
    const prettyId = M.renameVersion(installed.id, M.prettyLoaderVersionId('cleanroom', gameVersion, cm ? cm[1] : entry.version));
    report(onProgress, { stage: 'done', percent: 100, message: `Cleanroom ${entry.version} 安装完成` });
    return { id: prettyId || installed.id, loader, loaderVersion: entry.version, gameVersion };
  }

  throw new Error(`不支持的加载器：${loader}`);
}

async function verifyVersion(versionId) {
  const json = M.resolveMerged(versionId);
  const dir = P.versionDir(getConfig().gameDir, versionId);
  const missing = [];
  if (json.downloads && json.downloads.client && !fs.existsSync(path.join(dir, `${versionId}.jar`))) {
    const jarVersion = json.jar || versionId;
    if (!fs.existsSync(path.join(P.versionDir(getConfig().gameDir, jarVersion), `${jarVersion}.jar`))) {
      missing.push('client.jar');
    }
  }
  const libRoot = P.librariesDir(getConfig().gameDir);
  for (const lib of json.libraries || []) {
    if (!M.allowed(lib.rules)) continue;
    const p = libraryPathForClasspath(lib);
    if (p && !fs.existsSync(path.join(libRoot, p))) missing.push(p);
  }
  return { ok: missing.length === 0, missing };
}

module.exports = {
  installVersion, installLoader, fetchLoaderVersions, verifyVersion,
  downloadLibraries, extractNatives, downloadAssets, libraryArtifact, nativeArtifact,
  libraryPathForClasspath, mavenPath, cmpVersion, mapLiteLoaderEntries, validateInstanceName,
};
