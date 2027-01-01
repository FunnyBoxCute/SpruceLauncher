'use strict';

const fs = require('fs');
const path = require('path');
const P = require('./paths');
const Legacy = require('./legacy');
const H = require('./http');
const { getConfig } = require('./store');

const MANIFEST_URL = 'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json';
const manifestCacheFile = () => path.join(P.cacheDir(), 'version_manifest_v2.json');
const manifestTimeFile = () => path.join(P.cacheDir(), 'version_manifest_v2.time');

let memManifest = null;
let memTime = 0;

// 仅读取本地清单缓存（不联网、不校验新鲜度），供启动首屏快速扫描已安装版本使用
function getCachedManifest() {
  if (memManifest) return memManifest;
  try {
    const file = manifestCacheFile();
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* ignore */ }
  return null;
}

async function getManifest({ force = false } = {}) {
  if (!force && memManifest && Date.now() - memTime < 5 * 60 * 1000) return memManifest;
  const file = manifestCacheFile();
  try {
    if (!force && fs.existsSync(file)) {
      const age = Date.now() - fs.statSync(file).mtimeMs;
      if (age < 5 * 60 * 1000) {
        memManifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        memTime = Date.now();
        return memManifest;
      }
    }
  } catch { /* ignore */ }
  try {
    const data = await H.json(MANIFEST_URL);
    P.ensureDir(P.cacheDir());
    fs.writeFileSync(file, JSON.stringify(data));
    try { fs.writeFileSync(manifestTimeFile(), String(Date.now())); } catch { /* ignore */ }
    memManifest = data;
    memTime = Date.now();
    return data;
  } catch (err) {
    if (fs.existsSync(file)) {
      memManifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      memTime = Date.now();
      return memManifest;
    }
    throw err;
  }
}

function versionDir(versionId) {
  return P.versionDir(getConfig().gameDir, versionId);
}

function versionJsonFile(versionId) {
  return path.join(versionDir(versionId), `${versionId}.json`);
}

function readVersionJson(versionId) {
  const file = versionJsonFile(versionId);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function saveVersionJson(versionId, data) {
  const dir = P.ensureDir(versionDir(versionId));
  fs.writeFileSync(path.join(dir, `${versionId}.json`), JSON.stringify(data, null, 2));
  return path.join(dir, `${versionId}.json`);
}

/** 判断 JSON 是否为干净的原版配置（非 Fabric / Forge / NeoForge / Quilt 等加载器改写过的档案） */
function isVanillaVersionJson(json) {
  if (!json || typeof json !== 'object') return false;
  if (json.inheritsFrom) return false;
  const main = String(json.mainClass || '').toLowerCase();
  if (/fabric|knot|quilt|neoforge|minecraftforge|launchwrapper|liteloader|optifine|cleanroom/.test(main)
      && !/net\.minecraft\.client\.main\.main$/.test(main)) return false;
  if (!main) return false;
  return !(json.libraries || []).some((l) => {
    const n = String((l && l.name) || '').toLowerCase();
    return /^net\.fabricmc:(fabric-loader|intermediary|sponge-mixin)/.test(n)
      || /^org\.quiltmc:/.test(n)
      || /^net\.neoforged:/.test(n)
      || /^net\.minecraftforge:forge/.test(n);
  });
}

function backupCorruptedJson(versionId) {
  try {
    const f = versionJsonFile(versionId);
    if (fs.existsSync(f)) fs.copyFileSync(f, `${f}.corrupted-bak`);
  } catch { /* ignore */ }
}

async function getVersion(versionId, { force = false, saveAs = '', baseVersion = '' } = {}) {
  const target = saveAs || versionId;
  const cached = readVersionJson(target);
  if (cached && !force) {
    // 缓存必须确实是原版配置（有的工具/安装器会把 Fabric 等写进原版目录导致缓存污染）
    if (isVanillaVersionJson(cached)) return cached;
    backupCorruptedJson(target);
  }
  const manifest = await getManifest();
  const entry = manifest.versions.find((v) => v.id === versionId);
  if (!entry) throw new Error(`找不到版本 ${versionId}`);
  const data = await H.json(entry.url);
  data._manifestUrl = entry.url;
  data._releaseTime = entry.releaseTime;
  data._type = entry.type;
  // 自定义命名的实例：保留原版清单，仅在档案里记录来源游戏版本，供存档分组 / 模组筛选 / 升级识别
  if (baseVersion && target !== baseVersion) data._spruceBaseVersion = baseVersion;
  saveVersionJson(target, data);
  return data;
}

/** 修复已被模组加载器覆盖的原版版本 JSON（备份原文件后从官方清单重新拉取），离线时退回本地缓存副本 */
async function repairVanillaJson(versionId) {
  try {
    return await getVersion(versionId, { force: true });
  } catch (err) {
    const manifest = getCachedManifest();
    const entry = manifest && (manifest.versions || []).find((v) => v.id === versionId);
    if (entry && entry.url) {
      const data = await H.json(entry.url);
      saveVersionJson(versionId, data);
      return data;
    }
    throw err;
  }
}

function osName() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'osx';
  return 'linux';
}

function ruleMatches(rule, features = {}) {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== osName()) return false;
    if (rule.os.arch) {
      const arch = process.arch === 'x64' ? 'x86_64' : process.arch === 'ia32' ? 'x86' : process.arch;
      if (rule.os.arch !== arch && rule.os.arch !== process.arch) return false;
    }
    if (rule.os.version) {
      try {
        if (!new RegExp(rule.os.version).test(process.getSystemVersion())) return false;
      } catch { /* ignore */ }
    }
  }
  if (rule.features) {
    for (const [k, v] of Object.entries(rule.features)) {
      if (Boolean(features[k]) !== Boolean(v)) return false;
    }
  }
  return true;
}

function allowed(rules, features = {}) {
  if (!rules || !rules.length) return true;
  let result = false;
  for (const rule of rules) {
    if (ruleMatches(rule, features)) result = rule.action === 'allow';
  }
  return result;
}

/** Maven 库坐标去重键（忽略版本号，保留可选 classifier） */
function mavenLibKey(name) {
  const s = String(name || '').split('@')[0];
  const parts = s.split(':');
  if (parts.length < 2) return s.toLowerCase();
  return `${parts[0].toLowerCase()}:${parts[1].toLowerCase()}${parts[3] ? ':' + parts[3].toLowerCase() : ''}`;
}

/** 清除跨加载器混入的库（如 NeoForge/Forge/原版 继承链里混入 fabric-loader、sponge-mixin 等） */
function sanitizeLibrariesForLoader(libraries, loader) {
  const ldr = loader || 'vanilla';
  return (libraries || []).filter((lib) => {
    const n = String((lib && lib.name) || '').toLowerCase();
    if (ldr !== 'fabric' && ldr !== 'quilt') {
      if (/^net\.fabricmc:(fabric-loader|intermediary)/.test(n)) return false;
      // 注意：NeoForge 官方 JSON 自身就依赖 net.fabricmc:sponge-mixin，不能删；
      // 父版本混入的旧版 sponge-mixin 已由 mergeVersions 按坐标去重并让子版本覆盖。
      if (ldr === 'vanilla' && /^net\.fabricmc:sponge-mixin/.test(n)) return false;
    }
    if (ldr !== 'quilt' && /^org\.quiltmc:(quilt-loader|hashed|mappings)/.test(n)) return false;
    if ((ldr === 'vanilla' || ldr === 'fabric' || ldr === 'quilt') && /^net\.neoforged:/.test(n)) return false;
    if ((ldr === 'vanilla' || ldr === 'fabric' || ldr === 'quilt') && /^net\.minecraftforge:forge:/.test(n)) return false;
    return true;
  });
}

function mergeVersions(parent, child) {
  const out = { ...parent, ...child };
  // 按 Maven group:artifact(:classifier) 去重：子版本覆盖父版本（避免 sponge-mixin 0.17.3 与 0.17.4 同时进类路径）
  const libMap = new Map();
  for (const lib of parent.libraries || []) {
    const k = mavenLibKey(lib && lib.name);
    if (!libMap.has(k)) libMap.set(k, lib);
  }
  for (const lib of child.libraries || []) libMap.set(mavenLibKey(lib && lib.name), lib);
  out.libraries = [...libMap.values()];
  const pa = parent.arguments || {};
  const ca = child.arguments || {};
  if (parent.arguments || child.arguments) {
    out.arguments = {
      jvm: [...(pa.jvm || []), ...(ca.jvm || [])],
      game: [...(pa.game || []), ...(ca.game || [])],
    };
  }
  if (!child.minecraftArguments && parent.minecraftArguments) out.minecraftArguments = parent.minecraftArguments;
  if (!child.assetIndex && parent.assetIndex) out.assetIndex = parent.assetIndex;
  if (!child.assets && parent.assets) out.assets = parent.assets;
  if (!child.downloads && parent.downloads) out.downloads = parent.downloads;
  if (!child.javaVersion && parent.javaVersion) out.javaVersion = parent.javaVersion;
  if (!child.jar && parent.jar) out.jar = parent.jar;
  out.id = child.id;
  out.inheritsFrom = child.inheritsFrom;
  return out;
}

function resolveChain(versionId) {
  const rootJson = readVersionJson(versionId);
  if (!rootJson) throw new Error(`版本 ${versionId} 未安装或文件损坏`);
  const rootLoader = detectLoader(rootJson, versionId);
  const chain = [{ id: versionId, json: rootJson }];
  let id = rootJson.inheritsFrom;
  for (let i = 0; i < 12 && id; i += 1) {
    const json = readVersionJson(id);
    if (!json) break;
    const parentLoader = detectLoader(json, id);
    // 保护：当前版本不是原版，而父版本却是另一种模组加载器（如父目录被 Fabric 污染）时跳过该父版本
    if (rootLoader !== 'vanilla' && parentLoader !== 'vanilla' && parentLoader !== rootLoader
        && !(rootLoader === 'forge' && parentLoader === 'cleanroom')) {
      id = json.inheritsFrom || '';
      continue;
    }
    chain.unshift({ id, json });
    id = json.inheritsFrom;
  }
  return chain;
}

function resolveMerged(versionId) {
  const chain = resolveChain(versionId);
  const rootLoader = detectLoader(chain[chain.length - 1].json, versionId);
  let merged = chain[0].json;
  for (let i = 1; i < chain.length; i += 1) merged = mergeVersions(merged, chain[i].json);
  merged.libraries = sanitizeLibrariesForLoader(merged.libraries, rootLoader);
  merged.id = versionId;
  merged._chain = chain.map((c) => c.id);
  return merged;
}

function detectLoader(json, id) {
  const main = String(json.mainClass || '').toLowerCase();
  const low = String(id || '').toLowerCase();
  if (json && json.horizon) return 'horizon';
  if (/^rust[-_ ]|^horizon|rust版mc/i.test(low)) return 'horizon';
  if (/^bedrock(?:pre)?(?:[-_ ]|$)/i.test(low)) return 'bedrock';
  if (low.includes('neoforge') || main.includes('neoforge')) return 'neoforge';
  if (low.includes('cleanroom') || main.includes('cleanroom')) return 'cleanroom';
  if (low.includes('quilt') || main.includes('quilt')) return 'quilt';
  if (low.includes('fabric') || main.includes('fabric')) return 'fabric';
  if (low.includes('forge') || main.includes('forge')) return 'forge';
  if (low.includes('liteloader') || main.includes('liteloader')) return 'liteloader';
  if (low.includes('optifine') || main.includes('optifine')) return 'optifine';
  // 合并导出的 json（如 NeoForge 21.x 与 Forge 共用 BootstrapLauncher）从库坐标进一步识别
  const libs = (json.libraries || []).map((l) => String((l && l.name) || '').toLowerCase());
  if (libs.some((n) => n.startsWith('net.neoforged:'))) return 'neoforge';
  if (libs.some((n) => n.startsWith('com.cleanroommc:'))) return 'cleanroom';
  if (libs.some((n) => n.startsWith('org.quiltmc:quilt-loader'))) return 'quilt';
  if (libs.some((n) => n.startsWith('net.fabricmc:fabric-loader'))) return 'fabric';
  if (libs.some((n) => n.startsWith('net.minecraftforge:forge:'))) return 'forge';
  if (libs.some((n) => n.startsWith('com.mumfrey:liteloader'))) return 'liteloader';
  if (libs.some((n) => n.startsWith('optifine:'))) return 'optifine';
  return 'vanilla';
}

/** 各加载器的显示名（版本命名统一为「{加载器}-{游戏版本号}」，如 Fabric-26.4.1、NeoForge-26.1.2） */
const LOADER_LABELS = {
  fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge',
  optifine: 'OptiFine', liteloader: 'LiteLoader', cleanroom: 'Cleanroom', horizon: 'Horizon',
};

function loaderLabel(loader) {
  return LOADER_LABELS[loader] || '';
}

/** 版本目录整齐命名：所有加载器统一为「{加载器}-{游戏版本号}」 */
function prettyLoaderVersionId(loader, gameVersion, loaderVersion) {
  const gv = String(gameVersion || '').trim().replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '');
  const label = LOADER_LABELS[loader];
  if (!label || !gv) return '';
  return `${label}-${gv}`;
}

/** 判断版本 ID 是否已经是「加载器-游戏版本号」形式（含重名序号 " (2)"） */
function isPrettyLoaderId(loader, gameVersion, id) {
  const base = prettyLoaderVersionId(loader, gameVersion, '');
  if (!base) return false;
  const s = String(id || '');
  if (s === base) return true;
  if (!s.startsWith(base + ' (')) return false;
  return /^\(\d+\)$/.test(s.slice(base.length + 2));
}

/** 是否是旧版「加载器命名」（1.21.11-Fabric 0.19.3 / fabric-loader-... / neoforge-... / Rust-日期 等）；自建名 / 原版 / 整合包名不动 */
function isLegacyLoaderName(loader, id) {
  const s = String(id || '');
  const tail = (word) => new RegExp('[-_ ]' + word + '(?:[-_ .]|$)', 'i').test(s);
  if (loader === 'fabric') return /^fabric-loader[-_]/i.test(s) || tail('Fabric');
  if (loader === 'quilt') return /^quilt-loader[-_]/i.test(s) || tail('Quilt');
  if (loader === 'forge') return /^forge[-_ ]/i.test(s) || tail('Forge');
  if (loader === 'neoforge') return /^neoforge[-_ ]/i.test(s) || tail('NeoForge');
  if (loader === 'optifine') return /^optifine[-_ ]/i.test(s) || tail('OptiFine');
  if (loader === 'liteloader') return /^liteloader[-_ ]/i.test(s) || tail('LiteLoader');
  if (loader === 'cleanroom') return /^cleanroom[-_ ]/i.test(s) || tail('Cleanroom');
  if (loader === 'horizon') return /^Rust[-_ ]/i.test(s) || /^Rust版MC[ _]/i.test(s) || /^Horizon[-_ ]\d{4}-\d{1,2}-\d{1,2}$/i.test(s);
  return false;
}

/** 从版本 JSON 的依赖里反推加载器版本号（新命名不再带加载器版本号时用于界面显示与升级比对） */
function loaderVersionFromJson(json, loader, gameVersion) {
  if (!json) return '';
  if (loader === 'horizon') return String((json.horizon && json.horizon.date) || '');
  const libs = (json.libraries || []).map((l) => String((l && l.name) || ''));
  const first = (re) => { for (const n of libs) { const m = re.exec(n); if (m) return m[1]; } return ''; };
  const stripGv = (v) => { const gv = String(gameVersion || ''); return gv && v.startsWith(gv + '-') ? v.slice(gv.length + 1) : v; };
  if (loader === 'fabric') return first(/^net\.fabricmc:fabric-loader:(.+)$/);
  if (loader === 'quilt') return first(/^org\.quiltmc:quilt-loader:(.+)$/);
  if (loader === 'forge') { const v = first(/^net\.minecraftforge:(?:fmlloader|forge):(.+)$/); return v ? stripGv(v) : ''; }
  if (loader === 'neoforge') { const v = first(/^net\.neoforged:neoforge:(.+)$/); return v ? stripGv(v) : ''; }
  if (loader === 'optifine') return first(/^optifine:(?:OptiFine|launcher|minecraft):(.+)$/);
  if (loader === 'liteloader') return first(/^com\.mumfrey:liteloader:(.+)$/);
  if (loader === 'cleanroom') return first(/^com\.cleanroommc:[^:]*:(.+)$/);
  return '';
}

/** 版本 ID 是否可安全用作目录名（去掉 Windows 非法字符与结尾的点 / 空格） */
function sanitizeVersionId(id) {
  return String(id || '').trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/g, '');
}

/**
 * 把已安装的版本改名为整齐的版本 ID（目录、<id>.json、<id>.jar 与 JSON 里的 id / jar 同步更新）。
 * 目标名已被占用时：若就是同一个加载器版本则直接复用已有目录（删掉多装的这份），否则追加序号。
 * 返回最终使用的版本 ID（无法改名时原样返回）。
 */
function renameVersion(oldId, newId, rootOverride, opts) {
  const from = String(oldId || '');
  let to = sanitizeVersionId(newId);
  if (!from || !to || to === from) return from;
  const root = rootOverride ? path.resolve(String(rootOverride)) : P.versionsDir(getConfig().gameDir);
  const readAt = (rid) => { try { return JSON.parse(fs.readFileSync(path.join(root, rid, `${rid}.json`), 'utf8')); } catch { return null; } };
  const oldDir = path.join(root, from);
  if (!fs.existsSync(oldDir)) return from;
  const json = readAt(from);
  if (!json) return from;
  if (fs.existsSync(path.join(root, to))) {
    const existJson = readAt(to);
    if (existJson && (!opts || opts.dedupe !== false)) {
      const loader = detectLoader(json, from);
      const existLoader = detectLoader(existJson, existJson.id || to);
      const fromLv = parseLoaderVersion(from, loader) || loaderVersionFromJson(json, loader, inferGameVersionFast(from, json));
      const toLv = parseLoaderVersion(to, existLoader) || loaderVersionFromJson(existJson, existLoader, inferGameVersionFast(to, existJson));
      if (loader !== 'vanilla' && loader === existLoader && fromLv && fromLv === toLv) {
        // 已经有同名同加载器版本：丢弃刚装出的重复目录，直接复用
        try { fs.rmSync(oldDir, { recursive: true, force: true }); } catch { /* ignore */ }
        return to;
      }
    }
    let n = 2;
    let candidate = `${to} (${n})`;
    while (fs.existsSync(path.join(root, candidate))) { n += 1; candidate = `${to} (${n})`; }
    to = candidate;
  }
  try {
    fs.renameSync(oldDir, path.join(root, to));
  } catch {
    fs.cpSync(oldDir, path.join(root, to), { recursive: true });
    fs.rmSync(oldDir, { recursive: true, force: true });
  }
  const dir = path.join(root, to);
  const oldJson = path.join(dir, `${from}.json`);
  const newJson = path.join(dir, `${to}.json`);
  if (fs.existsSync(oldJson) && oldJson !== newJson) fs.renameSync(oldJson, newJson);
  const oldJar = path.join(dir, `${from}.jar`);
  const newJar = path.join(dir, `${to}.jar`);
  if (fs.existsSync(oldJar) && oldJar !== newJar) fs.renameSync(oldJar, newJar);
  json.id = to;
  if (json.jar === from) json.jar = to;
  fs.writeFileSync(newJson, JSON.stringify(json, null, 2));
  return to;
}

function parseLoaderVersion(id, loader) {
  const s = String(id);
  if (loader === 'horizon') {
    const m = /Rust版MC[ _](.+)$/i.exec(s) || /^Rust[-_ ](.+)$/i.exec(s);
    if (m) return m[1].trim();
    const h = /^Horizon[-_ ](\d{4}-\d{1,2}-\d{1,2})$/i.exec(s);
    return h ? h[1] : '';
  }
  if (loader === 'bedrock') {
    const m = /^Bedrock[-_ ](.+)$/i.exec(s);
    return m ? m[1].trim() : '';
  }
  // 新命名「加载器-游戏版本号」（如 Fabric-26.4.1、NeoForge-26.1.2）：名称里不再带加载器版本号
  if (/^(?:Fabric|Quilt|Forge|NeoForge|OptiFine|LiteLoader|Cleanroom)-/.test(s)) return '';
  if (loader === 'fabric') {
    let m = /fabric-loader-([^-]+(?:-[^-]+)*)-[^-]+$/.exec(s);
    if (m) return m[1];
    m = /-Fabric[ _](.+)$/i.exec(s);
    return m ? m[1].trim() : '';
  }
  if (loader === 'quilt') {
    let m = /quilt-loader-([^-]+)-[^-]+$/.exec(s);
    if (m) return m[1];
    m = /-Quilt[ _](.+)$/i.exec(s);
    return m ? m[1].trim() : '';
  }
  if (loader === 'neoforge') {
    let m = /-NeoForge[ _](.+)$/i.exec(s);
    if (m) return m[1].trim();
    m = /neoforge-([^-]+(?:-[^-]+)*)$/i.exec(s);
    return m ? m[1] : s;
  }
  if (loader === 'forge') {
    let m = /-Forge[ _](.+)$/i.exec(s);
    if (m) return m[1].trim();
    m = /forge-(.+)$/i.exec(s);
    return m ? m[1] : s;
  }
  if (loader === 'cleanroom') {
    const m = /cleanroom[-_](.+)$/i.exec(s);
    return m ? m[1] : s;
  }
  if (loader === 'liteloader') {
    const m = /liteloader[-_](.+)$/i.exec(s);
    return m ? m[1] : s;
  }
  if (loader === 'optifine') {
    const m = /OptiFine_([A-Za-z0-9_]+)/i.exec(s);
    if (m) return m[1].replace(/_/g, ' ').trim();
    return s;
  }
  return '';
}

const versionTokenRe = /^(\d+\.\d+(?:\.\d+)?(?:-(?:pre|rc)\d+)?)(?![\d.])/;

function leadingVersionToken(s) {
  const m = String(s || '').trim().match(versionTokenRe);
  return m ? m[1] : '';
}

function isPlausibleGameVersion(v, manifestIds = null) {
  if (!v) return false;
  if (manifestIds) return manifestIds.has(v);
  return Boolean(leadingVersionToken(v)) || /^(?:b\d|a\d|rd-|c\d|Infdev|Indev)/.test(v);
}

// 同步快速推断基础 MC 版本（不联网）：处理 inheritsFrom 链、库坐标、文件夹名前缀
function inferGameVersionFast(id, json, manifestIds = null, readParent = null) {
  if (!json) return '';
  if (json.horizon) return String(json.horizon.game || '26.4.1');
  if (json._spruceBaseVersion) return String(json._spruceBaseVersion);
  {
    const nm = /^(?:Fabric|Quilt|Forge|NeoForge|OptiFine|LiteLoader|Cleanroom)-(.+)$/.exec(String(id || ''));
    if (nm && isPlausibleGameVersion(nm[1], manifestIds)) return nm[1];
  }
  if (json.type === 'old_beta' || json.type === 'old_alpha') return id;
  const valid = (v) => isPlausibleGameVersion(v, manifestIds);
  let cur = json;
  let guard = 0;
  const visited = new Set([id]);
  while (cur && cur.inheritsFrom && guard < 10) {
    guard += 1;
    const parentId = String(cur.inheritsFrom);
    if (visited.has(parentId)) break;
    visited.add(parentId);
    if (valid(parentId)) return parentId;
    const pToken = leadingVersionToken(parentId);
    if (pToken && valid(pToken)) return pToken;
    cur = readParent ? readParent(parentId) : readVersionJson(parentId);
  }
  for (const lib of json.libraries || []) {
    const name = String((lib && lib.name) || '');
    let m = name.match(/^(?:com\.mojang:minecraft|net\.minecraft:client):([^:]+)$/);
    if (m && valid(m[1])) return m[1];
    m = name.match(/^net\.minecraftforge:forge:([^-:]+)-/);
    if (m && valid(m[1])) return m[1];
  }
  if (json.clientVersion && valid(String(json.clientVersion))) return String(json.clientVersion);
  {
    const ga = (json.arguments && Array.isArray(json.arguments.game)) ? json.arguments.game : [];
    const i = ga.indexOf('--fml.mcVersion');
    if (i >= 0 && ga[i + 1] && valid(String(ga[i + 1]))) return String(ga[i + 1]);
  }
  const token = leadingVersionToken(id);
  if (token && valid(token)) return token;
  if (valid(id)) return id;
  return '';
}

const shaCacheFile = () => path.join(P.cacheDir(), 'game-version-sha1.json');
let shaCacheMem = null;
function loadShaCache() {
  if (shaCacheMem) return shaCacheMem;
  try { shaCacheMem = JSON.parse(fs.readFileSync(shaCacheFile(), 'utf8')) || {}; }
  catch { shaCacheMem = {}; }
  return shaCacheMem;
}

// 本地原版版本 json 里的 client.jar sha1 → 版本号（不联网即可识别同目录下未改名的整合/Forge 实例）
function localClientShaMap(root, manifestIds = null) {
  const map = new Map();
  try {
    for (const d of fs.readdirSync(root)) {
      if (manifestIds && !manifestIds.has(d)) continue;
      const f = path.join(root, d, `${d}.json`);
      if (!fs.existsSync(f)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        const sha = j.downloads && j.downloads.client && j.downloads.client.sha1;
        const gv = inferGameVersionFast(d, j, manifestIds);
        if (sha && gv) map.set(sha, gv);
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return map;
}

// 对合并导出、没有 inheritsFrom 的版本档案（例如 Forge 独立 json 或自定义中文名版本），
// 用客户端 jar 的 sha1 精确还原真实 MC 版本，避免把档案名当成游戏版本传给 Modrinth。
async function enrichGameVersions(installed, manifest, opts = {}) {
  if (!Array.isArray(installed) || !installed.length) return installed || [];
  const offline = Boolean(opts && opts.offline);
  const root = P.versionsDir(getConfig().gameDir);
  const manifestIds = manifest && manifest.versions ? new Set(manifest.versions.map((v) => v.id)) : null;
  const localSha = localClientShaMap(root, manifestIds);
  const shaCache = loadShaCache();

  const pendingSha = new Map();
  for (const item of installed) {
    const json = readVersionJson(item.id);
    if (!json) continue;
    const quick = inferGameVersionFast(item.id, json, manifestIds);
    if (quick) { item.gameVersion = quick; continue; }
    const sha = json.downloads && json.downloads.client && json.downloads.client.sha1;
    if (sha && localSha.has(sha)) { item.gameVersion = localSha.get(sha); continue; }
    if (sha && shaCache[sha] && typeof shaCache[sha] === 'string' && (!manifestIds || manifestIds.has(shaCache[sha]))) {
      item.gameVersion = shaCache[sha];
      continue;
    }
    if (sha && shaCache[`miss:${sha}`]) continue;
    if (sha) {
      if (!pendingSha.has(sha)) pendingSha.set(sha, []);
      pendingSha.get(sha).push(item);
    }
  }

  const remaining = new Set(pendingSha.keys());
  if (!offline && remaining.size && manifest && Array.isArray(manifest.versions)) {
    const byTimeDesc = (a, b) => String(b.releaseTime || '').localeCompare(String(a.releaseTime || ''));
    const releases = manifest.versions
      .filter((v) => v.type === 'release')
      .sort(byTimeDesc);
    // 只查正式版与近期快照（自定义档案基本来自正式版），避免扫 800+ 历史快照导致长时间阻塞
    const recentSnapshots = manifest.versions
      .filter((v) => v.type === 'snapshot')
      .sort(byTimeDesc)
      .slice(0, 40);
    let dirty = false;

    for (const group of [releases, recentSnapshots]) {
      let cursor = 0;
      const worker = async () => {
        while (cursor < group.length && remaining.size) {
          const entry = group[cursor++];
          try {
            const data = await H.json(entry.url, { timeout: 8000, retries: 0 });
            const sha = data.downloads && data.downloads.client && data.downloads.client.sha1;
            if (sha) {
              shaCache[sha] = entry.id;
              dirty = true;
              if (remaining.has(sha) && pendingSha.has(sha)) {
                for (const it of pendingSha.get(sha)) it.gameVersion = entry.id;
                remaining.delete(sha);
              }
            }
          } catch { /* ignore single fetch failure */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(10, group.length) }, () => worker()));
      if (!remaining.size) break;
    }
    // 本轮完整跑完仍未匹配到的 sha 记录负缓存，下次不再为此空扫网络
    for (const sha of remaining) shaCache[`miss:${sha}`] = Date.now();
    if (remaining.size) dirty = true;
    if (dirty) {
      // 防止缓存无限增长，只保留最近 3000 条键
      const keys = Object.keys(shaCache);
      if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete shaCache[k];
      try { P.ensureDir(P.cacheDir()); fs.writeFileSync(shaCacheFile(), JSON.stringify(shaCache)); } catch { /* ignore */ }
    }
    // 离线兜底：把缓存中已有的映射应用到仍未解析的项
    for (const sha of remaining) {
      if (shaCache[sha] && pendingSha.has(sha)) {
        for (const it of pendingSha.get(sha)) it.gameVersion = shaCache[sha];
      }
    }
  }
  return installed;
}

let migrating = false;
const migratedRoots = new Set();

/** 把旧命名的加载器版本（1.21.11-Fabric 0.20.1 / fabric-loader-... / neoforge-... / Rust-...）统一改名为「加载器-游戏版本号」 */
function migrateLoaderNames(rootOverride) {
  if (migrating) return [];
  const root = rootOverride ? path.resolve(String(rootOverride)) : P.versionsDir(getConfig().gameDir);
  if (migratedRoots.has(root)) return [];
  migratedRoots.add(root);
  const renames = [];
  if (!fs.existsSync(root)) return renames;
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return renames; }
  migrating = true;
  try {
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const id = e.name;
      if (/^bedrock(?:pre)?$/i.test(id)) continue;
      let json = null;
      try { json = JSON.parse(fs.readFileSync(path.join(root, id, `${id}.json`), 'utf8')); } catch { json = null; }
      if (!json) continue;
      const loader = detectLoader(json, id);
      if (loader === 'vanilla') continue;
      if (!isLegacyLoaderName(loader, id)) continue;
      const gv = inferGameVersionFast(id, json) || (json.horizon && json.horizon.game) || '';
      if (!gv || isPrettyLoaderId(loader, gv, id)) continue;
      let newId = id;
      try { newId = renameVersion(id, prettyLoaderVersionId(loader, gv, ''), root, { dedupe: false }); } catch { newId = id; }
      if (newId && newId !== id) {
        renames.push({ from: id, to: newId, loader });
        if (loader === 'horizon') {
          try {
            const HZ = require('./horizon');
            HZ.registryRemove(id);
            const h = json.horizon || {};
            HZ.registryUpsert({ id: newId, date: h.date || '', tag: h.tag || '', label: h.label || '', game: h.game || '26.4.1', instance: h.instance || '', instanceName: h.instanceName || '', runtime: h.runtime || '', modifiedAt: Date.now() });
          } catch { /* ignore */ }
        }
      }
    }
  } finally {
    migrating = false;
  }
  return renames;
}

/**
 * 1.2.2：把配置里的旧版本 ID 映射到新命名并写回（selectedVersion / lastLaunchVersion / versionMeta / favoriteVersions）。
 * 同时触发各游戏目录的旧加载器版本迁移（目录改名）。返回是否改写了配置。
 */
function migrateConfigIds() {
  const S = require('./store');
  const cfg = getConfig();
  const V = 'versionMeta';
  const map = new Map();
  const roots = [];
  if (cfg.gameDir) roots.push(P.versionsDir(cfg.gameDir));
  for (const f of cfg.versionFolders || []) { if (f && f.path) roots.push(P.versionsDir(f.path)); }
  const seen = new Set();
  for (const r of roots) {
    const key = path.resolve(r).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try { for (const rn of migrateLoaderNames(r)) map.set(rn.from, rn.to); } catch { /* ignore */ }
  }
  let bd = null;
  try { bd = require('./bedrock').cachedStatus(); } catch { bd = null; }
  let reg = [];
  try { reg = require('./horizon').registryList(); } catch { reg = []; }
  const mapId = (id) => {
    const s = String(id || '');
    if (!s) return s;
    if (map.has(s)) return map.get(s);
    if (/^Bedrock-/i.test(s)) {
      const ver = s.slice('Bedrock-'.length);
      if (bd && bd.preview && bd.preview.installed && String(bd.preview.version || '') === ver) return 'BedrockPre';
      if (bd && String(bd.version || '') === ver) return 'Bedrock';
      return 'Bedrock';
    }
    if (/^Rust[-_ ]/i.test(s) || /^Rust版MC[ _]/i.test(s) || /^Horizon[-_ ]\d{4}-\d{1,2}-\d{1,2}$/i.test(s)) {
      const m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
      if (m && reg.length) {
        const date = m[0];
        const hit = reg.find((e) => String(e.date || '') === date);
        if (hit) return hit.id;
        if (reg.length === 1) return reg[0].id;
      }
      if (reg.length === 1) return reg[0].id;
    }
    return s;
  };
  const patch = {};
  const sv = mapId(cfg.selectedVersion);
  if (sv !== cfg.selectedVersion) patch.selectedVersion = sv;
  const lv = mapId(cfg.lastLaunchVersion);
  if (lv !== cfg.lastLaunchVersion) patch.lastLaunchVersion = lv;
  const fav = Array.isArray(cfg.favoriteVersions) ? cfg.favoriteVersions : [];
  const fav2 = [...new Set(fav.map(mapId))];
  if (fav2.length !== fav.length || fav2.some((x, i) => x !== fav[i])) patch.favoriteVersions = fav2;
  const vm = cfg[V] && typeof cfg[V] === 'object' ? cfg[V] : {};
  let vmChanged = false;
  const vm2 = {};
  for (const k of Object.keys(vm)) {
    const nk = mapId(k);
    if (nk !== k) vmChanged = true;
    if (nk === k) { vm2[k] = vm[k]; continue; }
    vm2[nk] = { ...(vm[k] || {}), ...(vm2[nk] || {}) };
  }
  if (vmChanged) patch[V] = vm2;
  if (!Object.keys(patch).length) return false;
  S.setConfig(patch);
  return true;
}

function listInstalled() {
  const root = P.versionsDir(getConfig().gameDir);
  if (!migrating) { try { migrateLoaderNames(root); } catch { /* 迁移失败不影响列表 */ } }
  if (!fs.existsSync(root)) return [];
  const out = [];
  const shaCache = loadShaCache();
  const localSha = localClientShaMap(root);
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    const json = readVersionJson(id);
    if (!json) continue;
    const loader = detectLoader(json, id);
    const jarFile = path.join(root, id, `${json.jar || id}.jar`);
    const hasJar = fs.existsSync(jarFile);
    const inheritedJar = json.inheritsFrom
      ? path.join(root, json.inheritsFrom, `${json.jar || json.inheritsFrom}.jar`)
      : null;
    const installed = loader === 'horizon' ? true : (hasJar || Boolean(inheritedJar && fs.existsSync(inheritedJar)));
    let modifiedAt = 0;
    try { modifiedAt = fs.statSync(path.join(root, id, `${id}.json`)).mtimeMs; } catch { /* ignore */ }
    const clientSha = json.downloads && json.downloads.client && json.downloads.client.sha1;
    const gameVersion = inferGameVersionFast(id, json)
      || (clientSha && (localSha.get(clientSha) || shaCache[clientSha]))
      || json.inheritsFrom
      || id;
    out.push({
      id,
      gameVersion,
      loader,
      loaderVersion: parseLoaderVersion(id, loader) || loaderVersionFromJson(json, loader, gameVersion),
      type: json.type || 'release',
      mainClass: json.mainClass || '',
      javaMajor: loader === 'horizon' ? null : Legacy.effectiveJavaMajor(id, json, null),
      below18: Legacy.isBelow18Version(id, json),
      installed,
      modifiedAt,
      path: path.join(root, id),
    });
  }
  // 实验性：把系统已安装的基岩版作为虚拟版本并入列表（正式版 Bedrock / 预览版 BedrockPre），与 Java 版本一起显示
  if (process.platform === 'win32' && getConfig().bedrockAsVersion) {
    try {
      const b = require('./bedrock').cachedStatus();
      const cat = Number(b && b.cachedAt) || 0;
      if (b && b.installed) {
        out.push({
          id: 'Bedrock', gameVersion: String(b.version || ''), loader: 'bedrock', loaderVersion: '',
          type: 'release', mainClass: '', javaMajor: null, installed: true,
          modifiedAt: cat, path: '', virtual: 'bedrock',
        });
      }
      if (b && b.preview && b.preview.installed) {
        out.push({
          id: 'BedrockPre', gameVersion: String(b.preview.version || ''), loader: 'bedrock', loaderVersion: '',
          type: 'release', mainClass: '', javaMajor: null, installed: true,
          modifiedAt: cat, path: '', virtual: 'bedrock',
        });
      }
    } catch { /* 基岩版状态读取失败不影响 Java 版本列表 */ }
  }
  // Horizon 版本登记在全局（Horizon 数据与游戏目录无关），换哪个游戏目录都能看到
  try {
    const hzList = require('./horizon').registryList();
    for (const h of hzList) {
      if (out.some((v) => v.id === h.id)) continue;
      out.push({
        id: h.id, gameVersion: String(h.game || '26.4.1'), loader: 'horizon', loaderVersion: String(h.date || ''),
        type: 'release', mainClass: '', javaMajor: null, installed: true,
        modifiedAt: Number(h.modifiedAt) || 0, path: '', virtual: 'horizon',
      });
    }
  } catch { /* Horizon 登记读取失败不影响列表 */ }
  out.sort((a, b) => b.modifiedAt - a.modifiedAt);
  return out;
}

function isInstalled(versionId) {
  const vid = String(versionId || '');
  if (/^Bedrock(?:Pre)?$/i.test(vid) || /^Bedrock-/i.test(vid)) {
    try {
      const b = require('./bedrock').cachedStatus();
      if (/^BedrockPre$/i.test(vid)) return Boolean(b && b.preview && b.preview.installed);
      return Boolean(b && b.installed);
    } catch { return false; }
  }
  if (/^Horizon-/i.test(vid)) {
    try { if (require('./horizon').isHorizonVersion(vid)) return true; } catch { /* ignore */ }
  }
  const json = readVersionJson(versionId);
  if (!json) return false;
  if (json.horizon) return true;
  const dir = versionDir(versionId);
  if (fs.existsSync(path.join(dir, `${versionId}.jar`))) return true;
  if (json.inheritsFrom) {
    const parent = readVersionJson(json.inheritsFrom);
    if (parent && fs.existsSync(path.join(versionDir(json.inheritsFrom), `${json.inheritsFrom}.jar`))) return true;
  }
  if (json.downloads && json.downloads.client) return fs.existsSync(path.join(dir, `${versionId}.jar`));
  return false;
}

function deleteVersion(versionId) {
  const dir = versionDir(versionId);
  if (!dir.startsWith(P.versionsDir(getConfig().gameDir))) throw new Error('非法版本路径');
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

module.exports = {
  MANIFEST_URL, getManifest, getCachedManifest, getVersion, readVersionJson, saveVersionJson,
  versionDir, versionJsonFile, listInstalled, enrichGameVersions, inferGameVersionFast,
  isInstalled, deleteVersion, isVanillaVersionJson, repairVanillaJson,
  resolveChain, resolveMerged, detectLoader, parseLoaderVersion,
  prettyLoaderVersionId, sanitizeVersionId, renameVersion, isPrettyLoaderId,
  LOADER_LABELS, loaderLabel, loaderVersionFromJson, migrateLoaderNames, isLegacyLoaderName, migrateConfigIds,
  allowed, ruleMatches, osName, mergeVersions, mavenLibKey, sanitizeLibrariesForLoader,
};
