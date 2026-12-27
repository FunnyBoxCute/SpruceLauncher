'use strict';

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { dialog, BrowserWindow, shell } = require('electron');
const P = require('./paths');
const S = require('./store');

// 主题可覆盖的 CSS 变量白名单（均为现有界面使用的颜色 / 质感变量）
const THEME_VARS = [
  '--green', '--green-deep', '--green-dark', '--green-soft',
  // 实心主色：保证白字按钮对比度（未声明时由程序自动派生）
  '--green-solid', '--green-solid-deep', '--olive-solid', '--olive-solid-deep',
  '--sand', '--cream', '--cream-bright', '--olive', '--olive-deep',
  '--ink', '--ink-2', '--ink-3', '--title-bg', '--line',
  '--shadow-soft', '--shadow-card', '--bg-color', '--solid-side',
  '--glass-alpha', '--glass-side', '--glass-title',
  '--glow-light', '--glow-deep', '--glow-warm',
  '--glass-surface', '--glass-surface-soft', '--glass-surface-strong',
  '--glass-pop', '--glass-hover', '--glass-pill', '--glass-input',
  '--glass-input-focus', '--glass-border', '--glass-border-soft',
  '--glass-shadow', '--glass-inset', '--glass-blur', '--glass-blur-sm',
  '--glass-blur-1', '--glass-blur-2', '--glass-blur-3', '--glass-blur-4',
  '--radius-scale',
];

// 主题可以隐藏 / 重命名的「设置 → 外观」项目
// 主题可声明的窗口控件（标题栏右上角最小化 / 关闭按钮）颜色；未声明时保留启动器默认样式
const WINDOW_CONTROL_KEYS = ['color', 'hoverColor', 'hoverBg', 'closeHoverBg', 'closeHoverColor'];

const APPEARANCE_ITEMS = [
  'transparency', 'cornerRadius', 'bgColor', 'bgImage', 'builtinBg',
  'bgOpacity', 'textColorMode', 'defaultEdition', 'toastDuration',
  'versionLayout', 'worldTabStyle', 'worldTabRows', 'resetScale',
];

const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const AUDIO_EXT = ['.mp3', '.ogg', '.wav', '.m4a', '.flac', '.aac'];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 80 * 1024 * 1024;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const MAX_AUDIO_TOTAL_BYTES = 60 * 1024 * 1024;
const MAX_AUDIO_FILES = 24;
// 主题可提供的界面音效槽位（theme.json → sounds.<slot> = 音频文件）
const SOUND_SLOTS = ['click', 'hover', 'toggle', 'navigate', 'notify', 'success', 'error', 'launch', 'launched', 'welcome'];

const BUILTIN_DIR = path.join(__dirname, '..', 'builtin-themes');
let builtinSynced = false;

function builtinIds() {
  try {
    return fs.readdirSync(BUILTIN_DIR).filter((name) => {
      try {
        return fs.statSync(path.join(BUILTIN_DIR, name)).isDirectory()
          && fs.existsSync(path.join(BUILTIN_DIR, name, 'theme.json'));
      } catch { return false; }
    });
  } catch { return []; }
}

// 自带主题随应用打包在 src/main/builtin-themes，首次访问主题时同步到数据目录 themes/
function ensureBuiltinThemes() {
  if (builtinSynced) return;
  builtinSynced = true;
  for (const id of builtinIds()) {
    try {
      const srcDir = path.join(BUILTIN_DIR, id);
      const dstDir = path.join(P.themesDir(), id);
      const srcJson = fs.readFileSync(path.join(srcDir, 'theme.json'), 'utf8');
      let same = false;
      try {
        same = fs.readFileSync(path.join(dstDir, 'theme.json'), 'utf8') === srcJson;
        if (same) {
          for (const name of fs.readdirSync(srcDir)) {
            const a = path.join(srcDir, name);
            const b = path.join(dstDir, name);
            if (fs.statSync(a).isFile() && (!fs.existsSync(b) || fs.statSync(b).size !== fs.statSync(a).size)) {
              same = false;
              break;
            }
          }
        }
      } catch { same = false; }
      if (same) continue;
      fs.rmSync(dstDir, { recursive: true, force: true });
      fs.mkdirSync(dstDir, { recursive: true });
      for (const name of fs.readdirSync(srcDir)) {
        const a = path.join(srcDir, name);
        if (fs.statSync(a).isFile()) fs.copyFileSync(a, path.join(dstDir, name));
      }
    } catch { /* 单个内置主题同步失败不影响启动 */ }
  }
}

function themesDir() {
  const dir = P.ensureDir(P.themesDir());
  ensureBuiltinThemes();
  return dir;
}

function safeAsset(ref) {
  const s = String(ref || '').trim().replace(/\\/g, '/');
  if (!s || s.length > 160) return '';
  if (s.startsWith('/') || s.includes('..') || /^[A-Za-z]:/.test(s)) return '';
  if (!/^[A-Za-z0-9._/-]+$/.test(s)) return '';
  if (!IMAGE_EXT.includes(path.extname(s).toLowerCase())) return '';
  return s;
}

function safeAudio(ref) {
  const s = String(ref || '').trim().replace(/\\/g, '/');
  if (!s || s.length > 160) return '';
  if (s.startsWith('/') || s.includes('..') || /^[A-Za-z]:/.test(s)) return '';
  if (!/^[A-Za-z0-9._/-]+$/.test(s)) return '';
  if (!AUDIO_EXT.includes(path.extname(s).toLowerCase())) return '';
  return s;
}

function cleanCssText(v, max) {
  let s = String(v == null ? '' : v);
  if (s.length > max) s = s.slice(0, max);
  return s
    .replace(/<\/?\s*style[^>]*>/gi, '')
    .replace(/@import\b/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/expression\s*\(/gi, '')
    .replace(/-moz-binding/gi, '');
}

function cleanCssValue(v) {
  let s = String(v == null ? '' : v).trim();
  if (!s || s.length > 240) return '';
  if (/[;{}<>]/.test(s)) return '';
  if (/url\s*\(/i.test(s) && !/asset:/i.test(s)) return '';
  if (/@import|javascript\s*:|expression\s*\(/i.test(s)) return '';
  return s;
}

function slugify(raw) {
  const s = String(raw || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || '';
}

function normalizeTheme(raw, folder) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let id = slugify(src.id);
  if (!id) id = slugify(folder) || `theme-${Date.now().toString(36)}`;
  const colors = {};
  if (src.colors && typeof src.colors === 'object' && !Array.isArray(src.colors)) {
    for (const [k0, v0] of Object.entries(src.colors).slice(0, 80)) {
      const k = String(k0 || '').trim();
      if (!THEME_VARS.includes(k)) continue;
      const v = cleanCssValue(v0);
      if (v) colors[k] = v;
    }
  }

  let background = null;
  if (src.background && typeof src.background === 'object') {
    const b = src.background;
    const image = safeAsset(b.image);
    if (image) {
      const sizeRaw = String(b.size || 'cover').trim().toLowerCase();
      const size = ['cover', 'contain', 'auto'].includes(sizeRaw) ? sizeRaw : (/%|px$/i.test(sizeRaw) ? sizeRaw : 'cover');
      const repeatRaw = String(b.repeat || 'no-repeat').trim().toLowerCase();
      const repeat = ['no-repeat', 'repeat', 'repeat-x', 'repeat-y'].includes(repeatRaw) ? repeatRaw : 'no-repeat';
      const posRaw = String(b.position || 'center').trim();
      const position = /^[a-z0-9.% -]{1,40}$/i.test(posRaw) ? posRaw : 'center';
      const num = (v, min, max, def) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
      };
      const dimColor = cleanCssValue(b.dimColor || '#000000') || '#000000';
      background = {
        image,
        opacity: num(b.opacity, 0, 1, 0.9),
        blur: Math.round(num(b.blur, 0, 40, 0)),
        dim: num(b.dim, 0, 1, 0.2),
        dimColor,
        size,
        position,
        repeat,
      };
    }
  }

  const images = {};
  if (src.images && typeof src.images === 'object' && !Array.isArray(src.images)) {
    for (const key of ['logo']) {
      const f = safeAsset(src.images[key]);
      if (f) images[key] = f;
    }
  }

  // 主题音效与音乐盒：sounds.<槽位> = 音频文件；sounds.music = [{ title, src }] 曲目列表
  const sounds = { music: [] };
  if (src.sounds && typeof src.sounds === 'object' && !Array.isArray(src.sounds)) {
    const sd = src.sounds;
    for (const slot of SOUND_SLOTS) {
      const f = safeAudio(sd[slot]);
      if (f) sounds[slot] = f;
    }
    const num = (v, min, max, def) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
    };
    sounds.volume = num(sd.volume, 0, 1, 1);
    sounds.musicVolume = num(sd.musicVolume, 0, 1, 1);
    const list = Array.isArray(sd.music) ? sd.music : [];
    for (const item of list.slice(0, 12)) {
      let file = '';
      let title = '';
      if (typeof item === 'string') {
        file = safeAudio(item);
        title = path.basename(file, path.extname(file));
      } else if (item && typeof item === 'object') {
        file = safeAudio(item.src || item.file);
        title = String(item.title == null ? '' : item.title).replace(/[<>]/g, '').trim().slice(0, 48);
        if (!title) title = path.basename(file, path.extname(file));
      }
      if (file) sounds.music.push({ title: title || file, src: file });
    }
  }

  const appearance = { hide: [], labels: {} };
  if (src.appearance && typeof src.appearance === 'object') {
    const ap = src.appearance;
    if (Array.isArray(ap.hide)) {
      appearance.hide = [...new Set(ap.hide.map((x) => String(x || '').trim()).filter((x) => APPEARANCE_ITEMS.includes(x)))].slice(0, 20);
    }
    if (ap.labels && typeof ap.labels === 'object' && !Array.isArray(ap.labels)) {
      for (const [k, v] of Object.entries(ap.labels).slice(0, 20)) {
        if (!APPEARANCE_ITEMS.includes(k)) continue;
        const label = String(v == null ? '' : v).replace(/[<>]/g, '').trim().slice(0, 24);
        if (label) appearance.labels[k] = label;
      }
    }
  }

  const windowControls = {};
  if (src.windowControls && typeof src.windowControls === 'object' && !Array.isArray(src.windowControls)) {
    for (const key of WINDOW_CONTROL_KEYS) {
      if (src.windowControls[key] == null) continue;
      const v = cleanCssValue(src.windowControls[key]);
      if (v) windowControls[key] = v;
    }
  }

  // 窗口外形：主题 JSON 可声明圆角或方角（默认方角，与旧版一致）
  const windowCfg = { corners: 'square', radius: 12 };
  if (src.window && typeof src.window === 'object' && !Array.isArray(src.window)) {
    const w = src.window;
    const corner = String(w.corners || '').trim().toLowerCase();
    if (corner === 'rounded' || corner === 'square') windowCfg.corners = corner;
    const r = Number(w.radius);
    if (Number.isFinite(r)) windowCfg.radius = Math.max(0, Math.min(28, Math.round(r)));
  }

  // 首次启用时通过通知展示的欢迎语（可选，每个主题只通知一次）
  let welcome = null;
  if (src.welcome && typeof src.welcome === 'object' && !Array.isArray(src.welcome)) {
    const title = String(src.welcome.title == null ? '' : src.welcome.title).replace(/[<>]/g, '').trim().slice(0, 48);
    const text = String(src.welcome.text == null ? '' : src.welcome.text).replace(/[<>]/g, '').trim().slice(0, 300);
    if (title || text) welcome = { title, text };
  }

  const css = src.css ? cleanCssText(src.css, 120000) : '';
  const out = {
    schema: 1,
    id,
    name: String(src.name || id).replace(/[<>]/g, '').trim().slice(0, 48) || id,
    version: String(src.version || '1.0.0').slice(0, 24),
    author: String(src.author || '').replace(/[<>]/g, '').trim().slice(0, 40),
    description: String(src.description || '').replace(/[<>]/g, '').trim().slice(0, 160),
    colors,
    background,
    images,
    sounds,
    window: windowCfg,
    windowControls,
    keepUserBackground: Boolean(src.keepUserBackground), // 特别声明：保留用户之前设置的外观背景（默认由主题接管背景）
    appearance,
    welcome,
    css,
  };
  if (folder) out.folder = folder;
  return out;
}

function assetVersion(folder) {
  try {
    const dir = path.join(themesDir(), folder);
    let max = 0;
    for (const name of fs.readdirSync(dir)) {
      try {
        const st = fs.statSync(path.join(dir, name));
        if (st.isFile()) max = Math.max(max, st.mtimeMs);
      } catch { /* ignore */ }
    }
    return String(Math.round(max));
  } catch {
    return '0';
  }
}

function loadThemeFolder(folder) {
  try {
    const file = path.join(themesDir(), folder, 'theme.json');
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const theme = normalizeTheme(raw, folder);
    theme.id = folder;
    theme.assetVersion = assetVersion(folder);
    return theme;
  } catch {
    return null;
  }
}

function summary(theme, activeId) {
  return {
    id: theme.id,
    name: theme.name,
    version: theme.version,
    author: theme.author,
    description: theme.description,
    active: theme.id === activeId,
    builtin: builtinIds().includes(theme.id),
    hasBackground: Boolean(theme.background && theme.background.image),
    hasSounds: Boolean(
      theme.sounds && (theme.sounds.music.length > 0 || SOUND_SLOTS.some((slot) => Boolean(theme.sounds[slot])))
    ),
  };
}

function listThemes() {
  P.ensureBaseDirs();
  const activeId = S.getConfig().themeId || '';
  const dir = themesDir();
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const theme = loadThemeFolder(name);
    if (theme) out.push(summary(theme, activeId));
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return out;
}

// 主题切换通知：
// - always（总是通知，默认）：每次启用主题都弹出；主题未写 welcome 时给通用通知
// - default（默认）：同一主题只在首次启用时弹一次（记录在 themeWelcomeShown）
function takeWelcome(theme, mode) {
  if (!theme) return null;
  const always = mode === 'always';
  const cfg = S.getConfig();
  const shown = Array.isArray(cfg.themeWelcomeShown) ? cfg.themeWelcomeShown.map((x) => String(x || '')) : [];
  if (!always && shown.includes(theme.id)) return null;
  if (theme.welcome) {
    if (!always) {
      try {
        S.setConfig({ themeWelcomeShown: [...shown.filter((x) => x && x !== theme.id), theme.id].slice(-100) });
      } catch { /* ignore */ }
    }
    return { title: theme.welcome.title || '', text: theme.welcome.text || '' };
  }
  if (!always) return null;
  const name = theme.name || theme.id;
  return { title: '已启用主题', text: `当前主题：${name}` };
}

function activeTheme(opts = {}) {
  const cfg = S.getConfig();
  const activeId = cfg.themeId || '';
  const theme = activeId ? loadThemeFolder(activeId) : null;
  if (activeId && !theme) {
    try { S.setConfig({ themeId: '' }); } catch { /* ignore */ }
  }
  const mode = cfg.themeNoticeMode === 'default' ? 'default' : 'always';
  const notice = opts.notice && theme ? takeWelcome(theme, mode) : null;
  return {
    activeId: theme ? activeId : '',
    theme: theme || null,
    themes: listThemes(),
    notice,
  };
}

function safeExtractBase(entries) {
  // 支持 theme.json 在压缩包根目录或唯一顶层文件夹内
  const names = entries.filter((e) => !e.isDirectory).map((e) => e.entryName.replace(/\\/g, '/'));
  if (names.includes('theme.json')) return '';
  const roots = new Set(names.map((n) => n.split('/')[0]));
  if (roots.size === 1) {
    const root = [...roots][0];
    if (names.includes(`${root}/theme.json`)) return `${root}/`;
  }
  return null;
}

async function importTheme() {
  const parent = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
  const r = await dialog.showOpenDialog(parent, {
    title: '导入主题包（.lanchtheme）',
    properties: ['openFile'],
    filters: [
      { name: '云杉主题包', extensions: ['lanchtheme', 'zip'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return { canceled: true, ...activeTheme() };
  const filePath = r.filePaths[0];
  return importThemeFile(filePath);
}

function importThemeFile(filePath) {
  let zip;
  try {
    zip = new AdmZip(filePath);
  } catch (err) {
    return { canceled: false, error: '无法读取主题包（需要是 zip 改名得到的 .lanchtheme）', ...activeTheme() };
  }
  const entries = zip.getEntries();
  const base = safeExtractBase(entries);
  if (base === null) {
    return { canceled: false, error: '主题包缺少 theme.json（应位于压缩包根目录）', ...activeTheme() };
  }
  const themeEntry = entries.find((e) => !e.isDirectory && e.entryName.replace(/\\/g, '/') === `${base}theme.json`);
  let raw;
  try {
    raw = JSON.parse(themeEntry.getData().toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    return { canceled: false, error: 'theme.json 不是有效的 JSON：' + err.message, ...activeTheme() };
  }
  const baseName = path.basename(filePath).replace(/\.(lanchtheme|zip)$/i, '');
  let folder = slugify(raw && raw.id) || slugify(baseName) || ('theme-' + Date.now().toString(36));
  const theme = normalizeTheme(raw, folder);
  folder = theme.id;

  // 先解压到临时目录校验，再整体替换正式主题目录
  const tmpDir = path.join(P.cacheDir(), `theme-import-${process.pid}-${Date.now()}`);
  const images = [];
  const audios = [];
  let total = 0;
  let audioTotal = 0;
  const cleanup = () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ } };
  const fail = (error) => { cleanup(); return { canceled: false, error, ...activeTheme() }; };
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const name = entry.entryName.replace(/\\/g, '/');
      if (!name.startsWith(base)) continue;
      const rel = name.slice(base.length);
      const isImage = rel !== 'theme.json' && Boolean(safeAsset(rel));
      const isAudio = rel !== 'theme.json' && Boolean(safeAudio(rel));
      if (rel !== 'theme.json' && !isImage && !isAudio) continue;
      let data;
      try { data = entry.getData(); } catch { continue; }
      if (isImage) {
        if (!data || data.length > MAX_IMAGE_BYTES) {
          return fail(`图片 ${rel} 超过 20MB 限制`);
        }
        total += data.length;
        if (total > MAX_TOTAL_BYTES) {
          return fail('主题包图片总大小超过 80MB 限制');
        }
        images.push(rel);
      } else if (isAudio) {
        if (audios.length >= MAX_AUDIO_FILES) {
          return fail(`主题包音频文件超过 ${MAX_AUDIO_FILES} 个限制`);
        }
        if (!data || data.length > MAX_AUDIO_BYTES) {
          return fail(`音频 ${rel} 超过 20MB 限制`);
        }
        audioTotal += data.length;
        if (audioTotal > MAX_AUDIO_TOTAL_BYTES) {
          return fail('主题包音频总大小超过 60MB 限制');
        }
        audios.push(rel);
      }
      const dest = path.join(tmpDir, rel);
      if (!dest.startsWith(tmpDir + path.sep)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (isImage || isAudio) fs.writeFileSync(dest, data);
    }
    // 校验引用的图片都真实存在
    const need = [];
    if (theme.background && theme.background.image) need.push(theme.background.image);
    if (theme.images.logo) need.push(theme.images.logo);
    for (const ref of need) {
      if (!images.includes(ref)) {
        return fail(`theme.json 引用了不存在的图片：${ref}`);
      }
    }
    // 校验 sounds 里引用的音频文件都真实存在
    const needAudio = [];
    if (theme.sounds) {
      for (const slot of SOUND_SLOTS) if (theme.sounds[slot]) needAudio.push(theme.sounds[slot]);
      for (const m of theme.sounds.music || []) if (m.src) needAudio.push(m.src);
    }
    for (const ref of needAudio) {
      if (!audios.includes(ref)) {
        return fail(`theme.json 引用了不存在的音频：${ref}`);
      }
    }
    fs.writeFileSync(path.join(tmpDir, 'theme.json'), JSON.stringify(theme, null, 2), 'utf8');
    const destDir = path.join(themesDir(), folder);
    if (fs.existsSync(destDir)) fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    fs.renameSync(tmpDir, destDir);
  } catch (err) {
    return fail('导入主题失败：' + (err.message || err));
  }

  // 导入后自动应用新主题（每次启用都按通知设置弹出欢迎通知）
  try { S.setConfig({ themeId: folder }); } catch { /* ignore */ }
  const state = activeTheme({ notice: true });
  return { canceled: false, importedId: folder, ...state };
}

function applyTheme(id) {
  const want = String(id || '').trim();
  if (!want) {
    S.setConfig({ themeId: '' });
    return activeTheme();
  }
  const theme = loadThemeFolder(want);
  if (!theme) throw new Error('主题不存在或已损坏');
  S.setConfig({ themeId: theme.id });
  return activeTheme({ notice: true });
}

function removeTheme(id) {
  const want = String(id || '').trim();
  if (!want || want !== path.basename(want)) throw new Error('无效的主题 ID');
  if (builtinIds().includes(want)) throw new Error('内置主题无法删除');
  const dir = path.join(themesDir(), want);
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  if ((S.getConfig().themeId || '') === want) S.setConfig({ themeId: '' });
  return activeTheme();
}

function openThemeFolder() {
  const dir = themesDir();
  shell.openPath(dir);
  return dir;
}

module.exports = {
  THEME_VARS, APPEARANCE_ITEMS, SOUND_SLOTS, AUDIO_EXT,
  normalizeTheme, listThemes, activeTheme, importTheme, importThemeFile,
  applyTheme, removeTheme, openThemeFolder,
};
