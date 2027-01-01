'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { safeStorage } = require('electron');
const P = require('./paths');

const DEFAULT_CONFIG = {
  gameDir: '',
  javaPath: '',
  memoryMb: 2048,
  memoryAuto: true,       // 内存动态调优（按物理内存总量、可用内存与实例模组数自动计算）；false 为手动滑块
  downloadSource: 'official', // official | bmclapi | smart（官方优先，失败回退 BMCLAPI 及阿里云 / 腾讯云 Maven）
  selectedVersion: '',
  lastLaunchVersion: '',
  showSnapshots: false,
  autoDownloadJava: true,
  autoUpdate: true,       // 启动后自动检查 GitHub Releases 启动器新版本
  updateRepo: 'FunnyBoxCute/SpruceLauncher', // 自动更新来源仓库（owner/repo）
  updateProxy: '',        // 可选 GitHub 下载加速前缀（如 https://ghproxy.net/），留空使用内置默认镜像列表 + 直连兜底
  dismissedUpdateVersion: '', // 用户点过「暂不更新」的版本 tag
  closeToTray: false,
  language: 'zh-CN',
  curseforgeApiKey: '',
  installDependencies: true,
  cornerRadius: 6,        // 默认缩小圆角幅度；0–20 可在设置中实时调整
  bgColor: '#ced0b8',     // 背景主色调（设置 → 外观可调，始终不透明）
  bgOpacity: 58,          // 亚克力界面控件通透度（25–85，数值越低越通透）
  acrylicEnabled: false,  // 亚克力透明界面，默认关闭；仅 UI 控件透明，背景不透明
  transparencyMode: 'default', // 界面通透：opaque 不透明 / default 默认 / acrylic 亚克力
  bgImage: '',            // 背景图片（空 = 纯色；spruce-asset://cache/bg/... 为自定义图片/视频；builtin:geometry / builtin:aurora 为内置背景）
  bgImageName: '',        // 背景图片原始文件名（仅用于设置页显示）
  defaultEdition: 'java', // java | bedrock，可选默认启动/下载基岩版
  versionIsolation: true, // 版本隔离：每个版本使用独立的 saves / mods / config 目录
  onboarded: false,       // 是否已完成首次启用向导
  hasLaunched: false,     // 是否成功启动过游戏（解锁内置「简约几何」背景）
  toastDuration: 2000,    // 弹出通知默认显示时长（毫秒），设置页可调
  versionLayout: 'list',  // 下载页版本列表布局：list 列表（默认）| grid 网格
  worldTabStyle: 'static', // 世界管理版本栏样式：static 经典静态标签（默认）| marquee 多行弹幕滚动
  textColorMode: 'light',  // 深浅色模式：light 浅色黑字（默认）| dark 深色白字 | system 跟随系统 | auto 自由按背景明暗
  worldTabRows: 2,        // 世界管理版本栏行数（弹幕模式上限 = 版本总数 ÷ 3；经典模式上限 = 版本数）
  brandTitle: '',         // 自定义标题栏名称（空 = 默认「云杉启动器」）
  brandIcon: '',          // 自定义标题栏图标 URL（spruce-asset://cache/brand/...；空 = 默认/主题 Logo）
  brandIconName: '',      // 自定义标题栏图标原始文件名（仅设置页展示）
  uiAnimations: true,     // 界面动画（默认开启）；关闭为实验性省内存模式，可在 设置 → 更多 里切换
  liteMode: false,        // 低配模式：关闭全部背景模糊与玻璃半透明，统一纯色实心界面（低端 GPU / 集显更流畅）
  fireworkDanmaku: false, // 实验性：世界管理页滚动弹幕使用烟花配色（红/橙/黄系，不受深浅色模式影响）
  betaMode: false,
  bedrockAsVersion: true, // 实验性：把系统已安装的基岩版（正式版 Bedrock / 预览版 BedrockPre）并入版本列表，可与 Java 版本一起选中启动
  bedrockEngine: false,   // 实验性（默认关闭）：基岩版多版本隔离实例 + LeviLamina 加载器与模组（首次使用自动下载 LeviLauncher 引擎）
  seedmapAnyLocal: false, // 种子地图（实验性）：开启后本地版本可选任意本地版本；默认只列可启动的版本
  seedmap3d: false, // 种子地图 3D 地形预览（实验性）：默认隐藏，开启后种子地图页才出现 3D 切换；默认仍为 2D 区块地图
  newHomeMenu: false, // 新式菜单（实验性）：主菜单改为可旋转的 3D 玩家模型 + 日历与游玩记录 + 衣柜（实例装有 YesSteveModel 时显示 YSM 模型）
  skinLayers3d: false, // 3D皮肤层样式（实验性）：皮肤外层（帽子/外套/袖子/裤子）按不透明像素凸起为 3D 皮肤层（类 3D Skin Layers）
  ysmStyle: false, // YSM样式（实验性）：衣柜与主页直接使用 YSM 模型（不再要求实例内安装 YesSteveModel，模型存于启动器数据目录 wardrobe/ysm）
  nhAutoRotate: true, // 新式菜单：主页 3D 玩家模型自动旋转（可在模型右下角随时切换，默认开启）
  favoriteVersions: [],   // 喜欢 / 收藏的版本 ID
  versionMeta: {},        // 每个版本的独立设置 { [id]: { alias, memoryMb, javaPath, note, lastLaunched } }
  versionFolders: [],     // 版本管理里额外添加的游戏文件夹 [{ path, label }]
  versionSidebarWidth: 0, // 版本任务栏宽度（0 = 默认 220px，可在版本页拖动右边缘调整）
  windowSize: null,       // 上次调整的窗口大小 { width, height }，永久保留
  titlebarHeight: 0,      // 标题栏高度（0 = 默认 46px，拖动标题栏下边缘调整）
  servers: [],            // 收藏的多人服务器 [{ name, address, port }]
  themeId: '',            // 当前启用的主题 ID（.spruce/themes/<id>）
  themeWelcomeShown: [],  // 已展示过「首次启用欢迎通知」的主题 ID 列表
  themeNoticeMode: 'always', // 切换主题通知：always 总是通知（每次启用必弹）| default 默认（每主题仅提醒一次）
  sfxEnabled: true,       // 主题包界面音效开关（主题 sounds 槽位）
  sfxVolume: 80,          // 界面音效音量 0-100（与主题 sounds.volume 相乘）
  musicVolume: 60,        // 音乐盒音量 0-100（与主题 sounds.musicVolume 相乘）
  importedMusic: [],      // 导入到音乐盒的本地音乐 [{ title, file }]（文件存于数据目录 music/）
  vinylSize: 68,          // 音乐唱片大小（px，40-160，实验性里可调）
};

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  P.ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

let configCache = null;

function defaultMemoryMb() {
  const totalMb = os.totalmem() / 1048576;
  // 约 1/4 物理内存，限制在 1–4GB
  return Math.min(4096, Math.max(1024, Math.floor((totalMb / 4) / 512) * 512));
}

function getConfig() {
  if (configCache) return configCache;
  P.ensureBaseDirs();
  const raw = readJson(P.configFile(), {});
  configCache = { ...DEFAULT_CONFIG, ...raw };
  // 旧版默认内置背景「Win2K-松树林与湖」已移除，旧配置回退为纯色
  if (configCache.bgImage === 'builtin:win2k') {
    configCache.bgImage = '';
    configCache.bgImageName = '';
  }
  if (!configCache.memoryMb) configCache.memoryMb = defaultMemoryMb();
  if (!configCache.gameDir) configCache.gameDir = P.defaultGameDir();
  return configCache;
}

function setConfig(patch) {
  const cfg = { ...getConfig(), ...patch };
  configCache = cfg;
  writeJson(P.configFile(), cfg);
  return cfg;
}

// ---------------- 账号存储（敏感字段用系统 DPAPI 加密） ----------------

function encryptValue(value) {
  if (typeof value !== 'string' || !value) return value;
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      return { $enc: true, v: safeStorage.encryptString(value).toString('base64') };
    }
  } catch { /* fallthrough */ }
  return value;
}

function decryptValue(value) {
  if (!value || typeof value !== 'object' || !value.$enc) return value;
  try {
    return safeStorage.decryptString(Buffer.from(value.v, 'base64'));
  } catch {
    return '';
  }
}

const SECRET_FIELDS = ['accessToken', 'refreshToken', 'clientToken'];

function sanitizeForDisk(account) {
  const out = { ...account };
  for (const key of SECRET_FIELDS) {
    if (out[key]) out[key] = encryptValue(out[key]);
  }
  if (out.password) delete out.password;
  return out;
}

function hydrateAccount(account) {
  const out = { ...account };
  for (const key of SECRET_FIELDS) {
    if (out[key]) out[key] = decryptValue(out[key]);
  }
  return out;
}

function loadAccounts() {
  P.ensureBaseDirs();
  const raw = readJson(P.accountsFile(), { accounts: [], activeId: null });
  const accounts = (raw.accounts || []).map(hydrateAccount);
  return { accounts, activeId: raw.activeId || (accounts[0] && accounts[0].id) || null };
}

function saveAccounts(state) {
  const safe = {
    activeId: state.activeId || null,
    accounts: (state.accounts || []).map(sanitizeForDisk),
  };
  writeJson(P.accountsFile(), safe);
  return state;
}

function getActiveAccount() {
  const state = loadAccounts();
  return state.accounts.find((a) => a.id === state.activeId) || null;
}

function upsertAccount(account) {
  const state = loadAccounts();
  const idx = state.accounts.findIndex((a) => a.id === account.id);
  if (idx >= 0) state.accounts[idx] = { ...state.accounts[idx], ...account };
  else state.accounts.unshift(account);
  state.activeId = account.id;
  saveAccounts(state);
  return state;
}

function removeAccount(id) {
  const state = loadAccounts();
  state.accounts = state.accounts.filter((a) => a.id !== id);
  if (state.activeId === id) state.activeId = state.accounts[0] ? state.accounts[0].id : null;
  saveAccounts(state);
  return state;
}

function setActiveAccount(id) {
  const state = loadAccounts();
  if (state.accounts.some((a) => a.id === id)) {
    state.activeId = id;
    saveAccounts(state);
  }
  return state;
}

function publicAccount(a) {
  if (!a) return null;
  return {
    id: a.id, type: a.type, name: a.name, uuid: a.uuid,
    authlibServer: a.authlibServer || '', expiresAt: a.expiresAt || 0,
    avatarUrl: a.avatarUrl || '', skinUrl: a.skinUrl || '', createdAt: a.createdAt || 0,
  };
}

module.exports = {
  DEFAULT_CONFIG, getConfig, setConfig, readJson, writeJson,
  resetCache: () => { configCache = null; },
  loadAccounts, saveAccounts, getActiveAccount, upsertAccount, removeAccount,
  setActiveAccount, publicAccount,
};
