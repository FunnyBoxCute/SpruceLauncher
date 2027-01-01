'use strict';

/**
 * Beta模式（实验性）：1.7 之前版本（Beta / Alpha / Infdev / Classic / 1.0–1.6.4 及同时期快照）的兼容支持。
 *
 * 远古版本与新版启动流程有几处关键差异：
 *  - 图标与声音来自资源索引（pre-1.6 为 map_to_resources，1.6.x 为 legacy 虚拟目录），
 *    且来源对象在 assets/objects 里按哈希存放，需要展开成旧版认识的目录结构；
 *  - pre-1.6 版本会在当前游戏目录下直接找 resources/（icons、newsound、sound、music、streaming…），
 *    找不到时还会去访问早已下线的 s3.amazonaws.com/MinecraftResources；
 *  - 这些版本必须使用 Java 8。
 */

const fs = require('fs');
const path = require('path');
const P = require('./paths');
const H = require('./http');
const Cancel = require('./cancel');
const { getConfig } = require('./store');

const RESOURCES_BASE = 'https://resources.download.minecraft.net';
const PRE_17_TIME = Date.parse('2013-10-25T00:00:00Z'); // 1.7 正式版发布日：早于此日的版本即 1.7 之前

// 第三方启动器（PCL 等）导出的远古版本档案可能没有 assetIndex：按官方 index 地址兜底补齐图标 / 声音资源
const LEGACY_INDEX_FALLBACK = {
  'pre-1.6': { url: 'https://launchermeta.mojang.com/v1/packages/3d8e55480977e32acd9844e545177e69a52f594b/pre-1.6.json', sha1: '3d8e55480977e32acd9844e545177e69a52f594b', size: 74091 },
  legacy: { url: 'https://launchermeta.mojang.com/v1/packages/770572e819335b6c0a053f8378ad88eda189fc14/legacy.json', sha1: '770572e819335b6c0a053f8378ad88eda189fc14', size: 109634 },
};

// 判断是否为 1.7 之前的版本（Beta / Alpha / Infdev / Classic / rd / 1.0–1.6.x / 1.7 前快照 / 加载器基于它们的分支）
function isLegacyVersion(versionId, data) {
  const id = String(versionId || '').trim();
  const json = data || {};
  // 自定义命名的实例：档案里记录了来源原版版本
  const base = json._spruceBaseVersion;
  if (base && base !== id && isLegacyVersion(base, null)) return true;
  if (json.inheritsFrom && json.inheritsFrom !== id && isLegacyVersion(json.inheritsFrom, null)) return true;
  const type = String(json.type || json._type || '');
  if (type === 'old_beta' || type === 'old_alpha') return true;
  const rt = Date.parse(json._releaseTime || json.releaseTime || '');
  if (Number.isFinite(rt) && rt > 0) return rt < PRE_17_TIME;
  // 旧命名：rd-132211、c0.30_01c、b1.7.3、a1.2.6、inf-20100618、Infdev 20100313、Indev 20100223…
  if (/^(?:rd-|c\d|a\d|b\d|inf-\d|infdev|indev|alpha|beta|classic|survival)/i.test(id)) return true;
  // 版本号：1.0 ~ 1.6.x 为 1.7 之前；1.7+ 与现代 26.x 直接排除
  const m = /^(\d+)\.(\d+)(?:[._-]|$)/.exec(id);
  if (m) {
    const maj = Number(m[1]);
    const min = Number(m[2]);
    if (maj === 1) return min < 7;
    if (maj > 1) return false;
  }
  // 快照：1.7 的快照从 13w37a 开始，早于它的快照属于 1.7 之前
  const sm = /^(\d{2})w(\d{2})[a-z]$/i.exec(id);
  if (sm) {
    const yy = Number(sm[1]);
    const ww = Number(sm[2]);
    return yy < 13 || (yy === 13 && ww < 37);
  }
  const ai = json.assetIndex && json.assetIndex.id;
  if (ai === 'pre-1.6' || json.assets === 'pre-1.6') return true;
  return false;
}

function linkOrCopy(src, dst) {
  try { fs.mkdirSync(path.dirname(dst), { recursive: true }); } catch { /* ignore */ }
  try { if (fs.existsSync(dst)) return false; } catch { /* ignore */ }
  try { fs.linkSync(src, dst); return true; } catch { /* 跨盘符或权限不允许硬链接时退回复制 */ }
  try { fs.copyFileSync(src, dst); return true; } catch { return false; }
}

// 缺失的原始对象从官方 / 镜像资源站补齐（H.download 会按下载源自动走 BMCLAPI 等镜像）
async function ensureObjects(objectsRoot, entries, onEvent) {
  const missing = [];
  const seen = new Set();
  for (const obj of entries) {
    if (!obj || !obj.hash || seen.has(obj.hash)) continue;
    seen.add(obj.hash);
    const dest = path.join(objectsRoot, obj.hash.slice(0, 2), obj.hash);
    try {
      if (fs.existsSync(dest)) continue;
    } catch { /* ignore */ }
    missing.push({
      hash: obj.hash,
      size: obj.size,
      dest,
      url: `${RESOURCES_BASE}/${obj.hash.slice(0, 2)}/${obj.hash}`,
    });
  }
  if (!missing.length) return { total: 0, repaired: 0, failed: 0 };
  let failed = 0;
  let done = 0;
  await H.pool(missing, 16, async (m) => {
    try {
      await H.download(m.url, m.dest, { sha1: m.hash, size: m.size, retries: 3 });
    } catch (err) {
      if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
      failed += 1;
      if (failed <= 3 && typeof onEvent === 'function') {
        onEvent({ type: 'legacy-compat', phase: 'assets', message: `补齐旧版资源失败：${m.hash.slice(0, 8)}` });
      }
    }
    done += 1;
    if (typeof onEvent === 'function') onEvent({ type: 'legacy-compat', phase: 'assets', current: done, total: missing.length });
  });
  return { total: missing.length, repaired: missing.length - failed, failed };
}

// 把 objects 里按哈希存放的资源展开成旧版认识的目录结构（同盘硬链接，不占额外空间）
function materializeTree(objectsRoot, index, targetDir) {
  let made = 0;
  const base = path.resolve(targetDir);
  for (const [name, obj] of Object.entries(index.objects || {})) {
    if (!obj || !obj.hash) continue;
    const dst = path.resolve(base, name);
    if (dst !== base && !dst.startsWith(base + path.sep)) continue;
    if (fs.existsSync(dst)) continue;
    const src = path.join(objectsRoot, obj.hash.slice(0, 2), obj.hash);
    if (!fs.existsSync(src)) continue;
    if (linkOrCopy(src, dst)) made += 1;
  }
  return made;
}

// 缺少资源索引信息的第三方档案：按版本年代推断该用哪个索引（1.6 时代用 legacy，更早的用 pre-1.6）
const ERA_16 = Date.parse('2013-07-01T00:00:00Z'); // 1.6 / 13w24a 起
function inferLegacyIndexId(versionId, merged) {
  const id = String(versionId || '');
  const m = /^1\.(\d+)(?:[._-]|$)/.exec(id);
  if (m) return Number(m[1]) >= 6 ? 'legacy' : 'pre-1.6';
  const sm = /^(\d{2})w(\d{2})[a-z]$/i.exec(id);
  if (sm) {
    const yy = Number(sm[1]);
    const ww = Number(sm[2]);
    return yy > 13 || (yy === 13 && ww >= 24) ? 'legacy' : 'pre-1.6';
  }
  const rt = Date.parse((merged && (merged._releaseTime || merged.releaseTime)) || '');
  if (Number.isFinite(rt) && rt > 0) return rt >= ERA_16 ? 'legacy' : 'pre-1.6';
  return 'pre-1.6';
}

// 版本实际需要的 Java 主版本：1.7 之前的版本一律按 Java 8 处理
// （第三方启动器导出的旧版 JSON 可能误带 javaVersion 17 等字段，不能据此要求 Java 17+）
function effectiveJavaMajor(versionId, dataJson, fallback = null) {
  const raw = Number(dataJson && dataJson.javaVersion && dataJson.javaVersion.majorVersion);
  let major = Number.isFinite(raw) && raw > 0 ? raw : fallback;
  if (major && isLegacyVersion(versionId, dataJson) && major > 8) major = 8;
  return major;
}

// 检查并补齐旧版资源：图标 / 声音 / 语言等
async function prepareLegacyAssets({ rootDir, gameDir, merged, versionId, onEvent } = {}) {
  const cfg = getConfig();
  const root = rootDir || cfg.gameDir;
  const assetsRoot = P.assetsDir(root);
  const objectsRoot = path.join(assetsRoot, 'objects');
  const indexesDir = path.join(assetsRoot, 'indexes');
  const ai = (merged && merged.assetIndex) || {};
  const explicitId = String(ai.id || (merged && merged.assets) || '');
  const indexId = explicitId || inferLegacyIndexId(versionId, merged);
  P.ensureDir(path.join(assetsRoot, 'virtual'));
  P.ensureDir(indexesDir);

  // 读取资源索引；缺失时按版本 JSON 里的地址（或官方旧索引兜底）补下载
  const loadIndex = async (id) => {
    const file = path.join(indexesDir, `${id}.json`);
    if (!fs.existsSync(file)) {
      const src = (ai.id === id && ai.url ? { url: ai.url, sha1: ai.sha1, size: ai.size } : null) || LEGACY_INDEX_FALLBACK[id];
      if (src && src.url) {
        try {
          await H.download(src.url, file, { sha1: src.sha1, size: src.size, retries: 3 });
        } catch (err) {
          if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
        }
      }
    }
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  };

  // 档案没有指明索引时，把 pre-1.6 与 legacy 两个旧索引都展开到同一虚拟目录：
  // 图标 / 老声音来自 pre-1.6，lang / sounds.json 等 1.6.x 资源来自 legacy，互补缺失文件
  const indexIds = explicitId ? [indexId] : [indexId, indexId === 'pre-1.6' ? 'legacy' : 'pre-1.6'];
  const virtualDir = path.join(assetsRoot, 'virtual', indexId);
  let objectsTotal = 0;
  let repaired = 0;
  let failed = 0;
  let virtualMade = 0;
  let resourcesMade = 0;
  let resourcesDir = '';
  let prepared = false;
  for (const id of indexIds) {
    const index = await loadIndex(id);
    if (!index || !index.objects || !Object.keys(index.objects).length) continue;
    prepared = true;
    // 1. 补齐缺失的 objects（图标、声音等原始文件），走镜像下载
    const objectsInfo = await ensureObjects(objectsRoot, Object.values(index.objects), onEvent);
    objectsTotal += objectsInfo.total;
    repaired += objectsInfo.repaired;
    failed += objectsInfo.failed;
    // 2. 展开成 assets/virtual/<索引 id>：旧版通过 --assetsDir 读取 icons/icon_16x16.png、icon_32x32.png、
    //    minecraft.icns 以及声音文件；1.6.x 的 legacy 索引还包含 lang/ 与 sounds.json
    virtualMade += materializeTree(objectsRoot, index, virtualDir);
    // 3. pre-1.6 版本（Beta / Alpha / Infdev / Classic / 1.0–1.5.x）在当前游戏目录下直接寻找 resources/，
    //    隔离模式时实例目录里没有这个文件夹 → 图标缺失、声音加载失败并去请求早已失效的 s3 资源站。
    //    这里把 resources/ 展开（硬链接）到实际运行的游戏目录。
    if (index.map_to_resources || id === 'pre-1.6') {
      resourcesDir = path.join(gameDir || root, 'resources');
      P.ensureDir(resourcesDir);
      resourcesMade += materializeTree(objectsRoot, index, resourcesDir);
    }
  }

  return {
    indexId,
    assetsDir: virtualDir,
    resourcesDir,
    prepared,
    objectsTotal,
    repaired,
    failed,
    virtualMade,
    resourcesMade,
  };
}

// ---------------- Beta模式：1.8 以下版本限制与旧版皮肤 ----------------

// 正式版 1.8 的发布日：无法从名称判断年代的第三方档案按它兜底
const PRE_18_RELEASE_TIME = Date.parse('2014-09-02T00:00:00Z');

// 是否为「正式版 1.8 以下」的版本
// （1.0–1.7.10、Beta / Alpha / Infdev / Classic、2013 年及更早快照、基于它们的分支与整合）
function isBelow18Version(versionId, data) {
  const id = String(versionId || '').trim();
  const json = data || {};
  const base = json._spruceBaseVersion;
  if (base && base !== id && isBelow18Version(base, null)) return true;
  if (json.inheritsFrom && json.inheritsFrom !== id && isBelow18Version(json.inheritsFrom, null)) return true;
  const type = String(json.type || json._type || '');
  if (type === 'old_beta' || type === 'old_alpha') return true;
  // 快照：1.8 的首个快照是 14w02a（2014 年）；2014 年及以后的快照都属于 1.8 及以后
  const sm = /^(\d{2})w(\d{2})[a-z]$/i.exec(id);
  if (sm) return Number(sm[1]) < 14;
  // 版本号：1.0 ~ 1.7.x 为 1.8 以下；1.8+ 与现代 26.x 直接排除
  const m = /^(\d+)\.(\d+)(?:[._-]|$)/.exec(id);
  if (m) {
    const maj = Number(m[1]);
    const min = Number(m[2]);
    if (maj === 1) return min < 8;
    if (maj > 1) return false;
  }
  // 旧命名：rd-132211、c0.30_01c、b1.7.3、a1.2.6、inf-20100618、Infdev 20100313…
  if (/^(?:rd-|c\d|a\d|b\d|inf-\d|infdev|indev|alpha|beta|classic|survival)/i.test(id)) return true;
  const rt = Date.parse(json._releaseTime || json.releaseTime || '');
  if (Number.isFinite(rt) && rt > 0) return rt < PRE_18_RELEASE_TIME;
  return false;
}

// 版本 jar 中可能出现默认皮肤的位置：
//  - 1.6–1.7.x：assets/minecraft/textures/entity/steve.png、alex.png
//  - 1.5 及更早（含 Beta / Alpha）：jar 根目录的 char.png、mob/char.png
const LEGACY_SKIN_ENTRIES = [
  'char.png',
  'mob/char.png',
  'assets/minecraft/textures/entity/steve.png',
  'assets/minecraft/textures/entity/alex.png',
];

// 把 64×64（或更高分辨率，如 128×128）皮肤的像素裁成旧版 64×32 布局：
// 1.8 的 64×64 格式是在旧版 64×32 布局基础上向右下扩展的，左上 64×32 区域与原 64×32 皮肤完全一致
// （头部与帽子层位于 (0,0)-(64,16)，身体 / 右臂 / 右腿布局相同；左臂、左腿与各部位外层只在 64×64 下半部分，旧版无法显示）。
// 输入 data 为每像素 4 字节的位图（RGBA / BGRA 均可，原样搬运通道）。
function cropSkinToLegacy(input) {
  const width = Number(input && input.width) || 0;
  const height = Number(input && input.height) || 0;
  const data = input && input.data;
  if (!data || width < 64 || height < 32) return null;
  const stride = 4;
  const scale = Math.max(1, Math.floor(width / 64));
  const out = Buffer.alloc(64 * 32 * stride);
  for (let y = 0; y < 32; y += 1) {
    const sy = Math.min(height - 1, y * scale);
    for (let x = 0; x < 64; x += 1) {
      const sx = Math.min(width - 1, x * scale);
      const si = (sy * width + sx) * stride;
      const di = (y * 64 + x) * stride;
      if (si + stride <= data.length) {
        out[di] = data[si];
        out[di + 1] = data[si + 1];
        out[di + 2] = data[si + 2];
        out[di + 3] = data[si + 3];
      }
    }
  }
  return { width: 64, height: 32, data: out };
}

// 用 Electron nativeImage 解码 PNG → 裁剪为旧版 64×32 → 重新编码为 PNG
function convertSkinPngToLegacy(pngBuffer) {
  if (!pngBuffer || !pngBuffer.length) return null;
  let nativeImage;
  try { ({ nativeImage } = require('electron')); } catch { return null; }
  if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') return null;
  let img;
  try { img = nativeImage.createFromBuffer(pngBuffer); } catch { return null; }
  if (!img || img.isEmpty()) return null;
  const size = img.getSize();
  if (!size || size.width < 64 || size.height < 32) return null;
  // 已经是旧版 64×32：原样使用
  if (size.width === 64 && size.height === 32) {
    return { buffer: pngBuffer, converted: false, sourceWidth: 64, sourceHeight: 32 };
  }
  const bmp = img.toBitmap();
  const legacy = cropSkinToLegacy({ width: size.width, height: size.height, data: bmp });
  if (!legacy) return null;
  let out;
  try {
    out = nativeImage.createFromBitmap(legacy.data, { width: legacy.width, height: legacy.height }).toPNG();
  } catch { return null; }
  if (!out || !out.length) return null;
  return { buffer: out, converted: true, sourceWidth: size.width, sourceHeight: size.height };
}

function legacySkinBackupFile(versionId, backupRoot) {
  const base = backupRoot || path.join(P.dataRoot(), 'legacy-skin');
  const safe = encodeURIComponent(String(versionId || 'legacy')).replace(/[^\w.-]/g, '_');
  return path.join(base, `${safe}.json`);
}

// 把转换后的旧版皮肤写入版本 jar 的默认皮肤条目（先备份原条目到数据目录，关闭 Beta模式后可还原）
function applyLegacySkinToJar({ jarPath, versionId, skinBuffer, backupRoot } = {}) {
  if (!jarPath || !skinBuffer || !skinBuffer.length) return { changed: 0, entries: [], skipped: '皮肤为空' };
  if (!fs.existsSync(jarPath)) return { changed: 0, entries: [], skipped: '找不到版本 jar' };
  let AdmZip;
  try { AdmZip = require('adm-zip'); } catch { return { changed: 0, entries: [], skipped: '缺少 adm-zip' }; }
  let zip;
  try { zip = new AdmZip(jarPath); } catch (err) { return { changed: 0, entries: [], skipped: `无法读取版本 jar：${err.message}` }; }
  const entries = LEGACY_SKIN_ENTRIES.filter((name) => {
    try { return Boolean(zip.getEntry(name)); } catch { return false; }
  });
  if (!entries.length) return { changed: 0, entries: [], skipped: '版本 jar 中没有默认皮肤文件' };
  const backupFile = legacySkinBackupFile(versionId, backupRoot);
  let backup = null;
  try { backup = JSON.parse(fs.readFileSync(backupFile, 'utf8')); } catch { backup = null; }
  if (!backup || !backup.entries) {
    backup = { versionId, entries: {} };
    for (const name of entries) {
      try {
        const entry = zip.getEntry(name);
        if (entry) backup.entries[name] = entry.getData().toString('base64');
      } catch { /* ignore */ }
    }
    try {
      fs.mkdirSync(path.dirname(backupFile), { recursive: true });
      fs.writeFileSync(backupFile, JSON.stringify(backup));
    } catch {
      // 备份写不进去就不改 jar，避免原皮肤丢失后无法还原
      return { changed: 0, entries: [], skipped: '无法写入皮肤备份' };
    }
  }
  let changed = 0;
  for (const name of entries) {
    try {
      zip.updateFile(name, skinBuffer);
      changed += 1;
    } catch { /* 单个条目失败不影响其它条目 */ }
  }
  if (!changed) return { changed: 0, entries: [], skipped: '写入皮肤条目失败' };
  try {
    zip.writeZip(jarPath);
  } catch (err) {
    return { changed: 0, entries: [], skipped: `写入版本 jar 失败：${err.message}` };
  }
  return { changed, entries };
}

// 还原版本 jar 中被替换成旧版皮肤的默认皮肤条目
function restoreLegacySkinJar({ jarPath, versionId, backupRoot } = {}) {
  const backupFile = legacySkinBackupFile(versionId, backupRoot);
  let backup = null;
  try { backup = JSON.parse(fs.readFileSync(backupFile, 'utf8')); } catch { return { restored: 0 }; }
  if (!backup || !backup.entries || !jarPath || !fs.existsSync(jarPath)) return { restored: 0 };
  let AdmZip;
  try { AdmZip = require('adm-zip'); } catch { return { restored: 0 }; }
  let zip;
  try { zip = new AdmZip(jarPath); } catch { return { restored: 0 }; }
  let restored = 0;
  for (const [name, b64] of Object.entries(backup.entries)) {
    try {
      const buf = Buffer.from(String(b64 || ''), 'base64');
      if (!buf.length || !zip.getEntry(name)) continue;
      zip.updateFile(name, buf);
      restored += 1;
    } catch { /* ignore */ }
  }
  if (restored) {
    try {
      zip.writeZip(jarPath);
      fs.unlinkSync(backupFile);
    } catch { /* 下次启动会再尝试还原 */ }
  }
  return { restored };
}

module.exports = {
  effectiveJavaMajor, isLegacyVersion, prepareLegacyAssets, materializeTree, ensureObjects, inferLegacyIndexId, PRE_17_TIME,
  isBelow18Version, PRE_18_RELEASE_TIME, LEGACY_SKIN_ENTRIES, cropSkinToLegacy, convertSkinPngToLegacy,
  applyLegacySkinToJar, restoreLegacySkinJar, legacySkinBackupFile };
