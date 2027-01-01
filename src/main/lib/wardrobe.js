'use strict';

// 衣柜：本地皮肤收藏（PNG）+ 账号皮肤读取 + YesSteveModel（YSM）模型文件夹识别与导入
// 皮肤/模型数据目录都在 launcher 数据目录（%APPDATA%/.spruce）内，不会写进玩家的游戏目录（YSM 导入除外）。

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const P = require('./paths');
const S = require('./store');

const YSM_SUBDIRS = ['custom', 'auth', 'client', 'export'];
const MAX_SKIN_BYTES = 4 * 1024 * 1024;
const MAX_YSM_FILE_BYTES = 300 * 1024 * 1024;

// ---------------- 通用 ----------------

function safeName(s, fallback = 'file') {
  const out = String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/^\.+/, '').trim().slice(0, 80);
  return out || fallback;
}

function uniquePath(dir, fileName) {
  const ext = path.extname(fileName);
  const base = fileName.slice(0, fileName.length - ext.length) || 'file';
  let out = path.join(dir, fileName);
  let i = 2;
  while (fs.existsSync(out)) {
    out = path.join(dir, `${base}-${i}${ext}`);
    i += 1;
  }
  return out;
}

function pngInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function validSkinSize(w, h) {
  if (!w || !h) return false;
  if (w === 64 && (h === 64 || h === 32)) return true;
  // 高清皮肤：64 的整数倍正方形或 64×32 的整数倍
  if (w % 64 === 0 && h % 32 === 0 && h === w) return true;
  if (w % 64 === 0 && h === (w / 64) * 32) return true;
  return false;
}

// 最小 PNG 解码（8 位 RGBA / RGB、非隔行），只用于判断纤细皮肤
function decodePng(buf) {
  try {
    let pos = 8;
    let width = 0;
    let height = 0;
    let colorType = -1;
    let bitDepth = 0;
    let interlace = 0;
    const idat = [];
    while (pos + 8 <= buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.toString('ascii', pos + 4, pos + 8);
      const data = buf.subarray(pos + 8, pos + 8 + len);
      if (type === 'IHDR') {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        bitDepth = data[8];
        colorType = data[9];
        interlace = data[12];
      } else if (type === 'IDAT') {
        idat.push(data);
      } else if (type === 'IEND') break;
      pos += 12 + len;
    }
    if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2) || !width || !height) return null;
    if (width > 2048 || height > 2048) return null;
    const bpp = colorType === 6 ? 4 : 3;
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * bpp;
    if (raw.length < height * (stride + 1)) return null;
    const out = Buffer.alloc(width * height * 4);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < height; y += 1) {
      const f = raw[y * (stride + 1)];
      const lineStart = y * (stride + 1) + 1;
      const cur = Buffer.alloc(stride);
      for (let x = 0; x < stride; x += 1) {
        const a = x >= bpp ? cur[x - bpp] : 0;
        const b = prev[x];
        const c = x >= bpp ? prev[x - bpp] : 0;
        let v = raw[lineStart + x];
        if (f === 1) v = (v + a) & 255;
        else if (f === 2) v = (v + b) & 255;
        else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
        else if (f === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
        }
        cur[x] = v;
      }
      for (let x = 0; x < width; x += 1) {
        const o = (y * width + x) * 4;
        if (bpp === 4) {
          out[o] = cur[x * 4];
          out[o + 1] = cur[x * 4 + 1];
          out[o + 2] = cur[x * 4 + 2];
          out[o + 3] = cur[x * 4 + 3];
        } else {
          out[o] = cur[x * 3];
          out[o + 1] = cur[x * 3 + 1];
          out[o + 2] = cur[x * 3 + 2];
          out[o + 3] = 255;
        }
      }
      prev = cur;
    }
    return { width, height, rgba: out };
  } catch {
    return null;
  }
}

// 判断纤细（Alex）皮肤：原版纤细皮肤右手臂前脸右上角 (54, 20) 的像素是透明的
function detectVariant(buf, width, height) {
  if (height === 32 || !width || width < 64) return 'classic';
  const dec = decodePng(buf);
  if (!dec) return 'classic';
  const sx = Math.floor((54 * dec.width) / 64);
  const sy = Math.floor((20 * dec.height) / 64);
  if (sx < 0 || sy < 0 || sx >= dec.width || sy >= dec.height) return 'classic';
  const a = dec.rgba[(sy * dec.width + sx) * 4 + 3];
  return a === 0 ? 'slim' : 'classic';
}

// ---------------- 衣柜皮肤 ----------------

function wardrobeDir() {
  return path.join(P.dataRoot(), 'wardrobe');
}

function skinsDir() {
  return path.join(wardrobeDir(), 'skins');
}

function indexFile() {
  return path.join(wardrobeDir(), 'index.json');
}

function readIndex() {
  const fallback = { selectedSkin: '', selectedYsm: '', skins: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
    if (!raw || typeof raw !== 'object') return fallback;
    return {
      selectedSkin: typeof raw.selectedSkin === 'string' ? raw.selectedSkin : '',
      selectedYsm: typeof raw.selectedYsm === 'string' ? raw.selectedYsm : '',
      skins: Array.isArray(raw.skins) ? raw.skins.filter((s) => s && typeof s.file === 'string').map((s) => ({
        // 只清理路径分隔符等危险字符，保留中文等文件名（与 importSkin 写入磁盘的名字一致）
        file: safeName(s.file, ''),
        name: String(s.name || s.file).slice(0, 60),
        variant: s.variant === 'slim' ? 'slim' : 'classic',
        width: Number(s.width) || 64,
        height: Number(s.height) || 64,
        addedAt: Number(s.addedAt) || 0,
        account: Boolean(s.account),
        accountName: String(s.accountName || '').slice(0, 60),
      })) : [],
    };
  } catch {
    return fallback;
  }
}

function writeIndex(idx) {
  P.ensureDir(wardrobeDir());
  const tmp = `${indexFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(idx, null, 2));
  fs.renameSync(tmp, indexFile());
}

function skinFile(file) {
  const key = String(file || '');
  if (!key || /[\\/]/.test(key) || key.includes('..') || !/\.png$/i.test(key)) return '';
  return path.join(skinsDir(), key);
}

function readSkinEntry(entry) {
  const full = skinFile(entry.file);
  if (!full || !fs.existsSync(full)) return null;
  try {
    const buf = fs.readFileSync(full);
    const info = pngInfo(buf);
    return {
      file: entry.file,
      name: entry.name || entry.file.replace(/\.png$/i, ''),
      variant: entry.variant === 'slim' ? 'slim' : 'classic',
      width: info ? info.width : 64,
      height: info ? info.height : 64,
      legacy: Boolean(info && info.height < 64),
      addedAt: entry.addedAt || 0,
      account: Boolean(entry.account),
      accountName: entry.accountName || '',
      dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
    };
  } catch {
    return null;
  }
}

/** 同步索引与磁盘文件，返回可用的衣柜皮肤列表（带 dataUrl） */
function listSkins() {
  const idx = readIndex();
  let files = [];
  try { files = fs.readdirSync(skinsDir()).filter((f) => /\.png$/i.test(f)); } catch { files = []; }
  const onDisk = new Set(files);
  const kept = idx.skins.filter((s) => onDisk.has(s.file));
  // 磁盘上多出来的 PNG（比如手动拷进 skins 文件夹）补进索引
  for (const f of files) {
    if (kept.some((s) => s.file === f)) continue;
    const st = (() => { try { return fs.statSync(path.join(skinsDir(), f)); } catch { return null; } })();
    if (!st) continue;
    const buf = (() => { try { return fs.readFileSync(path.join(skinsDir(), f)); } catch { return null; } })();
    const info = buf ? pngInfo(buf) : null;
    if (!info || !validSkinSize(info.width, info.height)) continue;
    kept.push({
      file: f,
      name: f.replace(/\.png$/i, ''),
      variant: buf ? detectVariant(buf, info.width, info.height) : 'classic',
      width: info.width,
      height: info.height,
      addedAt: Math.round(st.mtimeMs || 0),
    });
  }
  if (kept.length !== idx.skins.length) {
    idx.skins = kept;
    if (idx.selectedSkin && !kept.some((s) => s.file === idx.selectedSkin)) idx.selectedSkin = '';
    try { writeIndex(idx); } catch { /* ignore */ }
  }
  return kept.map(readSkinEntry).filter(Boolean);
}

function importSkin({ filePath = '', name = '', variant = '' } = {}) {
  if (!filePath) throw new Error('请选择要导入的皮肤 PNG 文件');
  let buf;
  try { buf = fs.readFileSync(filePath); } catch { throw new Error('读取皮肤文件失败'); }
  if (buf.length > MAX_SKIN_BYTES) throw new Error('皮肤文件不能超过 4MB');
  const info = pngInfo(buf);
  if (!info) throw new Error('文件不是有效的 PNG 图片');
  if (!validSkinSize(info.width, info.height)) throw new Error(`皮肤尺寸必须是 64×64 或 64×32，当前为 ${info.width}×${info.height}`);
  const v = variant === 'slim' || variant === 'classic' ? variant : detectVariant(buf, info.width, info.height);
  const displayName = String(name || '').trim().slice(0, 40) || path.basename(filePath).replace(/\.png$/i, '').slice(0, 40) || '我的皮肤';
  let file = `${safeName(displayName, 'skin')}.png`;
  P.ensureDir(skinsDir());
  let dest = path.join(skinsDir(), file);
  let i = 2;
  while (fs.existsSync(dest)) { file = `${safeName(displayName, 'skin')}-${i}.png`; dest = path.join(skinsDir(), file); i += 1; }
  fs.writeFileSync(dest, buf);
  const idx = readIndex();
  idx.skins.push({ file, name: displayName, variant: v, width: info.width, height: info.height, addedAt: Date.now() });
  idx.selectedSkin = file;
  writeIndex(idx);
  return { file, name: displayName, variant: v, width: info.width, height: info.height, skins: listSkins() };
}

function selectSkin(file) {
  const idx = readIndex();
  const key = String(file || '');
  if (!key) {
    idx.selectedSkin = '';
  } else {
    const skins = listSkins();
    if (!skins.some((s) => s.file === key)) throw new Error('衣柜里没有这件皮肤');
    idx.selectedSkin = key;
  }
  writeIndex(idx);
  return { selectedSkin: idx.selectedSkin, skins: listSkins() };
}

function removeSkin(file) {
  const key = String(file || '');
  const idx = readIndex();
  const hit = idx.skins.find((s) => s.file === key);
  if (hit) {
    const full = skinFile(hit.file);
    if (full) { try { fs.rmSync(full, { force: true }); } catch { /* ignore */ } }
    idx.skins = idx.skins.filter((s) => s.file !== key);
    if (idx.selectedSkin === key) idx.selectedSkin = '';
    writeIndex(idx);
  }
  return { selectedSkin: idx.selectedSkin, skins: listSkins() };
}

// ---------------- 账号当前皮肤（下载并按 URL 缓存） ----------------

function isPremiumAccount(account) {
  return Boolean(account && (account.type === 'microsoft' || account.type === 'authlib'));
}

// 正版 / 皮肤站账号的当前皮肤自动加入衣柜（文件名按账号固定，换皮肤时覆盖更新，不改变用户已选中的衣柜皮肤）
function syncAccountSkin(account, skin) {
  if (!skin || !skin.dataUrl) return null;
  const base = safeName(account && (account.name || account.id) || 'player', 'player').slice(0, 40) || 'player';
  const file = `账号皮肤-${base}.png`;
  const buf = Buffer.from(String(skin.dataUrl).replace(/^data:image\/png;base64,/, ''), 'base64');
  if (!buf.length || !pngInfo(buf)) return null;
  P.ensureDir(skinsDir());
  const dest = path.join(skinsDir(), file);
  let changed = true;
  try { changed = !fs.readFileSync(dest).equals(buf); } catch { changed = true; }
  if (changed) { try { fs.writeFileSync(dest, buf); } catch { return null; } }
  const idx = readIndex();
  const existing = idx.skins.find((x) => x.file === file) || null;
  const now = Date.now();
  const entry = {
    file,
    name: '账号当前皮肤',
    variant: skin.variant === 'slim' ? 'slim' : 'classic',
    width: Number(skin.width) || 64,
    height: Number(skin.height) || 64,
    addedAt: existing && existing.addedAt ? existing.addedAt : now,
    account: true,
    accountName: String((account && account.name) || '').slice(0, 60),
  };
  if (existing) idx.skins[idx.skins.indexOf(existing)] = entry;
  else idx.skins.push(entry);
  writeIndex(idx);
  return { ...skin, name: '账号当前皮肤', source: 'account', file, accountName: entry.accountName };
}

async function fetchAccountSkin(skinUrl, cacheDir) {
  const url = String(skinUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const dir = cacheDir || path.join(P.cacheDir(), 'wardrobe');
  P.ensureDir(dir);
  const key = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
  const cacheFile = path.join(dir, `account-${key}.png`);
  let buf = null;
  try {
    const st = fs.statSync(cacheFile);
    if (Date.now() - st.mtimeMs < 12 * 3600 * 1000) buf = fs.readFileSync(cacheFile);
  } catch { /* 没缓存 */ }
  if (!buf) {
    try {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), 12000) : null;
      const res = await fetch(url, { signal: ctl ? ctl.signal : undefined });
      if (timer) clearTimeout(timer);
      if (!res || !res.ok) return null;
      const ab = Buffer.from(await res.arrayBuffer());
      if (!pngInfo(ab)) return null;
      buf = ab;
      try { fs.writeFileSync(cacheFile, buf); } catch { /* ignore */ }
    } catch {
      try { buf = fs.readFileSync(cacheFile); } catch { return null; }
    }
  }
  const info = pngInfo(buf);
  if (!info || !validSkinSize(info.width, info.height)) return null;
  return {
    dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
    variant: detectVariant(buf, info.width, info.height),
    width: info.width,
    height: info.height,
    legacy: info.height < 64,
  };
}

// ---------------- YesSteveModel（YSM） ----------------

function platformRoot(versionId) {
  const cfg = S.getConfig();
  const gameDir = versionId ? P.versionGameDir(cfg, versionId) : cfg.gameDir;
  return { gameDir, ysmRoot: path.join(gameDir, 'config', 'yes_steve_model') };
}

function hasYsmMod(gameDir) {
  try {
    const mods = fs.readdirSync(path.join(gameDir, 'mods'));
    return mods.some((f) => /\.jar$/i.test(f) && /(yes[\s_.-]?steve[\s_.-]?model|yesstevemodel|(^|[\s_.-])ysm([\s_.-]|$))/i.test(f));
  } catch {
    return false;
  }
}

function readJsonFile(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// 从 ysm.json 元数据提取名称 / 作者 / 资源路径
function ysmMetaFromJson(j, fallbackName) {
  const meta = (j && j.metadata) || {};
  const authors = Array.isArray(meta.authors) ? meta.authors.map((a) => (a && (a.name || a)) || '').filter(Boolean) : [];
  const name = String(meta.name || '').trim() || fallbackName;
  return { name, author: authors.slice(0, 3).join(', ') };
}

function pickYsmTexture(list, defaultName) {
  const arr = Array.isArray(list) ? list : [];
  const norm = arr.map((t) => (typeof t === 'string' ? t : (t && (t.uv || t.texture || t.path)) || '')).filter(Boolean);
  if (!norm.length) return '';
  if (defaultName) {
    const want = String(defaultName).toLowerCase().replace(/\.png$/i, '');
    const hit = norm.find((p) => path.posix.basename(String(p).replace(/\\/g, '/')).toLowerCase().replace(/\.png$/i, '') === want);
    if (hit) return String(hit).replace(/\\/g, '/');
  }
  return String(norm[0]).replace(/\\/g, '/');
}

function folderModelInfo(dir, id, sub) {
  const entries = (() => { try { return fs.readdirSync(dir); } catch { return []; } })();
  const lower = new Map(entries.map((n) => [n.toLowerCase(), n]));
  const ysmName = lower.get('ysm.json');
  const mainName = lower.get('main.json');
  const folderName = path.basename(dir);
  let meta = { name: folderName, author: '' };
  let ysmJson = null;
  if (ysmName) {
    ysmJson = readJsonFile(path.join(dir, ysmName));
    if (ysmJson) meta = ysmMetaFromJson(ysmJson, folderName);
  } else if (lower.get('info.json')) {
    const info = readJsonFile(path.join(dir, lower.get('info.json')));
    if (info) {
      meta = {
        name: String(info.name || info.model_name || info.title || folderName).slice(0, 80),
        author: String(info.author || (Array.isArray(info.authors) ? info.authors.join(', ') : '') || '').slice(0, 80),
      };
    }
  }
  return {
    id,
    kind: 'folder',
    folder: sub,
    name: meta.name || folderName,
    author: meta.author || '',
    hasGeometry: Boolean(ysmJson || mainName),
    encrypted: false,
  };
}

function zipModelInfo(fullPath, id, sub, zip) {
  let z = zip;
  try { if (!z) z = new AdmZip(fullPath); } catch { return null; }
  let entries = [];
  try { entries = z.getEntries(); } catch { return null; }
  const names = entries.filter((e) => !e.isDirectory).map((e) => e.entryName.replace(/\\/g, '/'));
  const ysmEntry = names.find((n) => /(^|\/)ysm\.json$/i.test(n));
  const mainEntry = names.find((n) => /(^|\/)main\.json$/i.test(n));
  if (!ysmEntry && !mainEntry) return null;
  // 模型根目录：ysm.json 所在目录（或 main.json 所在目录）
  const rootEntry = ysmEntry || mainEntry;
  const prefix = rootEntry.includes('/') ? rootEntry.slice(0, rootEntry.lastIndexOf('/') + 1) : '';
  const folderName = prefix ? prefix.replace(/\/$/, '').split('/').pop() : path.basename(fullPath).replace(/\.zip$/i, '');
  let meta = { name: folderName, author: '' };
  if (ysmEntry) {
    try {
      const j = JSON.parse(String(z.readAsText(ysmEntry)).replace(/^\uFEFF/, ''));
      meta = ysmMetaFromJson(j, folderName);
    } catch { /* ignore */ }
  }
  return { id, kind: 'zip', folder: sub, name: meta.name || folderName, author: meta.author || '', hasGeometry: true, encrypted: false, prefix };
}

// 加密 .ysm（YSGP 头）在文件开头保留了明文 Metadata（模型名 / 作者），读出来用于衣柜显示
function parseYsmTextMeta(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16384);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, n).toString('utf8').replace(/^\uFEFF/, '');
    if (!/^YS[MG]/i.test(head.trimStart())) return null;
    const start = head.search(/\[\s*Metadata\s*\]/i);
    if (start < 0) return null;
    const seg = head.slice(start);
    const modelName = ((seg.match(/<name>\s*([^\r\n]+)/) || [])[1] || '').trim().slice(0, 80);
    const authorBlock = (seg.match(/<author>([\s\S]*?)(?:\r?\n\s*<license>|<license>|$)/) || [])[1] || '';
    const authorName = ((authorBlock.match(/<name>\s*([^\r\n]+)/) || [])[1] || '').trim().slice(0, 80);
    if (!modelName && !authorName) return null;
    return { name: modelName, author: authorName };
  } catch {
    return null;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

function listYsmModels(ysmRoot) {
  const out = [];
  const seen = new Set();
  const push = (m) => { if (m && !seen.has(m.id)) { seen.add(m.id); out.push(m); } };

  const scanBase = (base, sub) => {
    let entries = [];
    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return; }
    // 模型直接平铺在 custom 根目录（有 ysm.json / main.json）
    const hasRootModel = entries.some((e) => e.isFile() && /^(ysm|main)\.json$/i.test(e.name));
    if (hasRootModel) {
      push(folderModelInfo(base, sub, sub));
      return;
    }
    const walk = (dir, relId, depth) => {
      if (depth > 8) return;
      let list = [];
      try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        if (e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        const id = `${relId}/${e.name}`;
        if (e.isDirectory()) {
          let subEntries = [];
          try { subEntries = fs.readdirSync(full); } catch { continue; }
          const isModel = subEntries.some((n) => /^(ysm|main)\.json$/i.test(n));
          if (isModel) push(folderModelInfo(full, id, sub));
          else walk(full, id, depth + 1);
        } else if (/\.ysm$/i.test(e.name)) {
          const meta = parseYsmTextMeta(full) || {};
          push({
            id,
            kind: 'ysm',
            folder: sub,
            name: meta.name || e.name.replace(/\.ysm$/i, ''),
            author: meta.author || '',
            hasGeometry: false,
            encrypted: true,
          });
        } else if (/\.zip$/i.test(e.name)) {
          const info = zipModelInfo(full, id, sub);
          if (info) push(info);
        }
      }
    };
    walk(base, sub, 0);
  };

  for (const sub of YSM_SUBDIRS) scanBase(path.join(ysmRoot, sub), sub);
  return out;
}

function ysmStyleEnabled() {
  try { return Boolean(S.getConfig().ysmStyle); } catch { return false; }
}

// 实验性 YSM 样式：模型放在启动器数据目录（wardrobe/ysm），不依赖任何实例里的 YesSteveModel
function launcherYsmRoot() {
  return path.join(wardrobeDir(), 'ysm');
}

function resolveYsmRoot(versionId) {
  if (ysmStyleEnabled()) return launcherYsmRoot();
  return platformRoot(versionId || '').ysmRoot;
}

async function context({ versionId = '', account = null } = {}) {
  const idx = readIndex();
  let skins = listSkins();
  const selectedSkin = idx.selectedSkin && skins.some((s) => s.file === idx.selectedSkin) ? idx.selectedSkin : '';
  let accountSkin = null;
  if (account && account.skinUrl) {
    const acc = await fetchAccountSkin(account.skinUrl);
    if (acc) {
      if (isPremiumAccount(account)) {
        // 正版 / 皮肤站皮肤：自动加入衣柜并排在第一位
        const synced = syncAccountSkin(account, acc);
        if (synced) {
          accountSkin = synced;
          skins = listSkins();
          skins.sort((a, b) => (b.file === accountSkin.file ? 1 : 0) - (a.file === accountSkin.file ? 1 : 0));
        }
      }
      if (!accountSkin) accountSkin = { ...acc, name: account.name || '账号皮肤', source: 'account', file: '' };
    }
  }
  let currentSkin = null;
  if (selectedSkin) {
    const sel = skins.find((s) => s.file === selectedSkin);
    if (accountSkin && accountSkin.file && selectedSkin === accountSkin.file) {
      currentSkin = { ...accountSkin, legacy: Boolean(sel && sel.legacy) };
    } else if (sel) {
      currentSkin = { dataUrl: sel.dataUrl, variant: sel.variant, name: sel.name, source: 'wardrobe', file: sel.file, legacy: sel.legacy };
    }
  } else if (accountSkin) {
    currentSkin = accountSkin;
  }

  const ysmStyle = ysmStyleEnabled();
  const { gameDir, ysmRoot: instYsmRoot } = platformRoot(versionId);
  const ysmRoot = ysmStyle ? launcherYsmRoot() : instYsmRoot;
  const modJar = hasYsmMod(gameDir);
  const dirExists = fs.existsSync(ysmRoot);
  const hasYsm = ysmStyle || modJar || dirExists;
  let ysm = { hasYsm: false, dir: ysmRoot, modJar, launcherStyle: ysmStyle, models: [], selected: '' };
  if (hasYsm) {
    const models = listYsmModels(ysmRoot);
    const selected = idx.selectedYsm && models.some((m) => m.id === idx.selectedYsm) ? idx.selectedYsm : (models[0] ? models[0].id : '');
    ysm = { hasYsm: true, dir: ysmRoot, modJar, launcherStyle: ysmStyle, models, selected };
  }
  return {
    versionId,
    gameDir,
    skins,
    selectedSkin,
    currentSkin,
    accountSkin,
    accountName: account ? (account.name || '') : '',
    ysmStyle,
    ysm,
  };
}

function findZipEntry(names, rel) {
  const want = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  return names.find((n) => n.toLowerCase() === want) || names.find((n) => n.toLowerCase().endsWith(`/${want}`)) || '';
}

function ysmData({ versionId = '', id = '' } = {}) {
  const ysmRoot = resolveYsmRoot(versionId);
  const models = listYsmModels(ysmRoot);
  const model = models.find((m) => m.id === id) || null;
  if (!model) throw new Error('找不到这个 YSM 模型（可能已被移动或删除）');
  if (model.kind === 'ysm') return { id: model.id, name: model.name, author: model.author, kind: 'ysm', unsupported: true };
  const full = path.join(ysmRoot, ...model.id.split('/'));
  let geometry = null;
  let textureBuf = null;
  let record = null;

  if (model.kind === 'folder') {
    const entries = (() => { try { return fs.readdirSync(full); } catch { return []; } })();
    const lower = new Map(entries.map((n) => [n.toLowerCase(), n]));
    const ysmJson = lower.get('ysm.json') ? readJsonFile(path.join(full, lower.get('ysm.json'))) : null;
    const readRel = (rel) => {
      const p = path.join(full, ...String(rel).replace(/\\/g, '/').split('/'));
      if (!fs.existsSync(p)) return null;
      try { return fs.readFileSync(p); } catch { return null; }
    };
    let geometryRel = '';
    let textureRel = '';
    if (ysmJson) {
      const player = (ysmJson.files && ysmJson.files.player) || {};
      geometryRel = (player.model && player.model.main) || '';
      const defTex = ysmJson.properties && ysmJson.properties.default_texture;
      textureRel = pickYsmTexture(player.texture, defTex);
    }
    if (!geometryRel) geometryRel = lower.get('main.json') || '';
    let geoBuf = geometryRel ? readRel(geometryRel) : null;
    if (!geoBuf && lower.get('main.json')) geoBuf = readRel(lower.get('main.json'));
    if (geoBuf && geoBuf.length <= 32 * 1024 * 1024) {
      try { geometry = JSON.parse(geoBuf.toString('utf8').replace(/^\uFEFF/, '')); } catch { geometry = null; }
    }
    let texBuf = textureRel ? readRel(textureRel) : null;
    if (!texBuf) {
      // 兜底：模型根目录下任一 png（优先 main.png），其次 textures 子目录
      const pngs = entries.filter((n) => /\.png$/i.test(n)).sort((a, b) => a.localeCompare(b));
      const pick = pngs.find((n) => /^main\.png$/i.test(n)) || pngs[0];
      if (pick) texBuf = readRel(pick);
      if (!texBuf) {
        const tryDirs = ['textures', 'Textures', 'texture'];
        for (const d of tryDirs) {
          const sub = (() => { try { return fs.readdirSync(path.join(full, d)).filter((n) => /\.png$/i.test(n)).sort(); } catch { return []; } })();
          if (sub.length) { texBuf = readRel(`${d}/${sub[0]}`); break; }
        }
      }
    }
    textureBuf = texBuf;
  } else if (model.kind === 'zip') {
    let z = null;
    try { z = new AdmZip(full); } catch { z = null; }
    if (!z) throw new Error('读取 YSM 模型压缩包失败');
    let entries = [];
    try { entries = z.getEntries(); } catch { entries = []; }
    const names = entries.filter((e) => !e.isDirectory).map((e) => e.entryName.replace(/\\/g, '/'));
    const prefix = model.prefix || '';
    const readEntry = (rel) => {
      const name = findZipEntry(names, prefix + String(rel).replace(/\\/g, '/'));
      if (!name) return null;
      try { return z.readFile(name); } catch { return null; }
    };
    const ysmEntry = names.find((n) => new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}ysm\\.json$`, 'i').test(n)) || names.find((n) => /(^|\/)ysm\.json$/i.test(n));
    let ysmJson = null;
    if (ysmEntry) {
      try { ysmJson = JSON.parse(String(z.readAsText(ysmEntry)).replace(/^\uFEFF/, '')); } catch { ysmJson = null; }
    }
    let geometryRel = '';
    let textureRel = '';
    if (ysmJson) {
      const player = (ysmJson.files && ysmJson.files.player) || {};
      geometryRel = (player.model && player.model.main) || '';
      const defTex = ysmJson.properties && ysmJson.properties.default_texture;
      textureRel = pickYsmTexture(player.texture, defTex);
    }
    if (!geometryRel) geometryRel = 'main.json';
    const geoBuf = readEntry(geometryRel);
    if (geoBuf && geoBuf.length <= 32 * 1024 * 1024) {
      try { geometry = JSON.parse(geoBuf.toString('utf8').replace(/^\uFEFF/, '')); } catch { geometry = null; }
    }
    let texBuf = textureRel ? readEntry(textureRel) : null;
    if (!texBuf) {
      const lowerPrefix = String(prefix || '').toLowerCase();
      const pngs = names.filter((n) => n.toLowerCase().endsWith('.png') && (!lowerPrefix || n.toLowerCase().startsWith(lowerPrefix))).sort();
      const pick = pngs.find((n) => /(^|\/)main\.png$/i.test(n)) || pngs[0];
      if (pick) { try { texBuf = z.readFile(pick); } catch { texBuf = null; } }
    }
    textureBuf = texBuf;
  }

  if (textureBuf) {
    const info = pngInfo(textureBuf);
    if (info) textureBuf = textureBuf.subarray(0, textureBuf.length); // 保持原 buffer
    if (!info) textureBuf = null;
    else record = { width: info.width, height: info.height };
  }
  return {
    id: model.id,
    name: model.name,
    author: model.author,
    kind: model.kind,
    geometry,
    texture: textureBuf ? `data:image/png;base64,${textureBuf.toString('base64')}` : '',
    textureWidth: record ? record.width : 0,
    textureHeight: record ? record.height : 0,
  };
}

function selectYsm({ versionId = '', id = '' } = {}) {
  const idx = readIndex();
  const ysmRoot = resolveYsmRoot(versionId);
  const models = listYsmModels(ysmRoot);
  if (!models.some((m) => m.id === id)) throw new Error('衣柜里没有这个 YSM 模型');
  idx.selectedYsm = id;
  writeIndex(idx);
  return { selectedYsm: id, models };
}

function importYsm({ versionId = '', paths = [], mode = 'file' } = {}) {
  const ysmRoot = resolveYsmRoot(versionId);
  const customDir = P.ensureDir(path.join(ysmRoot, 'custom'));
  const imported = [];
  for (const src of (Array.isArray(paths) ? paths : [])) {
    const p = String(src || '');
    if (!p) continue;
    let st = null;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) {
      const dest = uniquePath(customDir, safeName(path.basename(p), 'model'));
      fs.cpSync(p, dest, { recursive: true });
      imported.push(path.basename(dest));
    } else if (st.isFile()) {
      if (mode === 'folder') continue;
      if (!/\.(ysm|zip)$/i.test(p)) throw new Error(`不支持的模型文件：${path.basename(p)}（只支持 .ysm / .zip 或模型文件夹）`);
      if (st.size > MAX_YSM_FILE_BYTES) throw new Error(`模型文件太大：${path.basename(p)}`);
      if (/\.zip$/i.test(p)) {
        // 导入前确认压缩包里确实有 YSM 模型
        const info = zipModelInfo(p, path.basename(p), '');
        if (!info) throw new Error(`压缩包里没有找到 ysm.json / main.json：${path.basename(p)}`);
      }
      const dest = uniquePath(customDir, safeName(path.basename(p), 'model.ysm'));
      fs.copyFileSync(p, dest);
      imported.push(path.basename(dest));
    }
  }
  if (!imported.length) throw new Error('没有导入任何 YSM 模型');
  return { imported, dir: ysmRoot, models: listYsmModels(ysmRoot) };
}

module.exports = {
  wardrobeDir, skinsDir, indexFile, listSkins, importSkin, selectSkin, removeSkin,
  fetchAccountSkin, syncAccountSkin, isPremiumAccount, context, listYsmModels, ysmData, selectYsm, importYsm,
  launcherYsmRoot, ysmStyleEnabled,
  platformRoot, hasYsmMod, detectVariant, pngInfo, validSkinSize, decodePng, parseYsmTextMeta,
  safeName, uniquePath,
};
