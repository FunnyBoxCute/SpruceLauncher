'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

function on(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  app: {
    info: () => invoke('app:info'),
    minimize: () => ipcRenderer.send('win:minimize'),
    close: () => ipcRenderer.send('win:close'),
    getFilePaths: (files) => {
      try {
        return Array.from(files || []).map((f) => {
          try { return webUtils.getPathForFile(f) || f.path || ''; } catch { return (f && f.path) || ''; }
        }).filter(Boolean);
      } catch { return []; }
    },
  },
  selfUpdate: {
    state: () => invoke('selfupdate:state'),
    check: (opts) => invoke('selfupdate:check', opts || {}),
    download: () => invoke('selfupdate:download'),
    apply: () => invoke('selfupdate:apply'),
    openPage: () => invoke('selfupdate:open-page'),
    onState: (cb) => on('selfupdate:state', cb),
  },
  system: {
    memoryTune: (opts) => invoke('system:memory-tune', opts),
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch),
    pickBgImage: () => invoke('settings:pick-bg-image'),
    pickBrandIcon: () => invoke('settings:pick-brand-icon'),
    bgLuminance: (url) => invoke('settings:bg-luminance', url),
  },
  music: {
    import: () => invoke('music:import'),
  },
  theme: {
    list: () => invoke('theme:list'),
    active: () => invoke('theme:active'),
    apply: (id) => invoke('theme:apply', id),
    import: () => invoke('theme:import'),
    remove: (id) => invoke('theme:remove', id),
    openFolder: () => invoke('theme:open-folder'),
    setWindowShape: (opts) => invoke('theme:window-shape', opts),
    setDarkIcon: (dark) => invoke('theme:set-dark-icon', Boolean(dark)),
  },
  dialog: {
    directory: (defaultPath) => invoke('dialog:directory', defaultPath),
    file: (opts) => invoke('dialog:file', opts),
    skin: () => invoke('dialog:skin'),
  },
  java: {
    list: (force) => invoke('java:list', force),
    download: (major) => invoke('java:download', major),
    version: (p) => invoke('java:version', p),
    onProgress: (cb) => on('java:progress', cb),
  },
  beta: {
    prepareJava: () => invoke('beta:prepare-java'),
    onJavaProgress: (cb) => on('beta:java-progress', cb),
  },
  versions: {
    manifest: (opts) => invoke('versions:manifest', opts),
    installed: () => invoke('versions:installed'),
    install: (id, opts) => invoke('versions:install', { versionId: id, name: (opts && opts.name) || '' }),
    delete: (id) => invoke('versions:delete', id),
    openFolder: (id) => invoke('versions:open-folder', id),
    verify: (id) => invoke('versions:verify', id),
    upgradePlan: (payload) => invoke('versions:upgrade-plan', payload),
    upgrade: (payload) => invoke('versions:upgrade', payload),
    components: (id) => invoke('versions:components', id),
    installFabricApi: (id) => invoke('versions:install-fabric-api', id),
    removeFabricApi: (id) => invoke('versions:remove-fabric-api', id),
    folders: () => invoke('versions:folders'),
    addFolder: (dirPath, opts) => invoke('versions:add-folder', { dirPath, create: Boolean(opts && opts.create) }),
    removeFolder: (dirPath) => invoke('versions:remove-folder', dirPath),
    importPack: () => invoke('versions:import-pack'),
    importDropped: (paths) => invoke('versions:import-dropped', { paths }),
    onProgress: (cb) => on('install:progress', cb),
  },
  install: {
    cancel: () => invoke('install:cancel'),
  },
  pack: {
    info: (versionId) => invoke('pack:export-info', versionId),
    export: (payload) => invoke('pack:export', payload),
    onProgress: (cb) => on('pack:export-progress', cb),
  },
  server: {
    overview: (payload) => invoke('server:overview', payload || {}),
    start: (payload) => invoke('server:start', payload || {}),
    stop: (payload) => invoke('server:stop', payload || {}),
    command: (payload) => invoke('server:command', payload || {}),
    openFolder: (payload) => invoke('server:open-folder', payload || {}),
    onProgress: (cb) => on('server:progress', cb),
    onEvent: (cb) => on('server:event', cb),
  },
  loaders: {
    versions: (gameVersion, loader) => invoke('loaders:versions', { gameVersion, loader }),
    install: (payload) => invoke('loaders:install', payload),
  },
  terracotta: {
    status: () => invoke('terracotta:status'),
    download: () => invoke('terracotta:download'),
    start: () => invoke('terracotta:start'),
    stop: () => invoke('terracotta:stop'),
    state: () => invoke('terracotta:api', 'state'),
    create: (room, player) => invoke('terracotta:api', 'create', { room, player }),
    join: (room, player) => invoke('terracotta:api', 'join', { room, player }),
    reset: () => invoke('terracotta:api', 'reset'),
    onProgress: (cb) => on('terracotta:progress', cb),
  },
  auth: {
    accounts: () => invoke('auth:accounts'),
    microsoftStart: () => invoke('auth:microsoft-start'),
    microsoftCancel: () => invoke('auth:microsoft-cancel'),
    microsoftBrowser: () => invoke('auth:microsoft-browser'),
    microsoftBrowserCancel: () => invoke('auth:microsoft-browser-cancel'),
    authlib: (payload) => invoke('auth:authlib', payload),
    offline: (name) => invoke('auth:offline', name),
    setActive: (id) => invoke('auth:set-active', id),
    remove: (id) => invoke('auth:remove', id),
    refresh: (id) => invoke('auth:refresh', id),
    skinUpload: (payload) => invoke('auth:skin-upload', payload),
    skinReset: () => invoke('auth:skin-reset'),
    capes: () => invoke('auth:capes'),
    capeSet: (capeId) => invoke('auth:cape-set', capeId),
    onEvent: (cb) => on('auth:event', cb),
  },
  news: {
    get: (force) => invoke('news:get', force),
  },
  modrinth: {
    search: (opts) => invoke('modrinth:search', opts),
    project: (id) => invoke('modrinth:project', id),
    versions: (id, opts) => invoke('modrinth:versions', id, opts),
    install: (payload) => invoke('modrinth:install', payload),
    installed: () => invoke('modrinth:installed'),
    delete: (filename) => invoke('modrinth:delete', filename),
    onProgress: (cb) => on('mod:progress', cb),
  },
  curseforge: {
    status: () => invoke('curseforge:status'),
    search: (opts) => invoke('curseforge:search', opts),
    project: (id) => invoke('curseforge:project', id),
    versions: (id, opts) => invoke('curseforge:versions', id, opts),
    install: (payload) => invoke('curseforge:install', payload),
  },
  horizon: {
    targets: () => invoke('horizon:targets'),
    search: (opts) => invoke('horizon:search', opts),
    project: (id) => invoke('horizon:project', id),
    install: (payload) => invoke('horizon:install', payload),
    installed: (versionId) => invoke('horizon:installed', versionId),
    account: () => invoke('horizon:account'),
    runtime: () => invoke('horizon:runtime'),
  },
  bedrock: {
    detect: () => invoke('bedrock:detect'),
    latest: () => invoke('bedrock:latest'),
    openFolder: (p) => invoke('bedrock:open-folder', p),
    launch: (opts) => invoke('bedrock:launch', opts),
    onStatus: (cb) => on('bedrock:status', cb),
    download: () => invoke('bedrock:download'),
    runInstaller: () => invoke('bedrock:run-installer'),
    versions: (opts) => invoke('bedrock:versions', opts),
    downloadVersion: (payload) => invoke('bedrock:download-version', payload),
    onProgress: (cb) => on('bedrock:progress', cb),
    onVersionProgress: (cb) => on('bedrock:version-progress', cb),
    importContent: () => invoke('bedrock:import-content'),
  },
  // 实验性：基岩版多版本实例引擎（LeviLauncher CLI）
  bedrockEngine: {
    status: () => invoke('bedrock-engine:status'),
    install: () => invoke('bedrock-engine:install'),
    login: () => invoke('bedrock-engine:login'),
    builds: (opts) => invoke('bedrock-engine:builds', opts),
    installBuild: (payload) => invoke('bedrock-engine:install-build', payload),
    instances: () => invoke('bedrock-engine:instances'),
    launch: (name) => invoke('bedrock-engine:launch', name),
    remove: (name) => invoke('bedrock-engine:remove', name),
    setDefault: (name) => invoke('bedrock-engine:set-default', name),
    mods: (name) => invoke('bedrock-engine:mods', name),
    searchMods: (payload) => invoke('bedrock-engine:search-mods', payload),
    installMod: (payload) => invoke('bedrock-engine:install-mod', payload),
    modAction: (payload) => invoke('bedrock-engine:mod-action', payload),
    loaderVersions: (payload) => invoke('bedrock-engine:loader-versions', payload),
    loaderInstall: (payload) => invoke('bedrock-engine:loader-install', payload),
    importFiles: (name) => invoke('bedrock-engine:import-files', name),
    onProgress: (cb) => on('bedrock-engine:progress', cb),
    onDownload: (cb) => on('bedrock-engine:download', cb),
  },
  game: {
    launch: (payload) => invoke('game:launch', payload),
    stop: (id) => invoke('game:stop', id),
    analyzeCrash: (payload) => invoke('game:analyze-crash', payload),
    disableMods: (payload) => invoke('game:disable-mods', payload),
    onEvent: (cb) => on('game:event', cb),
  },
  worlds: {
    list: () => invoke('worlds:list'),
    open: (p) => invoke('worlds:open', p),
    delete: (p) => invoke('worlds:delete', p),
    contentList: (opts) => invoke('worlds:content-list', opts),
    contentToggle: (opts) => invoke('worlds:content-toggle', opts),
    contentDelete: (opts) => invoke('worlds:content-delete', opts),
    contentOpenFolder: (opts) => invoke('worlds:content-open-folder', opts),
    contentInstallLocal: (opts) => invoke('worlds:content-install-local', opts),
    checkModUpdates: (groupId) => invoke('worlds:content-check-updates', { groupId }),
    upgradeMod: (opts) => invoke('worlds:content-upgrade-mod', opts),
    transfer: (opts) => invoke('worlds:transfer', opts),
    exportZip: (worldPath) => invoke('worlds:export', { worldPath }),
    onModUpdateProgress: (cb) => on('worlds:mod-update-progress', cb),
  },
  shell: {
    external: (url) => invoke('shell:external', url),
    open: (p) => invoke('shell:open', p),
    openLogs: () => invoke('logs:open'),
    openGameDir: () => invoke('game-dir:open'),
  },
});
