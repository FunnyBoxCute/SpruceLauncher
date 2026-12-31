'use strict';

/**
 * 导出整合包：
 *   - .mrpack：Modrinth 标准格式（modrinth.index.json + overrides/），本启动器与 PCL2 / HMCL / Prism / Modrinth App 等均可导入
 *   - .zip：通用压缩包（spruce-pack.json + mods/ config/ ...），本启动器可识别并还原加载器与游戏版本，其他启动器至少可当普通 mods 压缩包导入
 *
 * 只收集游戏内容（mods / config / 资源包 / 光影 / 可选存档等），不包含 logs、crash-reports、natives、libraries 等运行时文件。
 */

const fs = require('fs');
const path = require('path');
const P = require('./paths');
const M = require('./mojang');
const { getConfig } = require('./store');

const PACK_FORMAT_VERSION = 1;
const CORE_DIRS = ['mods', 'config', 'defaultconfigs', 'scripts', 'kubejs'];
const CORE_FILES = ['options.txt', 'optionsshaders.txt'];
const RES_DIRS = ['resourcepacks', 'shaderpacks'];
const SAVE_DIRS = ['saves'];
const SKIP_NAMES = new Set(['.ds_store', 'desktop.ini', 'thumbs.db']);

const LOADER_DEP_KEYS = {
  fabric: 'fabric-loader',
  quilt: 'quilt-loader',
  forge: 'forge',
  neoforge: 'neoforge',
};

function cleanLoaderVersion(loader, gameVersion, loaderVersion) {
  let lv = String(loaderVersion || '').trim();
  if (!lv) return '';
  if (loader === 'forge' && gameVersion && lv.startsWith(`${gameVersion}-`)) lv = lv.slice(String(gameVersion).length + 1);
  return lv;
}

/** mrpack 依赖表：minecraft + 对应加载器版本（vanilla 只写 minecraft） */
function loaderDependencies(loader, gameVersion, loaderVersion) {
  const deps = { minecraft: String(gameVersion || '') };
  const key = LOADER_DEP_KEYS[loader];
  const lv = cleanLoaderVersion(loader, gameVersion, loaderVersion);
  if (key && lv) deps[key] = lv;
  return deps;
}

/** 生成 modrinth.index.json 对象（files 为空，全部内容放进 overrides） */
function buildMrpackIndex({ name, versionId, gameVersion, loader, loaderVersion }) {
  return {
    formatVersion: 1,
    game: 'minecraft',
    versionId: String(versionId || '1.0.0'),
    name: String(name || '整合包'),
    summary: '由云杉启动器导出的整合包',
    files: [],
    dependencies: loaderDependencies(loader, gameVersion, loaderVersion),
  };
}

/** 生成通用 zip 的 spruce-pack.json 对象 */
function buildSprucePackMeta({ name, versionId, gameVersion, loader, loaderVersion }) {
  return {
    format: 'spruce-pack',
    formatVersion: PACK_FORMAT_VERSION,
    name: String(name || '整合包'),
    versionId: String(versionId || '1.0.0'),
    gameVersion: String(gameVersion || ''),
    loader: loader || 'vanilla',
    loaderVersion: cleanLoaderVersion(loader, gameVersion, loaderVersion) || String(loaderVersion || ''),
    createdAt: new Date().toISOString(),
  };
}

function sanitizeFileName(s, fallback = '整合包') {
  let v = String(s || '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/[. ]+$/g, '').trim();
  if (!v) v = fallback;
  if (v.length > 80) v = v.slice(0, 80).replace(/[. ]+$/g, '');
  return v;
}

function normalizePackVersion(v) {
  const s = String(v || '').trim();
  return s || '1.0.0';
}

function findInstalledVersion(versionId) {
  const id = String(versionId || '').trim();
  if (!id) throw new Error('请选择要导出的版本');
  const v = M.listInstalled().find((x) => x.id === id);
  if (!v) throw new Error(`版本 ${id} 不存在或未安装`);
  return v;
}

function versionContext(versionId) {
  const v = findInstalledVersion(versionId);
  return {
    versionId: v.id,
    gameVersion: v.gameVersion || v.id,
    loader: v.loader || 'vanilla',
    loaderVersion: v.loaderVersion || '',
    name: v.id,
    instanceDir: P.versionGameDir(getConfig(), v.id),
  };
}

/** 导出前信息：给弹窗展示统计 */
function info(versionId) {
  const ctx = versionContext(versionId);
  const countIn = (dir) => {
    try {
      const abs = path.join(ctx.instanceDir, dir);
      if (!fs.existsSync(abs)) return 0;
      return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')).length;
    } catch { return 0; }
  };
  return {
    ...ctx,
    modsCount: countIn('mods'),
    savesCount: countIn('saves'),
    resourcePacksCount: countIn('resourcepacks'),
    shaderPacksCount: countIn('shaderpacks'),
  };
}

function walkCollect(rootDir, relDir, out) {
  const absDir = path.join(rootDir, relDir);
  let items;
  try { items = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
  for (const it of items) {
    if (it.name === '__MACOSX' || SKIP_NAMES.has(it.name.toLowerCase())) continue;
    const rel = `${relDir}/${it.name}`.replace(/\\/g, '/');
    const abs = path.join(absDir, it.name);
    if (it.isDirectory()) {
      walkCollect(rootDir, rel, out);
    } else if (it.isFile()) {
      let size = 0;
      try { size = fs.statSync(abs).size; } catch { continue; }
      out.push({ rel, abs, size });
    }
  }
}

/** 收集要打进整合包的文件列表（全部使用 / 分隔的相对路径） */
function collectPackFiles(ctx, opts = {}) {
  const includeSaves = Boolean(opts.includeSaves);
  const includeRes = opts.includeResourcepacks !== false;
  const dirs = [...CORE_DIRS];
  if (includeRes) dirs.push(...RES_DIRS);
  if (includeSaves) dirs.push(...SAVE_DIRS);
  const out = [];
  for (const d of dirs) walkCollect(ctx.instanceDir, d, out);
  for (const f of CORE_FILES) {
    const abs = path.join(ctx.instanceDir, f);
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) out.push({ rel: f, abs, size: fs.statSync(abs).size });
    } catch { /* ignore */ }
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

function ensureExt(dest, format) {
  const ext = format === 'zip' ? '.zip' : '.mrpack';
  const s = String(dest || '').trim();
  if (!s) throw new Error('没有指定导出位置');
  return s.toLowerCase().endsWith(ext) ? s : `${s}${ext}`;
}

async function exportPack(versionId, opts = {}, hooks = {}) {
  const onProgress = typeof hooks.onProgress === 'function' ? hooks.onProgress : () => {};
  const ctx = versionContext(versionId);
  const format = opts.format === 'zip' ? 'zip' : 'mrpack';
  const packName = String(opts.name || '').trim() || ctx.versionId;
  const packVersion = normalizePackVersion(opts.version);
  const dest = ensureExt(opts.outputPath, format);
  const files = collectPackFiles(ctx, opts);
  const totalBytes = files.reduce((s, f) => s + f.size, 0);
  const report = (percent, message) => onProgress({ percent: Math.max(0, Math.min(100, Math.round(percent))), message, format });

  report(1, `正在整理 ${files.length} 个文件…`);
  P.ensureDir(path.dirname(dest));
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  if (format === 'mrpack') {
    const index = buildMrpackIndex({
      name: packName, versionId: packVersion, gameVersion: ctx.gameVersion,
      loader: ctx.loader, loaderVersion: ctx.loaderVersion,
    });
    zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index, null, 2), 'utf8'));
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      const rel = `overrides/${f.rel}`;
      const dir = path.posix.dirname(rel);
      zip.addLocalFile(f.abs, dir === '.' ? '' : dir, path.posix.basename(rel));
      if (i % 10 === 0) {
        report(2 + (i / Math.max(1, files.length)) * 88, `正在打包 ${i + 1}/${files.length}：${path.posix.basename(f.rel)}`);
        await new Promise((r) => setImmediate(r));
      }
    }
  } else {
    const meta = buildSprucePackMeta({
      name: packName, versionId: packVersion, gameVersion: ctx.gameVersion,
      loader: ctx.loader, loaderVersion: ctx.loaderVersion,
    });
    zip.addFile('spruce-pack.json', Buffer.from(JSON.stringify(meta, null, 2), 'utf8'));
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      const dir = path.posix.dirname(f.rel);
      zip.addLocalFile(f.abs, dir === '.' ? '' : dir, path.posix.basename(f.rel));
      if (i % 10 === 0) {
        report(2 + (i / Math.max(1, files.length)) * 88, `正在打包 ${i + 1}/${files.length}：${path.posix.basename(f.rel)}`);
        await new Promise((r) => setImmediate(r));
      }
    }
  }
  report(92, '正在写入压缩包…');
  await new Promise((r) => setImmediate(r));
  if (typeof zip.writeZipPromise === 'function') await zip.writeZipPromise(dest);
  else zip.writeZip(dest);
  let bytes = 0;
  try { bytes = fs.statSync(dest).size; } catch { /* ignore */ }
  report(100, `已导出到 ${dest}`);
  return {
    canceled: false,
    path: dest,
    format,
    name: packName,
    versionId: packVersion,
    gameVersion: ctx.gameVersion,
    loader: ctx.loader,
    loaderVersion: ctx.loaderVersion,
    files: files.length,
    sourceBytes: totalBytes,
    bytes,
  };
}

module.exports = {
  buildMrpackIndex,
  buildSprucePackMeta,
  loaderDependencies,
  sanitizeFileName,
  normalizePackVersion,
  info,
  collectPackFiles,
  exportPack,
};
