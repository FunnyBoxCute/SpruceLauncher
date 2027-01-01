'use strict';

/**
 * 版本大菜单后端：版本文件夹列表、外部版本读取、整合包导入（解析逻辑见 dropimport.js）。
 */
const fs = require('fs');
const Legacy = require('./legacy');
const path = require('path');
const P = require('./paths');
const S = require('./store');
const M = require('./mojang');

function samePath(a, b) {
  if (!a || !b) return false;
  return path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
}

function readIcon(dir) {
  for (const name of ['icon.png', 'icon.jpg', 'icon.jpeg', 'icon.webp']) {
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || !st.size || st.size > 128 * 1024) continue;
      const ext = path.extname(name).slice(1).toLowerCase();
      const mime = ext === 'jpg' ? 'jpeg' : ext;
      return `data:image/${mime};base64,${fs.readFileSync(file).toString('base64')}`;
    } catch { /* ignore */ }
  }
  return '';
}

function dirSize(dir, limit = 1600) {
  let total = 0;
  let count = 0;
  const stack = [dir];
  while (stack.length && count < limit) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (count >= limit) break;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else {
        try { total += fs.statSync(full).size; count += 1; } catch { /* ignore */ }
      }
    }
  }
  return total;
}

function countSubDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
  } catch { return 0; }
}

function countFiles(dir, ext) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && (!ext || e.name.toLowerCase().endsWith(ext))).length;
  } catch { return 0; }
}

function readExternalVersions(root) {
  try { M.migrateLoaderNames(root); } catch { /* 迁移失败时保持原样 */ }
  const versionsRoot = path.join(root, 'versions');
  if (!fs.existsSync(versionsRoot)) return [];
  const out = [];
  let entries;
  try { entries = fs.readdirSync(versionsRoot, { withFileTypes: true }); } catch { return []; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const id = e.name;
    const dir = path.join(versionsRoot, id);
    const jsonFile = path.join(dir, `${id}.json`);
    if (!fs.existsSync(jsonFile)) continue;
    let json;
    try { json = JSON.parse(fs.readFileSync(jsonFile, 'utf8')); } catch { continue; }
    const loader = M.detectLoader(json, id);
    const gv = M.inferGameVersionFast(id, json) || json.inheritsFrom || id;
    let modifiedAt = 0;
    try { modifiedAt = fs.statSync(jsonFile).mtimeMs; } catch { /* ignore */ }
    out.push({
      id,
      gameVersion: gv,
      loader,
      loaderVersion: M.parseLoaderVersion(id, loader) || M.loaderVersionFromJson(json, loader, gv),
      type: json.type || 'release',
      javaMajor: Legacy.effectiveJavaMajor(id, json, null),
      installed: true,
      modifiedAt,
      path: dir,
    });
  }
  out.sort((a, b) => b.modifiedAt - a.modifiedAt);
  return out;
}

function enrichVersions(list, root, isMain, cfg) {
  return list.map((v) => {
    const dir = v.path || P.versionDir(root, v.id);
    // 版本隔离开启时运行时目录是 versions/<id>，关闭时共用根目录
    const dataDir = isMain && cfg.versionIsolation === false ? root : dir;
    return {
      ...v,
      path: dir,
      root,
      external: !isMain,
      icon: readIcon(dir),
      savesCount: countSubDirs(path.join(dataDir, 'saves')),
      modsCount: countFiles(path.join(dataDir, 'mods'), '.jar'),
      size: dirSize(dir),
    };
  });
}

function listFolders() {
  const cfg = S.getConfig();
  const mainRoot = path.resolve(cfg.gameDir);
  const folders = [];
  let mainVersions = [];
  try { mainVersions = M.listInstalled(); } catch { mainVersions = []; }
  folders.push({
    key: 'main',
    path: mainRoot,
    label: '游戏目录',
    kind: 'main',
    removable: false,
    exists: fs.existsSync(mainRoot),
    versions: enrichVersions(mainVersions, mainRoot, true, cfg),
  });

  const official = path.resolve(path.join(P.appData(), '.minecraft'));
  if (fs.existsSync(official) && !samePath(official, mainRoot)) {
    folders.push({
      key: 'official',
      path: official,
      label: '官方启动器文件夹',
      kind: 'official',
      removable: false,
      exists: true,
      versions: enrichVersions(readExternalVersions(official), official, false, cfg),
    });
  }

  for (const f of Array.isArray(cfg.versionFolders) ? cfg.versionFolders : []) {
    const p = String((f && f.path) || '').trim();
    if (!p) continue;
    if (folders.some((x) => samePath(x.path, p))) continue;
    const root = path.resolve(p);
    const exists = fs.existsSync(root);
    folders.push({
      key: `custom:${root}`,
      path: root,
      label: String((f && f.label) || '').trim() || path.basename(root) || root,
      kind: 'custom',
      removable: true,
      exists,
      versions: exists ? enrichVersions(readExternalVersions(root), root, false, cfg) : [],
    });
  }
  // 实验性：基岩版虚拟版本（正式版 Bedrock / 预览版 BedrockPre）不依附某个游戏目录，切换任何版本列表都显示
  if (process.platform === 'win32' && cfg.bedrockAsVersion) {
    let b = null;
    try { b = require('./bedrock').cachedStatus(); } catch { b = null; }
    const cat = Number(b && b.cachedAt) || 0;
    const virtuals = [];
    if (b && b.installed) virtuals.push({ id: 'Bedrock', version: String(b.version || '') });
    if (b && b.preview && b.preview.installed) virtuals.push({ id: 'BedrockPre', version: String(b.preview.version || '') });
    for (const f of folders) {
      if (f.kind === 'main') continue; // 主目录由 M.listInstalled() 提供，避免重复
      for (const vi of virtuals) {
        if (f.versions.some((v) => v.id === vi.id)) continue;
        f.versions = [{
          id: vi.id, gameVersion: vi.version, loader: 'bedrock', loaderVersion: '', type: 'release',
          javaMajor: null, installed: true, modifiedAt: cat,
          path: '', virtual: 'bedrock', external: false, root: mainRoot,
          icon: '', savesCount: 0, modsCount: 0, size: 0,
        }].concat(f.versions);
      }
    }
  }
  // Horizon 版本登记在全局，切换任何版本文件夹都显示
  try {
    const HZ = require('./horizon');
    const hzList = HZ.registryList();
    for (const f of folders) {
      if (f.kind === 'main') continue;
      for (const h of hzList) {
        if (f.versions.some((v) => v.id === h.id)) continue;
        f.versions = [{
          id: h.id, gameVersion: String(h.game || '26.4.1'), loader: 'horizon', loaderVersion: String(h.date || ''),
          type: 'release', javaMajor: null, installed: true, modifiedAt: Number(h.modifiedAt) || 0,
          path: '', virtual: 'horizon', external: false, root: mainRoot,
          icon: '', savesCount: 0, modsCount: 0, size: 0,
        }].concat(f.versions);
      }
    }
  } catch { /* ignore */ }
  return { main: mainRoot, official, folders };
}

function addFolder(dirPath, { create = false } = {}) {
  const cfg = S.getConfig();
  const raw = String(dirPath || '').trim();
  if (!raw) throw new Error('没有选择文件夹');
  const target = path.resolve(raw);
  if (create) {
    P.ensureDir(target);
    for (const sub of ['versions', 'saves', 'mods', 'config']) P.ensureDir(path.join(target, sub));
  }
  if (!fs.existsSync(target)) throw new Error('文件夹不存在');
  if (samePath(target, cfg.gameDir)) throw new Error('这就是当前游戏目录');
  const list = Array.isArray(cfg.versionFolders) ? cfg.versionFolders.slice() : [];
  if (list.some((f) => samePath(f.path, target))) throw new Error('这个文件夹已在列表中');
  const label = path.basename(target) || target;
  list.push({ path: target, label });
  S.setConfig({ versionFolders: list.slice(0, 20) });
  return { path: target, label };
}

function removeFolder(dirPath) {
  const cfg = S.getConfig();
  const target = String(dirPath || '').trim();
  const list = (Array.isArray(cfg.versionFolders) ? cfg.versionFolders : []).filter((f) => !samePath(f.path, target));
  S.setConfig({ versionFolders: list });
  return true;
}

/**
 * 整合包导入统一走 dropimport：支持 Modrinth .mrpack、CurseForge manifest、HMCL、MultiMC、MCBBS、
 * PCL 压缩包与普通 .minecraft 压缩包；自动安装兼容原版与加载器并创建独立命名的实例目录。
 */
async function importPack(filePath, { onProgress, instanceName } = {}) {
  const DropImport = require('./dropimport');
  return DropImport.importPack(filePath, { onProgress, instanceName });
}

module.exports = { listFolders, addFolder, removeFolder, importPack, samePath, dirSize };
