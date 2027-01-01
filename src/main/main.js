'use strict';

const { app, BrowserWindow, Menu, ipcMain, dialog, shell, protocol, net, screen, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const P = require('./lib/paths');
const S = require('./lib/store');
const Platform = require('./lib/platform');

const IS_MAC = Platform.isMac();
const IS_WIN = Platform.isWindows();

// 重型模块按需加载，减少启动时的主进程内存与 require 耗时
const LIB_FILES = { J: 'java', M: 'mojang', Mem: 'memory', I: 'install', U: 'upgrade', L: 'launch', A: 'auth', MS: 'msauth', Modrinth: 'modrinth', Bedrock: 'bedrock', News: 'news', VH: 'versionhub', ET: 'terracotta', Th: 'theme', SU: 'selfupdate', HZ: 'horizon', BL: 'bedrocklevi' };
const lib = (name) => require('./lib/' + (LIB_FILES[name] || name));

const startedAt = Date.now();

// 关闭 GPU 硬件合成：部分机器 / 远程会话下硬件合成会导致 Electron 窗口整片白屏（渲染进程正常但画面不呈现）；
// 种子地图的 WebGL 3D 预览改由 SwiftShader 软件渲染提供（webPreferences.webgl=true + enable-unsafe-swiftshader），
// 显卡不可用或被屏蔽时仍可工作，最差回退 2D 俯视图
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.commandLine.appendSwitch('renderer-process-limit', '1');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=192');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('in-process-gpu');
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');
app.commandLine.appendSwitch('disable-extensions');
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('disable-crash-reporter');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-default-apps');
app.commandLine.appendSwitch('disable-features', 'MediaRouter,OptimizationHints,CalculateNativeWinOcclusion,Translate,BackForwardCache');

// 兼容旧版自解压器传入的 SPRUCE_PORTABLE_DIR；直接便携模式下自动取 EXE 所在目录
const PORTABLE_DIR = process.env.SPRUCE_PORTABLE_DIR || P.portableBase();
if (PORTABLE_DIR) {
  try {
    const userData = path.join(PORTABLE_DIR, '.spruce', 'electron');
    fs.mkdirSync(userData, { recursive: true });
    app.setPath('userData', userData);
  } catch { /* ignore */ }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'spruce-asset',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

let win = null;
let quitting = false;
// 深色模式（白字）时窗口 / 任务栏使用深色专用应用图标，由渲染层在深浅切换时同步
let windowIconDark = false;

// 同步自定义标题栏名称与图标到窗口标题 / 任务栏图标（渲染层 Logo 由 applyBrand 同步）
function applyWindowBrand(cfg) {
  if (!win || win.isDestroyed()) return;
  try {
    const c = cfg || S.getConfig();
    const t = String(c.brandTitle || '').trim();
    win.setTitle(t || `云杉启动器 ${app.getVersion()}`);
    const defaultIcon = path.join(__dirname, `../renderer/assets/${windowIconDark ? 'icon-dark.png' : 'icon-app.png'}`);
    let iconPath = defaultIcon;
    const raw = String(c.brandIcon || '');
    if (raw.startsWith('spruce-asset://')) {
      try {
        const u = new URL(raw);
        const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
        if (u.hostname === 'cache' && rel.startsWith('brand/brand-icon.')) {
          const base = path.resolve(P.cacheDir());
          const cand = path.resolve(base, rel);
          if (cand.startsWith(base + path.sep) && fs.existsSync(cand)) iconPath = cand;
        }
      } catch { /* ignore */ }
    }
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) {
      win.setIcon(img);
      // macOS 窗口图标由 Dock 显示，需单独同步；深浅色切换时一并更新
      if (IS_MAC && app.dock) {
        try { app.dock.setIcon(img); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
}

function send(channel, payload) {
  if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

// 游戏启动/退出事件：顺带记录游玩时长（新式菜单日历的「你游玩了」）
function emitGameEvent(ev) {
  try {
    if (ev && ev.type === 'spawn' && ev.versionId) lib('playlog').begin(ev.versionId);
    else if (ev && ev.type === 'exit' && ev.versionId) lib('playlog').end(ev.versionId);
  } catch { /* 记录失败不影响游戏事件 */ }
  send('game:event', ev);
}

function defaultWindowSize() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  // 默认窗口按原比例（约 1.554:1）缩小，小屏幕自动等比适配
  const RATIO = 1120 / 720;
  let height = Math.min(592, area.height - 60);
  let width = Math.round(height * RATIO);
  if (width > area.width - 80) {
    width = area.width - 80;
    height = Math.round(width / RATIO);
  }
  return { width, height };
}

// 主题声明的窗口外形：square 方角（默认）/ rounded 圆角（用窗口形状裁剪四角，不改变窗口不透明与缩放能力）
let windowShape = { corners: 'square', radius: 0 };

function applyWindowShape() {
  if (!win || win.isDestroyed()) return;
  // macOS 不支持窗口形状裁剪，窗口圆角由系统与 CSS 处理
  if (IS_MAC || typeof win.setShape !== 'function') return;
  try {
    const r0 = Math.max(0, Math.min(28, Math.round(Number(windowShape.radius) || 0)));
    if (windowShape.corners !== 'rounded' || !r0) {
      win.setShape([]);
      return;
    }
    const [w, h] = win.getContentSize();
    if (w < 8 || h < 8) return;
    const r = Math.min(r0, Math.floor(Math.min(w, h) / 2));
    const inset = (i) => {
      const dy = r - (i + 0.5);
      return Math.max(0, Math.ceil(r - Math.sqrt(Math.max(0, r * r - dy * dy))));
    };
    const rects = [];
    for (let i = 0; i < r; i++) {
      const dx = inset(i);
      const width = w - dx * 2;
      if (width <= 0) continue;
      rects.push({ x: dx, y: i, width, height: 1 });
      rects.push({ x: dx, y: h - 1 - i, width, height: 1 });
    }
    if (h - 2 * r > 0) rects.push({ x: 0, y: r, width: w, height: h - 2 * r });
    win.setShape(rects);
  } catch { /* 平台不支持窗口形状时保持方角 */ }
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const def = defaultWindowSize();
  let width = def.width;
  let height = def.height;
  // 上次调整过的窗口大小永久保留（重启后仍生效），超出当前屏幕时收回
  const savedSize = S.getConfig().windowSize;
  if (savedSize && Number(savedSize.width) >= 720 && Number(savedSize.height) >= 464) {
    width = Math.max(720, Math.min(area.width, Math.round(Number(savedSize.width))));
    height = Math.max(464, Math.min(area.height, Math.round(Number(savedSize.height))));
  }

  win = new BrowserWindow({
    width,
    height,
    minWidth: 720,
    minHeight: 464,
    center: true,
    // macOS 保留系统窗口并隐藏标题栏文字，左上角使用原生红黄绿按钮；
    // Windows / Linux 使用无边框窗口 + 界面自绘最小化 / 关闭按钮
    frame: IS_MAC,
    ...(IS_MAC ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 17 } } : {}),
    maximizable: false,
    // 窗口背景保持不透明；主题声明圆角时通过窗口形状裁剪，界面通透仍由页面样式实现
    backgroundColor: '#ced0b8',
    show: false,
    autoHideMenuBar: true,
    title: `云杉启动器 ${app.getVersion()}`,
    icon: path.join(__dirname, '../renderer/assets/icon-app.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      webgl: true, // 种子地图的 3D 地形预览需要 WebGL（不可用时页面自动回退 2D 俯视图）
      backgroundThrottling: true,
      v8CacheOptions: 'code',
      enableWebSQL: false,
      devTools: process.argv.includes('--dev'),
    },
  });

  win.webContents.session.setSpellCheckerEnabled(false);
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  applyWindowBrand(S.getConfig());
  win.once('ready-to-show', () => {
    applyWindowBrand(S.getConfig());
    win.show();
    console.log(`[STARTUP] window ready in ${Date.now() - startedAt} ms`);
  });

  if (process.argv.includes('--metrics')) {
    setTimeout(() => {
      try {
        const metrics = app.getAppMetrics().map((m) => `${m.type}${m.serviceName ? ':' + m.serviceName : ''}:${Math.round((m.memory && m.memory.workingSetSize || 0) / 1024)}MB`);
        console.log(`[METRICS] ${metrics.join(' ')} | main rss ${Math.round(process.memoryUsage().rss / 1048576)}MB`);
      } catch (err) { console.error('[METRICS] failed', err); }
      app.quit();
    }, 8000);
  }

  const shotArg = process.argv.find((a) => a.startsWith('--shot='));
  if (process.argv.includes('--screenshot') || shotArg) {
    try { win.setAlwaysOnTop(true, 'screen-saver'); win.moveTop(); } catch { /* ignore */ }
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) console.log('[renderer]', message);
    });
    win.webContents.on('did-fail-load', (_e, code, desc) => console.error('DID_FAIL_LOAD', code, desc));
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const shot = shotArg ? shotArg.slice('--shot='.length) : 'home';
          const scripts = {
            home: '',
            nhome: "App.navigate('home')",
            nhome_ysm: "App.selectVersion('YSM-Hero')",
            nhome_ysm3d: "setTimeout(async()=>{ await api.wardrobe.selectYsm('YSM-Hero','custom/Hero'); await App.selectVersion('YSM-Hero'); await App.refreshNewHome(); setTimeout(()=>{ try{ const v=App.state.newHome.viewer; if(v){ v.setAuto(false); v.setYaw(-0.5); } }catch(e){} }, 1800); }, 400); 0",
            nhome_plain: "App.selectVersion('Steve')",
            wardrobe: "setTimeout(()=>{ App.openWardrobe(); }, 700); 0",
            wardrobe_ysm: "App.selectVersion('YSM-Hero'); setTimeout(()=>App.openWardrobe(), 2000); 0",
            nhome_front: "setTimeout(()=>{ try { var v = App.state && App.state.newHome && App.state.newHome.viewer; if (v) { v.setAuto(false); v.setYaw(-0.5); } } catch(e) { console.error('front err '+e.message); } }, 2600); 0",
            seedmap: "App.navigate('seedmap')",
            seedmap_min: "App.navigate('seedmap'); setTimeout(()=>{ const c=document.querySelector('#smCanvas2d'); const r=c.getBoundingClientRect(); const cx=r.left+r.width/2, cy=r.top+r.height/2; for(let i=0;i<120;i++) c.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:cx,clientY:cy,deltaY:120,deltaMode:0})); setTimeout(()=>{ const d=window.SeedMap.debug(); console.error('SM_MIN_DBG '+JSON.stringify({range:d.view2d.range,scale:d.view2d.scale,min:d.view2d.min,tiles:d.view2d.tiles,pending:d.view2d.pending,markers:d.view2d.markersLoaded,dx:d.view2d.dx,dy:d.view2d.dy,half:d.view2d.half})); }, 2500); }, 5000); 0",
            dbg_smout: "App.navigate('seedmap'); setTimeout(()=>{ const c=document.querySelector('#smCanvas2d'); const r=c.getBoundingClientRect(); const cx=r.left+r.width/2, cy=r.top+r.height/2; for(let i=0;i<30;i++) c.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:cx,clientY:cy,deltaY:120,deltaMode:0})); setTimeout(()=>{ c.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:cx,clientY:cy,button:0,pointerId:7})); c.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:cx+280,clientY:cy-180,pointerId:7})); c.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:cx+280,clientY:cy-180,button:0,pointerId:7})); }, 1800); let n=0; window.__smt=setInterval(()=>{ n++; const d=window.SeedMap && window.SeedMap.debug ? window.SeedMap.debug() : null; let first=''; try{ var els=document.querySelectorAll('.page-stack > *, #pageStack > *'); first = Array.from(els).map(e=>e.className).join(' ## ').slice(0,160); }catch(e){} console.error('SMTRACK '+n+' page='+(window.App && App.state && App.state.page)+' range='+(d&&d.view2d&&d.view2d.range)+' tiles='+(d&&d.view2d&&d.view2d.tiles)+' pend='+(d&&d.view2d&&d.view2d.pending)+' kids='+first); if(n>36) clearInterval(window.__smt); }, 600); }, 5000); 0",
            seedmap_out: "App.navigate('seedmap'); setTimeout(()=>{ const c=document.querySelector('#smCanvas2d'); const r=c.getBoundingClientRect(); const cx=r.left+r.width/2, cy=r.top+r.height/2; for(let i=0;i<30;i++) c.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:cx,clientY:cy,deltaY:120,deltaMode:0})); setTimeout(()=>{ c.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:cx,clientY:cy,button:0,pointerId:7})); c.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:cx+280,clientY:cy-180,pointerId:7})); c.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:cx+280,clientY:cy-180,button:0,pointerId:7})); setTimeout(()=>{ const d=window.SeedMap.debug(); console.error('SM_OUT_DBG '+JSON.stringify({range:d.view2d.range,scale:d.view2d.scale,min:d.view2d.min,tiles:d.view2d.tiles,pending:d.view2d.pending,markers:d.view2d.markersLoaded,dx:d.view2d.dx,dy:d.view2d.dy})); }, 1500); }, 1800); }, 5000); 0",
            dbg_live: "(()=>{ const snap=(tag)=>{ try{ const nh=App.state.newHome||{}; const ctx=nh.ctx||{}; const cs=ctx.currentSkin||{}; const cv=document.getElementById('nhCanvas'); let px=''; if(cv){ try{ const d=cv.toDataURL('image/png'); px=' dataLen='+d.length; }catch(e){ px=' dataErr='+e.message; } } const imgs=Array.from(document.querySelectorAll('.wd-tile .wd-thumb img')).map(i=>i.naturalWidth+'x'+i.naturalHeight+':'+String(i.src||'').length); console.error('LIVE '+tag+' page='+App.state.page+' skin='+(cs.source||'-')+':'+(cs.name||'-')+':'+String(cs.dataUrl||'').length+' sel='+(ctx.selectedSkin||'-')+' ysm='+(ctx.ysm&&ctx.ysm.hasYsm)+' vkey='+(nh.viewerKey||'-')+' hidden='+(cv?cv.hidden:'n/a')+px+' tiles='+document.querySelectorAll('.wd-tile').length+' thumbs='+imgs.join(',')); }catch(e){ console.error('LIVE '+tag+' ERR '+e.message); } }; snap('t0'); setTimeout(()=>App.openWardrobe(), 700); setTimeout(()=>{ snap('t1'); const t=document.querySelector('[data-wd-skin=\"薄荷纤细.png\"]'); console.error('LIVE click target='+Boolean(t)); if(t) t.click(); }, 3000); setTimeout(()=>{ snap('t2'); App.openWardrobe(); }, 5000); setTimeout(()=>{ snap('t3'); }, 7200); setTimeout(()=>{ snap('t4'); }, 9000); })(); 0",
            settings_newhome: "App.navigate('more'); setTimeout(()=>{const el=document.querySelector('[data-act=\"toggle-newhome\"]'); if(el) el.scrollIntoView({block:'center'});}, 1000); 0",
            downloads: "App.navigate('downloads',{tab:'versions'})",
            loaders: "App.navigate('downloads',{tab:'loaders'})",
            loaders_dbg: "try { var orig = App.navigate; App.navigate = function(p,o){ console.error('NAVCALL ' + p + ' :: ' + ((new Error()).stack||'').split('\\n').slice(1,4).join(' | ')); return orig.call(App,p,o); }; App.navigate('downloads',{tab:'loaders'}); console.error('LDBG ok'); } catch(e) { console.error('LDBG err ' + e.message); } 0",
            mods: "App.navigate('downloads',{tab:'mods'})",
            bedrock: "App.navigate('downloads',{tab:'bedrock'})",
            settings: "App.navigate('settings')",
            appearance: "App.navigate('settings'); setTimeout(()=>{const el=document.querySelector('.page-stack'); if(el) el.scrollTop=95;}, 1100)",
            appearance_bg: "App.navigate('settings'); setTimeout(()=>{const el=document.querySelector('.page-stack'); if(el) el.scrollTop=780;}, 1000)",
            reset_scale: "App.navigate('settings'); setTimeout(()=>{const el=document.querySelector('.page-stack'); if(el) el.scrollTop=780;}, 900); setTimeout(()=>{const b=document.querySelector('[data-act=\"reset-ui-scale\"]'); if(b) b.click(); console.error('RS_DBG clicked=' + Boolean(b));}, 1800); 0",
            selects: "App.navigate('settings'); setTimeout(()=>{const el=document.querySelector('.page-stack'); if(el) el.scrollTop=560;}, 900); setTimeout(()=>{const b=document.querySelector('.setting-row .cselect-btn'); if(b) b.click();}, 1800)",
            worlds: "App.navigate('worlds')",
            contact: "App.navigate('contact')",
            multiplayer: "App.navigate('multiplayer')",
            account: "App.openAccountModal('microsoft')",
            account_authlib: "App.openAccountModal('authlib')",
            account_code: "App.openAccountModal('microsoft'); setTimeout(()=>{const b=document.querySelector('[data-aact=\"ms-start\"]'); if(b) b.click();}, 500)",
            skin: "App.openSkinModal('skin')",
            cape: "App.openSkinModal('cape')",
            menu: "document.querySelector('#accountChip').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:150,clientY:90}))",
            toast: "window.Components.toast({type:'success',title:'测试通知',text:'通知右侧现在有 X 可以单独关闭。',duration:0}); window.Components.toast({type:'info',title:'第二条通知',text:'所有通知都带关闭按钮。',duration:0}); 0",
            versionmenu: "document.querySelector('#versionBtn').click(); 0",
            versionhub: "App.openVersionHub(''); 0",
            version_settings: "setTimeout(()=>App.openVersionSettings('26.1.2',{}), 300); 0",
            install_screen: "App.navigate('downloads',{tab:'loaders'}); setTimeout(()=>{App.installUI.begin('loader',{title:'正在安装 Fabric 0.20.1',sub:'为 Minecraft 26.4.1 安装模组加载器'}); App.installUI.progress({stage:'libraries',percent:55,message:'下载依赖库'});}, 600); 0",
            install_api: "App.navigate('downloads',{tab:'loaders'}); setTimeout(()=>{App.installUI.begin('loader',{title:'正在安装 Fabric 0.20.1',sub:'为 Minecraft 26.4.1 安装模组加载器'}); App.installUI.progress({stage:'libraries',percent:55,message:'下载依赖库'});}, 600); setTimeout(()=>App.installUI.modProgress({title:'Fabric API',phase:'download',received:420000,total:900000}), 1300); 0",
            install_dock: "App.navigate('downloads',{tab:'loaders'}); setTimeout(()=>{App.installUI.begin('loader',{title:'正在安装 Fabric 0.20.1',sub:'为 Minecraft 26.4.1 安装模组加载器'}); App.installUI.progress({stage:'libraries',percent:55,message:'下载依赖库'});}, 600); setTimeout(()=>{App.state.installDocked = true; App.installUI.hide();}, 1300); 0",
            install_done: "App.navigate('downloads',{tab:'loaders'}); setTimeout(()=>{App.installUI.begin('loader',{title:'正在安装 Fabric 0.20.1',sub:'为 Minecraft 26.4.1 安装模组加载器'}); App.installUI.progress({stage:'libraries',percent:55,message:'下载依赖库'});}, 600); setTimeout(()=>App.installUI.done({text:'已自动选择该版本，并装好 Fabric API（fabric-api-0.92.2+1.20.1.jar）。', launchId:'26.1.2'}), 1300); 0",
            sidebar_resize: "App.openVersionHub(''); setTimeout(()=>{const r=document.querySelector('#sidebarResizer'); const s=document.querySelector('#sidebar'); const rect=r.getBoundingClientRect(); const x=rect.left+rect.width/2, y=rect.top+rect.height/2; const sw0=s.getBoundingClientRect().width; r.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:x,clientY:y,button:0,pointerId:1})); r.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:x+140,clientY:y,pointerId:1})); r.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:x+140,clientY:y,pointerId:1})); console.error('RESIZE_DBG x=' + x + ' rw=' + rect.width + ' startW=' + sw0 + ' after=' + s.getBoundingClientRect().width + ' dpr=' + window.devicePixelRatio + ' iw=' + window.innerWidth);}, 2200); 0",
            titlebar_resize: "setTimeout(()=>{const r=document.querySelector('#titlebarResizer'); const b=document.querySelector('#titlebar'); const rect=r.getBoundingClientRect(); const x=rect.left+rect.width/2, y=rect.top+rect.height/2; r.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:x,clientY:y,button:0,pointerId:1})); r.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:x,clientY:y+26,pointerId:1})); r.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:x,clientY:y+26,pointerId:1})); console.error('TBD_DBG h=' + b.getBoundingClientRect().height);}, 500); 0",
          };
          if (scripts[shot]) {
            await win.webContents.executeJavaScript(scripts[shot]);
            await new Promise((r) => setTimeout(r, (['loaders', 'account_code', 'cape', 'mods', 'nhome', 'nhome_ysm', 'nhome_plain', 'wardrobe', 'wardrobe_ysm', 'settings_newhome', 'nhome_front', 'dbg_nh', 'dbg_wd', 'dbg_ys', 'dbg_ys2'].includes(shot) ? 7000 : (['seedmap', 'seedmap_min', 'seedmap_out'].includes(shot) ? 12000 : (shot === 'dbg_smout' ? 23000 : (shot === 'dbg_live' ? 11000 : 3200))))));
          }
          const img = await win.webContents.capturePage();
          fs.writeFileSync(path.join(process.cwd(), `screenshot-${shot}.png`), img.toPNG());
          console.log('SCREENSHOT_SAVED', shot, img.getSize());
        } catch (err) {
          console.error('SCREENSHOT_FAILED', err);
        }
        app.quit();
      }, 6500);
    });
  }
  win.on('closed', () => { win = null; });

  // 窗口尺寸变化后防抖写入配置，永久保留
  let sizeSaveTimer = null;
  let shapeTimer = null;
  win.on('resize', () => {
    if (windowShape.corners === 'rounded' && windowShape.radius) {
      clearTimeout(shapeTimer);
      shapeTimer = setTimeout(applyWindowShape, 40);
    }
    clearTimeout(sizeSaveTimer);
    sizeSaveTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || win.isMinimized() || win.isMaximized() || win.isFullScreen()) return;
      const [w, h] = win.getSize();
      if (w < 720 || h < 464) return;
      const def = defaultWindowSize();
      if (Math.abs(w - def.width) <= 2 && Math.abs(h - def.height) <= 2) {
        if (S.getConfig().windowSize) {
          try { S.setConfig({ windowSize: null }); } catch { /* ignore */ }
        }
        return;
      }
      const prev = S.getConfig().windowSize;
      if (prev && prev.width === w && prev.height === h) return;
      try { S.setConfig({ windowSize: { width: w, height: h } }); } catch { /* ignore */ }
    }, 320);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const current = win.webContents.getURL();
    if (url !== current) e.preventDefault();
  });
  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
}

// ---------- 统一错误包装 ----------
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const e = new Error(msg);
      if (err && err.code) e.code = err.code;
      throw e;
    }
  });
}

function activeAccount() {
  const state = S.loadAccounts();
  return state.accounts.find((a) => a.id === state.activeId) || null;
}

function accountsPayload() {
  const state = S.loadAccounts();
  return {
    accounts: state.accounts.map(S.publicAccount),
    activeId: state.activeId,
    active: S.publicAccount(activeAccount()),
  };
}

function registerIpc() {
  // 窗口
  ipcMain.on('win:minimize', () => win && win.minimize());
  ipcMain.on('win:close', () => win && win.close());

  handle('app:info', async () => {
    const cfg = S.getConfig();
    return {
      name: '云杉启动器',
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      dataRoot: P.dataRoot(),
      gameDir: cfg.gameDir,
      versionsDir: P.versionsDir(cfg.gameDir),
      logsDir: P.logsDir(),
    };
  });

  // 启动器自身更新（GitHub Releases）
  handle('selfupdate:state', async () => lib('SU').getState());
  handle('selfupdate:check', async (_e, opts) => lib('SU').check({ manual: Boolean(opts && opts.manual) }));
  handle('selfupdate:download', async () => lib('SU').download());
  handle('selfupdate:apply', async () => lib('SU').apply());
  handle('selfupdate:open-page', async () => lib('SU').openPage());

  // 设置
  handle('settings:get', async () => S.getConfig());
  // 内存动态调优：按物理内存、当前可用内存与实例模组数实时给出推荐分配
  handle('system:memory-tune', async (_e, opts = {}) => {
    const cfg = S.getConfig();
    return lib('Mem').tuneMemory({
      gameDir: String((opts && opts.gameDir) || cfg.gameDir || ''),
      versionId: String((opts && opts.versionId) || '').trim().slice(0, 200),
    });
  });
  handle('settings:set', async (_e, patch) => {
    const clean = { ...(patch || {}) };
    if (clean.cornerRadius !== undefined) {
      clean.cornerRadius = Math.max(0, Math.min(16, Math.round(Number(clean.cornerRadius) || 0)));
    }
    if (clean.bgColor !== undefined) {
      const m = /^#?([0-9a-fA-F]{6})$/.exec(String(clean.bgColor || '').trim());
      clean.bgColor = m ? `#${m[1].toLowerCase()}` : '#ced0b8';
    }
    if (clean.bgOpacity !== undefined) {
      const n = Number(clean.bgOpacity);
      clean.bgOpacity = Number.isFinite(n) ? Math.max(25, Math.min(85, Math.round(n))) : 58;
    }
    if (clean.acrylicEnabled !== undefined) {
      clean.acrylicEnabled = Boolean(clean.acrylicEnabled);
    }
    if (clean.autoUpdate !== undefined) clean.autoUpdate = Boolean(clean.autoUpdate);
    if (clean.updateRepo !== undefined) {
      const r = String(clean.updateRepo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
      clean.updateRepo = /^[\w.-]+\/[\w.-]+$/.test(r) ? r : 'FunnyBoxCute/SpruceLauncher';
    }
    if (clean.updateProxy !== undefined) {
      const p = String(clean.updateProxy || '').trim();
      clean.updateProxy = (!p || /^https?:\/\//i.test(p)) ? p.slice(0, 200) : '';
    }
    if (clean.dismissedUpdateVersion !== undefined) {
      clean.dismissedUpdateVersion = String(clean.dismissedUpdateVersion || '').slice(0, 40);
    }
    if (clean.memoryAuto !== undefined) clean.memoryAuto = Boolean(clean.memoryAuto);
    if (clean.bedrockEngine !== undefined) clean.bedrockEngine = Boolean(clean.bedrockEngine);
    if (clean.downloadSource !== undefined && !['official', 'bmclapi', 'smart'].includes(clean.downloadSource)) {
      clean.downloadSource = 'official';
    }
    if (clean.memoryMb !== undefined) {
      const n = Number(clean.memoryMb);
      clean.memoryMb = Number.isFinite(n) && n > 0 ? Math.max(512, Math.min(65536, Math.round(n))) : 2048;
    }
    if (clean.transparencyMode !== undefined && !['opaque', 'default', 'acrylic'].includes(clean.transparencyMode)) {
      clean.transparencyMode = 'default';
    }
    if (clean.versionIsolation !== undefined) clean.versionIsolation = Boolean(clean.versionIsolation);
    if (clean.onboarded !== undefined) clean.onboarded = Boolean(clean.onboarded);
    if (clean.bgImage !== undefined) {
      const v = String(clean.bgImage || '').trim();
      clean.bgImage = /^(?:spruce-asset:[/][/]cache[/]bg[/][A-Za-z0-9._-]+([?]v=[0-9]+)?|builtin:geometry|builtin:aurora)$/.test(v) ? v.slice(0, 300) : '';
    }
    if (clean.bgImageName !== undefined) {
      clean.bgImageName = String(clean.bgImageName || '').slice(0, 120);
    }
    if (clean.defaultEdition !== undefined && !['java', 'bedrock'].includes(clean.defaultEdition)) {
      clean.defaultEdition = 'java';
    }
    if (clean.servers !== undefined) {
      const list = Array.isArray(clean.servers) ? clean.servers : [];
      clean.servers = list.slice(0, 50).map((s) => ({
        name: String((s && s.name) || '').trim().slice(0, 40) || '未命名服务器',
        address: String((s && s.address) || '').trim().slice(0, 253),
        port: Math.max(1, Math.min(65535, Math.round(Number(s && s.port) || 25565))),
      })).filter((s) => s.address);
    }
    if (clean.favoriteVersions !== undefined) {
      const list = Array.isArray(clean.favoriteVersions) ? clean.favoriteVersions : [];
      clean.favoriteVersions = [...new Set(list.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 200);
    }
    if (clean.versionMeta !== undefined) {
      const src = clean.versionMeta && typeof clean.versionMeta === 'object' && !Array.isArray(clean.versionMeta) ? clean.versionMeta : {};
      const out = {};
      for (const [rawKey, rawVal] of Object.entries(src).slice(0, 200)) {
        const key = String(rawKey || '').trim();
        if (!key || !rawVal || typeof rawVal !== 'object') continue;
        const item = {};
        if (rawVal.alias !== undefined) item.alias = String(rawVal.alias || '').trim().slice(0, 40);
        if (rawVal.note !== undefined) item.note = String(rawVal.note || '').trim().slice(0, 200);
        if (rawVal.javaPath !== undefined) item.javaPath = String(rawVal.javaPath || '').trim().slice(0, 500);
        if (rawVal.memoryMb !== undefined) {
          const n = Number(rawVal.memoryMb);
          item.memoryMb = Number.isFinite(n) && n > 0 ? Math.max(512, Math.min(65536, Math.round(n))) : 0;
        }
        if (rawVal.lastLaunched !== undefined) {
          const n = Number(rawVal.lastLaunched);
          if (Number.isFinite(n) && n > 0) item.lastLaunched = Math.round(n);
        }
        if (rawVal.defaultsApplied !== undefined) item.defaultsApplied = Boolean(rawVal.defaultsApplied);
        if (Object.keys(item).length) out[key] = item;
      }
      clean.versionMeta = out;
    }
    if (clean.versionFolders !== undefined) {
      const list = Array.isArray(clean.versionFolders) ? clean.versionFolders : [];
      clean.versionFolders = list.slice(0, 20).map((f) => ({
        path: String((f && f.path) || '').trim(),
        label: String((f && f.label) || '').trim().slice(0, 60),
      })).filter((f) => f.path);
    }
    if (clean.hasLaunched !== undefined) clean.hasLaunched = Boolean(clean.hasLaunched);
    if (clean.versionSidebarWidth !== undefined) {
      const n = Number(clean.versionSidebarWidth);
      clean.versionSidebarWidth = Number.isFinite(n) && n >= 220 ? Math.min(460, Math.round(n)) : 0;
    }
    if (clean.toastDuration !== undefined) {
      const n = Number(clean.toastDuration);
      clean.toastDuration = Number.isFinite(n) && n > 0 ? Math.max(500, Math.min(20000, Math.round(n))) : 2000;
    }
    if (clean.versionLayout !== undefined && !['list', 'grid'].includes(clean.versionLayout)) {
      clean.versionLayout = 'list';
    }
    if (clean.worldTabStyle !== undefined && !['static', 'marquee'].includes(clean.worldTabStyle)) {
      clean.worldTabStyle = 'static';
    }
    if (clean.textColorMode !== undefined) {
      const legacy = { off: 'light', black: 'light', white: 'dark' }[clean.textColorMode];
      const m = legacy || clean.textColorMode;
      clean.textColorMode = ['light', 'dark', 'system', 'auto'].includes(m) ? m : 'light';
    }
    if (clean.worldTabRows !== undefined) {
      const r = Number(clean.worldTabRows);
      clean.worldTabRows = Number.isFinite(r) ? Math.max(1, Math.min(10, Math.round(r))) : 2;
    }
    if (clean.themeNoticeMode !== undefined && !['default', 'always'].includes(clean.themeNoticeMode)) {
      clean.themeNoticeMode = 'always';
    }
    if (clean.uiAnimations !== undefined) clean.uiAnimations = Boolean(clean.uiAnimations);
    if (clean.liteMode !== undefined) clean.liteMode = Boolean(clean.liteMode);
    if (clean.fireworkDanmaku !== undefined) clean.fireworkDanmaku = Boolean(clean.fireworkDanmaku);
    if (clean.betaMode !== undefined) clean.betaMode = Boolean(clean.betaMode);
    if (clean.seedmapAnyLocal !== undefined) clean.seedmapAnyLocal = Boolean(clean.seedmapAnyLocal);
    if (clean.seedmap3d !== undefined) clean.seedmap3d = Boolean(clean.seedmap3d);
    if (clean.newHomeMenu !== undefined) clean.newHomeMenu = Boolean(clean.newHomeMenu);
    if (clean.skinLayers3d !== undefined) clean.skinLayers3d = Boolean(clean.skinLayers3d);
    if (clean.ysmStyle !== undefined) clean.ysmStyle = Boolean(clean.ysmStyle);
    if (clean.nhAutoRotate !== undefined) clean.nhAutoRotate = Boolean(clean.nhAutoRotate);
    if (clean.sfxEnabled !== undefined) clean.sfxEnabled = Boolean(clean.sfxEnabled);
    if (clean.sfxVolume !== undefined) {
      const n = Number(clean.sfxVolume);
      clean.sfxVolume = Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 80;
    }
    if (clean.musicVolume !== undefined) {
      const n = Number(clean.musicVolume);
      clean.musicVolume = Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 60;
    }
    if (clean.vinylSize !== undefined) {
      const n = Number(clean.vinylSize);
      clean.vinylSize = Number.isFinite(n) ? Math.max(40, Math.min(160, Math.round(n))) : 68;
    }
    if (clean.importedMusic !== undefined) {
      const list = Array.isArray(clean.importedMusic) ? clean.importedMusic : [];
      clean.importedMusic = list.slice(0, 300).map((m) => ({
        title: String((m && m.title) || '').replace(/[\r\n<>]/g, '').trim().slice(0, 100) || '音乐',
        file: String((m && m.file) || '').replace(/[\\/:*?"<>|]/g, '').slice(0, 160),
      })).filter((m) => /^[A-Za-z0-9._-]+\.(mp3|ogg|wav|m4a|flac|aac)$/i.test(m.file));
    }
    if (clean.themeId !== undefined) {
      clean.themeId = /^[a-z0-9_-]{1,40}$/.test(String(clean.themeId || '')) ? String(clean.themeId) : '';
    }
    if (clean.windowSize !== undefined) {
      const ws = clean.windowSize && typeof clean.windowSize === 'object' ? clean.windowSize : null;
      const w = Math.round(Number(ws && ws.width) || 0);
      const h = Math.round(Number(ws && ws.height) || 0);
      clean.windowSize = (w >= 720 && h >= 464) ? { width: Math.min(5000, w), height: Math.min(3000, h) } : null;
    }
    if (clean.titlebarHeight !== undefined) {
      const n = Number(clean.titlebarHeight);
      clean.titlebarHeight = Number.isFinite(n) && n >= 30 ? Math.min(110, Math.round(n)) : 0;
    }
    if (clean.brandTitle !== undefined) {
      clean.brandTitle = String(clean.brandTitle || '').replace(/[\r\n<>]/g, '').trim().slice(0, 32);
    }
    if (clean.brandIcon !== undefined) {
      const v = String(clean.brandIcon || '').trim();
      clean.brandIcon = /^spruce-asset:\/\/cache\/brand\/brand-icon\.(png|jpe?g|webp|ico|bmp|gif)(\?v=\d+)?$/i.test(v) ? v : '';
    }
    if (clean.brandIconName !== undefined) {
      clean.brandIconName = String(clean.brandIconName || '').slice(0, 120);
    }
    const cfg = S.setConfig(clean);
    if (clean.brandTitle !== undefined || clean.brandIcon !== undefined) applyWindowBrand(cfg);
    // 恢复默认大小：清空 windowSize 时把窗口尺寸还原为默认比例
    if (Object.prototype.hasOwnProperty.call(patch || {}, 'windowSize') && !clean.windowSize) {
      try {
        const def = defaultWindowSize();
        if (win && !win.isDestroyed()) win.setSize(def.width, def.height, true);
      } catch { /* ignore */ }
    }
    P.ensureDir(cfg.gameDir);
    return cfg;
  });

  // 深浅色模式切换：即时替换窗口 / 任务栏图标（深色模式使用深色专用图标，浅色恢复默认图标）
  handle('theme:set-dark-icon', async (_e, dark) => {
    const next = Boolean(dark);
    if (next !== windowIconDark) {
      windowIconDark = next;
      applyWindowBrand(S.getConfig());
    }
    return windowIconDark;
  });

  // 主题接口：.lanchtheme（zip）主题包导入 / 列出 / 应用 / 删除
  handle('theme:list', async () => lib('Th').listThemes());
  handle('theme:active', async () => lib('Th').activeTheme());
  handle('theme:apply', async (_e, id) => lib('Th').applyTheme(id));
  handle('theme:import', async () => lib('Th').importTheme());
  handle('theme:remove', async (_e, id) => lib('Th').removeTheme(id));
  handle('theme:open-folder', async () => lib('Th').openThemeFolder());

  // 音乐盒：导入本地音乐（复制到数据目录 music/，由 spruce-asset://music/<文件> 提供播放）
  handle('music:import', async () => {
    const AUDIO_EXT = ['.mp3', '.ogg', '.wav', '.m4a', '.flac', '.aac'];
    const r = await dialog.showOpenDialog(win, {
      title: '导入音乐',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '音频文件', extensions: ['mp3', 'ogg', 'wav', 'm4a', 'flac', 'aac'] }],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true, added: 0, importedMusic: S.getConfig().importedMusic || [] };
    const dir = P.musicDir();
    P.ensureDir(dir);
    const cfg = S.getConfig();
    const list = Array.isArray(cfg.importedMusic) ? cfg.importedMusic.slice() : [];
    let added = 0;
    const stamp = Date.now();
    r.filePaths.forEach((src, i) => {
      try {
        const ext = path.extname(src).toLowerCase();
        if (!AUDIO_EXT.includes(ext)) return;
        const stat = fs.statSync(src);
        if (!stat.isFile() || stat.size <= 0 || stat.size > 120 * 1024 * 1024) return;
        const file = `m-${stamp}-${i}${ext}`;
        fs.copyFileSync(src, path.join(dir, file));
        const title = path.basename(src, path.extname(src)).replace(/[\r\n<>]/g, '').trim().slice(0, 100) || '音乐';
        list.push({ title, file });
        added += 1;
      } catch { /* ignore single failure */ }
    });
    if (added) S.setConfig({ importedMusic: list.slice(0, 300) });
    return { canceled: false, added, importedMusic: list.slice(0, 300) };
  });
  handle('theme:window-shape', async (_e, opts = {}) => {
    const payload = opts && typeof opts === 'object' ? opts : {};
    windowShape = {
      corners: payload.corners === 'rounded' ? 'rounded' : 'square',
      radius: Math.max(0, Math.min(28, Math.round(Number(payload.radius) || 0))),
    };
    const bg = String(payload.bgColor || '');
    if (/^#[0-9a-fA-F]{6}$/.test(bg) && win && !win.isDestroyed()) {
      try { win.setBackgroundColor(bg); } catch { /* ignore */ }
    }
    applyWindowShape();
    return { ...windowShape };
  });

  // 自定义标题栏图标：复制到 .spruce/cache/brand，同时刷新窗口/任务栏图标
  handle('settings:pick-brand-icon', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择标题栏图标',
      properties: ['openFile'],
      filters: [
        { name: '图标 / 图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'ico', 'bmp', 'gif'] },
      ],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const src = r.filePaths[0];
    const ext = path.extname(src).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.ico', '.bmp', '.gif'].includes(ext)) {
      return { canceled: false, error: '支持 PNG / JPG / WebP / ICO / BMP / GIF 图标' };
    }
    try {
      const dir = path.join(P.cacheDir(), 'brand');
      P.ensureDir(dir);
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith('brand-icon.')) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
      }
      fs.copyFileSync(src, path.join(dir, `brand-icon${ext}`));
      return {
        canceled: false,
        fileName: path.basename(src),
        url: `spruce-asset://cache/brand/brand-icon${ext}?v=${Date.now()}`,
      };
    } catch (err) {
      return { canceled: false, error: err.message || '复制图标失败' };
    }
  });

  // 选择自定义背景（静态图 / GIF·动图 / 视频）：复制到 .spruce/cache/bg，由 spruce-asset 协议提供给渲染层
  // 计算背景图片平均亮度（0~1，供文字自动黑/白判断；视频返回 null 由渲染层采样视频帧）
  handle('settings:bg-luminance', async (_e, url) => {
    try {
      const raw = String(url || '').trim();
      let fp = null;
      if (raw === 'builtin:aurora') {
        fp = path.resolve(__dirname, '../renderer/assets/bg-aurora-thumb.jpg');
      } else if (raw.startsWith('spruce-asset://')) {
        const u = new URL(raw);
        if (u.hostname !== 'cache') return null;
        const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
        if (!/\.(png|jpe?g|webp|bmp|gif|avif)$/i.test(rel)) return null;
        const base = path.resolve(P.cacheDir());
        const cand = path.resolve(base, rel);
        if (cand !== base && !cand.startsWith(base + path.sep)) return null;
        fp = cand;
      } else {
        return null;
      }
      if (!fp || !fs.existsSync(fp)) return null;
      let img = nativeImage.createFromPath(fp);
      if (img.isEmpty()) return null;
      img = img.resize({ width: 32, height: 32 });
      const bmp = img.getBitmap(); // BGRA
      let sum = 0;
      const n = bmp.length / 4;
      for (let i = 0; i < bmp.length; i += 4) {
        sum += (0.299 * bmp[i + 2] + 0.587 * bmp[i + 1] + 0.114 * bmp[i]) / 255;
      }
      return n ? sum / n : null;
    } catch {
      return null;
    }
  });

  handle('settings:pick-bg-image', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择背景图片或视频',
      properties: ['openFile'],
      filters: [
        { name: '全部背景媒体', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'apng', 'avif', 'mp4', 'webm', 'ogv', 'mov'] },
        { name: '图片 / 动图', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'apng', 'avif'] },
        { name: '视频', extensions: ['mp4', 'webm', 'ogv', 'mov'] },
      ],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const src = r.filePaths[0];
    const ext = path.extname(src).toLowerCase();
    const allowed = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.apng', '.avif', '.mp4', '.webm', '.ogv', '.mov'];
    if (!allowed.includes(ext)) {
      return { canceled: false, error: '支持 PNG / JPG / WebP / GIF / APNG 等图片动图，以及 MP4 / WebM 视频' };
    }
    try {
      const dir = path.join(P.cacheDir(), 'bg');
      P.ensureDir(dir);
      for (const f of fs.readdirSync(dir)) {
        try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
      }
      fs.copyFileSync(src, path.join(dir, `background${ext}`));
      return {
        canceled: false,
        fileName: path.basename(src),
        url: `spruce-asset://cache/bg/background${ext}?v=${Date.now()}`,
      };
    } catch (err) {
      return { canceled: false, error: err.message || '复制背景图片失败' };
    }
  });

  // 目录/文件选择
  handle('dialog:directory', async (_e, defaultPath) => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: defaultPath || S.getConfig().gameDir,
    });
    return r.canceled ? '' : r.filePaths[0];
  });
  handle('dialog:skin', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'PNG 皮肤', extensions: ['png'] }],
    });
    if (r.canceled) return null;
    return lib('A').readSkinFile(r.filePaths[0]);
  });
  handle('dialog:file', async (_e, opts = {}) => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      defaultPath: opts.defaultPath,
      filters: opts.filters || [{ name: '可执行文件', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }],
    });
    return r.canceled ? '' : r.filePaths[0];
  });

  // Java
  handle('java:list', async (_e, force) => lib('J').detect(Boolean(force)));
  handle('java:download', async (_e, major) => lib('J').downloadJava(major, {
    onProgress: (p) => send('java:progress', { major, ...p }),
  }));
  handle('java:version', async (_e, javaPath) => lib('J').execVersion(javaPath));

  // Beta模式：确保远古 Java 8 可用（缺失时从镜像源自动下载）
  handle('beta:prepare-java', async () => {
    const res = await lib('J').ensureLegacyJava({
      onProgress: (p) => send('beta:java-progress', p),
    });
    return {
      ready: Boolean(res && res.ready),
      existing: Boolean(res && res.existing),
      major: res && res.java && res.java.major ? Number(res.java.major) : 8,
      path: res && res.java ? res.java.path : '',
      version: res && res.java ? res.java.version : '',
    };
  });

  // 版本
  handle('versions:manifest', async (_e, opts = {}) => {
    const manifest = await lib('M').getManifest({ force: Boolean(opts.force) });
    const installed = await lib('M').enrichGameVersions(lib('M').listInstalled(), manifest);
    const installedIds = new Set(installed.filter((x) => x.installed).map((x) => x.id));
    const byGame = new Map();
    for (const v of installed) {
      if (!byGame.has(v.gameVersion)) byGame.set(v.gameVersion, []);
      byGame.get(v.gameVersion).push(v);
    }
    return {
      latest: manifest.latest,
      versions: manifest.versions.map((v) => ({
        ...v,
        // 只有目录本身存在才算「已安装」：自定义命名的副本不会让该行变成可启动的已安装版本
        installed: installedIds.has(v.id),
        installedLoaders: [...new Set((byGame.get(v.id) || []).map((x) => x.loader).filter((x) => x !== 'vanilla'))],
      })),
      installed,
    };
  });
  // 首屏快速路径：只读本地清单缓存，绝不联网（网络刷新交给后台 versions:manifest）
  handle('versions:installed', async () => {
    const M = lib('M');
    const installed = M.listInstalled();
    try {
      const manifest = M.getCachedManifest();
      return await M.enrichGameVersions(installed, manifest, { offline: true });
    } catch { return installed; }
  });
  handle('install:cancel', async () => {
    lib('cancel').cancel();
    return true;
  });
  handle('versions:install', async (_e, payload) => lib('cancel').task(async () => {
    const versionId = typeof payload === 'string' ? payload : String((payload && payload.versionId) || '');
    const rawName = typeof payload === 'object' && payload ? payload.name : '';
    if (!versionId) throw new Error('缺少版本号');
    let instanceId = versionId;
    if (rawName != null && String(rawName).trim() !== '') {
      const checked = lib('I').validateInstanceName(rawName);
      if (!checked.ok) throw new Error(checked.error);
      instanceId = checked.name;
    }
    const root = P.versionsDir(S.getConfig().gameDir);
    const targetDir = path.join(root, instanceId);
    if (fs.existsSync(targetDir)) {
      // 已有完整版本不允许覆盖；只允许继续安装上次未完成的空壳目录
      const hasJson = fs.existsSync(path.join(targetDir, `${instanceId}.json`));
      if (!hasJson || lib('M').isInstalled(instanceId)) {
        throw new Error(`版本“${instanceId}”已存在，请换一个名称`);
      }
    }
    const taskId = `${instanceId}-${Date.now()}`;
    const result = await lib('I').installVersion(versionId, {
      instanceId,
      onProgress: (p) => send('install:progress', { taskId, versionId, instanceId, ...p }),
    });
    S.setConfig({ selectedVersion: result.id, lastLaunchVersion: result.id });
    return { ...result, taskId };
  }));
  handle('versions:delete', async (_e, versionId) => {
    if (/^bedrock(?:pre)?(?:[-_ ]|$)/i.test(String(versionId || ''))) throw new Error('基岩版由系统安装管理，不能在启动器里删除');
    const cfgDel = S.getConfig();
    if (/^Horizon-/i.test(String(versionId || '')) && !fs.existsSync(path.join(lib('M').versionDir(versionId)))) {
      throw new Error('这个 Horizon 版本不在当前游戏目录里，无法在这里删除（可在 Horizon 官方启动器里管理该实例）');
    }
    if (lib('L').isRunning(versionId)) throw new Error('该版本正在运行，无法删除');
    const cfg = S.getConfig();
    const meta = { ...(cfg.versionMeta || {}) };
    const hadMeta = Object.prototype.hasOwnProperty.call(meta, versionId);
    delete meta[versionId];
    const fav = (cfg.favoriteVersions || []).filter((x) => x !== versionId);
    const result = lib('M').deleteVersion(versionId);
    try { lib('HZ').registryRemove(versionId); } catch { /* ignore */ }
    if (hadMeta || fav.length !== (cfg.favoriteVersions || []).length) {
      S.setConfig({ versionMeta: meta, favoriteVersions: fav });
    }
    return result;
  });
  handle('versions:open-folder', async (_e, versionId) => {
    const dir = P.versionDir(S.getConfig().gameDir, versionId);
    P.ensureDir(dir);
    return shell.openPath(dir);
  });
  handle('versions:verify', async (_e, versionId) => lib('I').verifyVersion(versionId));
  // 版本升级 / 重装 / 组件管理
  handle('versions:upgrade-plan', async (_e, payload) => lib('U').plan(payload || {}));
  handle('versions:upgrade', async (_e, payload) => lib('cancel').task(async () => {
    const taskId = `upgrade-${Date.now()}`;
    const data = payload || {};
    const result = await lib('U').upgrade(data, {
      onProgress: (p) => send('install:progress', {
        taskId,
        versionId: data.mode === 'reinstall' ? data.versionId : (data.targetGameVersion || ''),
        loader: 'upgrade',
        ...p,
      }),
    });
    S.setConfig({ selectedVersion: result.newId, lastLaunchVersion: result.newId });
    return { ...result, taskId };
  }));
  handle('versions:components', async (_e, versionId) => lib('U').components(versionId));
  handle('versions:install-fabric-api', async (_e, versionId) => lib('cancel').task(async () => {
    return lib('U').installFabricApi(versionId, {
      onProgress: (p) => send('mod:progress', { versionId, loader: 'fabric', ...(p || {}) }),
    });
  }));
  handle('versions:remove-fabric-api', async (_e, versionId) => lib('U').removeFabricApi(versionId));

  // 版本大菜单：版本文件夹与整合包导入
  handle('versions:folders', async () => lib('VH').listFolders());
  handle('versions:add-folder', async (_e, { dirPath, create } = {}) => {
    const target = String(dirPath || '').trim();
    if (!target) throw new Error('没有选择文件夹');
    return lib('VH').addFolder(target, { create: Boolean(create) });
  });
  handle('versions:remove-folder', async (_e, dirPath) => lib('VH').removeFolder(dirPath));
  handle('versions:import-pack', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '导入整合包',
      properties: ['openFile'],
      filters: [
        { name: '整合包（.mrpack / .zip / .rar / .7z，含 PCL 格式）', extensions: ['mrpack', 'zip', 'rar', '7z'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const file = r.filePaths[0];
    return lib('cancel').task(async () => {
      const taskId = `pack-${Date.now()}`;
      const name = path.basename(file);
      send('install:progress', { taskId, versionId: `整合包 ${name}`, loader: 'pack', stage: 'pack', percent: 0, message: '正在读取整合包…' });
      const result = await lib('VH').importPack(file, {
        onProgress: (p) => send('install:progress', { taskId, versionId: `整合包 ${name}`, loader: 'pack', ...p }),
      });
      if (result && result.versionId) S.setConfig({ selectedVersion: result.versionId, lastLaunchVersion: result.versionId });
      return { canceled: false, ...result };
    });
  });

  // 导出整合包（Modrinth .mrpack / 云杉通用 .zip）
  handle('pack:export-info', async (_e, versionId) => lib('packexport').info(versionId));
  handle('pack:export', async (_e, payload = {}) => {
    const info = lib('packexport').info(payload.versionId);
    const format = payload.format === 'zip' ? 'zip' : 'mrpack';
    const ext = format === 'zip' ? 'zip' : 'mrpack';
    const baseName = lib('packexport').sanitizeFileName(payload.name || info.name || payload.versionId, '整合包');
    const ver = lib('packexport').normalizePackVersion(payload.version);
    const r = await dialog.showSaveDialog(win, {
      title: '导出整合包',
      defaultPath: path.join(app.getPath('downloads'), `${baseName}-${ver}.${ext}`),
      filters: format === 'zip'
        ? [{ name: '整合包压缩包 (*.zip)', extensions: ['zip'] }]
        : [{ name: 'Modrinth 整合包 (*.mrpack)', extensions: ['mrpack'] }],
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    return lib('packexport').exportPack(payload.versionId, { ...payload, format, outputPath: r.filePath }, {
      onProgress: (p) => send('pack:export-progress', { versionId: payload.versionId, ...p }),
    });
  });

  // 一键开服：服务端概览 / 启动 / 停止 / 控制台指令
  handle('server:overview', async (_e, payload = {}) => lib('server').overview(payload || {}));
  handle('server:start', async (_e, payload = {}) => lib('server').startServer(payload || {}, {
    onProgress: (p) => send('server:progress', p),
    onEvent: (ev) => send('server:event', ev),
  }));
  handle('server:stop', async (_e, payload = {}) => lib('server').stopServer(payload || {}));
  handle('server:command', async (_e, payload = {}) => lib('server').sendCommand(payload || {}));
  handle('server:open-folder', async (_e, payload = {}) => {
    const dir = path.resolve(String((payload && payload.dir) || ''));
    P.ensureDir(dir);
    return shell.openPath(dir);
  });

  // 侧边栏拖入：整合包自动下载安装、模组 jar 自动安装到兼容版本（无兼容版本时自动下载）
  handle('versions:import-dropped', async (_e, payload) => {
    let raw = Array.isArray(payload) ? payload : (payload && payload.paths != null ? payload.paths : payload);
    if (raw && !Array.isArray(raw) && typeof raw === 'object' && raw.paths != null) raw = raw.paths;
    if (typeof raw === 'string') raw = [raw];
    const list = [...new Set((Array.isArray(raw) ? raw : []).map((p) => String(p || '').trim()).filter(Boolean))].slice(0, 30);
    if (!list.length) throw new Error('没有收到拖入的文件路径');
    const DropImport = lib('dropimport');
    return lib('cancel').task(async () => {
      const taskId = `drop-${Date.now()}`;
      const results = [];
      const total = list.length;
      for (let i = 0; i < total; i += 1) {
        lib('cancel').check();
        const item = list[i];
        const label = path.basename(item);
        const base = (i / total) * 100;
        const span = 100 / total;
        const report = (p) => {
          const ip = p && p.percent != null ? Number(p.percent) : 0;
          send('install:progress', {
            taskId,
            versionId: label,
            loader: 'pack',
            stage: (p && p.stage) || 'pack',
            percent: Math.max(0, Math.min(100, Math.round(base + (ip / 100) * span))),
            message: (p && p.message) || label,
          });
        };
        report({ percent: 1, message: `（${i + 1}/${total}）正在处理 ${label}` });
        try {
          const kind = DropImport.classifyDroppedPath(item);
          let r;
          if (kind === 'pack') r = await DropImport.importPack(item, { onProgress: report });
          else if (kind === 'mod') r = await DropImport.installModJar(item, { onProgress: report });
          else throw new Error('不支持的文件类型：请拖入 .zip / .mrpack / .rar / .7z 整合包或 .jar 模组（也可拖入解压好的整合包文件夹）');
          results.push({ ok: true, kind: r.kind, ...r });
        } catch (err) {
          if (lib('cancel').isCancelError(err)) throw err;
          results.push({ ok: false, kind: 'error', fileName: label, error: err && err.message ? err.message : String(err) });
        }
      }
      const okItems = results.filter((r) => r.ok);
      const lastOk = okItems[okItems.length - 1];
      if (lastOk && lastOk.versionId) S.setConfig({ selectedVersion: lastOk.versionId, lastLaunchVersion: lastOk.versionId });
      send('install:progress', { taskId, versionId: '拖入文件', loader: 'pack', stage: 'done', percent: 100, message: '处理完成' });
      return { results, okCount: okItems.length, failCount: results.length - okItems.length, versionId: lastOk ? lastOk.versionId : '' };
    });
  });

  // 加载器
  handle('loaders:versions', async (_e, { gameVersion, loader }) => lib('I').fetchLoaderVersions(gameVersion, loader));
  handle('loaders:install', async (_e, { gameVersion, loader, loaderVersion }) => lib('cancel').task(async () => {
    const taskId = `${loader}-${gameVersion}-${Date.now()}`;
    const result = await lib('I').installLoader(gameVersion, loader, loaderVersion, {
      onProgress: (p) => send('install:progress', { taskId, versionId: `${loader} ${loaderVersion}`, loader, gameVersion, ...p }),
    });
    S.setConfig({ selectedVersion: result.id, lastLaunchVersion: result.id });
    return { ...result, taskId };
  }));

  // 账号
  handle('auth:accounts', async () => accountsPayload());
  // 后台修复旧版第三方头像链接（如 crafatar 500），完成后推送事件刷新界面
  setTimeout(() => {
    lib('A').repairStoredAvatars().then((changed) => {
      if (changed) send('auth:event', { type: 'avatars-updated' });
    }).catch(() => { /* 头像修复失败不影响启动 */ });
  }, 1500);
  handle('auth:microsoft-start', async () => lib('A').startMicrosoftLogin((ev) => send('auth:event', ev)));
  handle('auth:microsoft-cancel', async () => lib('A').cancelMicrosoftLogin());
  handle('auth:microsoft-browser', async () => lib('MS').startMicrosoftBrowserLogin(win, (ev) => send('auth:event', ev)));
  handle('auth:microsoft-browser-cancel', async () => lib('MS').cancelMicrosoftBrowserLogin());
  handle('auth:authlib', async (_e, { server, username, password }) => {
    const acc = await lib('A').authlibLogin(server, username, password);
    send('auth:event', { type: 'done', account: acc });
    return accountsPayload();
  });
  handle('auth:offline', async (_e, name) => {
    const acc = lib('A').createOfflineAccount(name);
    send('auth:event', { type: 'done', account: acc });
    return accountsPayload();
  });
  handle('auth:set-active', async (_e, id) => {
    S.setActiveAccount(id);
    return accountsPayload();
  });
  handle('auth:remove', async (_e, id) => {
    S.removeAccount(id);
    return accountsPayload();
  });
  handle('auth:refresh', async (_e, id) => {
    const state = S.loadAccounts();
    const acc = state.accounts.find((a) => a.id === id);
    if (!acc) throw new Error('账号不存在');
    let updated;
    if (acc.type === 'microsoft') updated = await lib('A').refreshMicrosoft(acc);
    else if (acc.type === 'authlib') updated = await lib('A').refreshAuthlib(acc);
    else return accountsPayload();
    S.setActiveAccount(updated.id);
    return accountsPayload();
  });

  // 皮肤 / 披风
  handle('auth:skin-upload', async (_e, { filePath, variant } = {}) => {
    const acc = activeAccount();
    if (!acc) throw new Error('请先登录账号');
    await lib('A').uploadSkin(acc, filePath, variant || 'classic');
    return accountsPayload();
  });
  handle('auth:skin-reset', async () => {
    const acc = activeAccount();
    if (!acc) throw new Error('请先登录账号');
    await lib('A').resetSkin(acc);
    return accountsPayload();
  });
  handle('auth:capes', async () => {
    const acc = activeAccount();
    if (!acc) throw new Error('请先登录账号');
    return lib('A').getCapes(acc);
  });
  handle('auth:cape-set', async (_e, capeId) => {
    const acc = activeAccount();
    if (!acc) throw new Error('请先登录账号');
    return lib('A').setCape(acc, capeId || null);
  });

  // 新闻
  handle('news:get', async (_e, force) => lib('News').getNews({ force: Boolean(force) }));

  // 陶瓦联机（Terracotta）：直接下载到启动器目录、一键启动与房间控制
  handle('terracotta:status', async () => lib('ET').status());
  handle('terracotta:download', async () => lib('ET').download((p) => send('terracotta:progress', p)));
  handle('terracotta:start', async () => lib('ET').start());
  handle('terracotta:stop', async () => lib('ET').stop());
  handle('terracotta:api', async (_e, action, params) => lib('ET').api(String(action || ''), params || {}));

  // Modrinth
  handle('modrinth:search', async (_e, opts) => lib('Modrinth').search(opts || {}));
  handle('modrinth:project', async (_e, projectId) => lib('Modrinth').getProject(projectId));
  handle('modrinth:versions', async (_e, projectId, opts) => lib('Modrinth').getVersions(projectId, opts || {}));
  handle('modrinth:install', async (_e, { projectId, versionId, gameVersion, loader, withDependencies, projectType, worldDir, selectedVersion, targetRoot }) => lib('cancel').task(async () => {
    let safeTargetRoot = '';
    if (targetRoot) {
      const abs = path.resolve(String(targetRoot));
      const gd = path.resolve(S.getConfig().gameDir);
      if (abs === gd || abs.startsWith(gd + path.sep)) safeTargetRoot = abs;
    }
    const result = await lib('Modrinth').install(projectId, versionId, {
      gameVersion, loader, withDependencies, projectType, worldDir, selectedVersion,
      targetRoot: safeTargetRoot || undefined,
      onProgress: (p) => send('mod:progress', { projectId, ...p }),
    });
    return result;
  }));
  handle('modrinth:installed', async () => lib('Modrinth').listInstalledMods());
  handle('modrinth:delete', async (_e, filename) => lib('Modrinth').deleteMod(filename));

  // CurseForge（官方 API Key 或公共镜像，已接入搜索 / 详情 / 安装）
  handle('curseforge:status', async () => lib('CurseForge').status());
  handle('curseforge:search', async (_e, opts) => lib('CurseForge').search(opts || {}));
  handle('curseforge:project', async (_e, projectId) => lib('CurseForge').getProject(projectId));
  handle('curseforge:versions', async (_e, projectId, opts) => lib('CurseForge').getVersions(projectId, opts || {}));
  handle('curseforge:install', async (_e, payload) => {
    const { projectId, versionId, gameVersion, loader, withDependencies } = payload || {};
    return lib('cancel').task(async () => {
      const result = await lib('CurseForge').install(projectId, versionId, {
        gameVersion, loader, withDependencies,
        onProgress: (p) => send('mod:progress', p),
      });
      return result;
    });
  });

  // Horizon（Rust版MC）：目录搜索 / 详情 / 安装模组与光影包 / 已安装列表
  handle('horizon:targets', async () => lib('horizon').targets());
  handle('horizon:search', async (_e, opts) => lib('horizon').searchIndex(opts || {}));
  handle('horizon:project', async (_e, projectId) => lib('horizon').getProject(projectId));
  handle('horizon:install', async (_e, payload) => lib('cancel').task(async () => {
    const { projectId, versionId } = payload || {};
    return lib('horizon').installMod({ projectId, versionId }, {
      onProgress: (p) => send('mod:progress', { projectId, ...p }),
    });
  }));
  handle('horizon:installed', async (_e, versionId) => lib('horizon').installed(versionId));
  handle('horizon:pendingMods', async (_e, versionId) => lib('horizon').pendingMods(versionId));
  handle('horizon:enableMods', async (_e, payload) => {
    const { versionId, ids } = payload || {};
    return lib('horizon').enableFolderMods(versionId, ids, {
      onProgress: (p) => send('mod:progress', { projectId: '', ...p }),
    });
  });
  handle('horizon:account', async () => lib('horizon').accountStatus());
  handle('horizon:runtime', async () => lib('horizon').runtimeInfo());

  // 基岩版
  handle('bedrock:detect', async () => lib('Bedrock').detect());
  // 实验性开了「基岩版并入版本列表」时，启动后刷新一次基岩版状态缓存（列表需要同步读取），完成后通知界面刷新
  if (S.getConfig().bedrockAsVersion) {
    setTimeout(() => {
      lib('Bedrock').detect().then(() => {
        try { if (typeof send === 'function') send('bedrock:status', {}); } catch { /* ignore */ }
      }).catch(() => {});
    }, 1500);
  }
  handle('bedrock:latest', async () => lib('Bedrock').latest());
  handle('bedrock:open-folder', async (_e, p) => shell.openPath(p || ''));
  handle('bedrock:import-content', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '导入基岩版模组 / 地图',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Minecraft 基岩版内容', extensions: ['mcpack', 'mcaddon', 'mcworld', 'mctemplate'] }],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true, opened: [], failed: [] };
    const opened = [];
    const failed = [];
    for (const file of r.filePaths) {
      try {
        const errMsg = await shell.openPath(file);
        if (errMsg) failed.push({ file: path.basename(file), error: errMsg });
        else opened.push(path.basename(file));
      } catch (err) {
        failed.push({ file: path.basename(file), error: err.message });
      }
    }
    return { canceled: false, opened, failed };
  });
  handle('bedrock:launch', async (_e, opts = {}) => {
    if (S.getConfig().betaMode) throw new Error('Beta模式仅支持 1.8 以下的 Java 版，无法启动基岩版。请先在「设置 → 更多」关闭 Beta模式后再启动。');
    const info = await lib('Bedrock').detect();
    return lib('Bedrock').launch(info, opts && opts.edition);
  });
  handle('bedrock:download', async () => {
    const file = await lib('Bedrock').downloadInstaller((p) => send('bedrock:progress', p));
    return { path: file };
  });
  handle('bedrock:run-installer', async () => {
    const file = lib('Bedrock').installerPath();
    return lib('Bedrock').runInstaller(file);
  });
  handle('bedrock:versions', async (_e, opts = {}) => lib('Bedrock').listVersions({ force: Boolean(opts && opts.force) }));
  handle('bedrock:download-version', async (_e, payload = {}) => lib('cancel').task(async () => {
    return lib('Bedrock').downloadVersion({
      version: payload.version,
      arch: payload.arch,
      mirror: payload.mirror,
      onProgress: (p) => send('bedrock:version-progress', p),
    });
  }));

  // 实验性：基岩版多版本实例引擎（LeviLauncher CLI；仅在 设置 → 更多 开启「基岩版多版本与 LeviLamina」后可用）
  const engineGuard = () => {
    if (process.platform !== 'win32') throw new Error('基岩版多版本引擎仅支持 Windows');
    if (!S.getConfig().bedrockEngine) throw new Error('请先在「设置 → 更多」开启「基岩版多版本与 LeviLamina」');
    return lib('BL');
  };
  const engLine = (op) => (line) => { try { send('bedrock-engine:progress', { op, line }); } catch { /* ignore */ } };
  handle('bedrock-engine:status', async () => engineGuard().status());
  handle('bedrock-engine:install', async () => engineGuard().ensureEngine((p) => { try { send('bedrock-engine:download', p); } catch { /* ignore */ } }));
  handle('bedrock-engine:login', async () => engineGuard().login(engLine('login')));
  handle('bedrock-engine:builds', async (_e, opts = {}) => engineGuard().searchBuilds({ force: Boolean(opts && opts.force) }));
  handle('bedrock-engine:install-build', async (_e, payload = {}) => engineGuard().installBuild(payload, engLine('install')));
  handle('bedrock-engine:instances', async () => engineGuard().status());
  handle('bedrock-engine:launch', async (_e, name) => {
    if (S.getConfig().betaMode) throw new Error('Beta模式仅支持 1.8 以下的 Java 版，无法启动基岩版实例。请先在「设置 → 更多」关闭 Beta模式后再启动。');
    return engineGuard().launch(name);
  });
  handle('bedrock-engine:remove', async (_e, name) => engineGuard().removeInstance(name));
  handle('bedrock-engine:set-default', async (_e, name) => engineGuard().setDefault(name));
  handle('bedrock-engine:mods', async (_e, name) => engineGuard().mods(name));
  handle('bedrock-engine:search-mods', async (_e, payload = {}) => engineGuard().searchMods(payload));
  handle('bedrock-engine:install-mod', async (_e, payload = {}) => engineGuard().installMod(payload, engLine('mod')));
  handle('bedrock-engine:mod-action', async (_e, payload = {}) => engineGuard().modAction(payload, engLine('mod')));
  handle('bedrock-engine:loader-versions', async (_e, payload = {}) => engineGuard().loaderVersions(payload));
  handle('bedrock-engine:loader-install', async (_e, payload = {}) => engineGuard().loaderInstall(payload, engLine('loader')));
  handle('bedrock-engine:import-files', async (_e, name) => {
    const E = engineGuard();
    const r = await dialog.showOpenDialog(win, {
      title: '导入基岩版模组 / 资源包 / 世界',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '模组 / 资源包 / 世界', extensions: ['mcmod', 'dll', 'zip', 'mcpack', 'mcaddon', 'mcworld', 'mctemplate'] }],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return E.importFiles({ instance: name, files: r.filePaths }, engLine('import'));
  });

  // 启动
  handle('game:launch', async (_e, { versionId, memoryMb, javaPath, server } = {}) => {
    if (!versionId) throw new Error('请选择要启动的版本');
    if (lib('L').isRunning(versionId)) throw new Error('该版本已在运行');
    let hzRootJson = lib('M').readVersionJson(versionId);
    if (!hzRootJson || !hzRootJson.horizon) {
      try {
        const hzMarker = lib('HZ').markerFor(versionId);
        if (hzMarker && hzMarker.horizon) hzRootJson = hzMarker;
      } catch { /* ignore */ }
    }
    if (hzRootJson && hzRootJson.horizon) {
      // Rust版MC（Horizon）：账号由 Horizon 自己管理，不走 Java / 微软登录流程
      const hzResult = await lib('L').launch(versionId, null, { memoryMb, javaPath, server }, (ev) => emitGameEvent(ev));
      const hzCfg = S.getConfig();
      const hzMeta = { ...(hzCfg.versionMeta || {}) };
      hzMeta[versionId] = { ...(hzMeta[versionId] || {}), lastLaunched: Date.now() };
      S.setConfig({ hasLaunched: true, versionMeta: hzMeta });
      return { ...hzResult, account: null };
    }
    let account = activeAccount();
    if (!account) {
      const e = new Error('请先登录账号（微软正版、Authlib 或离线）');
      e.code = 'NO_ACCOUNT';
      throw e;
    }
    account = await lib('A').ensureReady(account, (p) => send('game:event', { type: 'log', text: `${p.message || ''}\n` }));
    const result = await lib('L').launch(versionId, account, { memoryMb, javaPath, server }, (ev) => emitGameEvent(ev));
    // 游戏成功启动：记录最近使用时间，并解锁内置「简约几何」背景
    const cfg = S.getConfig();
    const meta = { ...(cfg.versionMeta || {}) };
    meta[versionId] = { ...(meta[versionId] || {}), lastLaunched: Date.now() };
    S.setConfig({ hasLaunched: true, versionMeta: meta });
    return { ...result, account: S.publicAccount(account) };
  });
  handle('game:stop', async (_e, versionId) => lib('L').stop(versionId));

  // 新式菜单：衣柜（皮肤 / YSM 模型）与游玩记录
  handle('wardrobe:context', async (_e, versionId) => lib('wardrobe').context({ versionId: String(versionId || ''), account: activeAccount() }));
  handle('wardrobe:import-skin', async (_e, payload) => lib('wardrobe').importSkin(payload || {}));
  handle('wardrobe:select-skin', async (_e, file) => lib('wardrobe').selectSkin(String(file || '')));
  handle('wardrobe:remove-skin', async (_e, file) => lib('wardrobe').removeSkin(String(file || '')));
  handle('wardrobe:ysm-data', async (_e, { versionId, id } = {}) => lib('wardrobe').ysmData({ versionId: String(versionId || ''), id: String(id || '') }));
  handle('wardrobe:select-ysm', async (_e, { versionId, id } = {}) => lib('wardrobe').selectYsm({ versionId: String(versionId || ''), id: String(id || '') }));
  handle('wardrobe:import-ysm', async (_e, { versionId, mode } = {}) => {
    const folderMode = mode === 'folder';
    const r = await dialog.showOpenDialog(win, folderMode
      ? { title: '选择 YSM 模型文件夹', properties: ['openDirectory', 'multiSelections'] }
      : { title: '选择 YSM 模型文件（.ysm / .zip）', properties: ['openFile', 'multiSelections'], filters: [{ name: 'YSM 模型', extensions: ['ysm', 'zip'] }] });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return lib('wardrobe').importYsm({ versionId: String(versionId || ''), paths: r.filePaths, mode: folderMode ? 'folder' : 'file' });
  });
  handle('playlog:summary', async () => lib('playlog').summary());
  handle('game:analyze-crash', async (_e, opts = {}) => {
    const cfg = S.getConfig();
    const versionId = String(opts.versionId || '');
    const instanceDir = versionId ? P.versionGameDir(cfg, versionId) : cfg.gameDir;
    return lib('crashanalyze').analyzeCrash({
      versionId,
      exitCode: opts.code,
      signal: opts.signal || '',
      logFile: opts.logFile || '',
      logText: opts.logText || '',
      instanceDir,
      modsDir: path.join(instanceDir, 'mods'),
      gameDir: cfg.gameDir,
      memoryMb: cfg.memoryMb,
    });
  });
  handle('game:disable-mods', async (_e, { versionId, files } = {}) => {
    const list = Array.isArray(files) ? files : [];
    const disabled = [];
    for (const f of list) {
      const name = path.basename(String(f || ''));
      if (!name.toLowerCase().endsWith('.jar')) continue;
      try {
        const r = require('./lib/worldmgr').setEnabled(S.getConfig(), { groupId: versionId, kind: 'mods', name, action: 'disable' });
        if (r && r.name) disabled.push(r.name);
      } catch { /* ignore */ }
    }
    return { disabled };
  });
  handle('game:running', async () => [...new Set([])]);

  // 世界（按版本分组；开启版本隔离时每个版本读取 versions/<id>/saves）
  function readWorldsIn(dir) {
    if (!dir || !fs.existsSync(dir)) return [];
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      const level = path.join(full, 'level.dat');
      if (!fs.existsSync(level)) continue;
      let mtime = 0;
      let size = 0;
      try {
        mtime = fs.statSync(level).mtimeMs;
        size = fs.statSync(level).size;
      } catch { /* ignore */ }
      const icon = path.join(full, 'icon.png');
      let iconUrl = '';
      try {
        if (fs.existsSync(icon)) {
          iconUrl = 'data:image/png;base64,' + fs.readFileSync(icon).toString('base64');
        }
      } catch { iconUrl = ''; }
      let seed = null;
      try { seed = lib('U').readWorldSeed(full); } catch { seed = null; }
      let mcVersion = '';
      try {
        const wi = lib('U')._internal.readWorldInfo(full);
        if (wi && wi.name) mcVersion = wi.name;
      } catch { mcVersion = ''; }
      out.push({
        name: e.name,
        folder: e.name,
        path: full,
        mtime,
        size,
        icon: iconUrl,
        seed,
        mcVersion,
      });
    }
    out.sort((a, b) => b.mtime - a.mtime);
    return out;
  }

  handle('worlds:list', async () => {
    const cfg = S.getConfig();
    const rootSaves = path.join(cfg.gameDir, 'saves');
    const groups = [];
    if (cfg.versionIsolation) {
      let installed = [];
      try { installed = lib('M').listInstalled().filter((v) => v.installed && !v.virtual); } catch { installed = []; }
      for (const v of installed) {
        const dir = path.join(cfg.gameDir, 'versions', v.id, 'saves');
        groups.push({ id: v.id, label: v.id, dir, worlds: readWorldsIn(dir).map((w) => ({ ...w, versionId: v.id, versionLabel: v.id })) });
      }
      const shared = readWorldsIn(rootSaves).map((w) => ({ ...w, versionId: '__shared__', versionLabel: '共享目录' }));
      if (shared.length || !groups.length) {
        groups.push({ id: '__shared__', label: '共享目录', dir: rootSaves, worlds: shared });
      }
    } else {
      const shared = readWorldsIn(rootSaves).map((w) => ({ ...w, versionId: '__shared__', versionLabel: '共享目录' }));
      groups.push({ id: '__shared__', label: '共享目录', dir: rootSaves, worlds: shared });
    }
    // 基岩版 / Horizon 与游戏目录无关，始终出现在版本栏（基岩版存档由系统应用管理，仅列出版本；Horizon 读取实例目录的 saves）
    const vGroups = [];
    if (process.platform === 'win32' && cfg.bedrockAsVersion) {
      try {
        const b = lib('Bedrock').cachedStatus();
        if (b && b.installed) vGroups.push({ id: 'Bedrock', label: 'Bedrock', dir: '', virtual: true, worlds: [] });
        if (b && b.preview && b.preview.installed) vGroups.push({ id: 'BedrockPre', label: 'BedrockPre', dir: '', virtual: true, worlds: [] });
      } catch { /* ignore */ }
    }
    try {
      const hzTargets = lib('HZ').targets();
      for (const t of hzTargets) {
        const hzSaves = lib('HZ').instanceSavesDir(t.instance);
        const hzWorlds = hzSaves ? readWorldsIn(hzSaves).map((w) => ({ ...w, versionId: t.versionId, versionLabel: t.versionId })) : [];
        vGroups.push({ id: t.versionId, label: t.versionId, dir: hzSaves || '', horizon: true, worlds: hzWorlds });
      }
    } catch { /* ignore */ }
    for (const vg of vGroups.reverse()) {
      if (groups.some((g) => g.id === vg.id)) continue;
      groups.unshift(vg);
    }
    const worlds = groups.flatMap((g) => g.worlds).sort((a, b) => b.mtime - a.mtime);
    return { dir: rootSaves, worlds, versions: groups };
  });
  handle('worlds:open', async (_e, p) => shell.openPath(p));
  handle('worlds:delete', async (_e, p) => {
    const cfg = S.getConfig();
    const target = path.resolve(String(p || ''));
    const allowed = [path.resolve(path.join(cfg.gameDir, 'saves'))];
    try {
      for (const v of lib('M').listInstalled()) {
        allowed.push(path.resolve(path.join(cfg.gameDir, 'versions', v.id, 'saves')));
      }
    } catch { /* ignore */ }
    const ok = allowed.some((root) => target.startsWith(root + path.sep));
    if (!ok) throw new Error('非法路径');
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  });

  // 世界详情：管理对应分组的 模组 / 光影包 / 材质包，以及存档换版本与备份导出
  const WM = () => require('./lib/worldmgr');
  handle('worlds:content-list', async (_e, opts = {}) => WM().listItems(S.getConfig(), opts.groupId, opts.kind));
  handle('worlds:content-toggle', async (_e, opts = {}) => WM().setEnabled(S.getConfig(), opts));
  handle('worlds:content-delete', async (_e, opts = {}) => WM().deleteItem(S.getConfig(), opts));
  handle('worlds:content-open-folder', async (_e, { groupId, kind, name } = {}) => {
    const dir = WM().contentDir(S.getConfig(), groupId, kind);
    if (name) {
      try {
        const cur = WM().locateItem(S.getConfig(), groupId, kind, name);
        if (fs.existsSync(cur.file)) { shell.showItemInFolder(cur.file); return true; }
      } catch { /* ignore */ }
    }
    P.ensureDir(dir);
    return shell.openPath(dir);
  });
  handle('worlds:content-install-local', async (_e, { groupId, kind } = {}) => {
    const k = WM().normKind(kind);
    const filters = k === 'mods'
      ? [{ name: '模组文件 (.jar)', extensions: ['jar'] }, { name: '所有文件', extensions: ['*'] }]
      : [{ name: `${k === 'shaderpacks' ? '光影包' : '材质包'} (.zip)`, extensions: ['zip'] }, { name: '所有文件', extensions: ['*'] }];
    const r = await dialog.showOpenDialog(win, {
      title: `安装到${WM().KINDS[k].label}`,
      properties: ['openFile', 'multiSelections'],
      filters,
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true, added: [], skipped: [] };
    return { canceled: false, ...WM().installFromPaths(S.getConfig(), { groupId, kind: k, paths: r.filePaths }) };
  });
  handle('worlds:content-check-updates', async (_e, { groupId } = {}) => {
    return WM().checkModUpdates(S.getConfig(), {
      groupId,
      onProgress: (p) => send('worlds:mod-update-progress', p),
    });
  });
  handle('worlds:content-upgrade-mod', async (_e, { groupId, name, projectId, versionId } = {}) => {
    return lib('cancel').task(() => WM().upgradeMod(S.getConfig(), { groupId, name, projectId, versionId }));
  });
  handle('worlds:transfer', async (_e, opts = {}) => {
    const r = WM().transferWorld(S.getConfig(), opts || {});
    return r;
  });
  handle('worlds:export', async (_e, { worldPath } = {}) => {
    const safe = WM().isAllowedWorldDir(S.getConfig(), worldPath);
    if (!safe) throw new Error('存档路径不在游戏存档目录内');
    const folder = path.basename(path.resolve(worldPath));
    const r = await dialog.showSaveDialog(win, {
      title: '导出存档备份',
      defaultPath: path.join(app.getPath('downloads'), `${folder}-backup.zip`),
      filters: [{ name: 'Zip 压缩包', extensions: ['zip'] }],
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    const out = await WM().exportWorldZip(worldPath, r.filePath);
    return { canceled: false, ...out };
  });

  // 系统
  handle('shell:external', async (_e, url) => {
    if (!/^https?:/i.test(url)) throw new Error('仅允许打开 http/https 链接');
    try { await shell.openExternal(url); return true; } catch { return false; }
  });
  handle('shell:open', async (_e, p) => shell.openPath(p));
  handle('logs:open', async () => {
    P.ensureDir(P.logsDir());
    return shell.openPath(P.logsDir());
  });
  handle('game-dir:open', async () => shell.openPath(S.getConfig().gameDir));
}

// 应用菜单：macOS 需要标准「编辑 / 窗口」菜单才能使用 ⌘C / ⌘V / ⌘Q 等系统快捷键；
// Windows / Linux 为无边框窗口，不需要应用菜单
function setupApplicationMenu() {
  if (!IS_MAC) {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: '关于 云杉启动器' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏云杉启动器' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出云杉启动器' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  if (!gotLock) return;
  P.ensureBaseDirs();
  // 1.2.2：旧版本命名（Rust-日期 / 1.21.11-Fabric 0.19.3 / Bedrock-版本号 等）在启动时迁移一次，配置里的引用同步更新
  try { lib('M').migrateConfigIds(); } catch { /* 迁移失败不影响启动 */ }
  if (IS_WIN) app.setAppUserModelId('com.spruce.launcher');
  setupApplicationMenu();

  protocol.handle('spruce-asset', async (request) => {
    try {
      const u = new URL(request.url);
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      const base = path.resolve(u.hostname === 'theme' ? P.themesDir() : u.hostname === 'music' ? P.musicDir() : P.cacheDir());
      const file = path.resolve(base, rel);
      if (file !== base && !file.startsWith(base + path.sep)) return new Response('Forbidden', { status: 403 });
      const stat = fs.statSync(file);
      if (!stat.isFile()) return new Response('Not Found', { status: 404 });
      const ext = path.extname(file).toLowerCase();
      const mime = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
        '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.svg': 'image/svg+xml',
        '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg',
        '.ogg': 'audio/ogg', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.aac': 'audio/aac',
        '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
      }[ext] || 'application/octet-stream';
      const size = stat.size;
      const outHeaders = new Headers({
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache',
      });
      const { Readable } = require('stream');
      const range = request.headers.get('range');
      const m = range && /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
      if (m && (m[1] !== '' || m[2] !== '')) {
        let start = m[1] === '' ? Math.max(0, size - parseInt(m[2], 10)) : parseInt(m[1], 10);
        let end = m[1] !== '' && m[2] !== '' ? Math.min(size - 1, parseInt(m[2], 10)) : size - 1;
        if (start >= size || start < 0 || end < start) {
          outHeaders.set('Content-Range', `bytes */${size}`);
          return new Response(null, { status: 416, headers: outHeaders });
        }
        outHeaders.set('Content-Range', `bytes ${start}-${end}/${size}`);
        outHeaders.set('Content-Length', String(end - start + 1));
        const nodeStream = fs.createReadStream(file, { start, end });
        return new Response(Readable.toWeb(nodeStream), { status: 206, headers: outHeaders });
      }
      outHeaders.set('Content-Length', String(size));
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers: outHeaders });
      return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: outHeaders });
    } catch {
      return new Response('Not Found', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
  });

  registerIpc();
  createWindow();

  // 启动器自动更新：注入事件推送并按设置延迟检查一次
  try {
    lib('SU').init({ send });
    setTimeout(() => {
      try {
        if (win && !win.isDestroyed() && S.getConfig().autoUpdate !== false) {
          const runOnce = (retry) => lib('SU').check({ manual: false }).then((st) => {
            // 静默检查因网络问题失败时，30 秒后自动再试一次（成功或有结果就不再重试）
            if (retry && st && st.error) {
              setTimeout(() => {
                try { if (win && !win.isDestroyed() && S.getConfig().autoUpdate !== false) runOnce(false); } catch { /* ignore */ }
              }, 30000);
            }
          }).catch(() => {});
          runOnce(true);
        }
      } catch { /* ignore */ }
    }, 9000);
  } catch { /* ignore */ }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  // 关闭启动器时不再强制结束正在启动/运行的游戏，避免误以为启动失败
  try { lib('server').stopAllSync(); } catch { /* 关闭启动器时一并结束由启动器托管的服务端，避免留下后台 Java 进程 */ }
});

process.on('uncaughtException', (err) => {
  try {
    fs.appendFileSync(path.join(P.ensureDir(P.logsDir()), 'app-errors.log'), `\n[${new Date().toISOString()}] ${err.stack || err}\n`);
  } catch { /* ignore */ }
});
process.on('unhandledRejection', (err) => {
  try {
    fs.appendFileSync(path.join(P.ensureDir(P.logsDir()), 'app-errors.log'), `\n[${new Date().toISOString()}] Unhandled: ${err && (err.stack || err)}\n`);
  } catch { /* ignore */ }
});
