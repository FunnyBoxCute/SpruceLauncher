'use strict';

/**
 * 拖入 / 一键导入整合包与模组（支持从侧边栏拖入自动安装）。
 *
 * 整合包兼容格式（识别优先级与 PCL 一致，并支持外层套一层同名文件夹）：
 *   1. MCBBS：mcbbs.packmeta，或 manifest.json 含 addons（addons 支持数组与对象两种写法）
 *   2. MultiMC / Prism：mmc-pack.json（+ instance.cfg），覆写目录 minecraft/ 或 .minecraft/
 *   3. Modrinth：modrinth.index.json（含 PCL CE 默认导出的 .mrpack / .zip）
 *   4. CurseForge：manifest.json（minecraft.version + modLoaders + files + overrides）
 *   4.5 云杉导出包：spruce-pack.json（云杉启动器导出的通用 zip 整合包）
 *   5. HMCL：modpack.json（覆写目录 minecraft/）
 *   6. PCL 带启动器的压缩包：外层 zip 内嵌 modpack.zip / modpack.mrpack，自动解出内层包继续安装
 *   7. 普通 .minecraft / 实例压缩包（含 PCL 版本文件夹打包）：按 versions/<ver>/<ver>.json 识别版本与加载器
 *   8. 仅含 mods/ 等游戏目录的压缩包：复制游戏文件，并尝试从包内模组元数据推断兼容 MC 版本与加载器
 *
 * 支持的容器：.zip / .mrpack（adm-zip 直接读取，外层多套一层文件夹也能识别）；
 * .rar / .7z 先用 7z-wasm（7-Zip 的 WASM 版，见 archive7z.js）解压到临时目录，再按上面同一套规则解析，结束后清理临时目录。
 *
 * 模组 .jar：读取 fabric.mod.json / quilt.mod.json / neoforge.mods.toml / mods.toml / mcmod.info，
 * 优先安装进本地兼容版本；本地没有兼容版本时自动下载兼容的 Minecraft 与对应加载器，再放入 mods。
 */

const fs = require('fs');
const path = require('path');
const P = require('./paths');
const S = require('./store');
const M = require('./mojang');
const H = require('./http');
const Cancel = require('./cancel');

const PACK_EXTS = new Set(['.zip', '.mrpack', '.rar', '.7z']);
const ARCHIVE_EXTS = PACK_EXTS;
const PACK_MARKERS = new Set(['mcbbs.packmeta', 'mmc-pack.json', 'modrinth.index.json', 'manifest.json', 'modpack.json', 'modpack.zip', 'modpack.mrpack', 'spruce-pack.json']);

function loadZip() {
  // 延迟加载，便于纯逻辑测试在不支持 ZIP 的环境引用本模块
  const AdmZip = require('adm-zip');
  return AdmZip;
}

// ---------------- 纯函数：版本号比较与兼容区间 ----------------

function versionParts(v) {
  const m = String(v == null ? '' : v).trim().replace(/^v/i, '').match(/\d+(?:\.\d+)*/);
  return m ? m[0].split('.').map((x) => parseInt(x, 10) || 0) : [0];
}

function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function padTuple(parts, len = 3) {
  const out = parts.slice(0, len);
  while (out.length < len) out.push(0);
  return out;
}

function partsStr(parts) {
  return parts.join('.');
}

function matchSingleToken(ver, token) {
  const t = String(token || '').trim();
  if (!t || t === '*' || t === 'any' || /^0(?:\.0(?:\.0)?)?$/.test(t)) return true;
  const ge = t.match(/^(>=|<=|>|<|=|==)\s*([^\s]+)$/);
  if (ge) {
    const op = ge[1] === '==' ? '=' : ge[1];
    const c = compareVersions(ver, ge[2]);
    if (op === '>=') return c >= 0;
    if (op === '<=') return c <= 0;
    if (op === '>') return c > 0;
    if (op === '<') return c < 0;
    return c === 0;
  }
  if (t[0] === '~' || t[0] === '^') {
    const raw = t.slice(1);
    const segs = versionParts(raw);
    const lower = partsStr(padTuple(segs));
    if (compareVersions(ver, lower) < 0) return false;
    let upper;
    if (t[0] === '~') {
      upper = segs.length <= 1 ? partsStr([segs[0] + 1, 0, 0]) : partsStr([segs[0], (segs[1] || 0) + 1, 0]);
    } else {
      upper = segs[0] > 0 || segs.length === 1 ? partsStr([segs[0] + 1, 0, 0]) : partsStr([0, (segs[1] || 0) + 1, 0]);
    }
    return compareVersions(ver, upper) < 0;
  }
  // 通配符：1.20.x / 1.20.*
  if (/[*xX]/.test(t) && /\d/.test(t)) {
    const prefix = t.replace(/[*xX]+$/, '').replace(/\.$/, '');
    if (!prefix) return true;
    const want = versionParts(prefix);
    const got = versionParts(ver);
    return want.every((n, i) => (got[i] || 0) === n);
  }
  // Maven 区间：[1.20,1.21)、(1.20.1,)、[1.12.2]
  if (/^[\[\(]/.test(t) && /[\]\)]$/.test(t)) {
    const inner = t.slice(1, -1);
    if (!inner.includes(',')) {
      return Boolean(inner) && compareVersions(ver, inner) === 0;
    }
    const [loRaw, hiRaw] = inner.split(',');
    const lo = String(loRaw || '').trim();
    const hi = String(hiRaw || '').trim();
    if (lo) {
      const c = compareVersions(ver, lo);
      if (t[0] === '[' ? c < 0 : c <= 0) return false;
    }
    if (hi) {
      const c = compareVersions(ver, hi);
      if (t[t.length - 1] === ']' ? c > 0 : c >= 0) return false;
    }
    return true;
  }
  return compareVersions(ver, t) === 0;
}

/**
 * 判断 Minecraft 版本号是否满足模组/清单声明的版本区间。
 * 支持：1.20.1、>=1.20、>=1.20 <1.21、[1.20,1.21)、~1.20、^1.20.1、1.20.x、A || B、多段 Maven 区间并列。
 */
function mcVersionSatisfies(gameVersion, range) {
  const gv = String(gameVersion || '').trim();
  if (!gv) return false;
  let r = String(range == null ? '' : (Array.isArray(range) ? range.join(' || ') : range)).trim();
  if (!r || r === '*' || r === 'any') return true;
  // 多段 Maven 区间并列（如 "(,1.20),[1.20.2,)" 或 "[1.16],[1.18]"）：按区间逐个尝试
  const brackets = r.match(/[\[\(][^\]\)]*[\]\)]/g);
  const restAfterBrackets = r.replace(/[\[\(][^\]\)]*[\]\)]/g, '').replace(/[|,\s]/g, '');
  if (brackets && brackets.length > 1 && !restAfterBrackets) {
    return brackets.some((b) => matchSingleToken(gv, b));
  }
  const alternatives = r.split('||').map((s) => s.trim()).filter(Boolean);
  if (alternatives.length > 1) return alternatives.some((alt) => mcVersionSatisfies(gv, alt));
  // 括号区间与前置比较符混合时，逐段校验
  if (brackets && brackets.length) {
    return brackets.every((b) => matchSingleToken(gv, b));
  }
  const tokens = r.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  return tokens.every((t) => matchSingleToken(gv, t));
}

// ---------------- 纯函数：模组 .jar 元数据 ----------------

const MOD_META_NAMES = [
  'fabric.mod.json', 'quilt.mod.json', 'meta-inf/neoforge.mods.toml', 'meta-inf/mods.toml', 'mcmod.info', 'litemod.json',
];

function cleanRange(v) {
  if (Array.isArray(v)) return v.map((x) => String(x || '').trim()).filter(Boolean).join(' || ');
  return String(v == null ? '' : v).trim();
}

/** 解析 TOML（mods.toml / neoforge.mods.toml）中 minecraft 依赖的版本范围 */
function parseTomlMcRange(text) {
  const s = String(text || '');
  const blocks = s.split(/\[\[dependencies\.[^\]]*\]\]/);
  for (const block of blocks.slice(1)) {
    const modId = block.match(/modId\s*=\s*["']([^"']+)["']/i);
    if (modId && modId[1].toLowerCase() === 'minecraft') {
      const vr = block.match(/versionRange\s*=\s*["']([^"']*)["']/i);
      if (vr) return vr[1].trim();
    }
  }
  return '';
}

/**
 * 从 jar 内的元数据文件内容推断加载器与 MC 版本区间。
 * files 为 { 文件名(大小写不敏感): 文本内容 } 映射。
 */
function parseModMetadata(files) {
  const map = {};
  for (const [k, v] of Object.entries(files || {})) {
    map[String(k).replace(/\\/g, '/').toLowerCase().replace(/^\/+/, '')] = String(v == null ? '' : v);
  }
  const out = { isMod: false, loader: '', mcRange: '', modId: '', name: '', needsFabricApi: false };

  if (map['quilt.mod.json']) {
    out.isMod = true;
    out.loader = 'quilt';
    try {
      const j = JSON.parse(map['quilt.mod.json']);
      const ql = j['quilt_loader'] || {};
      out.modId = String(ql.id || j.id || '');
      out.name = String(ql.name || j.name || out.modId || '');
      const deps = ql.depends || {};
      if (Array.isArray(deps)) {
        const mc = deps.find((d) => d && String(d.id || '').toLowerCase() === 'minecraft');
        if (mc) out.mcRange = cleanRange(mc.versions);
      } else if (deps && typeof deps === 'object') {
        out.mcRange = cleanRange(deps.minecraft);
      }
    } catch { /* 元数据损坏时按 loader 处理 */ }
    return out;
  }

  if (map['fabric.mod.json']) {
    out.isMod = true;
    out.loader = 'fabric';
    try {
      const j = JSON.parse(map['fabric.mod.json']);
      out.modId = String(j.id || '');
      out.name = String(j.name || j.id || '');
      const deps = j.depends || {};
      out.mcRange = cleanRange(deps.minecraft);
      out.needsFabricApi = Boolean(deps['fabric-api'] || deps.fabric_api) && String(j.id || '') !== 'fabric-api';
    } catch { /* ignore */ }
    return out;
  }

  if (map['meta-inf/neoforge.mods.toml']) {
    out.isMod = true;
    out.loader = 'neoforge';
    out.mcRange = parseTomlMcRange(map['meta-inf/neoforge.mods.toml']);
    const idm = map['meta-inf/neoforge.mods.toml'].match(/modId\s*=\s*["']([^"']+)["']/);
    out.modId = idm ? idm[1] : '';
    return out;
  }

  if (map['meta-inf/mods.toml']) {
    out.isMod = true;
    out.loader = 'forge';
    out.mcRange = parseTomlMcRange(map['meta-inf/mods.toml']);
    const idm = map['meta-inf/mods.toml'].match(/modId\s*=\s*["']([^"']+)["']/);
    out.modId = idm ? idm[1] : '';
    return out;
  }

  if (map['mcmod.info']) {
    out.isMod = true;
    out.loader = 'forge';
    try {
      const parsed = JSON.parse(map['mcmod.info']);
      const first = Array.isArray(parsed) ? parsed[0] : (parsed && Array.isArray(parsed.modList) ? parsed.modList[0] : null);
      if (first) {
        out.modId = String(first.modid || '');
        out.name = String(first.name || first.modid || '');
        out.mcRange = String(first.mcversion || '').trim();
        if (first.modid === 'cleanroom' || /cleanroom/i.test(first.name || '')) out.loader = 'cleanroom';
      }
    } catch { /* ignore */ }
    return out;
  }

  if (map['litemod.json']) {
    out.isMod = true;
    out.loader = 'liteloader';
    try {
      const j = JSON.parse(map['litemod.json']);
      out.mcRange = String(j.mcversion || '').trim();
      out.modId = String(j.name || '');
      out.name = out.modId;
    } catch { /* ignore */ }
    return out;
  }

  return out;
}

function normalizeLoaderType(type) {
  const s = String(type || '').toLowerCase();
  if (!s || s === 'vanilla') return '';
  if (s.includes('neoforge')) return 'neoforge';
  if (s.includes('cleanroom')) return 'cleanroom';
  if (s.includes('quilt')) return 'quilt';
  if (s.includes('fabric')) return 'fabric';
  if (s.includes('forge')) return 'forge';
  if (s.includes('liteloader') || s === 'lite') return 'liteloader';
  if (s.includes('optifine')) return 'optifine';
  return '';
}

/** 解析 CurseForge modLoaders 的 id，如 forge-47.2.0 / neoforge-21.1.0 / fabric-0.15.7 / quilt-loader-0.20.0 */
function parseModLoaderId(id) {
  const raw = String(id || '').trim().toLowerCase();
  const m = raw.match(/^(forge|neoforge|fabric|quilt)(?:-loader)?[-:](.+)$/);
  if (m) return { loader: m[1], version: m[2].trim() };
  const only = normalizeLoaderType(raw);
  return { loader: only, version: '' };
}

// ---------------- 纯函数：模组兼容版本选择 ----------------

function loaderMatches(modLoader, instLoader) {
  if (!modLoader) return true;
  if (modLoader === instLoader) return true;
  if (modLoader === 'forge' && instLoader === 'cleanroom') return true;
  return false;
}

function preferredVersionFromRange(range, manifestIds) {
  const r = String(range || '').trim();
  const has = (v) => Boolean(v) && manifestIds.has(v);
  let m = r.match(/^\s*=?\s*(\d+\.\d+(?:\.\d+)*)\s*$/);
  if (m) return has(m[1]) ? m[1] : '';
  m = r.match(/^\s*\[\s*(\d+(?:\.\d+)*)\s*\]\s*$/);
  if (m) return has(m[1]) ? m[1] : '';
  m = r.match(/^\s*[\[\(]\s*(\d+(?:\.\d+)*)\s*,/);
  if (m) return has(m[1]) ? m[1] : '';
  m = r.match(/>=\s*(\d+(?:\.\d+)*)/);
  if (m) return has(m[1]) ? m[1] : '';
  m = r.match(/[~\^]\s*(\d+(?:\.\d+)*)/);
  if (m) return has(m[1]) ? m[1] : '';
  m = r.match(/(\d+(?:\.\d+)*)(?:\.[xX*])/);
  if (m) return has(m[1]) ? m[1] : '';
  return '';
}

/**
 * 为模组挑选目标版本：
 * - 本地已有兼容实例（同加载器 + 满足版本区间）时优先复用（当前启用版本优先）；
 * - 否则从官方版本清单中挑选兼容的 release 版本，供后续自动下载游戏与加载器。
 */
function chooseCompatibleVersion({ mod, installed = [], manifestVersions = [], preferredId = '', fileName = '' } = {}) {
  const loader = (mod && mod.loader) || '';
  const range = (mod && mod.mcRange) || '';
  const pool = (Array.isArray(installed) ? installed : []).filter((v) => v && v.installed !== false
    && loaderMatches(loader, String(v.loader || 'vanilla'))
    && mcVersionSatisfies(v.gameVersion, range));

  if (pool.length) {
    const pref = pool.find((v) => v.id === preferredId) || pool[0];
    return { mode: 'installed', versionId: pref.id, gameVersion: pref.gameVersion || '', loader: pref.loader || loader, downloadVersion: false };
  }

  const list = (Array.isArray(manifestVersions) ? manifestVersions : [])
    .map((v) => (typeof v === 'string' ? { id: v, type: 'release' } : v))
    .filter((v) => v && v.id);
  const manifestIds = new Set(list.map((v) => String(v.id)));
  let gameVersion = '';

  // 1) 文件名里直接写了 MC 版本（如 sodium-...-mc1.20.1.jar）：优先精确命中清单内版本
  const fnLower = String(fileName || '').toLowerCase();
  const byLen = list.slice().sort((a, b) => String(b.id).length - String(a.id).length);
  const hit = byLen.find((v) => fnLower.includes(String(v.id).toLowerCase())
    && (v.type === 'release' || !v.type) && mcVersionSatisfies(v.id, range));
  if (hit) gameVersion = String(hit.id);

  // 2) 区间中的下界 / 精确版本（避免 ">=1.20" 直接跳到跨度太大的最新版本导致模组不兼容）
  if (!gameVersion) gameVersion = preferredVersionFromRange(range, manifestIds);
  if (gameVersion && !mcVersionSatisfies(gameVersion, range)) gameVersion = '';

  // 3) 清单中满足区间的最新正式版（清单本身为新在前）
  if (!gameVersion) {
    const rel = list.find((v) => (!v.type || v.type === 'release') && mcVersionSatisfies(v.id, range));
    if (rel) gameVersion = String(rel.id);
  }

  return { mode: 'download', versionId: '', gameVersion, loader, downloadVersion: true };
}

// ---------------- 纯函数：整合包格式识别与清单解析 ----------------

/** 识别整合包类型与内部基准目录前缀（兼容外层套一层同名文件夹） */
function findPackFormat(names, readText) {
  const files = Array.from(new Set((names || []).map((n) => String(n || '').replace(/\\/g, '/')).filter(Boolean)));
  const set = new Set(files);
  const bases = new Set(['']);
  for (const n of files) {
    const idx = n.lastIndexOf('/');
    if (idx > 0) {
      const dirPart = n.slice(0, idx);
      const baseName = n.slice(idx + 1).toLowerCase();
      if (!dirPart.includes('/') && PACK_MARKERS.has(baseName)) bases.add(dirPart + '/');
    }
  }
  const baseList = [...bases].sort((a, b) => a.length - b.length);
  const safeReadJson = (rel) => {
    try { return JSON.parse(String(readText ? readText(rel) || '' : '')); } catch { return null; }
  };

  for (const base of baseList) {
    if (set.has(`${base}mcbbs.packmeta`)) return { format: 'mcbbs', base, manifest: 'mcbbs.packmeta' };
    if (set.has(`${base}mmc-pack.json`)) return { format: 'mmc', base, manifest: 'mmc-pack.json' };
    if (set.has(`${base}modrinth.index.json`)) return { format: 'modrinth', base, manifest: 'modrinth.index.json' };
    if (set.has(`${base}spruce-pack.json`)) return { format: 'spruce-pack', base, manifest: 'spruce-pack.json' };
    if (set.has(`${base}manifest.json`)) {
      const j = safeReadJson(`${base}manifest.json`);
      if (j && j.addons) return { format: 'mcbbs', base, manifest: 'manifest.json' };
      return { format: 'curseforge', base, manifest: 'manifest.json' };
    }
    if (set.has(`${base}modpack.json`)) return { format: 'hmcl', base, manifest: 'modpack.json' };
    for (const inner of ['modpack.mrpack', 'modpack.zip']) {
      if (set.has(`${base}${inner}`)) return { format: 'embedded', base, innerPath: `${base}${inner}` };
    }
  }

  // 普通 .minecraft / PCL 实例压缩包：寻找形如 <prefix>versions/<ver>/<ver>.json 的路径
  const candidates = [];
  for (const n of files) {
    const m = n.match(/^(.*?)(?:^|\/)versions\/([^/]+)\/\2\.json$/i);
    if (!m) continue;
    const base = m[1] ? (m[1].endsWith('/') ? m[1] : m[1] + '/') : '';
    candidates.push({ base, innerVersion: n.slice(base.length).split('/')[1] });
  }
  if (candidates.length) {
    candidates.sort((a, b) => a.base.length - b.base.length);
    return { format: 'minecraft-zip', base: candidates[0].base, innerVersion: candidates[0].innerVersion };
  }

  // 只有 mods/、config/ 等目录的打包：定位包含 mods/ 的最外层前缀
  for (const n of files.slice().sort((a, b) => a.length - b.length)) {
    const m = n.match(/^(.*?)(?:^|\/)mods\/[^/]+/i);
    if (m) {
      const raw = m[1] || '';
      const base = raw ? (raw.endsWith('/') ? raw : raw + '/') : '';
      return { format: 'mods-zip', base };
    }
  }
  return { format: 'unknown', base: '' };
}

function parseCurseForgeMeta(json) {
  const j = json || {};
  const mc = j.minecraft || {};
  const gameVersion = String(mc.version || '').trim();
  const modsLoaders = Array.isArray(mc.modLoaders) ? mc.modLoaders.slice() : [];
  modsLoaders.sort((a, b) => Number(Boolean(b && b.primary)) - Number(Boolean(a && a.primary)));
  let loader = '';
  let loaderVersion = '';
  for (const ml of modsLoaders) {
    const parsed = ml && typeof ml === 'object' ? parseModLoaderId(ml.id) : parseModLoaderId(ml);
    if (parsed.loader) { loader = parsed.loader; loaderVersion = parsed.version; break; }
  }
  const overrides = j.overrides == null || j.overrides === '' ? 'overrides' : String(j.overrides);
  return {
    name: String(j.name || '').trim(),
    gameVersion,
    loader,
    loaderVersion,
    overridesDir: overrides,
    files: Array.isArray(j.files) ? j.files : [],
  };
}

function parseMcbbsMeta(json) {
  const j = json || {};
  const addons = {};
  const raw = j.addons;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && item.id) addons[String(item.id).toLowerCase()] = String(item.version || '');
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) addons[String(k).toLowerCase()] = String(v || '');
  }
  const gameVersion = String(addons.game || addons.minecraft || j.gameVersion || '').trim();
  let loader = '';
  let loaderVersion = '';
  for (const key of ['neoforge', 'forge', 'fabric', 'quilt', 'optifine', 'liteloader']) {
    if (addons[key]) { loader = key; loaderVersion = addons[key]; break; }
  }
  if (!loader && j.modLoaders && Array.isArray(j.modLoaders)) {
    for (const ml of j.modLoaders) {
      const p = parseModLoaderId(ml && ml.id ? ml.id : `${ml && ml.type || ''}-${ml && ml.version || ''}`);
      if (p.loader) { loader = p.loader; loaderVersion = p.version || String(ml.version || ''); break; }
    }
  }
  return { name: String(j.name || '').trim(), gameVersion, loader, loaderVersion, overridesDir: 'overrides' };
}

function parseMmcMeta(packJson, instanceCfgText) {
  const comps = Array.isArray(packJson && packJson.components) ? packJson.components : [];
  let gameVersion = '';
  let loader = '';
  let loaderVersion = '';
  const map = {
    'net.minecraftforge': 'forge',
    'net.neoforged': 'neoforge',
    'net.fabricmc.fabric-loader': 'fabric',
    'org.quiltmc.quilt-loader': 'quilt',
  };
  for (const c of comps) {
    if (!c || !c.uid) continue;
    if (c.uid === 'net.minecraft') gameVersion = String(c.version || '');
    else if (map[c.uid] && !loader) { loader = map[c.uid]; loaderVersion = String(c.version || ''); }
  }
  let name = String(packJson.name || '').trim();
  if (!name) {
    const m = String(instanceCfgText || '').match(/^name\s*=\s*(.+)$/m);
    if (m) name = m[1].trim();
  }
  return { name, gameVersion, loader, loaderVersion };
}

function parseHmclMeta(json) {
  const j = json || {};
  let loader = '';
  let loaderVersion = '';
  const ml = j.modLoader;
  if (ml && typeof ml === 'object') {
    loader = normalizeLoaderType(ml.type || ml.id);
    loaderVersion = String(ml.version || '');
  } else if (typeof ml === 'string') {
    const p = parseModLoaderId(ml);
    loader = p.loader || normalizeLoaderType(ml);
    loaderVersion = p.version;
  }
  if (!loader && Array.isArray(j.modLoaders)) {
    for (const item of j.modLoaders) {
      const p = parseModLoaderId(item && item.id ? item.id : '');
      loader = p.loader || normalizeLoaderType(item && item.type);
      loaderVersion = p.version || String((item && item.version) || '');
      if (loader) break;
    }
  }
  return {
    name: String(j.name || '').trim(),
    gameVersion: String(j.gameVersion || j.mcVersion || '').trim(),
    loader,
    loaderVersion,
    overridesDir: 'minecraft',
  };
}

function parseMrpackMeta(indexJson) {
  const j = indexJson || {};
  const deps = j.dependencies || {};
  let loader = '';
  let loaderVersion = '';
  if (deps['fabric-loader']) { loader = 'fabric'; loaderVersion = String(deps['fabric-loader']); }
  else if (deps['quilt-loader']) { loader = 'quilt'; loaderVersion = String(deps['quilt-loader']); }
  else if (deps.neoforge) { loader = 'neoforge'; loaderVersion = String(deps.neoforge); }
  else if (deps.forge) { loader = 'forge'; loaderVersion = String(deps.forge); }
  return {
    name: String(j.name || '').trim(),
    gameVersion: String(deps.minecraft || '').trim(),
    loader,
    loaderVersion,
    files: Array.isArray(j.files) ? j.files : [],
  };
}

// ---------------- IO：条目读取与路径安全 ----------------

function normEntryName(name) {
  let n = String(name || '').replace(/\\/g, '/');
  while (n.startsWith('./')) n = n.slice(2);
  n = n.replace(/^\/+/, '');
  return n;
}

function shouldIgnoreRel(rel) {
  const n = String(rel || '').replace(/\\/g, '/');
  if (!n || n.endsWith('/') || n.startsWith('__MACOSX/') || n.includes('/__MACOSX/') || /(^|\/)\.DS_Store$/i.test(n)) return true;
  return false;
}

function entriesFromZip(zip) {
  const out = [];
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue;
    const name = normEntryName(e.entryName);
    if (shouldIgnoreRel(name)) continue;
    out.push({ name, size: Number(e.header && e.header.size) || 0, read: () => e.getData() });
  }
  return out;
}

const DIR_WALK_SKIP = new Set(['libraries', 'assets', 'logs', 'crash-reports', '.git', 'node_modules', '__pycache__', 'bin']);

function entriesFromDir(dirPath, opts = {}) {
  const out = [];
  const keepTop = Boolean(opts.keepTop);
  const base = path.resolve(dirPath);
  function walk(abs, rel) {
    let items;
    try { items = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const r = rel ? `${rel}/${it.name}` : it.name;
      if (it.isDirectory()) {
        if (!keepTop && rel === '' && DIR_WALK_SKIP.has(it.name.toLowerCase())) continue;
        if (it.name === '__MACOSX') continue;
        walk(path.join(abs, it.name), r);
        continue;
      }
      if (!it.isFile()) continue;
      const full = path.join(abs, it.name);
      out.push({
        name: r,
        size: 0,
        read: () => fs.readFileSync(full),
        full,
      });
    }
  }
  walk(base, '');
  return out;
}

function makeReader(list) {
  const map = new Map(list.map((e) => [e.name, e]));
  return (rel) => {
    const e = map.get(rel);
    if (!e) return '';
    try { return e.read().toString('utf8'); } catch { return ''; }
  };
}

function safeJoin(root, rel) {
  const base = path.resolve(root);
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some((s) => s === '..')) return null;
  const target = path.resolve(base, clean);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

const OVERRIDE_TOP_SKIP = new Set([
  'manifest.json', 'mcbbs.packmeta', 'modpack.json', 'mmc-pack.json', 'modrinth.index.json', 'instance.cfg',
  'modpack.zip', 'modpack.mrpack', 'logo.png', 'icon.png', 'pack.png',
]);
const RUNTIME_SKIP_DIRS = new Set(['versions', 'libraries', 'assets', 'logs', 'crash-reports', 'backups', 'pcl']);

/** 把指定前缀下的覆写文件写入实例游戏目录，返回写入文件数 */
function extractPrefix(list, basePrefix, instanceDir, { mode = 'prefix' } = {}) {
  const prefix = String(basePrefix || '').replace(/\\/g, '/');
  let count = 0;
  for (const e of list) {
    let rel;
    if (mode === 'root-overrides') {
      if (prefix && !e.name.startsWith(prefix)) continue;
      rel = prefix ? e.name.slice(prefix.length) : e.name;
      const top = rel.split('/')[0].toLowerCase();
      if (OVERRIDE_TOP_SKIP.has(rel.toLowerCase()) || top === 'pcl') continue;
      // 不把内层 manifest / 模组下载清单误当模组 jar 使用，但 mods 目录下的 jar 要保留
    } else {
      if (!e.name.startsWith(prefix)) continue;
      rel = e.name.slice(prefix.length);
    }
    if (!rel || rel.endsWith('/')) continue;
    const firstSeg = rel.split('/')[0].toLowerCase();
    if (mode === 'mc-root' && (RUNTIME_SKIP_DIRS.has(firstSeg) || OVERRIDE_TOP_SKIP.has(rel.toLowerCase()))) continue;
    const target = safeJoin(instanceDir, rel);
    if (!target) continue;
    Cancel.check();
    try {
      P.ensureDir(path.dirname(target));
      fs.writeFileSync(target, e.read());
      count += 1;
    } catch { /* 单个文件失败跳过，不打断整体导入 */ }
  }
  return count;
}

// ---------------- 实例创建 ----------------

function sanitizeInstanceBase(s, fallback = '整合包') {
  let v = String(s || '').trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  if (v.length > 64) v = v.slice(0, 64).replace(/[. ]+$/g, '');
  const I = require('./install');
  const check = I.validateInstanceName(v);
  return check.ok ? check.name : fallback;
}

function pickUniqueInstanceId(desired, gameVersion) {
  const cfg = S.getConfig();
  const versionsRoot = P.versionsDir(cfg.gameDir);
  const base = sanitizeInstanceBase(desired, '整合包');
  let candidate = base;
  let n = 2;
  while (candidate === gameVersion
    || fs.existsSync(path.join(versionsRoot, candidate))
    || M.isInstalled(candidate)) {
    const suffix = `-${n}`;
    candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    n += 1;
  }
  return candidate;
}

const mapPct = (base, span, inner) => Math.max(0, Math.min(100, Math.round(base + ((Number(inner) || 0) / 100) * span)));

async function getManifestSafe(timeoutMs = 10000) {
  const cached = M.getCachedManifest();
  if (cached && Array.isArray(cached.versions) && cached.versions.length) return cached;
  let timer = null;
  try {
    return await Promise.race([
      M.getManifest(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('版本清单获取超时')), timeoutMs); }),
    ]);
  } catch {
    return cached || { versions: [], latest: {} };
  } finally { if (timer) clearTimeout(timer); }
}

/**
 * 安装基础原版与加载器，并创建一个独立命名的整合包实例（版本目录 + jar + json 齐全）。
 */
async function ensurePackInstance({ gameVersion, loader = '', loaderVersion = '', instanceName, onProgress }) {
  const I = require('./install');
  const cfg = S.getConfig();
  if (!gameVersion || !/^[0-9A-Za-z._-]+$/.test(String(gameVersion))) {
    throw new Error('整合包没有提供有效的 Minecraft 版本号');
  }

  const reportVanilla = (p) => {
    if (onProgress) onProgress({ stage: (p && p.stage) || 'pack', percent: mapPct(4, 28, p && p.percent), message: (p && p.message) || `准备 Minecraft ${gameVersion}` });
  };
  if (!M.isInstalled(gameVersion)) await I.installVersion(gameVersion, { onProgress: reportVanilla });
  else if (onProgress) onProgress({ stage: 'pack', percent: 28, message: `基础版本 ${gameVersion} 已就绪` });

  let resolvedLoader = loader && loader !== 'vanilla' ? loader : '';
  let resolvedLoaderVersion = loaderVersion || '';
  let instJson;
  const instId = pickUniqueInstanceId(instanceName, gameVersion);
  const versionsRoot = P.versionsDir(cfg.gameDir);

  if (resolvedLoader) {
    if (!resolvedLoaderVersion) {
      const list = await I.fetchLoaderVersions(gameVersion, resolvedLoader);
      const pick = (list || []).find((v) => v.stable !== false) || (list || [])[0];
      if (!pick) throw new Error(`没有找到适用于 Minecraft ${gameVersion} 的 ${resolvedLoader} 加载器版本`);
      resolvedLoaderVersion = String(pick.version);
    }
    const res = await I.installLoader(gameVersion, resolvedLoader, resolvedLoaderVersion, {
      onProgress: (p) => onProgress && onProgress({ stage: (p && p.stage) || 'loader', percent: mapPct(32, 22, p && p.percent), message: (p && p.message) || `安装 ${resolvedLoader} 加载器` }),
    });
    resolvedLoaderVersion = res.loaderVersion || resolvedLoaderVersion;
    const loaderId = res.id;
    const lj = M.readVersionJson(loaderId) || {};
    instJson = { ...lj, id: instId, jar: instId, inheritsFrom: loaderId, _spruceBaseVersion: gameVersion };
    delete instJson._chain;
    const jarSrc = path.join(versionsRoot, gameVersion, `${gameVersion}.jar`);
    const jarDstDir = P.ensureDir(path.join(versionsRoot, instId));
    if (fs.existsSync(jarSrc)) fs.copyFileSync(jarSrc, path.join(jarDstDir, `${instId}.jar`));
    M.saveVersionJson(instId, instJson);
  } else {
    const vj = M.readVersionJson(gameVersion) || { id: gameVersion, type: 'release' };
    instJson = { ...vj, id: instId, jar: instId, _spruceBaseVersion: gameVersion };
    delete instJson.inheritsFrom;
    delete instJson._chain;
    M.saveVersionJson(instId, instJson);
    const jarSrc = path.join(versionsRoot, gameVersion, `${gameVersion}.jar`);
    const jarDstDir = P.ensureDir(path.join(versionsRoot, instId));
    if (fs.existsSync(jarSrc)) fs.copyFileSync(jarSrc, path.join(jarDstDir, `${instId}.jar`));
    if (onProgress) onProgress({ stage: 'pack', percent: 54, message: `实例 ${instId} 已创建` });
  }

  const instanceDir = P.versionGameDir(S.getConfig(), instId);
  P.ensureDir(instanceDir);
  return { instanceId: instId, instanceDir, loader: resolvedLoader || 'vanilla', loaderVersion: resolvedLoaderVersion };
}

// ---------------- CurseForge 模组文件下载 ----------------

async function downloadCfModFile(projectId, fileId, modsDirPath) {
  const CF = require('./curseforge');
  let url = '';
  let filename = '';
  let sha1 = '';
  let md5 = '';
  let size = 0;

  const readRawData = (d) => {
    const f = d || {};
    filename = String(f.fileName || '').trim() || `${fileId}.jar`;
    size = Number(f.fileLength) || 0;
    for (const h of f.hashes || []) {
      if (Number(h.algo) === 1) sha1 = String(h.value || '').toLowerCase();
      if (Number(h.algo) === 2) md5 = String(h.value || '').toLowerCase();
    }
    url = f.downloadUrl || `https://mediafilez.forgecdn.net/files/${Math.floor(Number(fileId) / 1000)}/${Number(fileId) % 1000}/${encodeURIComponent(filename)}`;
  };

  if (CF.configured()) {
    try {
      const v = await CF.getFile(projectId, fileId);
      const f = v && v.files && v.files[0];
      if (f && f.url) {
        url = f.url;
        filename = f.filename || '';
        sha1 = (f.hashes && f.hashes.sha1) || '';
        md5 = (f.hashes && f.hashes.md5) || '';
        size = f.size || 0;
      }
    } catch { /* 走 MCIM 镜像 */ }
  }
  if (!url) {
    const resp = await H.json(`https://mod.mcimirror.top/curseforge/v1/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`, { retries: 1, timeout: 20000 });
    readRawData(resp && resp.data);
  }
  if (!url || !filename) throw new Error(`无法获取 CurseForge 文件 ${projectId}:${fileId} 的下载地址`);
  const safeName = path.basename(filename).replace(/[<>:"/\\|?*]/g, '_') || `${fileId}.jar`;
  const dest = safeJoin(modsDirPath, safeName);
  if (!dest) throw new Error('非法的模组文件名');
  await H.download(url, dest, { sha1: sha1 || undefined, md5: md5 || undefined, size: size || undefined, timeout: 120000 });
  return safeName;
}

// ---------------- 从文件夹 / zip 读取并解析规格 ----------------

function parsePackSpec(found, list, fallbackName, context) {
  const { format, base } = found;
  const readJsonAt = (rel) => {
    const e = list.find((x) => x.name === rel);
    if (!e) throw new Error(`整合包缺少 ${rel}`);
    try { return JSON.parse(e.read().toString('utf8')); } catch { throw new Error(`整合包内的 ${rel} 不是有效的 JSON`); }
  };
  const stripPrefix = (dir) => {
    const s = String(dir == null ? '' : dir).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!s || s === '.' || s === './') return { mode: 'root-overrides', prefix: base };
    return { mode: 'prefix', prefix: `${base}${s.replace(/\/+$/, '')}/` };
  };

  if (format === 'spruce-pack') {
    const meta = readJsonAt(`${base}${found.manifest || 'spruce-pack.json'}`);
    const loader = normalizeLoaderType(meta.loader || '');
    return {
      format, name: String(meta.name || '').trim() || fallbackName,
      gameVersion: String(meta.gameVersion || '').trim(),
      loader,
      loaderVersion: String(meta.loaderVersion || '').trim(),
      overrideSpecs: [{ prefix: base, mode: 'game-dirs' }],
    };
  }
  if (format === 'modrinth') {
    const meta = parseMrpackMeta(readJsonAt(`${base}modrinth.index.json`));
    return {
      format, name: meta.name || fallbackName, gameVersion: meta.gameVersion, loader: meta.loader, loaderVersion: meta.loaderVersion,
      mrFiles: meta.files,
      overrideSpecs: [{ prefix: `${base}overrides/`, mode: 'prefix' }, { prefix: `${base}client-overrides/`, mode: 'prefix' }],
    };
  }
  if (format === 'curseforge') {
    const meta = parseCurseForgeMeta(readJsonAt(`${base}${found.manifest || 'manifest.json'}`));
    const ov = stripPrefix(meta.overridesDir);
    return {
      format, name: meta.name || fallbackName, gameVersion: meta.gameVersion, loader: meta.loader, loaderVersion: meta.loaderVersion,
      cfFiles: meta.files, overrideSpecs: [ov],
    };
  }
  if (format === 'mcbbs') {
    const meta = parseMcbbsMeta(readJsonAt(`${base}${found.manifest || 'mcbbs.packmeta'}`));
    return {
      format, name: meta.name || fallbackName, gameVersion: meta.gameVersion, loader: meta.loader, loaderVersion: meta.loaderVersion,
      overrideSpecs: [stripPrefix('overrides')],
    };
  }
  if (format === 'mmc') {
    const packJson = readJsonAt(`${base}mmc-pack.json`);
    let cfgText = '';
    const cfgEntry = list.find((x) => x.name === `${base}instance.cfg`);
    if (cfgEntry) cfgText = cfgEntry.read().toString('utf8');
    const meta = parseMmcMeta(packJson, cfgText);
    const candidates = [`${base}minecraft/`, `${base}.minecraft/`, `${base}overrides/`];
    const hasAny = (p) => list.some((e) => e.name.startsWith(p));
    const chosen = candidates.find(hasAny) || candidates[0];
    return {
      format, name: meta.name || fallbackName, gameVersion: meta.gameVersion, loader: meta.loader, loaderVersion: meta.loaderVersion,
      overrideSpecs: [{ prefix: chosen, mode: 'prefix' }],
    };
  }
  if (format === 'hmcl') {
    const meta = parseHmclMeta(readJsonAt(`${base}modpack.json`));
    const hmclPrefix = `${base}minecraft/`;
    const hasHmcl = list.some((e) => e.name.startsWith(hmclPrefix));
    return {
      format, name: meta.name || fallbackName, gameVersion: meta.gameVersion, loader: meta.loader, loaderVersion: meta.loaderVersion,
      overrideSpecs: [hasHmcl ? { prefix: hmclPrefix, mode: 'prefix' } : { prefix: `${base}overrides/`, mode: 'prefix' }],
    };
  }
  if (format === 'minecraft-zip') {
    const jsonRel = `${base}versions/${found.innerVersion}/${found.innerVersion}.json`;
    let j = {};
    try { j = readJsonAt(jsonRel); } catch { j = {}; }
    const manifestIds = context && context.manifestIds ? context.manifestIds : null;
    const gameVersion = M.inferGameVersionFast(found.innerVersion, j, manifestIds) || found.innerVersion;
    const loader = M.detectLoader(j, found.innerVersion);
    const loaderVersion = M.parseLoaderVersion(found.innerVersion, loader);
    // PCL 隔离目录可能把 mods/config 放在 versions/<ver>/ 内
    const innerGamePrefix = `${base}versions/${found.innerVersion}/`;
    return {
      format, name: fallbackName, gameVersion, loader: loader === 'optifine' || loader === 'liteloader' ? loader : loader, loaderVersion,
      overrideSpecs: [
        { prefix: base, mode: 'mc-root' },
        { prefix: innerGamePrefix, mode: 'inner-game' },
      ],
    };
  }
  if (format === 'mods-zip') {
    // 仅含 mods/ 等目录：尝试从包内模组 jar 的元数据推断加载器与兼容版本
    const infer = inferFromBundledMods(list, `${base}mods/`, context);
    return {
      format, name: fallbackName, gameVersion: infer.gameVersion, loader: infer.loader || '', loaderVersion: '',
      overrideSpecs: [{ prefix: base, mode: 'game-dirs' }],
    };
  }
  return null;
}

function inferFromBundledMods(list, modsPrefix, context) {
  const jars = list.filter((e) => e.name.startsWith(modsPrefix) && /\.jar$/i.test(e.name) && !e.name.slice(modsPrefix.length).includes('/'));
  let loader = '';
  let mcRange = '';
  for (const jarEntry of jars.slice(0, 25)) {
    try {
      const zip = new (loadZip())(jarEntry.read());
      const meta = analyzeModZipMeta(zip);
      if (!meta.isMod) continue;
      if (!loader && meta.loader) loader = meta.loader;
      if (meta.mcRange) {
        mcRange = meta.mcRange;
        if (meta.loader === loader || !loader) { loader = meta.loader || loader; break; }
      }
    } catch { /* 跳过损坏 jar */ }
  }
  const manifest = (context && context.manifestVersions) || [];
  let gameVersion = '';
  if (mcRange && manifest.length) {
    const chosen = chooseCompatibleVersion({ mod: { loader, mcRange }, installed: [], manifestVersions: manifest, fileName: '' });
    gameVersion = chosen.gameVersion || '';
  }
  return { loader, gameVersion, mcRange };
}

function extractSpecOverrides(overrideSpecs, list, instanceDir) {
  let count = 0;
  for (const spec of overrideSpecs || []) {
    if (spec.mode === 'inner-game') {
      // 只把游戏内容子目录（mods/config/saves 等）提升到实例目录根部
      for (const e of list) {
        if (!e.name.startsWith(spec.prefix)) continue;
        const rel = e.name.slice(spec.prefix.length);
        const top = rel.split('/')[0].toLowerCase();
        if (!['mods', 'config', 'saves', 'resourcepacks', 'shaderpacks', 'defaultconfigs', 'scripts', 'kubejs'].includes(top)
          && !/^options\.txt$/i.test(rel)) continue;
        const target = safeJoin(instanceDir, rel);
        if (!target) continue;
        try { P.ensureDir(path.dirname(target)); fs.writeFileSync(target, e.read()); count += 1; } catch { /* ignore */ }
      }
    } else if (spec.mode === 'game-dirs') {
      const allowedTop = new Set(['mods', 'config', 'saves', 'resourcepacks', 'shaderpacks', 'defaultconfigs', 'scripts', 'kubejs', 'global_data_packs']);
      for (const e of list) {
        if (!e.name.startsWith(spec.prefix)) continue;
        const rel = e.name.slice(spec.prefix.length);
        if (!rel) continue;
        const top = rel.split('/')[0].toLowerCase();
        if (!allowedTop.has(top) && !/^options\.txt$/i.test(rel)) continue;
        const target = safeJoin(instanceDir, rel);
        if (!target) continue;
        try { P.ensureDir(path.dirname(target)); fs.writeFileSync(target, e.read()); count += 1; } catch { /* ignore */ }
      }
    } else {
      count += extractPrefix(list, spec.prefix, instanceDir, { mode: spec.mode });
    }
  }
  return count;
}

async function importPackFromList(list, fileLabel, { onProgress, instanceName, depth = 0 } = {}) {
  const report = (percent, message, stage = 'pack') => onProgress && onProgress({ stage, percent, message });
  const fallbackName = String(fileLabel || '整合包').replace(/\.(mrpack|zip|rar|7z)$/i, '').trim() || '整合包';
  const names = list.map((e) => e.name);
  const found = findPackFormat(names, makeReader(list));

  if (found.format === 'embedded') {
    if (depth >= 2) throw new Error('压缩包内嵌套层数过多');
    const innerEntry = list.find((e) => e.name === found.innerPath);
    report(2, '正在解开压缩包内嵌的整合包…');
    const innerZip = new (loadZip())(innerEntry.read());
    return importPackFromList(entriesFromZip(innerZip), found.innerPath.split('/').pop(), { onProgress, instanceName, depth: depth + 1 });
  }

  const manifest = await getManifestSafe();
  const context = {
    manifestVersions: manifest.versions || [],
    manifestIds: new Set((manifest.versions || []).map((v) => v.id)),
  };

  const spec = parsePackSpec(found, list, fallbackName, context);
  if (!spec) {
    throw new Error('无法识别的整合包结构：支持 CurseForge / Modrinth / MultiMC / HMCL / MCBBS / PCL 压缩包及包含 mods 文件夹的压缩包（.zip / .mrpack / .rar / .7z）');
  }
  if (!spec.gameVersion) {
    throw new Error(`未从整合包（${found.format}）中识别出 Minecraft 游戏版本，请确认压缩包结构完整`);
  }

  report(2, `识别整合包：${spec.name}（Minecraft ${spec.gameVersion}${spec.loader ? ` · ${spec.loader}` : ''}）`);
  const inst = await ensurePackInstance({
    gameVersion: spec.gameVersion,
    loader: spec.loader,
    loaderVersion: spec.loaderVersion,
    instanceName: instanceName || spec.name || fallbackName,
    onProgress: (p) => onProgress && onProgress(p),
  });

  // 下载清单文件（Modrinth files 与 CurseForge files 分区间统计，整体占 55%–95%）
  const mrFiles = Array.isArray(spec.mrFiles) ? spec.mrFiles.filter((f) => f && !(f.env && f.env.client === 'unsupported')) : [];
  const cfFiles = Array.isArray(spec.cfFiles) ? spec.cfFiles.filter((f) => f && f.projectID != null && f.fileID != null && f.required !== false) : [];
  const totalDownloads = mrFiles.length + cfFiles.length;
  let downloaded = 0;
  let skipped = 0;

  const modsDirPath = P.modsDir(inst.instanceDir);
  P.ensureDir(modsDirPath);

  for (const f of mrFiles) {
    Cancel.check();
    const rel = String(f.path || '').replace(/\\/g, '/');
    const target = safeJoin(inst.instanceDir, rel);
    const url = Array.isArray(f.downloads) ? f.downloads[0] : '';
    if (!target || !url) {
      skipped += 1;
    } else {
      try {
        P.ensureDir(path.dirname(target));
        await H.download(url, target, { sha1: f.hashes && f.hashes.sha1, size: f.fileSize });
        downloaded += 1;
      } catch { skipped += 1; }
    }
    const done = downloaded + skipped;
    report(55 + Math.round((done / Math.max(1, totalDownloads)) * 38), `下载整合包模组/文件 ${done}/${totalDownloads}`, 'pack');
  }

  const cfgOverrideBase = inst.instanceDir;
  for (const f of cfFiles) {
    Cancel.check();
    try {
      const fileName = await downloadCfModFile(f.projectID, f.fileID, modsDirPath);
      void fileName;
      downloaded += 1;
    } catch { skipped += 1; }
    const done = downloaded + skipped;
    report(55 + Math.round((done / Math.max(1, totalDownloads)) * 38), `下载 CurseForge 模组 ${done}/${totalDownloads}`, 'pack');
  }

  report(95, '写入整合包覆盖文件（mods / config / 光影等）…');
  const overridesCount = extractSpecOverrides(spec.overrideSpecs, list, cfgOverrideBase);

  report(100, `整合包「${spec.name}」安装完成`);
  return {
    kind: 'pack',
    format: found.format,
    name: spec.name || fallbackName,
    files: downloaded,
    overrides: overridesCount,
    skipped,
    gameVersion: spec.gameVersion,
    loader: inst.loader,
    loaderVersion: inst.loaderVersion,
    versionId: inst.instanceId,
    instanceDir: inst.instanceDir,
  };
}

async function importPack(filePath, { onProgress, instanceName } = {}) {
  const target = String(filePath || '').trim();
  if (!target || !fs.existsSync(target)) throw new Error('找不到要导入的整合包文件');
  const st = fs.statSync(target);
  const ext = st.isDirectory() ? '' : path.extname(target).toLowerCase();
  if (!st.isDirectory() && !PACK_EXTS.has(ext)) {
    throw new Error(`不支持的整合包文件类型 ${ext || '（无扩展名）'}，请使用 .zip / .mrpack / .rar / .7z`);
  }
  const label = path.basename(target.replace(/\.(mrpack|zip|rar|7z)$/i, ''));
  if (st.isDirectory()) return importPackFromList(entriesFromDir(target), label, { onProgress, instanceName });
  if (ext === '.rar' || ext === '.7z') return importArchivePack(target, label, { onProgress, instanceName });
  return importPackFromList(entriesFromZip(new (loadZip())(target)), label, { onProgress, instanceName });
}

// .rar / .7z：先用 7z-wasm 解压到临时目录（子线程执行），再按「已解压的整合包文件夹」读取同一套解析逻辑；
// 无论成功失败都清理临时目录。
async function importArchivePack(target, label, { onProgress, instanceName } = {}) {
  const A7 = require('./archive7z');
  const report = (p) => onProgress && onProgress(p);
  const fileName = `${label}${path.extname(target)}`;
  // 解压进度映射到 1%–4%，后续导入映射到 4%–100%，保证整体进度只增不退
  report({ stage: 'pack', percent: 1, message: `正在解压 ${fileName}…` });
  const tempDir = await A7.extractArchive(target, {
    onProgress: (p) => report({
      stage: 'pack',
      percent: 1 + (Math.max(0, Math.min(100, Number(p.percent) || 0)) / 100) * 3,
      message: `正在解压 ${fileName}… ${p.percent}%`,
    }),
  });
  try {
    const list = entriesFromDir(tempDir, { keepTop: true });
    if (!list.length) throw new Error(`压缩包 ${fileName} 是空的`);
    const forward = (p) => {
      if (!onProgress || !p) return;
      const q = Math.max(0, Math.min(100, Number(p.percent) || 0));
      onProgress({ ...p, percent: 4 + q * 0.96 });
    };
    return await importPackFromList(list, label, { onProgress: forward, instanceName });
  } finally {
    A7.cleanupExtractDir(tempDir);
  }
}

// ---------------- 模组 .jar 安装到兼容版本 ----------------

function extractMetadataFromAdmZip(zip) {
  const files = {};
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue;
    const n = e.entryName.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (!MOD_META_NAMES.includes(n)) continue;
    if (Number(e.header && e.header.size) > 256 * 1024) continue;
    try { files[n] = e.getData().toString('utf8'); } catch { /* ignore */ }
  }
  return files;
}

function analyzeModZipMeta(zip) {
  return parseModMetadata(extractMetadataFromAdmZip(zip));
}

function analyzeModJar(filePath) {
  const zip = new (loadZip())(filePath);
  return analyzeModZipMeta(zip);
}

function classifyDroppedPath(filePath) {
  const p = String(filePath || '').trim();
  if (!p) return 'unknown';
  let isDir = false;
  try { isDir = fs.existsSync(p) && fs.statSync(p).isDirectory(); } catch { isDir = false; }
  if (isDir) return 'pack';
  const ext = path.extname(p).toLowerCase();
  if (ext === '.jar') return 'mod';
  if (ARCHIVE_EXTS.has(ext)) return 'pack';
  return 'unknown';
}

async function installModJar(filePath, { onProgress } = {}) {
  const report = (percent, message, stage = 'pack') => onProgress && onProgress({ stage, percent, message });
  const fileName = path.basename(filePath);
  report(2, `读取模组元数据：${fileName}`);
  const mod = analyzeModJar(filePath);
  if (!mod.isMod) {
    throw new Error('这个 jar 不是标准模组文件（缺少 fabric.mod.json / mods.toml / mcmod.info 等元数据）');
  }
  if (!mod.loader) throw new Error('无法判断该模组需要的加载器类型');

  const cfg0 = S.getConfig();
  const installed = M.listInstalled().filter((v) => v.installed && !v.virtual);
  report(8, '查找本地兼容的 Minecraft 与加载器版本…');
  // 先只用本地已安装列表匹配，命中则无需请求网络清单
  let choice = chooseCompatibleVersion({
    mod, installed, manifestVersions: [], preferredId: cfg0.selectedVersion || '', fileName,
  });
  if (choice.mode !== 'installed') {
    const manifest = await getManifestSafe(12000);
    choice = chooseCompatibleVersion({
      mod, installed, manifestVersions: (manifest && manifest.versions) || [], preferredId: cfg0.selectedVersion || '', fileName,
    });
  }

  let versionId = '';
  let gameVersion = choice.gameVersion || '';
  let downloadedVersion = false;

  if (choice.mode === 'installed') {
    versionId = choice.versionId;
    gameVersion = choice.gameVersion || gameVersion;
    report(78, `使用已安装的兼容版本 ${versionId}`);
  } else {
    if (!gameVersion) {
      throw new Error(`没有找到满足模组版本要求（${mod.mcRange || '未声明'}）的 Minecraft 正式版`);
    }
    downloadedVersion = true;
    report(12, `自动下载兼容的 Minecraft ${gameVersion}…`);
    if (!M.isInstalled(gameVersion)) {
      await require('./install').installVersion(gameVersion, {
        onProgress: (p) => report(mapPct(12, 38, p && p.percent), (p && p.message) || `下载原版 ${gameVersion}`),
      });
    }
    const I = require('./install');
    report(50, `获取 ${mod.loader} 兼容加载器版本…`);
    const loaderList = await I.fetchLoaderVersions(gameVersion, mod.loader);
    const lvPick = (loaderList || []).find((v) => v.stable !== false) || (loaderList || [])[0];
    if (!lvPick) throw new Error(`没有找到适用于 ${gameVersion} 的 ${mod.loader} 加载器版本`);
    const res = await I.installLoader(gameVersion, mod.loader, String(lvPick.version), {
      onProgress: (p) => report(mapPct(52, 32, p && p.percent), (p && p.message) || `安装 ${mod.loader} 加载器`, 'loader'),
    });
    versionId = res.id;
  }

  const cfg = S.getConfig();
  const instanceDir = P.versionGameDir(cfg, versionId);
  const modsDirPath = P.ensureDir(P.modsDir(instanceDir));
  const destName = path.basename(fileName).replace(/[<>:"/\\|?*]/g, '_');
  const dest = path.join(modsDirPath, destName);
  report(88, `写入模组到 ${versionId} 的 mods 目录`);
  fs.copyFileSync(filePath, dest);

  let note = '';
  const freshCfg = S.getConfig();
  if (mod.loader === 'fabric' && mod.needsFabricApi && freshCfg.installDependencies !== false) {
    const hasApi = fs.readdirSync(modsDirPath).some((f) => /^fabric-api.*\.jar$/i.test(f));
    if (!hasApi) {
      try {
        report(94, '安装 Fabric API 必选依赖…');
        await require('./upgrade').installFabricApi(versionId, {
          onProgress: (p) => report(94 + Math.round(((p && p.percent) || 0) / 100 * 5), (p && p.message) || '安装 Fabric API'),
        });
        note = '（已自动安装 Fabric API）';
      } catch { note = '（Fabric API 自动安装未完成，可稍后手动安装）'; }
    }
  }

  report(100, `模组已安装到兼容版本 ${versionId}`);
  return {
    kind: 'mod',
    name: mod.name || mod.modId || destName,
    fileName: destName,
    versionId,
    gameVersion,
    loader: mod.loader,
    downloadVersion: downloadedVersion,
    dest: path.join(modsDirPath, destName),
    note,
  };
}

module.exports = {
  // 纯函数（供离线测试）
  compareVersions,
  mcVersionSatisfies,
  parseModMetadata,
  parseTomlMcRange,
  parseModLoaderId,
  normalizeLoaderType,
  loaderMatches,
  chooseCompatibleVersion,
  findPackFormat,
  parseCurseForgeMeta,
  parseMcbbsMeta,
  parseMmcMeta,
  parseHmclMeta,
  parseMrpackMeta,
  // IO
  analyzeModJar,
  classifyDroppedPath,
  importPack,
  installModJar,
  entriesFromDir,
};
