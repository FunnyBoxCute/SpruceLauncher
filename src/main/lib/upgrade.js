'use strict';

const fs = require('fs');
const Legacy = require('./legacy');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const P = require('./paths');
const H = require('./http');
const Cancel = require('./cancel');
const M = require('./mojang');
const I = require('./install');
const Modrinth = require('./modrinth');
const S = require('./store');

const LOADER_LABELS = {
  vanilla: '原版', fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge',
  optifine: 'OptiFine', liteloader: 'LiteLoader', cleanroom: 'Cleanroom',
};

const RESERVED_NAMES = new Set(['natives', 'libraries', 'logs', 'crash-reports', '.spruce-extracted']);

function loaderLabel(loader) {
  return LOADER_LABELS[loader] || loader || '原版';
}

function report(onProgress, payload) {
  if (typeof onProgress !== 'function') return;
  try { onProgress(payload); } catch { /* ignore */ }
}

function hashFile(file, algo = 'sha1') {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

function versionInfo(versionId) {
  const installed = M.listInstalled();
  const found = installed.find((x) => x.id === versionId);
  if (found) return found;
  const json = M.readVersionJson(versionId);
  if (!json) throw new Error(`版本 ${versionId} 不存在或未安装`);
  const loader = M.detectLoader(json, versionId);
  return {
    id: versionId,
    gameVersion: M.inferGameVersionFast(versionId, json) || json.inheritsFrom || versionId,
    loader,
    loaderVersion: M.parseLoaderVersion(versionId, loader),
    type: json.type || 'release',
    javaMajor: Legacy.effectiveJavaMajor(versionId, json, null),
    installed: M.isInstalled(versionId),
    modifiedAt: 0,
    path: M.versionDir(versionId),
  };
}

function summarize(v) {
  return {
    id: v.id,
    gameVersion: v.gameVersion || v.id,
    loader: v.loader || 'vanilla',
    loaderVersion: v.loaderVersion || '',
    type: v.type || 'release',
  };
}

function predictTargetId(gameVersion, loader, loaderVersion) {
  if (loader === 'vanilla') return gameVersion;
  if (loader === 'fabric') return `fabric-loader-${loaderVersion}-${gameVersion}`;
  if (loader === 'quilt') return `quilt-loader-${loaderVersion}-${gameVersion}`;
  if (loader === 'forge') return `${gameVersion}-forge-${loaderVersion}`;
  if (loader === 'neoforge') return `neoforge-${loaderVersion}`;
  if (loader === 'optifine') return `${gameVersion}-OptiFine_${String(loaderVersion).replace(/\s+/g, '_')}`;
  if (loader === 'liteloader') return `${gameVersion}-LiteLoader-${loaderVersion}`;
  if (loader === 'cleanroom') return `${gameVersion}-cleanroom-${loaderVersion}`;
  return `${gameVersion}-${loader}-${loaderVersion}`;
}

function listJarNames(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.jar$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch { return []; }
}

function countDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
  } catch { return 0; }
}

// ---------------- NBT（读取 level.dat 的存档版本） ----------------

function parseNbt(buf, opts) {
  const bigLong = Boolean(opts && opts.bigLong);
  let off = 0;
  const need = (n) => { if (off + n > buf.length) throw new Error('NBT 数据不完整'); };
  const u8 = () => { need(1); return buf.readUInt8(off++); };
  const i16 = () => { need(2); const v = buf.readInt16BE(off); off += 2; return v; };
  const u16 = () => { need(2); const v = buf.readUInt16BE(off); off += 2; return v; };
  const i32 = () => { need(4); const v = buf.readInt32BE(off); off += 4; return v; };
  const i64 = () => { need(8); const v = Number(buf.readBigInt64BE(off)); off += 8; return v; };
  const f32 = () => { need(4); const v = buf.readFloatBE(off); off += 4; return v; };
  const f64 = () => { need(8); const v = buf.readDoubleBE(off); off += 8; return v; };
  const str = () => { const len = u16(); need(len); const s = buf.toString('utf8', off, off + len); off += len; return s; };
  const payload = (type, depth) => {
    switch (type) {
      case 1: return u8();
      case 2: return i16();
      case 3: return i32();
      case 4: return bigLong ? (() => { need(8); const v = buf.readBigInt64BE(off); off += 8; return v; })() : i64();
      case 5: return f32();
      case 6: return f64();
      case 7: { const len = i32(); if (len < 0) throw new Error('bad NBT'); need(len); const out = buf.subarray(off, off + len); off += len; return out; }
      case 8: return str();
      case 9: {
        const elem = u8();
        const len = i32();
        const arr = [];
        if (elem === 0 || len <= 0) return arr;
        if (depth > 40 || len > 500000) throw new Error('NBT 列表过大');
        for (let i = 0; i < len; i += 1) arr.push(payload(elem, depth + 1));
        return arr;
      }
      case 10: {
        const obj = {};
        if (depth > 40) return obj;
        for (;;) {
          const t = u8();
          if (t === 0) break;
          const name = str();
          obj[name] = payload(t, depth + 1);
        }
        return obj;
      }
      case 11: { const len = i32(); const arr = []; if (len < 0 || len > 500000) return arr; for (let i = 0; i < len; i += 1) arr.push(i32()); return arr; }
      case 12: { const len = i32(); const arr = []; if (len < 0 || len > 500000) return arr; for (let i = 0; i < len; i += 1) arr.push(i64()); return arr; }
      default: return null;
    }
  };
  const type = u8();
  if (type !== 10) return null;
  str();
  return payload(10, 0);
}

// 读取存档种子（level.dat 的 Data.Seed，失败时回退 Data.WorldGenSettings.seed）；返回字符串或 null
function readWorldSeed(worldDir) {
  try {
    let file = path.join(worldDir, 'level.dat');
    if (!fs.existsSync(file)) file = path.join(worldDir, 'level.dat_old');
    if (!fs.existsSync(file)) return null;
    let buf = fs.readFileSync(file);
    if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
    const root = parseNbt(buf, { bigLong: true });
    const data = root && root.Data;
    if (!data) return null;
    let seed = data.Seed;
    if (seed === undefined && data.WorldGenSettings) seed = data.WorldGenSettings.seed;
    if (seed === undefined || seed === null) return null;
    return String(seed);
  } catch { return null; }
}

function readWorldInfo(worldDir) {
  try {
    let file = path.join(worldDir, 'level.dat');
    if (!fs.existsSync(file)) file = path.join(worldDir, 'level.dat_old');
    if (!fs.existsSync(file)) return null;
    let buf = fs.readFileSync(file);
    if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
    const root = parseNbt(buf);
    const ver = root && root.Data && root.Data.Version;
    if (!ver) return null;
    return {
      name: typeof ver.Name === 'string' ? ver.Name : '',
      id: Number(ver.Id) || 0,
    };
  } catch { return null; }
}

async function manifestTimes() {
  let manifest = null;
  try { manifest = await M.getManifest(); } catch { manifest = M.getCachedManifest(); }
  const map = new Map();
  if (manifest && Array.isArray(manifest.versions)) {
    for (const v of manifest.versions) {
      if (v && v.id) map.set(v.id, { releaseTime: v.releaseTime || '', type: v.type || '' });
    }
  }
  return map;
}

function saveIncompatible(info, targetGame, times) {
  if (!info || !info.name) return null;
  const s = String(info.name);
  const t = String(targetGame);
  if (!s || s === t) return null;
  const a = times.get(s);
  const b = times.get(t);
  if (a && b && a.releaseTime && b.releaseTime) {
    const ta = new Date(a.releaseTime).getTime();
    const tb = new Date(b.releaseTime).getTime();
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta > tb + 86400000) {
      return `存档来自较新的版本 ${s}，目标版本 ${t} 无法直接打开`;
    }
    return null;
  }
  const parse = (v) => {
    const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(v.trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null;
  };
  const pa = parse(s);
  const pb = parse(t);
  if (pa && pb) {
    for (let i = 0; i < 3; i += 1) {
      if (pa[i] > pb[i]) return `存档来自较新的版本 ${s}，目标版本 ${t} 无法直接打开`;
      if (pa[i] < pb[i]) return null;
    }
  }
  return null;
}

// ---------------- 模组 / 存档兼容性分析 ----------------

async function analyzeMods(oldDir, targetGame, targetLoader) {
  const out = { total: 0, items: [], conflicts: [], skipped: '' };
  const modsDir = path.join(oldDir, 'mods');
  const files = listJarNames(modsDir);
  out.total = files.length;
  if (!files.length) return out;
  if (targetLoader === 'vanilla') { out.skipped = 'vanilla'; return out; }
  const queryLoader = targetLoader === 'cleanroom' ? 'forge' : targetLoader;
  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      Cancel.check();
      const filename = files[cursor];
      cursor += 1;
      const full = path.join(modsDir, filename);
      try {
        const sha1 = await hashFile(full, 'sha1');
        let modVersion = null;
        try {
          modVersion = await Modrinth.versionByFileHash(sha1, 'sha1');
        } catch (err) {
          if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
        }
        if (!modVersion || !modVersion.projectId) {
          out.conflicts.push({ type: 'mod', name: filename, reason: '无法识别该模组（可能不是 Modrinth 上的模组）' });
          continue;
        }
        const compatible = (v) => Array.isArray(v.gameVersions) && v.gameVersions.includes(targetGame)
          && Array.isArray(v.loaders) && v.loaders.includes(queryLoader);
        if (compatible(modVersion)) {
          out.items.push({ action: 'keep', filename, from: full });
          continue;
        }
        let candidates = [];
        try {
          candidates = await Modrinth.getVersions(modVersion.projectId, { gameVersion: targetGame, loader: queryLoader, projectType: 'mod' });
        } catch (err) {
          if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
        }
        const list = (candidates || []).filter(compatible);
        if (!list.length) {
          out.conflicts.push({
            type: 'mod', name: filename, projectId: modVersion.projectId,
            reason: `没有找到支持 ${targetGame} / ${loaderLabel(targetLoader)} 的兼容版本`,
          });
          continue;
        }
        list.sort((a, b) => String(b.datePublished || '').localeCompare(String(a.datePublished || '')));
        const best = list[0];
        const file = Modrinth.pickFile(best);
        if (!file || !file.url) {
          out.conflicts.push({ type: 'mod', name: filename, projectId: modVersion.projectId, reason: '兼容版本没有可下载的文件' });
          continue;
        }
        const safeName = path.basename(String(file.filename || `${best.id}.jar`)).replace(/[<>:"/\\|?*]/g, '_');
        out.items.push({
          action: 'upgrade', filename, from: full, toFilename: safeName, version: best, file,
          reason: `升级至 ${best.versionNumber || best.name || safeName}`,
        });
      } catch (err) {
        if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
        out.conflicts.push({ type: 'mod', name: filename, reason: `检查失败：${err && err.analysis ? err.analysis.title : err.message}` });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, () => worker()));
  out.items.sort((a, b) => a.filename.localeCompare(b.filename));
  out.conflicts.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

async function analyzeSaves(oldDir, targetGame) {
  const savesDir = path.join(oldDir, 'saves');
  const out = { worldCount: 0, worlds: [], conflicts: [] };
  let names = [];
  try {
    names = fs.readdirSync(savesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return out; }
  out.worldCount = names.length;
  if (!names.length) return out;
  const times = await manifestTimes();
  for (const name of names) {
    const info = readWorldInfo(path.join(savesDir, name));
    const reason = info ? saveIncompatible(info, targetGame, times) : null;
    const incompatible = Boolean(reason);
    out.worlds.push({ name, versionName: info ? info.name : '', incompatible });
    if (incompatible) out.conflicts.push({ type: 'save', name, versionName: info.name, reason });
  }
  return out;
}

// ---------------- 计划 ----------------

async function prepare(payload = {}) {
  const cfg = S.getConfig();
  const mode = payload.mode === 'reinstall' ? 'reinstall' : 'upgrade';
  const current = versionInfo(payload.versionId);
  const oldDir = P.versionGameDir(cfg, current.id);
  const base = {
    mode, cfg, current, oldDir,
    sharedData: !cfg.versionIsolation,
    existingIds: new Set(M.listInstalled().map((v) => v.id)),
  };
  if (current.loader === 'vanilla' && !M.isInstalled(current.id)) {
    throw new Error('版本文件不完整，无法操作，请先删除后重新安装');
  }

  if (mode === 'reinstall') {
    return {
      ...base,
      target: { id: current.id, gameVersion: current.gameVersion, loader: current.loader, loaderVersion: current.loaderVersion },
      keepOld: true,
      upgradeMods: false,
      modsPlan: { total: listJarNames(path.join(oldDir, 'mods')).length, items: [], conflicts: [], skipped: 'reinstall' },
      savesPlan: { worldCount: countDirs(path.join(oldDir, 'saves')), worlds: [], conflicts: [] },
      conflicts: [],
    };
  }

  const targetGame = String(payload.targetGameVersion || current.gameVersion || '').trim();
  if (!targetGame) throw new Error('请选择目标游戏版本');
  const targetLoader = String(payload.targetLoader || current.loader || 'vanilla');
  const targetLoaderVersion = targetLoader === 'vanilla'
    ? ''
    : String(payload.targetLoaderVersion || (targetLoader === current.loader ? current.loaderVersion : '') || '').trim();
  if (targetLoader !== 'vanilla' && !targetLoaderVersion) throw new Error('请选择加载器版本');
  if (targetLoader === 'cleanroom' && targetGame !== '1.12.2') throw new Error('Cleanroom 仅支持 Minecraft 1.12.2');
  if (targetLoader === 'liteloader' && !/^(?:1\.(?:5\.2|6\.2|6\.4|7\.2|7\.10|8|8\.9|9|9\.4|10|10\.2|11|11\.2|12|12\.1|12\.2))$/.test(targetGame)) {
    throw new Error(`LiteLoader 不支持 Minecraft ${targetGame}`);
  }

  const unchanged = targetGame === current.gameVersion
    && targetLoader === current.loader
    && (targetLoader === 'vanilla' || targetLoaderVersion === current.loaderVersion);
  if (unchanged) throw new Error('目标与当前版本相同，如需修复文件请使用重装');

  const targetId = predictTargetId(targetGame, targetLoader, targetLoaderVersion);
  let reuseExistingVanilla = false;
  if (targetId !== current.id && M.readVersionJson(targetId)) {
    // 移除加载器时，原版版本目录通常已经存在：允许合并到已有的纯原版版本
    let existingLoader = '';
    try { existingLoader = versionInfo(targetId).loader; } catch { existingLoader = ''; }
    if (targetLoader === 'vanilla' && targetId === targetGame && existingLoader === 'vanilla') {
      reuseExistingVanilla = true;
    } else {
      throw new Error(`目标版本 ${targetId} 已存在，请先删除该版本或更换目标，避免覆盖已有数据`);
    }
  }
  const keepOld = payload.keepOld !== false;
  const upgradeMods = payload.upgradeMods !== false;

  const modsPlan = upgradeMods
    ? await analyzeMods(oldDir, targetGame, targetLoader)
    : { total: listJarNames(path.join(oldDir, 'mods')).length, items: [], conflicts: [], skipped: 'off' };
  const savesPlan = await analyzeSaves(oldDir, targetGame);
  const conflicts = [...modsPlan.conflicts, ...savesPlan.conflicts];

  return {
    ...base,
    target: { id: targetId, gameVersion: targetGame, loader: targetLoader, loaderVersion: targetLoaderVersion },
    keepOld, upgradeMods, reuseExistingVanilla, modsPlan, savesPlan, conflicts,
  };
}

function planSummary(ctx) {
  const keepCount = (ctx.modsPlan.items || []).filter((x) => x.action === 'keep').length;
  const upgradeCount = (ctx.modsPlan.items || []).filter((x) => x.action === 'upgrade').length;
  return {
    mode: ctx.mode,
    current: summarize(ctx.current),
    target: ctx.target,
    sharedData: ctx.sharedData,
    keepOld: ctx.keepOld,
    upgradeMods: ctx.upgradeMods,
    mods: {
      total: ctx.modsPlan.total || 0,
      keep: keepCount,
      upgrade: upgradeCount,
      skipped: ctx.modsPlan.skipped || '',
      conflicts: ctx.modsPlan.conflicts || [],
    },
    saves: {
      worldCount: (ctx.savesPlan && ctx.savesPlan.worldCount) || 0,
      conflicts: (ctx.savesPlan && ctx.savesPlan.conflicts) || [],
    },
    conflicts: ctx.conflicts || [],
  };
}

async function plan(payload = {}) {
  const ctx = await prepare(payload);
  const summary = planSummary(ctx);
  // 额外提供可选的加载器版本信息，便于界面确认
  const current = ctx.current;
  const changedLoader = summary.target.loader !== current.loader;
  return { ...summary, loaderChanged: changedLoader };
}

// ---------------- 文件迁移 ----------------

function copyDirRecursive(src, dest, overwrite = true) {
  if (!fs.existsSync(src)) return;
  P.ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d, overwrite);
    else if (entry.isFile()) {
      try {
        if (!overwrite && fs.existsSync(d)) continue;
        fs.copyFileSync(s, d);
      } catch { /* ignore single failure */ }
    }
  }
}

function copyUserData(oldDir, newDir, oldId, newId, { overwrite = true } = {}) {
  if (path.resolve(oldDir) === path.resolve(newDir)) return;
  let entries = [];
  try { entries = fs.readdirSync(oldDir, { withFileTypes: true }); } catch { return; }
  const skip = new Set(RESERVED_NAMES);
  skip.add(`${oldId}.json`);
  skip.add(`${oldId}.jar`);
  if (newId) {
    skip.add(`${newId}.json`);
    skip.add(`${newId}.jar`);
  }
  for (const entry of entries) {
    const name = entry.name;
    if (skip.has(name)) continue;
    if (name === 'mods' || name === 'saves') continue;
    if (/\.jar$/i.test(name) && path.join(oldDir, name) === path.join(oldDir, `${oldId}.jar`)) continue;
    const s = path.join(oldDir, name);
    const d = path.join(newDir, name);
    if (entry.isDirectory()) copyDirRecursive(s, d, overwrite);
    else if (entry.isFile()) {
      try {
        if (!overwrite && fs.existsSync(d)) continue;
        if (!fs.existsSync(d)) fs.copyFileSync(s, d);
      } catch { /* ignore */ }
    }
  }
}

function mapStage(p) {
  const st = p && p.stage ? p.stage : '';
  return ({
    start: 'start', meta: 'meta', client: 'client', libraries: 'libraries', assets: 'assets',
    natives: 'natives', installer: 'installer', verify: 'verify', vanilla: 'vanilla',
    loader: 'loader', java: 'java', done: 'target',
  })[st] || 'target';
}

// ---------------- 执行升级 / 重装 ----------------

async function upgrade(payload = {}, { onProgress } = {}) {
  const emit = (stage, percent, message) => report(onProgress, {
    stage, percent: Math.max(0, Math.min(100, Math.round(percent))), message: message || '',
  });
  Cancel.check();
  const ctx = await prepare(payload);
  const { cfg, current, target, oldDir, modsPlan, savesPlan, conflicts } = ctx;

  if (ctx.mode === 'reinstall') {
    emit('start', 0, `准备重装 ${current.id}`);
    const parent = current.loader === 'vanilla' ? current.id : (M.readVersionJson(current.id) || {}).inheritsFrom;
    const vanillaId = parent && M.readVersionJson(parent) ? parent : (M.readVersionJson(current.gameVersion) ? current.gameVersion : '');
    if (vanillaId) {
      await I.installVersion(vanillaId, {
        onProgress: (q) => {
          if (!q || q.stage === 'done') return;
          const pct = Number(q.percent) || 0;
          emit(q.stage === 'done' ? 'libraries' : mapStage(q), 2 + pct * 0.55, q.message || `重装 ${vanillaId}`);
        },
      });
    }
    Cancel.check();
    const merged = M.resolveMerged(current.id);
    emit('libraries', 60, '校验并补全依赖库');
    await I.downloadLibraries(merged.libraries || [], (q) => {
      const pct = Number(q && q.percent) || 0;
      emit('libraries', 60 + Math.min(20, pct * 0.2), q && q.message ? q.message : '下载依赖库');
    });
    Cancel.check();
    emit('natives', 86, '解压原生库');
    I.extractNatives(current.id, merged.libraries || []);
    emit('done', 100, `${current.id} 重装完成`);
    return {
      mode: 'reinstall', oldId: current.id, newId: current.id,
      keptOld: false, removedOld: false,
      modsUpgraded: 0, modsKept: 0, modsRemoved: 0, savesRemoved: 0, conflictsRemoved: 0,
    };
  }

  if (conflicts.length && !payload.deleteConflicts) {
    const err = new Error('存在无法兼容的模组或存档，未执行升级');
    err.code = 'CONFLICTS';
    err.conflicts = conflicts;
    throw err;
  }

  const { keepOld, upgradeMods } = ctx;
  emit('start', 2, `准备升级 ${current.id} → ${target.gameVersion}`);

  // 1) 安装目标原版 / 加载器
  let installed;
  if (ctx.reuseExistingVanilla) {
    installed = { id: target.id };
    emit('target', 40, `使用已有的原版版本 ${target.id}`);
  } else if (target.loader === 'vanilla') {
    installed = await I.installVersion(target.gameVersion, {
      onProgress: (q) => {
        if (!q) return;
        const pct = Number(q.percent) || 0;
        if (q.stage === 'done') return;
        emit(mapStage(q), 4 + pct * 0.44, q.message || `安装 Minecraft ${target.gameVersion}`);
      },
    });
  } else {
    emit('target', 4, `安装 ${loaderLabel(target.loader)} ${target.loaderVersion}`);
    installed = await I.installLoader(target.gameVersion, target.loader, target.loaderVersion, {
      onProgress: (q) => {
        if (!q) return;
        const pct = Number(q.percent) || 0;
        emit(mapStage(q), 4 + Math.min(50, pct * 0.5), q.message || `安装 ${loaderLabel(target.loader)} ${target.loaderVersion}`);
      },
    });
  }
  Cancel.check();
  const newId = (installed && installed.id) || target.id;
  if (newId !== current.id && ctx.existingIds.has(newId) && !ctx.reuseExistingVanilla) {
    throw new Error(`目标版本 ${newId} 已存在，已中止升级以避免覆盖现有版本数据`);
  }
  const newDir = P.versionGameDir(cfg, newId);
  const shared = path.resolve(newDir) === path.resolve(oldDir);
  emit('target', 56, '目标版本已就绪，开始迁移数据');

  // 2) 迁移基础数据（配置、资源包、光影、选项等）
  if (!shared) {
    P.ensureDir(newDir);
    copyUserData(oldDir, newDir, current.id, newId, { overwrite: !ctx.reuseExistingVanilla });
  }

  let savesRemoved = 0;
  let modsUpgraded = 0;
  let modsKept = 0;
  let modsRemoved = 0;

  // 3) 存档：不兼容的存档在隔离模式下不复制；共享目录下直接删除
  emit('migrate', 62, '处理存档');
  const oldSavesDir = path.join(oldDir, 'saves');
  const newSavesDir = path.join(newDir, 'saves');
  for (const w of (savesPlan.worlds || [])) {
    Cancel.check();
    const src = path.join(oldSavesDir, w.name);
    const dst = path.join(newSavesDir, w.name);
    if (w.incompatible) {
      if (shared) {
        try { fs.rmSync(src, { recursive: true, force: true }); savesRemoved += 1; } catch { /* ignore */ }
      }
      // 隔离模式：新版本不包含该存档（旧版本若保留则仍保留原存档），计入已移除
      if (!shared) savesRemoved += 1;
      continue;
    }
    if (shared) continue;
    if (!fs.existsSync(src)) continue;
    if (fs.existsSync(dst)) continue;
    copyDirRecursive(src, dst);
  }

  // 4) 模组：复制 / 升级到兼容版本
  const oldModsDir = path.join(oldDir, 'mods');
  const newModsDir = path.join(newDir, 'mods');
  const doUpgradeMods = upgradeMods && target.loader !== 'vanilla';
  if (doUpgradeMods) {
    P.ensureDir(newModsDir);
    const items = modsPlan.items || [];
    const total = Math.max(items.length, 1);
    let processed = 0;
    for (const item of items) {
      Cancel.check();
      const dst = path.join(newModsDir, item.action === 'upgrade' ? item.toFilename : item.filename);
      if (item.action === 'keep') {
        if (path.resolve(item.from) !== path.resolve(dst)) {
          try { if (!fs.existsSync(dst)) fs.copyFileSync(item.from, dst); } catch { /* ignore */ }
        }
        modsKept += 1;
      } else {
        emit('mods', 64 + Math.round((processed / total) * 24), `升级模组 ${item.toFilename}`);
        const oldResolved = path.resolve(item.from);
        const dstResolved = path.resolve(dst);
        if (oldResolved !== dstResolved && !shared && fs.existsSync(dstResolved)) {
          // 目标目录中已有同名文件（例如同名升级文件），覆盖
          try { fs.rmSync(dstResolved, { force: true }); } catch { /* ignore */ }
        }
        await H.download(item.file.url, dst, {
          sha512: item.file.hashes && item.file.hashes.sha512,
          sha1: item.file.hashes && item.file.hashes.sha1,
          size: item.file.size,
          retries: 3,
          onProgress: (p) => {
            const inner = p && p.total ? (p.received / p.total) : 0;
            emit('mods', 64 + Math.round(((processed + inner) / total) * 24), `下载 ${item.toFilename}`);
          },
        });
        modsUpgraded += 1;
        // 共享目录中需要移除旧文件名，避免同一模组两份加载
        if (shared && oldResolved !== dstResolved) {
          try { fs.rmSync(item.from, { force: true }); } catch { /* ignore */ }
        }
      }
      processed += 1;
    }
    // 不兼容模组：删除冲突项
    for (const c of (modsPlan.conflicts || [])) {
      Cancel.check();
      if (c.type !== 'mod') continue;
      const oldFile = path.join(oldModsDir, c.name);
      const newFile = path.join(newModsDir, c.name);
      if (shared) {
        try { if (fs.existsSync(oldFile)) { fs.rmSync(oldFile, { force: true }); modsRemoved += 1; } } catch { /* ignore */ }
      } else {
        try { if (fs.existsSync(newFile)) fs.rmSync(newFile, { force: true }); } catch { /* ignore */ }
        modsRemoved += 1;
      }
    }
  } else {
    // 不升级模组（或目标为原版）：原样复制模组
    const files = listJarNames(oldModsDir);
    if (files.length) P.ensureDir(newModsDir);
    for (const name of files) {
      Cancel.check();
      const src = path.join(oldModsDir, name);
      const dst = path.join(newModsDir, name);
      if (path.resolve(src) === path.resolve(dst)) { modsKept += 1; continue; }
      try { if (!fs.existsSync(dst)) fs.copyFileSync(src, dst); modsKept += 1; } catch { /* ignore */ }
    }
    if (upgradeMods && target.loader === 'vanilla' && files.length) {
      emit('mods', 82, '原版不支持模组，已原样保留模组文件');
    }
  }

  // 5) 清理旧版本（不保留时）
  let removedOld = false;
  emit('cleanup', 94, keepOld && newId !== current.id ? '保留升级前的版本' : '清理旧版本');
  if (newId !== current.id) {
    try {
      const cfgNow = S.getConfig();
      const meta = { ...(cfgNow.versionMeta || {}) };
      const oldMeta = meta[current.id];
      if (oldMeta && !meta[newId]) meta[newId] = { ...oldMeta };
      if (!keepOld) {
        delete meta[current.id];
        const fav = (cfgNow.favoriteVersions || []).filter((x) => x !== current.id);
        S.setConfig({ versionMeta: meta, favoriteVersions: fav });
        try { M.deleteVersion(current.id); removedOld = true; } catch { /* ignore */ }
        // 孤立版本目录里的旧文件不应残留；deleteVersion 已递归删除
      } else if (oldMeta) {
        S.setConfig({ versionMeta: meta });
      }
      // 保留升级前版本时，转移「喜欢」标记到新版本
      if (keepOld && (cfgNow.favoriteVersions || []).includes(current.id) && !(cfgNow.favoriteVersions || []).includes(newId)) {
        const cfg2 = S.getConfig();
        S.setConfig({ favoriteVersions: [...(cfg2.favoriteVersions || []), newId] });
      }
    } catch { /* ignore meta failure */ }
  }

  emit('done', 100, `${newId} 升级完成`);
  return {
    mode: 'upgrade',
    oldId: current.id,
    newId,
    oldGameVersion: current.gameVersion,
    newGameVersion: target.gameVersion,
    loader: target.loader,
    loaderVersion: target.loaderVersion,
    keptOld: Boolean(keepOld && newId !== current.id),
    removedOld,
    modsUpgraded,
    modsKept,
    modsRemoved,
    savesRemoved,
    conflictsRemoved: modsRemoved + savesRemoved,
  };
}

// ---------------- 组件信息 / Fabric API ----------------

async function components(versionId) {
  const cfg = S.getConfig();
  const v = versionInfo(versionId);
  const dir = P.versionGameDir(cfg, versionId);
  const mods = listJarNames(path.join(dir, 'mods'));
  const apiFiles = mods.filter((f) => /fabric[-_]?api/i.test(f));
  let apiVersion = '';
  if (apiFiles.length) {
    const m = /fabric[-_]?api[-_]?([0-9][0-9A-Za-z.+\-]*)?/i.exec(apiFiles[0]);
    apiVersion = m && m[1] ? m[1].replace(/\.jar$/i, '') : '已安装';
  }
  return {
    version: summarize(v),
    instanceDir: dir,
    modCount: mods.length,
    mods: mods.slice(0, 200),
    savesCount: countDirs(path.join(dir, 'saves')),
    fabricApi: { installed: apiFiles.length > 0, version: apiVersion, files: apiFiles },
    sharedData: !cfg.versionIsolation,
  };
}

async function installFabricApi(versionId, { onProgress } = {}) {
  const v = versionInfo(versionId);
  if (v.loader !== 'fabric' && v.loader !== 'quilt') {
    throw new Error('Fabric API 只能安装在 Fabric / Quilt 版本上');
  }
  if (!v.gameVersion) throw new Error('无法识别该版本的游戏版本');
  return Modrinth.install('P7dR8mSH', '', {
    gameVersion: v.gameVersion,
    loader: 'fabric',
    projectType: 'mod',
    withDependencies: false,
    selectedVersion: versionId,
    onProgress,
  });
}

async function removeFabricApi(versionId) {
  const cfg = S.getConfig();
  const v = versionInfo(versionId);
  const modsDir = path.join(P.versionGameDir(cfg, versionId), 'mods');
  const files = listJarNames(modsDir).filter((f) => /fabric[-_]?api/i.test(f));
  const removed = [];
  for (const f of files) {
    try { fs.rmSync(path.join(modsDir, f), { force: true }); removed.push(f); } catch { /* ignore */ }
  }
  if (!removed.length) throw new Error('没有找到已安装的 Fabric API');
  return { removed };
}

module.exports = {
  plan, upgrade, components, installFabricApi, removeFabricApi, readWorldSeed,
  _internal: { parseNbt, readWorldInfo, readWorldSeed, saveIncompatible, predictTargetId, versionInfo, listJarNames },
};
