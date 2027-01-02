'use strict';

(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => window.U.esc(v);
  const icon = (n, s = 16, w = 1.8) => window.Icons.svg(n, s, w);
  const attr = (v) => window.U.attr(v);
  const api = window.api;

  const State = {
    info: null,
    settings: null,
    theme: null,
    themes: [],
    accounts: { accounts: [], activeId: null, active: null },
    page: 'home',
    downloadTab: 'versions',
    news: [],
    newsIndex: 0,
    versions: [],
    installed: [],
    latest: {},
    versionsLoading: false,
    selectedVersion: '',
    selectedVersionInfo: null,
    versionQuery: '',
    versionFilter: 'release',
    versionLimit: 40,
    versionPage: 1,
    baseVersion: '',
    loaderVersions: {},
    loaderChoice: {},
    loaderLoading: {},
    loaderError: {},
    fabricApiAuto: true,
    modProvider: 'modrinth',
    modFilters: { query: '', gameVersion: '', loader: '', sort: 'default' },
    modProjectType: 'mod',
    modGameVersionManual: false,
    modLoaderManual: false,
    selfUpdate: null,
    mods: { items: [], total: 0, offset: 0, page: 1, limit: 20, loading: false, error: '' },
    cfMods: { items: [], total: 0, offset: 0, page: 1, limit: 20, loading: false, error: '' },
    hzMods: { items: [], total: 0, offset: 0, page: 1, limit: 20, loading: false, error: '' },
    hzTargets: [],
    hzTarget: '',
    hzRust: { loading: false, error: '', list: [], runtime: {}, account: null, runtimeChecking: false, accountChecking: false },
    cfEditing: false,
    installedMods: [],
    bedrock: null,
    bedrockVersions: null,
    bedrockVersionsLoading: false,
    bedrockVersionsError: '',
    bedrockVersionQuery: '',
    bedrockVersionPick: '',
    bedrockVersionArch: '',
    bedrockMirror: 'cn',
    bedrockVersionDownloading: null,
    bedrockVersionProgress: null,
    bedrockVersionToast: null,
    bedrockLastFile: '',
    worldsData: null,
    worldDetail: null,
    worldsVersion: '',
    worldsTab: 'worlds',
    wmRes: null,
    worldCount: null,
    java: [],
    javaDownloading: false,
    install: { active: false, versionId: '', loader: '', percent: 0, stage: '', message: '', modApi: false },
    installToast: null,
    installScreen: null,
    installDocked: false,
    installQueue: [],        // 模组下载队列：可连续点多个安装，按顺序依次下载
    modQueueRunning: false,  // 队列是否正在执行
    modQueueCanceled: false, // 用户取消了整个队列
    modBatch: null,          // 当前队列批次 { total, done, ok, titles, failed, failNotes }
    installBg: false,        // 后台运行：队列全部完成前不弹出下载界面，只保留左下角进度胶囊
    modToast: null,
    runningId: '',
    launching: false,
    msFlow: null,
    msBrowser: false,
    accountModal: null,
    gameLogs: {},
    newsTimer: null,
    newHome: { ctx: null, playLog: null, month: '', selectedDate: '', viewer: null, viewerKey: '', ysmData: {}, error: '' },
    onboardingOpen: false,
    terracotta: { loading: false, loaded: false, installed: false, running: false, exe: '', port: 0, dir: '', version: '', downloading: false, percent: 0, state: null, role: '', hostCode: '', roomInput: '', playerInput: '' },
    versionHub: {
      folders: [],
      main: '',
      folder: '',
      query: '',
      filter: 'all',
      sort: 'recent',
      activeId: '',
      loading: false,
      loaded: false,
      returnPage: 'home',
    },
  };

  const App = { state: State };
  window.App = App;

  function typeLabel(type) {
    return ({ microsoft: '微软正版', authlib: 'Authlib 外置', offline: '离线账号' })[type] || '账号';
  }

  function cssEscape(value) {
    if (window.CSS && CSS.escape) return CSS.escape(String(value));
    return String(value).replace(/["\\]/g, '\\$&');
  }

  function showError(err, title = '操作失败') {
    window.Components.toast({ type: 'error', title, text: window.U.errText(err) });
  }

  // ---------------- Shell ----------------

  App.renderShell = function renderShell() {
    const acc = State.accounts.active;
    const chip = $('#accountChip');
    chip.title = acc ? `${acc.name} · 右键更换皮肤 / 披风` : '登录账号';
    $('#chipName').textContent = acc ? acc.name : '未登录';
    const typeEl = $('#chipType');
    typeEl.textContent = acc ? typeLabel(acc.type) : '';
    typeEl.style.display = acc ? '' : 'none';
    const avatar = $('#chipAvatar');
    const letter = acc && acc.name ? acc.name.slice(0, 1).toUpperCase() : '?';
    avatar.innerHTML = acc && acc.avatarUrl
      ? `<img src="${window.U.attr(acc.avatarUrl)}" alt="" data-letter="${esc(letter)}">`
      : `<span class="avatar-letter">${esc(letter)}</span>`;

    const navItems = $$('.nav-item');
    const activePage = State.page === 'more' ? 'settings' : State.page;
    navItems.forEach((item) => {
      item.classList.toggle('active', item.dataset.page === activePage);
    });
    const activeNav = navItems.find((n) => n.dataset.page === activePage);
    const indicator = $('#navIndicator');
    if (!indicator) return;
    if (activeNav && !activeNav.closest('.sidebar-footer')) {
      indicator.style.top = `${activeNav.offsetTop}px`;
      indicator.style.height = `${activeNav.offsetHeight}px`;
      indicator.classList.add('ready');
    } else {
      indicator.classList.remove('ready');
    }

    renderVersionSidebar();
    renderPlayDock();
    const frame = $('#appFrame');
    if (frame) frame.classList.toggle('version-mode', State.page === 'versionhub');
    App.applySidebarWidth();
    App.applyTitlebarHeight();
  };

  // 标题栏高度：拖动标题栏下边缘调整（0 = 默认 46px），永久保留
  App.applyTitlebarHeight = function applyTitlebarHeight() {
    const bar = $('#titlebar');
    if (!bar) return;
    const raw = Number(State.settings && State.settings.titlebarHeight) || 0;
    const h = raw >= 30 && raw <= 110 ? Math.round(raw) : 0;
    bar.style.height = h ? `${h}px` : '';
    bar.style.flexBasis = h ? `${h}px` : '';
  };

  // 版本任务栏宽度：仅版本模式应用自定义宽度（0 = 默认），避免影响主侧栏
  App.applySidebarWidth = function applySidebarWidth() {
    const sidebar = $('#sidebar');
    if (!sidebar) return;
    const versionMode = State.page === 'versionhub';
    const raw = Number(State.settings && State.settings.versionSidebarWidth) || 0;
    const w = versionMode && raw >= 220 ? Math.min(460, raw) : 0;
    sidebar.style.width = w ? `${w}px` : '';
    sidebar.style.flexBasis = w ? `${w}px` : '';
  };

  // ---------------- Version helpers ----------------

  App.versionMeta = function versionMeta(id) {
    const map = (State.settings && State.settings.versionMeta) || {};
    return map[id] || {};
  };

  App.versionName = function versionName(v) {
    if (!v) return '';
    const meta = App.versionMeta(v.id);
    return meta.alias || window.U.versionLabel(v);
  };

  App.isFavoriteVersion = function isFavoriteVersion(id) {
    const list = (State.settings && State.settings.favoriteVersions) || [];
    return list.includes(id);
  };

  App.versionFolder = function versionFolder() {
    const vh = State.versionHub;
    const list = vh.folders || [];
    return list.find((f) => f.path === vh.folder) || list[0] || null;
  };

  function renderVersionSidebar() {
    const el = $('#versionSidebar');
    if (!el) return;
    if (!el.dataset.ready) el.dataset.ready = '1';
    const prevScroll = el.querySelector('.vs-scroll');
    const scrollTop = prevScroll ? prevScroll.scrollTop : 0;
    const vh = State.versionHub;
    const folders = vh.folders || [];
    const active = App.versionFolder();
    const favSet = new Set((State.settings && State.settings.favoriteVersions) || []);
    const favCount = folders.reduce((n, f) => n + (f.versions || []).filter((v) => favSet.has(v.id)).length, 0);
    const loading = vh.loading && !folders.length;
    el.innerHTML = `
      <div class="vs-head vsx-head">
        <button type="button" class="vs-back" data-act="version-hub-back" title="返回" aria-label="返回"><span data-icon="chevronLeft" data-icon-size="17"></span></button>
        <div class="vs-title">版本选择</div>
      </div>
      <div class="vs-scroll vsx-scroll">
        <div class="vs-folders vsx-folders">
          ${loading ? `<div class="vs-empty">正在读取版本文件夹…</div>` : folders.map((f) => `<button type="button" class="vs-folder vsx-folder ${active && f.path === active.path ? 'active' : ''}" data-act="vh-folder" data-path="${window.U.attr(f.path)}" title="${window.U.attr(f.path)}">
            <span class="vs-folder-name vsx-folder-name">${esc(f.label)}</span>
            <span class="vs-folder-count vsx-folder-count">${(f.versions || []).length}</span>
          </button>`).join('')}
          ${!loading && !folders.length ? `<div class="vs-empty">还没有版本文件夹</div>` : ''}
        </div>
        ${active && active.kind !== 'main' ? `<button type="button" class="vs-set-main vsx-set-main" data-act="vh-set-main" data-path="${window.U.attr(active.path)}">设为当前游戏目录</button>` : ''}

        <div class="vsx-group">
          <div class="vsx-group-title">管理</div>
          <button type="button" class="vs-item vsx-item" data-act="vh-new-folder"><span class="vs-item-ico" data-icon="folderPlus" data-icon-size="15"></span><span>新建版本文件夹</span></button>
          <button type="button" class="vs-item vsx-item" data-act="vh-add-folder"><span class="vs-item-ico" data-icon="folder" data-icon-size="15"></span><span>添加已有文件夹</span></button>
          <button type="button" class="vs-item vsx-item" data-act="vh-import-pack"><span class="vs-item-ico" data-icon="pack" data-icon-size="15"></span><span>导入整合包</span></button>
          <button type="button" class="vs-item vsx-item" data-act="goto" data-page="downloads" data-tab="versions"><span class="vs-item-ico" data-icon="download" data-icon-size="15"></span><span>下载新版本</span></button>
        </div>

        <div class="vsx-group">
          <div class="vsx-group-title">视图</div>
          <button type="button" class="vs-item vsx-item ${vh.filter === 'fav' ? 'active' : ''}" data-act="vh-fav-filter"><span class="vs-item-ico" data-icon="heart" data-icon-size="15"></span><span>只看喜欢的版本</span><span class="vs-item-tail">${favCount}</span></button>
          <button type="button" class="vs-item vsx-item" data-act="vh-open-folder"><span class="vs-item-ico" data-icon="external" data-icon-size="15"></span><span>打开当前文件夹</span></button>
          <button type="button" class="vs-item vsx-item" data-act="vh-refresh"><span class="vs-item-ico" data-icon="refresh" data-icon-size="15"></span><span>刷新列表</span></button>
        </div>
      </div>`;
    window.mountIcons(el);
    const nextScroll = el.querySelector('.vs-scroll');
    if (nextScroll && scrollTop) nextScroll.scrollTop = scrollTop;
  }

  function renderPlayDock() {
    const btn = $('#playBtn');
    if (!btn) return;
    const title = $('#playTitle');
    const sub = $('#playSub');
    const sel = State.selectedVersionInfo;
    // 底部版本胶囊与启动按钮副标题显示「版本号」（与版本列表一致：自定义别名 > 版本文件夹名），不再显示加载器名
    const label = sel ? (App.versionMeta(sel.id).alias || sel.id) : '';
    const bedrockMode = Boolean(window.U.isWindows()) && State.settings && State.settings.defaultEdition === 'bedrock';

    $('#versionBtnText').textContent = bedrockMode ? '基岩版' : (sel ? label : '选择版本');

    btn.disabled = false;
    btn.classList.remove('running');
    // 启动中 / 游戏运行中：按钮收缩成圆形，只保留电源图标
    const compactPlay = Boolean(State.launching) || Boolean(State.runningId && State.runningId === State.selectedVersion);
    btn.classList.toggle('compact', compactPlay);
    btn.classList.toggle('launching', Boolean(State.launching));
    btn.title = State.launching ? '正在启动游戏…' : (State.runningId && State.runningId === State.selectedVersion ? '结束游戏' : '启动游戏');
    if (State.launching) {
      btn.disabled = true;
      title.textContent = '启动中…';
      sub.textContent = label || '正在检查 Java 与账号';
      return;
    }
    if (State.runningId && State.runningId === State.selectedVersion) {
      btn.classList.add('running');
      title.textContent = '结束游戏';
      sub.textContent = '游戏运行中 · 点击强制结束';
      return;
    }
    if (bedrockMode) {
      title.textContent = '启动基岩版';
      sub.textContent = 'Minecraft Bedrock';
    } else if (!State.selectedVersion) {
      title.textContent = '安装游戏';
      sub.textContent = State.installed.length ? '请选择一个版本' : '还没有安装版本';
    } else {
      title.textContent = State.runningId ? '启动游戏' : '启动游戏';
      sub.textContent = label;
    }
  }

  App.navigate = function navigate(page, opts = {}) {
    State.page = page;
    if (page !== 'worlds') {
      State.worldDetail = null;
      State.worldsTab = 'worlds';
      State.wmRes = null;
    }
    if (page === 'downloads' && opts.tab) State.downloadTab = opts.tab;
    // 基岩版仅支持 Windows，其他平台回退到游戏版本页
    if (State.downloadTab === 'bedrock' && !window.U.isWindows()) State.downloadTab = 'versions';
    renderPage();
    if (page === 'downloads') {
      if (!State.versions.length) App.loadVersions(false);
      if (State.downloadTab === 'loaders') ensureLoaderVersions();
      if (State.downloadTab === 'mods') ensureModInit();
      if (State.downloadTab === 'bedrock' && !State.bedrock) loadBedrock();
      if (State.downloadTab === 'rust') App.loadRustPanel();
    }
    if (page === 'worlds') loadWorlds();
    if (page === 'settings') refreshJava(false);
    if (page === 'more') refreshThemeList();
    if (page === 'versionhub' && !State.versionHub.loaded) loadVersionFolders();
    if (page === 'multiplayer') loadTerracotta();
  };

  let lastRenderedPage = null;
  function renderPage() {
    const stack = $('#pageStack');
    if (window.SeedMap && window.SeedMap.unmount) window.SeedMap.unmount();
    if (State.newHome && State.newHome.viewer) {
      try { State.newHome.viewer.destroy(); } catch { /* ignore */ }
      State.newHome.viewer = null;
      State.newHome.viewerKey = '';
    }
    const samePage = Boolean(stack) && lastRenderedPage === State.page;
    const prevTop = stack ? stack.scrollTop : 0;
    const prevLeft = stack ? stack.scrollLeft : 0;
    const fn = window.Pages[State.page] || window.Pages.home;
    stack.innerHTML = fn(App);
    window.mountIcons(stack);
    mountPage();
    App.renderShell();
    lastRenderedPage = State.page;
    if (State.page === 'home' && State.settings && State.settings.newHomeMenu) App.enterNewHome();
    stack.scrollTop = samePage ? prevTop : 0;
    stack.scrollLeft = samePage ? prevLeft : 0;
  }

  function renderDownloadPanel() {
    const panel = $('#dlPanel');
    if (!panel) return;
    panel.innerHTML = window.Pages.downloadPanel(App);
    window.mountIcons(panel);
    mountPage();
  }

  function updateVersionHubList() {
    const el = $('#vhList');
    if (!el) return;
    el.innerHTML = window.Pages.versionHubList(App);
    window.mountIcons(el);
  }

  function mountPage() {
    document.querySelectorAll('.world-tabs-static').forEach((wTabs) => {
      wTabs.addEventListener('wheel', (e) => {
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        const maxScroll = wTabs.scrollWidth - wTabs.clientWidth;
        if (maxScroll <= 0) return;
        const atStart = wTabs.scrollLeft <= 0 && e.deltaY < 0;
        const atEnd = wTabs.scrollLeft >= maxScroll - 1 && e.deltaY > 0;
        if (atStart || atEnd) return;
        e.preventDefault();
        wTabs.scrollLeft += e.deltaY;
      }, { passive: false });
    });
    if (State.page === 'worlds' && State.wmRes && State.worldsTab !== 'worlds') {
      const search = $('#wmItemSearch');
      if (search) {
        search.addEventListener('input', () => {
          const res = State.wmRes;
          if (!res) return;
          res.query = search.value;
          const q = search.value.trim().toLowerCase();
          $$('.wm-item').forEach((row) => {
            const txt = `${row.querySelector('.wm-item-title') ? row.querySelector('.wm-item-title').textContent : ''} ${row.querySelector('.wm-item-meta') ? row.querySelector('.wm-item-meta').textContent : ''}`;
            row.hidden = q ? !txt.toLowerCase().includes(q) : false;
          });
        });
      }
      $$('.wm-check').forEach((cb) => {
        cb.addEventListener('change', () => {
          const res = State.wmRes;
          if (!res) return;
          res.selected = res.selected || {};
          const n = cb.dataset.name || '';
          if (!n) return;
          if (cb.checked) res.selected[n] = true;
          else delete res.selected[n];
          renderPage();
        });
      });
    }
    if (State.page === 'more') {
      // 音乐盒：音效音量 / 音乐音量滑块（即时生效 + 防抖保存）
      const sfxRange = $('#sfxVolumeRange');
      if (sfxRange) {
        const saveSfx = window.U.debounce(async (v) => {
          try { State.settings = await api.settings.set({ sfxVolume: Number(v) }); } catch { /* ignore */ }
        }, 300);
        sfxRange.addEventListener('input', () => {
          const v = Math.max(0, Math.min(100, Math.round(Number(sfxRange.value) || 0)));
          const lbl = $('#sfxVolumeValue');
          if (lbl) lbl.textContent = `${v}%`;
          if (State.settings) State.settings.sfxVolume = v;
          if (window.Sfx) {
            window.Sfx.applySettings({ sfxVolume: v });
            window.Sfx.play('click');
          }
          saveSfx(v);
        });
      }
      const musRange = $('#musicVolumeRange');
      if (musRange) {
        const saveMus = window.U.debounce(async (v) => {
          try { State.settings = await api.settings.set({ musicVolume: Number(v) }); } catch { /* ignore */ }
        }, 300);
        musRange.addEventListener('input', () => {
          const v = Math.max(0, Math.min(100, Math.round(Number(musRange.value) || 0)));
          const lbl = $('#musicVolumeValue');
          if (lbl) lbl.textContent = `${v}%`;
          if (State.settings) State.settings.musicVolume = v;
          if (window.Sfx) window.Sfx.applySettings({ musicVolume: v });
          saveMus(v);
        });
      }
      // 实验性：唱片大小滑块（即时生效 + 防抖保存）
      const vinRange = $('#vinylSizeRange');
      if (vinRange) {
        const saveVin = window.U.debounce(async (v) => {
          try { State.settings = await api.settings.set({ vinylSize: Number(v) }); } catch { /* ignore */ }
        }, 300);
        vinRange.addEventListener('input', () => {
          const px = App.applyVinylSize(vinRange.value);
          const lbl = $('#vinylSizeValue');
          if (lbl) lbl.textContent = `${px}px`;
          if (State.settings) State.settings.vinylSize = px;
          saveVin(px);
        });
      }
    }
    if (State.page === 'multiplayer') {
      bindTerracottaInputs();
      if (State.terracotta.running) startTcPoll();
    }
    if (State.page === 'versionhub') {
      const vhSearch = $('#vhSearch');
      if (vhSearch) {
        vhSearch.addEventListener('input', window.U.debounce(() => {
          State.versionHub.query = vhSearch.value;
          updateVersionHubList();
        }, 110));
      }
      const vhSort = $('#vhSort');
      if (vhSort) {
        vhSort.addEventListener('change', () => {
          State.versionHub.sort = vhSort.value;
          updateVersionHubList();
        });
      }
    }
    if (State.page === 'downloads') {
      const search = $('#versionSearch');
      if (search) {
        search.addEventListener('input', window.U.debounce(() => {
          State.versionQuery = search.value;
          State.versionLimit = 40;
          State.versionPage = 1;
          updateVersionList();
        }, 120));
      }
      const base = $('#baseVersionSelect');
      if (base) {
        base.addEventListener('change', () => {
          State.baseVersion = base.value;
          State.loaderVersions = {};
          State.loaderChoice = {};
          State.loaderError = {};
          renderDownloadPanel();
          ensureLoaderVersions();
        });
      }
      $$('[data-loader-select]').forEach((sel) => {
        sel.addEventListener('change', () => {
          State.loaderChoice[sel.dataset.loaderSelect] = sel.value;
        });
      });
      const fabApiToggle = $('#fabricApiToggle');
      if (fabApiToggle) {
        fabApiToggle.addEventListener('change', () => { State.fabricApiAuto = fabApiToggle.checked; });
      }
      const modSearch = $('#modSearchInput');
      if (modSearch) {
        modSearch.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            syncModFilters();
            App.searchMods(true);
          }
        });
        modSearch.addEventListener('input', () => { State.modFilters.query = modSearch.value; });
      }
      const gv = $('#modGameVersionSelect');
      if (gv) gv.addEventListener('change', () => { State.modFilters.gameVersion = gv.value; State.modGameVersionManual = true; });
      const ml = $('#modLoaderSelect');
      if (ml) ml.addEventListener('change', () => { State.modFilters.loader = ml.value; State.modLoaderManual = true; });
      const ms = $('#modSortSelect');
      if (ms) ms.addEventListener('change', () => { State.modFilters.sort = ms.value; App.searchMods(true); });
      const hzT = $('#hzTargetSelect');
      if (hzT) hzT.addEventListener('change', () => { State.hzTarget = hzT.value; });
    }

    if (State.page === 'downloads' && State.downloadTab === 'bedrock') {
      bindBedrockVersionControls();
      if (State.settings && State.settings.bedrockEngine && window.U.isWindows()) {
        bindBedrockEngineControls();
        ensureBedrockEngineLoaded();
      }
    }

    if (State.page === 'settings') {
      const corner = $('#cornerRange');
      if (corner) {
        const saveCorner = window.U.debounce(async (value) => {
          try {
            State.settings = await api.settings.set({ cornerRadius: Number(value) });
          } catch (err) { showError(err, '保存失败'); }
        }, 300);
        corner.addEventListener('input', () => {
          const v = App.applyCornerRadius(corner.value);
          $('#cornerValue').textContent = String(v);
          saveCorner(v);
        });
      }
      const bgPicker = $('#bgColorPicker');
      if (bgPicker) {
        const syncBgUI = (res) => {
          bgPicker.value = res.color;
          const code = $('#bgColorValue');
          if (code) code.textContent = res.color.toUpperCase();
          $$('.bg-swatch').forEach((b) => b.classList.toggle('active', String(b.dataset.bgColor || '').toLowerCase() === res.color));
        };
        const saveBg = window.U.debounce(async (value) => {
          try { State.settings = await api.settings.set({ bgColor: value }); } catch (err) { showError(err, '保存失败'); }
        }, 300);
        const applyAndSaveBg = (value) => {
          const res = App.applyBackground(value, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
          State.settings.bgColor = res.color;
          syncBgUI(res);
          saveBg(res.color);
        };
        bgPicker.addEventListener('input', () => applyAndSaveBg(bgPicker.value));
        $$('.bg-swatch').forEach((btn) => btn.addEventListener('click', () => applyAndSaveBg(btn.dataset.bgColor)));
      }
      const bgRange = $('#bgOpacityRange');
      if (bgRange) {
        const saveBgOpacity = window.U.debounce(async (value) => {
          try { State.settings = await api.settings.set({ bgOpacity: Number(value) }); } catch (err) { showError(err, '保存失败'); }
        }, 300);
        bgRange.addEventListener('input', () => {
          const res = App.applyBackground(State.settings.bgColor, bgRange.value, transparencyMode(State.settings), State.settings.bgImage);
          State.settings.bgOpacity = res.opacity;
          const val = $('#bgOpacityValue');
          if (val) val.textContent = `${res.opacity}%`;
          saveBgOpacity(res.opacity);
        });
      }
      const memorySeg = $('#memoryModeSeg');
      const range = $('#memoryRange');
      const memValEl = $('#memoryValue');
      const memDynamic = $('#memDynamic');
      const memManualRow = $('#memoryManualRow');
      const setMemoryModeView = (auto) => {
        if (memDynamic) memDynamic.hidden = !auto;
        if (memManualRow) memManualRow.hidden = auto;
        if (range) range.disabled = auto;
      };
      if (memorySeg) {
        $$('[data-memory-mode]', memorySeg).forEach((btn) => {
          btn.addEventListener('click', async () => {
            const auto = btn.dataset.memoryMode === 'auto';
            if ((State.settings.memoryAuto !== false) === auto) return;
            $$('[data-memory-mode]', memorySeg).forEach((b) => b.classList.toggle('active', b === btn));
            State.settings.memoryAuto = auto;
            setMemoryModeView(auto);
            await App.saveSetting({ memoryAuto: auto });
            if (auto) refreshDynamicMemoryUI();
            else if (range) {
              const val = Number(State.settings.memoryMb) || 2048;
              range.value = String(val);
              if (memValEl) memValEl.textContent = `${(val / 1024).toFixed(1)} GB`;
            }
          });
        });
      }
      if (range) {
        if (State.settings.memoryAuto !== false) refreshDynamicMemoryUI();
        const saveMemory = window.U.debounce(async (value) => {
          try {
            State.settings = await api.settings.set({ memoryMb: Number(value) });
          } catch (err) { showError(err, '保存失败'); }
        }, 350);
        range.addEventListener('input', () => {
          if (State.settings.memoryAuto !== false) return;
          const gb = (Number(range.value) / 1024).toFixed(1);
          if (memValEl) memValEl.textContent = `${gb} GB`;
          saveMemory(range.value);
        });
      }
      const bgPick = $('#bgImagePick');
      const syncBgImageUI = (st) => {
        const curImg = (st.bgImage === 'builtin:geometry' && !st.hasLaunched) || (st.bgImage === 'builtin:aurora' && !isAuroraUnlocked()) ? '' : (st.bgImage || '');
        const nameEl = $('#bgImageName');
        if (nameEl) {
          nameEl.textContent = curImg ? (st.bgImageName || '已设置背景') : '未设置（纯色）';
          nameEl.title = curImg ? (st.bgImageName || '') : '';
        }
        $$('[data-builtin-bg]').forEach((b) => b.classList.toggle('active', (b.dataset.builtinBg || '') === curImg));
      };
      if (bgPick) {
        bgPick.addEventListener('click', async () => {
          try {
            const r = await api.settings.pickBgImage();
            if (!r || r.canceled) return;
            if (r.error) {
              window.Components.toast({ type: 'error', title: '选择背景图片失败', text: r.error });
              return;
            }
            State.settings = await api.settings.set({ bgImage: r.url, bgImageName: r.fileName || '' });
            App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
            syncBgImageUI(State.settings);
          } catch (err) { showError(err, '设置背景图片失败'); }
        });
      }
      const brandTitleInput = $('#brandTitleInput');
      if (brandTitleInput) {
        brandTitleInput.addEventListener('change', async () => {
          await App.saveSetting({ brandTitle: brandTitleInput.value });
          brandTitleInput.value = (State.settings && State.settings.brandTitle) || '';
        });
        brandTitleInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); brandTitleInput.blur(); }
        });
      }
      const btTitleReset = document.querySelector('[data-act="brand-title-reset"]');
      if (btTitleReset) {
        btTitleReset.addEventListener('click', async () => {
          await App.saveSetting({ brandTitle: '' });
          if (brandTitleInput) brandTitleInput.value = '';
        });
      }
      const syncBrandIconUI = (st) => {
        const img = $('#brandIconPreview');
        if (img) img.src = (st && st.brandIcon) ? st.brandIcon : 'assets/icon.png';
        const nameEl = $('#brandIconName');
        if (nameEl) nameEl.textContent = (st && st.brandIcon) ? (st.brandIconName || '自定义图标') : '默认图标';
      };
      const brandIconPick = $('#brandIconPick');
      if (brandIconPick) {
        brandIconPick.addEventListener('click', async () => {
          try {
            const r = await api.settings.pickBrandIcon();
            if (!r || r.canceled) return;
            if (r.error) { window.Components.toast({ type: 'error', title: '选择图标失败', text: r.error }); return; }
            State.settings = await api.settings.set({ brandIcon: r.url, brandIconName: r.fileName || '' });
            App.applyBrand(State.settings);
            syncBrandIconUI(State.settings);
          } catch (err) { showError(err, '设置标题栏图标失败'); }
        });
      }
      const btIconReset = document.querySelector('[data-act="brand-icon-reset"]');
      if (btIconReset) {
        btIconReset.addEventListener('click', async () => {
          State.settings = await api.settings.set({ brandIcon: '', brandIconName: '' });
          App.applyBrand(State.settings);
          syncBrandIconUI(State.settings);
        });
      }
      $$('[data-setting]').forEach((el) => {
        el.addEventListener('change', () => App.saveSetting({ [el.dataset.setting]: el.value }));
      });
      const toneSeg = $('#toneSeg');
      if (toneSeg) {
        $$('[data-tone-mode]', toneSeg).forEach((btn) => {
          btn.addEventListener('click', () => {
            const mode = btn.dataset.toneMode || 'light';
            toneSeg.dataset.mode = mode;
            $$('[data-tone-mode]', toneSeg).forEach((b) => b.classList.toggle('active', b === btn));
            App.saveSetting({ textColorMode: mode });
          });
        });
      }
      $$('[data-transparency]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.transparency;
          if (!['opaque', 'default', 'acrylic'].includes(mode)) return;
          $$('[data-transparency]').forEach((b) => b.classList.toggle('active', b === btn));
          State.settings.transparencyMode = mode;
          State.settings.acrylicEnabled = mode === 'acrylic';
          App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, mode, State.settings.bgImage);
          App.saveSetting({ transparencyMode: mode, acrylicEnabled: mode === 'acrylic' });
        });
      });
      $$('[data-builtin-bg]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const url = btn.dataset.builtinBg || '';
          const name = url ? (btn.getAttribute('title') || '内置背景') : '纯色';
          try {
            State.settings = await api.settings.set({ bgImage: url, bgImageName: url ? name : '' });
            App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
            syncBgImageUI(State.settings);
          } catch (err) { showError(err, '设置背景图片失败'); }
        });
      });
      $$('[data-setting-toggle]').forEach((el) => {
        el.addEventListener('click', () => {
          const key = el.dataset.settingToggle;
          const next = !el.classList.contains('on');
          el.classList.toggle('on', next);
          App.saveSetting({ [key]: next });
        });
      });
    }
    if (State.page === 'seedmap' && window.SeedMap) {
      window.SeedMap.mount($('#pageStack'), App);
    }
    enhanceSelects(document);
    window.mountIcons(document);
  }

  function updateVersionList() {
    const wrap = $('#versionListWrap');
    if (!wrap) return;
    wrap.innerHTML = window.Pages.versionListWrap(App);
    window.mountIcons(wrap);
  }

  // ---------------- Data helpers ----------------

  App.isGameInstalled = function (id) {
    return State.installed.some((v) => v.gameVersion === id) || Boolean((State.versions.find((v) => v.id === id) || {}).installed);
  };

  App.filteredVersions = function () {
    let list = State.versions || [];
    const q = String(State.versionQuery || '').trim().toLowerCase();
    if (q) list = list.filter((v) => String(v.id).toLowerCase().includes(q));
    if (State.versionFilter === 'release') list = list.filter((v) => v.type === 'release');
    else if (State.versionFilter === 'snapshot') list = list.filter((v) => v.type === 'snapshot' || v.type === 'old_snapshot');
    else if (State.versionFilter === 'old') list = list.filter((v) => v.type === 'old_beta' || v.type === 'old_alpha');
    else if (State.versionFilter === 'installed') list = list.filter((v) => App.isGameInstalled(v.id));
    return list;
  };

  function defaultGameVersion() {
    const selL = State.selectedVersionInfo && State.selectedVersionInfo.loader;
    if (selL === 'bedrock' || selL === 'horizon') {
      if (State.latest && State.latest.release) return State.latest.release;
      const rel = State.versions.find((v) => v.type === 'release');
      return rel ? rel.id : '';
    }
    const looksMc = (v) => Boolean(v) && (/^\d+\.\d+/.test(v) || /^(?:b\d|a\d|rd-|Infdev|Indev)/.test(v) || State.versions.some((x) => x.id === v));
    if (State.selectedVersionInfo && looksMc(State.selectedVersionInfo.gameVersion)) return State.selectedVersionInfo.gameVersion;
    if (looksMc(State.selectedVersion)) return State.selectedVersion;
    if (State.latest && State.latest.release) return State.latest.release;
    const release = State.versions.find((v) => v.type === 'release');
    return release ? release.id : '';
  }

  function defaultLoader() {
    const l = State.selectedVersionInfo && State.selectedVersionInfo.loader;
    if (['fabric', 'forge', 'neoforge', 'quilt'].includes(l)) return l;
    return '';
  }

  App.baseVersionOptions = function () {
    const map = new Map();
    for (const v of State.installed) {
      if (v.loader === 'vanilla') map.set(v.id, { id: v.id, installed: true });
    }
    for (const v of State.versions) {
      if (v.type === 'release' && !map.has(v.id)) map.set(v.id, { id: v.id, installed: false });
      if (map.size >= 55) break;
    }
    const list = [...map.values()];
    if (State.baseVersion && !list.some((v) => v.id === State.baseVersion)) {
      list.unshift({ id: State.baseVersion, installed: State.installed.some((x) => x.gameVersion === State.baseVersion) });
    }
    return list;
  };

  App.modGameVersionOptions = function () {
    const set = new Set();
    const def = defaultGameVersion();
    if (def) set.add(def);
    for (const v of State.installed) if (v.gameVersion) set.add(v.gameVersion);
    for (const v of ['26.3', '26.2', '26.1', '1.21.1', '1.20.1', '1.20', '1.19.2', '1.18.2', '1.16.5', '1.12.2']) set.add(v);
    const list = [...set].filter(Boolean);
    if (State.modFilters.gameVersion && !list.includes(State.modFilters.gameVersion)) {
      list.unshift(State.modFilters.gameVersion);
    }
    return list;
  };

  App.loadVersions = async function (force = false) {
    if (!State._bdStatusHooked && State.settings && State.settings.bedrockAsVersion && window.U.isWindows() && api.bedrock && api.bedrock.onStatus) {
      State._bdStatusHooked = true;
      try {
        api.bedrock.onStatus(() => {
          if (!(State.settings && State.settings.bedrockAsVersion)) return;
          App.loadVersions(true).then(async () => {
            State.versionHub.loaded = false;
            if (State.page === 'versionhub' && typeof loadVersionFolders === 'function') {
              try { await loadVersionFolders(); if (typeof renderPage === 'function') renderPage(); } catch { /* ignore */ }
            }
          }).catch(() => {});
        });
      } catch { /* ignore */ }
    }
    if (State.versionsLoading && !force) return;
    try {
      State.versionsLoading = true;
      const data = await api.versions.manifest({ force });
      State.versions = data.versions || [];
      State.installed = data.installed || [];
      State.latest = data.latest || {};
      State.worldsData = null; // 版本增减后世界管理的版本分组缓存失效，进入页面时重新读取
      refillSelected();
      const prevGv = State.modFilters.gameVersion;
      const prevLoader = State.modFilters.loader;
      if (!State.baseVersion) State.baseVersion = defaultGameVersion();
      if (!State.modGameVersionManual && defaultGameVersion()) State.modFilters.gameVersion = defaultGameVersion();
      if (!State.modFilters.gameVersion && !State.modGameVersionManual) State.modFilters.gameVersion = defaultGameVersion();
      if (!State.modLoaderManual) State.modFilters.loader = defaultLoader();
      App.renderShell();
      if (State.downloadTab === 'mods' && State.mods.items.length
          && (prevGv !== State.modFilters.gameVersion || prevLoader !== State.modFilters.loader)) {
        App.searchMods(true);
      }
      if (State.page === 'downloads') {
        if (State.downloadTab === 'versions') updateVersionList();
        else renderDownloadPanel();
        if (State.downloadTab === 'loaders' && State.baseVersion) ensureLoaderVersions();
      }
    } catch (err) {
      showError(err, '获取版本列表失败');
    } finally {
      State.versionsLoading = false;
    }
  };

  function refillSelected() {
    const ids = new Set(State.installed.map((v) => v.id));
    const candidates = [
      State.selectedVersion,
      State.settings && State.settings.selectedVersion,
      State.settings && State.settings.lastLaunchVersion,
      State.installed[0] && State.installed[0].id,
    ];
    const pick = candidates.find((id) => id && ids.has(id)) || '';
    State.selectedVersion = pick;
    State.selectedVersionInfo = State.installed.find((v) => v.id === pick) || null;
  }

  App.selectVersion = async function (id, persist = true) {
    if (!id) return;
    if (!State.installed.some((v) => v.id === id)) return;
    State.selectedVersion = id;
    State.selectedVersionInfo = State.installed.find((v) => v.id === id) || null;
    if (!State.modGameVersionManual) State.modFilters.gameVersion = defaultGameVersion();
    if (!State.modLoaderManual) State.modFilters.loader = defaultLoader();
    App.renderShell();
    if (State.page === 'home' && State.settings && State.settings.newHomeMenu) App.refreshNewHome();
    if (persist) {
      try { State.settings = await api.settings.set({ selectedVersion: id }); } catch { /* ignore */ }
    }
  };

  // ---------------- Version hub（版本大菜单） ----------------

  async function loadVersionFolders() {
    const vh = State.versionHub;
    if (vh.loading) return;
    vh.loading = true;
    try {
      const data = await api.versions.folders();
      vh.folders = data.folders || [];
      vh.main = data.main || '';
      if (!vh.folder || !vh.folders.some((f) => f.path === vh.folder)) {
        vh.folder = vh.main || (vh.folders[0] && vh.folders[0].path) || '';
      }
      vh.loaded = true;
    } catch (err) {
      showError(err, '读取版本文件夹失败');
    } finally {
      vh.loading = false;
      if (State.page === 'versionhub') renderPage();
      else App.renderShell();
    }
  }

  App.openVersionHub = async function openVersionHub(focusId = '') {
    if (State.page !== 'versionhub') State.versionHub.returnPage = State.page || 'home';
    State.page = 'versionhub';
    State.versionHub.filter = 'all';
    State.versionHub.query = '';
    if (focusId) State.versionHub.activeId = focusId;
    renderPage();
    await loadVersionFolders();
  };

  App.setCurrentFolder = async function setCurrentFolder(folderPath) {
    const folder = (State.versionHub.folders || []).find((f) => f.path === folderPath);
    if (!folder || folder.kind === 'main') return;
    if (!folder.exists) {
      window.Components.toast({ type: 'error', title: '文件夹不存在', text: folder.path });
      return;
    }
    const ok = await window.Components.confirm({
      title: '切换游戏目录',
      text: `确定把游戏根目录切换为「${folder.path}」吗？切换后启动、安装版本与存档管理都会使用该文件夹。`,
      okText: '设为游戏目录',
    });
    if (!ok) return;
    try {
      State.selectedVersion = '';
      await App.saveSetting({ gameDir: folder.path });
      await loadVersionFolders();
      if (State.page === 'settings') renderPage();
      window.Components.toast({ type: 'success', title: '游戏目录已切换', text: folder.path });
    } catch (err) {
      showError(err, '切换游戏目录失败');
    }
  };

  function loaderIconHtml(loader) {
    if (!loader || loader === 'vanilla') return '<span class="comp-ico" data-icon="box" data-icon-size="18"></span>';
    const svgLoaders = ['quilt', 'optifine', 'liteloader', 'cleanroom'];
    const ext = svgLoaders.includes(loader) ? 'svg' : 'png';
    return `<span class="comp-ico comp-ico-img"><img src="assets/loaders/${loader}.${ext}" alt=""></span>`;
  }

  function componentRowHtml({ name, icon, state, tone = '', actions = '' }) {
    return `<div class="comp-row ${tone}">
      <span class="comp-ico-wrap">${icon}</span>
      <span class="comp-name">${esc(name)}</span>
      <span class="comp-state">${esc(state)}</span>
      <span class="comp-actions">${actions}</span>
    </div>`;
  }

  function liteloaderSupported(gv) {
    return /^(?:1\.(?:5\.2|6\.2|6\.4|7\.2|7\.10|8|8\.9|9|9\.4|10|10\.2|11|11\.2|12|12\.1|12\.2))$/.test(String(gv || ''));
  }

  // ---------------- 导出整合包 ----------------

  App.openExportPackDialog = async function openExportPackDialog(id) {
    let info;
    try { info = await api.pack.info(id); } catch (err) { showError(err, '读取版本信息失败'); return; }
    let offProgress = null;
    let busy = false;
    const modal = window.Components.modal({
      title: '导出整合包',
      sub: `${id} · Minecraft ${info.gameVersion} · ${window.U.loaderName(info.loader)}${info.loaderVersion ? ' ' + info.loaderVersion : ''}`,
      width: 'wide',
      onClose: () => { if (offProgress) { try { offProgress(); } catch { /* ignore */ } offProgress = null; } },
      body: `
        <div class="form-row-2">
          <div class="form-field"><label class="form-label">整合包名称</label><input class="input" id="expName" maxlength="60" value="${attr(info.name || id)}" placeholder="整合包名称"></div>
          <div class="form-field"><label class="form-label">整合包版本号</label><input class="input" id="expVer" maxlength="24" value="1.0.0" placeholder="1.0.0"></div>
        </div>
        <div class="form-field">
          <label class="form-label">导出格式</label>
          <label class="up-check"><input type="radio" name="expFmt" value="mrpack" checked> Modrinth 整合包（.mrpack，推荐：Modrinth App / PCL2 / HMCL / Prism 与本启动器均可导入）</label>
          <label class="up-check"><input type="radio" name="expFmt" value="zip"> 通用压缩包（.zip，含 spruce-pack.json，本启动器导入时可自动还原加载器与游戏版本）</label>
        </div>
        <div class="form-field">
          <label class="form-label">包含的内容</label>
          <label class="up-check"><input type="checkbox" id="expRes" checked> 资源包与光影包（当前 ${info.resourcePacksCount || 0} 个资源包 / ${info.shaderPacksCount || 0} 个光影）</label>
          <label class="up-check"><input type="checkbox" id="expSaves"> 存档（当前 ${info.savesCount || 0} 个，体积可能较大）</label>
          <div class="srv-note">始终包含：mods（当前 ${info.modsCount || 0} 项）、config、defaultconfigs、scripts、kubejs 与 options.txt 等配置；不包含 logs、crash-reports、natives 等运行时文件。</div>
        </div>
        <div class="srv-progress" id="expProgress" hidden>
          <div class="progress-track"><div class="progress-fill" id="expProgressFill" style="width:0%"></div></div>
          <div class="srv-progress-text" id="expProgressText"></div>
        </div>
        <div class="modal-actions vs-actions">
          <span style="flex:1"></span>
          <button type="button" class="btn btn-ghost" data-exp="cancel">取消</button>
          <button type="button" class="btn btn-primary" data-exp="go">导出整合包</button>
        </div>`,
    });
    const card = modal.card;
    const $id = (s) => card.querySelector(s);

    function setProgress(percent, text) {
      const box = $id('#expProgress');
      if (box) box.hidden = false;
      const fill = $id('#expProgressFill');
      if (fill) fill.style.width = `${Math.max(0, Math.min(100, Number(percent) || 0))}%`;
      const tx = $id('#expProgressText');
      if (tx) tx.textContent = text || '';
    }

    card.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-exp]');
      if (!btn) return;
      const act = btn.dataset.exp;
      if (act === 'cancel') { modal.close(); return; }
      if (act !== 'go' || busy) return;
      const name = String(($id('#expName') || {}).value || '').trim() || id;
      const version = String(($id('#expVer') || {}).value || '').trim() || '1.0.0';
      if (!/^[0-9A-Za-z._+-]+$/.test(version)) {
        window.Components.toast({ type: 'info', title: '版本号格式不合适', text: '建议使用 1.0.0 这样的数字版本号（可包含字母、点、横线）。' });
        return;
      }
      const fmtEl = card.querySelector('input[name="expFmt"]:checked');
      const format = fmtEl && fmtEl.value === 'zip' ? 'zip' : 'mrpack';
      const includeSaves = Boolean(($id('#expSaves') || {}).checked);
      const includeResourcepacks = Boolean(($id('#expRes') || {}).checked);
      busy = true;
      btn.disabled = true;
      btn.textContent = '正在导出…';
      setProgress(2, '准备导出…');
      if (offProgress) { try { offProgress(); } catch { /* ignore */ } }
      offProgress = api.pack.onProgress((p) => {
        if (!p || p.versionId !== id) return;
        setProgress(p.percent || 0, p.message || '正在导出…');
      });
      try {
        const res = await api.pack.export({ versionId: id, name, version, format, includeSaves, includeResourcepacks });
        if (!res || res.canceled) {
          busy = false;
          btn.disabled = false;
          btn.textContent = '导出整合包';
          const box = $id('#expProgress');
          if (box) box.hidden = true;
          return;
        }
        window.Components.toast({
          type: 'success',
          title: '整合包已导出',
          text: `${res.path}（${res.files} 个文件，${window.U.formatBytes(res.bytes || 0)}）`,
          duration: 6000,
        });
        modal.close();
      } catch (err) {
        busy = false;
        btn.disabled = false;
        btn.textContent = '导出整合包';
        setProgress(100, '导出失败');
        showError(err, '导出整合包失败');
      }
    });
  };

  // ---------------- 一键开服（服务端） ----------------

  App.openServerDialog = async function openServerDialog(id) {
    let ov;
    try { ov = await api.server.overview({ versionId: id }); } catch (err) { showError(err, '读取服务端信息失败'); return; }
    const normDir = (s) => String(s || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const stateLabel = (s) => ({ running: '运行中', starting: '启动中…', preparing: '准备中…', stopped: '未运行' })[s] || '未运行';
    const meta = ov.meta || {};
    const loaders = Array.isArray(ov.loaders) && ov.loaders.length ? ov.loaders : ['vanilla'];
    const preferredLoader = loaders.includes(ov.version.loader) ? ov.version.loader : 'vanilla';
    const loaderOptions = loaders.map((l) => `<option value="${attr(l)}" ${l === preferredLoader ? 'selected' : ''}>${esc(window.U.loaderName(l))}${l !== 'vanilla' && ov.version.loaderVersion ? ' ' + esc(ov.version.loaderVersion) : ''}</option>`).join('');
    let currentDir = ov.dir;
    let overlayState = ov.preparing ? 'preparing' : (ov.state || 'stopped');
    let busy = false;
    let stoppingByUser = false;
    let logs = (Array.isArray(ov.logs) ? ov.logs : []).map((l) => (typeof l === 'string' ? { text: l } : { text: String((l && l.text) || '') }));
    let offProgress = null;
    let offEvent = null;

    const modal = window.Components.modal({
      title: '一键开服（服务端）',
      sub: `${id} · Minecraft ${ov.version.gameVersion}`,
      width: 'wide',
      onClose: () => {
        if (offProgress) { try { offProgress(); } catch { /* ignore */ } }
        if (offEvent) { try { offEvent(); } catch { /* ignore */ } }
      },
      body: `
        <div class="vs-info-grid">
          <div><span>游戏版本</span><b>${esc(ov.version.gameVersion)}</b></div>
          <div><span>客户端加载器</span><b>${esc(window.U.loaderName(ov.version.loader))}${ov.version.loaderVersion ? ' ' + esc(ov.version.loaderVersion) : ''}</b></div>
          <div><span>服务端状态</span><b id="srvStateText">${stateLabel(overlayState)}</b></div>
          <div><span>连接地址</span><b id="srvAddr">localhost:${Number(meta.port) || ov.port}</b></div>
        </div>
        <div class="form-field"><label class="form-label">服务端目录（默认放在游戏目录的 servers 文件夹）</label>
          <div class="vs-java-row"><input class="input" id="srvDir" value="${attr(currentDir)}" spellcheck="false"><button type="button" class="btn btn-ghost btn-sm" data-srv="pick-dir">选择</button></div>
        </div>
        <div class="form-row-2">
          <div class="form-field"><label class="form-label">服务端类型</label><select class="input" id="srvLoader">${loaderOptions}</select></div>
          <div class="form-field"><label class="form-label">端口</label><input class="input" id="srvPort" type="number" min="1" max="65535" value="${Number(meta.port) || ov.port}"></div>
        </div>
        <div class="form-row-2">
          <div class="form-field"><label class="form-label">服务端内存（MB）</label><input class="input" id="srvMem" type="number" min="512" max="65536" step="256" value="${Number(meta.memoryMb) || Number(State.settings.memoryMb) || 2048}"></div>
          <div class="form-field"><label class="form-label">MOTD（服务器列表里显示的名字）</label><input class="input" id="srvMotd" maxlength="120" value="${attr(meta.motd || ('云杉启动器 · ' + id))}"></div>
        </div>
        <label class="up-check"><input type="checkbox" id="srvOnline" ${meta.onlineMode === false ? '' : 'checked'}> 正版验证（online-mode；离线客户端联机请取消勾选）</label>
        <label class="up-check"><input type="checkbox" id="srvEula"> 我已阅读并同意 <a href="#" data-srv="eula-link" class="srv-link">Minecraft EULA</a>（首次开服必须同意）</label>
        <label class="up-check"><input type="checkbox" id="srvReinstall"> 重新安装服务端文件（保留世界、模组与配置）</label>
        <div class="srv-progress" id="srvProgress" hidden>
          <div class="progress-track"><div class="progress-fill" id="srvProgressFill" style="width:0%"></div></div>
          <div class="srv-progress-text" id="srvProgressText"></div>
        </div>
        <div class="srv-console-head"><span><span data-icon="terminal" data-icon-size="13"></span> 服务端控制台</span><span class="srv-console-info" id="srvConsoleInfo"></span></div>
        <pre class="srv-console" id="srvConsole"></pre>
        <div class="srv-cmd-row"><input class="input" id="srvCmd" placeholder="输入服务端指令，例如 list / op 玩家名 / stop" autocomplete="off"><button type="button" class="btn btn-ghost btn-sm" data-srv="send-cmd">发送</button></div>
        <div class="modal-actions vs-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-srv="open-folder">打开服务端目录</button>
          <span class="srv-note" style="margin:0">开服后把 <b id="srvAddrHint">localhost:${Number(meta.port) || ov.port}</b> 发给朋友即可加入（局域网 / 端口转发需自行配置）</span>
          <span style="flex:1"></span>
          <button type="button" class="btn btn-ghost" data-srv="close">关闭</button>
          <button type="button" class="btn btn-primary" id="srvStartBtn" data-srv="toggle">一键开服</button>
        </div>`,
    });
    const card = modal.card;
    const $id = (s) => card.querySelector(s);

    function renderConsole() {
      const pre = $id('#srvConsole');
      if (!pre) return;
      const tail = logs.slice(-400);
      pre.textContent = tail.map((l) => l.text).join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
    function appendLog(text) {
      const t = String(text == null ? '' : text).replace(/\r/g, '');
      for (const line of t.split('\n')) {
        if (!line.trim()) continue;
        logs.push({ text: line });
      }
      if (logs.length > 600) logs = logs.slice(-500);
      renderConsole();
    }
    function setProgress(percent, text) {
      const box = $id('#srvProgress');
      if (box) box.hidden = false;
      const fill = $id('#srvProgressFill');
      if (fill) fill.style.width = `${Math.max(0, Math.min(100, Number(percent) || 0))}%`;
      const tx = $id('#srvProgressText');
      if (tx) tx.textContent = text || '';
    }
    function hideProgress() {
      const box = $id('#srvProgress');
      if (box) box.hidden = true;
    }
    function syncButtons() {
      const btn = $id('#srvStartBtn');
      const stEl = $id('#srvStateText');
      const port = String(($id('#srvPort') || {}).value || '').trim() || String(ov.port);
      const addr = $id('#srvAddr');
      const hint = $id('#srvAddrHint');
      if (stEl) stEl.textContent = stateLabel(overlayState);
      if (addr) addr.textContent = `localhost:${port}`;
      if (hint) hint.textContent = `localhost:${port}`;
      if (!btn) return;
      if (busy) {
        btn.disabled = true;
        btn.textContent = stoppingByUser ? '正在停止…' : '处理中…';
        btn.className = 'btn btn-ghost';
        return;
      }
      btn.disabled = overlayState === 'preparing';
      if (overlayState === 'running' || overlayState === 'starting') {
        btn.textContent = '停止服务端';
        btn.className = 'btn btn-danger';
      } else if (overlayState === 'preparing') {
        btn.textContent = '正在准备服务端…';
        btn.className = 'btn btn-ghost';
      } else {
        btn.textContent = '一键开服';
        btn.className = 'btn btn-primary';
      }
    }

    function applyOverview(res) {
      if (!res) return;
      currentDir = res.dir || currentDir;
      const dirInput = $id('#srvDir');
      if (dirInput) dirInput.value = currentDir;
      const m = res.meta || {};
      if (m.port) { const el = $id('#srvPort'); if (el) el.value = Number(m.port) || res.port; }
      else if (res.port) { const el = $id('#srvPort'); if (el) el.value = res.port; }
      if (m.memoryMb) { const el = $id('#srvMem'); if (el) el.value = Number(m.memoryMb); }
      if (m.motd) { const el = $id('#srvMotd'); if (el) el.value = m.motd; }
      const online = $id('#srvOnline');
      if (online) online.checked = m.onlineMode !== false;
      const sel = $id('#srvLoader');
      if (sel && m.loader && [...sel.options].some((o) => o.value === m.loader)) sel.value = m.loader;
      overlayState = res.preparing ? 'preparing' : (res.state || 'stopped');
      logs = (Array.isArray(res.logs) ? res.logs : []).map((l) => (typeof l === 'string' ? { text: l } : { text: String((l && l.text) || '') }));
      renderConsole();
      syncButtons();
    }

    if (overlayState === 'running' || overlayState === 'starting') {
      setProgress(100, overlayState === 'running' ? '服务端正在运行中…' : '服务端正在启动，等待加载完成…');
    }

    offProgress = api.server.onProgress((p) => {
      if (!p || !sameDir(p.dir, currentDir)) return;
      if (p.stage === 'java' || p.stage === 'download' || p.stage === 'prepare' || p.stage === 'ready' || p.stage === 'launch' || !p.stage) {
        if (overlayState === 'starting' || overlayState === 'running') return;
        setProgress(p.percent || 0, p.message || '正在准备服务端…');
      }
    });
    offEvent = api.server.onEvent((ev) => {
      if (!ev || !sameDir(ev.dir, currentDir)) return;
      if (ev.type === 'log') {
        appendLog(ev.text != null ? ev.text : ev.line);
      } else if (ev.type === 'state') {
        const prev = overlayState;
        overlayState = ev.state || 'stopped';
        if (overlayState === 'running') hideProgress();
        if (overlayState === 'stopped' && prev !== 'stopped') hideProgress();
        syncButtons();
      } else if (ev.type === 'exit') {
        overlayState = 'stopped';
        hideProgress();
        if (ev.stopped) appendLog('[服务端已停止]');
        else appendLog(`[服务端已退出] 退出码 ${ev.code}`);
        syncButtons();
        if (!ev.stopped && ev.code !== 0 && !stoppingByUser) {
          window.Components.toast({ type: 'error', title: '服务端异常退出', text: `退出码 ${ev.code}，请查看控制台日志（常见原因：端口被占用、内存不足或 EULA 未同意）。` });
        }
      }
    });

    async function startFlow() {
      const dirInput = $id('#srvDir');
      const dir = String((dirInput && dirInput.value) || '').trim();
      if (!dir) { window.Components.toast({ type: 'info', title: '请填写服务端目录', text: '可以点击「选择」挑一个文件夹。' }); return; }
      const eula = $id('#srvEula');
      if (!eula || !eula.checked) {
        window.Components.toast({ type: 'info', title: '需要先同意 EULA', text: '请勾选「我已阅读并同意 Minecraft EULA」后再开服。' });
        return;
      }
      const port = Number(String(($id('#srvPort') || {}).value || '').trim());
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        window.Components.toast({ type: 'info', title: '端口无效', text: '请输入 1 到 65535 之间的整数端口。' });
        return;
      }
      const memoryMb = Number(String(($id('#srvMem') || {}).value || '').trim());
      if (!Number.isFinite(memoryMb) || memoryMb < 512 || memoryMb > 65536) {
        window.Components.toast({ type: 'info', title: '内存数值无效', text: '请输入 512 到 65536 之间的整数 MB。' });
        return;
      }
      const loaderSel = $id('#srvLoader');
      const loader = loaderSel ? loaderSel.value : 'vanilla';
      const motd = String(($id('#srvMotd') || {}).value || '').trim();
      const onlineMode = Boolean(($id('#srvOnline') || {}).checked);
      const forceReinstall = Boolean(($id('#srvReinstall') || {}).checked);
      currentDir = dir;
      busy = true;
      stoppingByUser = false;
      overlayState = 'preparing';
      syncButtons();
      setProgress(1, '正在准备服务端…');
      appendLog(`[云杉启动器] 正在准备服务端（${window.U.loaderName(loader)}）…`);
      try {
        const res = await api.server.start({
          versionId: id, dir, loader,
          loaderVersion: loader === ov.version.loader ? ov.version.loaderVersion : '',
          port, memoryMb, onlineMode, motd,
          acceptEula: true,
          forceReinstall,
        });
        busy = false;
        if (res && res.ok) {
          currentDir = res.dir || currentDir;
          if (dirInput) dirInput.value = currentDir;
          overlayState = res.state || 'starting';
          const rEl = $id('#srvReinstall'); if (rEl) rEl.checked = false;
          setProgress(100, '服务端进程已启动，等待加载完成…');
          syncButtons();
        } else {
          overlayState = 'stopped';
          hideProgress();
          syncButtons();
        }
      } catch (err) {
        busy = false;
        overlayState = 'stopped';
        hideProgress();
        syncButtons();
        appendLog(`[启动失败] ${window.U.errText(err)}`);
        showError(err, '一键开服失败');
      }
    }

    async function stopFlow() {
      busy = true;
      stoppingByUser = true;
      syncButtons();
      setProgress(100, '正在通知服务端保存并停止（最多等待约 12 秒）…');
      try {
        const res = await api.server.stop({ dir: currentDir });
        if (res && res.running === false) {
          overlayState = 'stopped';
          hideProgress();
        }
        if (res && res.forced) {
          window.Components.toast({ type: 'info', title: '已强制结束服务端', text: '若控制台仍显示运行中，请稍候片刻或查看日志。' });
        }
      } catch (err) {
        showError(err, '停止服务端失败');
      } finally {
        busy = false;
        stoppingByUser = false;
        syncButtons();
      }
    }

    async function sendCmdFlow() {
      const input = $id('#srvCmd');
      const command = String((input && input.value) || '').trim();
      if (!command) return;
      if (overlayState !== 'running' && overlayState !== 'starting') {
        window.Components.toast({ type: 'info', title: '服务端未在运行', text: '请先点击「一键开服」。' });
        return;
      }
      try {
        await api.server.command({ dir: currentDir, command });
        appendLog(`> ${command}`);
        if (input) input.value = '';
      } catch (err) { showError(err, '发送指令失败'); }
    }

    card.addEventListener('click', async (e) => {
      const link = e.target.closest('[data-srv="eula-link"]');
      if (link) {
        e.preventDefault();
        api.shell.external('https://aka.ms/MinecraftEULA');
        return;
      }
      const btn = e.target.closest('[data-srv]');
      if (!btn) return;
      const act = btn.dataset.srv;
      if (act === 'close') { modal.close(); return; }
      if (act === 'toggle') {
        if (busy) return;
        if (overlayState === 'running' || overlayState === 'starting') await stopFlow();
        else await startFlow();
        return;
      }
      if (act === 'open-folder') {
        const dir = String(($id('#srvDir') || {}).value || currentDir).trim() || currentDir;
        try { await api.server.openFolder({ dir }); } catch (err) { showError(err, '打开服务端目录失败'); }
        return;
      }
      if (act === 'send-cmd') { await sendCmdFlow(); return; }
      if (act === 'pick-dir') {
        try {
          const dir = await api.dialog.directory(currentDir);
          if (!dir) return;
          const res = await api.server.overview({ versionId: id, dir });
          applyOverview(res);
        } catch (err) { showError(err, '切换服务端目录失败'); }
      }
    });
    card.addEventListener('keydown', (e) => {
      if (e.target && e.target.id === 'srvCmd' && e.key === 'Enter') {
        e.preventDefault();
        sendCmdFlow();
      }
    });
    const portEl = $id('#srvPort');
    if (portEl) portEl.addEventListener('input', () => syncButtons());
    const dirEl = $id('#srvDir');
    if (dirEl) dirEl.addEventListener('change', () => { currentDir = String(dirEl.value || '').trim() || currentDir; });

    renderConsole();
    syncButtons();
    window.mountIcons(card);
  };

  App.openVersionSettings = async function openVersionSettings(id, opts = {}) {
    const external = Boolean(opts.external);
    const root = opts.root || '';
    let v = (State.installed || []).find((x) => x.id === id);
    if (!v && external) {
      const folder = (State.versionHub.folders || []).find((f) => f.path === root);
      v = folder && (folder.versions || []).find((x) => x.id === id);
    }
    if (!v) {
      window.Components.toast({ type: 'error', title: '版本不存在', text: id });
      return;
    }
    const meta = App.versionMeta(id);
    const globalMem = Number(State.settings.memoryMb) || 2048;
    let tab = opts.tab === 'components' ? 'components' : 'overview';
    let comp = null;

    const modal = window.Components.modal({
      title: '版本设置',
      sub: `${id}${external ? ' · 外部文件夹' : ''}`,
      width: 'wide',
      body: `
        <div class="vs-tabs segmented" id="vsTabs">
          <button type="button" data-vs-tab="overview" class="${tab === 'overview' ? 'active' : ''}">概览与设置</button>
          <button type="button" data-vs-tab="components" class="${tab === 'components' ? 'active' : ''}">组件与升级</button>
        </div>
        <div id="vsTabBody"></div>`,
    });
    const card = modal.card;

    function overviewHtml() {
      return `
        <div class="vs-info-grid">
          <div><span>游戏版本</span><b>${esc(v.gameVersion || v.id)}</b></div>
          <div><span>加载器</span><b>${esc(window.U.loaderName(v.loader))}${v.loaderVersion ? ' ' + esc(v.loaderVersion) : ''}</b></div>
          <div><span>Java 要求</span><b>${v.javaMajor ? `Java ${esc(v.javaMajor)}` : '自动选择'}</b></div>
          <div class="vs-info-path"><span>版本目录</span><b title="${window.U.attr(v.path || '')}">${esc(v.path || '')}</b></div>
        </div>
        <div class="form-field"><label class="form-label">显示名称（别名，留空使用版本 ID）</label><input class="input" id="vsAlias" maxlength="40" placeholder="${window.U.attr(id)}" value="${window.U.attr(meta.alias || '')}"></div>
        <div class="form-field"><label class="form-label">备注</label><input class="input" id="vsNote" maxlength="200" placeholder="例如：和朋友联机用的整合包" value="${window.U.attr(meta.note || '')}"></div>
        <div class="form-row-2">
          <div class="form-field"><label class="form-label">单独分配内存（MB，留空跟随全局 ${globalMem} MB）</label><input class="input" id="vsMemory" type="number" min="512" max="65536" step="256" placeholder="${globalMem}" value="${meta.memoryMb ? Number(meta.memoryMb) : ''}"></div>
          <div class="form-field"><label class="form-label">单独指定 Java（留空跟随全局）</label>
            <div class="vs-java-row"><input class="input" id="vsJava" placeholder="自动 / 全局设置" value="${window.U.attr(meta.javaPath || '')}"><button type="button" class="btn btn-ghost btn-sm" data-vs="pick-java">选择</button></div>
          </div>
        </div>
        ${external ? `<div class="vh-note">外部文件夹里的版本请先将文件夹「设为游戏目录」后再启动。</div>` : ''}
        <div class="modal-actions vs-actions">
          ${external
            ? `<button type="button" class="btn btn-primary btn-sm" data-vs="set-main">设为游戏目录</button>`
            : `<button type="button" class="btn btn-ghost btn-sm" data-vs="open-folder">打开版本目录</button><button type="button" class="btn btn-ghost btn-sm" data-vs="verify">校验文件</button><button type="button" class="btn btn-ghost btn-sm" data-vs="reinstall">重装</button><button type="button" class="btn btn-ghost btn-sm" data-vs="upgrade">升级</button><button type="button" class="btn btn-ghost btn-sm" data-vs="export-pack">导出整合包</button><button type="button" class="btn btn-primary btn-sm" data-vs="open-server">一键开服</button>`}
          <span style="flex:1"></span>
          <button type="button" class="btn btn-ghost" data-vs="cancel">取消</button>
          <button type="button" class="btn btn-primary" data-vs="save">保存设置</button>
        </div>`;
    }

    function renderComponents() {
      const host = card.querySelector('#vsComps');
      if (!host || !comp) return;
      if (external) {
        host.innerHTML = `<div class="panel">${window.Components.empty('lock', '外部文件夹仅浏览', '设为游戏目录后可管理组件。')}</div>`;
        return;
      }
      const cur = comp.version;
      const rows = [];
      rows.push(componentRowHtml({
        name: 'Minecraft', icon: loaderIconHtml('vanilla'), state: cur.gameVersion,
        actions: `<button type="button" class="btn btn-ghost btn-sm" data-vs-comp="change-game">更改版本</button>`,
      }));
      const order = ['forge', 'neoforge', 'fabric', 'quilt', 'optifine', 'liteloader', 'cleanroom'];
      const metaByKey = {};
      for (const l of (window.Pages.LOADERS || [])) metaByKey[l.key] = l;
      const loaderRow = (key) => {
        const l = metaByKey[key] || { key, name: key };
        const icon = loaderIconHtml(key);
        if (cur.loader === key) {
          return componentRowHtml({
            name: l.name, icon, tone: 'installed',
            state: `已安装 ${cur.loaderVersion || ''}`.trim(),
            actions: `<button type="button" class="btn btn-ghost btn-sm" data-vs-comp="change-loader" data-loader="${window.U.attr(key)}">更换版本</button><button type="button" class="btn btn-ghost btn-sm" data-vs-comp="remove-loader" data-loader="${window.U.attr(key)}">移除</button>`,
          });
        }
        const unsupported = (key === 'cleanroom' && cur.gameVersion !== '1.12.2')
          || (key === 'liteloader' && !liteloaderSupported(cur.gameVersion));
        if (unsupported) return componentRowHtml({ name: l.name, icon, tone: 'muted', state: '不支持当前游戏版本', actions: '' });
        return componentRowHtml({
          name: l.name, icon, state: '未安装',
          actions: `<button type="button" class="btn btn-ghost btn-sm" data-vs-comp="install-loader" data-loader="${window.U.attr(key)}">安装</button>`,
        });
      };
      for (const key of order) {
        rows.push(loaderRow(key));
        if (key === 'fabric') {
          const can = cur.loader === 'fabric' || cur.loader === 'quilt';
          const apiInstalled = Boolean(comp.fabricApi && comp.fabricApi.installed);
          const actions = can
            ? `<button type="button" class="btn btn-ghost btn-sm" data-vs-comp="install-fabric-api">${apiInstalled ? '更新' : '安装'}</button>${apiInstalled ? '<button type="button" class="btn btn-ghost btn-sm" data-vs-comp="remove-fabric-api">移除</button>' : ''}`
            : '';
          const state = !can ? '需 Fabric / Quilt 版本' : (apiInstalled ? `已安装 ${(comp.fabricApi && comp.fabricApi.version) || ''}`.trim() : '未安装');
          rows.push(componentRowHtml({
            name: 'Fabric API', icon: '<span class="comp-ico" data-icon="layers" data-icon-size="18"></span>',
            state, tone: can ? '' : 'muted', actions,
          }));
        }
      }
      host.innerHTML = `<div class="comp-list-inner">${rows.join('')}</div>
        <div class="modal-actions vs-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-vs="reinstall">重装当前版本</button>
          <button type="button" class="btn btn-ghost btn-sm" data-vs="upgrade">升级到其他版本</button>
          <button type="button" class="btn btn-ghost btn-sm" data-vs="export-pack">导出整合包</button>
          <button type="button" class="btn btn-primary btn-sm" data-vs="open-server">一键开服</button>
          <span style="flex:1"></span>
          <button type="button" class="btn btn-ghost" data-vs="cancel">关闭</button>
        </div>`;
      window.mountIcons(host);
    }

    async function loadComponents() {
      if (external) { comp = null; renderComponentsExternal(); return; }
      try {
        comp = await api.versions.components(id);
        renderComponents();
      } catch (err) {
        const host = card.querySelector('#vsComps');
        if (host) host.innerHTML = `<div class="panel">${window.Components.empty('alert', '读取组件信息失败', window.U.errText ? window.U.errText(err) : String(err.message || err))}</div>`;
      }
    }

    function renderComponentsExternal() {
      const host = card.querySelector('#vsComps');
      if (host) host.innerHTML = `<div class="panel">${window.Components.empty('lock', '外部文件夹仅浏览', '设为游戏目录后可管理组件。')}</div>`;
    }

    function renderTab() {
      const body = card.querySelector('#vsTabBody');
      if (!body) return;
      card.querySelectorAll('[data-vs-tab]').forEach((b) => b.classList.toggle('active', b.dataset.vsTab === tab));
      if (tab === 'components') {
        body.innerHTML = `<div id="vsComps" class="comp-list">${window.Components.loading('读取组件信息…')}</div>`;
        loadComponents();
      } else {
        body.innerHTML = overviewHtml();
      }
      window.mountIcons(card);
    }

    card.addEventListener('click', async (e) => {
      const tabBtn = e.target.closest('[data-vs-tab]');
      if (tabBtn) {
        tab = tabBtn.dataset.vsTab === 'components' ? 'components' : 'overview';
        renderTab();
        return;
      }
      const compBtn = e.target.closest('[data-vs-comp]');
      if (compBtn) {
        const act = compBtn.dataset.vsComp;
        if (act === 'change-game') { modal.close(); await App.openGameVersionDialog(id); return; }
        if (act === 'install-loader' || act === 'change-loader') { modal.close(); await App.openComponentDialog(id, compBtn.dataset.loader); return; }
        if (act === 'remove-loader') { modal.close(); await App.removeLoaderFlow(id); return; }
        if (act === 'install-fabric-api') {
          if (compBtn.disabled) return;
          compBtn.disabled = true;
          try {
            await api.versions.installFabricApi(id);
            window.Components.toast({ type: 'success', title: 'Fabric API 已安装', text: id });
            comp = await api.versions.components(id);
            renderComponents();
          } catch (err) { compBtn.disabled = false; showError(err, '安装 Fabric API 失败'); }
          return;
        }
        if (act === 'remove-fabric-api') {
          const ok = await window.Components.confirm({ title: '移除 Fabric API', text: '确定从该版本移除 Fabric API 吗？', okText: '移除', danger: true });
          if (!ok) return;
          try {
            await api.versions.removeFabricApi(id);
            window.Components.toast({ type: 'info', title: 'Fabric API 已移除', text: id });
            comp = await api.versions.components(id);
            renderComponents();
          } catch (err) { showError(err, '移除 Fabric API 失败'); }
          return;
        }
        return;
      }
      const btn = e.target.closest('[data-vs]');
      if (!btn) return;
      const act = btn.dataset.vs;
      if (act === 'cancel') { modal.close(); return; }
      if (act === 'upgrade') { modal.close(); await App.openUpgradeDialog(id); return; }
      if (act === 'export-pack') { modal.close(); await App.openExportPackDialog(id); return; }
      if (act === 'open-server') { modal.close(); await App.openServerDialog(id); return; }
      if (act === 'reinstall') { modal.close(); await App.runUpgradeFlow({ mode: 'reinstall', versionId: id }); return; }
      if (act === 'open-folder') { api.versions.openFolder(id); return; }
      if (act === 'set-main') { modal.close(); await App.setCurrentFolder(root); return; }
      if (act === 'verify') {
        btn.disabled = true;
        try {
          const res = await api.versions.verify(id);
          if (res && res.ok) {
            window.Components.toast({ type: 'success', title: '文件完整', text: '客户端与依赖库校验通过。' });
          } else {
            const missing = (res && res.missing) || [];
            window.Components.toast({ type: 'error', title: '文件不完整', text: `缺少 ${missing.length} 个文件：${missing.slice(0, 3).join('、')}` });
          }
        } catch (err) { showError(err, '校验失败'); } finally { btn.disabled = false; }
        return;
      }
      if (act === 'pick-java') {
        try {
          const file = await api.dialog.file({ filters: [{ name: 'Java', extensions: window.U.isWindows() ? ['exe'] : ['*'] }] });
          if (!file) return;
          const ver = await api.java.version(file);
          if (!ver) { window.Components.toast({ type: 'error', title: '不是有效的 Java', text: file }); return; }
          const input = modal.card.querySelector('#vsJava');
          if (input) input.value = file;
          window.Components.toast({ type: 'success', title: `已选择 Java ${ver.major}`, text: file });
        } catch (err) { showError(err, '选择 Java 失败'); }
        return;
      }
      if (act === 'save') {
        const alias = (card.querySelector('#vsAlias').value || '').trim();
        const note = (card.querySelector('#vsNote').value || '').trim();
        const javaPath = (card.querySelector('#vsJava').value || '').trim();
        const memRaw = (card.querySelector('#vsMemory').value || '').trim();
        let memoryMb = 0;
        if (memRaw) {
          const n = Number(memRaw);
          if (!Number.isFinite(n) || n < 512 || n > 65536) {
            window.Components.toast({ type: 'info', title: '内存数值无效', text: '请输入 512 到 65536 之间的整数，或留空跟随全局。' });
            return;
          }
          memoryMb = Math.round(n);
        }
        const next = { ...((State.settings && State.settings.versionMeta) || {}) };
        const entry = { ...(next[id] || {}) };
        entry.alias = alias;
        entry.note = note;
        entry.memoryMb = memoryMb;
        entry.javaPath = javaPath;
        if (meta.lastLaunched) entry.lastLaunched = meta.lastLaunched;
        next[id] = entry;
        try {
          State.settings = await api.settings.set({ versionMeta: next });
          modal.close();
          App.renderShell();
          if (State.page === 'versionhub') updateVersionHubList();
          window.Components.toast({ type: 'success', title: '版本设置已保存', text: alias ? `「${alias}」· ${id}` : id });
        } catch (err) { showError(err, '保存版本设置失败'); }
      }
    });

    renderTab();
  };

  // ---------------- 升级 / 重装 / 组件管理 ----------------

  App.openUpgradeDialog = async function openUpgradeDialog(id) {
    const v = (State.installed || []).find((x) => x.id === id);
    if (!v) {
      window.Components.toast({ type: 'error', title: '版本不存在', text: id });
      return;
    }
    const modal = window.Components.modal({
      title: '升级 / 重装',
      sub: `${id} · ${window.U.loaderName(v.loader)}${v.loaderVersion ? ' ' + v.loaderVersion : ''}`,
      body: `
        <div class="up-choices">
          <button type="button" class="up-choice" data-up="loader">
            <span class="up-choice-ico" data-icon="wrench" data-icon-size="16"></span>
            <span class="up-choice-label">安装或更换加载器</span>
          </button>
          <button type="button" class="up-choice" data-up="reinstall">
            <span class="up-choice-ico" data-icon="refresh" data-icon-size="16"></span>
            <span class="up-choice-label">重装当前版本</span>
          </button>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-up="cancel">关闭</button>
        </div>`,
    });
    window.mountIcons(modal.card);
    modal.card.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-up]');
      if (!btn) return;
      const up = btn.dataset.up;
      if (up === 'cancel') { modal.close(); return; }
      modal.close();
      if (up === 'loader') App.openVersionSettings(id, { tab: 'components' });
      else if (up === 'reinstall') App.runUpgradeFlow({ mode: 'reinstall', versionId: id });
    });
  };

  function showConflictDialog(plan) {
    return new Promise((resolve) => {
      let done = false;
      const list = (plan.conflicts || []).map((c) => `<div class="up-conflict">
        <span class="up-conflict-tag ${c.type === 'save' ? 'save' : 'mod'}">${c.type === 'save' ? '存档' : '模组'}</span>
        <span class="up-conflict-body">
          <span class="up-conflict-name">${esc(c.name)}</span>
          <span class="up-conflict-reason">${esc(c.reason || '')}</span>
        </span>
      </div>`).join('');
      window.Components.modal({
        title: '发现不兼容的内容',
        width: 'wide',
        closeOnBackdrop: false,
        body: `<div class="up-conflicts">${list}</div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-cf="abort">不升级</button>
            <button type="button" class="btn btn-danger" data-cf="delete">删除并继续升级</button>
          </div>`,
        onMount(card, close) {
          card.addEventListener('click', (e) => {
            const b = e.target.closest('[data-cf]');
            if (!b) return;
            done = true;
            close();
            resolve(b.dataset.cf === 'delete');
          });
        },
        onClose() { if (!done) resolve(false); },
      });
    });
  }

  App.runUpgradeFlow = async function runUpgradeFlow(payload) {
    if (State.install && State.install.active) {
      window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装完成。' });
      return;
    }
    let plan;
    try {
      plan = await api.versions.upgradePlan(payload);
    } catch (err) {
      showError(err, payload.mode === 'reinstall' ? '无法重装' : '无法升级');
      return;
    }
    if (plan.conflicts && plan.conflicts.length && !payload.deleteConflicts) {
      const ok = await showConflictDialog(plan);
      if (!ok) return;
      payload = { ...payload, deleteConflicts: true };
    }
    const reinstall = payload.mode === 'reinstall';
    State.install = {
      active: true,
      versionId: reinstall ? payload.versionId : (plan.target && plan.target.id) || payload.versionId,
      loader: 'upgrade', percent: 0, stage: 'start', message: '准备中', modApi: false,
    };
    InstallUI.begin('upgrade', {
      title: reinstall ? `正在重装 ${plan.current.id}` : `正在升级 ${plan.current.id}`,
      sub: reinstall
        ? `${plan.current.gameVersion} · ${window.U.loaderName(plan.current.loader)}`
        : (plan.current.gameVersion === plan.target.gameVersion
          ? `${plan.current.gameVersion} · ${window.U.loaderName(plan.target.loader)}${plan.target.loaderVersion ? ` ${plan.target.loaderVersion}` : ''}`
          : `${plan.current.gameVersion} → ${plan.target.gameVersion}${plan.target.loader !== 'vanilla' ? ` · ${window.U.loaderName(plan.target.loader)} ${plan.target.loaderVersion}` : ''}`),
      stageText: '准备中',
      message: '正在准备…',
    });
    try {
      const result = await api.versions.upgrade(payload);
      State.install.active = false;
      await App.loadVersions(false);
      if (result.newId) await App.selectVersion(result.newId, true);
      if (State.page === 'versionhub' && typeof loadVersionFolders === 'function') loadVersionFolders().catch(() => { });
      if (State.page === 'downloads' && State.downloadTab === 'versions') updateVersionList();
      const summary = reinstall
        ? `${result.newId} 已重新校验并补全文件。`
        : `已升级到 ${result.newId}${result.keptOld ? `，旧版本 ${result.oldId} 已保留` : ''}${result.modsUpgraded ? `，升级了 ${result.modsUpgraded} 个模组` : ''}${result.conflictsRemoved ? `，移除了 ${result.conflictsRemoved} 个冲突项` : ''}。`;
      InstallUI.done({ text: summary, launchId: result.newId });
      if (State.installScreen) {
        State.installScreen.title = reinstall ? `已重装 ${result.newId}` : `已升级到 ${result.newId}`;
        InstallUI.render();
      }
    } catch (err) {
      State.install.active = false;
      InstallUI.fail(err);
      if (State.page === 'downloads') renderDownloadPanel();
    } finally {
      if (State.install) State.install.modApi = false;
      State.installToast = null;
    }
  };

  App.openGameVersionDialog = async function openGameVersionDialog(versionId) {
    const v = (State.installed || []).find((x) => x.id === versionId);
    if (!v) {
      window.Components.toast({ type: 'error', title: '版本不存在', text: versionId });
      return;
    }
    let list = Array.isArray(State.versions) ? State.versions : [];
    if (!list.length) {
      try {
        const data = await api.versions.manifest({ force: false });
        list = data.versions || [];
        State.versions = list;
        if (data.installed) State.installed = data.installed;
      } catch (err) { showError(err, '读取版本列表失败'); return; }
    }
    const curLoader = v.loader || 'vanilla';
    const curLv = v.loaderVersion || '';
    const curGv = v.gameVersion || v.id;
    const pool = list.filter((x) => x.id !== curGv && (x.type === 'release' || x.type === 'snapshot'));
    const releases = pool.filter((x) => x.type === 'release');
    const snapshots = pool.filter((x) => x.type === 'snapshot');
    const curEntry = list.find((x) => x.id === curGv);
    const curTime = curEntry && curEntry.releaseTime ? new Date(curEntry.releaseTime).getTime() : 0;
    const newer = releases.find((x) => new Date(x.releaseTime || 0).getTime() > curTime);
    const def = newer ? newer.id : ((releases[0] && releases[0].id) || (pool[0] && pool[0].id) || '');
    const optHtml = (arr) => arr.map((x) => `<option value="${window.U.attr(x.id)}" ${x.id === def ? 'selected' : ''}>${esc(x.id)}${x.type === 'snapshot' ? ' · 快照' : ''}</option>`).join('');
    const modal = window.Components.modal({
      title: '升级游戏版本',
      sub: `${versionId} · ${window.U.loaderName(curLoader)}${curLv ? ' ' + curLv : ''}`,
      width: 'wide',
      body: `<div class="up-form">
        <div class="up-field">
          <span class="up-field-label">目标游戏版本</span>
          <select class="input" id="upGameSelect">
            ${releases.length ? `<optgroup label="正式版">${optHtml(releases)}</optgroup>` : ''}
            ${snapshots.length ? `<optgroup label="快照">${optHtml(snapshots)}</optgroup>` : ''}
          </select>
        </div>
        <div class="up-field" id="upLoaderWrap" ${curLoader === 'vanilla' ? 'hidden' : ''}>
          <span class="up-field-label">${esc(window.U.loaderName(curLoader))} 版本</span>
          <select class="input" id="upLoaderSelect" disabled><option>加载中…</option></select>
        </div>
        <label class="up-check"><input type="checkbox" id="upKeepOld" checked> 保留升级前的版本</label>
        <label class="up-check" id="upModsWrap" ${curLoader === 'vanilla' ? 'hidden' : ''}><input type="checkbox" id="upMods" checked> 同时升级模组到兼容版本</label>
        <div id="upStatus" class="up-status"></div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-up2="cancel">取消</button>
        <button type="button" class="btn btn-primary" data-up2="go" ${curLoader === 'vanilla' ? '' : 'disabled'}>开始升级</button>
      </div>`,
    });
    const card = modal.card;
    const gameSel = card.querySelector('#upGameSelect');
    const loaderWrap = card.querySelector('#upLoaderWrap');
    const loaderSel = card.querySelector('#upLoaderSelect');
    const modsWrap = card.querySelector('#upModsWrap');
    const statusEl = card.querySelector('#upStatus');
    const goBtn = card.querySelector('[data-up2="go"]');
    let reqSeq = 0;
    let loading = false;

    async function refreshLoader() {
      const gv = gameSel.value;
      if (curLoader === 'vanilla') {
        loaderWrap.hidden = true;
        modsWrap.hidden = true;
        statusEl.textContent = '';
        goBtn.disabled = false;
        loading = false;
        return;
      }
      loaderWrap.hidden = false;
      modsWrap.hidden = false;
      const seq = ++reqSeq;
      loading = true;
      goBtn.disabled = true;
      loaderSel.disabled = true;
      loaderSel.innerHTML = '<option>加载中…</option>';
      statusEl.textContent = `正在获取 ${window.U.loaderName(curLoader)} 版本…`;
      try {
        const data = await api.loaders.versions(gv, curLoader);
        if (seq !== reqSeq || !card.isConnected) return;
        const entries = Array.isArray(data) ? data : [];
        if (!entries.length) {
          loaderSel.innerHTML = '<option>暂无可用版本</option>';
          statusEl.textContent = `没有适用于 ${gv} 的 ${window.U.loaderName(curLoader)} 版本`;
          return;
        }
        const prefer = entries.find((x) => x.version === curLv) || entries.find((x) => x.stable) || entries[0];
        loaderSel.innerHTML = entries.map((x) => `<option value="${window.U.attr(x.version)}" ${x.version === prefer.version ? 'selected' : ''}>${esc(x.version)}${x.stable ? '' : (x.optifine ? '（预览）' : '（Beta）')}</option>`).join('');
        loaderSel.disabled = false;
        statusEl.textContent = '';
        goBtn.disabled = false;
      } catch (err) {
        if (seq !== reqSeq || !card.isConnected) return;
        loaderSel.innerHTML = '<option>获取失败</option>';
        statusEl.textContent = err && err.message ? err.message : '获取加载器版本失败';
      } finally {
        if (seq === reqSeq) loading = false;
      }
    }

    card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-up2]');
      if (!b) return;
      if (b.dataset.up2 === 'cancel') { modal.close(); return; }
      if (b.dataset.up2 === 'go') {
        if (goBtn.disabled || loading) return;
        const gv = gameSel.value;
        const lv = curLoader === 'vanilla' ? '' : loaderSel.value;
        if (curLoader !== 'vanilla' && !lv) return;
        const payload = {
          mode: 'upgrade', versionId,
          targetGameVersion: gv,
          targetLoader: curLoader,
          targetLoaderVersion: lv,
          keepOld: card.querySelector('#upKeepOld').checked,
          upgradeMods: curLoader === 'vanilla' ? false : card.querySelector('#upMods').checked,
        };
        modal.close();
        App.runUpgradeFlow(payload);
      }
    });
    gameSel.addEventListener('change', refreshLoader);
    refreshLoader();
  };

  App.openComponentDialog = async function openComponentDialog(versionId, loaderKey) {
    const v = (State.installed || []).find((x) => x.id === versionId);
    if (!v) {
      window.Components.toast({ type: 'error', title: '版本不存在', text: versionId });
      return;
    }
    const info = (window.Pages.LOADERS || []).find((l) => l.key === loaderKey);
    const name = info ? info.name : window.U.loaderName(loaderKey);
    const same = v.loader === loaderKey;
    const modal = window.Components.modal({
      title: `${same ? '更换' : '安装'} ${name}`,
      sub: `${versionId} · Minecraft ${v.gameVersion || v.id}`,
      body: `<div class="up-form">
        <div class="up-field">
          <span class="up-field-label">${esc(name)} 版本</span>
          <select class="input" id="upLoaderSelect" disabled><option>加载中…</option></select>
        </div>
        <label class="up-check"><input type="checkbox" id="upKeepOld" checked> 保留升级前的版本</label>
        <label class="up-check"><input type="checkbox" id="upMods" checked> 同时升级模组到兼容版本</label>
        <div id="upStatus" class="up-status">正在获取 ${esc(name)} 版本列表…</div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-up2="cancel">取消</button>
        <button type="button" class="btn btn-primary" data-up2="go" disabled>开始</button>
      </div>`,
    });
    const card = modal.card;
    const sel = card.querySelector('#upLoaderSelect');
    const statusEl = card.querySelector('#upStatus');
    const goBtn = card.querySelector('[data-up2="go"]');
    let entries = [];
    let loading = true;

    card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-up2]');
      if (!b) return;
      if (b.dataset.up2 === 'cancel') { modal.close(); return; }
      if (b.dataset.up2 === 'go') {
        if (goBtn.disabled || loading) return;
        const lv = sel.value;
        if (!lv) return;
        if (same && lv === v.loaderVersion) {
          statusEl.textContent = '请选择不同的版本';
          return;
        }
        const payload = {
          mode: 'upgrade', versionId,
          targetGameVersion: v.gameVersion || v.id,
          targetLoader: loaderKey,
          targetLoaderVersion: lv,
          keepOld: card.querySelector('#upKeepOld').checked,
          upgradeMods: card.querySelector('#upMods').checked,
        };
        modal.close();
        App.runUpgradeFlow(payload);
      }
    });

    try {
      const data = await api.loaders.versions(v.gameVersion || v.id, loaderKey);
      entries = Array.isArray(data) ? data : [];
    } catch (err) {
      loading = false;
      if (!card.isConnected) return;
      statusEl.textContent = err && err.message ? err.message : '获取版本列表失败';
      return;
    }
    loading = false;
    if (!card.isConnected) return;
    if (!entries.length) {
      sel.innerHTML = '<option>暂无可用版本</option>';
      statusEl.textContent = `没有适用于 ${v.gameVersion || v.id} 的 ${name} 版本`;
      return;
    }
    let prefer = entries.find((x) => x.stable) || entries[0];
    if (same) {
      const others = entries.filter((x) => x.version !== v.loaderVersion);
      if (others.length) prefer = others.find((x) => x.stable) || others[0];
      else statusEl.textContent = '当前已是唯一可用版本';
    }
    sel.innerHTML = entries.map((x) => `<option value="${window.U.attr(x.version)}" ${x.version === prefer.version ? 'selected' : ''}>${esc(x.version)}${x.stable ? '' : (x.optifine ? '（预览）' : '（Beta）')}</option>`).join('');
    sel.disabled = false;
    goBtn.disabled = false;
    statusEl.textContent = '';
    if (same && entries.length <= 1) statusEl.textContent = '当前已是唯一可用版本';
  };

  App.removeLoaderFlow = async function removeLoaderFlow(versionId) {
    const v = (State.installed || []).find((x) => x.id === versionId);
    if (!v) return;
    const name = window.U.loaderName(v.loader);
    const modal = window.Components.modal({
      title: `移除 ${name}`,
      sub: versionId,
      body: `<div class="up-form">
        <div class="up-kv"><span>目标版本</span><b>原版 ${esc(v.gameVersion || v.id)}</b></div>
        <label class="up-check"><input type="checkbox" id="upRemoveKeepOld" checked> 保留升级前的版本</label>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-up2="cancel">取消</button>
        <button type="button" class="btn btn-primary" data-up2="go">移除</button>
      </div>`,
    });
    modal.card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-up2]');
      if (!b) return;
      if (b.dataset.up2 === 'cancel') { modal.close(); return; }
      const keepOld = modal.card.querySelector('#upRemoveKeepOld').checked;
      modal.close();
      App.runUpgradeFlow({
        mode: 'upgrade', versionId,
        targetGameVersion: v.gameVersion || v.id,
        targetLoader: 'vanilla', targetLoaderVersion: '',
        keepOld, upgradeMods: false,
      });
    });
  };

  // ---------------- Install screen ----------------
  // 安装/导入进度不再用右上角通知，而是让内容区下滑、安装界面从下方滑出；
  // 安装中可「后台运行」收起成左下角进度小胶囊，点击胶囊回到安装界面。
  const INSTALL_KINDS = {
    version: { steps: ['获取版本信息', '下载客户端与依赖', '下载资源文件', '完成'], kicker: '正在安装' },
    loader: { steps: ['先安装原版', '安装加载器', '完成'], kicker: '正在安装' },
    mod: { steps: ['获取下载地址', '下载文件', '完成'], kicker: '正在安装' },
    pack: { steps: ['准备原版与加载器', '下载整合包文件', '完成'], kicker: '正在安装' },
    upgrade: { steps: ['准备目标版本', '迁移数据与存档', '升级模组', '收尾完成'], kicker: '正在升级' },
    update: { steps: ['下载更新包', '校验安装包', '安装并自动重启'], kicker: '正在更新' },
    launch: { steps: ['准备 Java 与登录', '加载游戏与模组', '完成'], kicker: '正在启动' },
  };

  const InstallUI = {
    begin(kind, opts = {}) {
      const meta = INSTALL_KINDS[kind] || INSTALL_KINDS.version;
      if (State.installScreen && State.installScreen.closeTimer) clearTimeout(State.installScreen.closeTimer);
      const q = opts.queue || null;
      State.installScreen = {
        kind,
        status: 'running',
        title: opts.title || (kind === 'launch' ? '正在启动' : '正在安装'),
        kicker: opts.kicker || meta.kicker,
        sub: q && q.total > 1 ? modQueueSub() : '',
        queueIndex: q ? q.index : 0,
        queueTotal: q ? q.total : 0,
        returnPage: opts.returnPage || ((kind === 'mod' || kind === 'pack') ? 'downloads' : 'home'),
        launchId: opts.launchId || '',
        steps: (opts.steps || meta.steps).slice(),
        step: 0,
        percent: 0,
        stageText: opts.stageText || '准备中',
        message: opts.message || '',
        loaderPhase: false,
        launchStartAt: Date.now(),
        lastUiUpdate: 0,
        closeTimer: null,
        autoClose: opts.autoClose !== false,
      };
      // 后台运行：队列里的多个模组还没全部下载完之前，不弹出下载界面，只保留左下角进度胶囊
      if (State.installBg) {
        State.installDocked = true;
        this.render();
        this.hide();
        return;
      }
      State.installDocked = false;
      const mini = $('#installMini');
      if (mini) { mini.classList.remove('show'); mini.hidden = true; }
      this.render();
      this.open();
    },

    open() {
      const el = $('#installScreen');
      if (!el) return;
      el.classList.add('open');
      el.setAttribute('aria-hidden', 'false');
      const c = $('.content');
      if (c) c.classList.add('install-open');
      document.body.classList.add('install-ui-top');
      this.syncMini();
    },

    hide() {
      const el = $('#installScreen');
      if (!el) return;
      el.classList.remove('open');
      el.setAttribute('aria-hidden', 'true');
      const c = $('.content');
      if (c) c.classList.remove('install-open');
      document.body.classList.remove('install-ui-top');
      this.syncMini();
    },

    close() {
      const el = $('#installScreen');
      if (el) {
        el.classList.remove('open');
        el.setAttribute('aria-hidden', 'true');
      }
      const c = $('.content');
      if (c) c.classList.remove('install-open');
      document.body.classList.remove('install-ui-top');
      if (State.installScreen && State.installScreen.closeTimer) clearTimeout(State.installScreen.closeTimer);
      State.installDocked = false;
      State.installScreen = null;
      const mini = $('#installMini');
      if (mini) { mini.classList.remove('show'); mini.hidden = true; }
    },

    // 完成后下滑收回菜单并回到主界面
    slideBack() {
      const v = State.installScreen;
      if (!v || v.status === 'running') return;
      if (v.closeTimer) { clearTimeout(v.closeTimer); v.closeTimer = null; }
      const target = v.returnPage || 'home';
      try { if (State.page !== target) App.navigate(target); } catch { /* ignore */ }
      this.close();
    },

    progress(p) {
      const v = State.installScreen;
      if (!v || v.status !== 'running') return;
      const rawPct = Math.max(0, Math.min(100, Number(p.percent) || 0));
      const stage = p.stage || '';
      if (v.kind === 'update') {
        v.step = rawPct >= 99 ? 1 : 0;
        v.percent = Math.min(90, rawPct * 0.85);
        v.stageText = rawPct >= 99 ? '校验安装包' : '下载更新包';
      } else if (v.kind === 'launch') {
        v.percent = Math.max(v.percent, rawPct);
        if (p.stageText) v.stageText = p.stageText;
        if (p.step != null) v.step = p.step;
      } else if (v.kind === 'loader') {
        if (stage === 'loader' || stage === 'installer' || stage === 'verify') v.loaderPhase = true;
        if (!v.loaderPhase) {
          v.step = 0;
          v.percent = rawPct * 0.45;
          v.stageText = stageText(stage);
        } else if (stage === 'done') {
          v.step = 1;
          v.percent = Math.max(v.percent, 85);
          v.stageText = '加载器已就绪';
        } else {
          v.step = 1;
          v.percent = Math.max(v.percent, 45 + rawPct * 0.4);
          v.stageText = ({ installer: '运行安装器', verify: '校验依赖库', libraries: '下载加载器依赖' })[stage] || '安装加载器';
        }
      } else if (v.kind === 'pack') {
        v.step = rawPct >= 100 ? 2 : (rawPct >= 78 ? 1 : 0);
        v.percent = rawPct;
        v.stageText = v.step === 2 ? '整合包已就绪' : (v.step === 1 ? '下载整合包文件' : '准备原版与加载器');
      } else if (v.kind === 'mod') {
        v.step = 1;
        v.percent = rawPct;
        v.stageText = p.stage || '下载文件';
      } else if (v.kind === 'upgrade') {
        const idx = stage === 'done' ? v.steps.length
          : stage === 'cleanup' ? 3
            : stage === 'mods' ? 2
              : (stage === 'migrate' || stage === 'saves') ? 1 : 0;
        v.step = Math.max(v.step, Math.min(idx, v.steps.length));
        v.percent = Math.max(v.percent, rawPct);
        v.stageText = stageText(stage);
      } else {
        const idx = (stage === 'meta' || stage === 'start') ? 0
          : (stage === 'client' || stage === 'libraries') ? 1
            : (stage === 'assets' || stage === 'natives') ? 2 : 3;
        v.step = Math.max(v.step, Math.min(idx, v.steps.length - 1));
        v.percent = Math.max(v.percent, rawPct);
        v.stageText = stageText(stage);
      }
      if (p.stageText && v.kind !== 'update') v.stageText = p.stageText;
      if (p.message) v.message = p.message;
      this.update();
    },

    selfUpdateState(st) {
      const v = State.installScreen;
      if (!v || v.kind !== 'update' || v.status !== 'running') return;
      if (st.downloading) {
        const pct = Math.max(0, Math.min(100, Number(st.percent) || 0));
        v.step = pct >= 99 ? 1 : 0;
        v.percent = Math.min(90, pct * 0.85);
        v.stageText = pct >= 99 ? '校验安装包' : '下载更新包';
        this.update();
      } else if (st.applying || st.ready) {
        v.step = 2;
        v.percent = Math.max(v.percent, st.applying ? 96 : 92);
        v.stageText = st.applying ? '正在安装更新，即将自动重启…' : '安装包已就绪，正在安装…';
        this.update();
      }
    },

    launchLog(ev) {
      const v = State.installScreen;
      if (!v || v.kind !== 'launch' || v.status !== 'running') return;
      const now = Date.now();
      if (v.lastUiUpdate && now - v.lastUiUpdate < 160) return;
      v.lastUiUpdate = now;
      if (ev.type === 'java-auto') {
        v.step = 0;
        if (ev.phase === 'start') { v.percent = Math.max(v.percent, 8); v.stageText = `正在准备 Java ${ev.major || ''}`; }
        else if (ev.phase === 'progress') { const p = Number(ev.percent) || 0; v.percent = Math.max(v.percent, 8 + p * 0.3); v.stageText = `下载 Java ${ev.major}`; }
        else { v.percent = Math.max(v.percent, 42); v.stageText = 'Java 环境就绪'; }
      } else if (ev.type === 'spawn') {
        v.step = 2;
        v.percent = Math.max(v.percent, 96);
        v.stageText = '游戏进程已启动';
      } else if (ev.type === 'log') {
        const text = String(ev.text || '');
        const elapsed = (now - (v.launchStartAt || now)) / 1000;
        if (v.step < 1 && elapsed > 1.5) { v.step = 1; v.percent = Math.max(v.percent, 46); }
        if (v.step === 1) v.percent = Math.max(v.percent, Math.min(90, 46 + elapsed * 2.6));
        if (/mixin/i.test(text)) v.stageText = '加载模组 Mixin';
        else if (/lwjgl|opengl|glfw/i.test(text)) v.stageText = '初始化图形引擎';
        else if (/neoforge|fabric|forge|modloading|mod discover/i.test(text)) v.stageText = '加载游戏模组';
      }
      this.update();
    },

    modProgress(p) {
      const v = State.installScreen;
      if (!v || v.status !== 'running') return;
      const pct = p.percent != null
        ? p.percent
        : (p.received && p.total ? Math.round((p.received / p.total) * 100) : 0);
      if (v.kind === 'loader') {
        v.step = 1;
        v.percent = Math.max(v.percent, 85 + Math.min(1, Math.max(0, pct) / 100) * 13);
        v.stageText = '安装 Fabric API';
      } else if (v.kind === 'mod') {
        v.step = 1;
        v.percent = Math.max(0, Math.min(100, pct));
        v.stageText = p.phase === 'dependency' ? '下载必选依赖' : '下载文件';
      } else {
        return;
      }
      this.update();
    },

    done(opts = {}) {
      const v = State.installScreen;
      if (!v) return;
      if (State.installDocked) {
        // 后台运行：队列里还有任务时保持安静（不弹出下载界面），全部结束后由队列统一提示
        const inQueue = State.modQueueRunning;
        const msg = v.kind === 'launch' ? '游戏已启动' : `${v.title.replace(/^正在/, '')}已完成`;
        this.close();
        if (!inQueue) window.Components.toast({ type: 'success', title: msg, text: v.launchId ? '' : '' });
        return;
      }
      v.status = 'success';
      v.percent = 100;
      v.step = v.steps.length;
      v.stageText = opts.stageText || (v.kind === 'launch' ? '游戏已启动' : '安装完成');
      v.message = opts.text || '';
      if (opts.launchId) v.launchId = opts.launchId;
      State.installDocked = false;
      this.render();
      this.open();
      if (v.autoClose) {
        if (v.closeTimer) clearTimeout(v.closeTimer);
        v.closeTimer = setTimeout(() => this.slideBack(), opts.delay || 900);
      }
    },

    fail(err) {
      const v = State.installScreen;
      if (!v) return;
      if (v.closeTimer) { clearTimeout(v.closeTimer); v.closeTimer = null; }
      const canceled = Boolean(err && (err.code === 'CANCELED' || /已取消/.test(String(err.message || ''))));
      if (State.installBg && State.modQueueRunning) {
        // 后台运行的多模组队列：单个失败也不弹出下载界面，等整条队列结束后统一汇总提示
        v.status = 'error';
        v.stageText = canceled ? '已取消' : '下载失败';
        v.message = canceled ? '已取消本次操作。' : window.U.errText(err);
        v.launchId = '';
        this.close();
        return;
      }
      v.status = 'error';
      v.stageText = canceled ? '已取消' : (v.kind === 'launch' ? '启动失败' : v.kind === 'update' ? '更新失败' : '安装失败');
      v.message = canceled ? '已取消本次操作。' : window.U.errText(err);
      v.launchId = '';
      State.installDocked = false;
      this.render();
      this.open();
    },

    render() {
      const el = $('#installScreen');
      const v = State.installScreen;
      if (!el || !v) return;
      const running = v.status === 'running';
      const ok = v.status === 'success';
      el.innerHTML = `
        <div class="is-panel">
          <div class="is-head">
            <div class="is-kicker ${ok ? 'ok' : ''} ${v.status === 'error' ? 'err' : ''}">
              <span class="is-kicker-ico" data-icon="${ok ? 'check' : v.kind === 'launch' ? 'power' : 'download'}" data-icon-size="12"></span>
              <span>${ok ? '已完成' : running ? esc(v.kicker || '正在安装') : '未完成'}</span>
            </div>
            <div class="is-title">${esc(v.title)}</div>
          </div>
          <div class="is-card ${ok ? 'ok' : ''} ${v.status === 'error' ? 'err' : ''}">
            <div class="is-status-row">
              <span class="is-stage" id="isStage">${esc(v.stageText)}</span>
              <span class="is-percent" id="isPercent">${Math.max(0, Math.min(100, Math.round(v.percent || 0)))}%</span>
            </div>
            <div class="is-queue" id="isQueue"${v.sub ? '' : ' hidden'}>${esc(v.sub || '')}</div>
            <div class="is-bar"><span class="is-bar-fill" id="isBarFill" style="width:${Math.max(0, Math.min(100, Math.round(v.percent || 0)))}%"></span></div>
            ${v.status === 'error' ? `<div class="is-msg" id="isMsg">${esc(v.message || '')}</div>` : ''}
            <div class="is-steps" id="isSteps">
              ${v.steps.map((label, i) => `<div class="is-step" data-step="${i}"><span class="is-step-dot">${i + 1}</span><span class="is-step-label">${esc(label)}</span></div>`).join('')}
            </div>
          </div>
          <div class="is-actions">
            ${running ? '<button type="button" class="btn is-dock-btn" data-installui="dock">后台运行</button>' : ''}
            ${running ? `<button type="button" class="btn is-cancel-btn" data-installui="cancel" id="isCancelBtn">${v.kind === 'launch' ? '取消启动' : '取消下载'}</button>` : ''}
            ${!running ? `<button type="button" class="btn is-dock-btn" data-installui="close">${ok ? '完成' : '关闭'}</button>` : ''}
          </div>
        </div>`;
      window.mountIcons(el);
      this.update();
    },

    update() {
      const el = $('#installScreen');
      const v = State.installScreen;
      if (!el || !v) return;
      const pct = Math.max(0, Math.min(100, Math.round(v.percent || 0)));
      const bar = el.querySelector('#isBarFill');
      if (bar) bar.style.width = `${pct}%`;
      const pctEl = el.querySelector('#isPercent');
      if (pctEl) pctEl.textContent = `${pct}%`;
      const stageEl = el.querySelector('#isStage');
      if (stageEl) stageEl.textContent = v.stageText;
      const queueEl = el.querySelector('#isQueue');
      if (queueEl) {
        const subText = v.sub || '';
        queueEl.hidden = !subText;
        queueEl.textContent = subText;
      }
      $$('.is-step', el).forEach((row, i) => {
        const done = v.status === 'success' || i < v.step;
        const state = done ? 'done'
          : (i === v.step && v.status === 'running') ? 'active'
            : (i === v.step && v.status === 'error') ? 'error' : 'todo';
        row.className = `is-step ${state}`;
        const dot = row.querySelector('.is-step-dot');
        if (!dot) return;
        if (done) {
          if (dot.dataset.doneIcon !== '1') {
            dot.innerHTML = icon('check', 11, 2.6);
            dot.dataset.doneIcon = '1';
          }
        } else if (dot.dataset.doneIcon === '1') {
          dot.innerHTML = String(i + 1);
          delete dot.dataset.doneIcon;
        }
      });
      if (State.installDocked) this.syncMini();
    },

    syncMini() {
      const mini = $('#installMini');
      const v = State.installScreen;
      if (!mini) return;
      if (!State.installDocked || !v || v.status !== 'running') {
        mini.classList.remove('show');
        mini.hidden = true;
        return;
      }
      const pct = Math.max(0, Math.min(100, Math.round(v.percent || 0)));
      mini.hidden = false;
      mini.innerHTML = `
        <span class="is-mini-ico" data-icon="${v.kind === 'launch' ? 'power' : 'download'}" data-icon-size="14"></span>
        <span class="is-mini-copy">
          <span class="is-mini-title">${esc(v.title)}</span>
          <span class="is-mini-msg">${esc(v.stageText)}${v.queueTotal > 1 ? ` · ${Math.min(v.queueIndex || 1, v.queueTotal)}/${v.queueTotal}` : ''} · ${pct}%</span>
        </span>
        <span class="is-mini-bar"><span style="width:${pct}%"></span></span>`;
      window.mountIcons(mini);
      mini.classList.add('show');
    },
  };

  App.installUI = InstallUI;

  // ---------------- Install ----------------

  function stageText(stage) {
    return ({
      start: '准备安装', meta: '获取版本信息', client: '下载客户端', libraries: '下载依赖库',
      assets: '下载资源文件', natives: '解压原生库', installer: '运行安装器', verify: '校验文件',
      vanilla: '安装原版', loader: '准备加载器', done: '完成',
      prepare: '准备升级', java: '准备 Java 运行时', target: '安装目标版本', migrate: '迁移数据',
      saves: '处理存档', mods: '升级模组', cleanup: '清理旧版本', reinstall: '重装游戏文件',
    })[stage] || '处理中';
  }

  App.onInstallProgress = function (p) {
    State.install = {
      active: true,
      versionId: p.versionId || State.install.versionId || '',
      loader: p.loader || State.install.loader || '',
      percent: p.percent == null ? State.install.percent : p.percent,
      stage: p.stage || State.install.stage,
      message: p.message || State.install.message,
    };
    InstallUI.progress(p);
    if (State.install.versionId && !State.install.loader) {
      const btn = document.querySelector(`[data-act="install-version"][data-id="${cssEscape(State.install.versionId)}"]`);
      if (btn) {
        btn.disabled = true;
        btn.textContent = `安装中 ${State.install.percent || 0}%`;
      }
    }
  };

  // 自定义实例名称：与主进程 validateInstanceName 保持同一套规则
  function instanceNameError(name, baseId) {
    const n = String(name == null ? '' : name).trim();
    if (!n) return '请输入版本名称';
    if (n.length > 64) return '版本名称不能超过 64 个字符';
    if (/[<>:"/\\|?*\u0000-\u001f]/.test(n)) return '版本名称不能包含 \\ / : * ? " < > | 等字符';
    if (/[. ]$/.test(n)) return '版本名称不能以空格或点号结尾';
    if (n === '.' || n === '..' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(n)) return '这个名称是系统保留名，请换一个';
    const lower = n.toLowerCase();
    if ((State.installed || []).some((v) => v.installed !== false && String(v.id).toLowerCase() === lower)) {
      return `版本“${n}”已存在，请换一个名称`;
    }
    if (n !== baseId && (State.versions || []).some((v) => v.id === n)) return `“${n}”是游戏版本号，请换一个名称`;
    return '';
  }

  App.suggestInstanceName = function (id) {
    const taken = new Set((State.installed || []).filter((v) => v.installed !== false).map((v) => String(v.id).toLowerCase()));
    if (!taken.has(String(id).toLowerCase())) return id;
    for (let i = 2; i < 1000; i += 1) {
      const name = `${id}-${i}`;
      if (!taken.has(name.toLowerCase())) return name;
    }
    return `${id}-${Date.now()}`;
  };

  // 点击「安装」：先给版本命名，再按新名称独立下载一套文件（已安装版本也可以再装多份）
  App.promptInstallVersion = function (id) {
    if (State.install.active) {
      window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装完成。' });
      return;
    }
    const def = App.suggestInstanceName(id);
    let submitting = false;
    window.Components.modal({
      title: `安装 ${id}`,
      body: `<div class="up-form">
        <div class="up-field">
          <span class="up-field-label">版本名称</span>
          <input class="input" id="instNameInput" maxlength="64" value="${window.U.attr(def)}" autocomplete="off" spellcheck="false">
        </div>
        <div class="up-status is-error" id="instNameErr"></div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-inst-cancel>取消</button>
        <button type="button" class="btn btn-primary" data-inst-ok>开始下载</button>
      </div>`,
      onMount(card, close) {
        const input = card.querySelector('#instNameInput');
        const errEl = card.querySelector('#instNameErr');
        const submit = () => {
          const err = instanceNameError(input.value, id);
          if (err) {
            errEl.textContent = err;
            input.focus();
            return;
          }
          if (submitting) return;
          submitting = true;
          close();
          App.installVersion(id, input.value.trim());
        };
        input.addEventListener('input', () => { errEl.textContent = ''; });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); submit(); }
        });
        card.querySelector('[data-inst-cancel]').addEventListener('click', () => close());
        card.querySelector('[data-inst-ok]').addEventListener('click', submit);
        requestAnimationFrame(() => { input.focus(); input.select(); });
      },
    });
  };

  App.installVersion = async function (id, instanceName) {
    if (State.install.active) {
      window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装完成。' });
      return;
    }
    const instName = String(instanceName || '').trim() || id;
    const display = instName === id ? id : `${instName}（${id}）`;
    State.install = { active: true, versionId: id, instanceId: instName, loader: '', percent: 0, stage: 'start', message: '准备安装', modApi: false };
    InstallUI.begin('version', {
      title: `正在安装 ${display}`,
      stageText: '准备安装',
      message: '正在准备安装…',
    });
    try {
      const res = await api.versions.install(id, { name: instName });
      const finalId = (res && res.id) || instName;
      State.install.active = false;
      await App.loadVersions(false);
      if (State.installed.some((v) => v.id === finalId)) await App.selectVersion(finalId);
      if (State.page === 'downloads' && State.downloadTab === 'versions') updateVersionList();
      InstallUI.done({ text: `${finalId} 已就绪，现在可以启动游戏了。`, launchId: finalId });
    } catch (err) {
      State.install.active = false;
      InstallUI.fail(err);
      if (State.page === 'downloads') renderDownloadPanel();
    } finally {
      State.installToast = null;
    }
  };

  App.installLoader = async function (loader) {
    if (State.install.active) {
      window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装完成。' });
      return;
    }
    const base = State.baseVersion;
    const version = State.loaderChoice[loader];
    if (!base) { window.Components.toast({ type: 'info', title: '请选择基准版本', text: '先选择一个原版游戏版本。' }); return; }
    if (!version) { window.Components.toast({ type: 'info', title: '请选择加载器版本', text: '版本列表可能还在加载。' }); return; }
    const loaderName = window.U.loaderName(loader);
    State.install = { active: true, versionId: `${loaderName} ${version}`, loader, percent: 0, stage: 'loader', message: '准备安装', modApi: false };
    InstallUI.begin('loader', {
      title: `正在安装 ${loaderName} ${version}`,
      stageText: '准备安装',
      message: `基准版本 ${base} · 加载器版本 ${version}`,
    });
    try {
      const result = await api.loaders.install({ gameVersion: base, loader, loaderVersion: version });
      await App.loadVersions(false);
      await App.selectVersion(result.id);
      let doneText = `已自动选择 ${loaderName} 版本。`;
      if (loader === 'fabric' && State.fabricApiAuto !== false) {
        State.install.modApi = true;
        InstallUI.modProgress({ title: 'Fabric API', phase: 'fetch', percent: 0 });
        try {
          const r = await api.modrinth.install({ projectId: 'P7dR8mSH', versionId: '', gameVersion: base, loader: 'fabric', withDependencies: false });
          const file = r && r.main && r.main.filename;
          doneText = `已自动选择该版本，并装好 Fabric API${file ? `（${file}）` : ''}。`;
        } catch (err) {
          doneText = '已自动选择该版本；Fabric API 暂无匹配版本，可稍后在模组页手动安装。';
        }
      }
      InstallUI.done({ text: doneText, launchId: result.id });
      if (State.page === 'downloads') renderDownloadPanel();
    } catch (err) {
      InstallUI.fail(err);
    } finally {
      State.install.active = false;
      State.install.modApi = false;
      State.installToast = null;
    }
  };

  // 拖入侧边栏的整合包 / 模组自动安装（多文件逐个处理，最后汇总并选中最后一个可用实例）
  App.importDroppedPaths = async function (paths) {
    const list = Array.from(new Set((paths || []).filter(Boolean)));
    if (!list.length) return false;
    if (State.install.active) {
      window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装或导入完成。' });
      return false;
    }
    const shortName = (p) => String(p).split(/[\\/]/).pop();
    const title = list.length === 1 ? `正在安装 ${shortName(list[0])}` : `正在安装拖入的 ${list.length} 个文件`;
    State.install = { active: true, versionId: '拖入文件', loader: 'pack', percent: 0, stage: 'pack', message: '读取文件', modApi: false };
    InstallUI.begin('pack', {
      title,
      sub: '',
      steps: ['识别格式与兼容版本', '下载整合包文件与配置', '完成'],
      stageText: '准备安装',
      message: '正在解析拖入的文件…',
    });
    try {
      const res = await api.versions.importDropped(list);
      await App.loadVersions(true);
      if (res && res.versionId && (State.installed || []).some((v) => v.id === res.versionId)) {
        await App.selectVersion(res.versionId);
      }
      const results = (res && res.results) || [];
      const okItems = results.filter((r) => r.ok);
      const failItems = results.filter((r) => !r.ok);
      const loaderText = (r) => (r.loader && r.loader !== 'vanilla' ? `${window.U.loaderName(r.loader)}${r.loaderVersion ? ' ' + r.loaderVersion : ''}` : '原版');
      const describe = (r) => {
        if (r.kind === 'pack') {
          return `整合包「${r.name}」已安装到 ${r.versionId}（${r.gameVersion} · ${loaderText(r)}，模组/文件 ${r.files || 0} 个${r.overrides ? `、配置 ${r.overrides} 个` : ''}${r.skipped ? `、跳过 ${r.skipped} 个` : ''}）`;
        }
        return `模组 ${r.fileName} 已安装到兼容版本 ${r.versionId}（Minecraft ${r.gameVersion}${r.downloadVersion ? '，已自动下载该版本与加载器' : ''}）${r.note || ''}`;
      };
      if (!okItems.length) {
        throw new Error(failItems.map((r) => `${r.fileName || ''}：${r.error}`).join('\n') || '导入失败');
      }
      if (!failItems.length) {
        const text = okItems.length === 1 ? describe(okItems[0]) : `${okItems.map(describe).join('；')}`;
        InstallUI.done({ text, launchId: (res && res.versionId) || okItems[okItems.length - 1].versionId || '' });
      } else {
        InstallUI.done({
          text: `成功 ${okItems.length} 个（${okItems.map((r) => r.versionId).join('、')}）；失败 ${failItems.length} 个：${failItems.map((r) => `${r.fileName}：${r.error}`).join('；')}`,
          launchId: (res && res.versionId) || okItems[okItems.length - 1].versionId || '',
        });
      }
      renderPage();
      return true;
    } catch (err) {
      InstallUI.fail(err);
      return false;
    } finally {
      State.install = { active: false, versionId: '', loader: '', percent: 0, stage: '', message: '', modApi: false };
      State.installToast = null;
      State.modToast = null;
    }
  };

  async function ensureLoaderVersions() {
    const base = State.baseVersion;
    if (!base) return;
    const pending = window.Pages.LOADERS.filter((l) => {
      const key = l.key;
      if (State.loaderLoading[key]) return false;
      if (Array.isArray(State.loaderVersions[key]) && State.loaderVersions[key].length) return false;
      State.loaderLoading[key] = true;
      State.loaderError[key] = '';
      return true;
    });
    if (!pending.length) return;
    renderDownloadPanel();
    await Promise.allSettled(pending.map(async (l) => {
      const key = l.key;
      try {
        const data = await api.loaders.versions(base, key);
        if (State.baseVersion !== base) return;
        State.loaderVersions[key] = data || [];
        State.loaderError[key] = '';
        if (!State.loaderChoice[key] && data && data.length) {
          const stable = data.find((v) => v.stable);
          State.loaderChoice[key] = (stable || data[0]).version;
        }
      } catch (err) {
        if (State.baseVersion === base) {
          State.loaderVersions[key] = [];
          State.loaderError[key] = window.U.errText(err);
        }
      } finally {
        State.loaderLoading[key] = false;
      }
    }));
    if (State.page === 'downloads' && State.downloadTab === 'loaders') renderDownloadPanel();
  }

  // ---------------- Mods ----------------

  function syncModFilters() {
    const q = $('#modSearchInput');
    const gv = $('#modGameVersionSelect');
    const ml = $('#modLoaderSelect');
    const so = $('#modSortSelect');
    if (q) State.modFilters.query = q.value;
    if (gv) State.modFilters.gameVersion = gv.value;
    if (ml) State.modFilters.loader = ml.value;
    if (so) State.modFilters.sort = so.value;
  }

  function renderModResults() {
    const el = $('#modResults');
    if (!el) return;
    el.innerHTML = window.Pages.modResults(App);
    window.mountIcons(el);
  }

  function activeModState() {
    if (State.modProvider === 'horizon') return State.hzMods;
    return State.modProvider === 'curseforge' ? State.cfMods : State.mods;
  }

  function cfConfigured() {
    const cfg = State.settings || {};
    return Boolean(String(cfg.curseforgeApiKey || '').trim() || String(cfg.curseforgeApiBase || '').trim());
  }

  App.searchMods = async function (reset = true, targetPage) {
    const provider = State.modProvider || 'modrinth';
    const isCf = provider === 'curseforge';
    const isHz = provider === 'horizon';
    if (isCf && !cfConfigured()) return;
    const m = activeModState();
    if (m.loading) return;
    const limit = 20;
    let page = 1;
    let jump = false;
    if (typeof targetPage === 'number' && Number.isFinite(targetPage)) {
      const totalPages = Math.max(1, Math.ceil((m.total || 0) / limit));
      page = Math.min(Math.max(1, Math.floor(targetPage)), totalPages);
      if (page === (m.page || 1) && m.items.length && !m.error) return;
      jump = true;
    }
    m.loading = true;
    m.error = '';
    m.page = page;
    m.limit = limit;
    m.offset = (page - 1) * limit;
    m.items = [];
    renderModResults();
    try {
      const opts = {
        query: State.modFilters.query,
        gameVersion: State.modFilters.gameVersion,
        loader: State.modFilters.loader,
        projectType: State.modProjectType || 'mod',
        offset: m.offset,
        limit,
        sort: State.modFilters.sort,
      };
      const data = isHz
        ? await api.horizon.search({ query: State.modFilters.query, kind: State.modProjectType || 'mod', offset: m.offset, limit, sort: State.modFilters.sort || 'default' })
        : (isCf ? await api.curseforge.search(opts) : await api.modrinth.search(opts));
      m.items = data.hits || [];
      m.total = data.total || 0;
      m.page = page;
      m.offset = (page - 1) * limit;
    } catch (err) {
      m.error = window.U.errText(err);
    } finally {
      m.loading = false;
      if (State.page === 'downloads' && State.downloadTab === 'mods') {
        renderModResults();
        if (jump) {
          const box = $('#modResults');
          if (box && box.scrollIntoView) box.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
      }
    }
  };

  App.goModPage = function (page) {
    return App.searchMods(false, Number(page));
  };

  async function refreshHorizonTargets() {
    try {
      const list = await api.horizon.targets();
      State.hzTargets = Array.isArray(list) ? list : [];
    } catch { State.hzTargets = []; }
    if (!State.hzTarget || !State.hzTargets.some((t) => t.versionId === State.hzTarget)) {
      const pref = State.hzTargets.find((t) => t.versionId === State.selectedVersion) || State.hzTargets[0];
      State.hzTarget = pref ? pref.versionId : '';
    }
  }

  async function ensureHorizonInit() {
    await refreshHorizonTargets();
    if (State.page === 'downloads' && State.downloadTab === 'mods' && State.modProvider === 'horizon') renderDownloadPanel();
    const ms = State.hzMods;
    if (!ms.items.length && !ms.loading && !ms.error) App.searchMods(true);
  }

  function ensureModInit() {
    if (State.modProvider === 'horizon') { ensureHorizonInit(); return; }
    if (!State.modGameVersionManual && defaultGameVersion()) State.modFilters.gameVersion = defaultGameVersion();
    if (!State.modLoaderManual) State.modFilters.loader = defaultLoader();
    const ms = activeModState();
    if (!ms.items.length && !ms.loading && !ms.error && (State.modProvider !== 'curseforge' || (cfConfigured() && !State.cfEditing))) {
      App.searchMods(true);
    }
    api.modrinth.installed().then((list) => {
      State.installedMods = list || [];
    }).catch(() => {});
  }

  async function refreshInstalledMods() {
    try {
      State.installedMods = await api.modrinth.installed();
    } catch { /* ignore */ }
  }

  // 数据包安装前让用户选择目标存档；返回 '' 表示放到实例 datapacks/，null 表示取消
  function pickDatapackWorld() {
    return (async () => {
      let worlds = [];
      try {
        const data = await api.worlds.list();
        worlds = (data && data.worlds) || [];
      } catch { /* ignore */ }
      const preferred = worlds.filter((w) => w.versionId === State.selectedVersion);
      const list = (preferred.length ? preferred : worlds).slice(0, 12);
      if (!list.length) return '';

      return new Promise((resolve) => {
        let settled = false;
        const finish = (val, close) => {
          if (settled) return;
          settled = true;
          resolve(val);
          if (close) close();
        };
        const modal = window.Components.modal({
          title: '选择数据包目标存档',
          sub: '数据包会放入该存档的 datapacks 文件夹，进入世界后执行 /reload 即可生效。',
          width: 'wide',
          body: `<div class="mod-version-list" style="max-height:300px;overflow:auto">
              ${list.map((w) => `<div class="mod-version-row">
                <div class="mod-version-main">
                  <div class="mod-version-name">${esc(w.name)}</div>
                  <div class="mod-version-meta">${esc(w.versionLabel || w.versionId || '')} · ${esc(w.path)}</div>
                </div>
                <button class="btn btn-soft btn-sm" data-dp-world="${window.U.attr(w.path)}">选此存档</button>
              </div>`).join('')}
            </div>
            <div class="modal-actions" style="margin-top:14px">
              <button class="btn btn-ghost" data-dp-cancel>取消</button>
              <button class="btn btn-primary" data-dp-shared>仅保存到实例 datapacks 目录</button>
            </div>`,
          onMount(card, close) {
            card.querySelectorAll('[data-dp-world]').forEach((b) => {
              b.addEventListener('click', () => finish(b.dataset.dpWorld || '', close));
            });
            card.querySelector('[data-dp-shared]').addEventListener('click', () => finish('', close));
            card.querySelector('[data-dp-cancel]').addEventListener('click', () => finish(null, close));
          },
          onClose() { if (!settled) { settled = true; resolve(null); } },
        });
      });
    })();
  }

  // 运行时 / 账号状态单独并行读取：不被较慢的版本列表请求阻塞，避免列表加载中或失败时误显示「未登录」
  App.refreshRustStatus = function () {
    const st = State.hzRust;
    if (!st) return Promise.resolve();
    const repaint = () => { if (State.page === 'downloads' && State.downloadTab === 'rust') renderDownloadPanel(); };
    st.runtimeChecking = true;
    st.accountChecking = true;
    repaint();
    const pr = (api.horizon && api.horizon.runtime ? api.horizon.runtime() : Promise.resolve({ ready: false }))
      .then((r) => { st.runtime = r || {}; })
      .catch(() => { st.runtime = { ready: false, error: true }; })
      .then(() => { st.runtimeChecking = false; repaint(); });
    const pa = (api.horizon && api.horizon.account ? api.horizon.account() : Promise.resolve({ signedIn: false, name: '' }))
      .then((a) => { st.account = (a && typeof a === 'object') ? a : { signedIn: false, name: '' }; })
      .catch((err) => { st.account = { error: String((err && err.message) || err || '账号状态读取失败') }; })
      .then(() => { st.accountChecking = false; repaint(); });
    return Promise.all([pr, pa]);
  };

  App.loadRustPanel = async function (force = false) {
    const st = State.hzRust;
    if (!st) return;
    const statusPromise = App.refreshRustStatus();
    if (st.loading) return;
    if (!force && Array.isArray(st.list) && st.list.length) { await statusPromise; return; }
    st.loading = true;
    st.error = '';
    if (State.page === 'downloads' && State.downloadTab === 'rust') renderDownloadPanel();
    try {
      const list = await api.loaders.versions('26.4.1', 'horizon');
      st.list = Array.isArray(list) ? list : [];
      st.error = '';
    } catch (err) {
      st.error = window.U.errText ? window.U.errText(err) : String((err && err.message) || err);
    } finally {
      st.loading = false;
      if (State.page === 'downloads' && State.downloadTab === 'rust') renderDownloadPanel();
    }
    try { await refreshHorizonTargets(); } catch { /* ignore */ }
    if (State.page === 'downloads' && State.downloadTab === 'rust') renderDownloadPanel();
  };

  App.installRust = async function (date) {
    const day = String(date || '').trim();
    if (!day) return;
    if (State.install.active) {
      window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装完成。' });
      return;
    }
    State.install = { active: true, versionId: `Horizon-26.4.1`, loader: 'horizon', percent: 0, stage: 'runtime', message: '准备安装', modApi: false };
    InstallUI.begin('loader', {
      title: `正在安装 Horizon ${day}`,
      kicker: '正在安装',
      stageText: '准备 Horizon 运行时',
      message: '首次安装会先下载官方 Horizon 运行时（约 30MB），随后下载 Horizon 客户端构建（约 100MB）并创建独立实例。',
      returnPage: 'downloads',
    });
    try {
      const result = await api.loaders.install({ gameVersion: '26.4.1', loader: 'horizon', loaderVersion: day });
      await App.loadVersions(false);
      try { await App.selectVersion(result.id); } catch { /* ignore */ }
      State.hzRust.list = [];
      State.hzMods = { items: [], total: 0, offset: 0, page: 1, limit: 20, loading: false, error: '' };
      await App.loadRustPanel(true);
      InstallUI.done({ text: `已安装 ${result.id}，并已自动选择该版本，可在「版本选择」里启动；模组与光影请到「模组 → Horizon（RUST MC）」下载。` });
    } catch (err) {
      InstallUI.fail(err);
    } finally {
      State.install.active = false;
      State.install.modApi = false;
      State.installToast = null;
      if (State.page === 'downloads' && State.downloadTab === 'rust') renderDownloadPanel();
    }
  };

  // 安装原生模组前的红字警告（Horizon 官方固定流程：native 模组是非沙箱代码，需确认）
  App.showNativeModWarning = function (title) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v, close) => { if (done) return; done = true; resolve(v); if (close) close(); };
      window.Components.modal({
        title: '安装原生模组',
        sub: title || '',
        body: `<div style="padding:12px 14px;border-radius:10px;background:rgba(190,83,76,.12);color:#a4443e;font-size:11.5px;line-height:1.8">
            <b>警告：原生模组（native 模组）是非沙箱代码。</b><br>
            安装并编译后，它会以你的权限在这台电脑上运行，可能读写文件、访问网络。请确认你信任该模组的来源与作者。
          </div>
          <div class="status-line" style="margin-top:10px">这是 Horizon 官方固定流程：确认后才会下载、安装并编译原生模组。</div>
          <div class="modal-actions">
            <button class="btn btn-ghost" data-nw="cancel">取消</button>
            <button class="btn btn-danger" data-nw="ok">我已了解，继续安装</button>
          </div>`,
        onMount(card, close) {
          card.querySelector('[data-nw="cancel"]').addEventListener('click', () => finish(false, close));
          card.querySelector('[data-nw="ok"]').addEventListener('click', () => finish(true, close));
        },
        onClose() { if (!done) { done = true; resolve(false); } },
      });
    });
  };

  // 启动前发现实例模组文件夹里有没安装（未启用）的模组：弹窗列出并询问是否安装
  App.askPendingMods = function (mods) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v, close) => { if (done) return; done = true; resolve(v); if (close) close(); };
      const list = Array.isArray(mods) ? mods : [];
      const hasNative = list.some((m) => m.native);
      const rows = list.map((m) => `<div class="mod-version-row">
        <div class="mod-version-main">
          <div class="mod-version-name">${esc(m.name || m.id)} <span class="badge badge-old">${esc(m.version || '')}</span>${m.native ? ' <span class="badge" style="color:#a4443e;background:rgba(190,83,76,.12)">原生模组</span>' : ' <span class="badge badge-release">内容模组</span>'}</div>
          <div class="mod-version-meta">${esc(m.file || '')}</div>
        </div>
      </div>`).join('');
      window.Components.modal({
        title: '发现还没安装的模组',
        sub: `在实例的模组文件夹里找到 ${list.length} 个还没安装（未启用）的模组`,
        width: 'wide',
        body: `<div class="status-line" style="margin-bottom:10px">这些模组已经在文件夹里，但还没有被安装启用。要不要现在安装它们？</div>
          <div class="mod-version-list" style="max-height:260px;overflow:auto">${rows}</div>
          ${hasNative ? `<div style="margin-top:12px;padding:10px 14px;border-radius:10px;background:rgba(190,83,76,.12);color:#a4443e;font-size:11px;line-height:1.8"><b>注意：</b>其中包含原生模组（native 模组）。原生模组是非沙箱代码，会以你的权限在本机编译并运行，请确认来源可信后再安装。</div>` : ''}
          <div class="modal-actions" style="margin-top:14px">
            <button class="btn btn-ghost" data-pm="cancel">取消启动</button>
            <button class="btn btn-ghost" data-pm="skip">暂不安装，直接启动</button>
            <button class="btn btn-danger" data-pm="install">安装并启动</button>
          </div>`,
        onMount(card, close) {
          card.querySelector('[data-pm="cancel"]').addEventListener('click', () => finish('cancel', close));
          card.querySelector('[data-pm="skip"]').addEventListener('click', () => finish('skip', close));
          card.querySelector('[data-pm="install"]').addEventListener('click', () => finish('install', close));
        },
        onClose() { if (!done) { done = true; resolve('cancel'); } },
      });
    });
  };

  App.installHorizonMod = async function (projectId, title, opts = {}) {
    if (State.install.active) {
      window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装完成。' });
      return false;
    }
    const projectType = opts.projectType || State.modProjectType || 'mod';
    const typeLabels = { mod: '模组', modpack: '整合包', resourcepack: '资源包', shader: '光影', datapack: '数据包' };
    const typeLabel = typeLabels[projectType] || '模组';
    let horizonKind = opts.kind || '';
    if (!horizonKind) {
      try { const proj = await api.horizon.project(projectId); horizonKind = (proj && proj.horizonKind) || ''; } catch { /* ignore */ }
    }
    if (horizonKind === 'native-mod') {
      const ok = await App.showNativeModWarning(title);
      if (!ok) return false;
    }
    if (!State.hzTargets.length) await refreshHorizonTargets();
    const target = State.hzTarget || (State.hzTargets[0] && State.hzTargets[0].versionId) || '';
    if (!target) {
      window.Components.toast({ type: 'error', title: '还没有 Horizon 版本', text: '请先到「下载 → Horizon」里安装一个 Horizon 版本。' });
      return false;
    }
    State.install = { active: true, versionId: title, loader: '', percent: 0, stage: 'mod', message: '向 Horizon 官方目录请求下载', modApi: false };
    InstallUI.begin('mod', {
      title: `正在安装 ${title}`,
      sub: `Horizon（RUST MC）· ${typeLabel} · ${target}`,
      stageText: '向 Horizon 官方目录请求下载',
      message: '正在向 Horizon 官方目录请求下载并校验 SHA-256…',
      queue: opts._queue || null,
    });
    try {
      const result = await api.horizon.install({ projectId, versionId: target, projectType });
      const items = Array.isArray(result.items) ? result.items : [];
      const first = items[0] || {};
      const file = first.file || title;
      const enabledNotes = (result.enabled || []).map((e) => `${e.kind === 'shader' ? '光影' : '资源包'}已自动启用${e.ok ? '' : '（自动启用失败，可在 Horizon 启动器里手动开启）'}`);
      const depCount = items.filter((i) => i.dependency).length;
      const buildNote = result && result.native && result.built === false ? `；但原生模组编译失败：${result.buildNote || '请稍后重试'}` : '';
      InstallUI.done({ text: `${file}${depCount ? ` + ${depCount} 个依赖` : ''} 已安装到 ${target}${enabledNotes.length ? `，${enabledNotes.join('、')}` : ''}${buildNote}。` });
      if (buildNote) window.Components.toast({ type: 'error', title: '原生模组编译失败', text: result.buildNote || '请稍后在模组页重试' });
      return true;
    } catch (err) {
      if (State.modBatch && !(err && (err.code === 'CANCELED' || /已取消/.test(String(err.message || ''))))) {
        State.modBatch.failNotes.push(window.U.errText(err));
      }
      InstallUI.fail(err);
      return false;
    } finally {
      State.install.active = false;
      State.installToast = null;
      State.modToast = null;
    }
  };

  App.installModNow = async function (task, pos) {
    const { provider, projectId, title, versionId, opts } = task;
    if (provider === 'horizon') return App.installHorizonMod(projectId, title, { ...opts, _queue: pos });
    const isCf = provider === 'curseforge';
    const projectType = isCf ? 'mod' : (opts.projectType || State.modProjectType || 'mod');
    let worldDir = '';
    if (projectType === 'datapack') {
      worldDir = await pickDatapackWorld();
      if (worldDir === null) return false;
    }
    const typeLabels = { mod: '模组', modpack: '整合包', resourcepack: '资源包 / 材质包', shader: '光影', datapack: '数据包' };
    const typeLabel = typeLabels[projectType] || '模组';
    State.install = { active: true, versionId: title, loader: '', percent: 0, stage: 'mod', message: '获取下载地址', modApi: false };
    InstallUI.begin('mod', {
      title: `正在安装 ${title}`,
      sub: `${isCf ? 'CurseForge' : 'Modrinth'} · ${typeLabel} · ${State.modFilters.gameVersion}`,
      stageText: '获取下载地址',
      message: '正在获取下载地址…',
      queue: pos || null,
    });
    try {
      const withDependencies = opts.withDependencies !== undefined
        ? Boolean(opts.withDependencies)
        : Boolean(State.settings.installDependencies);
      const payload = {
        projectId,
        versionId,
        gameVersion: State.modFilters.gameVersion,
        loader: State.modFilters.loader,
        withDependencies,
        projectType,
        worldDir,
        selectedVersion: State.selectedVersion || '',
      };
      const result = isCf ? await api.curseforge.install(payload) : await api.modrinth.install(payload);
      if (result.kind === 'modpack' && result.modpack) {
        const mp = result.modpack;
        await App.loadVersions(true);
        if (mp.versionId) {
          try { await App.selectVersion(mp.versionId); } catch { /* ignore */ }
        }
        const summary = `${mp.versionId || mp.gameVersion || mp.name} · ${mp.files || 0} 个文件${mp.skipped ? ` · 跳过 ${mp.skipped} 个` : ''}`;
        InstallUI.done({ text: `整合包「${mp.name || title}」安装完成：${summary}`, launchId: mp.versionId || '' });
      } else if (projectType !== 'mod') {
        const folderHints = {
          resourcepack: '资源包目录 resourcepacks',
          shader: '光影目录 shaderpacks（需游戏已装 Iris / OptiFine 后启用）',
          datapack: worldDir ? '所选存档的 datapacks 目录（进世界输入 /reload 生效）' : '实例 datapacks 目录（请放入具体存档的 datapacks 文件夹后使用）',
        };
        InstallUI.done({ text: `${result.main.filename} 已保存到${folderHints[projectType] || ''}：${result.destDir || ''}` });
      } else {
        const deps = result.dependencies ? result.dependencies.length : 0;
        await refreshInstalledMods();
        InstallUI.done({ text: `${result.main.filename}${deps ? ` + ${deps} 个必选依赖` : ''} 已保存到 mods 文件夹（版本 ${State.selectedVersion || State.modFilters.gameVersion}）。` });
      }
      return true;
    } catch (err) {
      if (State.modBatch && !(err && (err.code === 'CANCELED' || /已取消/.test(String(err.message || ''))))) {
        State.modBatch.failNotes.push(window.U.errText(err));
      }
      InstallUI.fail(err);
      return false;
    } finally {
      State.install.active = false;
      State.installToast = null;
      State.modToast = null;
    }
  };

  // ---------------- 模组下载队列 ----------------
  // 连续点多个「安装」时任务进入队列依次下载；选择「后台运行」后，整条队列下载完之前不再弹出下载界面。

  function modQueueSub() {
    const b = State.modBatch;
    if (!b || b.total <= 1) return '';
    const cur = Math.min(b.total, b.done + 1);
    const restNames = State.installQueue.slice(0, 3).map((t) => t.title || t.projectId).join('、');
    const more = State.installQueue.length > 3 ? ` 等 ${State.installQueue.length} 个` : '';
    return `下载队列：第 ${cur}/${b.total} 个${State.installBg ? '（后台运行）' : ''}${restNames ? ` · 等待：${restNames}${more}` : ''}`;
  }

  App.installMod = function (projectId, title, versionId = null, opts = {}) {
    if (State.install.active && !State.modQueueRunning) {
      window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装完成。' });
      return Promise.resolve(false);
    }
    const provider = State.modProvider || 'modrinth';
    const key = `${provider}:${projectId}:${versionId || ''}`;
    if (State.modQueueRunning && State.installQueue.some((t) => t.key === key)) {
      window.Components.toast({ type: 'info', title: '已在下载队列中', text: title || projectId });
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const task = { key, provider, projectId, versionId, title: title || projectId, opts: { ...opts }, resolve };
      State.installQueue.push(task);
      if (State.modBatch) State.modBatch.total += 1;
      if (State.modQueueRunning) {
        window.Components.toast({
          type: 'info',
          title: '已加入下载队列',
          text: `${task.title} · 队列第 ${State.modBatch ? State.modBatch.total : State.installQueue.length} 个${State.installBg ? '（后台运行，全部完成后统一提示）' : ''}`,
        });
        if (State.installScreen && State.installScreen.kind === 'mod') {
          State.installScreen.sub = modQueueSub();
          InstallUI.update();
        }
        return;
      }
      App.pumpModQueue();
    });
  };

  App.pumpModQueue = async function () {
    if (State.modQueueRunning) return;
    State.modQueueRunning = true;
    const batch = { total: State.installQueue.length, done: 0, ok: 0, titles: [], failed: [], failNotes: [] };
    State.modBatch = batch;
    State.modQueueCanceled = false;
    try {
      while (State.installQueue.length) {
        const task = State.installQueue.shift();
        let ok = false;
        try {
          ok = await App.installModNow(task, { index: batch.done + 1, total: batch.total });
        } catch (err) {
          ok = false;
        }
        batch.done += 1;
        if (ok) {
          batch.ok += 1;
          batch.titles.push(task.title);
        } else if (!State.modQueueCanceled) {
          batch.failed.push(task.title);
        }
        try { task.resolve(Boolean(ok)); } catch { /* ignore */ }
        if (State.modQueueCanceled) {
          const rest = State.installQueue.splice(0);
          for (const t of rest) { try { t.resolve(false); } catch { /* ignore */ } }
          break;
        }
      }
    } finally {
      const bg = State.installBg;
      const canceled = State.modQueueCanceled;
      State.modQueueRunning = false;
      State.installQueue = [];
      State.modBatch = null;
      State.modQueueCanceled = false;
      State.installBg = false;
      if (canceled) {
        window.Components.toast({ type: 'info', title: '已取消下载', text: batch.done > 1 ? `已完成 ${batch.ok} 个，其余已取消。` : '已取消本次下载。' });
      } else if (batch.total > 1 || bg) {
        if (batch.failed.length) {
          const detail = batch.failNotes.length ? `：${batch.failNotes[0]}` : '';
          window.Components.toast({ type: 'error', title: '队列下载结束（部分失败）', text: `成功 ${batch.ok} 个，失败 ${batch.failed.length} 个（${batch.failed.slice(0, 3).join('、')}）${detail}` });
        } else if (batch.ok > 0) {
          window.Components.toast({ type: 'success', title: bg ? '后台下载完成' : '队列下载完成', text: `共 ${batch.ok} 个：${batch.titles.slice(0, 4).join('、')}${batch.titles.length > 4 ? ` 等 ${batch.titles.length} 个` : ''}` });
        }
      }
    }
  };

  App.onModProgress = function (p) {
    const v = State.installScreen;
    if (v && v.status === 'running' && (v.kind === 'mod' || (v.kind === 'loader' && State.install.modApi))) {
      InstallUI.modProgress(p);
    }
  };

  // ---------------- Bedrock / Worlds ----------------

  App.downloadBedrockInstaller = async function downloadBedrockInstaller() {
    if (State.bedrockDownloading) {
      window.Components.toast({ type: 'info', title: '正在下载', text: '请等待基岩版安装程序下载完成。' });
      return;
    }
    State.bedrockDownloading = true;
    const t = window.Components.progressToast('正在下载基岩版安装程序', '从 Mojang 官方获取 MinecraftInstaller.exe…');
    State.bedrockToast = t;
    try {
      const r = await api.bedrock.download();
      t.update({ type: 'success', title: '下载完成', text: 'MinecraftInstaller.exe 已保存', percent: 100 });
      setTimeout(() => t.close(), 2600);
      window.Components.toast({ type: 'success', title: '基岩版安装程序就绪', text: r.path || '已保存到 downloads 目录' });
    } catch (err) {
      t.update({ type: 'error', title: '下载失败', text: window.U.errText(err) });
      setTimeout(() => t.close(), 5200);
      showError(err, '下载基岩版安装程序失败');
    } finally {
      State.bedrockDownloading = false;
      State.bedrockToast = null;
    }
  };

  async function loadBedrock(force = false) {
    if (State.bedrock && !force) return;
    try {
      State.bedrock = await api.bedrock.detect();
    } catch (err) {
      State.bedrock = { platform: 'unknown', installed: false, editions: [], error: window.U.errText(err) };
    }
    const quick = document.querySelector('.quick-card[data-page="downloads"][data-tab="bedrock"] .quick-sub');
    if (quick) quick.textContent = State.bedrock && State.bedrock.installed ? `已检测到 ${State.bedrock.version || '基岩版'}` : '检测本机基岩版';
    if (State.page === 'downloads' && State.downloadTab === 'bedrock') {
      renderDownloadPanel();
      if (!State.bedrockVersions && !State.bedrockVersionsLoading) loadBedrockVersions();
    }
  }

  // ---------------- 基岩版历史版本（MCAPPX 数据源 + Xbox CDN 镜像节点） ----------------

  App.bedrockVersionList = function () {
    const data = State.bedrockVersions;
    const list = (data && Array.isArray(data.versions)) ? data.versions : [];
    const q = String(State.bedrockVersionQuery || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter((v) => String(v.version).toLowerCase().includes(q) || String(v.packageId || '').toLowerCase().includes(q));
  };

  App.bedrockSelectedVersion = function () {
    const list = App.bedrockVersionList();
    if (!list.length) return null;
    const pick = list.find((v) => v.version === State.bedrockVersionPick) || list[0];
    if (pick.version !== State.bedrockVersionPick) State.bedrockVersionPick = pick.version;
    return pick;
  };

  App.bedrockArchList = function (item) {
    const vars = (item && Array.isArray(item.variations)) ? item.variations : [];
    const order = { x64: 0, x86: 1, arm64: 2, arm: 3 };
    return vars.slice().sort((a, b) => (order[a.arch] == null ? 9 : order[a.arch]) - (order[b.arch] == null ? 9 : order[b.arch]));
  };

  function syncEnhancedSelect(sel) {
    if (!sel) return;
    const wrap = sel.closest && sel.closest('.cselect');
    if (wrap && typeof wrap._syncSelect === 'function') wrap._syncSelect();
  }

  function refreshBedrockVersionPickers() {
    const sel = $('#bedrockVersionSelect');
    if (sel) {
      const list = App.bedrockVersionList();
      sel.innerHTML = window.Pages.bedrockVersionOptions(App, list);
      sel.value = State.bedrockVersionPick || (list[0] && list[0].version) || '';
      State.bedrockVersionPick = sel.value;
      syncEnhancedSelect(sel);
    }
    refreshBedrockArchPicker();
  }

  function refreshBedrockArchPicker() {
    const archSel = $('#bedrockArchSelect');
    if (!archSel) return;
    const item = App.bedrockSelectedVersion();
    const archs = App.bedrockArchList(item);
    const keep = archs.some((v) => v.arch === State.bedrockVersionArch) ? State.bedrockVersionArch : ((archs.find((v) => v.arch === 'x64') || archs[0] || {}).arch || '');
    State.bedrockVersionArch = keep;
    archSel.innerHTML = window.Pages.bedrockArchOptions(archs, keep);
    archSel.value = keep;
    archSel.disabled = archs.length <= 1;
    syncEnhancedSelect(archSel);
  }

  async function loadBedrockVersions(force = false) {
    if (State.bedrockVersionsLoading) return;
    State.bedrockVersionsLoading = true;
    State.bedrockVersionsError = '';
    if (State.page === 'downloads' && State.downloadTab === 'bedrock') renderDownloadPanel();
    try {
      const data = await api.bedrock.versions({ force });
      State.bedrockVersions = data || { versions: [], mirrors: [] };
      const list = App.bedrockVersionList();
      if (!State.bedrockVersionPick || !list.some((v) => v.version === State.bedrockVersionPick)) {
        State.bedrockVersionPick = (list[0] && list[0].version) || '';
      }
    } catch (err) {
      State.bedrockVersionsError = window.U.errText(err);
    } finally {
      State.bedrockVersionsLoading = false;
      if (State.page === 'downloads' && State.downloadTab === 'bedrock') renderDownloadPanel();
    }
  }

  function bindBedrockVersionControls() {
    const search = $('#bedrockVersionSearch');
    if (search) {
      search.addEventListener('input', window.U.debounce(() => {
        State.bedrockVersionQuery = search.value;
        State.bedrockVersionPick = '';
        refreshBedrockVersionPickers();
      }, 120));
    }
    const sel = $('#bedrockVersionSelect');
    if (sel) {
      sel.addEventListener('change', () => {
        State.bedrockVersionPick = sel.value;
        State.bedrockVersionArch = '';
        refreshBedrockArchPicker();
      });
    }
    const archSel = $('#bedrockArchSelect');
    if (archSel) archSel.addEventListener('change', () => { State.bedrockVersionArch = archSel.value; });
    const mirrorSel = $('#bedrockMirrorSelect');
    if (mirrorSel) mirrorSel.addEventListener('change', () => { State.bedrockMirror = mirrorSel.value; });
  }

  App.downloadBedrockVersion = async function downloadBedrockVersion() {
    if (State.bedrockVersionDownloading) {
      window.Components.toast({ type: 'info', title: '正在下载', text: '请等待当前基岩版版本下载完成。' });
      return;
    }
    const item = App.bedrockSelectedVersion();
    if (!item) {
      window.Components.toast({ type: 'info', title: '请选择版本', text: '版本列表可能还在加载。' });
      return;
    }
    const archs = App.bedrockArchList(item);
    const arch = archs.some((v) => v.arch === State.bedrockVersionArch) ? State.bedrockVersionArch : ((archs.find((v) => v.arch === 'x64') || archs[0] || {}).arch || '');
    State.bedrockVersionDownloading = { version: item.version, arch };
    State.bedrockVersionProgress = { received: 0, total: 0, version: item.version, arch };
    const t = window.Components.progressToast(`正在下载基岩版 ${item.version}`, '从镜像源获取安装包…');
    State.bedrockVersionToast = t;
    if (State.page === 'downloads' && State.downloadTab === 'bedrock') renderDownloadPanel();
    try {
      const r = await api.bedrock.downloadVersion({ version: item.version, arch, mirror: State.bedrockMirror });
      State.bedrockLastFile = r.path || '';
      t.update({ type: 'success', title: '基岩版下载完成', text: r.file || item.version, percent: 100 });
      setTimeout(() => t.close(), 2600);
      window.Components.toast({ type: 'success', title: '基岩版下载完成', text: `${r.file || item.version} 已保存到 downloads/bedrock` });
    } catch (err) {
      const canceled = Boolean(err && (err.code === 'CANCELED' || /已取消/.test(String(err.message || ''))));
      if (canceled) {
        t.close();
        window.Components.toast({ type: 'info', title: '已取消下载', text: `基岩版 ${item.version} 的下载已取消。` });
      } else {
        t.update({ type: 'error', title: '下载失败', text: window.U.errText(err) });
        setTimeout(() => t.close(), 5200);
        showError(err, '下载基岩版失败');
      }
    } finally {
      State.bedrockVersionDownloading = null;
      State.bedrockVersionProgress = null;
      State.bedrockVersionToast = null;
      if (State.page === 'downloads' && State.downloadTab === 'bedrock') renderDownloadPanel();
    }
  };

  // ---------------- 基岩版多版本实例引擎（实验性：设置 → 更多 开启） ----------------

  function bdeState() {
    if (!State.bedrockEngine) {
      State.bedrockEngine = {
        loaded: false, loading: false, error: '',
        status: null, engine: null, account: null, instances: [],
        engineDownloading: false, engineProgress: null, engineError: '',
        builds: [], buildsLoading: false, buildsError: '', buildsLoaded: false,
        buildQuery: '', buildOnlyLoader: false, buildLimit: 40, buildPage: 1,
        installForm: { name: '', loader: true, isolation: true },
        installing: null, op: null, loggingIn: false, busyLaunch: '',
        activeInstance: '', mods: [], modsLoading: false, modsError: '',
        modQuery: '', modSearching: false, modSearched: false, modResults: [], modSearchError: '',
      };
    }
    return State.bedrockEngine;
  }
  function bdeOnBedrockTab() { return State.page === 'downloads' && State.downloadTab === 'bedrock'; }
  function bdeRerender() { if (bdeOnBedrockTab()) renderDownloadPanel(); }

  App.loadBedrockEngine = async function (force = false) {
    const es = bdeState();
    if (!(State.settings && State.settings.bedrockEngine)) return;
    if (es.loading) return;
    es.loading = true;
    es.error = '';
    bdeRerender();
    try {
      const stt = await api.bedrockEngine.status();
      es.status = stt || null;
      es.engine = (stt && stt.engine) || { installed: false };
      es.account = (stt && stt.account) || null;
      es.instances = Array.isArray(stt && stt.instances) ? stt.instances : [];
      es.loaded = true;
      if (es.engine && es.engine.installed) {
        if (!es.buildsLoaded || force) await App.loadBedrockEngineBuilds(force);
        if (es.activeInstance && !es.instances.some((x) => x.name === es.activeInstance)) {
          es.activeInstance = '';
          es.mods = [];
          es.modResults = [];
          es.modSearched = false;
        }
        if (es.activeInstance) await App.loadBedrockEngineMods(es.activeInstance, true);
      }
    } catch (err) {
      es.error = window.U.errText(err);
    } finally {
      es.loading = false;
      bdeRerender();
    }
  };

  App.loadBedrockEngineBuilds = async function (force = false) {
    const es = bdeState();
    if (es.buildsLoading) return;
    es.buildsLoading = true;
    es.buildsError = '';
    bdeRerender();
    try {
      const list = await api.bedrockEngine.builds({ force });
      es.builds = Array.isArray(list) ? list : [];
      es.buildsLoaded = true;
      es.buildPage = 1;
    } catch (err) {
      es.buildsError = window.U.errText(err);
    } finally {
      es.buildsLoading = false;
      bdeRerender();
    }
  };

  App.installBedrockEngine = async function () {
    const es = bdeState();
    if (es.engineDownloading) return;
    es.engineDownloading = true;
    es.engineError = '';
    es.engineProgress = { message: '正在准备下载引擎…', received: 0, total: 0 };
    bdeRerender();
    try {
      await api.bedrockEngine.install();
      window.Components.toast({ type: 'success', title: '引擎已就绪', text: 'LeviLauncher 引擎已下载并通过 SHA-256 校验。' });
      es.engineDownloading = false;
      await App.loadBedrockEngine(true);
    } catch (err) {
      es.engineError = window.U.errText(err);
      window.Components.toast({ type: 'error', title: '下载引擎失败', text: window.U.errText(err) });
      showError(err, '下载 LeviLauncher 引擎失败');
    } finally {
      es.engineDownloading = false;
      es.engineProgress = null;
      bdeRerender();
    }
  };

  App.bedrockEngineLogin = async function () {
    const es = bdeState();
    if (es.loggingIn) return;
    es.loggingIn = true;
    bdeRerender();
    try {
      const a = await api.bedrockEngine.login();
      if (a && a.signedIn) window.Components.toast({ type: 'success', title: '登录成功', text: `已登录微软账号 ${a.gamertag || ''}` });
      else window.Components.toast({ type: 'info', title: '登录未完成', text: '未检测到已登录的微软账号，可再次点击登录重试。' });
      await App.loadBedrockEngine(true);
    } catch (err) {
      showError(err, '微软账号登录失败');
    } finally {
      es.loggingIn = false;
      bdeRerender();
    }
  };

  App.installBedrockBuild = async function (version, type) {
    const es = bdeState();
    if (!version) return;
    if (es.installing) {
      window.Components.toast({ type: 'info', title: '正在安装', text: `请等待基岩版 ${es.installing.version} 安装完成。` });
      return;
    }
    const b = (es.builds || []).find((x) => x.version === version && (!type || x.type === type)) || (es.builds || []).find((x) => x.version === version);
    const buildType = String((b && b.type) || type || '').toLowerCase();
    const hasLoader = Boolean(b && Array.isArray(b.loaderVersions) && b.loaderVersions.length);
    // 放宽登录限制：前端不再因未登录而拦截，直接交给引擎尝试（GDK 由引擎校验正版账号；UWP 无需登录）
    const wantLoader = es.installForm.loader !== false && hasLoader && buildType !== 'uwp';
    if (es.installForm.loader !== false && b && (!hasLoader || buildType === 'uwp')) {
      window.Components.toast({ type: 'info', title: '该版本不支持 LeviLamina', text: '将只安装基岩版本身；启动后可在「模组 / 加载器」里更换到受支持的版本来使用原生模组。' });
    }
    es.installing = { version, type: buildType };
    es.op = { label: `正在安装基岩版 ${version}${buildType ? `（${buildType.toUpperCase()}）` : ''}…` };
    bdeRerender();
    let authRequired = '';
    try {
      const r = await api.bedrockEngine.installBuild({
        version,
        type: buildType || undefined,
        name: es.installForm.name,
        loader: wantLoader,
        isolation: es.installForm.isolation !== false,
      });
      const nm = (r && r.name) || (es.installForm.name || '').trim() || version;
      window.Components.toast({ type: 'success', title: '安装完成', text: `基岩版 ${version} 已安装为实例「${nm}」${wantLoader ? '，并已安装 LeviLamina' : ''}。` });
      es.installForm.name = '';
      await App.loadBedrockEngine(true);
    } catch (err) {
      const emsg = window.U.errText(err);
      if (/signed-in Microsoft account|signing in to the Microsoft account|account login|ERR_AUTH_(?:INTERACTION_REQUIRED|FAILED)/i.test(emsg)) {
        authRequired = emsg;
      } else {
        showError(err, '安装基岩版失败');
      }
    } finally {
      es.installing = null;
      es.op = null;
      bdeRerender();
    }
    if (authRequired) {
      const go = await window.Components.confirm({
        title: 'GDK 安装需要登录微软账号',
        text: `已放宽前端登录限制并直接调用引擎，但引擎仍要求登录拥有基岩版的正版微软账号（${authRequired}）。可改用免登录的 UWP 版本，或现在尝试登录微软账号。`,
        okText: '登录微软账号',
        cancelText: '稍后再试',
      });
      if (go) await App.bedrockEngineLogin();
    }
  };

  App.launchBedrockInstance = async function (name) {
    const es = bdeState();
    if (!name || es.busyLaunch) return;
    const betaMsg = betaVersionBlockMessage('bedrock', '');
    if (betaMsg) { showBetaBlock(betaMsg); return; }
    es.busyLaunch = name;
    try {
      await api.bedrockEngine.launch(name);
      window.Components.toast({ type: 'success', title: '已启动基岩版实例', text: name });
      await App.loadBedrockEngine(true);
    } catch (err) {
      showError(err, '启动基岩版实例失败');
    } finally {
      es.busyLaunch = '';
    }
  };

  App.removeBedrockInstance = async function (name) {
    const es = bdeState();
    if (!name) return;
    const ok = await window.Components.confirm({ title: '删除基岩版实例', text: `确定永久删除实例「${name}」及其文件夹里的所有内容吗？此操作不可恢复。`, okText: '删除', danger: true });
    if (!ok) return;
    es.op = { label: `正在删除实例「${name}」…` };
    bdeRerender();
    try {
      await api.bedrockEngine.remove(name);
      window.Components.toast({ type: 'success', title: '已删除实例', text: name });
      if (es.activeInstance === name) { es.activeInstance = ''; es.mods = []; es.modResults = []; es.modSearched = false; }
      await App.loadBedrockEngine(true);
    } catch (err) {
      showError(err, '删除实例失败');
    } finally {
      es.op = null;
      bdeRerender();
    }
  };

  App.setDefaultBedrockInstance = async function (name) {
    const es = bdeState();
    if (!name) return;
    try {
      await api.bedrockEngine.setDefault(name);
      window.Components.toast({ type: 'success', title: '已设为默认实例', text: name });
      await App.loadBedrockEngine(true);
    } catch (err) {
      showError(err, '设置默认实例失败');
    }
  };

  App.loadBedrockEngineMods = async function (name, silent = false) {
    const es = bdeState();
    if (!name) return;
    es.modsLoading = true;
    es.modsError = '';
    if (!silent) bdeRerender();
    try {
      const list = await api.bedrockEngine.mods(name);
      es.mods = Array.isArray(list) ? list : [];
    } catch (err) {
      es.modsError = window.U.errText(err);
      es.mods = [];
    } finally {
      es.modsLoading = false;
      bdeRerender();
    }
  };

  App.openBedrockInstanceMods = async function (name) {
    const es = bdeState();
    if (!name) return;
    es.activeInstance = name;
    es.modResults = [];
    es.modSearched = false;
    es.modSearchError = '';
    es.modQuery = '';
    es.mods = [];
    bdeRerender();
    await App.loadBedrockEngineMods(name);
  };

  App.bedrockEngineSearchMods = async function () {
    const es = bdeState();
    const q = String(es.modQuery || '').trim();
    if (!es.activeInstance) return;
    if (!q) {
      window.Components.toast({ type: 'info', title: '请输入关键词', text: '例如 chat、economy、world。' });
      return;
    }
    es.modSearching = true;
    es.modSearched = true;
    es.modSearchError = '';
    es.modResults = [];
    bdeRerender();
    try {
      const r = await api.bedrockEngine.searchMods({ query: q, instance: es.activeInstance });
      es.modResults = Array.isArray(r) ? r : [];
    } catch (err) {
      es.modSearchError = window.U.errText(err);
    } finally {
      es.modSearching = false;
      bdeRerender();
    }
  };

  App.bedrockEngineInstallMod = async function (pkg) {
    const es = bdeState();
    if (!es.activeInstance || !pkg) return;
    if (es.op) return;
    es.op = { label: `正在安装模组 ${pkg}…` };
    bdeRerender();
    try {
      await api.bedrockEngine.installMod({ instance: es.activeInstance, pkg });
      window.Components.toast({ type: 'success', title: '模组已安装', text: pkg });
      await App.loadBedrockEngine(true);
    } catch (err) {
      showError(err, '安装模组失败');
    } finally {
      es.op = null;
      bdeRerender();
    }
  };

  App.bedrockEngineModAction = async function (ref, action) {
    const es = bdeState();
    if (!es.activeInstance || !ref || es.op) return;
    if (action === 'remove') {
      const ok = await window.Components.confirm({ title: '删除模组', text: `确定从实例「${es.activeInstance}」删除模组 ${ref} 吗？`, okText: '删除', danger: true });
      if (!ok) return;
    }
    es.op = { label: action === 'remove' ? '正在删除模组…' : `正在${action === 'enable' ? '启用' : '禁用'}模组…` };
    bdeRerender();
    try {
      await api.bedrockEngine.modAction({ instance: es.activeInstance, ref, action });
      if (action === 'remove') window.Components.toast({ type: 'success', title: '模组已删除', text: ref });
      await App.loadBedrockEngine(true);
    } catch (err) {
      showError(err, action === 'remove' ? '删除模组失败' : '修改模组状态失败');
    } finally {
      es.op = null;
      bdeRerender();
    }
  };

  App.bedrockEngineInstallLoader = async function (name) {
    const es = bdeState();
    if (!name || es.op) return;
    es.op = { label: '正在安装 / 更新 LeviLamina 加载器…' };
    bdeRerender();
    try {
      const r = await api.bedrockEngine.loaderInstall({ instance: name });
      const ver = r && r.version ? `（${r.version}）` : '';
      window.Components.toast({ type: 'success', title: '加载器已就绪', text: `LeviLamina${ver} 已安装到实例「${name}」。` });
      await App.loadBedrockEngine(true);
    } catch (err) {
      showError(err, '安装 LeviLamina 加载器失败');
    } finally {
      es.op = null;
      bdeRerender();
    }
  };

  App.bedrockEngineImport = async function (name) {
    const es = bdeState();
    if (!name || es.op) return;
    es.op = { label: '正在导入文件…' };
    bdeRerender();
    try {
      const r = await api.bedrockEngine.importFiles(name);
      if (r && r.canceled) return;
      window.Components.toast({ type: 'success', title: '导入完成', text: '已导入到实例「' + name + '」。' });
      await App.loadBedrockEngine(true);
    } catch (err) {
      showError(err, '导入文件失败');
    } finally {
      es.op = null;
      bdeRerender();
    }
  };

  function bindBedrockEngineControls() {
    const es = bdeState();
    const refreshBuilds = () => { const box = $('#bdEngBuildList'); if (box) box.innerHTML = window.Pages.bedrockEngineBuildRows(App); };
    const bs = $('#bdEngBuildSearch');
    if (bs) bs.addEventListener('input', window.U.debounce(() => { es.buildQuery = bs.value; es.buildPage = 1; refreshBuilds(); }, 150));
    const ol = $('#bdEngOnlyLoader');
    if (ol) ol.addEventListener('change', () => { es.buildOnlyLoader = ol.checked; es.buildPage = 1; refreshBuilds(); });
    const nm = $('#bdEngInstName');
    if (nm) nm.addEventListener('input', () => { es.installForm.name = nm.value; });
    const lc = $('#bdEngLoaderChk');
    if (lc) lc.addEventListener('change', () => { es.installForm.loader = lc.checked; });
    const ic = $('#bdEngIsolationChk');
    if (ic) ic.addEventListener('change', () => { es.installForm.isolation = ic.checked; });
    const ms = $('#bdEngModSearch');
    if (ms) {
      ms.addEventListener('input', () => { es.modQuery = ms.value; });
      ms.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); App.bedrockEngineSearchMods(); } });
    }
  }

  function ensureBedrockEngineLoaded() {
    const es = bdeState();
    if (!State.settings || !State.settings.bedrockEngine || !window.U.isWindows()) return;
    if (!es.loaded && !es.loading && !es.error) App.loadBedrockEngine(false);
  }

  async function loadWorlds(force = false) {
    if (State.worldsData && !force) return State.worldsData;
    try {
      const data = await api.worlds.list();
      State.worldsData = data;
      State.worldCount = data.worlds.length;
      const groups = Array.isArray(data.versions) ? data.versions : [];
      if (groups.length && !groups.some((g) => g.id === State.worldsVersion)) {
        const preferred = groups.find((g) => g.id === State.selectedVersion);
        State.worldsVersion = (preferred || groups.find((g) => g.worlds.length) || groups[0]).id;
      }
      const quick = document.querySelector('.quick-card[data-page="worlds"] .quick-sub');
      if (quick) quick.textContent = `本地共 ${data.worlds.length} 个存档`;
      if (State.page === 'worlds') renderPage();
      return data;
    } catch (err) {
      if (State.page === 'worlds') showError(err, '读取存档失败');
      return null;
    }
  }

  // ---------------- 世界管理：详情（模组 / 光影 / 材质 / 换版本） ----------------

  const WM_LABEL = { mods: '模组', shaderpacks: '光影包', resourcepacks: '材质包' };
  const WM_PROJECT_TYPE = { mods: 'mod', shaderpacks: 'shader', resourcepacks: 'resourcepack' };

  function findWorldEntry(worldPath, groupId) {
    const d = State.worldsData || {};
    const groups = Array.isArray(d.versions) ? d.versions : [];
    for (const g of groups) {
      if (groupId && g.id !== groupId) continue;
      const w = (g.worlds || []).find((x) => x.path === worldPath);
      if (w) return { world: w, group: g };
    }
    return null;
  }

  async function openWorldDetail(worldPath, groupId) {
    if (!State.worldsData) await loadWorlds(true);
    let found = findWorldEntry(worldPath, groupId);
    if (!found) {
      await loadWorlds(true);
      found = findWorldEntry(worldPath, groupId);
    }
    if (!found) {
      window.Components.toast({ type: 'error', title: '存档不存在', text: '请刷新列表后重试' });
      return;
    }
    const { world, group } = found;
    State.worldDetail = {
      worldPath: world.path || worldPath,
      name: world.name || '',
      icon: world.icon || '',
      groupId: group.id,
      groupLabel: group.label || (group.id === '__shared__' ? '共享目录' : group.id),
      versionId: group.id === '__shared__' ? '' : group.id,
      mcVersion: world.mcVersion || '',
      mtime: world.mtime || 0,
      size: world.size || 0,
    };
    renderPage();
  }

  // ---------------- 版本级资源管理（模组 / 光影包 / 材质包） ----------------

  function wmGroups() {
    const d = State.worldsData || {};
    return (Array.isArray(d.versions) && d.versions.length)
      ? d.versions
      : [{ id: '__shared__', label: '共享目录', dir: d.dir, worlds: d.worlds || [] }];
  }

  function wmActiveGroup() {
    const groups = wmGroups();
    return groups.find((g) => g.id === State.worldsVersion) || groups[0];
  }

  function wmEnsureRes(kind, group) {
    const g = group || wmActiveGroup();
    if (!g) return null;
    const key = `${g.id}|${kind}`;
    if (!State.wmRes || State.wmRes.key !== key) {
      State.wmRes = {
        key,
        groupId: g.id,
        groupLabel: g.label || (g.id === '__shared__' ? '共享目录' : g.id),
        versionId: g.id === '__shared__' ? '' : g.id,
        kind,
        dir: g.dir || '',
        root: '',
        info: {},
        items: [],
        query: '',
        selected: {},
        updates: {},
        upgrading: '',
        checkingUpdates: false,
        updateProgress: '',
        loading: false,
        loaded: false,
      };
    }
    State.wmRes.kind = kind;
    return State.wmRes;
  }

  async function wmLoadRes(kind, opts = {}) {
    const res = wmEnsureRes(kind);
    if (!res) return;
    if (!opts.silent) {
      res.loading = true;
      renderPage();
    }
    const req = res;
    try {
      const r = await api.worlds.contentList({ groupId: req.groupId, kind });
      if (State.wmRes !== req) return;
      req.dir = r.dir || req.dir;
      req.root = req.dir ? req.dir.replace(/[\\/][^\\/]+$/, '') : '';
      req.items = Array.isArray(r.items) ? r.items : [];
      req.info = r.info || req.info || {};
      req.loaded = true;
      const valid = new Set(req.items.map((i) => i.name));
      for (const k of Object.keys(req.selected || {})) if (!valid.has(k)) delete req.selected[k];
    } catch (err) {
      if (State.wmRes !== req) return;
      req.items = [];
      showError(err, `读取${WM_LABEL[kind] || '内容'}失败`);
    }
    req.loading = false;
    if (State.wmRes === req && State.page === 'worlds') renderPage();
  }

  App.openWorldDownload = function openWorldDownload(kind) {
    const res = wmEnsureRes(kind);
    if (!res) return;
    const pt = WM_PROJECT_TYPE[kind] || 'mod';
    const label = WM_LABEL[kind] || '内容';
    const info = res.info || {};
    const gv = info.gameVersion || '';
    const loader = kind === 'mods' ? (info.loader || '') : '';
    window.Components.modal({
      title: `下载${label}`,
      width: 'wide',
      body: `
        <div class="wm-dl">
          <div class="wm-dl-search">
            <div class="search-box wm-search-box">${icon('search', 15)}<input class="input" id="wmDlQuery" placeholder="搜索 ${esc(label)}" autocomplete="off"></div>
            <button type="button" class="btn btn-primary btn-sm" id="wmDlSearchBtn">搜索</button>
          </div>
          <div class="wm-dl-results" id="wmDlResults"></div>
        </div>`,
      onMount(card) {
        const qEl = card.querySelector('#wmDlQuery');
        const resultsEl = card.querySelector('#wmDlResults');
        let timer = null;
        const doSearch = async () => {
          const q = String(qEl.value || '').trim();
          resultsEl.innerHTML = `<div class="wm-dl-loading">正在搜索…</div>`;
          try {
            const r = await api.modrinth.search({ query: q, gameVersion: gv, loader, projectType: pt, limit: 12, offset: 0 });
            const hits = (r && r.hits) || [];
            if (!hits.length) {
              resultsEl.innerHTML = `<div class="wm-dl-loading">没有找到兼容的${esc(label)}</div>`;
              return;
            }
            resultsEl.innerHTML = hits.map((h) => `<div class="wm-dl-row">
              <div class="wm-dl-main">
                <div class="wm-dl-title">${esc(h.title)}</div>
                <div class="wm-dl-sub">${esc(h.description || '')}</div>
              </div>
              <button type="button" class="btn btn-soft btn-sm" data-wm-dl="${attr(h.id)}">安装</button>
            </div>`).join('');
            resultsEl.querySelectorAll('[data-wm-dl]').forEach((btn) => btn.addEventListener('click', async () => {
              const pid = btn.dataset.wmDl;
              btn.disabled = true;
              btn.textContent = '安装中…';
              try {
                await api.modrinth.install({
                  projectId: pid,
                  versionId: '',
                  gameVersion: gv,
                  loader,
                  projectType: pt,
                  withDependencies: pt === 'mod',
                  targetRoot: res.root || undefined,
                });
                btn.textContent = '已安装';
                window.Components.toast({ type: 'success', title: `已安装到${label}`, text: '' });
                wmLoadRes(kind, { silent: true });
              } catch (err) {
                btn.disabled = false;
                btn.textContent = '重试';
                window.Components.toast({ type: 'error', title: '安装失败', text: window.U.errText(err) });
              }
            }));
          } catch (err) {
            resultsEl.innerHTML = `<div class="wm-dl-loading">搜索失败：${esc(window.U.errText(err))}</div>`;
          }
        };
        card.querySelector('#wmDlSearchBtn').addEventListener('click', doSearch);
        qEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            doSearch();
          }
        });
        qEl.addEventListener('input', () => {
          clearTimeout(timer);
          timer = setTimeout(doSearch, 420);
        });
        doSearch();
      },
    });
  };

  App.openWorldTransferModal = function openWorldTransferModal() {
    const wd = State.worldDetail;
    if (!wd) return;
    const groups = ((State.worldsData && State.worldsData.versions) || []).slice();
    if (!groups.length) return;
    groups.sort((a, b) => (a.id === '__shared__' ? -1 : 0) - (b.id === '__shared__' ? -1 : 0) || String(a.label).localeCompare(String(b.label)));
    window.Components.modal({
      title: '更换世界版本',
      body: `
        <div class="wm-modal">
          <div class="wm-field-label">目标版本</div>
          <div class="wm-target-list">
            ${groups.map((g) => `<label class="wm-target-opt ${g.id === wd.groupId ? 'is-current' : ''}">
              <input type="radio" name="wmTarget" value="${attr(g.id)}" ${g.id === wd.groupId ? 'checked disabled' : ''}>
              <span>${esc(g.label)}</span>
            </label>`).join('')}
          </div>
          <div class="wm-field-label">迁移方式</div>
          <div class="segmented wm-move-seg">
            <button type="button" data-move="0" class="active">复制（保留原世界）</button>
            <button type="button" data-move="1">移动（迁移存档）</button>
          </div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-wm-cancel>取消</button>
          <button type="button" class="btn btn-primary" data-wm-transfer-ok>开始更换</button>
        </div>`,
      onMount(card, close) {
        let move = false;
        card.querySelectorAll('[data-move]').forEach((btn) => btn.addEventListener('click', () => {
          move = btn.dataset.move === '1';
          card.querySelectorAll('[data-move]').forEach((b) => b.classList.toggle('active', b === btn));
        }));
        card.querySelector('[data-wm-cancel]').addEventListener('click', () => close());
        card.querySelector('[data-wm-transfer-ok]').addEventListener('click', async () => {
          const picked = card.querySelector('input[name="wmTarget"]:checked');
          if (!picked || picked.disabled) {
            window.Components.toast({ type: 'info', title: '请选择另一个目标版本' });
            return;
          }
          const okBtn = card.querySelector('[data-wm-transfer-ok]');
          okBtn.disabled = true;
          okBtn.textContent = '正在迁移…';
          try {
            const targetId = picked.value;
            const r = await api.worlds.transfer({ worldPath: wd.worldPath, targetVersionId: targetId, move });
            close();
            State.worldsData = null;
            State.worldDetail = null;
            State.wmRes = null;
            State.worldsVersion = targetId;
            await loadWorlds(true);
            if (State.page === 'worlds') renderPage();
            window.Components.toast({
              type: 'success',
              title: '已更换世界版本',
              text: `已${move ? '移动' : '复制'}为「${r.destName}」，位于 ${targetId === '__shared__' ? '共享目录' : targetId}`,
            });
          } catch (err) {
            okBtn.disabled = false;
            okBtn.textContent = '开始更换';
            window.Components.toast({ type: 'error', title: '更换失败', text: window.U.errText(err) });
          }
        });
      },
    });
  };

  async function wmBulkToggle() {
    const res = State.wmRes;
    if (!res) return;
    const names = Object.keys(res.selected || {});
    if (!names.length) return;
    const byName = new Map((res.items || []).map((it) => [it.name, it]));
    let done = 0;
    let failed = 0;
    for (const name of names) {
      const it = byName.get(name);
      if (!it) continue;
      try {
        await api.worlds.contentToggle({ groupId: res.groupId, kind: res.kind, name: it.name, action: it.enabled ? 'disable' : 'enable' });
        done += 1;
      } catch {
        failed += 1;
      }
    }
    res.selected = {};
    await wmLoadRes(res.kind, { silent: true });
    window.Components.toast({
      type: failed ? 'error' : 'success',
      title: `已处理 ${done} 项${failed ? `，失败 ${failed} 项` : ''}`,
    });
  }

  async function wmBulkDelete() {
    const res = State.wmRes;
    if (!res) return;
    const names = Object.keys(res.selected || {});
    if (!names.length) return;
    const ok = await window.Components.confirm({
      title: '删除所选文件',
      text: `确定删除所选的 ${names.length} 个${WM_LABEL[res.kind] || '文件'}吗？此操作不可恢复。`,
      okText: '删除',
      danger: true,
    });
    if (!ok) return;
    const byName = new Map((res.items || []).map((it) => [it.name, it]));
    let done = 0;
    let failed = 0;
    for (const name of names) {
      const it = byName.get(name);
      if (!it) continue;
      try {
        await api.worlds.contentDelete({ groupId: res.groupId, kind: res.kind, name: it.name });
        done += 1;
      } catch {
        failed += 1;
      }
    }
    res.selected = {};
    res.updates = {};
    await wmLoadRes(res.kind, { silent: true });
    window.Components.toast({
      type: failed ? 'error' : 'info',
      title: `已删除 ${done} 项${failed ? `，失败 ${failed} 项` : ''}`,
    });
  }

  async function wmCheckUpdates() {
    const res = State.wmRes;
    if (!res || res.checkingUpdates) return;
    res.checkingUpdates = true;
    res.updateProgress = '0%';
    res.updates = {};
    renderPage();
    const unsub = api.worlds.onModUpdateProgress((p) => {
      const cur = State.wmRes;
      if (!cur || cur !== res) return;
      if (p && p.done != null && p.total != null) cur.updateProgress = `${p.done}/${p.total}`;
      const el = $('#wmUpdateStatus');
      if (el) el.textContent = `正在检查更新… ${cur.updateProgress}`;
    });
    try {
      const r = await api.worlds.checkModUpdates(res.groupId);
      if (State.wmRes !== res) return;
      res.updates = r || {};
      const upd = Object.values(res.updates).filter((x) => x && x.status === 'update').length;
      window.Components.toast({
        type: upd ? 'info' : 'success',
        title: upd ? `发现 ${upd} 个可更新模组` : '全部模组均为最新版本',
      });
    } catch (err) {
      showError(err, '检查更新失败');
    } finally {
      try { unsub && unsub(); } catch { /* ignore */ }
      res.checkingUpdates = false;
      if (State.wmRes === res && State.page === 'worlds') renderPage();
    }
  }

  // ---------------- 陶瓦联机（Terracotta） ----------------

  // 房间码只自动生成：采用与陶瓦联机核心一致的算法（34 进制 16 位 + 校验能被 7 整除）
  // 生成结果形如 U/XXXX-XXXX-XXXX-XXXX，可直接被核心的 Room::from 接受
  const TC_ROOM_CHARS = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const TC_ROOM_RE = /^U\/[0-9A-HJ-NP-Z]{4}-[0-9A-HJ-NP-Z]{4}-[0-9A-HJ-NP-Z]{4}-[0-9A-HJ-NP-Z]{4}$/;
  function generateTcRoomCode() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    let value = 0n;
    for (let i = 0; i < 16; i += 1) value = (value << 8n) | BigInt(bytes[i]);
    value %= 34n ** 16n;
    value -= value % 7n;
    let digits = '';
    for (let i = 0; i < 16; i += 1) {
      digits += TC_ROOM_CHARS[Number(value % 34n)];
      value /= 34n;
    }
    let out = 'U/';
    for (let i = 0; i < 16; i += 1) {
      if (i === 4 || i === 8 || i === 12) out += '-';
      out += digits[i];
    }
    return out;
  }
  function ensureTcHostCode(force = false) {
    if (force || !TC_ROOM_RE.test(State.terracotta.hostCode || '')) {
      State.terracotta.hostCode = generateTcRoomCode();
    }
    return State.terracotta.hostCode;
  }

  let tcPollTimer = null;
  let tcLastSig = '';

  function updateTerracottaLive() {
    const tc = State.terracotta;
    const live = document.getElementById('tcLive');
    if (live) {
      live.innerHTML = window.Pages.terracottaLive(App);
      window.mountIcons(live);
      bindTerracottaInputs();
    }
    const badge = document.getElementById('tcBadge');
    if (badge) {
      badge.textContent = window.Pages.terracottaStateText(tc);
      badge.className = `et-state ${window.Pages.terracottaStateTone(tc)}`;
    }
    const countEl = document.getElementById('tcCount');
    if (countEl) {
      const room = window.Pages.terracottaRoomInfo(App);
      countEl.hidden = !room.show;
      countEl.innerHTML = `房间人数 <b>${room.count}</b>/${room.max}`;
    }
  }

  async function pollTerracottaState() {
    const tc = State.terracotta;
    if (!tc.running) return;
    try {
      const st = await api.terracotta.state();
      const sig = JSON.stringify(st || null);
      if (sig !== tcLastSig) {
        tcLastSig = sig;
        tc.state = st || null;
        if (st && st.room) State.terracotta.hostCode = String(st.room);
        if (State.page === 'multiplayer') updateTerracottaLive();
      }
    } catch {
      tc.running = false;
      tc.state = null;
      tcLastSig = '';
      if (State.page === 'multiplayer') updateTerracottaLive();
    }
  }

  function startTcPoll() {
    if (tcPollTimer) return;
    tcPollTimer = setInterval(() => {
      if (State.page === 'multiplayer' && State.terracotta.running) pollTerracottaState();
    }, 800);
  }

  async function loadTerracotta(force = false) {
    const tc = State.terracotta;
    if (tc.loading) return;
    if (tc.loaded && !force) {
      if (tc.running) { startTcPoll(); pollTerracottaState(); }
      return;
    }
    tc.loading = true;
    if (State.page === 'multiplayer' && !tc.loaded) renderPage();
    try {
      const info = await api.terracotta.status();
      Object.assign(tc, info || {}, { loaded: true });
      if (tc.running) {
        tcLastSig = '';
        startTcPoll();
        await pollTerracottaState();
      }
    } catch {
      tc.loaded = true;
    } finally {
      tc.loading = false;
    }
    if (State.page === 'multiplayer') renderPage();
  }

  // 根据当前账号取联机显示名
  function tcPlayerName() {
    const input = document.getElementById('tcPlayer');
    if (input && input.value.trim()) return input.value.trim();
    if (State.terracotta.playerInput && State.terracotta.playerInput.trim()) return State.terracotta.playerInput.trim();
    const acc = State.accounts && State.accounts.active ? State.accounts.active : null;
    return (acc && acc.name) || '';
  }

  // 切换联机页时保持输入（重渲染后回填）
  function bindTerracottaInputs() {
    ['tcRoom', 'tcPlayer'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      const key = id === 'tcRoom' ? 'roomInput' : 'playerInput';
      if (State.terracotta[key] !== undefined && el.value !== State.terracotta[key]) el.value = State.terracotta[key];
      el.addEventListener('input', () => { State.terracotta[key] = el.value; });
    });
  }

  // ---------------- Launch / game ----------------

  // 刷新设置页的大字号「当前动态内存」（按此刻真实的系统可用内存实时计算）
  async function refreshDynamicMemoryUI() {
    if (State.settings.memoryAuto === false) return;
    const dynamicEl = document.getElementById('memoryDynamicValue');
    const range = document.getElementById('memoryRange');
    const memValEl = document.getElementById('memoryValue');
    if (!dynamicEl && !range) return;
    try {
      const info = await api.system.memoryTune({ versionId: State.selectedVersion || '', gameDir: State.settings.gameDir || '' });
      if (!info || State.settings.memoryAuto === false) return;
      const rec = Number(info.recommendedMb) || 1024;
      const gb = (v) => (Number(v || 0) / 1024).toFixed(1);
      const tip = `总内存 ${gb(info.totalMb)} GB · 当前可用 ${gb(info.freeMb)} GB${info.mods ? ` · 模组 ${info.mods} 个` : ''}`;
      if (dynamicEl) dynamicEl.textContent = gb(rec);
      const box = document.getElementById('memDynamic');
      if (box) box.title = tip;
      if (range) {
        if (info.minMb) range.min = String(info.minMb);
        if (info.maxMb) range.max = String(info.maxMb);
        range.value = String(rec);
        range.title = tip;
      }
      if (memValEl) memValEl.textContent = `${gb(rec)} GB`;
    } catch { /* ignore */ }
  }

  // 解析本次启动实际使用的内存：实例单独设置 > 动态调优（每次按系统可用内存与模组数重算）> 手动值
  async function resolveLaunchMemory(id, vm) {
    const override = Number(vm && vm.memoryMb) || 0;
    if (override > 0) return override;
    if (State.settings.memoryAuto !== false) {
      try {
        const info = await api.system.memoryTune({ versionId: id, gameDir: State.settings.gameDir || '' });
        const rec = Number(info && info.recommendedMb) || 0;
        if (rec > 0) return rec;
      } catch { /* fallback */ }
    }
    return Number(State.settings.memoryMb) || 2048;
  }

  // Beta模式：只允许启动正式版 1.8 以下的 Java 版，只允许使用 Java 8 及以下；不满足时提示关闭 Beta模式
  function betaVersionBlockMessage(kind, id) {
    if (!(State.settings && State.settings.betaMode)) return '';
    if (kind === 'bedrock') return 'Beta模式仅支持 1.8 以下的 Java 版，无法启动基岩版。请先在「设置 → 更多」关闭 Beta模式后再启动。';
    const known = (State.versions || []).find((v) => v && v.id === id) || null;
    if (window.U.isBelow18Version(id, known)) return '';
    return `Beta模式仅支持 1.8 以下的版本，无法启动 ${id}。请先在「设置 → 更多」关闭 Beta模式后再启动。`;
  }
  function betaJavaBlockMessage(javaPath) {
    if (!(State.settings && State.settings.betaMode) || !javaPath) return '';
    const hit = (State.java || []).find((j) => j && j.path && String(j.path).toLowerCase() === String(javaPath).toLowerCase());
    if (hit && Number(hit.major) > 8) return `Beta模式仅支持 Java 8 及以下，当前选择的 Java ${hit.major} 不能使用。请先关闭 Beta模式，或改选 Java 8。`;
    return '';
  }
  function showBetaBlock(text) {
    window.Components.toast({ type: 'error', title: '需要关闭 Beta 模式', text, duration: 6000 });
  }

  App.launchVersion = async function (id) {
    if (!id) {
      App.navigate('downloads');
      return;
    }
    // Beta模式：拒绝启动 1.8 及以上版本、基岩版；所选 Java 高于 8 时也拒绝
    const betaVerMsg = /^Bedrock(?:Pre)?(?:[-_ ]|$)/i.test(String(id)) ? betaVersionBlockMessage('bedrock', id) : betaVersionBlockMessage('java', id);
    if (betaVerMsg) { showBetaBlock(betaVerMsg); return; }
    if (State.settings && State.settings.betaMode) {
      const vmBeta = App.versionMeta(id);
      const betaJavaMsg = betaJavaBlockMessage(vmBeta.javaPath || (State.settings && State.settings.javaPath));
      if (betaJavaMsg) { showBetaBlock(betaJavaMsg); return; }
    }
    if (/^Bedrock(?:Pre)?(?:[-_ ]|$)/i.test(String(id))) {
      await App.launchBedrock();
      return;
    }
    if (State.runningId === id) {
      const ok = await window.Components.confirm({
        title: '结束游戏',
        text: '游戏进程仍在运行，确定要强制结束吗？未保存的世界进度可能会丢失。',
        okText: '强制结束',
        danger: true,
      });
      if (ok) {
        try {
          const stopped = await api.game.stop(id);
          if (stopped) {
            window.Components.toast({ type: 'info', title: '已结束游戏', text: '游戏进程正在关闭，进度未保存的部分可能丢失。' });
          } else {
            State.runningId = '';
            App.renderShell();
            window.Components.toast({ type: 'info', title: '游戏已结束', text: '游戏进程已不存在。' });
          }
        } catch (err) {
          State.runningId = '';
          App.renderShell();
          window.Components.toast({ type: 'info', title: '游戏已结束', text: '游戏进程已不存在或已被系统关闭。' });
        }
      }
      return;
    }
    if (!State.accounts.active) {
      window.Components.toast({ type: 'info', title: '请先登录账号', text: '支持微软正版、Authlib 外置和离线账号。' });
      App.openAccountModal('microsoft');
      return;
    }
    if (!State.selectedVersion || State.selectedVersion !== id) {
      await App.selectVersion(id);
    }
    if (State.launching) return;
    // Horizon（RUST MC）：启动前检查实例模组文件夹里存在但还没安装（未启用）的模组，弹窗列出并询问是否安装
    let pendingModIds = [];
    try {
      const pm = await api.horizon.pendingMods(id);
      const pend = (pm && Array.isArray(pm.mods)) ? pm.mods : [];
      if (pend.length) {
        const choice = await App.askPendingMods(pend);
        if (choice === 'cancel') return;
        if (choice === 'install') pendingModIds = pend.map((m) => m.id);
      }
    } catch { /* 检查失败不影响启动 */ }
    State.launching = true;
    App.renderShell();
    InstallUI.begin('launch', { title: `正在启动 ${id}`, stageText: '准备启动环境' });
    let launchLogFile = '';
    const unsubLog = api.game.onEvent((ev) => {
      if (ev && ev.logFile) launchLogFile = ev.logFile;
    });
    try {
      const vm = App.versionMeta(id);
      const memoryMb = await resolveLaunchMemory(id, vm);
      const javaPath = vm.javaPath || State.settings.javaPath;
      if (pendingModIds.length) {
        InstallUI.progress({ percent: 10, stageText: '安装实例文件夹中的模组' });
        try {
          const r = await api.horizon.enableMods({ versionId: id, ids: pendingModIds });
          window.Components.toast({
            type: r && r.built === false ? 'error' : 'success',
            title: r && r.built === false ? '原生模组编译失败' : '模组已安装',
            text: r && r.built === false
              ? `已启用 ${pendingModIds.length} 个模组，但原生模组编译失败：${r.buildNote || '请稍后重试'}`
              : `已安装并启用 ${pendingModIds.length} 个模组。`,
          });
        } catch (err) {
          window.Components.toast({ type: 'error', title: '模组安装失败', text: window.U.errText(err) });
        }
      }
      if (window.Sfx) window.Sfx.play('launch');
      InstallUI.progress({ percent: 20, stageText: '校验版本与 Java' });
      await api.game.launch({
        versionId: id,
        memoryMb,
        javaPath,
      });
      State.runningId = id;
      if (window.Sfx) window.Sfx.play('launched');
      State.settings.hasLaunched = true;
      const nextMeta = { ...(State.settings.versionMeta || {}) };
      nextMeta[id] = { ...(nextMeta[id] || {}), lastLaunched: Date.now() };
      State.settings.versionMeta = nextMeta;
      if (State.settings.bgImage === 'builtin:geometry') {
        App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
      }
      App.renderShell();
      InstallUI.done({ stageText: '游戏已启动', launchId: id, delay: 800 });
    } catch (err) {
      if (State.javaToast) { try { State.javaToast.close(); } catch { /* ignore */ } State.javaToast = null; }
      const msg = window.U.errText(err);
      const canceled = Boolean(err && (err.code === 'CANCELED' || /已取消/.test(msg)));
      if (canceled) {
        InstallUI.close();
        window.Components.toast({ type: 'info', title: '已取消启动' });
      } else if (err && err.code === 'NO_JAVA') {
        InstallUI.fail(err);
        setTimeout(() => { if (State.installScreen && State.installScreen.status === 'error') { InstallUI.close(); App.navigate('settings'); } }, 1800);
      } else if (/登录|账号|token/i.test(msg) && /auth|token|session|登录|账号/i.test(msg)) {
        InstallUI.fail(err);
        setTimeout(() => { InstallUI.close(); App.openAccountModal('microsoft'); }, 1400);
      } else {
        InstallUI.fail(err);
      }
    } finally {
      try { unsubLog(); } catch { /* ignore */ }
      State.launching = false;
      App.renderShell();
    }
  };

  App.joinServer = async function joinServer(server) {
    const id = State.selectedVersion;
    if (!id) {
      window.Components.toast({ type: 'info', title: '请先选择版本', text: '加入服务器需要先安装并选择一个 Java 版版本。' });
      App.navigate('downloads');
      return;
    }
    if (!State.accounts.active) {
      window.Components.toast({ type: 'info', title: '请先登录账号', text: '支持微软正版、Authlib 外置和离线账号。' });
      App.openAccountModal('microsoft');
      return;
    }
    const betaVerMsg = betaVersionBlockMessage('java', id);
    if (betaVerMsg) { showBetaBlock(betaVerMsg); return; }
    if (State.settings && State.settings.betaMode) {
      const vmBeta = App.versionMeta(id);
      const betaJavaMsg = betaJavaBlockMessage(vmBeta.javaPath || (State.settings && State.settings.javaPath));
      if (betaJavaMsg) { showBetaBlock(betaJavaMsg); return; }
    }
    if (State.launching) return;
    State.launching = true;
    App.renderShell();
    InstallUI.begin('launch', { title: `正在启动 ${id}`, stageText: '准备加入服务器' });
    const target = `${server.address}:${Number(server.port) || 25565}`;
    try {
      const vm = App.versionMeta(id);
      const memoryMb = await resolveLaunchMemory(id, vm);
      const javaPath = vm.javaPath || State.settings.javaPath;
      if (window.Sfx) window.Sfx.play('launch');
      await api.game.launch({
        versionId: id,
        memoryMb,
        javaPath,
        server: { address: server.address, port: Number(server.port) || 25565 },
      });
      State.runningId = id;
      if (window.Sfx) window.Sfx.play('launched');
      State.settings.hasLaunched = true;
      const nextMeta = { ...(State.settings.versionMeta || {}) };
      nextMeta[id] = { ...(nextMeta[id] || {}), lastLaunched: Date.now() };
      State.settings.versionMeta = nextMeta;
      App.renderShell();
      InstallUI.done({ stageText: '游戏已启动', launchId: id, delay: 800 });
    } catch (err) {
      const msg = window.U.errText(err);
      const canceled = Boolean(err && (err.code === 'CANCELED' || /已取消/.test(msg)));
      if (canceled) { InstallUI.close(); window.Components.toast({ type: 'info', title: '已取消启动' }); }
      else if (/Java/i.test(msg)) {
        InstallUI.fail(err);
        setTimeout(() => { if (State.installScreen && State.installScreen.status === 'error') { InstallUI.close(); App.navigate('settings'); } }, 1800);
      } else if (/登录|账号|token/i.test(msg)) {
        InstallUI.fail(err);
        setTimeout(() => { InstallUI.close(); App.openAccountModal('microsoft'); }, 1400);
      } else InstallUI.fail(err);
    } finally {
      State.launching = false;
      App.renderShell();
    }
  };

  App.onGameEvent = function (ev) {
    if (!ev) return;
    if (State.installScreen && State.installScreen.kind === 'launch' && State.installScreen.status === 'running') {
      InstallUI.launchLog(ev);
    }
    if (ev.type === 'spawn') {
      State.runningId = ev.versionId;
      App.renderShell();
      if (State.page === 'home' && State.settings && State.settings.newHomeMenu) App.refreshNewHomeCalendarOnly();
    } else if (ev.type === 'log') {
      const key = ev.versionId || 'game';
      const text = (State.gameLogs[key] || '') + (ev.text || '');
      State.gameLogs[key] = text.length > 400000 ? text.slice(-400000) : text;
    } else if (ev.type === 'java-mismatch') {
      const verId = String(ev.versionId || '');
      const need = Number(ev.required) || 8;
      const needLabel = need > 8 ? `Java ${need} 及以上` : 'Java 8 或 Java 7';
      const chosen = ev.selected || {};
      const chosenLabel = chosen.major ? `Java ${chosen.major}` : '所选 Java';
      const fallback = ev.fallback;
      const next = fallback && fallback.major
        ? `已自动改用 Java ${fallback.major} 启动，可在设置中调整 Java 选择。`
        : `正在自动下载 ${needLabel}，完成后继续启动。`;
      window.Components.toast({
        type: 'error',
        title: 'Java 版本不匹配',
        text: `版本${verId}需要 ${needLabel}，你选择的是 ${chosenLabel}。${next}`,
        duration: 10000,
      });
    } else if (ev.type === 'java-auto') {
      if (State.installScreen && State.installScreen.kind === 'launch') return;
      if (ev.phase === 'start') {
        if (State.javaToast) { try { State.javaToast.close(); } catch { /* ignore */ } }
        State.javaToast = window.Components.progressToast(`首次启动：正在自动下载 Java ${ev.major}`, '本机未检测到可用 Java 环境，下载完成后会自动继续启动…');
      } else if (ev.phase === 'progress') {
        App.onJavaProgress(ev);
      } else if (ev.phase === 'done') {
        const t = State.javaToast;
        State.javaToast = null;
        if (t) {
          t.update({ type: 'success', title: `Java ${ev.major} 已就绪`, text: '正在继续启动游戏…', percent: 100 });
          setTimeout(() => t.close(), 2200);
        }
        api.settings.get().then((s) => { State.settings = s; }).catch(() => {});
      }
    } else if (ev.type === 'exit') {
      const wasRunning = State.runningId;
      State.runningId = '';
      App.renderShell();
      if (State.page === 'home' && State.settings && State.settings.newHomeMenu) App.refreshNewHomeCalendarOnly();
      if (ev.stopped) {
        if (wasRunning) window.Components.toast({ type: 'info', title: '游戏已结束', text: '已由启动器强制结束进程。' });
        return;
      }
      if (ev.code && ev.code !== 0) {
        if (wasRunning || ev.logFile) showCrashAnalysis(ev);
      } else if (wasRunning) {
        window.Components.toast({ type: 'info', title: '游戏已退出', text: ev.logFile ? '日志已保存。' : '' });
      }
    }
  };

  function crashCategoryIcon(cat) {
    return ({
      memory: 'memory', 'java-version': 'cpu', mixin: 'box', 'mod-missing': 'box', 'mod-error': 'box',
      'duplicate-mod': 'copy', graphics: 'monitor', 'native-crash': 'cpu', auth: 'user', world: 'globe', network: 'link',
    })[cat] || 'alert';
  }

  function renderCrashAnalysisHtml(r) {
    const iconName = crashCategoryIcon(r.category);
    const evList = (r.evidences || []).length
      ? `<div class="ca-section"><div class="ca-sec-title">关键报错</div><div class="ca-ev-box">${r.evidences.map((e) => `<div class="ca-ev-line">${esc(e)}</div>`).join('')}</div></div>`
      : '';
    const modRows = (r.mods || []).length
      ? `<div class="ca-section"><div class="ca-sec-title">涉及模组</div><div class="ca-mod-list">${r.mods.slice(0, 6).map((m) => `
          <div class="ca-mod-row"><span class="ca-mod-name">${esc(m.name)}</span><span class="ca-mod-file">${esc(m.file)}</span></div>`).join('')}</div></div>`
      : '';
    const fixBtns = (r.fixes || []).slice(0, 5).map((f, i) => {
      const cls = f.style === 'primary' ? 'btn-primary' : f.style === 'soft' ? 'btn-soft' : 'btn-ghost';
      return `<button type="button" class="btn ${cls}" data-ca-fix="${attr(f.id)}" data-idx="${i}">${esc(f.label)}</button>`;
    }).join('');
    return `
      <div class="ca-banner">
        <span class="ca-banner-ico">${icon(iconName, 24)}</span>
        <div class="ca-banner-text">
          <div class="ca-banner-title">${esc(r.title)}</div>
          <div class="ca-reason">${esc(r.reason)}</div>
        </div>
        ${r.exitCode != null ? `<span class="ca-code-badge">退出码 ${esc(r.exitCode)}</span>` : ''}
      </div>
      ${evList}
      ${modRows}
      <div class="modal-actions ca-actions">${fixBtns}</div>`;
  }

  function showCrashAnalysis(ev) {
    const key = ev.versionId || 'game';
    const logText = State.gameLogs[key] || '';
    let lastResult = null;
    window.Components.modal({
      title: '报错分析',
      width: 'wide',
      body: `<div class="ca-wrap"><div class="ca-loading">正在分析报错原因…</div></div>`,
      onMount(card, close) {
        const wrap = card.querySelector('.ca-wrap');
        const run = async () => {
          try {
            const r = await api.game.analyzeCrash({
              versionId: ev.versionId || '',
              code: ev.code,
              signal: ev.signal || '',
              logFile: ev.logFile || '',
              logText: logText.slice(-1500000),
            });
            lastResult = r;
            wrap.innerHTML = renderCrashAnalysisHtml(r);
            window.mountIcons(wrap);
            wrap.querySelectorAll('[data-ca-fix]').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const fix = (lastResult.fixes || [])[Number(btn.dataset.idx)] || { id: btn.dataset.caFix };
                btn.disabled = true;
                try {
                  await handleCrashFix(fix, lastResult, ev, close);
                } finally {
                  if (btn.isConnected) btn.disabled = false;
                }
              });
            });
          } catch (err) {
            wrap.innerHTML = `<div class="ca-loading">分析失败：${esc(window.U.errText(err))}</div>
              <div class="modal-actions"><button type="button" class="btn btn-ghost" data-ca-openlogs>打开日志目录</button></div>`;
            const b = wrap.querySelector('[data-ca-openlogs]');
            if (b) b.addEventListener('click', () => api.shell.openLogs());
          }
        };
        run();
      },
    });
  }

  async function handleCrashFix(fix, r, ev, close) {
    const vid = ev.versionId || r.versionId || State.selectedVersion || '';
    switch (fix.id) {
      case 'increase-memory': {
        const mb = Number(fix.recommendMb || r.recommendMb) || Math.min(16384, (Number(State.settings && State.settings.memoryMb) || 2048) + 1024);
        await App.saveSetting({ memoryMb: mb, memoryAuto: false });
        close();
        window.Components.toast({ type: 'success', title: `已调整内存为 ${Math.round(mb / 102.4) / 10} GB`, text: '正在重新启动游戏…' });
        App.launchVersion(vid);
        break;
      }
      case 'disable-mods': {
        const res = await api.game.disableMods({ versionId: vid, files: r.disableTargets || [] });
        const n = res && res.disabled ? res.disabled.length : 0;
        window.Components.toast({ type: 'success', title: `已禁用 ${n} 个模组`, text: '可在「世界管理 → 模组」中重新启用。' });
        close();
        break;
      }
      case 'switch-java':
      case 'open-settings-java':
        close();
        App.navigate('settings');
        break;
      case 'relogin':
        close();
        App.openAccountModal('microsoft');
        break;
      case 'open-mods-folder':
        await api.worlds.contentOpenFolder({ groupId: vid || '__shared__', kind: 'mods' });
        break;
      case 'open-mod-download':
        close();
        App.navigate('downloads', { tab: 'mods' });
        break;
      case 'verify-version':
      case 'reinstall-version':
        close();
        if (vid) App.openUpgradeDialog(vid);
        break;
      case 'open-crash-report':
        if (fix.path || r.crashReportPath) api.shell.open(fix.path || r.crashReportPath);
        break;
      case 'open-version-saves':
        api.shell.open(`${r.instanceDir || (State.settings && State.settings.gameDir) || ''}/saves`);
        break;
      case 'open-logs':
        api.shell.openLogs();
        break;
      case 'relaunch':
        close();
        if (vid) App.launchVersion(vid);
        break;
      default:
        break;
    }
  }

  // ---------------- 外观 / 圆角 ----------------

  App.applyCornerRadius = function applyCornerRadius(radius) {
    const r = Math.max(0, Math.min(15, Number.isFinite(Number(radius)) ? Number(radius) : 6));
    document.documentElement.style.setProperty('--radius-scale', (r / 10).toFixed(2));
    return r;
  };

  function normalizeBgColor(value) {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(String(value || '').trim());
    return m ? `#${m[1].toLowerCase()}` : '#ced0b8';
  }

  function bgRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function mixBgRgb(a, b, t) {
    return {
      r: Math.round(a.r * (1 - t) + b.r * t),
      g: Math.round(a.g * (1 - t) + b.g * t),
      b: Math.round(a.b * (1 - t) + b.b * t),
    };
  }

  function bgLuminance(c) {
    const f = (v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }

  function bgRgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (max === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return { h: h * 360, s: s * 100, l: l * 100 };
  }

  function bgHslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
    if (s === 0) {
      const v = Math.round(l * 255);
      return { r: v, g: v, b: v };
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const hn = h / 360;
    return {
      r: Math.round(hue(hn + 1 / 3) * 255),
      g: Math.round(hue(hn) * 255),
      b: Math.round(hue(hn - 1 / 3) * 255),
    };
  }

  // 由主题色派生顶栏颜色：保留主题色色相，压暗并适度提高饱和度，保证浅色文字可读
  function deriveTitleRgb(t) {
    const hsl = bgRgbToHsl(t.r, t.g, t.b);
    const s = Math.max(14, Math.min(40, hsl.s * 1.2 + 8));
    const l = 32;
    return bgHslToRgb(hsl.h, s, l);
  }

  // 内置「简约几何」背景：随主题色实时生成（SVG data URL）
  function buildGeometryBgUrl(hsl) {
    const h = hsl.h;
    const c1 = bgHslToRgb(h, Math.max(34, Math.min(58, hsl.s + 18)), 62);
    const c2 = bgHslToRgb(h + 26, Math.max(30, Math.min(52, hsl.s + 12)), 56);
    const deep = bgHslToRgb(h, Math.max(18, Math.min(36, hsl.s + 8)), 30);
    const warm = bgHslToRgb(h + 18, Math.max(20, Math.min(40, hsl.s * 0.6 + 22)), 88);
    const hex = (v) => '#' + [v.r, v.g, v.b].map((n) => n.toString(16).padStart(2, '0')).join('');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">'
      + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + hex(c1) + '"/><stop offset="1" stop-color="' + hex(c2) + '"/></linearGradient></defs>'
      + '<rect width="1600" height="1000" fill="url(#g)"/>'
      + '<circle cx="905" cy="500" r="330" fill="none" stroke="#ffffff" stroke-opacity="0.32" stroke-width="4"/>'
      + '<circle cx="905" cy="500" r="250" fill="' + hex(warm) + '"/>'
      + '<polygon points="150,940 520,470 760,940" fill="' + hex(deep) + '"/>'
      + '<circle cx="1280" cy="210" r="30" fill="#ffffff" fill-opacity="0.4"/>'
      + '<circle cx="1260" cy="800" r="40" fill="#ffffff" fill-opacity="0.26"/>'
      + '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function transparencyMode(st) {
    const cfg = st || {};
    if (['opaque', 'default', 'acrylic'].includes(cfg.transparencyMode)) return cfg.transparencyMode;
    return cfg.acrylicEnabled ? 'acrylic' : 'default';
  }

  // 主题默认接管背景：除非主题特别声明 keepUserBackground，否则禁用之前的外观背景，严格使用主题自己的背景
  function themeOwnsBackground() {
    const t = State.theme;
    return Boolean(t && typeof t === 'object' && !t.keepUserBackground);
  }

  function isAuroraUnlocked() {
    const list = (State.accounts && Array.isArray(State.accounts.accounts)) ? State.accounts.accounts : [];
    return list.some((a) => a && a.type === 'microsoft');
  }
  // 当前实际生效的背景图/视频地址（未经解锁、被主题覆盖或纯色回退时为空），供「自由」文字取色使用
  let appliedBgImage = '';

  // ---------------- 文字黑白调节（off 默认关闭 / auto 跟随背景 / black / white） ----------------
  let textToneTimer = null;
  let textToneDebounce = null;
  // 当前生效底色的明暗（0 = 黑，1 = 白）：用于主题接管配色后判断实际是深色还是浅色界面
  function activeSurfaceLuminance() {
    try {
      const cs = getComputedStyle(document.documentElement);
      const raw = String(cs.getPropertyValue('--bg-color') || cs.getPropertyValue('--cream') || '').trim();
      const hex = /^#([0-9a-fA-F]{6})$/.exec(raw);
      if (hex) {
        const n = parseInt(hex[1], 16);
        return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
      }
      const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(raw);
      if (rgb) return (0.2126 * (+rgb[1]) + 0.7152 * (+rgb[2]) + 0.0722 * (+rgb[3])) / 255;
    } catch { /* ignore */ }
    return 0.9;
  }
  const setToneClass = (cls) => {
    const root = document.documentElement;
    root.classList.remove('tc-white', 'tc-black');
    if (cls === 'tc-white' || cls === 'tc-black') root.classList.add(cls);
    // 深色模式（白字）使用深色专用应用图标：同步标题栏 Logo 与窗口 / 任务栏图标
    // 主题接管配色时以主题实际底色明暗为准，避免浅色主题下被强制成深色图标
    const themed = Boolean(State.theme && typeof State.theme === 'object');
    const dark = themed ? activeSurfaceLuminance() < 0.46 : cls === 'tc-white';
    State.darkTone = dark;
    if (typeof App.applyBrand === 'function') App.applyBrand(State.settings);
    try {
      if (window.api && api.theme && typeof api.theme.setDarkIcon === 'function') api.theme.setDarkIcon(dark).catch(() => {});
    } catch { /* ignore */ }
  };
  const sampleVideoLuminance = () => {
    const v = document.getElementById('bgVideo');
    if (!v || !document.documentElement.classList.contains('has-bg-video') || v.readyState < 2) return null;
    try {
      const c = document.createElement('canvas');
      c.width = 32; c.height = 18;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0, 32, 18);
      const d = ctx.getImageData(0, 0, 32, 18).data;
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      return s / (d.length / 4);
    } catch { return null; }
  };
  App.applyTextColorMode = async function () {
    const rawMode = (State.settings && State.settings.textColorMode) || 'light';
    const mode = ({ off: 'light', black: 'light', white: 'dark' }[rawMode]) || rawMode;
    if (textToneTimer) { clearInterval(textToneTimer); textToneTimer = null; }
    // 主题接管配色：面板、文字与控件颜色一律由主题决定，深浅色模式不再改写配色，
    // 只保留应用图标按主题实际底色的明暗切换（见 setToneClass）
    if (State.theme && typeof State.theme === 'object') { setToneClass('tc-black'); return; }
    if (mode === 'light') { setToneClass('tc-black'); return; }
    if (mode === 'dark') { setToneClass('tc-white'); return; }
    if (mode === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (!window.__sysToneMqBound) {
        window.__sysToneMqBound = true;
        const onSysChange = () => {
          const cur = (State.settings && State.settings.textColorMode) || 'light';
          if (cur === 'system') setToneClass(mq.matches ? 'tc-white' : 'tc-black');
        };
        if (mq.addEventListener) mq.addEventListener('change', onSysChange);
        else if (mq.addListener) mq.addListener(onSysChange);
      }
      setToneClass(mq.matches ? 'tc-white' : 'tc-black');
      return;
    }
    const computeAuto = async () => {
      let lum = sampleVideoLuminance();
      if (lum === null && State.settings) {
        try { lum = await api.settings.bgLuminance(appliedBgImage); } catch { lum = null; }
      }
      if (lum === null) lum = sampleVideoLuminance();
      if (lum === null) {
        const hex = String((State.settings && State.settings.bgColor) || '#ced0b8');
        lum = hex.length >= 7 ? parseInt(hex.slice(1, 3), 16) / 255 : 0.8;
      }
      setToneClass(lum < 0.42 ? 'tc-white' : 'tc-black');
    };
    await computeAuto();
    if (document.documentElement.classList.contains('has-bg-video')) {
      textToneTimer = setInterval(() => {
        if (((State.settings || {}).textColorMode) !== 'auto') return;
        const l = sampleVideoLuminance();
        if (l !== null) setToneClass(l < 0.42 ? 'tc-white' : 'tc-black');
      }, 6000);
    }
  };
  function scheduleTextColorMode() {
    clearTimeout(textToneDebounce);
    textToneDebounce = setTimeout(() => { App.applyTextColorMode(); }, 80);
  }

  App.applyBackground = function applyBackground(color, opacity, acrylicEnabled, bgImage) {
    if (themeOwnsBackground()) {
      // 禁用之前设置的背景（自定义背景图 / 简约几何 / 主题色），由主题 colors 与 background 决定
      color = '#ced0b8';
      bgImage = '';
    }
    let c = normalizeBgColor(color);
    let rgb = bgRgb(c);
    // 背景始终不透明；若自定义颜色过深，自动向浅色柔化以保证文字可读
    if (bgLuminance(rgb) < 0.42) {
      for (let i = 0; i < 14 && bgLuminance(rgb) < 0.42; i++) {
        rgb = mixBgRgb(rgb, { r: 245, g: 247, b: 238 }, 0.12);
      }
      c = '#' + [rgb.r, rgb.g, rgb.b].map((v) => v.toString(16).padStart(2, '0')).join('');
    }
    let op = Number(opacity);
    if (!Number.isFinite(op)) op = 58;
    op = Math.max(25, Math.min(85, Math.round(op)));
    const a = op / 100;
    const mode = ['opaque', 'default', 'acrylic'].includes(acrylicEnabled) ? acrylicEnabled : (acrylicEnabled ? 'acrylic' : 'default');
    const on = mode === 'acrylic';
    const solid = mode === 'opaque';
    const root = document.documentElement;

    root.style.setProperty('--bg-color', c);
    // 由主题色色相派生整套界面色调：强调色、侧栏、面板、光晕都跟随主题色
    const hsl = bgRgbToHsl(rgb.r, rgb.g, rgb.b);
    const hue = hsl.h;
    const sat = (mul, add, min, max) => Math.max(min, Math.min(max, hsl.s * mul + add));
    const css = (v) => `rgb(${v.r}, ${v.g}, ${v.b})`;
    const rgba = (v, alpha) => `rgba(${v.r}, ${v.g}, ${v.b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
    // 强调色（替换固定的绿色）
    const accent = bgHslToRgb(hue, sat(0.9, 26, 26, 46), 42);
    const accentDeep = bgHslToRgb(hue, sat(0.9, 28, 28, 48), 35);
    const accentDark = bgHslToRgb(hue, sat(0.8, 22, 24, 44), 27);
    const accentSoft = bgHslToRgb(hue, sat(0.8, 14, 20, 38), 78);
    root.style.setProperty('--green', css(accent));
    root.style.setProperty('--green-deep', css(accentDeep));
    root.style.setProperty('--green-dark', css(accentDark));
    root.style.setProperty('--green-soft', css(accentSoft));
    // 实心主按钮底色（播放 / 主要按钮 / 版本胶囊）：比 --green 再深两档，保证白字达到可读对比度；
    // 主题可通过 --green-solid / --green-solid-deep 覆盖，未声明时沿用上面的派生色
    const solidMain = bgHslToRgb(hue, sat(0.9, 26, 26, 46), 30);
    const solidMainDeep = bgHslToRgb(hue, sat(0.9, 28, 28, 48), 25);
    const solidOlive = bgHslToRgb(hue, sat(0.7, 14, 16, 34), 33);
    const solidOliveDeep = bgHslToRgb(hue, sat(0.8, 18, 18, 36), 27);
    root.style.setProperty('--green-solid', css(solidMain));
    root.style.setProperty('--green-solid-deep', css(solidMainDeep));
    root.style.setProperty('--olive-solid', css(solidOlive));
    root.style.setProperty('--olive-solid-deep', css(solidOliveDeep));
    // 基础底色与卡片面板（全部带主题色倾向）
    const pan = sat(0.8, 8, 10, 30);
    root.style.setProperty('--sand', c);
    root.style.setProperty('--cream', css(bgHslToRgb(hue, pan, 91)));
    root.style.setProperty('--cream-bright', css(bgHslToRgb(hue, pan - 2, 95)));
    root.style.setProperty('--olive', css(bgHslToRgb(hue, sat(0.7, 14, 16, 34), 62)));
    root.style.setProperty('--olive-deep', css(bgHslToRgb(hue, sat(0.8, 16, 18, 36), 44)));
    // 侧栏（不透明 / 玻璃）
    const side = bgHslToRgb(hue, sat(0.8, 10, 10, 32), Math.max(68, Math.min(84, hsl.l * 0.95)));
    root.style.setProperty('--solid-side', css(side));
    const sideGlass = bgHslToRgb(hue, sat(0.8, 12, 12, 34), Math.max(56, Math.min(74, hsl.l * 0.86)));
    root.style.setProperty('--glass-side', rgba(sideGlass, Math.min(0.90, a + 0.04)));
    // 顶栏
    const title = deriveTitleRgb(rgb);
    root.style.setProperty('--title-bg', css(title));
    root.style.setProperty('--glass-title', rgba(title, Math.min(0.90, a + 0.16)));
    // 亚克力背景光晕
    const glowLight = bgHslToRgb(hue, sat(0.6, 16, 18, 40), 90);
    const glowDeep = bgHslToRgb(hue, sat(0.9, 24, 24, 46), 52);
    const glowWarm = bgHslToRgb(hue + 28, sat(0.9, 24, 22, 44), 76);
    root.style.setProperty('--glow-light', rgba(glowLight, 0.88));
    root.style.setProperty('--glow-deep', rgba(glowDeep, 0.42));
    root.style.setProperty('--glow-warm', rgba(glowWarm, 0.55));
    // 玻璃面板（带主题色倾向的浅色）
    const surf = mixBgRgb({ r: 252, g: 253, b: 250 }, rgb, 0.26);
    const surfStrong = mixBgRgb({ r: 253, g: 254, b: 252 }, rgb, 0.16);
    root.style.setProperty('--glass-surface', rgba(surf, a * 0.68));
    root.style.setProperty('--glass-surface-soft', rgba(surf, a * 0.42));
    root.style.setProperty('--glass-surface-strong', rgba(surfStrong, Math.min(0.86, a * 0.86 + 0.06)));
    root.style.setProperty('--glass-pop', rgba(surfStrong, Math.min(0.94, a + 0.26)));
    root.style.setProperty('--glass-hover', rgba(surfStrong, Math.min(0.82, a + 0.12)));
    root.style.setProperty('--glass-pill', rgba(surf, Math.min(0.86, a + 0.06)));
    root.style.setProperty('--glass-input', `rgba(255, 255, 255, ${(a * 0.72).toFixed(3)})`);
    root.style.setProperty('--glass-input-focus', `rgba(255, 255, 255, ${Math.min(0.78, a + 0.12).toFixed(3)})`);
    root.classList.toggle('acrylic-on', on);
    root.classList.toggle('ui-solid', solid || Boolean(State.settings && State.settings.liteMode));
    const geoUrl = buildGeometryBgUrl(hsl);
    root.style.setProperty('--builtin-geometry', `url("${geoUrl}")`);
    const rawImg = String(bgImage || '').trim();
    // 默认背景为纯色；内置「简约几何」在成功启动一次游戏后才解锁显示
    const geoUnlocked = Boolean(State.settings && State.settings.hasLaunched);
    const auroraUnlocked = isAuroraUnlocked();
    const img = (rawImg === 'builtin:geometry' && !geoUnlocked) || (rawImg === 'builtin:aurora' && !auroraUnlocked) ? '' : rawImg;
    const isGeo = img === 'builtin:geometry';
    const isAurora = img === 'builtin:aurora';
    const auroraUrl = new URL('assets/bg-aurora.mp4', window.location.href).href;
    const hasImg = isGeo || isAurora || /^spruce-asset:[/][/]cache[/]bg[/][A-Za-z0-9._-]+([?]v=[0-9]+)?$/.test(img);
    const bgUrl = isGeo ? geoUrl : (isAurora ? auroraUrl : img);
    const isVideo = hasImg && !isGeo && (isAurora || /\.(mp4|webm|ogv|ogg|mov)(?:[?#]|$)/i.test(bgUrl));
    root.classList.toggle('has-bg-image', hasImg);
    root.classList.toggle('has-bg-video', isVideo);
    root.style.setProperty('--bg-image', hasImg && !isVideo ? `url("${bgUrl}")` : 'none');
    const videoEl = document.getElementById('bgVideo');
    if (videoEl) {
      if (!window.__bgVideoBound) {
        window.__bgVideoBound = true;
        document.addEventListener('visibilitychange', () => {
          const v = document.getElementById('bgVideo');
          if (!v) return;
          if (document.hidden) v.pause();
          else if (document.documentElement.classList.contains('has-bg-video')) v.play().catch(() => {});
        });
        videoEl.addEventListener('error', () => {
          if (!videoEl.dataset.bgSrc || videoEl.dataset.bgErrFor === videoEl.dataset.bgSrc) return;
          videoEl.dataset.bgErrFor = videoEl.dataset.bgSrc;
          root.classList.remove('has-bg-video');
          try { window.Components.toast({ type: 'error', title: '视频背景无法播放', text: '请使用 H.264 编码的 MP4 或 WebM 视频文件' }); } catch { /* ignore */ }
        });
      }
      if (isVideo) {
        if (bgUrl.startsWith('spruce-asset:')) videoEl.setAttribute('crossorigin', 'anonymous');
        else videoEl.removeAttribute('crossorigin');
        if (videoEl.dataset.bgSrc !== bgUrl) {
          videoEl.dataset.bgSrc = bgUrl;
          videoEl.src = bgUrl;
          videoEl.load();
        }
        if (!document.hidden) videoEl.play().catch(() => {});
      } else if (videoEl.dataset.bgSrc) {
        videoEl.dataset.bgSrc = '';
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.load();
      }
    }
    root.style.setProperty('--bg-veil', hasImg
      ? `linear-gradient(180deg, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.16), rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.42))`
      : 'none');
    appliedBgImage = hasImg ? img : '';
    scheduleTextColorMode();
    return { color: c, opacity: op, acrylicEnabled: on, transparencyMode: mode, bgImage: hasImg ? img : '' };
  };

  // ---------------- 主题系统 ----------------

  // Beta模式：每次打开启动器随机选一个怀旧标题（Beta / Infdev / Indev / Alpha），当次运行内保持不变；
  // 节日彩蛋（见 festivals.js 注册表，如 4 月 1 日）：品牌标题、实验性卡片标题与贴图由节日配置覆盖
  const BETA_TITLES = ['云杉启动器Beta！', '云杉启动器Infdev！', '云杉启动器Indev！', '云杉启动器Alpha！'];
  let betaTitlePick = '';
  function activeFestival() {
    try { return (window.SpruceFestivals && window.SpruceFestivals.getActive()) || null; } catch { return null; }
  }
  function festivalImages(f) {
    return (f && f.images) || {};
  }
  function applyTitleText(t) {
    const nameEl = document.getElementById('brandName');
    if (nameEl) nameEl.textContent = t;
    document.title = t;
  }

  // 标题栏名称与图标：节日彩蛋 > Beta模式随机标题 > 用户自定义 > 默认
  App.applyBrand = function applyBrand(cfg) {
    const st = cfg || State.settings || {};
    const customTitle = String(st.brandTitle || '').trim();
    const nameEl = document.getElementById('brandName');
    const iconEl = document.getElementById('brandIcon');
    const festival = activeFestival();
    const festivalTitle = festival && festival.brandTitle ? String(festival.brandTitle) : '';
    if (festivalTitle) {
      applyTitleText(festivalTitle);
    } else if (st.betaMode) {
      if (!betaTitlePick) betaTitlePick = BETA_TITLES[Math.floor(Math.random() * BETA_TITLES.length)];
      applyTitleText(betaTitlePick);
    } else {
      betaTitlePick = '';
      if (nameEl) nameEl.textContent = customTitle || '云杉启动器';
    }
    if (iconEl) {
      let src = State.darkTone ? 'assets/icon-dark.png' : 'assets/icon.png';
      if (typeof st.brandIcon === 'string' && /^spruce-asset:\/\/cache\/brand\/brand-icon\.[a-z0-9]+(\?v=\d+)?$/i.test(st.brandIcon)) {
        src = st.brandIcon;
      } else {
        const t = State.theme;
        const logo = t && t.images && t.images.logo;
        if (logo) {
          const folder = String(t.folder || t.id || '');
          const ver = String(t.assetVersion || '0');
          const clean = String(logo).replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
          src = `spruce-asset://theme/${encodeURIComponent(folder)}/${clean}?v=${encodeURIComponent(ver)}`;
        }
      }
      // 节日贴图：标题栏图标
      const fi = festivalImages(festival);
      if (fi.titlebarIcon) src = String(fi.titlebarIcon);
      if (iconEl.getAttribute('src') !== src) iconEl.src = src;
    }
    if (!window.__defaultDocTitle) window.__defaultDocTitle = '云杉启动器';
    if (!st.betaMode && !festivalTitle) document.title = customTitle || window.__defaultDocTitle;
  };

  App.applyTheme = function applyTheme(theme) {
    State.theme = theme || null;
    const root = document.documentElement;
    let styleEl = document.getElementById('themeStyle');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'themeStyle';
      document.head.appendChild(styleEl);
    }
    const bgProps = ['--theme-bg-image', '--theme-bg-opacity', '--theme-bg-blur', '--theme-bg-size', '--theme-bg-pos', '--theme-bg-repeat', '--theme-bg-dim', '--theme-bg-dim-color'];

    if (!theme || typeof theme !== 'object') {
      styleEl.textContent = '';
      root.classList.remove('theme-active', 'theme-has-bg');
      for (const p of bgProps) root.style.removeProperty(p);
      App.applyBrand(State.settings);
      try {
        const st = State.settings || {};
        const bg = /^#[0-9a-fA-F]{6}$/.test(String(st.bgColor || '')) ? String(st.bgColor) : '#ced0b8';
        api.theme.setWindowShape({ corners: 'square', radius: 0, bgColor: bg }).catch(() => {});
      } catch { /* ignore */ }
      if (State.settings) App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
      App.applyTextColorMode();
      return;
    }

    const folder = String(theme.folder || theme.id || '');
    const ver = String(theme.assetVersion || '0');
    const assetUrl = (file) => {
      const clean = String(file || '').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
      return `spruce-asset://theme/${encodeURIComponent(folder)}/${clean}?v=${encodeURIComponent(ver)}`;
    };
    const resolveTokens = (value) => String(value == null ? '' : value)
      .replace(/asset:([A-Za-z0-9._/-]+)/g, (_m, file) => assetUrl(file));

    const rules = [];
    const colors = (theme.colors && typeof theme.colors === 'object') ? theme.colors : {};
    const decls = Object.entries(colors).map(([k, v]) => `${k}: ${resolveTokens(v)} !important;`);
    if (decls.length) rules.push(`html.theme-active { ${decls.join(' ')} }`);
    // 窗口控件（标题栏右上角最小化 / 关闭）颜色：主题未声明时不生成规则，保留默认样式
    const wc = (theme.windowControls && typeof theme.windowControls === 'object') ? theme.windowControls : {};
    const wcColor = (v) => resolveTokens(String(v));
    const wcBase = [];
    if (wc.color) wcBase.push(`color: ${wcColor(wc.color)} !important;`);
    if (wcBase.length) rules.push(`html.theme-active .window-controls .win-btn { ${wcBase.join(' ')} }`);
    const wcHover = [];
    if (wc.hoverColor) wcHover.push(`color: ${wcColor(wc.hoverColor)} !important;`);
    if (wc.hoverBg) wcHover.push(`background: ${wcColor(wc.hoverBg)} !important;`);
    if (wcHover.length) rules.push(`html.theme-active .window-controls .win-btn:hover { ${wcHover.join(' ')} }`);
    const wcCloseHover = [];
    if (wc.closeHoverColor) wcCloseHover.push(`color: ${wcColor(wc.closeHoverColor)} !important;`);
    if (wc.closeHoverBg) wcCloseHover.push(`background: ${wcColor(wc.closeHoverBg)} !important;`);
    if (wcCloseHover.length) rules.push(`html.theme-active .window-controls .win-close:hover { ${wcCloseHover.join(' ')} }`);
    const customCss = theme.css ? resolveTokens(theme.css) : '';
    if (customCss.trim()) rules.push(customCss);
    styleEl.textContent = rules.join('\n');
    root.classList.add('theme-active');

    const keepUserBg = Boolean(theme.keepUserBackground);
    const bg = (!keepUserBg && theme.background && theme.background.image) ? theme.background : null;
    if (bg) {
      root.classList.add('theme-has-bg');
      root.style.setProperty('--theme-bg-image', `url("${assetUrl(bg.image)}")`);
      root.style.setProperty('--theme-bg-opacity', String(Number.isFinite(Number(bg.opacity)) ? Number(bg.opacity) : 0.9));
      root.style.setProperty('--theme-bg-blur', `${Math.max(0, Number(bg.blur) || 0)}px`);
      root.style.setProperty('--theme-bg-size', String(bg.size || 'cover'));
      root.style.setProperty('--theme-bg-pos', String(bg.position || 'center'));
      root.style.setProperty('--theme-bg-repeat', String(bg.repeat || 'no-repeat'));
      root.style.setProperty('--theme-bg-dim', String(Number.isFinite(Number(bg.dim)) ? Number(bg.dim) : 0));
      root.style.setProperty('--theme-bg-dim-color', resolveTokens(bg.dimColor || '#000000'));
    } else {
      root.classList.remove('theme-has-bg');
      for (const p of bgProps) root.style.removeProperty(p);
    }

    // 主题声明窗口外形：square 方角（默认）/ rounded 圆角（主进程裁剪窗口四角）
    const winCfg = (theme.window && typeof theme.window === 'object') ? theme.window : {};
    const rounded = winCfg.corners === 'rounded';
    const winRadius = Number.isFinite(Number(winCfg.radius)) ? Math.max(0, Math.min(28, Math.round(Number(winCfg.radius)))) : 12;
    let shapeBg = '#ced0b8';
    if (keepUserBg) {
      const st = State.settings || {};
      if (/^#[0-9a-fA-F]{6}$/.test(String(st.bgColor || ''))) shapeBg = String(st.bgColor);
    } else {
      const cBg = String(colors['--bg-color'] || colors['--sand'] || '').trim();
      if (/^#[0-9a-fA-F]{6}$/.test(cBg)) shapeBg = cBg;
    }
    try {
      api.theme.setWindowShape({ corners: rounded ? 'rounded' : 'square', radius: rounded ? winRadius : 0, bgColor: shapeBg }).catch(() => {});
    } catch { /* ignore */ }

    if (window.Sfx) window.Sfx.configure(State.theme || null, State.settings);
    App.applyBrand(State.settings);
    // 按当前主题是否接管背景重新计算页面背景
    if (State.settings) App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
    // 主题接管配色后重算图标明暗（主题底色深 → 深色应用图标）
    App.applyTextColorMode();
  };

  // 界面动画：默认开启；关闭后停用全部过渡/动画（实验性，节省内存占用）
  // 正在播放音乐时右上角滑入旋转唱片；停止播放后滑出（见 index.html #vinylDisc）
  let vinylRaf = 0;
  App.syncVinyl = function syncVinyl() {
    const el = document.getElementById('vinylDisc');
    if (!el) return;
    const playing = Boolean(window.Sfx && window.Sfx.getMusic && window.Sfx.getMusic().playing);
    const plate = el.querySelector('.vinyl-plate');
    if (playing) {
      if (vinylRaf) { cancelAnimationFrame(vinylRaf); vinylRaf = 0; }
      el.classList.remove('stopping');
      if (plate && plate.getAnimations) {
        for (const a of plate.getAnimations()) { try { a.playbackRate = 1; } catch { /* ignore */ } }
      }
      el.classList.add('on');
    } else {
      if (vinylRaf) { cancelAnimationFrame(vinylRaf); vinylRaf = 0; }
      el.classList.remove('on', 'stopping');
    }
  };

  // 点击唱片：音乐音量在 0.2 秒内缓慢减小到 0 并停止，唱片同步减速停下后滑出
  App.stopMusicByVinyl = function stopMusicByVinyl() {
    const el = document.getElementById('vinylDisc');
    if (!el || el.classList.contains('stopping')) return;
    if (!window.Sfx || !window.Sfx.getMusic || !window.Sfx.getMusic().playing) return;
    el.classList.add('stopping');
    const plate = el.querySelector('.vinyl-plate');
    if (plate && plate.getAnimations) {
      const t0 = performance.now();
      const step = (now) => {
        const k = Math.min(1, (now - t0) / 200);
        for (const a of plate.getAnimations()) {
          try { a.playbackRate = Math.max(0, 1 - k); } catch { /* ignore */ }
        }
        vinylRaf = k < 1 ? requestAnimationFrame(step) : 0;
      };
      vinylRaf = requestAnimationFrame(step);
    }
    window.Sfx.stopMusicFade(200);
  };

  // 唱片大小（实验性）：px，40-160，默认 68
  App.applyVinylSize = function applyVinylSize(size) {
    const n = Number(size);
    const px = Number.isFinite(n) ? Math.max(40, Math.min(160, Math.round(n))) : 68;
    document.documentElement.style.setProperty('--vinyl-size', `${px}px`);
    return px;
  };

  App.applyAnimations = function applyAnimations() {
    const on = !(State.settings && State.settings.uiAnimations === false);
    document.documentElement.classList.toggle('no-anim', !on);
    document.documentElement.classList.toggle('fx-firework', Boolean(State.settings && State.settings.fireworkDanmaku));
    return on;
  };

  // 低配模式：关闭全部背景模糊与玻璃半透明，界面统一为纯色实心（低端 GPU 友好）
  App.applyLiteMode = function applyLiteMode() {
    const on = Boolean(State.settings && State.settings.liteMode);
    document.documentElement.classList.toggle('lite-mode', on);
    if (State.settings) App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
    return on;
  };

  function themeStateFrom(res) {
    if (!res || typeof res !== 'object') return;
    State.themes = Array.isArray(res.themes) ? res.themes : [];
    App.applyTheme(res.theme || null);
  }

  // 主题首次启用时的欢迎通知：复用右上角通知（与报错通知同款）
  function showThemeNotice(notice) {
    if (!notice || typeof notice !== 'object') return false;
    const title = String(notice.title || '').trim();
    const text = String(notice.text || '').trim();
    if (!title && !text) return false;
    window.Components.toast({ type: 'info', title, text });
    if (window.Sfx) window.Sfx.play('welcome');
    return true;
  }

  async function refreshThemeList() {
    try {
      const list = await api.theme.list();
      State.themes = Array.isArray(list) ? list : [];
      if (State.page === 'more') renderPage();
    } catch { /* 保持已有列表 */ }
  }

  App.launchBedrock = async function launchBedrock() {
    const betaMsg = betaVersionBlockMessage('bedrock', '');
    if (betaMsg) { showBetaBlock(betaMsg); return; }
    try {
      const selId = String(State.selectedVersion || '');
      const wantPreview = /^BedrockPre(?:[-_ ]|$)/i.test(selId);
      const info = await api.bedrock.detect();
      const exists = Boolean(info && (wantPreview ? (info.preview && info.preview.installed) : info.installed));
      if (!exists) {
        window.Components.toast({
          type: 'info',
          title: wantPreview ? '未检测到基岩版预览版' : '未检测到基岩版',
          text: wantPreview ? '请先在 Microsoft Store 安装 Minecraft Preview（基岩版预览版）。' : '请先安装基岩版，或前往下载页获取官方安装程序。',
        });
        App.navigate('downloads', { tab: 'bedrock' });
        return;
      }
      const r = await api.bedrock.launch(wantPreview ? { edition: 'preview' } : {});
      const bdId = /^Bedrock(?:Pre)?(?:[-_ ]|$)/i.test(selId) ? selId : '';
      if (bdId) {
        const nextMeta = { ...(State.settings.versionMeta || {}) };
        nextMeta[bdId] = { ...(nextMeta[bdId] || {}), lastLaunched: Date.now() };
        State.settings.versionMeta = nextMeta;
        State.settings.hasLaunched = true;
        try { await api.settings.set({ versionMeta: nextMeta, hasLaunched: true }); } catch { /* ignore */ }
        App.renderShell();
      }
      const isPre = Boolean(r && r.edition === 'preview');
      window.Components.toast({ type: 'success', title: isPre ? '基岩版预览版已启动' : '基岩版已启动', text: r.method === 'AppsFolder' ? '已通过系统应用入口启动。' : `启动方式：${r.method}` });
    } catch (err) {
      showError(err, '启动基岩版失败');
    }
  };

  // ---------------- Settings / Java ----------------

  // ---------------- 启动器自动更新（GitHub Releases） ----------------

  let updateModalHandle = null;
  let autoShownTag = '';

  App.checkSelfUpdate = async function (manual = true) {
    try {
      const st = await api.selfUpdate.check({ manual });
      State.selfUpdate = st;
      if (st.error) {
        if (manual) window.Components.toast({ type: 'error', title: '检查更新失败', text: st.error });
        return st;
      }
      if (st.hasUpdate) {
        const tag = st.latest ? st.latest.tag : '';
        const dismissed = State.settings && State.settings.dismissedUpdateVersion;
        if (manual || (tag && tag !== dismissed && tag !== autoShownTag)) {
          if (!manual && tag) autoShownTag = tag;
          App.showUpdateModal();
        }
      } else if (manual) {
        window.Components.toast({
          type: 'success',
          title: st.noRelease ? '暂未发布 Release' : '当前已是最新版本',
          text: st.noRelease ? 'GitHub 仓库发布 Release 后即可自动更新。' : `当前版本 ${st.current}`,
        });
      }
      return st;
    } catch (err) {
      if (manual) window.Components.toast({ type: 'error', title: '检查更新失败', text: window.U.errText(err) });
      return null;
    }
  };

  function renderUpdateModalState(st) {
    if (!updateModalHandle || !st) return;
    const q = (sel) => document.querySelector(sel);
    const primary = q('#updPrimaryBtn');
    const dismiss = q('#updDismissBtn');
    const progWrap = q('#updProgWrap');
    const progFill = q('#updProgFill');
    const progText = q('#updProgText');
    if (!primary) return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(st.percent) || 0)));
    if (st.downloading) {
      primary.disabled = true;
      primary.textContent = '下载中…';
      if (dismiss) dismiss.style.display = 'none';
      if (progWrap) progWrap.style.display = 'block';
      if (progFill) progFill.style.width = `${pct}%`;
      if (progText) { progText.className = 'up-status'; progText.textContent = `正在下载更新包 ${pct}%`; }
    } else if (st.ready) {
      primary.disabled = false;
      primary.textContent = st.applying ? '正在安装…' : '重启并安装';
      if (dismiss) dismiss.style.display = '';
      if (progWrap) progWrap.style.display = 'block';
      if (progFill) progFill.style.width = '100%';
      if (progText) { progText.className = 'up-status'; progText.textContent = '更新包已就绪'; }
    } else if (st.error) {
      primary.disabled = false;
      primary.textContent = '重试';
      if (dismiss) dismiss.style.display = '';
      if (progWrap) progWrap.style.display = 'block';
      if (progFill) progFill.style.width = '0%';
      if (progText) { progText.className = 'up-status is-error'; progText.textContent = st.error; }
    } else {
      primary.disabled = false;
      primary.textContent = st.asset ? '下载并安装' : '前往下载';
      if (dismiss) dismiss.style.display = '';
      if (progWrap) progWrap.style.display = 'none';
    }
  }

  let autoApplyingSelfUpdate = false;

  async function runSelfUpdateApply() {
    if (autoApplyingSelfUpdate) return;
    autoApplyingSelfUpdate = true;
    try {
      InstallUI.selfUpdateState({ applying: true, ready: true });
      await api.selfUpdate.apply();
    } catch (err) {
      autoApplyingSelfUpdate = false;
      InstallUI.fail(err);
    }
  }

  App.startSelfUpdate = async function startSelfUpdate() {
    const st = State.selfUpdate || {};
    if (!st.asset) { await api.selfUpdate.openPage(); return; }
    if (st.downloading || st.applying) return;
    if (updateModalHandle) {
      try { updateModalHandle.close(); } catch { /* ignore */ }
      updateModalHandle = null;
    }
    autoApplyingSelfUpdate = false;
    InstallUI.begin('update', {
      title: `正在升级云杉启动器 ${st.latest ? st.latest.version : ''}`.trim(),
      kicker: '正在更新',
      stageText: st.ready ? '准备安装更新' : '下载更新包',
      autoClose: false, // 安装完成后进程会自动退出并重启
    });
    if (st.ready) {
      InstallUI.selfUpdateState({ applying: true, ready: true });
      await runSelfUpdateApply();
      return;
    }
    try {
      const finalSt = await api.selfUpdate.download();
      if (finalSt) handleSelfUpdateState(finalSt);
    } catch (err) {
      InstallUI.fail(err);
    }
  };

  App.showUpdateModal = function () {
    const st = State.selfUpdate || {};
    const latest = st.latest || {};
    if (!latest.tag) return;
    if (updateModalHandle) { renderUpdateModalState(st); return; }
    const notesHtml = latest.notes ? `<div class="upd-notes">${window.U.esc(latest.notes)}</div>` : '';
    updateModalHandle = window.Components.modal({
      title: `新版本 ${latest.version}`,
      sub: '',
      body: `
        <div class="upd-ver-row"><span class="upd-ver-badge">${window.U.esc(latest.version)}</span><span class="upd-cur">当前 ${window.U.esc(st.current || '')}</span></div>
        ${notesHtml}
        <div class="upd-prog" id="updProgWrap" style="display:none">
          <div class="progress-track"><div class="progress-fill" id="updProgFill" style="width:0%"></div></div>
          <div class="up-status" id="updProgText"></div>
        </div>
        <div class="upd-actions">
          <button type="button" class="btn btn-primary" id="updPrimaryBtn" data-act="selfupdate-primary">下载并安装</button>
          <button type="button" class="btn btn-ghost" data-act="selfupdate-page">前往 GitHub</button>
          <button type="button" class="btn btn-ghost" id="updDismissBtn" data-act="selfupdate-dismiss">暂不更新</button>
        </div>`,
      onClose: () => { updateModalHandle = null; },
    });
    renderUpdateModalState(st);
  };

  function handleSelfUpdateState(st) {
    const prev = State.selfUpdate;
    State.selfUpdate = st;
    const inAutoCard = State.installScreen && State.installScreen.kind === 'update';
    if (inAutoCard) InstallUI.selfUpdateState(st);
    // 主进程静默检查发现新版本（一次检查结束）时自动弹窗；已点过「暂不更新」的版本不再打扰
    if (prev && prev.checking && !st.checking && st.hasUpdate && !st.error && !st.downloading) {
      const tag = st.latest && st.latest.tag;
      const dismissed = State.settings && State.settings.dismissedUpdateVersion;
      if (tag && tag !== dismissed && tag !== autoShownTag) {
        autoShownTag = tag;
        App.showUpdateModal();
      }
    }
    if (updateModalHandle) renderUpdateModalState(st);
    if (inAutoCard && st.ready && !st.applying) {
      runSelfUpdateApply();
      return;
    }
    if (inAutoCard && st.error && !st.downloading && !st.applying) {
      InstallUI.fail(new Error(st.error));
      return;
    }
    if (prev && prev.downloading && !st.downloading && st.ready) {
      window.Components.toast({ type: 'success', title: '更新包下载完成', text: '点击「重启并安装」完成更新。' });
      if (State.page === 'settings' && !updateModalHandle) renderPage();
    } else if (prev && prev.downloading && !st.downloading && st.error && !updateModalHandle) {
      window.Components.toast({ type: 'error', title: '更新包下载失败', text: st.error });
    } else if (prev && prev.checking && !st.checking && State.page === 'settings' && !updateModalHandle) {
      renderPage();
    } else if (prev && prev.hasUpdate !== st.hasUpdate && State.page === 'settings' && !updateModalHandle) {
      renderPage();
    }
  }

  App.saveSetting = async function (patch, opts = {}) {
    try {
      const prevSource = State.settings && State.settings.downloadSource;
      State.settings = await api.settings.set(patch);
      if (opts.toast) window.Components.toast({ type: 'success', title: '已保存', text: opts.toast });
      if (patch.gameDir) {
        await App.loadVersions(true);
        await loadWorlds(true);
        if (State.page === 'settings') renderPage();
      } else if ((patch.worldTabStyle !== undefined || patch.worldTabRows !== undefined) && State.page === 'settings') {
        renderPage();
      }
      App.applyBrand(State.settings);
      if (window.Sfx) window.Sfx.applySettings(State.settings);
      if (patch.textColorMode !== undefined) App.applyTextColorMode();
      if (patch.downloadSource && patch.downloadSource !== prevSource) {
        const names = { official: 'Mojang 官方源', bmclapi: 'BMCLAPI 镜像（失败自动回退官方 / 阿里云 / 腾讯云）', smart: '智能多源（官方优先，失败自动切换 BMCLAPI / 阿里云 / 腾讯云）' };
        window.Components.toast({ type: 'info', title: '下载源已切换', text: `后续下载将使用${names[patch.downloadSource] || '官方源'}。` });
      }
      return State.settings;
    } catch (err) {
      showError(err, '保存设置失败');
      return State.settings;
    }
  };

  async function refreshJava(force = true) {
    try {
      const list = await api.java.list(force);
      State.java = list || [];
      if (State.page === 'settings') renderPage();
    } catch (err) {
      if (force) showError(err, '检测 Java 失败');
    }
  }

  App.onJavaProgress = function (p) {
    const box = $('#javaProgress');
    let percent = 0;
    if (p.phase === 'download' && p.total) percent = Math.round((p.received / p.total) * 90);
    else if (p.phase === 'extract') percent = 94 + Math.round((p.done / Math.max(p.total, 1)) * 6);
    if (box) {
      box.innerHTML = `<div class="progress-track" style="margin-top:9px"><div class="progress-fill" style="width:${percent}%"></div></div>
        <div class="status-line" style="margin-top:6px">${esc(p.phase === 'extract' ? '正在解压 Java 运行时…' : `正在下载 Java ${p.major}… ${percent}%`)}</div>`;
    }
    if (State.javaToast) {
      State.javaToast.update({
        title: `正在下载 Java ${p.major}`,
        text: p.phase === 'extract' ? '正在解压…' : (p.total ? `${window.U.formatBytes(p.received || 0)} / ${window.U.formatBytes(p.total)}` : '请稍候…'),
        percent,
      });
    }
  };

  async function downloadJava(major) {
    if (State.javaDownloading) {
      window.Components.toast({ type: 'info', title: '正在下载', text: '请等待当前 Java 下载完成。' });
      return;
    }
    State.javaDownloading = true;
    State.javaToast = window.Components.progressToast(`正在下载 Java ${major}`, '从 Adoptium 获取 Temurin JRE…');
    try {
      const result = await api.java.download(major);
      State.javaToast.update({ type: 'success', title: 'Java 下载完成', text: `Java ${major} 已准备好`, percent: 100 });
      setTimeout(() => State.javaToast && State.javaToast.close(), 2600);
      await api.settings.set({ javaPath: result.path });
      State.settings = await api.settings.get();
      await refreshJava(true);
      window.Components.toast({ type: 'success', title: `Java ${major} 就绪`, text: '已设置为当前 Java 运行时。' });
    } catch (err) {
      State.javaToast.update({ type: 'error', title: 'Java 下载失败', text: window.U.errText(err) });
      setTimeout(() => State.javaToast && State.javaToast.close(), 5200);
      showError(err, 'Java 下载失败');
    } finally {
      State.javaDownloading = false;
      State.javaToast = null;
      if (State.page === 'settings') renderPage();
    }
  }

  // ---------------- 首次启用向导 ----------------
  function showOnboarding() {
    if (State.onboardingOpen || State.settings.onboarded) return;
    State.onboardingOpen = true;
    const curSource = State.settings.downloadSource === 'bmclapi' ? 'bmclapi' : 'official';
    const isolation = State.settings.versionIsolation !== false;
    State.onboardingModal = window.Components.modal({
      title: '欢迎使用云杉启动器',
      closeOnBackdrop: false,
      body: `
        <div class="onboard-list">
          <div class="onboard-item">
            <div class="onboard-info"><span class="onboard-name">版本隔离</span></div>
            <button type="button" class="toggle ${isolation ? 'on' : ''}" data-onboard="isolation" aria-label="版本隔离"></button>
          </div>
          <div class="onboard-item">
            <div class="onboard-info"><span class="onboard-name">下载源</span></div>
            <div class="segmented" id="onboardSource">
              <button type="button" data-source="official" class="${curSource === 'official' ? 'active' : ''}">官方源</button>
              <button type="button" data-source="bmclapi" class="${curSource === 'bmclapi' ? 'active' : ''}">镜像源</button>
            </div>
          </div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" data-onboard-ok>开始使用</button>
        </div>`,
      onMount(card, close) {
        let selSource = curSource;
        card.querySelectorAll('[data-onboard]').forEach((btn) => {
          btn.addEventListener('click', () => btn.classList.toggle('on'));
        });
        card.querySelectorAll('#onboardSource [data-source]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selSource = btn.dataset.source;
            card.querySelectorAll('#onboardSource [data-source]').forEach((b) => b.classList.toggle('active', b === btn));
          });
        });
        card.querySelector('[data-onboard-ok]').addEventListener('click', async () => {
          const patch = {
            onboarded: true,
            versionIsolation: card.querySelector('[data-onboard="isolation"]').classList.contains('on'),
            autoDownloadJava: false,
            downloadSource: selSource,
          };
          close();
          await App.saveSetting(patch);
        });
      },
      onClose() { State.onboardingOpen = false; State.onboardingModal = null; },
    });
  }
  App.showOnboarding = showOnboarding;

  // ---------------- 圆角下拉框（替换原生 select 弹层） ----------------
  function enhanceSelects(root) {
    if (!root) return;
    root.querySelectorAll('select.input').forEach((sel) => {
      if (sel.dataset.enhanced === '1' || !sel.parentNode) return;
      sel.dataset.enhanced = '1';
      const wrap = document.createElement('div');
      wrap.className = 'cselect';
      if (sel.style.maxWidth) wrap.style.maxWidth = sel.style.maxWidth;
      if (sel.style.width) wrap.style.width = sel.style.width;
      sel.parentNode.insertBefore(wrap, sel);
      wrap.appendChild(sel);
      sel.classList.add('cselect-native');
      sel.removeAttribute('style');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cselect-btn input';
      btn.innerHTML = '<span class="cselect-label"></span><span class="cselect-arrow" data-icon="chevronDown" data-icon-size="15"></span>';
      const menu = document.createElement('div');
      menu.className = 'cselect-menu';
      wrap.appendChild(btn);
      wrap.appendChild(menu);
      // data-search="1"：选项多（如种子地图的版本列表）时在菜单顶部显示搜索框
      const searchable = sel.dataset.search === '1';
      const sync = () => {
        const opt = sel.options[sel.selectedIndex];
        btn.querySelector('.cselect-label').textContent = opt ? opt.textContent : '';
        btn.disabled = Boolean(sel.disabled);
        const head = searchable ? '<input type="text" class="cselect-search" placeholder="输入关键字筛选…" spellcheck="false" autocomplete="off">' : '';
        menu.innerHTML = head + Array.from(sel.options).map((o, i) => `<button type="button" class="cselect-opt ${i === sel.selectedIndex ? 'active' : ''}" data-idx="${i}">${window.U.esc(o.textContent)}</button>`).join('');
      };
      sync();
      wrap._syncSelect = sync;
      window.mountIcons(btn.querySelector('.cselect-arrow'));
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('.cselect.open').forEach((w) => { if (w !== wrap) w.classList.remove('open'); });
        const opening = !wrap.classList.contains('open');
        wrap.classList.toggle('open');
        if (opening && searchable) {
          const box = menu.querySelector('.cselect-search');
          if (box) {
            box.value = '';
            menu.querySelectorAll('.cselect-opt').forEach((b) => { b.style.display = ''; });
            box.focus();
            const act = menu.querySelector('.cselect-opt.active');
            if (act) menu.scrollTop = Math.max(0, act.offsetTop - menu.clientHeight / 2);
          }
        }
      });
      if (searchable) {
        menu.addEventListener('input', (e) => {
          const box = e.target.closest ? e.target.closest('.cselect-search') : null;
          if (!box) return;
          const q = box.value.trim().toLowerCase();
          menu.querySelectorAll('.cselect-opt').forEach((b) => {
            b.style.display = !q || b.textContent.toLowerCase().includes(q) ? '' : 'none';
          });
        });
        menu.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') wrap.classList.remove('open');
        });
      }
      menu.addEventListener('click', (e) => {
        e.stopPropagation();
        const b = e.target.closest('.cselect-opt');
        if (!b) return;
        const i = Number(b.dataset.idx);
        wrap.classList.remove('open');
        if (sel.selectedIndex !== i) {
          sel.selectedIndex = i;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        sync();
      });
      sel.addEventListener('change', sync);
    });
  }

  // ---------------- Accounts ----------------

  async function refreshAccounts() {
    try {
      const prevUnlock = isAuroraUnlocked();
      State.accounts = await api.auth.accounts();
      App.renderShell();
      if (State.accountModal) State.accountModal.renderList();
      if (isAuroraUnlocked() !== prevUnlock) {
        if (State.settings) App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
        if (State.page === 'settings') renderPage();
      }
    } catch (err) {
      showError(err, '读取账号失败');
    }
  }

  App.onAuthEvent = function (ev) {
    if (!ev) return;
    if (ev.type === 'avatars-updated') {
      refreshAccounts().then(() => { if (State.accountModal) State.accountModal.renderPanel(); });
      return;
    }
    if (ev.type === 'code') {
      State.msFlow = ev;
      if (State.accountModal) State.accountModal.renderPanel();
      window.Components.toast({ type: 'info', title: '登录代码已生成', text: `在浏览器输入 ${ev.userCode} 完成授权。` });
    } else if (ev.type === 'progress') {
      const status = $('#msStatus');
      if (status) status.innerHTML = `<span class="spinner" style="width:12px;height:12px"></span> ${esc(ev.message || '')}`;
    } else if (ev.type === 'done') {
      State.msFlow = null;
      State.msBrowser = false;
      window.Components.toast({ type: 'success', title: '登录成功', text: `${ev.account ? ev.account.name : ''} 已添加。` });
      refreshAccounts().then(() => { if (State.accountModal) State.accountModal.closeAfterSuccess(); });
    } else if (ev.type === 'error') {
      State.msFlow = null;
      State.msBrowser = false;
      if (ev.code === 'PASSWORD_LOGIN_REQUIRED') {
        App.showMsPasswordGuide();
      } else {
        window.Components.toast({ type: 'error', title: '登录失败', text: ev.message || '未知错误' });
      }
      if (State.accountModal) State.accountModal.renderPanel();
    } else if (ev.type === 'cancelled') {
      State.msFlow = null;
      State.msBrowser = false;
      if (State.accountModal) State.accountModal.renderPanel();
    }
  };

  // 微软设备码登录遇到「邮箱验证码 / 免密码」登录时会返回 invalid_grant，
  // 此时弹出分步指引，让用户改用内嵌登录窗口（完整浏览器会话，支持免密码登录）。
  App.showMsPasswordGuide = function showMsPasswordGuide() {
    window.Components.modal({
      title: '设备码登录不支持免密码登录',
      sub: '刚才微软拒绝了这次登录：设备码流程只支持账号密码，不支持「邮箱验证码 / 免密码」方式。',
      body: `<div class="ms-guide">
          <ol class="ms-guide-steps">
            <li>点击下方 <b>「用内嵌窗口登录」</b>，启动器会弹出微软官方登录窗口。</li>
            <li>在窗口里照常选择 <b>「邮箱验证码」</b>（免密码）或密码登录，并完成验证。</li>
            <li>登录成功后窗口会自动关闭，账号自动添加到启动器里。</li>
          </ol>
          <p class="form-hint">内嵌登录窗口是完整的微软官方登录页面，启动器同样看不到也不会保存你的密码。</p>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-ms-guide-ok>知道了</button>
          <button class="btn btn-primary" data-ms-guide-browser>用内嵌窗口登录</button>
        </div>`,
      onMount(card, close) {
        card.querySelector('[data-ms-guide-ok]').addEventListener('click', () => close());
        card.querySelector('[data-ms-guide-browser]').addEventListener('click', () => {
          close();
          setTimeout(() => {
            const btn = document.querySelector('[data-aact="ms-browser-start"]');
            if (btn) btn.click();
          }, 150);
        });
      },
    });
  };

  App.openAccountModal = function (initialTab = 'microsoft') {
    if (State.accountModal) {
      State.accountModal.setTab(initialTab);
      return;
    }
    let activeTab = initialTab;
    let modal = null;
    let closeFn = null;

    function panelHtml() {
      if (activeTab === 'microsoft') {
        if (State.msBrowser) {
          return `<div class="device-code-box">
            <div class="status-line" id="msStatus"><span class="spinner" style="width:12px;height:12px"></span> 已打开微软登录窗口，请在弹出的窗口中完成登录…</div>
            <p class="form-hint ms-password-hint">支持<b>邮箱验证码（免密码）</b>和<b>账号密码</b>两种登录方式，完成授权后窗口会自动关闭并返回启动器。</p>
            <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center">
              <button class="btn btn-ghost btn-sm" data-aact="ms-browser-cancel">取消登录</button>
            </div>
          </div>`;
        }
        if (State.msFlow) {
          return `<div class="device-code-box">
            <div class="device-code">${esc(State.msFlow.userCode)}</div>
            <div class="status-line" id="msStatus"><span class="spinner" style="width:12px;height:12px"></span> 等待你在浏览器中完成登录…</div>
            <p class="form-hint ms-password-hint">设备码方式不支持邮箱验证码 / 免密码登录，请使用<b>账号密码</b>（登录页点「登录选项」→「使用密码」）；免密码账号请改用内嵌登录窗口。</p>
            <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center">
              <button class="btn btn-soft btn-sm" data-aact="ms-open">打开登录页面</button>
              <button class="btn btn-ghost btn-sm" data-aact="ms-copy">复制代码</button>
              <button class="btn btn-ghost btn-sm" data-aact="ms-cancel">取消</button>
            </div>
          </div>`;
        }
        return `<p class="form-hint" style="margin:0 0 10px">点击「使用微软账号登录」会在启动器内弹出微软官方登录窗口，支持<b>邮箱验证码（免密码）</b>、<b>账号密码</b>等方式，授权完成后自动返回启动器。</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button class="btn btn-primary btn-lg" data-aact="ms-browser-start">使用微软账号登录</button>
            <button class="btn btn-ghost btn-sm" data-aact="ms-start">改用设备码登录</button>
          </div>
          <p class="form-hint">登录全程在微软官方页面完成，启动器只会获得 Xbox Live 授权，不会接触你的密码。首次登录可能需要创建 Xbox 档案。</p>`;
      }
      if (activeTab === 'authlib') {
        const last = State.accounts.accounts.find((a) => a.type === 'authlib');
        return `<div class="form-field"><label class="form-label">服务器地址</label>
            <input class="input" id="authlibServer" placeholder="https://littleskin.cn/api/yggdrasil" value="${window.U.attr(last ? last.authlibServer : '')}">
          </div>
          <div class="form-field"><label class="form-label">用户名 / 邮箱</label><input class="input" id="authlibUser" placeholder="你的外置登录用户名"></div>
          <div class="form-field"><label class="form-label">密码</label><input class="input" id="authlibPass" type="password" placeholder="密码只用于本次登录"></div>
          <div class="authlib-actions">
            <button class="btn btn-primary" data-aact="authlib-login">登录 Authlib</button>
            <button class="btn btn-soft" data-aact="authlib-littleskin" title="自动填入 LittleSkin 的 Yggdrasil 服务器地址">填入 LittleSkin 模板</button>
          </div>
          <p class="form-hint">登录成功后会自动下载 authlib-injector 并在启动时注入。支持 LittleSkin 等 Yggdrasil 服务端；点击「填入 LittleSkin 模板」可一键填写服务器地址。</p>
          <div id="authlibStatus"></div>`;
      }
      return `<div class="form-field"><label class="form-label">离线用户名</label>
          <input class="input" id="offlineName" placeholder="3-16 位字母、数字或下划线" maxlength="16">
        </div>
        <button class="btn btn-primary" data-aact="offline-create">创建离线账号</button>
        <p class="form-hint">离线账号不会验证密码，仅用于单机或离线服务器。请勿用于盗版服务器。</p>`;
    }

    function renderPanel() {
      if (!modal) return;
      const tabs = modal.card.querySelector('#accountTabs');
      if (tabs) {
        $$('button', tabs).forEach((b) => b.classList.toggle('active', b.dataset.atab === activeTab));
      }
      const panel = modal.card.querySelector('#accountPanel');
      if (panel) panel.innerHTML = panelHtml();
      window.mountIcons(modal.card);
      renderList();
    }

    function renderList() {
      if (!modal) return;
      const list = modal.card.querySelector('#accountList');
      if (!list) return;
      const accounts = State.accounts.accounts || [];
      if (!accounts.length) {
        list.innerHTML = '';
        return;
      }
      list.innerHTML = accounts.map((a) => `<div class="account-row ${a.id === State.accounts.activeId ? 'active' : ''}">
        <span class="avatar">${a.avatarUrl ? `<img src="${window.U.attr(a.avatarUrl)}" alt="">` : `<span class="avatar-letter">${esc((a.name || '?')[0].toUpperCase())}</span>`}</span>
        <span class="account-row-main">
          <span class="account-row-name">${esc(a.name)}</span>
          <span class="account-row-type">${esc(typeLabel(a.type))}${a.id === State.accounts.activeId ? ' · 当前使用' : ''}</span>
        </span>
        ${a.id === State.accounts.activeId ? '' : `<button class="btn btn-soft btn-sm" data-aact="use" data-id="${window.U.attr(a.id)}">使用</button>`}
        ${a.type !== 'offline' ? `<button class="btn btn-ghost btn-sm" data-aact="refresh" data-id="${window.U.attr(a.id)}">刷新</button>` : ''}
        <button class="btn btn-danger btn-sm" data-aact="remove" data-id="${window.U.attr(a.id)}">删除</button>
      </div>`).join('');
    }

    async function handleAction(act, id) {
      if (act === 'ms-browser-start') {
        if (State.msBrowser) return;
        State.msBrowser = true;
        renderPanel();
        try {
          await api.auth.microsoftBrowser();
        } catch (err) {
          State.msBrowser = false;
          renderPanel();
          showError(err, '打开微软登录窗口失败');
        }
      } else if (act === 'ms-browser-cancel') {
        try { await api.auth.microsoftBrowserCancel(); } catch { /* 忽略 */ }
        State.msBrowser = false;
        renderPanel();
      } else if (act === 'ms-start') {
        try {
          const flow = await api.auth.microsoftStart();
          State.msFlow = flow;
          renderPanel();
          if (flow.verificationUri) api.shell.external(flow.verificationUri);
        } catch (err) { showError(err, '获取登录代码失败'); }
      } else if (act === 'ms-open') {
        if (State.msFlow) api.shell.external(State.msFlow.verificationUri || 'https://www.microsoft.com/link');
      } else if (act === 'ms-copy') {
        if (State.msFlow) {
          await window.U.copyText(State.msFlow.userCode);
          window.Components.toast({ type: 'success', title: '已复制', text: State.msFlow.userCode });
        }
      } else if (act === 'ms-cancel') {
        await api.auth.microsoftCancel();
        State.msFlow = null;
        renderPanel();
      } else if (act === 'authlib-littleskin') {
        const serverInput = modal.card.querySelector('#authlibServer');
        const userInput = modal.card.querySelector('#authlibUser');
        const passInput = modal.card.querySelector('#authlibPass');
        if (serverInput) {
          serverInput.value = 'https://littleskin.cn/api/yggdrasil';
          serverInput.classList.add('input-filled');
          setTimeout(() => serverInput.classList.remove('input-filled'), 1000);
        }
        if (userInput) {
          userInput.placeholder = 'LittleSkin 用户名 / 邮箱';
          if (!userInput.value) userInput.focus();
        }
        if (passInput) passInput.placeholder = 'LittleSkin 密码（只用于本次登录）';
        window.Components.toast({ type: 'success', title: '已填入 LittleSkin 模板', text: '服务器地址：https://littleskin.cn/api/yggdrasil' });
      } else if (act === 'authlib-login') {
        const server = modal.card.querySelector('#authlibServer').value.trim();
        const username = modal.card.querySelector('#authlibUser').value.trim();
        const password = modal.card.querySelector('#authlibPass').value;
        const status = modal.card.querySelector('#authlibStatus');
        if (!server || !username || !password) {
          window.Components.toast({ type: 'info', title: '请填写完整', text: '服务器、用户名和密码都需要填写。' });
          return;
        }
        status.innerHTML = `<div class="status-line" style="margin-top:8px"><span class="spinner" style="width:12px;height:12px"></span> 正在登录 ${esc(server)}…</div>`;
        try {
          await api.auth.authlib({ server, username, password });
          await refreshAccounts();
          window.Components.toast({ type: 'success', title: 'Authlib 登录成功', text: username });
          closeAfterSuccess();
        } catch (err) {
          status.innerHTML = `<div class="status-line" style="margin-top:8px;color:#a4443e">${esc(window.U.errText(err))}</div>`;
          showError(err, 'Authlib 登录失败');
        }
      } else if (act === 'offline-create') {
        const name = modal.card.querySelector('#offlineName').value.trim();
        try {
          await api.auth.offline(name);
          await refreshAccounts();
          window.Components.toast({ type: 'success', title: '离线账号已创建', text: name });
          closeAfterSuccess();
        } catch (err) { showError(err, '创建离线账号失败'); }
      } else if (act === 'use') {
        try {
          State.accounts = await api.auth.setActive(id);
          App.renderShell();
          renderPanel();
          window.Components.toast({ type: 'success', title: '已切换账号', text: (State.accounts.active || {}).name || '' });
        } catch (err) { showError(err, '切换账号失败'); }
      } else if (act === 'refresh') {
        try {
          State.accounts = await api.auth.refresh(id);
          App.renderShell();
          renderPanel();
          window.Components.toast({ type: 'success', title: '登录已刷新' });
        } catch (err) { showError(err, '刷新登录失败'); }
      } else if (act === 'remove') {
        const target = State.accounts.accounts.find((a) => a.id === id);
        const ok = await window.Components.confirm({
          title: '删除账号',
          text: `确定删除账号「${target ? target.name : ''}」吗？不会删除游戏文件。`,
          okText: '删除',
          danger: true,
        });
        if (!ok) return;
        try {
          State.accounts = await api.auth.remove(id);
          App.renderShell();
          renderPanel();
          window.Components.toast({ type: 'info', title: '账号已删除' });
        } catch (err) { showError(err, '删除账号失败'); }
      }
    }

    function closeAfterSuccess() {
      setTimeout(() => closeFn && closeFn(), 550);
    }

    modal = window.Components.modal({
      title: '账号',
      sub: '登录正版账号，或使用 Authlib 外置登录 / 离线账号。',
      body: `<div class="segmented" id="accountTabs">
          <button data-atab="microsoft" class="${activeTab === 'microsoft' ? 'active' : ''}">微软正版</button>
          <button data-atab="authlib" class="${activeTab === 'authlib' ? 'active' : ''}">Authlib</button>
          <button data-atab="offline" class="${activeTab === 'offline' ? 'active' : ''}">离线</button>
        </div>
        <div id="accountPanel" style="margin-top:14px"></div>
        <div class="modal-section-title">已保存的账号</div>
        <div id="accountList" class="account-list"></div>`,
      width: 'wide',
      onMount(card, close) {
        closeFn = close;
        card.querySelector('#accountTabs').addEventListener('click', (e) => {
          const b = e.target.closest('[data-atab]');
          if (!b) return;
          activeTab = b.dataset.atab;
          renderPanel();
        });
        card.addEventListener('click', (e) => {
          const b = e.target.closest('[data-aact]');
          if (!b) return;
          handleAction(b.dataset.aact, b.dataset.id);
        });
      },
      onClose() {
        State.accountModal = null;
      },
    });

    renderPanel();
    State.accountModal = {
      renderPanel,
      renderList,
      closeAfterSuccess,
      setTab(tab) { activeTab = tab; renderPanel(); },
      close() { if (closeFn) closeFn(); },
    };
  };

  // ---------------- 新式菜单：可旋转 3D 玩家模型 / 日历与游玩记录 / 衣柜（皮肤与 YSM） ----------------

  const nhPad2 = (n) => String(n).padStart(2, '0');

  function nhTodayParts() {
    const d = new Date();
    return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
  }

  App.renderNewHomeCalendar = function () {
    const el = $('#nhCalendar');
    if (!el) return;
    el.innerHTML = window.Pages.newHomeCalendar(App);
    window.mountIcons(el);
  };

  function nhLayers3dOn() { return Boolean(State.settings && State.settings.skinLayers3d); }
  function nhAutoRotateOn() { return !State.settings || State.settings.nhAutoRotate !== false; }
  function isOfflineAccount() {
    const acc = State.accounts && State.accounts.active;
    return !acc || acc.type === 'offline';
  }

  App.updateNewHomeUI = function () {
    if (State.page !== 'home' || !document.getElementById('nhCanvas')) return;
    const cal = $('#nhCalendar');
    if (cal) { cal.innerHTML = window.Pages.newHomeCalendar(App); window.mountIcons(cal); }
    const acts = $('#nhActions');
    if (acts) { acts.innerHTML = window.Pages.newHomeActions(App); window.mountIcons(acts); }
    const nh = State.newHome || {};
    const ctx = nh.ctx;
    const acc = State.accounts && State.accounts.active;
    const ysm = Boolean(ctx && ctx.ysm && ctx.ysm.hasYsm);
    const nameEl = $('#nhPlayerName');
    if (nameEl) nameEl.textContent = (acc && acc.name) || (ctx && ctx.accountName) || (State.selectedVersion || '玩家');
    const subEl = $('#nhPlayerSub');
    if (subEl) {
      if (!ctx) {
        subEl.textContent = nh.error || '正在读取玩家模型…';
      } else if (ysm) {
        const models = ctx.ysm.models || [];
        const m = models.find((x) => x.id === ctx.ysm.selected) || models[0];
        subEl.textContent = m ? `YesSteveModel · ${m.name}` : 'YesSteveModel · 还没有 YSM 模型';
      } else if (ctx.currentSkin) {
        subEl.textContent = ctx.currentSkin.source === 'account' ? '账号当前皮肤' : `衣柜 · ${ctx.currentSkin.name || '我的皮肤'}`;
      } else {
        subEl.textContent = '默认皮肤（可在衣柜里导入皮肤 PNG）';
      }
    }
    const rotLabel = $('#nhRotateLabel');
    const rotBtn = $('#nhRotateBtn');
    const rotOn = nhAutoRotateOn();
    if (rotLabel) rotLabel.textContent = `自动旋转：${rotOn ? '开' : '关'}`;
    if (rotBtn) rotBtn.setAttribute('aria-pressed', String(rotOn));
  };

  function nhModelSignature(ctx) {
    if (!ctx) return 'none';
    const ysm = ctx.ysm && ctx.ysm.hasYsm;
    if (ysm) {
      const models = ctx.ysm.models || [];
      const m = models.find((x) => x.id === ctx.ysm.selected) || models[0];
      return `ysm:${ctx.ysm.launcherStyle ? 'l' : 'i'}:${ctx.ysm.dir}:${m ? m.id : 'EMPTY'}`;
    }
    const cs = ctx.currentSkin;
    const l3 = nhLayers3dOn() ? '3d' : 'std';
    if (cs && cs.dataUrl) return `skin:${l3}:${cs.source}:${cs.variant}:${cs.file || ''}:${cs.dataUrl.length}:${String(cs.dataUrl).slice(120, 160)}`;
    return `skin:${l3}:default`;
  }

  async function nhLoadYsmData(id, scope) {
    const nh = State.newHome;
    const vid = State.selectedVersion || '';
    const key = `${vid}::${scope || ''}::${id}`;
    if (nh.ysmData[key]) return nh.ysmData[key];
    const data = await api.wardrobe.ysmData(vid, id);
    nh.ysmData[key] = data;
    return data;
  }

  function nhShowFallback(fb, info) {
    if (!fb) return;
    if (!info) { fb.hidden = true; fb.innerHTML = ''; return; }
    fb.hidden = false;
    fb.innerHTML = `<div class="nh-fallback-card">
        <span class="nh-fallback-ic" data-icon="${attr(info.icon || 'info')}" data-icon-size="34"></span>
        <div class="nh-fallback-title">${esc(info.title || '')}</div>
        <div class="nh-fallback-text">${esc(info.text || '')}</div>
      </div>`;
    window.mountIcons(fb);
  }

  App.mountNewHomeModel = async function () {
    if (State.page !== 'home' || !(State.settings && State.settings.newHomeMenu)) return;
    const canvas = document.getElementById('nhCanvas');
    if (!canvas) return;
    const nh = State.newHome;
    const ctx = nh.ctx;
    const sig = nhModelSignature(ctx);
    if (nh.viewer && nh.viewerKey === sig) return;
    if (nh.viewer) { try { nh.viewer.destroy(); } catch { /* ignore */ } nh.viewer = null; }
    nh.viewerKey = '';
    const fb = document.getElementById('nhFallback');
    if (fb) { fb.hidden = true; fb.textContent = ''; }
    if (!window.Model3D) return;
    let spec = null;
    let fallbackInfo = null;
    try {
      const ysm = ctx && ctx.ysm;
      if (ysm && ysm.hasYsm) {
        const models = ysm.models || [];
        const m = models.find((x) => x.id === ysm.selected) || models[0];
        if (m) {
          const data = await nhLoadYsmData(m.id, ysm.launcherStyle ? 'launcher' : 'instance');
          if (data && data.kind === 'ysm') {
            fallbackInfo = {
              icon: 'lock',
              title: m.name || '加密 YSM 模型',
              text: `${m.author ? `${m.author} · ` : ''}这是加密的 .ysm 模型，启动器里无法预览 3D 外观；进入游戏后会由 YesSteveModel 正常显示。`,
            };
          } else if (data && data.geometry && data.texture) {
            spec = { kind: 'bedrock', geometry: data.geometry, texture: data.texture };
          } else if (data && data.texture) {
            fallbackInfo = { icon: 'alert', title: m.name || 'YSM 模型', text: '缺少可用的模型几何文件（ysm.json / main.json），无法预览 3D 模型。' };
          } else {
            fallbackInfo = { icon: 'alert', title: m.name || 'YSM 模型', text: '没有可读取的模型文件，无法预览 3D 模型。' };
          }
        } else {
          fallbackInfo = { icon: 'box', title: '还没有 YSM 模型', text: '打开衣柜，点「添加 YSM 模型」导入 .ysm / .zip 或模型文件夹。' };
        }
      } else if (ctx && ctx.currentSkin && ctx.currentSkin.dataUrl) {
        spec = { kind: 'skin', texture: ctx.currentSkin.dataUrl, slim: ctx.currentSkin.variant === 'slim', layers3d: nhLayers3dOn() };
      } else {
        spec = { kind: 'skin', texture: window.Model3D.defaultSkinDataUrl(), slim: false, layers3d: nhLayers3dOn() };
      }
    } catch (err) {
      fallbackInfo = { icon: 'alert', title: '读取玩家模型失败', text: window.U.errText(err) };
    }
    if (State.page !== 'home' || !(State.settings && State.settings.newHomeMenu)) return;
    if (!spec) {
      canvas.hidden = true;
      nhShowFallback(fb, fallbackInfo || { icon: 'info', title: '暂无 3D 模型预览', text: '当前没有可显示的玩家模型。' });
      nh.viewerKey = sig;
      return;
    }
    canvas.hidden = false;
    const mountCanvas = canvas;
    nh.viewerKey = sig;
    const viewer = window.Model3D.mount(mountCanvas, spec, {
      autoRotate: nhAutoRotateOn(),
      onState(st) {
        if (st && st.error) {
          mountCanvas.hidden = true;
          nhShowFallback(document.getElementById('nhFallback'), st.error === 'no-webgl'
            ? { icon: 'monitor', title: '无法启用 WebGL', text: '当前环境不能显示 3D 模型，玩家皮肤与衣柜仍可正常使用。' }
            : { icon: 'alert', title: '模型无法显示', text: '模型纹理或几何数据无法解析，不能显示 3D 模型。' });
        }
      },
    });
    nh.viewer = viewer;
    if (viewer && viewer.setAuto) viewer.setAuto(nhAutoRotateOn());
  };

  App.refreshNewHome = async function () {
    if (State.page !== 'home' || !(State.settings && State.settings.newHomeMenu)) return;
    const nh = (State.newHome = State.newHome || {});
    if (!nh.month || !/^\d{4}-\d{2}$/.test(nh.month)) {
      const t = nhTodayParts();
      nh.month = `${t.y}-${nhPad2(t.m)}`;
      if (!nh.selectedDate) nh.selectedDate = `${nh.month}-${nhPad2(t.d)}`;
    }
    try {
      const vid = State.selectedVersion || '';
      const [ctx, log] = await Promise.all([
        api.wardrobe.context(vid),
        api.playlog.summary().catch(() => ({ days: {} })),
      ]);
      if (State.page !== 'home' || !(State.settings && State.settings.newHomeMenu)) return;
      nh.ctx = ctx;
      nh.playLog = log || { days: {} };
      nh.error = '';
      App.updateNewHomeUI();
      await App.mountNewHomeModel();
    } catch (err) {
      nh.error = window.U.errText(err);
      App.updateNewHomeUI();
    }
  };

  App.refreshNewHomeCalendarOnly = async function () {
    if (State.page !== 'home' || !(State.settings && State.settings.newHomeMenu)) return;
    try {
      const log = await api.playlog.summary();
      if (State.newHome) State.newHome.playLog = log || { days: {} };
      App.renderNewHomeCalendar();
    } catch { /* ignore */ }
  };

  App.enterNewHome = function () {
    const nh = (State.newHome = State.newHome || {});
    if (!nh.month || !/^\d{4}-\d{2}$/.test(nh.month)) {
      const t = nhTodayParts();
      nh.month = `${t.y}-${nhPad2(t.m)}`;
      if (!nh.selectedDate) nh.selectedDate = `${nh.month}-${nhPad2(t.d)}`;
    }
    App.updateNewHomeUI();
    App.refreshNewHome();
  };

  App.importWardrobeSkin = async function () {
    try {
      const file = await api.dialog.skin();
      if (!file) return;
      const base = String(file.path || '').split(/[\\/]/).pop().replace(/\.png$/i, '');
      const modal = window.Components.modal({
        title: '添加衣柜衣服',
        sub: '导入皮肤 PNG',
        body: `<div class="wd-import-form">
            <div class="wd-import-preview"><img src="${attr(file.dataUrl)}" alt=""></div>
            <div class="wd-import-fields">
              <label class="form-label">衣服名称</label>
              <input class="input" id="wdSkinName" maxlength="40" value="${attr(base)}">
              <label class="form-label" style="margin-top:10px">手臂模型</label>
              <select class="input" id="wdSkinVariant" style="height:36px">
                <option value="classic">经典（Steve，4 像素手臂）</option>
                <option value="slim">纤细（Alex，3 像素手臂）</option>
              </select>
              <div class="form-hint" style="margin-top:8px">${esc(file.width)}×${esc(file.height)} PNG · ${esc(window.U.formatBytes(file.size || 0))}</div>
            </div>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" id="wdSkinCancel">取消</button>
            <button type="button" class="btn btn-primary" id="wdSkinOk">添加到衣柜并使用</button>
          </div>`,
      });
      modal.card.querySelector('#wdSkinCancel').addEventListener('click', () => modal.close());
      modal.card.querySelector('#wdSkinOk').addEventListener('click', async () => {
        const name = (modal.card.querySelector('#wdSkinName').value || '').trim();
        const variant = modal.card.querySelector('#wdSkinVariant').value;
        try {
          const r = await api.wardrobe.importSkin({ filePath: file.path, name, variant });
          modal.close();
          await App.refreshNewHome();
          window.Components.toast({ type: 'success', title: '已添加到衣柜', text: `${name || (r && r.name) || '皮肤'} 已换上，可在衣柜里随时更换。` });
        } catch (err) {
          showError(err, '导入皮肤失败');
        }
      });
    } catch (err) {
      showError(err, '读取皮肤文件失败');
    }
  };

  App.handleWardrobeAdd = function () {
    const ctx = State.newHome && State.newHome.ctx;
    if (ctx && ctx.ysm && ctx.ysm.hasYsm) {
      const modal = window.Components.modal({
        title: '添加 YSM 模型',
        sub: ctx.ysm.launcherStyle ? '导入到启动器数据目录的 wardrobe/ysm/custom' : '导入到当前实例的 config/yes_steve_model/custom',
        body: `<div class="status-line" style="margin-bottom:12px">支持 .ysm 加密模型、.zip 模型包或模型文件夹（含 ysm.json / main.json）。</div>
          <div class="wd-import-choices">
            <button type="button" class="btn btn-soft" data-ysm-mode="file">选择 .ysm / .zip 文件</button>
            <button type="button" class="btn btn-ghost" data-ysm-mode="folder">选择模型文件夹</button>
          </div>`,
      });
      modal.card.querySelectorAll('[data-ysm-mode]').forEach((b) => b.addEventListener('click', async () => {
        try {
          const r = await api.wardrobe.importYsm({ versionId: State.selectedVersion || '', mode: b.dataset.ysmMode });
          if (!r || r.canceled) return;
          modal.close();
          State.newHome.ysmData = {};
          await App.refreshNewHome();
          window.Components.toast({ type: 'success', title: 'YSM 模型已导入', text: `已导入：${(r.imported || []).join('、')}` });
        } catch (err) {
          showError(err, '导入 YSM 模型失败');
        }
      }));
      return;
    }
    App.importWardrobeSkin();
  };

  App.openWardrobe = async function () {
    if (!State.newHome) State.newHome = { ctx: null, playLog: null, month: '', selectedDate: '', viewer: null, viewerKey: '', ysmData: {}, error: '' };
    if (!State.newHome.ctx) {
      await App.refreshNewHome();
      if (!State.newHome.ctx) {
        try { State.newHome.ctx = await api.wardrobe.context(State.selectedVersion || ''); } catch (err) { showError(err, '读取衣柜失败'); return; }
      }
    }
    const st = { busy: false, modal: null };
    const renderBody = async () => {
      const c = State.newHome.ctx || {};
      const ysmOn = Boolean(c.ysm && c.ysm.hasYsm);
      const body = st.modal && st.modal.card.querySelector('.modal-body');
      if (!body) return;
      const sub = st.modal.card.querySelector('.modal-sub');
      if (sub) {
        sub.style.display = '';
        sub.textContent = ysmOn
          ? `YesSteveModel · 共 ${(c.ysm.models || []).length} 个 YSM 模型 · 点击模型即可更换`
          : `共 ${(c.skins || []).length} 件衣柜皮肤 · 双击皮肤即可更换`;
      }
      if (ysmOn) {
        const models = c.ysm.models || [];
        const ysmAddTile = `<button type="button" class="wd-tile wd-add" data-wd-ysm-add>
            <span class="wd-thumb"><span class="wd-ph" data-icon="plus" data-icon-size="30"></span></span>
            <span class="wd-name">添加 YSM 模型</span>
            <span class="wd-meta">导入 .ysm / .zip 或模型文件夹</span>
          </button>`;
        const tiles = (models.length
          ? models.map((m) => `<button type="button" class="wd-tile ${m.id === c.ysm.selected ? 'active' : ''}" data-wd-ysm="${attr(m.id)}" title="${attr(m.name)}">
              <span class="wd-thumb" data-yd-thumb="${attr(m.id)}"><span class="wd-ph" data-icon="box" data-icon-size="30"></span></span>
              <span class="wd-name">${esc(m.name)}</span>
              <span class="wd-meta">${esc(m.author || (m.kind === 'ysm' ? '加密 .ysm' : m.kind === 'zip' ? 'ZIP 模型包' : '模型文件夹'))}</span>
            </button>`).join('')
          : `<div class="panel" style="grid-column:1/-1">${window.Components.empty('box', '还没有 YSM 模型', c.ysm.launcherStyle ? '点下面的「添加 YSM 模型」或上面的导入按钮，模型会被放进启动器数据目录的 wardrobe/ysm/custom。' : '点右下的「添加 YSM 模型」或上面的导入按钮，模型会被放进当前实例的 config/yes_steve_model/custom。')}</div>`) + ysmAddTile;
        body.innerHTML = `<div class="wd-toolbar">
            <button type="button" class="btn btn-soft btn-sm" data-wd-import="file"><span data-icon="plus" data-icon-size="14"></span> 导入 .ysm / .zip</button>
            <button type="button" class="btn btn-ghost btn-sm" data-wd-import="folder"><span data-icon="folderPlus" data-icon-size="14"></span> 导入模型文件夹</button>
            <span class="wd-hint">${c.ysm.launcherStyle ? 'YSM 样式（实验性）· 模型保存在启动器数据目录' : (c.ysm.modJar ? '已检测到 YesSteveModel 模组' : '已检测到 YSM 模型文件夹')} · ${esc(c.ysm.dir || '')}</span>
          </div>
          <div class="wd-grid">${tiles}</div>`;
        window.mountIcons(body);
        body.querySelectorAll('[data-wd-import]').forEach((b) => b.addEventListener('click', async () => {
          if (st.busy) return;
          st.busy = true;
          try {
            const r = await api.wardrobe.importYsm({ versionId: State.selectedVersion || '', mode: b.dataset.wdImport });
            if (!r || r.canceled) return;
            State.newHome.ysmData = {};
            await App.refreshNewHome();
            window.Components.toast({ type: 'success', title: 'YSM 模型已导入', text: `已导入：${(r.imported || []).join('、')}` });
            await renderBody();
          } catch (err) {
            showError(err, '导入 YSM 模型失败');
          } finally {
            st.busy = false;
          }
        }));
        body.querySelectorAll('[data-wd-ysm-add]').forEach((t) => t.addEventListener('click', () => {
          if (st.busy) return;
          if (st.modal) st.modal.close();
          App.handleWardrobeAdd();
        }));
        body.querySelectorAll('[data-wd-ysm]').forEach((t) => t.addEventListener('click', async () => {
          if (st.busy) return;
          st.busy = true;
          try {
            await api.wardrobe.selectYsm(State.selectedVersion || '', t.dataset.wdYsm);
            if (st.modal) st.modal.close();
            await App.refreshNewHome();
            window.Components.toast({ type: 'success', title: '已更换 YSM 模型', text: '' });
          } catch (err) {
            showError(err, '更换模型失败');
          } finally {
            st.busy = false;
          }
        }));
        for (const m of models) {
          const box = body.querySelector(`[data-yd-thumb="${cssEscape(m.id)}"]`);
          if (!box) continue;
          try {
            let thumb = '';
            if (m.kind !== 'ysm') {
              const data = await api.wardrobe.ysmData(State.selectedVersion || '', m.id);
              if (data && data.geometry && data.texture && window.Model3D) {
                thumb = await window.Model3D.renderThumb({ kind: 'bedrock', geometry: data.geometry, texture: data.texture }, 132, 168, 0.6);
              }
            }
            const cur = body.querySelector(`[data-yd-thumb="${cssEscape(m.id)}"]`);
            if (!cur) continue;
            cur.innerHTML = thumb ? `<img src="${thumb}" alt="">` : (m.kind === 'ysm'
              ? `<span class="wd-ph wd-ph-lock"><span data-icon="lock" data-icon-size="26"></span></span>`
              : `<span class="wd-ph">${esc((m.name || '?').slice(0, 1))}</span>`);
            window.mountIcons(cur);
          } catch { /* 单个缩略图失败不影响其它 */ }
        }
        return;
      }
      // 普通皮肤衣柜（正版 / 皮肤站账号的皮肤自动加入衣柜并排在最前；双击替换当前皮肤；离线玩家提示不可使用）
      const sel = c.selectedSkin || '';
      const acc = State.accounts && State.accounts.active;
      const accFile = c.accountSkin && c.accountSkin.file ? c.accountSkin.file : '';
      const layers3d = nhLayers3dOn();
      const accountTile = accFile ? '' : `<button type="button" class="wd-tile ${!sel ? 'active' : ''}" data-wd-skin="" title="双击更换皮肤">
          <span class="wd-thumb" data-wd-thumb="__account"><span class="wd-ph" data-icon="user" data-icon-size="30"></span></span>
          <span class="wd-name">${acc && acc.type !== 'offline' ? '账号当前皮肤' : '默认皮肤'}</span>
          <span class="wd-meta">${acc && acc.type !== 'offline' ? '跟随账号' : '离线玩家 · 内置皮肤'}</span>
        </button>`;
      const tiles = (c.skins || []).map((sk) => {
        const isAcc = Boolean(accFile && sk.file === accFile);
        const active = isAcc ? (!sel || sel === sk.file) : (sk.file === sel);
        const name = isAcc ? '账号当前皮肤' : sk.name;
        const meta = isAcc
          ? `跟随账号${sk.accountName ? ` · ${sk.accountName}` : ''}`
          : `${sk.variant === 'slim' ? '纤细（Alex）' : '经典（Steve）'}${sk.legacy ? ' · 旧版 64×32' : ''}`;
        const del = isAcc ? '' : `<span class="wd-del" data-wd-del="${attr(sk.file)}" role="button" title="从衣柜删除" aria-label="从衣柜删除">×</span>`;
        return `<button type="button" class="wd-tile ${active ? 'active' : ''}" data-wd-skin="${attr(sk.file)}" title="双击更换皮肤：${attr(name)}">
          <span class="wd-thumb" data-wd-thumb="${attr(sk.file)}"><span class="wd-ph" data-icon="${isAcc ? 'user' : 'shirt'}" data-icon-size="28"></span></span>
          <span class="wd-name">${esc(name)}</span>
          <span class="wd-meta">${esc(meta)}</span>
          ${del}
        </button>`;
      }).join('');
      const addTile = `<button type="button" class="wd-tile wd-add" data-wd-import="skin">
          <span class="wd-thumb"><span class="wd-ph" data-icon="plus" data-icon-size="30"></span></span>
          <span class="wd-name">添加衣柜衣服</span>
          <span class="wd-meta">导入皮肤 PNG（64×64 / 64×32）</span>
        </button>`;
      body.innerHTML = `<div class="wd-toolbar">
          <button type="button" class="btn btn-soft btn-sm" data-wd-import="skin"><span data-icon="plus" data-icon-size="14"></span> 添加衣柜衣服（导入皮肤）</button>
          <span class="wd-hint">双击衣柜里的皮肤即可替换当前皮肤 · 皮肤保存在启动器数据目录的 wardrobe/skins</span>
        </div>
        <div class="wd-grid">${accountTile}${tiles}${addTile}</div>`;
      window.mountIcons(body);
      body.querySelectorAll('[data-wd-skin]').forEach((t) => t.addEventListener('dblclick', async (ev) => {
        if (ev.target && ev.target.closest && ev.target.closest('[data-wd-del]')) return;
        if (st.busy) return;
        if (isOfflineAccount()) {
          window.Components.toast({ type: 'warning', title: '离线玩家不可使用此功能', text: '请先登录正版微软账号或皮肤站账号，再双击衣柜里的皮肤更换。' });
          return;
        }
        st.busy = true;
        try {
          await api.wardrobe.selectSkin(t.dataset.wdSkin || '');
          if (st.modal) st.modal.close();
          await App.refreshNewHome();
          const file = t.dataset.wdSkin || '';
          window.Components.toast({ type: 'success', title: file ? '已更换皮肤' : (accFile ? '已恢复账号当前皮肤' : '已恢复默认皮肤'), text: '' });
        } catch (err) {
          showError(err, '更换皮肤失败');
        } finally {
          st.busy = false;
        }
      }));
      body.querySelectorAll('[data-wd-del]').forEach((d) => d.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (st.busy) return;
        const file = d.dataset.wdDel || '';
        const ok = await window.Components.confirm({ title: '从衣柜删除', text: '确定把这件皮肤从衣柜删除吗？', okText: '删除', danger: true });
        if (!ok) return;
        st.busy = true;
        try {
          await api.wardrobe.removeSkin(file);
          await App.refreshNewHome();
          await renderBody();
        } catch (err) {
          showError(err, '删除失败');
        } finally {
          st.busy = false;
        }
      }));
      body.querySelectorAll('[data-wd-import]').forEach((b) => b.addEventListener('click', () => { App.importWardrobeSkin(); }));
      const jobs = [];
      if (c.accountSkin && c.accountSkin.dataUrl && !accFile) jobs.push(['__account', { kind: 'skin', texture: c.accountSkin.dataUrl, slim: c.accountSkin.variant === 'slim', layers3d }]);
      for (const sk of (c.skins || [])) jobs.push([sk.file, { kind: 'skin', texture: sk.dataUrl, slim: sk.variant === 'slim', layers3d }]);
      if (window.Model3D) {
        for (const [key, spec] of jobs) {
          const thumb = await window.Model3D.renderThumb(spec, 132, 168, 0.6);
          if (!thumb) continue;
          const cur = body.querySelector(`[data-wd-thumb="${cssEscape(key)}"]`);
          if (cur) cur.innerHTML = `<img src="${thumb}" alt="">`;
        }
      }
    };
    st.modal = window.Components.modal({
      title: '衣柜',
      sub: '',
      width: 'wide',
      body: `<div class="wd-body">${window.Components.loading('正在读取衣柜…')}</div>`,
    });
    renderBody();
  };


  // ---------------- 皮肤 / 披风 ----------------

  App.openSkinModal = function (initialTab = 'skin') {
    const acc = State.accounts.active;
    if (!acc) {
      window.Components.toast({ type: 'info', title: '请先登录账号' });
      App.openAccountModal('microsoft');
      return;
    }
    const canEdit = acc.type === 'microsoft';
    let activeTab = initialTab;
    let selectedFile = null;
    let capes = null;
    let capesLoading = false;
    let capesError = '';
    let busy = false;

    const modal = window.Components.modal({
      title: '皮肤与披风',
      width: 'wide',
      body: `<div class="segmented" id="skinTabs">
          <button data-stab="skin">皮肤</button>
          <button data-stab="cape">披风</button>
        </div>
        <div id="skinPanel" style="margin-top:14px"></div>`,
    });
    const card = modal.card;

    function panelHtml() {
      if (activeTab === 'skin') {
        const previewUrl = acc.skinUrl || acc.avatarUrl || '';
        const preview = selectedFile
          ? `<img src="${window.U.attr(selectedFile.dataUrl)}" alt="">`
          : `<img src="${window.U.attr(previewUrl)}" alt="">`;
        return `<div class="skin-editor">
          <div class="skin-preview">${preview}</div>
          <div class="skin-controls">
            ${canEdit ? '' : `<div class="provider-note" style="margin:0"><div>该账号类型不支持在启动器内更换皮肤，请到对应服务器网页操作。</div></div>`}
            <div class="skin-row">
              <button class="btn btn-soft" id="pickSkin" ${canEdit ? '' : 'disabled'}>选择皮肤 PNG</button>
              <select class="input" id="skinVariant" style="width:120px;height:36px" ${canEdit ? '' : 'disabled'}>
                <option value="classic">经典（Steve）</option>
                <option value="slim">纤细（Alex）</option>
              </select>
            </div>
            <div class="skin-row">
              <button class="btn btn-primary" id="applySkin" ${canEdit && selectedFile ? '' : 'disabled'}>应用皮肤</button>
              <button class="btn btn-ghost" id="resetSkin" ${canEdit ? '' : 'disabled'}>重置默认皮肤</button>
            </div>
            ${selectedFile ? `<p class="form-hint">已选择：${esc(selectedFile.width)}×${esc(selectedFile.height)}，${esc(window.U.formatBytes(selectedFile.size))}</p>` : ''}
          </div>
        </div>`;
      }
      if (!canEdit) {
        return `<div class="provider-note" style="margin:0"><div>该账号类型不支持在启动器内更换披风，请到对应服务器网页操作。</div></div>`;
      }
      if (capesLoading) return window.Components.loading('正在获取披风列表…');
      if (capesError) return `<div class="provider-note" style="margin:0"><div>${esc(capesError)}</div></div>`;
      if (!capes) return window.Components.loading('正在获取披风列表…');
      if (!capes.capes.length) return `<div class="panel">${window.Components.empty('box', '该账号没有可用披风', 'Minecraft 会在活动或迁移时发放披风。')}</div>`;
      return `<div class="cape-grid">
        <button class="cape-tile ${capes.activeId ? '' : 'active'}" data-cape-id="">
          <span class="cape-img cape-none">不显示</span>
          <span class="cape-name">隐藏披风</span>
        </button>
        ${capes.capes.map((c) => `<button class="cape-tile ${capes.activeId === c.id ? 'active' : ''}" data-cape-id="${window.U.attr(c.id)}" title="${esc(c.alias || c.id)}">
          <span class="cape-img"><img src="${window.U.attr(c.frontUrl || c.url)}" alt="${esc(c.alias || '')}" loading="lazy"></span>
          <span class="cape-name">${esc(c.alias || c.id)}</span>
        </button>`).join('')}
      </div>`;
    }

    function renderPanel() {
      const panel = card.querySelector('#skinPanel');
      panel.innerHTML = panelHtml();
      window.mountIcons(panel);
      if (activeTab === 'skin') {
        const pick = card.querySelector('#pickSkin');
        if (pick) pick.addEventListener('click', async () => {
          try {
            const file = await api.dialog.skin();
            if (file) { selectedFile = file; renderPanel(); }
          } catch (err) { showError(err, '读取皮肤失败'); }
        });
        const apply = card.querySelector('#applySkin');
        if (apply) apply.addEventListener('click', async () => {
          if (!selectedFile || busy) return;
          busy = true;
          apply.disabled = true;
          apply.textContent = '上传中…';
          try {
            const variant = card.querySelector('#skinVariant').value;
            State.accounts = await api.auth.skinUpload({ filePath: selectedFile.path, variant });
            App.renderShell();
            window.Components.toast({ type: 'success', title: '皮肤已更新', text: '进入游戏后生效。' });
            modal.close();
          } catch (err) {
            showError(err, '皮肤上传失败');
            busy = false;
            apply.disabled = false;
            apply.textContent = '应用皮肤';
          }
        });
        const reset = card.querySelector('#resetSkin');
        if (reset) reset.addEventListener('click', async () => {
          const ok = await window.Components.confirm({ title: '重置皮肤', text: '确定恢复为默认皮肤吗？', okText: '重置' });
          if (!ok) return;
          try {
            State.accounts = await api.auth.skinReset();
            App.renderShell();
            window.Components.toast({ type: 'success', title: '皮肤已重置' });
            modal.close();
          } catch (err) { showError(err, '重置皮肤失败'); }
        });
      } else if (activeTab === 'cape' && capes && !busy) {
        card.querySelectorAll('[data-cape-id]').forEach((tile) => {
          tile.addEventListener('click', async () => {
            if (busy) return;
            busy = true;
            const capeId = tile.dataset.capeId || null;
            try {
              capes = await api.auth.capeSet(capeId);
              window.Components.toast({ type: 'success', title: capeId ? '披风已更换' : '披风已隐藏' });
            } catch (err) {
              showError(err, '更换披风失败');
            } finally {
              busy = false;
              renderPanel();
            }
          });
        });
      }
    }

    async function loadCapes() {
      if (!canEdit) return;
      capesLoading = true;
      capesError = '';
      capes = null;
      renderPanel();
      try {
        capes = await api.auth.capes();
      } catch (err) {
        capesError = window.U.errText(err);
      } finally {
        capesLoading = false;
        if (activeTab === 'cape') renderPanel();
      }
    }

    card.querySelector('#skinTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-stab]');
      if (!b) return;
      activeTab = b.dataset.stab;
      card.querySelectorAll('#skinTabs button').forEach((x) => x.classList.toggle('active', x === b));
      renderPanel();
      if (activeTab === 'cape' && !capes && !capesLoading) loadCapes();
    });
    card.querySelectorAll('#skinTabs button').forEach((x) => x.classList.toggle('active', x.dataset.stab === activeTab));
    renderPanel();
    if (activeTab === 'cape') loadCapes();
  };

  // ---------------- Mod detail ----------------

  App.openHorizonModDetail = async function (projectId) {
    const modal = window.Components.modal({
      title: '项目详情',
      sub: '正在从 Horizon（RUST MC）目录获取项目信息…',
      width: 'wide',
      body: window.Components.loading('正在获取项目信息…'),
    });
    try {
      const project = await api.horizon.project(projectId);
      modal.card.querySelector('.modal-title').textContent = project.title || '模组详情';
      modal.setSub(`${window.U.formatNumber(project.downloads || 0)} 次下载 · ${project.horizonKindLabel || '模组'} · ${project.author || ''} · Horizon（RUST MC）`);
      const iconHtml = project.iconUrl
        ? `<img src="${window.U.attr(project.iconUrl)}" alt="" style="width:100%;height:100%;object-fit:cover">`
        : `<span class="fallback">${esc((project.title || '?')[0])}</span>`;
      const cats = (project.categories || []).slice(0, 6).map((c) => `<span class="mod-cat">${esc(c)}</span>`).join('');
      const versions = project.versions || [];
      const versionRows = versions.slice(0, 12).map((v) => `<div class="mod-version-row">
        <div class="mod-version-main">
          <div class="mod-version-name">${esc(v.versionNumber)}${v.versionNumber === project.latestVersion ? ' <span class="badge badge-release">最新</span>' : ''}</div>
          <div class="mod-version-meta">${esc((v.gameVersions || []).join(' · '))} · ${esc((v.loaders || []).join(' · '))}${v.file && v.file.size ? ` · ${window.U.formatBytes(v.file.size)}` : ''}${v.datePublished ? ` · ${esc(v.datePublished)}` : ''}</div>
        </div>
      </div>`).join('');
      modal.setBody(`
        <div style="display:flex;gap:14px;align-items:flex-start;margin-bottom:12px">
          <span class="mod-icon" style="width:52px;height:52px;flex:0 0 52px;border-radius:15px">${iconHtml}</span>
          <div style="flex:1;min-width:0">
            <div style="font-size:17px;font-weight:800">${esc(project.title)}</div>
            <div class="muted" style="font-size:10.5px;margin-top:2px">by ${esc(project.author || '未知作者')}</div>
            <div class="mod-cats" style="margin-top:7px">${cats}</div>
          </div>
        </div>
        <p style="color:var(--ink-2);font-size:11px;line-height:1.7;margin:0 0 12px;white-space:pre-wrap">${esc(String(project.description || '').slice(0, 1800))}</p>
        <div class="status-line" style="margin-bottom:12px">分类：${esc(project.horizonKindLabel || '模组')} · 安装时由 Horizon 官方启动器自动挑选兼容版本并校验 SHA-256${State.hzTarget ? ` · 将安装到 ${esc(State.hzTarget)}` : ''}。</div>
        ${project.horizonKind === 'native-mod' ? `<div style="margin-bottom:12px;padding:10px 12px;border-radius:10px;background:rgba(190,83,76,.12);color:#a4443e;font-size:11px;line-height:1.8"><b>原生模组（native 模组）是非沙箱代码。</b>安装后会在本机编译并以你的权限运行；点击安装时会先弹出确认提示，确认后才会下载、安装并编译。</div>` : ''}
        <div class="modal-section-title" style="margin-top:0">可用版本 <span class="muted" style="font-weight:400">（${versions.length}）</span></div>
        ${versions.length ? `<div class="mod-version-list">${versionRows}</div>` : `<div class="panel">${window.Components.empty('box', '暂无版本', '')}</div>`}
        <div class="modal-actions" style="margin-top:12px">
          <button class="btn ${project.horizonKind === 'native-mod' ? 'btn-danger' : 'btn-primary'} btn-sm" data-mact="install">安装到 ${esc(State.hzTarget || 'Horizon')}</button>
          <button class="btn btn-ghost btn-sm" data-mact="source">项目主页</button>
        </div>`);
      window.mountIcons(modal.card);
      const instBtn = modal.card.querySelector('[data-mact="install"]');
      if (instBtn) instBtn.addEventListener('click', () => { modal.close(); App.installMod(projectId, project.title, null, { projectType: State.modProjectType || 'mod', kind: project.horizonKind || '' }); });
      const src = modal.card.querySelector('[data-mact="source"]');
      if (src) src.addEventListener('click', () => api.shell.external(project.source_url));
    } catch (err) {
      modal.setSub('');
      modal.setBody(window.Components.empty('alert', '获取模组详情失败', window.U.errText(err)));
    }
  };

  App.openModDetail = async function (projectId) {
    if (State.modProvider === 'horizon') return App.openHorizonModDetail(projectId);
    const isCf = State.modProvider === 'curseforge';
    const providerApi = isCf ? api.curseforge : api.modrinth;
    const providerName = isCf ? 'CurseForge' : 'Modrinth';
    const modal = window.Components.modal({
      title: '项目详情',
      sub: `正在从 ${providerName} 获取项目信息…`,
      width: 'wide',
      body: window.Components.loading('正在获取项目信息…'),
    });
    try {
      const project = await providerApi.project(projectId);
      const pt = isCf ? 'mod' : (State.modProjectType || project.project_type || 'mod');
      const ptLabels = { mod: '模组', modpack: '整合包', resourcepack: '资源包 / 材质包', shader: '光影', datapack: '数据包' };
      const filterLoader = pt === 'mod' || pt === 'modpack';
      const versions = await providerApi.versions(projectId, {
        gameVersion: State.modFilters.gameVersion,
        loader: State.modFilters.loader,
        projectType: pt,
      });
      modal.card.querySelector('.modal-title').textContent = project.title || '模组详情';
      modal.setSub(`${window.U.formatNumber(project.downloads || 0)} 次下载 · ${window.U.formatNumber(project.followers || 0)} 关注 · ${project.author || ''} · ${providerName}`);
      const iconHtml = project.icon_url
        ? `<img src="${window.U.attr(project.icon_url)}" alt="" style="width:100%;height:100%;object-fit:cover">`
        : `<span class="fallback">${esc((project.title || '?')[0])}</span>`;
      const cats = (project.categories || []).slice(0, 5).map((c) => `<span class="mod-cat">${esc(c)}</span>`).join('');
      const versionRows = versions.map((v) => `<div class="mod-version-row">
        <div class="mod-version-main">
          <div class="mod-version-name">${esc(v.name || v.versionNumber)}</div>
          <div class="mod-version-meta">${esc(v.versionNumber)} · ${esc((v.gameVersions || []).slice(0, 4).join(', '))} · ${esc((v.loaders || []).join(', '))}</div>
        </div>
        <button class="btn btn-soft btn-sm" data-mact="install" data-version="${window.U.attr(v.id)}">安装</button>
      </div>`).join('');
      modal.setBody(`
        <div style="display:flex;gap:14px;align-items:flex-start;margin-bottom:12px">
          <span class="mod-icon" style="width:52px;height:52px;flex:0 0 52px;border-radius:15px">${iconHtml}</span>
          <div style="flex:1;min-width:0">
            <div style="font-size:17px;font-weight:800">${esc(project.title)}</div>
            <div class="muted" style="font-size:10.5px;margin-top:2px">by ${esc(project.author || '未知作者')}</div>
            <div class="mod-cats" style="margin-top:7px">${cats}</div>
          </div>
        </div>
        <p style="color:var(--ink-2);font-size:11px;line-height:1.7;margin:0 0 12px">${esc(project.description || '')}</p>
        <div class="status-line" style="margin-bottom:12px">当前筛选：${esc(State.modFilters.gameVersion)}${filterLoader ? ` · ${esc(window.U.loaderName(State.modFilters.loader))}` : ''} · ${esc(ptLabels[pt] || '模组')}。可在下载页修改筛选条件。</div>
        ${pt === 'mod' ? `<label class="status-line" style="margin-bottom:10px;cursor:pointer"><input type="checkbox" id="withDeps" ${State.settings.installDependencies ? 'checked' : ''} style="accent-color:var(--green)"> 一并安装必选依赖</label>` : ''}
        <div class="modal-section-title" style="margin-top:0">可用版本 <span class="muted" style="font-weight:400">（${versions.length}）</span></div>
        ${versions.length ? `<div class="mod-version-list">${versionRows}</div>` : `<div class="panel">${window.Components.empty('box', '没有匹配的版本', '换一个游戏版本或加载器再试。')}</div>`}
        ${project.source_url ? `<div class="modal-actions" style="justify-content:flex-start"><button class="btn btn-ghost btn-sm" data-mact="source">项目主页</button></div>` : ''}
      `);
      window.mountIcons(modal.card);
      modal.card.querySelectorAll('[data-mact="install"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const withDeps = modal.card.querySelector('#withDeps') ? modal.card.querySelector('#withDeps').checked : true;
          // 关掉详情弹窗，让安装界面在内容区滑出
          modal.close();
          App.installMod(projectId, project.title, btn.dataset.version, { withDependencies: withDeps, projectType: pt });
        });
      });
      const src = modal.card.querySelector('[data-mact="source"]');
      if (src) src.addEventListener('click', () => api.shell.external(project.source_url));
    } catch (err) {
      modal.setSub('');
      modal.setBody(window.Components.empty('alert', '获取模组详情失败', window.U.errText(err)));
    }
  };

  // ---------------- Global actions ----------------

  function navigateFrom(el) {
    const page = el.dataset.page;
    if (!page) return;
    App.navigate(page, { tab: el.dataset.tab });
  }

  async function onAction(el) {
    const act = el.dataset.act;
    switch (act) {
      case 'goto': navigateFrom(el); break;
      case 'dl-tab':
        State.downloadTab = el.dataset.tab;
        renderPage();
        if (State.downloadTab === 'loaders') ensureLoaderVersions();
        if (State.downloadTab === 'mods') ensureModInit();
        if (State.downloadTab === 'bedrock' && !State.bedrock) loadBedrock();
        if (State.downloadTab === 'rust') App.loadRustPanel();
        break;
      case 'news-dot':
        State.newsIndex = Number(el.dataset.index) || 0;
        renderPage();
        break;
      case 'nh-cal-prev':
      case 'nh-cal-next': {
        const nh = (State.newHome = State.newHome || {});
        if (!nh.month) break;
        const [cy, cm] = nh.month.split('-').map(Number);
        const nd = new Date(cy, cm - 1 + (act === 'nh-cal-prev' ? -1 : 1), 1);
        nh.month = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}`;
        App.renderNewHomeCalendar();
        break;
      }
      case 'nh-cal-day': {
        const nh = (State.newHome = State.newHome || {});
        if (el.dataset.date) { nh.selectedDate = el.dataset.date; App.renderNewHomeCalendar(); }
        break;
      }
      case 'nh-change-skin':
      case 'nh-open-wardrobe': {
        App.openWardrobe();
        break;
      }
      case 'toggle-newhome': {
        const next = !(State.settings && State.settings.newHomeMenu);
        try {
          State.settings = await api.settings.set({ newHomeMenu: next });
          if (State.page === 'more') renderPage();
          window.Components.toast({
            type: 'success',
            title: next ? '新式菜单已开启' : '新式菜单已关闭',
            text: next ? '主菜单会显示可旋转的 3D 玩家模型、日历与游玩记录、衣柜。' : '已恢复原来的新闻主页。',
          });
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'toggle-skin-layers3d': {
        const next = !(State.settings && State.settings.skinLayers3d);
        try {
          State.settings = await api.settings.set({ skinLayers3d: next });
          if (State.page === 'more') renderPage();
          if (State.page === 'home' && State.settings.newHomeMenu) App.refreshNewHome();
          window.Components.toast({
            type: 'success',
            title: next ? '3D皮肤层样式已开启' : '3D皮肤层样式已关闭',
            text: next ? '皮肤外层（帽子 / 外套 / 袖子 / 裤子）会按像素凸起为 3D 皮肤层。' : '已恢复普通 3D 皮肤渲染。',
          });
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'toggle-ysm-style': {
        const next = !(State.settings && State.settings.ysmStyle);
        try {
          State.settings = await api.settings.set({ ysmStyle: next });
          if (State.newHome) State.newHome.ysmData = {};
          if (State.page === 'more') renderPage();
          if (State.page === 'home' && State.settings.newHomeMenu) App.refreshNewHome();
          window.Components.toast({
            type: 'success',
            title: next ? 'YSM样式已开启' : 'YSM样式已关闭',
            text: next ? '衣柜与主页改为显示 YSM 模型，模型保存在启动器数据目录，不需要实例里安装 YesSteveModel。' : '已关闭 YSM 样式，恢复按实例内 YesSteveModel 检测。',
          });
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'nh-toggle-rotate': {
        const next = !nhAutoRotateOn();
        try {
          State.settings = await api.settings.set({ nhAutoRotate: next });
          const v = State.newHome && State.newHome.viewer;
          if (v && v.setAuto) v.setAuto(next);
          App.updateNewHomeUI();
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'news-read': {
        const news = State.news[State.newsIndex];
        if (news && news.link) api.shell.external(news.link);
        break;
      }
      case 'favorite-version': {
        const id = el.dataset.id;
        if (!id) break;
        const list = Array.isArray(State.settings.favoriteVersions) ? State.settings.favoriteVersions.slice() : [];
        const idx = list.indexOf(id);
        if (idx >= 0) list.splice(idx, 1); else list.unshift(id);
        State.settings.favoriteVersions = list;
        try {
          State.settings = await api.settings.set({ favoriteVersions: list });
        } catch (err) { showError(err, '保存失败'); break; }
        App.renderShell();
        if (State.page === 'versionhub') updateVersionHubList();
        window.Components.toast({
          type: 'success',
          title: idx >= 0 ? '已取消喜欢' : '已喜欢该版本',
          text: idx >= 0 ? id : `${id} 已置顶显示`,
        });
        break;
      }
      case 'version-settings': {
        await App.openVersionSettings(el.dataset.id, {
          external: el.dataset.external === '1',
          root: el.dataset.root || '',
        });
        break;
      }
      case 'quick-export': {
        await App.openExportPackDialog(el.dataset.id);
        break;
      }
      case 'quick-server': {
        await App.openServerDialog(el.dataset.id);
        break;
      }
      case 'upgrade-version': {
        if (el.dataset.external === '1') break;
        await App.openUpgradeDialog(el.dataset.id);
        break;
      }
      case 'open-version-hub':
        await App.openVersionHub('');
        break;
      case 'version-hub-back':
        App.navigate(State.versionHub.returnPage || 'home');
        break;
      case 'vh-folder': {
        State.versionHub.folder = el.dataset.path || '';
        State.versionHub.activeId = '';
        renderPage();
        break;
      }
      case 'vh-filter': {
        State.versionHub.filter = el.dataset.filter === 'fav' ? 'fav' : 'all';
        updateVersionHubList();
        App.renderShell();
        break;
      }
      case 'vh-fav-filter': {
        State.versionHub.filter = State.versionHub.filter === 'fav' ? 'all' : 'fav';
        updateVersionHubList();
        App.renderShell();
        break;
      }
      case 'vh-refresh': {
        await loadVersionFolders();
        window.Components.toast({ type: 'success', title: '版本列表已刷新' });
        break;
      }
      case 'vh-open-folder': {
        const f = App.versionFolder();
        if (f) api.shell.open(f.path);
        break;
      }
      case 'vh-new-folder':
      case 'vh-add-folder': {
        const create = act === 'vh-new-folder';
        try {
          const dir = await api.dialog.directory(State.versionHub.folder || State.settings.gameDir);
          if (!dir) break;
          const res = await api.versions.addFolder(dir, { create });
          State.versionHub.folder = res.path;
          State.versionHub.activeId = '';
          State.versionHub.filter = 'all';
          State.versionHub.query = '';
          await loadVersionFolders();
          window.Components.toast({ type: 'success', title: create ? '已新建版本文件夹' : '已添加版本文件夹', text: res.path });
        } catch (err) { showError(err, create ? '新建文件夹失败' : '添加文件夹失败'); }
        break;
      }
      case 'vh-remove-folder': {
        const path = el.dataset.path || '';
        const ok = await window.Components.confirm({
          title: '移出文件夹列表',
          text: `确定把「${path}」移出列表吗？不会删除文件夹里的任何文件。`,
          okText: '移出',
        });
        if (!ok) break;
        try {
          await api.versions.removeFolder(path);
          if (State.versionHub.folder === path) State.versionHub.folder = State.versionHub.main || '';
          await loadVersionFolders();
          window.Components.toast({ type: 'info', title: '已移出列表', text: path });
        } catch (err) { showError(err, '移出文件夹失败'); }
        break;
      }
      case 'vh-set-main':
        await App.setCurrentFolder(el.dataset.path || '');
        break;
      case 'vh-import-pack': {
        if (State.install.active) {
          window.Components.toast({ type: 'info', title: '已有安装任务', text: '请等待当前安装或导入完成。' });
          break;
        }
        State.install = { active: true, versionId: '整合包', loader: 'pack', percent: 0, stage: 'pack', message: '选择整合包文件', modApi: false };
        InstallUI.begin('pack', {
          title: '正在导入整合包',
          sub: '',
          stageText: '选择整合包文件',
          message: '请在弹出的窗口中选择 .zip / .mrpack / .rar / .7z 文件…',
        });
        try {
          const res = await api.versions.importPack();
          if (!res || res.canceled) {
            InstallUI.close();
            break;
          }
          await App.loadVersions(false);
          await loadVersionFolders();
          if (res.versionId && (State.installed || []).some((v) => v.id === res.versionId)) {
            await App.selectVersion(res.versionId);
          }
          const loaderLabel = res.loader && res.loader !== 'vanilla' ? `${window.U.loaderName(res.loader)}${res.loaderVersion ? ' ' + res.loaderVersion : ''}` : '原版';
          const summary = `${res.versionId || res.gameVersion}（${res.gameVersion} · ${loaderLabel}），模组/文件 ${res.files || 0} 个${res.overrides ? `、配置 ${res.overrides} 个` : ''}${res.skipped ? `、跳过 ${res.skipped} 个` : ''}`;
          InstallUI.done({
            text: `整合包「${res.name || ''}」安装完成：${summary}`,
            launchId: res.versionId || '',
          });
        } catch (err) {
          InstallUI.fail(err);
        } finally {
          State.install = { active: false, versionId: '', loader: '', percent: 0, stage: '', message: '', modApi: false };
          State.installToast = null;
        }
        break;
      }
      case 'vh-select': {
        const id = el.dataset.id;
        const external = el.dataset.external === '1';
        State.versionHub.activeId = id;
        $$('.vh-row').forEach((row) => row.classList.toggle('active', row === el));
        if (!external) {
          if (!State.installed.some((v) => v.id === id)) { try { await App.loadVersions(false); } catch { /* ignore */ } }
          await App.selectVersion(id);
          $('.vh-row').forEach((row) => row.classList.toggle('selected', row.dataset.id === id && row.dataset.external === '0'));
        }
        break;
      }
      case 'version-filter':
        State.versionFilter = el.dataset.filter;
        State.versionLimit = 40;
        State.versionPage = 1;
        $$('[data-act="version-filter"]').forEach((b) => b.classList.toggle('active', b === el));
        updateVersionList();
        break;
      case 'versions-page': {
        const p = Number(el.dataset.page);
        if (!Number.isFinite(p)) break;
        State.versionPage = Math.max(1, Math.floor(p));
        updateVersionList();
        const wrap = $('#versionListWrap');
        if (wrap && wrap.getBoundingClientRect().top < 0) { try { wrap.scrollIntoView({ block: 'start' }); } catch { /* ignore */ } }
        break;
      }
      case 'versions-refresh': {
        window.Components.toast({ type: 'info', title: '正在刷新版本列表' });
        State.versionPage = 1;
        await App.loadVersions(true);
        if (State.page === 'downloads' && State.downloadTab === 'versions') updateVersionList();
        window.Components.toast({ type: 'success', title: '版本列表已更新' });
        break;
      }
      case 'install-version':
        App.promptInstallVersion(el.dataset.id);
        break;
      case 'launch-version':
        await App.launchVersion(el.dataset.id);
        break;
      case 'open-version-folder':
        api.versions.openFolder(el.dataset.id);
        break;
      case 'delete-version': {
        const id = el.dataset.id;
        const ok = await window.Components.confirm({
          title: '删除版本',
          text: `确定删除 ${id} 吗？版本文件会被移除，存档与模组不会删除。`,
          okText: '删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.versions.delete(id);
          if (State.selectedVersion === id) State.selectedVersion = '';
          if (State.versionHub.activeId === id) State.versionHub.activeId = '';
          await App.loadVersions(false);
          if (State.page === 'versionhub') await loadVersionFolders();
          else if (State.versionHub.loaded) loadVersionFolders().catch(() => {});
          window.Components.toast({ type: 'info', title: '版本已删除', text: id });
        } catch (err) { showError(err, '删除版本失败'); }
        break;
      }
      case 'loader-install':
        await App.installLoader(el.dataset.loader);
        break;
      case 'rust-refresh':
        State.hzRust.list = [];
        await App.loadRustPanel(true);
        break;
      case 'rust-install':
        await App.installRust(el.dataset.date || '');
        break;
      case 'loader-retry': {
        const key = el.dataset.loader;
        if (key) {
          State.loaderVersions[key] = [];
          State.loaderError[key] = '';
          State.loaderLoading[key] = false;
          ensureLoaderVersions();
        }
        break;
      }
      case 'row-loaders': {
        const base = el.dataset.base || el.dataset.id || '';
        if (!base) break;
        State.baseVersion = base;
        State.loaderVersions = {};
        State.loaderChoice = {};
        State.loaderLoading = {};
        State.loaderError = {};
        State.downloadTab = 'loaders';
        renderPage();
        ensureLoaderVersions();
        break;
      }
      case 'mod-provider': {
        State.modProvider = el.dataset.provider;
        State.cfEditing = false;
        if (State.modProvider === 'horizon' && !['mod', 'shader', 'resourcepack', 'modpack'].includes(State.modProjectType)) State.modProjectType = 'mod';
        activeModState().error = '';
        renderDownloadPanel();
        if (State.modProvider === 'modrinth' || State.modProvider === 'horizon') ensureModInit();
        else if (cfConfigured()) App.searchMods(true);
        break;
      }
      case 'cf-save': {
        const key = ($('#cfKeyInput') && $('#cfKeyInput').value || '').trim();
        const base = ($('#cfBaseInput') && $('#cfBaseInput').value || '').trim();
        State.cfEditing = false;
        State.cfMods = { items: [], total: 0, offset: 0, page: 1, limit: 20, loading: false, error: '' };
        await App.saveSetting({ curseforgeApiKey: key, curseforgeApiBase: base });
        renderDownloadPanel();
        if (cfConfigured()) {
          window.Components.toast({ type: 'success', title: 'CurseForge 已启用', text: '正在搜索当前筛选条件下的模组…' });
          App.searchMods(true);
        } else {
          window.Components.toast({ type: 'info', title: '尚未配置', text: '请填写 API Key 或 API 地址后再保存。' });
        }
        break;
      }
      case 'cf-edit':
        State.cfEditing = true;
        renderDownloadPanel();
        break;
      case 'bedrock-import': {
        try {
          const r = await api.bedrock.importContent();
          if (!r || r.canceled) break;
          const opened = r.opened || [];
          const failed = r.failed || [];
          if (opened.length) {
            window.Components.toast({ type: 'success', title: '已交给 Minecraft 导入', text: `${opened.join('、')}${failed.length ? `；另有 ${failed.length} 个文件失败` : ''}` });
          } else if (failed.length) {
            showError(new Error(failed[0].error || '无法打开文件'), '导入失败');
          }
        } catch (err) { showError(err, '导入失败'); }
        break;
      }
      case 'server-add': {
        const nameEl = $('#serverName');
        const addrEl = $('#serverAddr');
        const portEl = $('#serverPort');
        let addr = (addrEl && addrEl.value || '').trim();
        let port = Number(portEl && portEl.value) || 25565;
        if (!addr) {
          window.Components.toast({ type: 'info', title: '请填写服务器地址', text: '例如 mc.hypixel.net 或 play.example.com:25565' });
          break;
        }
        const m = addr.match(/^([^\s:]+):(\d{1,5})$/);
        if (m) { addr = m[1]; port = Number(m[2]); }
        if (!Number.isFinite(port) || port < 1 || port > 65535) {
          window.Components.toast({ type: 'info', title: '端口无效', text: '端口范围是 1–65535。' });
          break;
        }
        const list = Array.isArray(State.settings.servers) ? State.settings.servers.slice() : [];
        if (list.some((sv) => String(sv.address).toLowerCase() === addr.toLowerCase() && Number(sv.port || 25565) === port)) {
          window.Components.toast({ type: 'info', title: '已在收藏中', text: `${addr}:${port} 已经添加过了。` });
          break;
        }
        list.push({ name: (nameEl && nameEl.value.trim()) || addr, address: addr, port });
        await App.saveSetting({ servers: list });
        renderPage();
        window.Components.toast({ type: 'success', title: '服务器已添加', text: `${addr}:${port}` });
        break;
      }
      case 'more-back':
        App.navigate('settings');
        break;
      case 'toggle-lite': {
        const next = !(State.settings && State.settings.liteMode);
        try {
          State.settings = await api.settings.set({ liteMode: next });
          App.applyLiteMode();
          if (State.page === 'more') renderPage();
          window.Components.toast({
            type: 'success',
            title: next ? '低配模式已开启' : '低配模式已关闭',
            text: next ? '已关闭全部背景模糊，界面改为纯色实心。' : '已恢复玻璃与半透明效果。',
          });
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'toggle-animations': {
        const currentlyOn = !(State.settings && State.settings.uiAnimations === false);
        if (currentlyOn) {
          const ok = await window.Components.confirm({
            title: '关闭界面动画？',
            text: '界面动画属于实验性设置。关闭后会停用全部过渡与弹出动画，以节省内存占用，但界面切换会直接完成、显得生硬。确定要关闭吗？',
            okText: '关闭动画',
            danger: true,
          });
          if (!ok) break;
        }
        try {
          State.settings = await api.settings.set({ uiAnimations: !currentlyOn });
          App.applyAnimations();
          if (State.page === 'more') renderPage();
          window.Components.toast({
            type: 'success',
            title: currentlyOn ? '界面动画已关闭' : '界面动画已开启',
            text: currentlyOn ? '已停用全部界面动画（实验性省内存模式）。' : '已恢复默认的界面动画。',
          });
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'toggle-sfx': {
        const next = !(State.settings && State.settings.sfxEnabled !== false);
        try {
          State.settings = await api.settings.set({ sfxEnabled: next });
          if (window.Sfx) {
            window.Sfx.applySettings(State.settings);
            if (next) window.Sfx.play('toggle');
          }
          if (State.page === 'more') renderPage();
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'music-import': {
        try {
          const r = await api.music.import();
          if (!r || r.canceled) break;
          State.settings = await api.settings.get();
          if (window.Sfx) window.Sfx.configure(State.theme || null, State.settings);
          if (State.page === 'more') renderPage();
          if (r.added > 0) window.Components.toast({ type: 'success', title: `已导入 ${r.added} 首音乐` });
          else if (r.added === 0) window.Components.toast({ type: 'info', title: '没有可导入的音乐' });
        } catch (err) {
          showError(err, '导入音乐失败');
        }
        break;
      }
      case 'music-prev': if (window.Sfx) window.Sfx.prevTrack(); break;
      case 'music-next': if (window.Sfx) window.Sfx.nextTrack(); break;
      case 'music-toggle': if (window.Sfx) window.Sfx.toggleMusic(); break;
      case 'music-play': if (window.Sfx) window.Sfx.playTrack(Number(el.dataset.index) || 0); break;
      case 'toggle-bedrock-version': {
        const next = !(State.settings && State.settings.bedrockAsVersion);
        try {
          if (next) { try { await api.bedrock.detect(); } catch { /* 检测失败时按未安装处理 */ } }
          const patch = { bedrockAsVersion: next };
          if (!next && /^Bedrock(?:Pre)?(?:[-_ ]|$)/i.test(String(State.selectedVersion || ''))) patch.selectedVersion = '';
          State.settings = await api.settings.set(patch);
          if (patch.selectedVersion === '') { State.selectedVersion = ''; State.selectedVersionInfo = null; }
          await App.loadVersions(true);
          State.versionHub.loaded = false;
          if (State.page === 'versionhub') { await loadVersionFolders(); renderPage(); }
          else if (State.page === 'settings' || State.page === 'more') renderPage();
          window.Components.toast({
            type: 'success',
            title: next ? '基岩版已并入版本列表' : '已从版本列表移除基岩版',
            text: next ? '版本列表中会显示 Bedrock（正式版）与 BedrockPre（预览版），选中后点「启动游戏」即可启动对应版本。' : '',
          });
        } catch (err) { showError(err, '保存设置失败'); }
        break;
      }
      case 'toggle-bedrock-engine': {
        const next = !(State.settings && State.settings.bedrockEngine);
        try {
          State.settings = await api.settings.set({ bedrockEngine: next });
          State.bedrockEngine = null;
          if (State.page === 'settings' || State.page === 'more') renderPage();
          window.Components.toast({
            type: next ? 'success' : 'info',
            title: next ? '已开启基岩版多版本与 LeviLamina' : '已关闭基岩版多版本与 LeviLamina',
            text: next ? '前往「下载 → 基岩版」使用：首次使用会下载 LeviLauncher 引擎（约 39 MB）。' : '',
          });
        } catch (err) { showError(err, '保存设置失败'); }
        break;
      }
      case 'bd-eng-install-engine': await App.installBedrockEngine(); break;
      case 'bd-eng-refresh': await App.loadBedrockEngine(true); window.Components.toast({ type: 'success', title: '状态已刷新' }); break;
      case 'bd-eng-login': await App.bedrockEngineLogin(); break;
      case 'bd-eng-reload-builds': await App.loadBedrockEngineBuilds(true); break;
      case 'bd-eng-builds-page': {
        const es = bdeState();
        const p = Number(el.dataset.page);
        if (!Number.isFinite(p)) break;
        es.buildPage = Math.max(1, Math.floor(p));
        const box = $('#bdEngBuildList');
        if (box) {
          box.innerHTML = window.Pages.bedrockEngineBuildRows(App);
          if (box.getBoundingClientRect().top < 0) { try { box.scrollIntoView({ block: 'start' }); } catch { /* ignore */ } }
        }
        break;
      }
      case 'bd-eng-build-install': await App.installBedrockBuild(el.dataset.version || '', el.dataset.type || ''); break;
      case 'bd-eng-instance-launch': await App.launchBedrockInstance(el.dataset.name || ''); break;
      case 'bd-eng-instance-mods': await App.openBedrockInstanceMods(el.dataset.name || ''); break;
      case 'bd-eng-instance-default': await App.setDefaultBedrockInstance(el.dataset.name || ''); break;
      case 'bd-eng-instance-remove': await App.removeBedrockInstance(el.dataset.name || ''); break;
      case 'bd-eng-mods-reload': await App.loadBedrockEngineMods(el.dataset.name || (State.bedrockEngine && State.bedrockEngine.activeInstance) || ''); break;
      case 'bd-eng-mods-close': {
        const es = bdeState();
        es.activeInstance = '';
        es.mods = [];
        es.modResults = [];
        es.modSearched = false;
        renderDownloadPanel();
        break;
      }
      case 'bd-eng-mod-search': await App.bedrockEngineSearchMods(); break;
      case 'bd-eng-mod-install': await App.bedrockEngineInstallMod(el.dataset.pkg || ''); break;
      case 'bd-eng-mod-toggle': await App.bedrockEngineModAction(el.dataset.ref || '', el.dataset.enabled === '1' ? 'disable' : 'enable'); break;
      case 'bd-eng-mod-remove': await App.bedrockEngineModAction(el.dataset.ref || '', 'remove'); break;
      case 'bd-eng-loader-install': await App.bedrockEngineInstallLoader(el.dataset.name || ''); break;
      case 'bd-eng-import': await App.bedrockEngineImport(el.dataset.name || ''); break;
      case 'toggle-beta': {
        const next = !(State.settings && State.settings.betaMode);
        try {
          State.settings = await api.settings.set({ betaMode: next });
          App.applyBrand(State.settings);
          // 开启 Beta模式 时，如果当前全局 Java 高于 8，自动改回自动选择（列表中也已隐藏这些 Java）
          if (next) {
            const curSel = String((State.settings && State.settings.javaPath) || '').toLowerCase();
            const curJava = (State.java || []).find((j) => j && j.path && String(j.path).toLowerCase() === curSel);
            if (curJava && Number(curJava.major) > 8) {
              try {
                State.settings = await api.settings.set({ javaPath: '' });
                window.Components.toast({ type: 'info', title: '已改回自动选择 Java', text: `Beta模式仅支持 Java 8 及以下，原来的 Java ${curJava.major} 不能使用。` });
              } catch { /* ignore */ }
            }
          }
          if (State.page === 'more') renderPage();
        } catch (err) {
          showError(err, '保存设置失败');
          break;
        }
        if (!next) {
          window.Components.toast({ type: 'success', title: 'Beta模式已关闭', text: '' });
          break;
        }
        // 开启后自动从镜像源准备远古 Java（优先 Java 8，其次 Java 7；本机已有则静默跳过，仅在真正下载时显示进度）
        let toast = null;
        const ensureToast = () => {
          if (!toast) toast = window.Components.progressToast('正在从镜像下载远古 Java', '');
          return toast;
        };
        let off = null;
        if (api.beta && typeof api.beta.onJavaProgress === 'function') {
          off = api.beta.onJavaProgress((p) => {
            if (!p) return;
            if (p.phase === 'download') {
              const pct = p.total ? Math.round((p.received / p.total) * 100) : 0;
              ensureToast().update({ title: '正在从镜像下载远古 Java 8', text: `${p.source || '镜像源'} · ${pct}%`, percent: pct });
            } else if (p.phase === 'extract') {
              ensureToast().update({ title: '正在解压远古 Java 8', text: '', percent: 100 });
            }
          });
        }
        try {
          await api.beta.prepareJava();
        } catch (err) {
          window.Components.toast({ type: 'error', title: '远古 Java 8 下载失败', text: String((err && err.message) || err).slice(0, 160) });
        } finally {
          if (toast) { try { toast.close(); } catch { /* ignore */ } }
          if (off) { try { off(); } catch { /* ignore */ } }
        }
        window.Components.toast({
          type: 'info',
          title: 'Beta模式已开启',
          text: '只允许启动 1.8 以下版本、只使用 Java 8 及以下；旧版本会把 64×64 皮肤转换成 64×32。',
          duration: 6000,
        });
        break;
      }
      case 'toggle-seedmap-3d': {
        const next = !(State.settings && State.settings.seedmap3d);
        try {
          State.settings = await api.settings.set({ seedmap3d: next });
          if (State.page === 'more') renderPage();
          window.Components.toast({
            type: 'success',
            title: next ? '种子地图 3D 预览已开启' : '种子地图 3D 预览已关闭',
            text: next ? '在种子地图页可切换 2D 区块地图 / 3D 地形（默认仍为 2D）。' : '3D 已重新隐藏，种子地图页只显示 2D 区块地图。',
          });
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'toggle-seedmap-any': {
        const next = !(State.settings && State.settings.seedmapAnyLocal);
        try {
          State.settings = await api.settings.set({ seedmapAnyLocal: next });
          if (State.page === 'more') renderPage();
          window.Components.toast({
            type: 'success',
            title: next ? '种子地图：已允许选择任意本地版本' : '种子地图：只列出可启动的本地版本',
            text: next ? '本地版本下拉会列出全部本地版本（含未完整安装的）。' : '',
          });
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'toggle-firework': {
        const next = !(State.settings && State.settings.fireworkDanmaku);
        try {
          State.settings = await api.settings.set({ fireworkDanmaku: next });
          App.applyAnimations();
          if (State.page === 'more') renderPage();
          window.Components.toast({
            type: 'success',
            title: next ? '烟花弹幕已开启' : '烟花弹幕已关闭',
            text: next ? '世界管理页的滚动弹幕将变为烟花配色。' : '',
          });
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'theme-notice-mode': {
        const mode = el.dataset.mode === 'default' ? 'default' : 'always';
        try {
          State.settings = await api.settings.set({ themeNoticeMode: mode });
          if (State.page === 'more' || State.page === 'settings') renderPage();
        } catch (err) {
          showError(err, '保存设置失败');
        }
        break;
      }
      case 'theme-import': {
        try {
          const res = await api.theme.import();
          if (!res || res.canceled) break;
          if (res.error) {
            window.Components.toast({ type: 'error', title: '导入主题失败', text: res.error });
            break;
          }
          themeStateFrom(res);
          if (State.page === 'settings' || State.page === 'more') renderPage();
          showThemeNotice(res.notice);
        } catch (err) {
          showError(err, '导入主题失败');
        }
        break;
      }
      case 'theme-apply': {
        try {
          const res = await api.theme.apply(el.dataset.id || '');
          themeStateFrom(res);
          if (State.page === 'settings' || State.page === 'more') renderPage();
          showThemeNotice(res.notice);
        } catch (err) {
          showError(err, '应用主题失败');
        }
        break;
      }
      case 'theme-reset': {
        try {
          const res = await api.theme.apply('');
          themeStateFrom(res);
          if (State.page === 'settings' || State.page === 'more') renderPage();
        } catch (err) {
          showError(err, '恢复默认主题失败');
        }
        break;
      }
      case 'theme-delete': {
        const id = el.dataset.id || '';
        const target = (State.themes || []).find((t) => t.id === id);
        if (!id) break;
        const ok = await window.Components.confirm({
          title: '删除主题',
          text: `确定删除主题「${(target && target.name) || id}」吗？主题包将从本机移除。`,
          okText: '删除',
          danger: true,
        });
        if (!ok) break;
        try {
          const res = await api.theme.remove(id);
          themeStateFrom(res);
          if (State.page === 'settings' || State.page === 'more') renderPage();
        } catch (err) {
          showError(err, '删除主题失败');
        }
        break;
      }
      case 'theme-open-dir':
        try { await api.theme.openFolder(); } catch (err) { showError(err, '打开主题文件夹失败'); }
        break;
      case 'reset-ui-scale': {
        await App.saveSetting({ versionSidebarWidth: 0, titlebarHeight: 0, windowSize: null });
        App.applySidebarWidth();
        App.applyTitlebarHeight();
        window.Components.toast({ type: 'success', title: '已恢复默认大小', text: '标题栏、版本任务栏与窗口都恢复为原始比例。' });
        break;
      }
      case 'tc-refresh':
        await loadTerracotta(true);
        window.Components.toast({
          type: 'info', title: '陶瓦联机检测完成',
          text: State.terracotta.installed ? (State.terracotta.running ? '已下载并正在运行。' : '已下载陶瓦联机，可点「一键启动」。') : '未下载陶瓦联机，点「下载陶瓦联机」直接下载到启动器目录。',
        });
        break;
      case 'tc-download': {
        const tc = State.terracotta;
        if (tc.downloading) break;
        tc.downloading = true;
        tc.percent = 0;
        if (State.page === 'multiplayer') renderPage();
        try {
          const res = await api.terracotta.download();
          tc.downloading = false;
          tc.percent = 100;
          Object.assign(tc, res || {}, { loaded: true });
          window.Components.toast({ type: 'success', title: '陶瓦联机已下载', text: tc.installed ? '已保存到启动器目录，可直接一键启动。' : '' });
        } catch (err) {
          tc.downloading = false;
          showError(err, '下载陶瓦联机失败');
        }
        if (State.page === 'multiplayer') renderPage();
        break;
      }
      case 'tc-start': {
        const tc = State.terracotta;
        try {
          const res = await api.terracotta.start();
          Object.assign(tc, res || {}, { loaded: true, state: null });
          tcLastSig = '';
          startTcPoll();
          window.Components.toast({ type: 'success', title: '陶瓦联机已启动', text: '请选择「我是房主」或「我是访客」。' });
          pollTerracottaState();
        } catch (err) {
          showError(err, '启动陶瓦联机失败');
        }
        if (State.page === 'multiplayer') renderPage();
        break;
      }
      case 'tc-stop':
        try {
          const res = await api.terracotta.stop();
          Object.assign(State.terracotta, res || {}, { loaded: true, state: null, port: 0, hostCode: '' });
          State.terracotta.running = false;
          tcLastSig = '';
          window.Components.toast({ type: 'info', title: '陶瓦联机已停止' });
        } catch (err) { showError(err, '停止陶瓦联机失败'); }
        if (State.page === 'multiplayer') renderPage();
        break;
      case 'tc-role': {
        const role = el.dataset.role === 'guest' ? 'guest' : 'host';
        if (State.terracotta.role !== role) {
          State.terracotta.role = role;
          if (role === 'host') ensureTcHostCode();
          updateTerracottaLive();
        }
        const focusEl = document.getElementById(role === 'guest' ? 'tcRoom' : 'tcPlayer');
        if (focusEl) focusEl.focus();
        break;
      }
      case 'tc-new-code': {
        const tc = State.terracotta;
        const kind = (tc.state && tc.state.state) || 'waiting';
        if (kind === 'host-ok') {
          window.Components.toast({ type: 'info', title: '房间进行中，关闭房间后才能刷新房间码' });
          break;
        }
        try {
          if (kind === 'host-scanning' || kind === 'host-starting') {
            tc.state = await api.terracotta.reset();
          }
          ensureTcHostCode(true);
          tcLastSig = JSON.stringify(tc.state || null);
          updateTerracottaLive();
        } catch (err) { showError(err, '刷新房间码失败'); }
        break;
      }
      case 'tc-create': {
        const room = ensureTcHostCode();
        const player = tcPlayerName();
        try {
          State.terracotta.state = await api.terracotta.create(room, player);
          tcLastSig = JSON.stringify(State.terracotta.state);
          updateTerracottaLive();
        } catch (err) { showError(err, '创建房间失败'); }
        break;
      }
      case 'tc-join': {
        const room = (document.getElementById('tcRoom')?.value || State.terracotta.roomInput || '').trim();
        if (!room) { window.Components.toast({ type: 'info', title: '请输入邀请码' }); break; }
        const player = tcPlayerName();
        try {
          State.terracotta.state = await api.terracotta.join(room, player);
          tcLastSig = JSON.stringify(State.terracotta.state);
          updateTerracottaLive();
        } catch (err) { showError(err, '加入房间失败'); }
        break;
      }
      case 'tc-reset': {
        try {
          const prev = (State.terracotta.state && State.terracotta.state.state) || '';
          State.terracotta.state = await api.terracotta.reset();
          tcLastSig = JSON.stringify(State.terracotta.state);
          if (State.terracotta.role !== 'guest' && (prev === 'host-ok' || prev === 'host-scanning' || prev === 'host-starting')) {
            ensureTcHostCode(true);
          }
          updateTerracottaLive();
        } catch (err) { showError(err, '返回待机失败'); }
        break;
      }
      case 'tc-copy': {
        const st = State.terracotta.state || {};
        const text = el.dataset.copy === 'url'
          ? (st.url || '')
          : (st.room || State.terracotta.hostCode || '');
        if (!text) break;
        try { await window.U.copyText(text); window.Components.toast({ type: 'success', title: '已复制', text }); } catch { /* ignore */ }
        break;
      }
      case 'server-delete': {
        const idx = Number(el.dataset.index);
        const list = (State.settings.servers || []).slice();
        const sv = list[idx];
        if (!sv) break;
        const ok = await window.Components.confirm({
          title: '删除服务器',
          text: `确定删除 ${sv.name || sv.address}（${sv.address}:${sv.port || 25565}）吗？`,
          okText: '删除',
          danger: true,
        });
        if (!ok) break;
        list.splice(idx, 1);
        await App.saveSetting({ servers: list });
        renderPage();
        break;
      }
      case 'server-join': {
        const idx = Number(el.dataset.index);
        const sv = (State.settings.servers || [])[idx];
        if (sv) await App.joinServer(sv);
        break;
      }
      case 'mod-type': {
        const nextType = el.dataset.type || 'mod';
        if (State.modProjectType !== nextType) {
          State.modProjectType = nextType;
          State.mods = { items: [], total: 0, offset: 0, page: 1, limit: 20, loading: false, error: '' };
          State.hzMods = { items: [], total: 0, offset: 0, page: 1, limit: 20, loading: false, error: '' };
          State.modFilters.query = '';
          State.modFilters.sort = 'default';
        }
        renderDownloadPanel();
        App.searchMods(true);
        break;
      }
      case 'mod-search':
        syncModFilters();
        App.searchMods(true);
        break;
      case 'mod-reset-filters':
        State.modFilters.query = '';
        State.modFilters.gameVersion = '';
        State.modFilters.loader = '';
        State.modFilters.sort = 'default';
        State.hzMods = { items: [], total: 0, offset: 0, page: 1, limit: 20, loading: false, error: '' };
        // 保持重置后的「全部游戏版本 / 全部加载器」，不被版本列表刷新自动填回默认值
        State.modGameVersionManual = true;
        State.modLoaderManual = true;
        renderDownloadPanel();
        App.searchMods(true);
        break;
      case 'mod-page': {
        if (el.disabled) break;
        const p = Number(el.dataset.page);
        if (Number.isFinite(p)) await App.goModPage(p);
        break;
      }
      case 'selfupdate-check':
        await App.checkSelfUpdate(true);
        break;
      case 'selfupdate-open-modal':
        App.showUpdateModal();
        break;
      case 'toggle-auto-update': {
        const nextOn = Boolean(State.settings && State.settings.autoUpdate === false);
        State.settings = await api.settings.set({ autoUpdate: nextOn });
        renderPage();
        break;
      }
      case 'selfupdate-primary': {
        await App.startSelfUpdate();
        break;
      }
      case 'selfupdate-page':
        await api.selfUpdate.openPage();
        break;
      case 'selfupdate-dismiss': {
        const tag = State.selfUpdate && State.selfUpdate.latest ? State.selfUpdate.latest.tag : '';
        if (tag) await App.saveSetting({ dismissedUpdateVersion: tag });
        if (updateModalHandle) updateModalHandle.close();
        break;
      }
      case 'mod-install':
        await App.installMod(el.dataset.id, el.dataset.title || '模组', null, { projectType: State.modProjectType || 'mod' });
        break;
      case 'mod-open':
        await App.openModDetail(el.dataset.id);
        break;
      case 'bedrock-refresh':
        await loadBedrock(true);
        window.Components.toast({ type: 'success', title: '检测完成', text: State.bedrock && State.bedrock.installed ? '已检测到基岩版。' : '未检测到基岩版。' });
        break;
      case 'bedrock-folder':
        if (el.dataset.path) api.bedrock.openFolder(el.dataset.path);
        else window.Components.toast({ type: 'info', title: '没有可打开的目录', text: '未检测到基岩版安装位置。' });
        break;
      case 'bedrock-store':
        api.shell.external('https://apps.microsoft.com/detail/9NBLGGH2JHXJ');
        break;
      case 'bedrock-start':
        await App.launchBedrock();
        break;
      case 'bedrock-latest':
        await App.downloadBedrockInstaller();
        break;
      case 'bedrock-version-download':
        await App.downloadBedrockVersion();
        break;
      case 'bedrock-versions-retry':
        State.bedrockVersionsError = '';
        loadBedrockVersions(true);
        break;
      case 'bedrock-installer':
        try {
          await api.bedrock.runInstaller();
          window.Components.toast({ type: 'info', title: '已启动安装程序', text: '请按官方安装向导完成基岩版安装。' });
        } catch (err) { showError(err, '运行安装程序失败'); }
        break;
      case 'worlds-refresh':
        await loadWorlds(true);
        break;
      case 'world-tab': {
        const vid = el.dataset.version || '';
        State.worldsVersion = vid;
        State.wmRes = null;
        // 点击版本卡片直接启用该版本（切换当前启动版本），同时查看它的存档
        if (vid && vid !== '__shared__' && (State.installed || []).some((v) => v.id === vid)) {
          await App.selectVersion(vid);
        }
        if (State.page !== 'worlds') break;
        if ((State.worldsTab || 'worlds') !== 'worlds') await wmLoadRes(State.worldsTab);
        else renderPage();
        break;
      }
      case 'open-saves': {
        const data = State.worldsData || await loadWorlds(true);
        const groups = (data && data.versions) || [];
        const g = groups.find((x) => x.id === State.worldsVersion) || groups[0];
        if (g && g.dir) api.shell.open(g.dir);
        else if (data && data.dir) api.shell.open(data.dir);
        else api.shell.openGameDir();
        break;
      }
      case 'world-open':
        api.worlds.open(el.dataset.path);
        break;
      case 'world-delete': {
        const ok = await window.Components.confirm({
          title: '删除存档',
          text: `确定删除存档「${el.dataset.name}」吗？此操作不可恢复。`,
          okText: '删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.worlds.delete(el.dataset.path);
          if (State.worldDetail && State.worldDetail.worldPath === el.dataset.path) {
            State.worldDetail = null;
            State.worldsData = null;
          }
          await loadWorlds(true);
          window.Components.toast({ type: 'info', title: '存档已删除' });
        } catch (err) { showError(err, '删除存档失败'); }
        break;
      }
      case 'world-manage':
        await openWorldDetail(el.dataset.path || '', el.dataset.group || '');
        break;
      case 'world-detail-back':
        State.worldDetail = null;
        if (State.page === 'worlds') renderPage();
        break;
      case 'worlds-tab': {
        const tab = el.dataset.tab || 'worlds';
        State.worldsTab = tab;
        if (tab === 'worlds') {
          renderPage();
        } else {
          const cur = wmEnsureRes(tab);
          if (cur && cur.loaded) renderPage();
          else await wmLoadRes(tab);
        }
        break;
      }
      case 'wm-refresh': {
        const wd = State.wmRes;
        if (!wd) break;
        await wmLoadRes(wd.kind);
        break;
      }
      case 'wm-open-dir': {
        const wd = State.wmRes;
        if (!wd) break;
        await api.worlds.contentOpenFolder({ groupId: wd.groupId, kind: wd.kind });
        break;
      }
      case 'wm-install-local': {
        const wd = State.wmRes;
        if (!wd) break;
        const res = await api.worlds.contentInstallLocal({ groupId: wd.groupId, kind: wd.kind });
        if (res && res.canceled) break;
        const added = (res && res.added) || [];
        const skipped = (res && res.skipped) || [];
        if (added.length) {
          window.Components.toast({ type: 'success', title: `已安装 ${added.length} 个${WM_LABEL[wd.kind] || '文件'}`, text: skipped.length ? `跳过 ${skipped.length} 个` : '' });
        } else {
          window.Components.toast({ type: 'info', title: '没有安装新文件', text: skipped.length ? `跳过 ${skipped.length} 个（格式不匹配或已存在）` : '' });
        }
        await wmLoadRes(wd.kind, { silent: true });
        break;
      }
      case 'wm-download-new':
        App.openWorldDownload(el.dataset.kind || (State.wmRes && State.wmRes.kind) || 'mods');
        break;
      case 'wm-check-updates':
        await wmCheckUpdates();
        break;
      case 'wm-select-all': {
        const wd = State.wmRes;
        if (!wd) break;
        const checked = el.dataset.checked === '1';
        wd.selected = wd.selected || {};
        (wd.items || []).forEach((it) => {
          if (checked) wd.selected[it.name] = true;
          else delete wd.selected[it.name];
        });
        renderPage();
        break;
      }
      case 'wm-item-select': {
        const wd = State.wmRes;
        if (!wd) break;
        wd.selected = wd.selected || {};
        const n = el.dataset.name || '';
        if (!n) break;
        if (wd.selected[n]) delete wd.selected[n];
        else wd.selected[n] = true;
        renderPage();
        break;
      }
      case 'wm-item-toggle': {
        const wd = State.wmRes;
        if (!wd) break;
        const it = (wd.items || []).find((x) => x.name === el.dataset.name);
        if (!it) break;
        try {
          await api.worlds.contentToggle({ groupId: wd.groupId, kind: wd.kind, name: it.name, action: it.enabled ? 'disable' : 'enable' });
          await wmLoadRes(wd.kind, { silent: true });
        } catch (err) {
          showError(err, it.enabled ? '禁用失败' : '启用失败');
        }
        break;
      }
      case 'wm-item-delete': {
        const wd = State.wmRes;
        if (!wd) break;
        const it = (wd.items || []).find((x) => x.name === el.dataset.name);
        if (!it) break;
        const ok = await window.Components.confirm({
          title: `删除${WM_LABEL[wd.kind] || '文件'}`,
          text: `确定删除「${it.title || it.name}」吗？此操作不可恢复。`,
          okText: '删除',
          danger: true,
        });
        if (!ok) break;
        try {
          await api.worlds.contentDelete({ groupId: wd.groupId, kind: wd.kind, name: it.name });
          delete wd.selected[it.name];
          delete wd.updates[it.name];
          await wmLoadRes(wd.kind, { silent: true });
          window.Components.toast({ type: 'info', title: '已删除' });
        } catch (err) {
          showError(err, '删除失败');
        }
        break;
      }
      case 'wm-item-folder': {
        const wd = State.wmRes;
        if (!wd) break;
        await api.worlds.contentOpenFolder({ groupId: wd.groupId, kind: wd.kind, name: el.dataset.name || '' });
        break;
      }
      case 'wm-item-info': {
        const wd = State.wmRes;
        if (!wd) break;
        const it = (wd.items || []).find((x) => x.name === el.dataset.name);
        if (!it) break;
        const upd = wd.updates && wd.updates[it.name];
        window.Components.modal({
          title: it.title || it.name,
          body: `<div class="wm-modal">
            <div class="wm-ov-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));margin-top:0">
              <div class="wm-ov-item"><span>文件名</span><b>${esc(it.name)}</b></div>
              <div class="wm-ov-item"><span>版本</span><b>${esc(it.version || '未知')}</b></div>
              <div class="wm-ov-item"><span>状态</span><b>${it.enabled ? '已启用' : '已禁用'}</b></div>
              <div class="wm-ov-item"><span>大小</span><b>${it.isDir ? '文件夹' : esc(window.U.formatBytes(it.size || 0))}</b></div>
              <div class="wm-ov-item"><span>模组 ID</span><b>${esc(it.modId || '未知')}</b></div>
              <div class="wm-ov-item"><span>最近修改</span><b>${esc(window.U.timeAgo(it.mtime || Date.now()))}</b></div>
            </div>
            ${upd && upd.status === 'update' ? `<div class="wm-field-label">可用更新</div><div class="wm-target-opt">${esc(upd.currentVersion || '')} → ${esc(upd.latestVersion || '')}</div>` : ''}
            <div class="wm-field-label">文件路径</div>
            <div class="wm-target-opt" style="word-break:break-all">${esc(it.path || '')}</div>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-wm-info-folder>打开所在文件夹</button>
            <button type="button" class="btn btn-primary" data-wm-info-close>关闭</button>
          </div>`,
          onMount(card, close) {
            card.querySelector('[data-wm-info-close]').addEventListener('click', () => close());
            card.querySelector('[data-wm-info-folder]').addEventListener('click', () => api.worlds.contentOpenFolder({ groupId: wd.groupId, kind: wd.kind, name: it.name }));
          },
        });
        break;
      }
      case 'wm-item-upgrade': {
        const wd = State.wmRes;
        if (!wd) break;
        const it = (wd.items || []).find((x) => x.name === el.dataset.name);
        const upd = wd.updates && wd.updates[it && it.name];
        if (!it || !upd || upd.status !== 'update') break;
        wd.upgrading = it.name;
        renderPage();
        try {
          await api.worlds.upgradeMod({ groupId: wd.groupId, name: it.name, projectId: upd.projectId, versionId: upd.versionId });
          if (State.wmRes === wd) {
            delete wd.updates[it.name];
          }
          await wmLoadRes(wd.kind, { silent: true });
          window.Components.toast({ type: 'success', title: `${it.title || it.name} 已升级`, text: `当前版本 ${upd.latestVersion}` });
        } catch (err) {
          showError(err, '升级模组失败');
        } finally {
          wd.upgrading = '';
          if (State.wmRes === wd && State.page === 'worlds') renderPage();
        }
        break;
      }
      case 'wm-bulk-toggle':
        await wmBulkToggle();
        break;
      case 'wm-bulk-delete':
        await wmBulkDelete();
        break;
      case 'world-transfer':
        App.openWorldTransferModal();
        break;
      case 'world-export': {
        const wd = State.worldDetail;
        if (!wd) break;
        try {
          const r = await api.worlds.exportZip(wd.worldPath);
          if (r && !r.canceled) {
            window.Components.toast({ type: 'success', title: '已导出存档备份', text: r.path || '' });
          }
        } catch (err) {
          showError(err, '导出失败');
        }
        break;
      }
      case 'world-upgrade-version': {
        const wd = State.worldDetail;
        if (!wd || !wd.versionId) break;
        await App.openUpgradeDialog(wd.versionId);
        break;
      }
      case 'browse-game-dir': {
        const dir = await api.dialog.directory(State.settings.gameDir);
        if (dir && dir !== State.settings.gameDir) {
          await App.saveSetting({ gameDir: dir }, { toast: '游戏目录已更新' });
        }
        break;
      }
      case 'select-java': {
        const path = el.dataset.path || '';
        State.settings = await api.settings.set({ javaPath: path });
        $$('.java-row').forEach((row) => row.classList.toggle('selected', row === el));
        window.Components.toast({ type: 'success', title: '已切换 Java', text: path || '自动选择' });
        break;
      }
      case 'java-refresh':
        await refreshJava(true);
        window.Components.toast({ type: 'success', title: 'Java 检测完成', text: `找到 ${State.java.length} 个运行时。` });
        break;
      case 'java-browse': {
        const file = await api.dialog.file({ filters: [{ name: 'Java', extensions: window.U.isWindows() ? ['exe'] : ['*'] }] });
        if (!file) break;
        const v = await api.java.version(file);
        if (!v) { window.Components.toast({ type: 'error', title: '不是有效的 Java', text: file }); break; }
        if (State.settings && State.settings.betaMode && Number(v.major) > 8) {
          showBetaBlock(`Beta模式仅支持 Java 8 及以下，不能选择 Java ${v.major}。请先关闭 Beta模式后再选择。`);
          break;
        }
        State.settings = await api.settings.set({ javaPath: file });
        await refreshJava(true);
        window.Components.toast({ type: 'success', title: `已选择 Java ${v.major}`, text: file });
        break;
      }
      case 'java-download':
        if (State.settings && State.settings.betaMode && Number(el.dataset.major) > 8) {
          showBetaBlock(`Beta模式仅支持 Java 8 及以下，不能下载 Java ${el.dataset.major}。请先关闭 Beta模式后再下载。`);
          break;
        }
        await downloadJava(Number(el.dataset.major));
        break;
      case 'account-open':
        App.openAccountModal('microsoft');
        break;
      case 'open-url':
        if (el.dataset.url) api.shell.external(el.dataset.url);
        break;
      case 'open-game-dir':
        api.shell.openGameDir();
        break;
      case 'contact-official': {
        window.Components.modal({
          title: '唯一官方渠道',
          body: `<div class="official-links">
              <button type="button" class="btn btn-soft official-link" data-official-url="https://github.com/FunnyBoxCute">
                <span class="official-link-name">原作者 GitHub</span><span class="official-link-value">FunnyBoxCute</span>
              </button>
              <button type="button" class="btn btn-soft official-link" data-official-url="https://fuhua0209.top">
                <span class="official-link-name">官网</span><span class="official-link-value">fuhua0209.top</span>
              </button>
            </div>
            <div class="modal-actions"><button class="btn btn-primary" data-official-ok>关闭</button></div>`,
          onMount(card, close) {
            card.querySelectorAll('[data-official-url]').forEach((b) => {
              b.addEventListener('click', () => {
                api.shell.external(b.dataset.officialUrl);
                close();
              });
            });
            card.querySelector('[data-official-ok]').addEventListener('click', () => close());
          },
        });
        break;
      }
      case 'contact-disclaimer': {
        const items = [
          '本启动器为第三方工具，与 Mojang Studios、Microsoft 及 Minecraft 官方无任何隶属或合作关系。',
          '原作者 GitHub 为 FunnyBoxCute（https://github.com/FunnyBoxCute），唯一官方网站为 fuhua0209.top；除此之外的任何「官网」、群组、下载站或个人发布的「云杉启动器」均与作者无关，请谨防假冒和诈骗。',
          '请使用正版 Minecraft 账号登录，并遵守 Minecraft 使用条款与最终用户许可协议。',
          '启动器仅提供版本下载、管理与启动功能，不对第三方服务器、模组、整合包、主题包等外部内容的合法性、安全性负责。',
          '使用非官方渠道获取的安装包、修改版或第三方内容所造成的账号封禁、数据丢失等一切后果，由使用者自行承担。',
          '本启动器以 GNU GPL-3.0 协议开源，作者为 FunnyBoxCute，唯一官网为 fuhua0209.top。',
        ];
        window.Components.modal({
          title: '免责声明',
          body: `<ul class="disclaimer-list">${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
            <div class="modal-actions"><button class="btn btn-primary" data-disclaimer-ok>我知道了</button></div>`,
          onMount(card, close) {
            card.querySelector('[data-disclaimer-ok]').addEventListener('click', () => close());
          },
        });
        break;
      }
      case 'open-logs':
        api.shell.openLogs();
        break;
      case 'open-data-dir':
        if (State.info) api.shell.open(State.info.dataRoot);
        break;
      default:
        break;
    }
  }

  document.addEventListener('error', (e) => {
    if (e.target && e.target.tagName === 'IMG') e.target.style.display = 'none';
  }, true);

  // 头像图片加载失败时退回字母头像，避免出现裂图图标
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || img.dataset.letter === undefined) return;
    const span = document.createElement('span');
    span.className = 'avatar-letter';
    span.textContent = img.dataset.letter || '?';
    img.replaceWith(span);
  }, true);

  document.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-act]');
    if (actionEl) {
      e.preventDefault();
      onAction(actionEl).catch((err) => showError(err));
      return;
    }
    const navEl = e.target.closest('.nav-item[data-page]');
    if (navEl) {
      e.preventDefault();
      if (navEl.dataset.page === 'worlds') {
        State.worldDetail = null;
        State.worldsTab = 'worlds';
        State.wmRes = null;
      }
      App.navigate(navEl.dataset.page);
    }
  });

  document.addEventListener('dblclick', (e) => {
    if (e.target.closest('.vo-act, .vh-act')) return;
    const row = e.target.closest('.vh-row');
    if (row) {
      const id = row.dataset.id;
      if (row.dataset.external === '1') {
        window.Components.toast({ type: 'info', title: '外部文件夹的版本', text: '请先将该文件夹「设为游戏目录」，再启动其中的版本。' });
        return;
      }
      App.launchVersion(id).catch((err) => showError(err));
    }
  });

  // ---------------- Static bindings ----------------

  function bindStatic() {
    // 版本任务栏右边缘可拖动调宽（220–460px），双击恢复默认
    (function initSidebarResizer() {
      const resizer = $('#sidebarResizer');
      const sidebar = $('#sidebar');
      if (!resizer || !sidebar) return;
      let drag = null;
      resizer.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const startW = sidebar.getBoundingClientRect().width;
        drag = { startX: e.clientX, startW, width: Math.round(startW) };
        try { resizer.setPointerCapture(e.pointerId); } catch (_) {}
        document.body.classList.add('sidebar-resizing');
      });
      resizer.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const w = Math.round(Math.max(220, Math.min(460, drag.startW + (e.clientX - drag.startX))));
        drag.width = w;
        sidebar.style.width = `${w}px`;
        sidebar.style.flexBasis = `${w}px`;
      });
      const finish = (save) => (e) => {
        if (!drag) return;
        const w = drag.width;
        drag = null;
        document.body.classList.remove('sidebar-resizing');
        try { resizer.releasePointerCapture(e.pointerId); } catch (_) {}
        if (save) {
          if (State.settings) State.settings.versionSidebarWidth = w >= 220 ? w : 0;
          App.saveSetting({ versionSidebarWidth: w >= 220 ? w : 0 });
        }
      };
      resizer.addEventListener('pointerup', finish(true));
      resizer.addEventListener('pointercancel', finish(false));
      resizer.addEventListener('dblclick', () => {
        sidebar.style.width = '';
        sidebar.style.flexBasis = '';
        if (State.settings) State.settings.versionSidebarWidth = 0;
        App.saveSetting({ versionSidebarWidth: 0 });
      });
    })();

    // 整窗拖入：整合包 / 模组拖到启动器任意位置即可安装（捕获阶段，弹窗遮罩也挡不住）
    (function initSidebarDrop() {
      const sidebar = $('#sidebar');
      if (!window.api || !window.api.versions || !window.api.versions.importDropped) return;
      let overlay = document.getElementById('sidebarDropOverlay');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.className = 'sidebar-drop-overlay';
        overlay.id = 'sidebarDropOverlay';
        overlay.setAttribute('aria-hidden', 'true');
        overlay.innerHTML = `
          <div class="sdo-inner">
            <span class="sdo-ico" data-icon="pack" data-icon-size="28"></span>
            <div class="sdo-title">松开即可安装</div>
            <div class="sdo-chips"><span>整合包 .zip / .rar / .7z</span><span>模组 .jar</span></div>
          </div>`;
        (sidebar || document.body).appendChild(overlay);
        if (window.mountIcons) window.mountIcons(overlay);
      }
      let dragDepth = 0;
      const hasFiles = (e) => {
        const dt = e && e.dataTransfer;
        if (!dt) return false;
        if (dt.types) {
          for (let i = 0; i < dt.types.length; i += 1) if (dt.types[i] === 'Files') return true;
        }
        return Boolean(dt.files && dt.files.length);
      };
      const show = () => {
        overlay.classList.add('show');
        if (sidebar) sidebar.classList.add('is-dropping');
        document.body.classList.add('file-dragging');
      };
      const hide = () => {
        dragDepth = 0;
        overlay.classList.remove('show');
        if (sidebar) sidebar.classList.remove('is-dropping');
        document.body.classList.remove('file-dragging');
      };
      const handleDrop = (e) => {
        const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        hide();
        if (!files.length) {
          window.Components.toast({ type: 'error', title: '无法读取拖入的文件', text: '请从资源管理器直接拖入整合包或模组文件。' });
          return;
        }
        let paths = [];
        try { paths = (window.api.app && window.api.app.getFilePaths && window.api.app.getFilePaths(files)) || []; } catch { paths = []; }
        if (!paths.length) paths = files.map((f) => (f && f.path) || '').filter(Boolean);
        if (!paths.length) {
          window.Components.toast({ type: 'error', title: '无法读取文件路径', text: '请重试，或使用版本列表里的「导入整合包」按钮。' });
          return;
        }
        App.importDroppedPaths(paths);
      };
      window.addEventListener('dragenter', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        dragDepth += 1;
        show();
      }, true);
      window.addEventListener('dragover', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        try { e.dataTransfer.dropEffect = 'copy'; } catch { /* ignore */ }
        show();
      }, true);
      window.addEventListener('dragleave', (e) => {
        if (!e.dataTransfer || !hasFiles(e)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) hide();
      }, true);
      window.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        if (!dt || !(hasFiles(e) || (dt.files && dt.files.length))) return;
        e.preventDefault();
        e.stopPropagation();
        handleDrop(e);
      }, true);
      window.addEventListener('dragend', hide, true);
      window.addEventListener('blur', hide);
    })();

    // 标题栏下边缘可往下拖动调整高度（30–110px），双击恢复默认
    (function initTitlebarResizer() {
      const resizer = $('#titlebarResizer');
      const bar = $('#titlebar');
      if (!resizer || !bar) return;
      let drag = null;
      resizer.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const startH = bar.getBoundingClientRect().height;
        drag = { startY: e.clientY, startH, height: Math.round(startH) };
        try { resizer.setPointerCapture(e.pointerId); } catch (_) {}
        document.body.classList.add('titlebar-resizing');
      });
      resizer.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const h = Math.round(Math.max(30, Math.min(110, drag.startH + (e.clientY - drag.startY))));
        drag.height = h;
        bar.style.height = `${h}px`;
        bar.style.flexBasis = `${h}px`;
      });
      const finish = (save) => (e) => {
        if (!drag) return;
        const h = drag.height;
        drag = null;
        document.body.classList.remove('titlebar-resizing');
        try { resizer.releasePointerCapture(e.pointerId); } catch (_) {}
        if (save) {
          if (State.settings) State.settings.titlebarHeight = h;
          App.saveSetting({ titlebarHeight: h });
        }
      };
      resizer.addEventListener('pointerup', finish(true));
      resizer.addEventListener('pointercancel', finish(false));
      resizer.addEventListener('dblclick', () => {
        bar.style.height = '';
        bar.style.flexBasis = '';
        if (State.settings) State.settings.titlebarHeight = 0;
        App.saveSetting({ titlebarHeight: 0 });
      });
    })();

    $('#btnMin').addEventListener('click', () => api.app.minimize());
    $('#btnClose').addEventListener('click', () => api.app.close());
    $('#brandHome').addEventListener('click', () => App.navigate('home'));

    $('#accountChip').addEventListener('click', () => App.openAccountModal('microsoft'));
    $('#accountChip').addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const acc = State.accounts.active;
      if (!acc) {
        window.Components.toast({ type: 'info', title: '请先登录账号', text: '登录后可在头像上右键更换皮肤 / 披风。' });
        App.openAccountModal('microsoft');
        return;
      }
      window.Components.contextMenu(e.clientX, e.clientY, [
        { label: '更换皮肤', action: () => App.openSkinModal('skin') },
        { label: '更换披风', action: () => App.openSkinModal('cape') },
        { label: '账号管理', action: () => App.openAccountModal('microsoft') },
      ]);
    });

    $('#versionBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      App.openVersionHub('').catch((err) => showError(err));
    });

    // 安装界面：后台运行 / 完成 / 启动游戏；左下角进度胶囊可回到安装界面
    $('#installScreen').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-installui]');
      if (!btn) return;
      const act = btn.dataset.installui;
      if (act === 'dock') {
        State.installDocked = true;
        if (State.modQueueRunning || State.installQueue.length) {
          State.installBg = true;
          if (State.installScreen && State.installScreen.kind === 'mod') {
            State.installScreen.sub = modQueueSub();
            InstallUI.update();
          }
        }
        InstallUI.hide();
      } else if (act === 'cancel') {
        const v = State.installScreen;
        if (!v || v.status !== 'running') return;
        btn.disabled = true;
        btn.textContent = '正在取消…';
        v.stageText = '正在取消';
        InstallUI.update();
        if (State.modQueueRunning) {
          // 取消整条下载队列：清空等待中的任务，当前任务由主进程取消
          State.modQueueCanceled = true;
          State.installBg = false;
          const rest = State.installQueue.splice(0);
          if (State.modBatch) State.modBatch.total = State.modBatch.done + 1;
          for (const t of rest) { try { t.resolve(false); } catch { /* ignore */ } }
        }
        window.api.install.cancel().catch(() => {});
        if (v.kind === 'launch') {
          if (State.runningId) window.api.game.stop(State.runningId).catch(() => {});
          setTimeout(() => { if (State.installScreen === v) InstallUI.close(); }, 700);
        }
      } else if (act === 'close') {
        InstallUI.close();
      } else if (act === 'launch') {
        const id = State.installScreen && State.installScreen.launchId;
        InstallUI.close();
        if (id) App.launchVersion(id);
      }
    });
    $('#installMini').addEventListener('click', () => {
      if (!State.installScreen) return;
      // 用户主动点开进度胶囊：回到正常安装界面显示（退出后台运行模式）
      State.installBg = false;
      if (State.installScreen.kind === 'mod') {
        State.installScreen.sub = modQueueSub();
        InstallUI.update();
      }
      InstallUI.open();
    });

    const vinylBtn = $('#vinylDisc');
    if (vinylBtn) vinylBtn.addEventListener('click', () => App.stopMusicByVinyl());

    $('#playBtn').addEventListener('click', () => {
      if (window.U.isWindows() && State.settings && State.settings.defaultEdition === 'bedrock') {
        App.launchBedrock();
        return;
      }
      if (!State.selectedVersion) {
        App.navigate('downloads');
        return;
      }
      App.launchVersion(State.selectedVersion);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'F5') { e.preventDefault(); App.loadVersions(true); }
    });

    if (window.Sfx) {
      window.Sfx.install();
      window.Sfx.applySettings(State.settings);
      window.Sfx.onChange(() => {
        App.syncVinyl();
        if (State.page === 'more' && $('#pageStack')) renderPage();
      });
      App.syncVinyl();
    }
    api.versions.onProgress((p) => App.onInstallProgress(p));
    api.selfUpdate.onState((st) => handleSelfUpdateState(st));
    api.selfUpdate.state().then((st) => {
      State.selfUpdate = st;
      if (st && st.notice) {
        window.Components.toast({ type: 'error', title: '上次自动更新未完成', text: String(st.notice) });
      }
    }).catch(() => {});
    api.auth.onEvent((ev) => App.onAuthEvent(ev));
    api.game.onEvent((ev) => App.onGameEvent(ev));
    api.java.onProgress((p) => App.onJavaProgress(p));
    api.modrinth.onProgress((p) => App.onModProgress(p));
    api.terracotta.onProgress((p) => {
      const tc = State.terracotta;
      if (!tc.downloading) return;
      const pct = Number(p && p.percent) || 0;
      tc.percent = pct;
      const btn = document.getElementById('tcDlBtn');
      if (btn) {
        btn.textContent = p && p.phase === 'extract' ? '正在解压…' : `下载中 ${pct}%`;
        btn.disabled = true;
      }
      const fill = document.getElementById('tcProgFill');
      if (fill) fill.style.width = `${pct}%`;
    });
    api.bedrock.onProgress((p) => {
      const t = State.bedrockToast;
      if (!t) return;
      const total = p.total || p.size || 0;
      const received = p.received || p.downloaded || 0;
      const percent = total ? Math.min(100, Math.round((received / total) * 100)) : (p.percent || 0);
      t.update({
        text: total ? `${window.U.formatBytes(received)} / ${window.U.formatBytes(total)}` : '正在连接官方服务器…',
        percent,
      });
    });
    api.bedrock.onVersionProgress((p) => {
      if (!p) return;
      State.bedrockVersionProgress = p;
      const t = State.bedrockVersionToast;
      const total = p.total || 0;
      const received = p.received || 0;
      const percent = total ? Math.min(100, Math.round((received / total) * 100)) : 0;
      if (t) {
        const mirror = ((State.bedrockVersions && State.bedrockVersions.mirrors) || []).find((m) => m.key === p.mirror);
        const tip = total ? `${window.U.formatBytes(received)} / ${window.U.formatBytes(total)}${mirror ? ` · ${mirror.host}` : ''}` : '正在连接镜像节点…';
        t.update({ title: `正在下载基岩版 ${p.version || ''}`, text: tip, percent });
      }
      const inline = $('#bedrockVersionProgress');
      if (inline) {
        inline.textContent = total
          ? `正在下载 ${p.file || ''}（${window.U.formatBytes(received)} / ${window.U.formatBytes(total)}，${percent}%）`
          : `正在下载 ${p.file || ''}…`;
      }
    });

    if (api.bedrockEngine) {
      api.bedrockEngine.onDownload((p) => {
        const es = bdeState();
        es.engineProgress = p;
        const el = $('#bdEngDownloadText');
        if (el && p && p.message) el.textContent = p.message;
        const bar = $('#bdEngDownloadBar');
        if (bar && p && p.total) bar.style.width = `${Math.min(100, Math.round(((p.received || 0) / p.total) * 100))}%`;
      });
      api.bedrockEngine.onProgress((p) => {
        if (!p || !p.line) return;
        const es = bdeState();
        const op = es.op && es.op.label ? es.op.label : '正在处理…';
        const el = $('#bdEngOpStatus');
        if (el) el.textContent = `${op} · ${p.line}`;
        const wrap = $('#bdEngOpWrap');
        if (wrap) wrap.hidden = false;
      });
    }

    window.addEventListener('resize', window.U.debounce(() => App.renderShell(), 150));

    // 防止整页容器被程序化滚动（scrollIntoView / 聚焦等）：.app-frame 与 body 一旦被滚动，
    // 整个界面会向上偏移并在底部露出空白，导致标题栏与顶部内容移出可视区域。
    const lockFrameScroll = () => {
      const f = document.getElementById('appFrame');
      if (f && (f.scrollTop || f.scrollLeft)) { f.scrollTop = 0; f.scrollLeft = 0; }
      const b = document.body;
      if (b && (b.scrollTop || b.scrollLeft)) { b.scrollTop = 0; b.scrollLeft = 0; }
      const h = document.documentElement;
      if (h && (h.scrollTop || h.scrollLeft)) { h.scrollTop = 0; h.scrollLeft = 0; }
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    };
    document.addEventListener('scroll', lockFrameScroll, true);
    window.addEventListener('resize', lockFrameScroll);
    lockFrameScroll();
  }

  // ---------------- Init ----------------

  function refreshHomeInPlace() {
    if (State.page !== 'home') return;
    if (State.settings && State.settings.newHomeMenu) return;
    const stack = document.getElementById('pageStack');
    if (!stack) return;
    stack.innerHTML = window.Pages.home(App);
    const page = stack.querySelector('.page');
    if (page) page.classList.add('no-anim');
    const card = stack.querySelector('.news-card');
    if (card) card.classList.add('news-fade');
    window.mountIcons(stack);
  }

  async function loadNewsInBackground() {
    try {
      const data = await api.news.get();
      State.news = data.items || [];
      State.newsIndex = 0;
      refreshHomeInPlace();
    } catch { /* 保留本地精选 */ }
  }

  App.init = async function () {
    bindStatic();

    const [info, settings, accounts, installed, themeState] = await Promise.allSettled([
      api.app.info(),
      api.settings.get(),
      api.auth.accounts(),
      api.versions.installed(),
      api.theme.active(),
    ]);

    if (info.status === 'fulfilled') {
      State.info = info.value;
    }
    // 平台类名：供界面做 macOS 等平台专属适配
    const platformName = (State.info && State.info.platform) || 'unknown';
    document.documentElement.classList.add(`platform-${platformName}`);
    if (settings.status === 'fulfilled') State.settings = settings.value;
    else State.settings = { gameDir: '', memoryMb: 2048, memoryAuto: true, javaPath: '', downloadSource: 'official', installDependencies: true, cornerRadius: 6, bgColor: '#ced0b8', bgOpacity: 58, acrylicEnabled: false, transparencyMode: 'default', bgImage: '', bgImageName: '', defaultEdition: 'java', versionIsolation: true, onboarded: false, hasLaunched: false, toastDuration: 2000, versionLayout: 'list', worldTabStyle: 'static', themeNoticeMode: 'always', favoriteVersions: [], versionMeta: {}, versionFolders: [], versionSidebarWidth: 0, titlebarHeight: 0, servers: [], vinylSize: 68, seedmapAnyLocal: false, seedmap3d: false };
    // 必须在应用背景前写入账号：极光流体等壁纸依赖正版登录状态解锁
    if (accounts.status === 'fulfilled') State.accounts = accounts.value;
    App.applyCornerRadius(State.settings.cornerRadius);
    App.applyAnimations();
    App.applyVinylSize(State.settings.vinylSize);
    document.documentElement.classList.toggle('lite-mode', Boolean(State.settings.liteMode));
    App.applyBackground(State.settings.bgColor, State.settings.bgOpacity, transparencyMode(State.settings), State.settings.bgImage);
    if (themeState.status === 'fulfilled' && themeState.value) {
      State.themes = themeState.value.themes || [];
      App.applyTheme(themeState.value.theme || null);
    }
    if (State.settings.defaultEdition === 'bedrock' && window.U.isWindows()) State.downloadTab = 'bedrock';
    if (State.downloadTab === 'bedrock' && !window.U.isWindows()) State.downloadTab = 'versions';
    if (installed.status === 'fulfilled') State.installed = installed.value || [];

    refillSelected();
    State.baseVersion = defaultGameVersion();
    State.modFilters.gameVersion = defaultGameVersion();
    State.modFilters.loader = defaultLoader();

    // 先把界面画出来，网络数据全部后台加载
    App.renderShell();
    renderPage();
    if (themeState.status === 'fulfilled' && themeState.value && themeState.value.notice) {
      showThemeNotice(themeState.value.notice);
    }

    setTimeout(loadNewsInBackground, 150);
    setTimeout(() => App.loadVersions(false).catch(() => {}), 700);
    setTimeout(() => loadWorlds().catch(() => {}), 1800);
    if (!State.settings.onboarded) setTimeout(showOnboarding, 420);

    setInterval(() => {
      if (State.page !== 'home' || State.news.length < 2) return;
      if (document.hidden) return;
      State.newsIndex = (State.newsIndex + 1) % State.news.length;
      refreshHomeInPlace();
    }, 9500);

    // 设置页停留在「动态调优」时持续刷新大字号动态内存（按当前可用内存实时变化）
    setInterval(() => {
      if (State.page !== 'settings' || State.settings.memoryAuto === false) return;
      if (document.hidden || !document.getElementById('memoryDynamicValue')) return;
      refreshDynamicMemoryUI();
    }, 4000);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => App.init());
  else App.init();
})();
