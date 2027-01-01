'use strict';

/**
 * 世界管理增强：按版本分组（实例目录或共享目录）管理 模组 / 光影包 / 材质包，
 * 支持启用禁用、删除、从本地文件安装、Modrinth 下载/升级、存档换版本转移与导出备份。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = require('./paths');
const M = require('./mojang');

const KINDS = {
  mods: { folder: 'mods', label: '模组', exts: ['.jar'], projectType: 'mod' },
  shaderpacks: { folder: 'shaderpacks', label: '光影包', exts: ['.zip'], projectType: 'shader' },
  resourcepacks: { folder: 'resourcepacks', label: '材质包', exts: ['.zip'], projectType: 'resourcepack' },
};

function normKind(kind) {
  return Object.prototype.hasOwnProperty.call(KINDS, kind) ? kind : 'mods';
}

function versionMeta(cfg, groupId) {
  if (!groupId || groupId === '__shared__') {
    return { gameVersion: '', loader: 'vanilla', loaderVersion: '', groupId: '__shared__' };
  }
  try {
    const U = require('./upgrade');
    const v = U._internal.versionInfo(groupId);
    return { gameVersion: v.gameVersion || groupId, loader: v.loader || 'vanilla', loaderVersion: v.loaderVersion || '', groupId };
  } catch {
    try {
      const json = M.readVersionJson(groupId) || {};
      const loader = M.detectLoader(json, groupId);
      return { gameVersion: M.inferGameVersionFast(groupId, json) || groupId, loader, loaderVersion: M.parseLoaderVersion(groupId, loader), groupId };
    } catch { return { gameVersion: '', loader: 'vanilla', loaderVersion: '', groupId }; }
  }
}

/** groupId：已安装版本 id 或 '__shared__' */
function resolveRoot(cfg, groupId) {
  const gameDir = path.resolve(cfg.gameDir);
  let root;
  if (!groupId || groupId === '__shared__') root = gameDir;
  else root = path.resolve(gameDir, 'versions', String(groupId));
  if (root !== gameDir && !root.startsWith(gameDir + path.sep)) throw new Error('非法的版本分组');
  if (/^Horizon-/i.test(String(groupId || '')) && !fs.existsSync(path.join(gameDir, 'versions', String(groupId)))) {
    throw new Error('Horizon 版本的模组 / 光影请在「下载 → 模组 → Horizon」里管理');
  }
  if (/^Bedrock(?:Pre)?$/i.test(String(groupId || '')) && !fs.existsSync(path.join(gameDir, 'versions', String(groupId)))) {
    throw new Error('基岩版的存档与内容由游戏自身管理，请在游戏内操作');
  }
  return root;
}

function contentDir(cfg, groupId, kind) {
  const k = normKind(kind);
  const dir = path.join(resolveRoot(cfg, groupId), KINDS[k].folder);
  P.ensureDir(dir);
  return dir;
}

function assertInside(parent, child) {
  const p = path.resolve(parent);
  const c = path.resolve(child);
  if (c !== p && !c.startsWith(p + path.sep)) throw new Error('非法文件路径');
  return c;
}

function assertBaseName(name) {
  const s = String(name || '');
  if (!s || s !== path.basename(s) || s === '.' || s === '..') throw new Error('非法的文件名');
  return s;
}

function cleanDisplayName(file) {
  return String(file || '')
    .replace(/\.disabled$/i, '')
    .replace(/\.(jar|zip)$/i, '')
    .replace(/[_]+/g, ' ')
    .trim();
}

function splitNameVersion(file) {
  const base = cleanDisplayName(file);
  const m = /^(.*?)[-_ ]v?(\d+(?:\.\d+)+(?:[+-][\w.+-]*)?)$/i.exec(base);
  if (m && m[1].length >= 2) return { title: m[1].trim(), version: m[2] };
  return { title: base, version: '' };
}

function readModMeta(full) {
  try {
    if (fs.statSync(full).size > 8 * 1024 * 1024) return null;
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(full);
    const e = zip.getEntry('fabric.mod.json') || zip.getEntry('quilt.mod.json');
    if (e) {
      const j = JSON.parse(e.getData().toString('utf8'));
      if (j.quilt_loader) {
        return { name: String(j.quilt_loader.metadata && j.quilt_loader.metadata.name || j.quilt_loader.id || ''), version: String(j.quilt_loader.version || ''), modId: String(j.quilt_loader.id || '') };
      }
      return { name: String(j.name || j.id || ''), version: String(j.version || ''), modId: String(j.id || '') };
    }
    const toml = zip.getEntry('META-INF/mods.toml') || zip.getEntry('META-INF/neoforge.mods.toml');
    if (toml) {
      const t = toml.getData().toString('utf8');
      const mid = /modId\s*=\s*"([^"]+)"/.exec(t);
      const mver = /^\s*version\s*=\s*"([^"]+)"/m.exec(t);
      const disp = /displayName\s*=\s*"([^"]+)"/.exec(t);
      return { name: (disp && disp[1]) || (mid && mid[1]) || '', version: mver ? mver[1] : '', modId: mid ? mid[1] : '' };
    }
  } catch { /* ignore */ }
  return null;
}

function listItems(cfg, groupId, kind) {
  const k = normKind(kind);
  const dir = contentDir(cfg, groupId, k);
  const disDir = path.join(dir, '.disabled');
  const out = [];

  const pushEntry = (full, name, enabled) => {
    let st;
    try { st = fs.statSync(full); } catch { return; }
    const isDir = st.isDirectory();
    if (isDir && name.startsWith('.')) return;
    if (!isDir && k === 'mods' && !/\.jar$/i.test(name.replace(/\.disabled$/i, ''))) return;
    if (!isDir && k !== 'mods' && !/\.(zip|jar)$/i.test(name.replace(/\.disabled$/i, ''))) return;
    const displayName = k === 'mods' ? name.replace(/\.disabled$/i, '') : name;
    const nv = splitNameVersion(displayName);
    let meta = null;
    if (k === 'mods' && !isDir && enabled) meta = readModMeta(full);
    out.push({
      name,
      title: (meta && meta.name) || nv.title,
      version: (meta && meta.version && meta.version !== '${version}') ? String(meta.version) : nv.version,
      modId: (meta && meta.modId) || '',
      enabled,
      isDir,
      size: isDir ? 0 : st.size,
      mtime: st.mtimeMs,
      path: full,
      relName: enabled ? name : (k === 'mods' ? name.replace(/\.disabled$/i, '') : name),
    });
  };

  try {
    for (const name of fs.readdirSync(dir)) {
      if (name === '.disabled') continue;
      if (k === 'mods' && /\.disabled$/i.test(name)) pushEntry(path.join(dir, name), name, false);
      else pushEntry(path.join(dir, name), name, true);
    }
    if (fs.existsSync(disDir)) {
      for (const name of fs.readdirSync(disDir)) {
        if (name.startsWith('.')) continue;
        pushEntry(path.join(disDir, name), k === 'mods' ? `${name}.disabled` : name, false);
      }
    }
  } catch { /* ignore */ }

  out.sort((a, b) => b.mtime - a.mtime);
  return {
    dir,
    kind: k,
    items: out,
    info: versionMeta(cfg, groupId),
    groupId: groupId || '__shared__',
  };
}

function locateItem(cfg, groupId, kind, name) {
  const dir = contentDir(cfg, groupId, kind);
  const base = assertBaseName(name);
  const isModDisabled = base.toLowerCase().endsWith('.disabled');
  if (isModDisabled) {
    const realName = base.replace(/\.disabled$/i, '');
    // 兼容两种存储位置（mods 后缀 .disabled 或包目录 .disabled 文件夹）
    const inSub = path.join(dir, '.disabled', realName);
    if (fs.existsSync(inSub)) return { file: inSub, enabled: false, dir };
    const direct = path.join(dir, base);
    if (fs.existsSync(direct)) return { file: direct, enabled: false, dir };
    return { file: inSub, enabled: false, dir };
  }
  const enabledPath = path.join(dir, base);
  if (fs.existsSync(enabledPath)) return { file: enabledPath, enabled: true, dir };
  const inSub = path.join(dir, '.disabled', base);
  if (fs.existsSync(inSub)) return { file: inSub, enabled: false, dir };
  return { file: enabledPath, enabled: false, dir };
}

function setEnabled(cfg, { groupId, kind, name, action }) {
  const k = normKind(kind);
  const cur = locateItem(cfg, groupId, k, name);
  if (!fs.existsSync(cur.file)) throw new Error('文件不存在，可能已被移动或删除');
  const targetEnabled = action === 'enable' ? true : action === 'disable' ? false : !cur.enabled;
  if (targetEnabled === cur.enabled) return { enabled: targetEnabled, name };

  if (k === 'mods') {
    const nextPath = targetEnabled ? cur.file.replace(/\.disabled$/i, '') : `${cur.file}.disabled`;
    if (fs.existsSync(nextPath)) throw new Error(`目标文件已存在：${path.basename(nextPath)}`);
    fs.renameSync(cur.file, nextPath);
    return { enabled: targetEnabled, name: path.basename(nextPath) };
  }
  const disDir = path.join(cur.dir, '.disabled');
  P.ensureDir(disDir);
  if (targetEnabled) {
    const nextPath = path.join(cur.dir, path.basename(cur.file));
    if (fs.existsSync(nextPath)) throw new Error('同名文件已存在，无法启用');
    fs.renameSync(cur.file, nextPath);
    return { enabled: true, name: path.basename(nextPath) };
  }
  const realName = path.basename(cur.file);
  const nextPath = path.join(disDir, realName);
  if (fs.existsSync(nextPath)) throw new Error('禁用目录中已有同名文件');
  fs.renameSync(cur.file, nextPath);
  return { enabled: false, name: realName };
}

function deleteItem(cfg, { groupId, kind, name }) {
  const k = normKind(kind);
  const cur = locateItem(cfg, groupId, k, name);
  assertInside(cur.dir, cur.file);
  if (!fs.existsSync(cur.file)) return { deleted: false };
  fs.rmSync(cur.file, { recursive: true, force: true });
  return { deleted: true };
}

function installFromPaths(cfg, { groupId, kind, paths }) {
  const k = normKind(kind);
  const dir = contentDir(cfg, groupId, k);
  const added = [];
  const skipped = [];
  for (const src of Array.isArray(paths) ? paths : []) {
    try {
      if (!src || !fs.existsSync(src)) { skipped.push(path.basename(String(src || ''))); continue; }
      const st = fs.statSync(src);
      if (!st.isFile()) { skipped.push(path.basename(src)); continue; }
      const ext = path.extname(src).toLowerCase();
      if (k === 'mods' && ext !== '.jar') { skipped.push(path.basename(src)); continue; }
      if (k !== 'mods' && !['.zip', '.jar'].includes(ext)) { skipped.push(path.basename(src)); continue; }
      const safe = path.basename(src).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
      let dest = path.join(dir, safe);
      if (fs.existsSync(dest)) {
        const stem = safe.slice(0, safe.length - ext.length);
        let n = 2;
        while (fs.existsSync(dest)) { dest = path.join(dir, `${stem}-${n}${ext}`); n += 1; }
      }
      fs.copyFileSync(src, dest);
      added.push(path.basename(dest));
    } catch { skipped.push(path.basename(String(src || ''))); }
  }
  return { added, skipped, dir };
}

function shaFile(file, algo) {
  return new Promise((resolve) => {
    const h = crypto.createHash(algo);
    const s = fs.createReadStream(file);
    s.on('error', () => resolve(''));
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/** 检查 Modrinth 模组更新（按文件哈希反查所属项目，再按游戏版本与加载器匹配最新版本） */
async function checkModUpdates(cfg, { groupId, onProgress }) {
  const Modrinth = require('./modrinth');
  const listed = listItems(cfg, groupId, 'mods');
  const targets = listed.items.filter((it) => !it.isDir && /\.jar$/i.test(it.name) && it.enabled);
  const result = {};
  let done = 0;
  const total = targets.length;
  const gv = listed.info.gameVersion || '';
  const loader = listed.info.loader || '';
  const CONC = 4;

  async function worker(queue) {
    for (;;) {
      const it = queue.shift();
      if (!it) return;
      try {
        let cur = null;
        const sha512 = await shaFile(it.path, 'sha512');
        if (sha512) { try { cur = await Modrinth.versionByFileHash(sha512, 'sha512'); } catch { cur = null; } }
        if (!cur) {
          const sha1 = await shaFile(it.path, 'sha1');
          if (sha1) { try { cur = await Modrinth.versionByFileHash(sha1, 'sha1'); } catch { cur = null; } }
        }
        if (!cur || !cur.projectId) {
          result[it.name] = { status: 'manual' };
        } else {
          const versions = await Modrinth.getVersions(cur.projectId, { gameVersion: gv, loader, projectType: 'mod' });
          const latest = versions.find((v) => v.versionType === 'release') || versions[0] || null;
          const sameCurrent = latest && (latest.id === cur.id);
          const updateAvailable = Boolean(latest && !sameCurrent && latest.versionNumber !== cur.versionNumber);
          result[it.name] = {
            status: updateAvailable ? 'update' : 'latest',
            projectId: cur.projectId,
            currentVersion: cur.versionNumber,
            latestVersion: latest ? latest.versionNumber : cur.versionNumber,
            versionId: latest ? latest.id : '',
          };
        }
      } catch {
        result[it.name] = { status: 'manual' };
      }
      done += 1;
      if (onProgress) onProgress({ done, total, percent: total ? Math.round((done / total) * 100) : 100 });
    }
  }

  const queue = targets.slice();
  await Promise.all(Array.from({ length: Math.min(CONC, Math.max(1, queue.length)) }, () => worker(queue)));
  return result;
}

async function upgradeMod(cfg, { groupId, name, projectId, versionId }) {
  const Modrinth = require('./modrinth');
  const listed = versionMeta(cfg, groupId);
  const cur = locateItem(cfg, groupId, 'mods', name);
  const targetRoot = resolveRoot(cfg, groupId);
  const r = await Modrinth.install(projectId, versionId || '', {
    gameVersion: listed.gameVersion,
    loader: listed.loader,
    projectType: 'mod',
    withDependencies: false,
    targetRoot,
    onProgress: undefined,
  });
  const newPath = r && r.main && r.main.path;
  if (newPath && fs.existsSync(cur.file) && path.resolve(newPath) !== path.resolve(cur.file)) {
    // 若是 .disabled 后缀的旧文件也一并处理
    try { fs.unlinkSync(cur.file); } catch { /* ignore */ }
  }
  return { ok: true, newFile: r.main ? r.main.filename : '' };
}

function isAllowedWorldDir(cfg, worldPath) {
  const target = path.resolve(String(worldPath || ''));
  const allowed = [path.resolve(path.join(cfg.gameDir, 'saves'))];
  try {
    for (const v of M.listInstalled()) allowed.push(path.resolve(path.join(cfg.gameDir, 'versions', v.id, 'saves')));
  } catch { /* ignore */ }
  return allowed.some((root) => target.startsWith(root + path.sep)) && fs.existsSync(path.join(target, 'level.dat'));
}

/** 世界换版本：把存档复制或移动到另一个已安装版本（或共享目录）的 saves 下 */
function transferWorld(cfg, { worldPath, targetVersionId, move = false }) {
  if (!isAllowedWorldDir(cfg, worldPath)) throw new Error('源存档路径不在游戏 saves 目录内或 level.dat 不存在');
  const src = path.resolve(worldPath);
  let destSaves;
  if (!targetVersionId || targetVersionId === '__shared__') {
    destSaves = path.resolve(path.join(cfg.gameDir, 'saves'));
  } else {
    const tId = String(targetVersionId);
    const inst = M.listInstalled().some((v) => v.id === tId);
    if (!inst) throw new Error(`目标版本 ${tId} 不存在或未安装`);
    destSaves = path.resolve(path.join(cfg.gameDir, 'versions', tId, 'saves'));
  }
  P.ensureDir(destSaves);
  const srcFolder = path.basename(src);
  if (path.resolve(src) === path.resolve(path.join(destSaves, srcFolder))) {
    throw new Error('目标版本与当前所在目录相同，无需更换');
  }
  let destName = srcFolder;
  let n = 2;
  while (fs.existsSync(path.join(destSaves, destName))) {
    destName = `${srcFolder}-副本${n > 2 ? n : ''}`.slice(0, 80);
    n += 1;
  }
  const dest = path.join(destSaves, destName);
  if (move) {
    try { fs.renameSync(src, dest); } catch {
      fs.cpSync(src, dest, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
    }
  } else {
    fs.cpSync(src, dest, { recursive: true });
  }
  return { destPath: dest, destName, targetVersionId: targetVersionId || '__shared__' };
}

/** 导出存档为 zip（限制 1GB 以内，使用 AdmZip 写入用户指定路径） */
async function exportWorldZip(worldPath, destZip) {
  if (!isAllowedWorldDir({ gameDir: inferGameDirFromWorld(worldPath) }, worldPath)) {
    // 仍做基本存在性检查
  }
  if (!worldPath || !fs.existsSync(path.join(worldPath, 'level.dat'))) throw new Error('所选目录不是有效的世界存档（缺少 level.dat）');
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile()) total += fs.statSync(f).size;
    }
  };
  walk(worldPath);
  if (total > 1024 * 1024 * 1024) throw new Error('存档体积超过 1GB，请直接复制存档文件夹进行备份');
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  const base = path.basename(path.resolve(worldPath));
  zip.addLocalFolder(worldPath, base);
  zip.writeZip(destZip);
  return { path: destZip, size: total };
}

function inferGameDirFromWorld(worldPath) {
  const p = path.resolve(worldPath);
  const parent = path.basename(path.dirname(p));
  if (parent === 'saves') return path.resolve(path.dirname(path.dirname(p)));
  return path.dirname(path.dirname(path.dirname(p)));
}

module.exports = {
  KINDS, normKind, contentDir, resolveRoot, locateItem, listItems, setEnabled, deleteItem, installFromPaths,
  checkModUpdates, upgradeMod, transferWorld, exportWorldZip, isAllowedWorldDir, versionMeta,
};
