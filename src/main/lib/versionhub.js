'use strict';

/**
 * 版本大菜单后端：版本文件夹列表、外部版本读取、整合包（.mrpack / .zip）导入。
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const P = require('./paths');
const S = require('./store');
const M = require('./mojang');
const Cancel = require('./cancel');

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
    let modifiedAt = 0;
    try { modifiedAt = fs.statSync(jsonFile).mtimeMs; } catch { /* ignore */ }
    out.push({
      id,
      gameVersion: M.inferGameVersionFast(id, json) || json.inheritsFrom || id,
      loader,
      loaderVersion: M.parseLoaderVersion(id, loader),
      type: json.type || 'release',
      javaMajor: json.javaVersion ? json.javaVersion.majorVersion : null,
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

function safeJoin(root, rel) {
  const base = path.resolve(root);
  const target = path.resolve(base, rel);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

async function importMrpack(zip, indexEntry, filePath, root, cfg, onProgress) {
  let index;
  try { index = JSON.parse(indexEntry.getData().toString('utf8')); } catch { throw new Error('整合包内的 modrinth.index.json 无法解析'); }
  const deps = index.dependencies || {};
  const gameVersion = String(deps.minecraft || '').trim();
  if (!gameVersion || !/^[0-9A-Za-z._-]+$/.test(gameVersion)) throw new Error('整合包没有指定有效的 Minecraft 版本');

  const I = require('./install');
  const H = require('./http');
  const report = (stage, percent, message) => {
    if (onProgress) onProgress({ stage: stage || 'pack', percent: Math.max(0, Math.min(100, percent)), message });
  };

  report('pack', 3, `检查基础版本 ${gameVersion}`);
  if (!M.isInstalled(gameVersion)) {
    report('pack', 5, `安装原版 ${gameVersion}`);
    await I.installVersion(gameVersion, {
      onProgress: (p) => report(p.stage === 'start' ? 'pack' : p.stage, Math.min(45, Math.round((p.percent || 0) * 0.4)), p.message),
    });
  }

  let loader = '';
  let loaderVersion = '';
  if (deps['fabric-loader']) { loader = 'fabric'; loaderVersion = String(deps['fabric-loader']); }
  else if (deps['quilt-loader']) { loader = 'quilt'; loaderVersion = String(deps['quilt-loader']); }
  else if (deps.neoforge) { loader = 'neoforge'; loaderVersion = String(deps.neoforge); }
  else if (deps.forge) { loader = 'forge'; loaderVersion = String(deps.forge); }

  let versionId = gameVersion;
  if (loader) {
    report('pack', 45, `安装加载器 ${loader} ${loaderVersion}`);
    const res = await I.installLoader(gameVersion, loader, loaderVersion, {
      onProgress: (p) => report(p.stage === 'start' ? 'pack' : p.stage, 45 + Math.min(33, Math.round((p.percent || 0) * 0.33)), p.message),
    });
    versionId = res.id;
  }

  const instanceDir = P.versionGameDir(cfg, versionId);
  P.ensureDir(instanceDir);

  const files = Array.isArray(index.files) ? index.files : [];
  let downloaded = 0;
  let skipped = 0;
  for (const f of files) {
    Cancel.check();
    if (!f) { skipped += 1; continue; }
    if (f.env && f.env.client === 'unsupported') { skipped += 1; continue; }
    const rel = String(f.path || '').replace(/\\/g, '/');
    const target = safeJoin(instanceDir, rel);
    const url = Array.isArray(f.downloads) ? f.downloads[0] : '';
    if (!target || !url) { skipped += 1; continue; }
    P.ensureDir(path.dirname(target));
    try {
      await H.download(url, target, { sha1: f.hashes && f.hashes.sha1, size: f.fileSize });
      downloaded += 1;
    } catch {
      skipped += 1;
    }
    report('pack', 78 + Math.round(((downloaded + skipped) / Math.max(1, files.length)) * 16), `下载整合包文件 ${downloaded + skipped}/${files.length}`);
  }

  let overrides = 0;
  for (const prefix of ['overrides/', 'client-overrides/']) {
    for (const entry of zip.getEntries()) {
      Cancel.check();
      let name = entry.entryName.replace(/\\/g, '/');
      if (!name.startsWith(prefix) || name.endsWith('/')) continue;
      const rel = name.slice(prefix.length);
      if (!rel || rel.startsWith('__MACOSX/') || rel.endsWith('.DS_Store')) continue;
      const target = safeJoin(instanceDir, rel);
      if (!target) continue;
      P.ensureDir(path.dirname(target));
      try { fs.writeFileSync(target, entry.getData()); overrides += 1; } catch { /* ignore */ }
    }
  }

  report('pack', 100, `整合包「${index.name || path.basename(filePath)}」导入完成`);
  return {
    kind: 'mrpack',
    name: index.name || path.basename(filePath),
    files: downloaded,
    overrides,
    skipped,
    gameVersion,
    loader: loader || 'vanilla',
    loaderVersion,
    versionId,
  };
}

async function importPack(filePath, { onProgress } = {}) {
  const cfg = S.getConfig();
  const root = path.resolve(cfg.gameDir);
  P.ensureDir(root);
  let zip;
  try { zip = new AdmZip(filePath); } catch { throw new Error('无法读取压缩包，可能文件损坏或格式不受支持'); }
  const entries = zip.getEntries();
  const indexEntry = entries.find((e) => e.entryName.replace(/\\/g, '/') === 'modrinth.index.json');
  if (indexEntry) return importMrpack(zip, indexEntry, filePath, root, cfg, onProgress);

  const names = entries.map((e) => e.entryName.replace(/\\/g, '/'));
  const hasMcPrefix = names.some((n) => n === '.minecraft/' || n.startsWith('.minecraft/'));
  let count = 0;
  for (const entry of entries) {
    let name = entry.entryName.replace(/\\/g, '/');
    if (!name || name.endsWith('/')) continue;
    if (hasMcPrefix) {
      if (!name.startsWith('.minecraft/')) continue;
      name = name.slice('.minecraft/'.length);
    }
    if (!name || name.startsWith('__MACOSX/') || name.endsWith('.DS_Store')) continue;
    const target = safeJoin(root, name);
    if (!target) continue;
    P.ensureDir(path.dirname(target));
    try { fs.writeFileSync(target, entry.getData()); count += 1; } catch { /* ignore */ }
  }
  if (onProgress) onProgress({ stage: 'pack', percent: 100, message: `已解压 ${count} 个文件` });
  return { kind: 'zip', name: path.basename(filePath), files: count, overrides: 0, skipped: 0, gameVersion: '', loader: 'vanilla', loaderVersion: '', versionId: '' };
}

module.exports = { listFolders, addFolder, removeFolder, importPack, samePath, dirSize };
