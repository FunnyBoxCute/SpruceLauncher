'use strict';

(function () {
  const P = {};
  const esc = (v) => window.U.esc(v);
  const attr = (v) => window.U.attr(v);
  const icon = (n, s = 18, w = 1.7) => window.Icons.svg(n, s, w);

  const LOADERS = [
    { key: 'fabric', name: 'Fabric', icon: 'assets/loaders/fabric.png', desc: '轻量、更新快，适合大多数现代模组' },
    { key: 'forge', name: 'Forge', icon: 'assets/loaders/forge.png', desc: '老牌模组加载器，兼容大量经典整合包' },
    { key: 'neoforge', name: 'NeoForge', icon: 'assets/loaders/neoforge.png', desc: 'Forge 社区分支，面向新版模组生态' },
    { key: 'quilt', name: 'Quilt', icon: 'assets/loaders/quilt.svg', desc: 'Fabric 衍生加载器，兼容部分 Fabric 模组' },
    { key: 'optifine', name: 'OptiFine', icon: 'assets/loaders/optifine.svg', desc: '高清修复与光影支持，为原版客户端打补丁' },
    { key: 'liteloader', name: 'LiteLoader', icon: 'assets/loaders/liteloader.svg', desc: '轻量级老版本模组加载器，支持 1.5.2 – 1.12.2' },
    { key: 'cleanroom', name: 'Cleanroom', icon: 'assets/loaders/cleanroom.svg', desc: 'Forge 1.12.2 的现代化分支，运行于 Java 25' },
    { key: 'horizon', name: 'Horizon', icon: 'assets/loaders/horizon.svg', desc: 'Rust 从零重写的 Minecraft 客户端，自带模组 / 光影 / 资源包体系' },
  ];

  P.LOADERS = LOADERS;

  P.home = function (app) {
    const s = app.state;
    if (s.settings && s.settings.newHomeMenu) return P.newHome(app);
    const news = s.news[s.newsIndex] || {
      title: '正在获取 Minecraft 新闻…',
      text: '连接 Minecraft 内容服务后，这里会显示 Java 版最新动态。',
      date: '',
      category: 'Minecraft: Java Edition',
      image: 'assets/news-wilderness.png',
      link: 'https://www.minecraft.net/',
    };
    const dots = s.news.length > 1
      ? s.news.map((n, i) => `<button class="news-dot ${i === s.newsIndex ? 'active' : ''}" data-act="news-dot" data-index="${i}" aria-label="新闻 ${i + 1}"></button>`).join('')
      : '';

    return `<section class="page home">
      <div class="home-topline">
        <span class="section-label">新闻</span>
        <div class="news-dots">${dots}</div>
      </div>
      <article class="news-card" id="newsCard">
        <div class="news-media" style="background-image:url('${attr(news.image)}')">
          <h2 class="news-title">${esc(news.title)}</h2>
          <div class="news-meta">
            <span>${esc(news.category || 'Minecraft: Java Edition')}</span>
            <span class="dot"></span>
            <span>${esc(window.U.formatDate(news.date))}</span>
          </div>
        </div>
        <div class="news-body"><p>${esc(news.text || '暂无正文。')}</p></div>
        <div class="news-footer">
          <span>${news.fallback ? '本地精选 · 26.3 更新' : '来自 Minecraft 官方新闻源'}</span>
          <button class="news-read" data-act="news-read">
            阅读全文
          </button>
        </div>
      </article>

      <div class="home-shortcuts">
        <button class="quick-card" data-act="goto" data-page="worlds">
          <span class="quick-copy">
            <span class="quick-title">世界管理</span>
            <span class="quick-sub">${s.worldCount == null ? '查看本地存档' : `本地共 ${s.worldCount} 个存档`}</span>
          </span>
        </button>
        <button class="quick-card" data-act="goto" data-page="downloads" data-tab="mods">
          <span class="quick-copy">
            <span class="quick-title">模组下载</span>
            <span class="quick-sub">Modrinth 实时搜索与安装</span>
          </span>
        </button>
        ${window.U.isWindows() ? `<button class="quick-card" data-act="goto" data-page="downloads" data-tab="bedrock">
          <span class="quick-copy">
            <span class="quick-title">基岩版</span>
            <span class="quick-sub">${s.bedrock && s.bedrock.installed ? `已检测到 ${s.bedrock.version || '基岩版'}` : '检测本机基岩版'}</span>
          </span>
        </button>` : ''}
      </div>
    </section>`;
  };

  P.downloads = function (app) {
    const tab = app.state.downloadTab || 'versions';
    const tabs = [
      ['versions', '游戏版本'],
      ['mods', '模组'],
    ];
    if (window.U.isWindows()) tabs.push(['bedrock', '基岩版']);
    tabs.push(['rust', 'Horizon']);
    return `<section class="page downloads">
      <div class="page-head">
        <div>
          <h1 class="page-title">下载</h1>
          <p class="page-sub">Java 原版（含快照 / 预发布 / 远古版本）、Fabric / Forge / NeoForge / Quilt / OptiFine / LiteLoader / Cleanroom、Modrinth / CurseForge 模组、Horizon${window.U.isWindows() ? ' 与基岩版' : ''}。</p>
        </div>
        <div class="page-head-actions">
          <button class="btn btn-ghost btn-sm" data-act="open-game-dir">打开目录</button>
        </div>
      </div>
      <div class="segmented" id="downloadTabs" style="margin-bottom:14px">
        ${tabs.map(([key, label]) => `<button data-act="dl-tab" data-tab="${key}" class="${tab === key ? 'active' : ''}">${label}</button>`).join('')}
      </div>
      <div id="dlPanel">${P.downloadPanel(app)}</div>
    </section>`;
  };

  P.downloadPanel = function (app) {
    const tab = app.state.downloadTab || 'versions';
    if (tab === 'versions') return P.versionPanel(app);
    if (tab === 'loaders') return P.loaderPanel(app);
    if (tab === 'mods') return P.modPanel(app);
    if (tab === 'rust') return P.rustPanel(app);
    if (tab === 'bedrock' && window.U.isWindows()) return P.bedrockPanel(app);
    return P.versionPanel(app);
  };

  // ---------------- 版本 ----------------

  P.versionPanel = function (app) {
    const s = app.state;
    if (s.versionFilter === 'installed') s.versionFilter = 'release';
    return `
      <div class="toolbar">
        <div class="search-box">
          <input class="input" id="versionSearch" placeholder="搜索版本号，例如 26.3、1.20.1" value="${attr(s.versionQuery || '')}">
        </div>
        <div class="chips" id="versionFilter">
          ${[['all', '全部'], ['release', '正式版'], ['snapshot', '快照 / 预发布'], ['old', '远古版本']].map(([k, label]) => `<button class="chip ${s.versionFilter === k ? 'active' : ''}" data-act="version-filter" data-filter="${k}">${label}</button>`).join('')}
        </div>
        <button class="btn btn-ghost btn-sm" data-act="versions-refresh">刷新</button>
      </div>

      <div id="versionListWrap">${P.versionListWrap(app)}</div>
    `;
  };

  P.versionListWrap = function (app) {
    const s = app.state;
    const rows = app.filteredVersions();
    const pageSize = Math.max(10, Number(s.versionLimit) || 40);
    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.min(Math.max(1, Math.floor(Number(s.versionPage) || 1)), totalPages);
    const shown = rows.slice((page - 1) * pageSize, page * pageSize);
    const gridCls = s.settings && s.settings.versionLayout === 'grid' ? ' version-list-grid' : '';
    return `
      <div class="section-title">Java 版本 <span class="count">${rows.length}</span></div>
      <div class="version-list${gridCls}">
        ${shown.length ? shown.map((v) => P.versionRow(app, v)).join('') : window.Components.empty('search', '没有匹配的版本', '换一个关键词或筛选条件试试。')}
      </div>
      ${P.pager({ action: 'versions-page', page, totalPages, cls: 'list-pagination', label: 'Java 版本列表分页' })}
    `;
  };

  P.versionRow = function (app, v) {
    const s = app.state;
    const installing = s.install && s.install.active && s.install.versionId === v.id;
    return `<div class="version-row">
      <div class="version-id">${esc(v.id)}</div>
      <div class="version-tags">
        <span class="badge ${window.U.typeClass(v.type)}">${esc(window.U.typeName(v.type))}</span>
      </div>
      <div class="version-date">${esc(window.U.formatDate(v.releaseTime || v.time))}</div>
      <div class="version-actions">
        <button class="btn btn-ghost btn-sm" data-act="row-loaders" data-base="${attr(v.id)}" title="为 ${attr(v.id)} 安装 Fabric / Forge / NeoForge / Quilt / OptiFine">模组加载器</button>
        <button class="btn btn-soft btn-sm" data-act="install-version" data-id="${attr(v.id)}" ${installing ? 'disabled' : ''}>${installing ? `安装中 ${s.install.percent || 0}%` : '安装'}</button>
      </div>
    </div>`;
  };

  P.installedRow = function (app, v) {
    return `<div class="version-row">
      <div class="version-id">${esc(v.id)}</div>
      <div class="version-tags">
        ${window.Components.badge(window.U.loaderName(v.loader), v.loader === 'vanilla' ? 'badge-old' : 'badge-loader')}
        <span class="badge badge-release">${esc(v.gameVersion || '')}</span>
        ${v.javaMajor ? `<span class="badge badge-old">Java ${v.javaMajor}</span>` : ''}
      </div>
      <div class="version-date">${esc(window.U.timeAgo(v.modifiedAt))}</div>
      <div class="version-actions">
        <button class="btn btn-ghost btn-sm" data-act="row-loaders" data-base="${attr(v.gameVersion || v.id)}" title="为 ${attr(v.gameVersion || v.id)} 安装 Fabric / Forge / NeoForge / Quilt">模组加载器</button>
        <button class="btn btn-primary btn-sm" data-act="launch-version" data-id="${attr(v.id)}">启动</button>
        <button class="btn btn-ghost btn-sm" data-act="open-version-folder" data-id="${attr(v.id)}">打开</button>
        <button class="btn btn-danger btn-sm" data-act="delete-version" data-id="${attr(v.id)}">删除</button>
      </div>
    </div>`;
  };

  // ---------------- 版本大菜单 ----------------

  function versionHubFiltered(app) {
    const s = app.state;
    const vh = s.versionHub || {};
    const folder = app.versionFolder ? app.versionFolder() : null;
    const favSet = new Set((s.settings && s.settings.favoriteVersions) || []);
    const metaOf = (id) => ((s.settings && s.settings.versionMeta) || {})[id] || {};
    let list = ((folder && folder.versions) || []).slice();
    const q = String(vh.query || '').trim().toLowerCase();
    if (q) {
      list = list.filter((v) => {
        const meta = metaOf(v.id);
        return [v.id, v.gameVersion, v.loader, meta.alias, meta.note, window.U.loaderName(v.loader)]
          .filter(Boolean)
          .some((x) => String(x).toLowerCase().includes(q));
      });
    }
    if (vh.filter === 'fav') list = list.filter((v) => favSet.has(v.id));
    const sort = vh.sort || 'recent';
    const lastUsed = (v) => Number(metaOf(v.id).lastLaunched) || Number(v.modifiedAt) || 0;
    // 版本先后（按发布日期）：用版本清单里的发布时间排序；清单里找不到的（如自定义命名 / 外部版本）退回名称排序
    const releasedAt = new Map();
    for (const mv of (s.versions || [])) {
      const t = Date.parse(mv.releaseTime || mv.time || '');
      if (mv.id && Number.isFinite(t)) releasedAt.set(mv.id, t);
    }
    const releaseOf = (v) => {
      if (releasedAt.has(v.id)) return releasedAt.get(v.id);
      const gv = v.gameVersion ? String(v.gameVersion) : '';
      if (gv && releasedAt.has(gv)) return releasedAt.get(gv);
      return 0;
    };
    const byName = (a, b) => String(a.id).localeCompare(String(b.id), 'zh-CN', { numeric: true });
    list.sort((a, b) => {
      const fa = favSet.has(a.id) ? 1 : 0;
      const fb = favSet.has(b.id) ? 1 : 0;
      if (fa !== fb) return fb - fa;
      if (sort === 'name') return byName(a, b);
      if (sort === 'modified') return (Number(b.modifiedAt) || 0) - (Number(a.modifiedAt) || 0) || byName(a, b);
      if (sort === 'released') return (releaseOf(b) - releaseOf(a)) || byName(a, b);
      if (sort === 'size') return (Number(b.size) || 0) - (Number(a.size) || 0) || byName(a, b);
      return lastUsed(b) - lastUsed(a);
    });
    return { list, folder, favSet, metaOf };
  }

  P.versionHubList = function (app) {
    const s = app.state;
    const vh = s.versionHub || {};
    const { list, folder, favSet, metaOf } = versionHubFiltered(app);
    const all = (folder && folder.versions) || [];
    const total = all.length;
    const favTotal = all.filter((v) => favSet.has(v.id)).length;
    const external = Boolean(folder && folder.kind !== 'main');
    if (!total) {
      const exists = Boolean(folder && folder.exists);
      return `<div class="vhx-empty">${window.Components.empty('box', exists ? '这个文件夹里还没有版本' : '文件夹不存在', '')}
        <div class="vhx-empty-acts">
          <button class="btn btn-primary btn-sm" data-act="goto" data-page="downloads" data-tab="versions">下载新版本</button>
          <button class="btn btn-ghost btn-sm" data-act="vh-import-pack">导入整合包</button>
        </div>
      </div>`;
    }
    const rows = list.map((v) => {
      const meta = metaOf(v.id);
      const fav = favSet.has(v.id);
      const vExt = external && !v.virtual;
      const isBd = v.virtual === 'bedrock';
      const isBdPre = isBd && /^BedrockPre/i.test(v.id);
      const isHv = v.virtual === 'horizon';
      const noActions = isBd || isHv;
      const selected = !vExt && v.id === s.selectedVersion;
      const active = v.id === vh.activeId;
      const loaderExt = ['quilt', 'optifine', 'liteloader', 'cleanroom', 'horizon', 'bedrock'].includes(v.loader) ? 'svg' : 'png';
      const loaderIcon = v.loader && v.loader !== 'vanilla' ? `assets/loaders/${v.loader}.${loaderExt}` : '';
      const iconHtml = v.icon
        ? `<img src="${attr(v.icon)}" alt="">`
        : loaderIcon
          ? `<img src="${attr(loaderIcon)}" alt="" onerror="this.style.display='none'">`
          : `<span class="vh-icon-fallback" data-icon="box" data-icon-size="18"></span>`;
      const info = isBd
        ? [isBdPre ? '基岩版预览版（系统已安装）' : '基岩版（系统已安装）', v.gameVersion || ''].filter(Boolean)
        : [
          window.U.typeName(v.type),
          v.gameVersion && v.gameVersion !== v.id ? v.gameVersion : v.id,
          `${window.U.loaderName(v.loader)}${v.loaderVersion && !String(v.id).includes(v.loaderVersion) ? ` ${v.loaderVersion}` : ''}`,
          v.javaMajor ? `Java ${v.javaMajor}` : '',
          v.savesCount ? `${v.savesCount} 存档` : '无存档',
          v.modsCount ? `${v.modsCount} 模组` : '无模组',
          window.U.formatBytes(v.size || 0),
          meta.lastLaunched ? `上次启动 ${window.U.timeAgo(meta.lastLaunched)}` : '',
        ].filter(Boolean);
      const virtualTip = isBd ? (isBdPre ? '\n双击或点「启动游戏」即可启动基岩版预览版' : '\n双击或点「启动游戏」即可启动基岩版') : (isHv ? '\n双击或点「启动游戏」即可启动 Horizon' : '');
      const tip = `单击选择${vExt ? '' : ' · 双击启动'}${meta.note ? `\n${meta.note}` : ''}\n${info.join(' · ')}${virtualTip}`;
      return `<div class="vh-row vhx-row ${selected ? 'selected' : ''} ${active ? 'active' : ''} ${fav ? 'is-fav' : ''}" data-act="vh-select" data-id="${attr(v.id)}" data-external="${vExt ? '1' : '0'}" data-virtual="${v.virtual ? '1' : '0'}" title="${attr(tip)}">
        <span class="vh-icon vhx-ico">${iconHtml}</span>
        <div class="vhx-main">
          <div class="vhx-line">
            <span class="vhx-title">${esc(meta.alias || v.id)}</span>
            ${fav ? '<span class="vhx-tag fav"><span data-icon="heart" data-icon-size="9"></span>喜欢</span>' : ''}
            ${selected ? '<span class="vhx-tag cur">当前</span>' : ''}
            ${v.id === s.runningId ? '<span class="vhx-tag run">运行中</span>' : ''}
            ${meta.note ? `<span class="vhx-note">${esc(meta.note)}</span>` : ''}
          </div>
          <div class="vhx-line2">${esc(info.join(' · '))}</div>
        </div>
        <div class="vh-actions vhx-acts">
          <button type="button" class="vh-act ${fav ? 'active' : ''}" data-act="favorite-version" data-id="${attr(v.id)}" title="${fav ? '取消喜欢' : '喜欢这个版本'}" aria-label="喜欢这个版本"><span data-icon="heart" data-icon-size="15"></span></button>
          ${vExt || noActions ? '' : `<button type="button" class="vh-act" data-act="quick-export" data-id="${attr(v.id)}" title="导出整合包" aria-label="导出整合包"><span data-icon="pack" data-icon-size="15"></span></button><button type="button" class="vh-act" data-act="quick-server" data-id="${attr(v.id)}" title="一键开服（服务端）" aria-label="一键开服"><span data-icon="server" data-icon-size="15"></span></button>`}
          ${vExt || noActions ? '' : `<button type="button" class="vh-act" data-act="upgrade-version" data-id="${attr(v.id)}" title="升级 / 重装" aria-label="升级或重装"><span data-icon="upgrade" data-icon-size="16"></span></button>`}
          ${vExt || noActions ? '' : `<button type="button" class="vh-act danger" data-act="delete-version" data-id="${attr(v.id)}" title="删除版本" aria-label="删除版本"><span data-icon="trash" data-icon-size="15"></span></button>`}
          ${noActions ? '' : `<button type="button" class="vh-act" data-act="version-settings" data-id="${attr(v.id)}" data-external="${vExt ? '1' : '0'}" data-root="${attr(folder ? folder.path : '')}" title="版本设置" aria-label="版本设置"><span data-icon="settings" data-icon-size="15"></span></button>`}
        </div>
      </div>`;
    }).join('');
    const emptyFilter = !list.length;
    return `
      <div class="vhx-listbar">
        <div class="segmented vhx-seg">
          <button type="button" class="${vh.filter !== 'fav' ? 'active' : ''}" data-act="vh-filter" data-filter="all">全部 <em>${total}</em></button>
          <button type="button" class="${vh.filter === 'fav' ? 'active' : ''}" data-act="vh-filter" data-filter="fav">喜欢 <em>${favTotal}</em></button>
        </div>
        ${external ? `<span class="vhx-ext"><span data-icon="info" data-icon-size="12"></span>外部文件夹仅浏览</span>` : ''}
      </div>
      ${emptyFilter
        ? `<div class="vhx-empty">${window.Components.empty('search', '没有匹配的版本', '')}</div>`
        : `<div class="vh-list vhx-list">${rows}</div>`}
    `;
  };

  P.versionhub = function (app) {
    const s = app.state;
    const vh = s.versionHub || {};
    const folders = vh.folders || [];
    if (!vh.loaded && !folders.length) {
      return `<section class="page version-hub">${window.Components.loading('正在读取版本文件夹…')}</section>`;
    }
    const folder = app.versionFolder ? app.versionFolder() : null;
    const sort = vh.sort || 'recent';
    const external = Boolean(folder && folder.kind !== 'main');
    return `<section class="page version-hub vhx-page">
      <div class="page-head vhx-head">
        <h1 class="page-title">版本选择</h1>
        <div class="page-head-actions">
          <button class="btn btn-ghost btn-sm" data-act="vh-refresh">刷新</button>
          <button class="btn btn-primary btn-sm" data-act="goto" data-page="downloads" data-tab="versions">下载新版本</button>
        </div>
      </div>
      <div class="vhx-bar">
        <div class="search-box vhx-search">
          <span class="vhx-search-ico" data-icon="search" data-icon-size="15"></span>
          <input class="input" id="vhSearch" placeholder="搜索版本、加载器或备注" value="${attr(vh.query || '')}">
        </div>
        <select class="input vhx-sort" id="vhSort" aria-label="排序方式">
          <option value="recent" ${sort === 'recent' ? 'selected' : ''}>最近使用</option>
          <option value="modified" ${sort === 'modified' ? 'selected' : ''}>按修改日期</option>
          <option value="released" ${sort === 'released' ? 'selected' : ''}>版本先后（按发布日期）</option>
          <option value="name" ${sort === 'name' ? 'selected' : ''}>按名称先后</option>
          <option value="size" ${sort === 'size' ? 'selected' : ''}>按占用大小</option>
        </select>
      </div>
      ${folder ? `<div class="vhx-folder ${external ? 'external' : ''}">
        <span class="vhx-folder-name">${esc(folder.label)}</span>
        <span class="vhx-folder-tag">${external ? '外部文件夹' : '当前游戏目录'}</span>
        <span class="vhx-folder-path" title="${attr(folder.path)}">${esc(folder.path)}</span>
        <span class="vhx-folder-acts">
          <button type="button" data-act="vh-open-folder">打开文件夹</button>
          ${external ? `<button type="button" data-act="vh-set-main" data-path="${attr(folder.path)}">设为游戏目录</button>` : ''}
          ${folder.removable ? `<button type="button" data-act="vh-remove-folder" data-path="${attr(folder.path)}">移出</button>` : ''}
        </span>
      </div>` : ''}
      ${external ? `<div class="vhx-note"><span data-icon="info" data-icon-size="13"></span><span>外部文件夹里的版本可以浏览与收藏；设为游戏目录后即可直接启动、删除和修改设置。</span></div>` : ''}
      <div id="vhList">${P.versionHubList(app)}</div>
    </section>`;
  };

  // ---------------- 加载器 ----------------

  P.loaderPanel = function (app) {
    const s = app.state;
    const base = s.baseVersion || '';
    const releases = app.baseVersionOptions();
    return `
      <div class="loader-backbar">
        <button class="btn btn-ghost btn-sm" data-act="dl-tab" data-tab="versions">← 返回游戏版本</button>
        <span class="loader-back-title">为 <b>${esc(base || '未选择')}</b> 安装模组加载器 / 优化组件</span>
      </div>
      <div class="base-version-bar">
        <span class="label">基准游戏版本</span>
        <select class="input" id="baseVersionSelect">
          ${releases.map((v) => `<option value="${attr(v.id)}" ${v.id === base ? 'selected' : ''}>${esc(v.id)}${v.installed ? '（已安装）' : ''}</option>`).join('')}
        </select>
        <span class="muted" style="font-size:9.5px">选择原版版本后，加载器会安装到它之上</span>
      </div>
      <div class="loader-grid" id="loaderGrid">
        ${LOADERS.map((l) => P.loaderCard(app, l)).join('')}
      </div>
      <div class="panel" style="margin-top:13px;padding:12px 15px">
        <div class="status-line" style="margin:0"><span>Forge / NeoForge / OptiFine / Cleanroom 会调用官方安装器（OptiFine 为原版客户端打补丁），首次安装可能需要几十秒到几分钟；Cleanroom 仅支持 1.12.2 并自动准备 Java 25。Fabric / Quilt / LiteLoader 为直接下载并合成配置，速度更快。Horizon 会下载官方 Horizon 运行时，再由官方启动器下载 Horizon 客户端构建（约 100MB）并创建独立实例，不需要 Java。</span></div>
      </div>
    `;
  };

  P.loaderCard = function (app, l) {
    const s = app.state;
    const data = s.loaderVersions[l.key];
    const choice = s.loaderChoice[l.key];
    const installing = s.install && s.install.active && s.install.loader === l.key;
    const loading = s.loaderLoading && s.loaderLoading[l.key];
    const errMsg = (s.loaderError && s.loaderError[l.key]) || '';
    let note = '选择版本后安装';
    if (loading) note = '正在获取版本列表…';
    else if (errMsg) note = `获取版本列表失败：${errMsg}`;
    else if (Array.isArray(data)) {
      if (!data.length) note = l.key === 'horizon' ? `暂时没有可用的 ${l.name} 版本` : `没有适用于 ${s.baseVersion} 的 ${l.name} 版本`;
      else {
        const stable = data.find((v) => v.stable);
        note = `最新 ${data[0].version}${stable ? ` · 稳定版 ${stable.version}` : ' · 暂无稳定版'} · 共 ${data.length} 个`;
      }
    }
    return `<div class="loader-card" data-loader-card="${l.key}">
      <div class="loader-head">
        <span class="loader-icon"><img src="${attr(l.icon)}" alt="${attr(l.name)}"></span>
        <div>
          <div class="loader-name">${l.name}</div>
          <p class="loader-desc">${l.desc}</p>
        </div>
      </div>
      <div class="loader-controls">
        <select class="input" data-loader-select="${l.key}" ${loading || !data || !data.length ? 'disabled' : ''}>
          ${loading ? '<option>加载中…</option>' : (!data || !data.length) ? '<option>暂无可用版本</option>' : data.map((v) => `<option value="${attr(v.version)}" ${v.version === choice ? 'selected' : ''}>${esc(v.version)}${v.stable ? '' : (v.optifine ? '（预览）' : '（Beta）')}</option>`).join('')}
        </select>
        <button class="btn btn-primary btn-sm" data-act="loader-install" data-loader="${l.key}" ${loading || !data || !data.length || installing ? 'disabled' : ''}>${installing ? '安装中' : '安装'}</button>
      </div>
      <div class="loader-note ${note.includes('没有') || errMsg ? 'warn' : ''}">${esc(note)}${errMsg ? ` <button type="button" class="btn btn-ghost btn-sm loader-retry" data-act="loader-retry" data-loader="${attr(l.key)}">重试</button>` : ''}</div>
      ${l.key === 'fabric' ? `<label class="loader-api-opt"><input type="checkbox" id="fabricApiToggle" ${s.fabricApiAuto !== false ? 'checked' : ''}><span>默认同时下载安装 Fabric API（推荐）</span></label>` : ''}
    </div>`;
  };

  // ---------------- 模组 ----------------

  const MOD_TYPE_MENUS = [
    ['mod', '模组'],
    ['modpack', '整合包'],
    ['resourcepack', '资源包 / 材质包'],
    ['shader', '光影'],
    ['datapack', '数据包'],
  ];
  const HZ_SEARCH_PLACEHOLDERS = {
    mod: '搜索 Horizon 模组，例如 Jade、AutoPickup',
    shader: '搜索 Horizon 光影，例如 Montarc、Aurora Glow',
    resourcepack: '搜索 Horizon 资源包',
    modpack: '搜索 Horizon 整合包',
  };
  const MOD_SEARCH_PLACEHOLDERS = {
    mod: '搜索模组，例如 Sodium、JEI',
    modpack: '搜索整合包，例如 Fabulously Optimized',
    resourcepack: '搜索资源包 / 材质包，例如 Fresh Animations',
    shader: '搜索光影，例如 Complementary、BSL',
    datapack: '搜索数据包，例如 Terralith、VeinMiner',
  };

  P.modPanel = function (app) {
    const s = app.state;
    const provider = s.modProvider || 'modrinth';
    const isModrinth = provider === 'modrinth';
    const isHorizon = provider === 'horizon';
    const modType = s.modProjectType || 'mod';
    const filterLoader = !isHorizon && (!isModrinth || modType === 'mod' || modType === 'modpack');
    const f = s.modFilters;
    const cfg = s.settings || {};
    const cfReady = Boolean(String(cfg.curseforgeApiKey || '').trim() || String(cfg.curseforgeApiBase || '').trim());
    const cfShow = cfReady && !s.cfEditing;
    const showToolbar = isModrinth || isHorizon || (provider === 'curseforge' && cfShow);
    const sortActions = `
          <div class="mod-sort-actions">
            <select class="input" id="modSortSelect" style="height:38px;font-size:11px">
              ${[['default', '默认排序'], ['relevance', '相关度'], ['downloads', '下载量'], ['follows', '关注数'], ['newest', '最新']].map(([k, n]) => `<option value="${k}" ${k === (f.sort || 'default') ? 'selected' : ''}>${n}</option>`).join('')}
            </select>
            <button class="btn btn-primary btn-sm" data-act="mod-search" style="height:34px;padding:0 15px">搜索</button>
            <button class="btn btn-ghost btn-sm" data-act="mod-reset-filters" style="height:34px;padding:0 13px">重置条件</button>
          </div>`;
    const typeMenu = isModrinth ? `
        <div class="toolbar mod-type-row" style="margin-bottom:10px">
          <div class="segmented" id="modTypeSegmented">
            ${MOD_TYPE_MENUS.map(([k, n]) => `<button data-act="mod-type" data-type="${k}" class="${modType === k ? 'active' : ''}">${n}</button>`).join('')}
          </div>
          ${sortActions}
        </div>` : (isHorizon ? `
        <div class="toolbar mod-type-row" style="margin-bottom:10px">
          <div class="segmented" id="modTypeSegmented">
            ${[['mod', '模组'], ['shader', '光影'], ['resourcepack', '资源包'], ['modpack', '整合包']].map(([k, n]) => `<button data-act="mod-type" data-type="${k}" class="${modType === k ? 'active' : ''}">${n}</button>`).join('')}
          </div>
          ${sortActions}
        </div>` : '');
    const toolbar = `
        <div class="toolbar">
          <div class="search-box" style="max-width:280px">
            <input class="input" id="modSearchInput" placeholder="${attr(isHorizon ? (HZ_SEARCH_PLACEHOLDERS[modType] || HZ_SEARCH_PLACEHOLDERS.mod) : (isModrinth ? (MOD_SEARCH_PLACEHOLDERS[modType] || MOD_SEARCH_PLACEHOLDERS.mod) : MOD_SEARCH_PLACEHOLDERS.mod))}" value="${attr(f.query || '')}">
          </div>
          ${isHorizon ? '' : `<select class="input" id="modGameVersionSelect" style="height:38px;font-size:11px">
            <option value="" ${!f.gameVersion ? 'selected' : ''}>全部游戏版本</option>
            ${app.modGameVersionOptions().map((v) => `<option value="${attr(v)}" ${v === f.gameVersion ? 'selected' : ''}>${esc(v)}</option>`).join('')}
          </select>`}
          ${filterLoader ? `<select class="input" id="modLoaderSelect" style="height:38px;font-size:11px">
            <option value="" ${!f.loader ? 'selected' : ''}>全部加载器</option>
            ${[['fabric', 'Fabric'], ['forge', 'Forge'], ['neoforge', 'NeoForge'], ['quilt', 'Quilt']].map(([k, n]) => `<option value="${k}" ${k === f.loader ? 'selected' : ''}>${n}</option>`).join('')}
          </select>` : ''}
          ${typeMenu ? '' : sortActions}
        </div>
        ${isHorizon ? P.horizonTargetBar(app) : ''}
        <div id="modResults">${P.modResults(app)}</div>`;
    const cfSetup = `
        <div class="provider-note">
          <div><b>连接 CurseForge</b><br>填写 CurseForge 官方 API Key（到 console.curseforge.com 免费申请），或填写兼容 CurseForge v1 的公共镜像地址。配置后即可搜索、查看详情并安装 CurseForge 模组。</div>
        </div>
        <div class="panel" style="padding:14px 16px">
          <div style="display:flex;flex-direction:column;gap:9px">
            <div class="form-field" style="margin:0"><label class="form-label">API Key</label><input class="input" id="cfKeyInput" placeholder="CurseForge API Key" value="${attr(cfg.curseforgeApiKey || '')}"></div>
            <div class="form-field" style="margin:0"><label class="form-label">API 地址（可选，留空使用官方 api.curseforge.com/v1）</label><input class="input" id="cfBaseInput" placeholder="${attr('https://api.curseforge.com/v1')}" value="${attr(cfg.curseforgeApiBase || '')}"></div>
            <div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap">
              <button class="btn btn-primary btn-sm" data-act="cf-save">保存并启用</button>
              <button class="btn btn-ghost btn-sm" data-act="open-url" data-url="https://console.curseforge.com/">获取 API Key</button>
              <span class="muted" style="font-size:10px">仅保存在本机 .spruce/launcher/config.json</span>
            </div>
          </div>
        </div>`;
    return `
      <div class="toolbar" style="margin-bottom:10px">
        <div class="segmented" id="modProvider">
          <button data-act="mod-provider" data-provider="modrinth" class="${provider === 'modrinth' ? 'active' : ''}">Modrinth</button>
          <button data-act="mod-provider" data-provider="curseforge" class="${provider === 'curseforge' ? 'active' : ''}">CurseForge</button>
          <button data-act="mod-provider" data-provider="horizon" class="${provider === 'horizon' ? 'active' : ''}">Horizon（RUST MC）</button>
        </div>
      </div>
      ${typeMenu}
      ${showToolbar ? toolbar : cfSetup}
      ${provider === 'curseforge' && cfShow ? `
        <div class="provider-note" style="margin-top:12px">
          <div>CurseForge 已启用 · ${esc(String(cfg.curseforgeApiBase || '').trim() || 'api.curseforge.com/v1')} · 安装的模组与 Modrinth 共用 mods 文件夹
            <button class="btn btn-ghost btn-sm" data-act="cf-edit" style="margin-left:8px">修改配置</button>
          </div>
        </div>` : ''}
      ${provider === 'horizon' ? `
        <div class="provider-note" style="margin-top:12px">
          <div>Horizon 官方目录 · 模组 / 光影 / 资源包由 Horizon 官方启动器校验 SHA-256 后装进所选的 Horizon 版本；光影与资源包下载后自动启用。</div>
        </div>` : ''}
    `;
  };

  // ---------------- Horizon ----------------

  P.rustPanel = function (app) {
    const s = app.state;
    const st = s.hzRust || {};
    const list = Array.isArray(st.list) ? st.list : [];
    const targets = Array.isArray(s.hzTargets) ? s.hzTargets : [];
    const installedDates = new Set(targets.map((t) => t.date));
    const installing = s.install && s.install.active && s.install.loader === 'horizon';
    let body = '';
    if (st.loading && !list.length) body = window.Components.loading('正在获取 Horizon 版本列表…');
    else if (st.error && !list.length) {
      body = `<div class="panel">${window.Components.empty('alert', '获取版本列表失败', st.error)}<div style="display:flex;justify-content:center;padding:0 0 10px"><button class="btn btn-soft btn-sm" data-act="rust-refresh">重试</button></div></div>`;
    } else if (!list.length) {
      body = `<div class="panel">${window.Components.empty('box', '暂时没有可用的 Horizon 版本', '稍后点「刷新列表」再试。')}</div>`;
    } else {
      body = `<div class="rust-list">${list.map((v) => {
        const has = installedDates.has(v.date);
        return `<div class="rust-row">
          <div class="rust-main">
            <div class="rust-title">${esc(v.label || `Nightly ${v.date}`)}${has ? '<span class="rust-tag">已安装</span>' : ''}${v.prerelease ? '<span class="rust-tag pre">Beta</span>' : ''}</div>
            <div class="rust-sub">版本日期 ${esc(v.date)}${v.build ? ` · 构建 ${esc(v.build)}` : ''}${v.publishedAt ? ` · 发布于 ${esc(String(v.publishedAt).slice(0, 10))}` : ''}</div>
          </div>
          <div class="rust-acts">
            <button class="btn ${has ? 'btn-ghost' : 'btn-primary'} btn-sm" data-act="rust-install" data-date="${attr(v.date)}" ${installing ? 'disabled' : ''}>${installing ? '安装中…' : (has ? '重新安装' : '安装')}</button>
          </div>
        </div>`;
      }).join('')}</div>`;
    }
    return `<div class="feature-card rust-hero">
        <div class="rust-hero-head">
          <span class="loader-icon"><img src="assets/loaders/horizon.svg" alt="Horizon"></span>
          <div>
            <h2 class="rust-hero-title">Horizon</h2>
            <p class="rust-hero-desc">用 Rust 从零重写的 Minecraft 客户端：自带模组 / 光影 / 资源包体系，不需要 Java。在这里安装后即可像普通版本一样在「版本选择」里启动；模组与光影在「下载 → 模组 → Horizon」里下载。</p>
          </div>
        </div>
      </div>
      <div class="panel rust-bar">
        <span class="status-line" style="margin:0"><span>版本来自 Horizon 官方 GitHub Releases 的 Nightly 构建；安装会下载构建（首次约 100MB）并在 Horizon 数据目录创建一个独立实例。</span></span>
        <button class="btn btn-ghost btn-sm" data-act="rust-refresh" ${st.loading ? 'disabled' : ''}>${st.loading ? '刷新中…' : '刷新列表'}</button>
      </div>
      <div id="rustList" style="margin-top:12px">${body}</div>`;
  };

  P.horizonTargetBar = function (app) {
    const s = app.state;
    const targets = Array.isArray(s.hzTargets) ? s.hzTargets : [];
    if (!targets.length) {
      return `<div class="status-line" style="margin:0 0 10px"><span>还没有 Horizon 版本：先到「下载 → Horizon」里安装一个 Horizon 版本，再回来下载模组和光影。</span></div>`;
    }
    return `<div class="toolbar" style="margin-bottom:10px">
        <span class="muted" style="font-size:11px">安装到</span>
        <select class="input" id="hzTargetSelect" style="height:34px;font-size:11px;max-width:320px">
          ${targets.map((t) => `<option value="${attr(t.versionId)}" ${t.versionId === (s.hzTarget || '') ? 'selected' : ''}>${esc(t.versionId)}</option>`).join('')}
        </select>
        <span class="muted" style="font-size:10px">模组 / 光影 / 资源包会装进该版本对应的 Horizon 实例</span>
      </div>`;
  };

  // ---------------- 通用分页栏（上一页 1 2 3 … N 下一页） ----------------
  // opts: { action: 点击分页按钮的 data-act, page: 当前页（从 1 开始）, totalPages, id?, cls?, label?, pageAttr? }
  // 渲染出的每个页码按钮带 data-act 与 data-page，由 app.js 对应 action 处理翻页。
  P.pager = function (opts) {
    const o = opts || {};
    const totalPages = Math.max(0, Math.floor(Number(o.totalPages) || 0));
    if (totalPages <= 1) return '';
    const cur = Math.min(Math.max(1, Math.floor(Number(o.page) || 1)), totalPages);
    const nums = [];
    if (totalPages <= 9) {
      for (let i = 1; i <= totalPages; i += 1) nums.push(i);
    } else {
      let start = Math.max(1, cur - 3);
      let end = Math.min(totalPages, start + 6);
      start = Math.max(1, end - 6);
      if (start > 1) {
        nums.push(1);
        if (start > 2) nums.push('…');
      }
      for (let i = start; i <= end; i += 1) nums.push(i);
      if (end < totalPages) {
        if (end < totalPages - 1) nums.push('…');
        nums.push(totalPages);
      }
    }
    const act = attr(o.action || '');
    const cls = o.cls ? ` ${attr(o.cls)}` : '';
    const pid = o.id ? ` id="${attr(o.id)}"` : '';
    return `<nav class="mod-pagination${cls}"${pid} aria-label="${attr(o.label || '分页')}">
        <button type="button" class="pg-btn pg-nav" data-act="${act}" data-page="${cur - 1}" ${cur <= 1 ? 'disabled' : ''}>上一页</button>
        ${nums.map((p) => (p === '…'
          ? '<span class="pg-ellipsis">…</span>'
          : `<button type="button" class="pg-btn ${p === cur ? 'active' : ''}" data-act="${act}" data-page="${p}" ${p === cur ? 'aria-current="page"' : ''}>${p}</button>`)).join('')}
        <button type="button" class="pg-btn pg-nav" data-act="${act}" data-page="${cur + 1}" ${cur >= totalPages ? 'disabled' : ''}>下一页</button>
      </nav>`;
  };

  P.modResults = function (app) {
    const s = app.state;
    const isCf = s.modProvider === 'curseforge';
    const isHz = s.modProvider === 'horizon';
    const m = (isHz ? (s.hzMods || {}) : isCf ? (s.cfMods || {}) : (s.mods || {})) || {};
    const items = m.items || [];
    const sourceName = isHz ? 'Horizon（RUST MC）' : (isCf ? 'CurseForge' : 'Modrinth');
    if (m.loading && !items.length) return window.Components.loading(`正在从 ${sourceName} 获取${isHz ? '内容' : '模组'}…`);
    if (m.error) return `<div class="panel">${window.Components.empty('alert', '搜索失败', m.error)}</div>`;
    if (!items.length) return `<div class="panel">${window.Components.empty('box', isCf ? '没有找到模组' : '没有找到匹配的内容', isHz ? '换个关键词或类型试试；目录来自 Horizon 官方模组仓库。' : '尝试更换关键词、游戏版本或分类。')}</div>`;
    const limit = m.limit || 20;
    const totalPages = Math.ceil((m.total || 0) / limit);
    let pagination = '';
    if (totalPages > 1) {
      const cur = Math.min(Math.max(1, m.page || Math.floor((m.offset || 0) / limit) + 1), totalPages);
      pagination = P.pager({ action: 'mod-page', page: cur, totalPages, id: 'modPagination', label: '搜索结果分页' });
    }
    return `<div class="mod-grid">
      ${items.map((mod) => P.modCard(mod)).join('')}
    </div>
    ${pagination}`;
  };

  P.modCard = function (mod) {
    const iconHtml = mod.iconUrl
      ? `<img src="${attr(mod.iconUrl)}" alt="" loading="lazy"><span class="fallback">${esc((mod.title || '?')[0])}</span>`
      : `<span class="fallback">${esc((mod.title || '?')[0])}</span>`;
    return `<article class="mod-card" data-act="mod-open" data-id="${attr(mod.id)}" data-slug="${attr(mod.slug || '')}">
      <div class="mod-head">
        <span class="mod-icon">${iconHtml}</span>
        <div class="mod-title-wrap">
          <div class="mod-title">${esc(mod.title)}</div>
          <div class="mod-author">by ${esc(mod.author || '未知作者')}</div>
        </div>
      </div>
      <p class="mod-desc">${esc(mod.description || '')}</p>
      <div class="mod-cats">${mod.horizonKind === 'native-mod' ? '<span class="mod-cat" style="color:#a4443e;background:rgba(190,83,76,.12);border-color:rgba(190,83,76,.35)">原生模组 · 非沙箱</span>' : ''}${(mod.categories || []).slice(0, 3).map((c) => `<span class="mod-cat">${esc(c)}</span>`).join('')}</div>
      <div class="mod-foot">
        <span class="mod-stat">下载 ${window.U.formatNumber(mod.downloads)}</span>
        <span class="mod-stat">关注 ${window.U.formatNumber(mod.follows)}</span>
        <button class="btn btn-soft btn-sm" data-act="mod-install" data-id="${attr(mod.id)}" data-title="${attr(mod.title)}">安装</button>
      </div>
    </article>`;
  };

  // ---------------- 基岩版 ----------------

  const BEDROCK_ARCH_LABELS = { x64: 'x64（64 位）', x86: 'x86（32 位）', arm64: 'ARM64', arm: 'ARM32' };
  const BEDROCK_MIRROR_FALLBACK = [
    { key: 'cn', label: '中国大陆节点 1（d1.xboxlive.cn）' },
    { key: 'cn2', label: '中国大陆节点 2（assets2.xboxlive.cn）' },
    { key: 'cn3', label: '中国大陆节点 3（d2.xboxlive.cn）' },
    { key: 'global', label: '全球节点（assets1.xboxlive.com）' },
  ];

  function bedrockTypeLabel(item) {
    const t = String((item && item.type) || '').toLowerCase();
    if (t === 'release') return '正式版';
    if (t === 'preview') return '预览版';
    if (t === 'beta') return '测试版';
    return (item && item.type) || '';
  }

  P.bedrockVersionOptions = function (app, list) {
    if (!list || !list.length) return '<option value="">没有匹配的版本</option>';
    return list.map((v) => {
      const meta = [bedrockTypeLabel(v), v.buildType, v.date].filter(Boolean).join(' · ');
      const archCount = Array.isArray(v.variations) && v.variations.length > 1 ? ` · ${v.variations.length} 个架构` : '';
      return `<option value="${attr(v.version)}">${esc(v.version)}${meta ? ` · ${esc(meta)}` : ''}${archCount}</option>`;
    }).join('');
  };

  P.bedrockArchOptions = function (variations, selected) {
    if (!variations || !variations.length) return '<option value="">默认</option>';
    return variations.map((v) => `<option value="${attr(v.arch)}" ${v.arch === selected ? 'selected' : ''}>${esc(BEDROCK_ARCH_LABELS[v.arch] || v.arch)}${v.osbuild ? ` · 构建 ${esc(v.osbuild)}` : ''}</option>`).join('');
  };

  P.bedrockVersionCard = function (app) {
    const s = app.state;
    const data = s.bedrockVersions;
    const all = data && Array.isArray(data.versions) ? data.versions : [];
    const list = app.bedrockVersionList ? app.bedrockVersionList() : all;
    const selected = app.bedrockSelectedVersion ? app.bedrockSelectedVersion() : null;
    const archs = selected && app.bedrockArchList ? app.bedrockArchList(selected) : [];
    const archKeep = archs.some((v) => v.arch === s.bedrockVersionArch) ? s.bedrockVersionArch : ((archs.find((v) => v.arch === 'x64') || archs[0] || {}).arch || '');
    const mirrors = (data && Array.isArray(data.mirrors) && data.mirrors.length) ? data.mirrors : BEDROCK_MIRROR_FALLBACK;
    const loading = Boolean(s.bedrockVersionsLoading);
    const errMsg = s.bedrockVersionsError || '';
    const downloading = s.bedrockVersionDownloading;
    const prog = s.bedrockVersionProgress;
    const disabled = loading || !selected || Boolean(downloading);
    let status = '';
    if (loading && !all.length) status = '正在获取版本列表…';
    else if (errMsg && !all.length) status = `获取版本列表失败：${errMsg}`;
    else if (!all.length) status = '暂无可用版本';
    else if (downloading && prog && prog.total) {
      const pct = Math.min(100, Math.round(((prog.received || 0) / prog.total) * 100));
      status = `正在下载 ${prog.file || selected.version}（${window.U.formatBytes(prog.received || 0)} / ${window.U.formatBytes(prog.total)}，${pct}%）`;
    } else if (downloading) status = `正在下载 ${selected.version}…`;
    else if (!list.length) status = '没有匹配的版本';
    const badgeCls = errMsg && !all.length ? 'badge-warn' : 'badge-installed';
    const badgeText = loading && !all.length ? '加载中…' : (all.length ? `${all.length} 个版本` : '历史版本');
    return `<div class="feature-card bedrock-version-card">
      <div class="feature-head">
        <span class="feature-title">基岩版历史版本</span>
        ${window.Components.badge(badgeText, badgeCls)}
      </div>
      <div class="bedrock-version-controls">
        <input class="input bedrock-version-search" id="bedrockVersionSearch" placeholder="搜索版本号，例如 1.21" value="${attr(s.bedrockVersionQuery || '')}" ${loading && !all.length ? 'disabled' : ''}>
        <select class="input bedrock-version-select" id="bedrockVersionSelect" ${disabled ? 'disabled' : ''}>
          ${loading && !all.length ? '<option value="">加载中…</option>' : P.bedrockVersionOptions(app, list)}
        </select>
        <select class="input bedrock-arch-select" id="bedrockArchSelect" ${disabled || archs.length <= 1 ? 'disabled' : ''}>
          ${P.bedrockArchOptions(archs, archKeep)}
        </select>
        <select class="input bedrock-mirror-select" id="bedrockMirrorSelect">
          ${mirrors.map((m) => `<option value="${attr(m.key)}" ${m.key === (s.bedrockMirror || 'cn') ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
        </select>
        <button class="btn btn-soft btn-sm" data-act="bedrock-version-download" ${disabled ? 'disabled' : ''}>${downloading ? '下载中…' : '下载'}</button>
        ${errMsg && !all.length ? `<button class="btn btn-ghost btn-sm" data-act="bedrock-versions-retry">重试</button>` : ''}
      </div>
      ${status || s.bedrockLastFile ? `<div class="bedrock-path" id="bedrockVersionProgress">${esc(status)}${status && s.bedrockLastFile && !downloading ? ' · ' : ''}${!downloading && s.bedrockLastFile ? `已保存：${esc(s.bedrockLastFile)}` : ''}</div>` : ''}
    </div>`;
  };

  // ---------------- 基岩版多版本实例引擎（实验性，设置 → 更多 开启） ----------------

  P.bedrockEngineBuildRows = function (app) {
    const es = app.state.bedrockEngine || {};
    const builds = Array.isArray(es.builds) ? es.builds : [];
    const q = String(es.buildQuery || '').trim().toLowerCase();
    let list = builds;
    if (q) list = list.filter((b) => String(b.version).toLowerCase().includes(q) || String(b.type).toLowerCase().includes(q));
    if (es.buildOnlyLoader) list = list.filter((b) => Array.isArray(b.loaderVersions) && b.loaderVersions.length);
    if (!list.length) {
      if (es.buildsLoading) return '<div class="bde-empty">正在获取可安装的基岩版版本列表…</div>';
      if (es.buildsError) return `<div class="bde-error">获取版本列表失败：${esc(es.buildsError)}</div>`;
      return `<div class="bde-empty">${builds.length ? '没有匹配的版本' : '暂无可安装的版本'}</div>`;
    }
    const pageSize = Math.max(10, Number(es.buildLimit) || 40);
    const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
    const page = Math.min(Math.max(1, Math.floor(Number(es.buildPage) || 1)), totalPages);
    const shown = list.slice((page - 1) * pageSize, page * pageSize);
    const installingKey = es.installing ? `${es.installing.version}|${es.installing.type || ''}` : '';
    const rows = shown.map((b) => {
      const hasLoader = Array.isArray(b.loaderVersions) && b.loaderVersions.length > 0;
      const ch = b.channel === 'preview' ? '预览版' : (b.channel === 'beta' ? 'Beta' : '正式版');
      const date = String(b.released || '').slice(0, 10);
      const btype = String(b.type || '').toLowerCase();
      const rowKey = `${b.version}|${btype}`;
      const tags = [
        `<span class="bde-tag">${esc(btype.toUpperCase())}</span>`,
        btype === 'uwp' ? '<span class="bde-tag ok" title="UWP 版本无需登录微软账号">无需登录</span>' : '<span class="bde-tag" title="由引擎校验正版微软账号">需登录正版</span>',
        `<span class="bde-tag">${esc(ch)}</span>`,
        hasLoader ? `<span class="bde-tag ok" title="可自动安装 LeviLamina；最新版本 ${attr(b.loaderVersions[0] || '')}">支持 LeviLamina</span>` : '',
        (b.installedAs && b.installedAs.length) ? `<span class="bde-tag">已装：${esc(b.installedAs.join('、'))}</span>` : '',
        b.downloaded ? '<span class="bde-tag">安装包已下载</span>' : '',
      ].filter(Boolean).join('');
      return `<div class="bde-item">
        <div class="bde-item-main">
          <div class="bde-item-title">${esc(b.version)} ${tags}</div>
          <div class="bde-item-sub">${date ? `发布于 ${esc(date)}` : ''}${hasLoader ? ` · LeviLamina ${esc(b.loaderVersions.slice(0, 3).join(' / '))}${b.loaderVersions.length > 3 ? ` 等 ${b.loaderVersions.length} 个版本` : ''}` : ''}</div>
        </div>
        <div class="bde-item-acts">
          <button class="btn btn-primary btn-sm" data-act="bd-eng-build-install" data-version="${attr(b.version)}" data-type="${attr(btype)}" ${installingKey ? 'disabled' : ''}>${installingKey === rowKey ? '安装中…' : '安装'}</button>
        </div>
      </div>`;
    }).join('');
    const pager = P.pager({ action: 'bd-eng-builds-page', page, totalPages, cls: 'list-pagination', label: '基岩版版本分页' });
    return rows + pager;
  };

  P.bedrockEngineModResults = function (app) {
    const es = app.state.bedrockEngine || {};
    if (es.modSearching) return '<div class="bde-empty">正在搜索模组库…</div>';
    if (es.modSearchError) return `<div class="bde-error">搜索失败：${esc(es.modSearchError)}</div>`;
    const list = Array.isArray(es.modResults) ? es.modResults : [];
    if (!list.length) return es.modSearched ? '<div class="bde-empty">没有找到匹配的模组</div>' : '';
    const busy = Boolean(es.op);
    return list.map((m) => `<div class="bde-item">
      <div class="bde-item-main">
        <div class="bde-item-title">${esc(m.name || m.id)} <span class="bde-tag">${esc(m.id || '')}</span>${m.latest ? ` <span class="bde-tag ok">${esc(m.latest)}</span>` : ''}</div>
        <div class="bde-item-sub">${esc(m.description || '')}${m.author ? ` · 作者 ${esc(m.author)}` : ''}</div>
      </div>
      <div class="bde-item-acts">
        <button class="btn btn-soft btn-sm" data-act="bd-eng-mod-install" data-pkg="${attr(m.id || '')}" ${busy ? 'disabled' : ''}>安装</button>
      </div>
    </div>`).join('');
  };

  P.bedrockEngineSection = function (app) {
    const es = app.state.bedrockEngine || {};
    const stt = es.status || null;
    const eng = (stt && stt.engine) || es.engine || { installed: false };
    const account = (stt && stt.account) || es.account || null;
    const instances = (stt && stt.instances) || es.instances || [];
    const busyOp = es.op && es.op.label ? es.op : null;
    const badge = window.Components.badge;
    const engBadge = eng.installed
      ? badge(`引擎已就绪 · ${eng.version || ''}`, 'badge-installed')
      : (es.engineDownloading ? badge('下载引擎中…', 'badge-warn') : badge('未下载引擎', 'badge-old'));
    let engBody = '';
    if (eng.installed) {
      const acc = account || {};
      engBody = `<div class="bde-account-row">
        <span class="bde-acc-status">微软账号：${acc.signedIn ? `已登录 <b>${esc(acc.gamertag || '')}</b>` : '未登录（不再强制拦截：可直接尝试安装；GDK 版本仍由引擎要求登录正版账号，UWP 版本无需登录）'}</span>
        <div class="bde-item-acts">
          ${acc.signedIn ? '' : `<button class="btn btn-primary btn-sm" data-act="bd-eng-login" ${es.loggingIn ? 'disabled' : ''}>${es.loggingIn ? '请在系统弹窗中登录…' : '登录微软账号'}</button>`}
          <button class="btn btn-ghost btn-sm" data-act="bd-eng-refresh" ${es.loading ? 'disabled' : ''}>${es.loading ? '刷新中…' : '刷新状态'}</button>
        </div>
      </div>`;
    } else if (es.engineDownloading) {
      const p = es.engineProgress || {};
      const pct = p.total ? Math.min(100, Math.round(((p.received || 0) / p.total) * 100)) : 0;
      engBody = `<div class="bde-progress">
        <div class="bde-progress-text" id="bdEngDownloadText">${esc(p.message || '正在准备下载引擎…')}</div>
        <div class="bde-bar"><i id="bdEngDownloadBar" style="width:${pct}%"></i></div>
      </div>`;
    } else {
      engBody = `<p class="feature-copy">首次使用会从官方 GitHub Release 下载开源的叶子启动器命令行引擎 <b>LeviLauncher.exe</b>（约 39 MB），走镜像加速并校验 SHA-256。它负责基岩版多版本隔离安装、LeviLamina 加载器与模组加载；本启动器只提供图形界面，不打包第三方程序。</p>
      <div class="feature-foot"><button class="btn btn-primary btn-sm" data-act="bd-eng-install-engine">下载引擎（约 39 MB）</button></div>`;
      if (es.engineError) engBody += `<div class="bde-error">${esc(es.engineError)}</div>`;
    }
    const engineCard = `<div class="feature-card bde-card">
      <div class="feature-head"><span class="feature-title">基岩版多版本实例（LeviLauncher 引擎）</span>${engBadge}</div>
      ${engBody}
      ${es.error ? `<div class="bde-error">${esc(es.error)}</div>` : ''}
    </div>`;
    if (!eng.installed) return `<div class="bde-wrap">${engineCard}</div>`;

    const buildsCard = `<div class="feature-card bde-card">
      <div class="feature-head"><span class="feature-title">下载基岩版（独立隔离实例，可多版本共存）</span>${badge(es.buildsLoading ? '加载中…' : `${(es.builds || []).length} 个版本`, 'badge-installed')}</div>
      <div class="bedrock-version-controls bde-controls">
        <input class="input" id="bdEngBuildSearch" placeholder="搜索版本号，例如 1.21 / 1.26.60" value="${attr(es.buildQuery || '')}">
        <label class="bde-check"><input type="checkbox" id="bdEngOnlyLoader" ${es.buildOnlyLoader ? 'checked' : ''}> 只看支持 LeviLamina</label>
        <button class="btn btn-ghost btn-sm" data-act="bd-eng-reload-builds" ${es.buildsLoading ? 'disabled' : ''}>${es.buildsLoading ? '刷新中…' : '刷新列表'}</button>
      </div>
      <div class="bedrock-version-controls bde-controls bde-install-opts">
        <input class="input" id="bdEngInstName" placeholder="实例名称（留空 = 用版本号）" value="${attr((es.installForm && es.installForm.name) || '')}" maxlength="48">
        <label class="bde-check"><input type="checkbox" id="bdEngLoaderChk" ${(!es.installForm || es.installForm.loader !== false) ? 'checked' : ''}> 安装 LeviLamina 加载器</label>
        <label class="bde-check"><input type="checkbox" id="bdEngIsolationChk" ${(!es.installForm || es.installForm.isolation !== false) ? 'checked' : ''}> 版本隔离（独立存档与数据）</label>
      </div>
      <div class="bde-progress" id="bdEngOpWrap" ${busyOp ? '' : 'hidden'}><div class="bde-progress-text" id="bdEngOpStatus">${esc(busyOp ? busyOp.label : '')}</div></div>
      <div id="bdEngBuildList" class="bde-list">${P.bedrockEngineBuildRows(app)}</div>
      <div class="bedrock-path">安装时由引擎从 Xbox CDN 下载对应版本（GDK / UWP）并创建独立实例（版本隔离），同一版本可装多份、多个版本可共存。前端不再因未登录而拦截安装：UWP 版本无需登录微软账号（可在搜索框输入 uwp 筛选），GDK 版本由引擎校验是否登录了拥有基岩版的正版微软账号，未登录时引擎会提示需要登录。标注「支持 LeviLamina」的版本可自动安装加载器（UWP 不支持）。</div>
    </div>`;

    const instRows = instances.length ? instances.map((it) => `<div class="bde-item">
      <div class="bde-item-main">
        <div class="bde-item-title">${esc(it.name)} ${it.isDefault ? '<span class="bde-tag ok">默认</span>' : ''} ${it.running ? '<span class="bde-tag ok">运行中</span>' : ''} <span class="bde-tag">${esc(it.gameVersion || '')}</span> <span class="bde-tag">${esc(String(it.type || '').toUpperCase())} · ${it.channel === 'preview' ? '预览版' : (it.channel === 'beta' ? 'Beta' : '正式版')}</span> ${it.loaderVersion ? `<span class="bde-tag ok">LeviLamina ${esc(it.loaderVersion)}</span>` : '<span class="bde-tag">未装加载器</span>'} ${it.isolated ? '<span class="bde-tag">已隔离</span>' : ''}</div>
        <div class="bde-item-sub">${esc(it.path || '')}</div>
      </div>
      <div class="bde-item-acts">
        <button class="btn btn-primary btn-sm" data-act="bd-eng-instance-launch" data-name="${attr(it.name)}" ${it.running ? 'disabled' : ''}>${it.running ? '运行中' : '启动'}</button>
        <button class="btn btn-soft btn-sm" data-act="bd-eng-instance-mods" data-name="${attr(it.name)}">模组 / 加载器</button>
        <button class="btn btn-ghost btn-sm" data-act="bd-eng-instance-default" data-name="${attr(it.name)}" ${it.isDefault ? 'disabled' : ''}>设为默认</button>
        <button class="btn btn-ghost btn-sm" data-act="bd-eng-instance-remove" data-name="${attr(it.name)}">删除</button>
      </div>
    </div>`).join('') : '<div class="bde-empty">还没有基岩版实例。在上方选择一个版本点击「安装」，即可下载并创建独立隔离的基岩版实例。</div>';
    const instancesCard = `<div class="feature-card bde-card">
      <div class="feature-head"><span class="feature-title">已安装的基岩版实例</span>${badge(`${instances.length} 个实例`, 'badge-installed')}</div>
      <div class="bde-list">${instRows}</div>
    </div>`;

    let modsCard = '';
    const active = instances.find((it) => it.name === es.activeInstance);
    if (active) {
      const mods = Array.isArray(es.mods) ? es.mods : [];
      let modsBody = '';
      if (es.modsLoading) modsBody = '<div class="bde-empty">正在读取模组列表…</div>';
      else if (es.modsError) modsBody = `<div class="bde-error">读取模组失败：${esc(es.modsError)}</div>`;
      else if (!mods.length) modsBody = '<div class="bde-empty">还没有安装模组。</div>';
      else {
        modsBody = mods.map((m) => `<div class="bde-item">
          <div class="bde-item-main">
            <div class="bde-item-title">${esc(m.name || m.ref)} <span class="bde-tag">${esc(m.version || '')}</span> <span class="bde-tag ${m.enabled ? 'ok' : ''}">${m.enabled ? '已启用' : '已禁用'}</span> ${m.outdated && m.latest ? `<span class="bde-tag warn">可更新 ${esc(m.latest)}</span>` : ''} <span class="bde-tag">${m.source === 'catalog' ? '模组库' : '本地'}</span></div>
            <div class="bde-item-sub">${esc(m.ref || '')}${m.mods && m.mods.length > 1 ? ` · 含 ${m.mods.length} 个模组` : ''}</div>
          </div>
          <div class="bde-item-acts">
            <button class="btn btn-ghost btn-sm" data-act="bd-eng-mod-toggle" data-ref="${attr(m.ref)}" data-enabled="${m.enabled ? '1' : '0'}" ${es.op ? 'disabled' : ''}>${m.enabled ? '禁用' : '启用'}</button>
            <button class="btn btn-ghost btn-sm" data-act="bd-eng-mod-remove" data-ref="${attr(m.ref)}" ${es.op ? 'disabled' : ''}>删除</button>
          </div>
        </div>`).join('');
      }
      modsCard = `<div class="feature-card bde-card">
        <div class="feature-head"><span class="feature-title">模组与加载器 · ${esc(active.name)}</span>${active.loaderVersion ? badge(`LeviLamina ${active.loaderVersion}`, 'badge-installed') : badge('未安装 LeviLamina', 'badge-old')}</div>
        <div class="bedrock-version-controls bde-controls">
          <button class="btn btn-soft btn-sm" data-act="bd-eng-loader-install" data-name="${attr(active.name)}" ${es.op ? 'disabled' : ''}>${active.loaderVersion ? '更新 / 重装 LeviLamina' : '安装 LeviLamina 加载器'}</button>
          <button class="btn btn-soft btn-sm" data-act="bd-eng-import" data-name="${attr(active.name)}" ${es.op ? 'disabled' : ''}>导入本地文件（.mcmod / .dll / .zip / 资源包 / 存档）</button>
          <button class="btn btn-ghost btn-sm" data-act="bd-eng-mods-reload" data-name="${attr(active.name)}" ${es.modsLoading ? 'disabled' : ''}>刷新模组</button>
          <button class="btn btn-ghost btn-sm" data-act="bd-eng-mods-close">收起</button>
        </div>
        <div class="bedrock-path">LeviLamina 仅支持受支持的 GDK 版本；其他版本可正常启动但不能加载原生模组。模组可来自 LeviMC 模组库或本地 .mcmod / .dll / .zip 文件，安装到该实例的独立模组目录。</div>
        <div class="bedrock-version-controls bde-controls" style="margin-top:9px">
          <input class="input" id="bdEngModSearch" placeholder="搜索 LeviLamina 模组库（如 chat / economy / world）" value="${attr(es.modQuery || '')}">
          <button class="btn btn-primary btn-sm" data-act="bd-eng-mod-search" ${es.modSearching ? 'disabled' : ''}>${es.modSearching ? '搜索中…' : '搜索'}</button>
        </div>
        <div id="bdEngModResults" class="bde-list">${P.bedrockEngineModResults(app)}</div>
        <div class="bde-subtitle">已安装模组</div>
        <div class="bde-list">${modsBody}</div>
      </div>`;
    }
    return `<div class="bde-wrap">${engineCard}${buildsCard}${instancesCard}${modsCard}</div>`;
  };

  P.bedrockPanel = function (app) {
    const b = app.state.bedrock;
    if (!b) return window.Components.loading('正在检测本机基岩版…');
    const installed = Boolean(b.installed);
    const editions = b.editions || [];
    return `
      <div class="bedrock-hero">
        <div class="bedrock-main">
          <div class="bedrock-title-line">
            <h2 class="bedrock-title">Minecraft 基岩版</h2>
            ${installed ? window.Components.badge('已检测到', 'badge-installed') : window.Components.badge('未检测到', 'badge-old')}
            ${b.platform !== 'windows' ? window.Components.badge('仅 Windows 支持检测', 'badge-warn') : ''}
          </div>
          <p class="bedrock-copy">${installed
            ? `本机已安装基岩版${b.version ? `，版本 ${esc(b.version)}` : ''}。点击“启动基岩版”即可通过系统应用入口启动。`
            : '没有在系统中检测到商店版基岩版。可以在下方下载 Mojang 官方安装程序，或前往 Microsoft Store 安装。'}</p>
          <div class="bedrock-meta">
            ${editions.map((e) => window.Components.badge(`${e.name.replace('Microsoft.', '')} ${e.version || ''}`.trim(), 'badge-loader')).join('')}
          </div>
          ${b.note ? `<div class="bedrock-path">${esc(b.note)}</div>` : ''}
          ${b.path ? `<div class="bedrock-path">安装位置：${esc(b.path)}</div>` : ''}
          <div class="bedrock-actions">
            <button class="btn btn-primary" data-act="bedrock-start" ${installed ? '' : 'disabled title="未检测到已安装的基岩版"'}>启动基岩版</button>
            <button class="btn btn-ghost" data-act="bedrock-refresh">重新检测</button>
            ${b.path || editions.some((e) => e.dataDir) ? `<button class="btn btn-ghost" data-act="bedrock-folder" data-path="${attr(b.path || (editions.find((e) => e.dataDir) || {}).dataDir || '')}">打开目录</button>` : ''}
            <button class="btn btn-ghost" data-act="bedrock-store">Microsoft Store</button>
          </div>
        </div>
      </div>

      ${(app.state.settings && app.state.settings.bedrockEngine && window.U.isWindows()) ? P.bedrockEngineSection(app) : ''}

      <div class="bedrock-grid">
        <div class="feature-card">
          <div class="feature-head"><span class="feature-title">下载基岩版最新版</span>${window.Components.badge('官方安装程序', 'badge-installed')}</div>
          <p class="feature-copy">通过 Mojang 官方 Windows 基岩版安装程序（MinecraftInstaller.exe，约 33 MB）下载并安装。下载完成后可直接运行安装程序。</p>
          <div class="feature-foot">
            <button class="btn btn-soft btn-sm" data-act="bedrock-latest">下载官方安装程序</button>
            <button class="btn btn-ghost btn-sm" data-act="bedrock-installer">运行安装程序</button>
          </div>
        </div>
        <div class="feature-card">
          <div class="feature-head"><span class="feature-title">基岩版模组 / 地图导入</span>${window.Components.badge('可用', 'badge-installed')}</div>
          <p class="feature-copy">支持本地导入 .mcpack / .mcaddon / .mcworld / .mctemplate：选择文件后会交给已安装的 Minecraft 基岩版自动导入。可从 MCPEDL 等站点下载后使用。</p>
          <div class="feature-foot">
            <button class="btn btn-soft btn-sm" data-act="bedrock-import">导入模组 / 地图</button>
            <button class="btn btn-ghost btn-sm" data-act="open-url" data-url="https://mcpedl.com/">打开 MCPEDL</button>
          </div>
        </div>
      </div>

      <div style="margin-top:13px">${P.bedrockVersionCard(app)}</div>

      <div class="panel" style="margin-top:13px;padding:12px 15px">
        <div class="status-line" style="margin:0"><span>历史版本数据来源：mcappx.com，安装包从 Xbox CDN 中国大陆镜像节点获取。下载完成后可在 downloads/bedrock 目录找到安装包。</span></div>
      </div>
    `;
  };

  // ---------------- 世界 ----------------

  const WM_KIND_LABELS = { mods: '模组', shaderpacks: '光影包', resourcepacks: '材质包' };

  P.worlds = function (app) {
    const st = app.state;
    const d = st.worldsData;
    if (!d) return `<section class="page">${window.Components.loading('正在读取存档…')}</section>`;
    if (st.worldDetail) return P.worldDetail(app, st.worldDetail);
    const groups = (Array.isArray(d.versions) && d.versions.length)
      ? d.versions
      : [{ id: '__shared__', label: '共享目录', dir: d.dir, worlds: d.worlds || [] }];
    const active = groups.find((g) => g.id === st.worldsVersion) || groups[0];
    const worlds = active.worlds || [];
    const tabButton = (g) => `<button class="world-version-tab ${g.id === active.id ? 'active' : ''}" data-act="world-tab" data-version="${attr(g.id)}">
          <span class="wv-name">${esc(g.label)}</span>
          <span class="wv-count">${(g.worlds || []).length} 个世界</span>
        </button>`;
    const tabStyle = (st.settings && st.settings.worldTabStyle) || 'static';
    let versionBarHtml = '';
    if (tabStyle === 'marquee') {
      const prefRows = Math.max(1, Math.round(Number(st.settings && st.settings.worldTabRows) || 2));
      const maxRows = Math.max(1, Math.floor(groups.length / 3));
      const rowCount = Math.min(prefRows, maxRows, groups.length);
      const rowBuckets = Array.from({ length: rowCount }, () => []);
      groups.forEach((g, i) => rowBuckets[i % rowCount].push(g));
      const versionRows = rowBuckets.map((bucket, ri) => {
        const once = bucket.map(tabButton).join('');
        const repeats = Math.max(2, Math.ceil(12 / Math.max(1, bucket.length)));
        let groupHtml = once;
        for (let k = 1; k < repeats; k++) groupHtml += `<span class="wv-rep" aria-hidden="true">${once}</span>`;
        const duration = (34 + (ri % 3) * 7).toFixed(1);
        const delay = (-(ri * 3.7)).toFixed(1);
        return `<div class="world-version-row" style="--wv-duration:${duration}s;--wv-delay:${delay}s">
          <div class="world-version-track">
            <div class="wv-group">${groupHtml}</div>
            <div class="wv-group" aria-hidden="true">${groupHtml}</div>
          </div>
        </div>`;
      }).join('');
      versionBarHtml = `<div class="world-version-rows">${versionRows}</div>`;
    } else {
      const prefRows = Math.max(1, Math.round(Number(st.settings && st.settings.worldTabRows) || 1));
      const rowCount = Math.min(prefRows, Math.max(1, groups.length));
      if (rowCount <= 1) {
        versionBarHtml = `<div class="world-tabs-static">${groups.map(tabButton).join('')}</div>`;
      } else {
        const perRow = Math.ceil(groups.length / rowCount);
        const rows = [];
        for (let r = 0; r < rowCount; r++) {
          const chunk = groups.slice(r * perRow, (r + 1) * perRow);
          if (chunk.length) rows.push(`<div class="world-tabs-static">${chunk.map(tabButton).join('')}</div>`);
        }
        versionBarHtml = `<div class="world-tabs-static-rows">${rows.join('')}</div>`;
      }
    }
    const tab = st.worldsTab || 'worlds';
    const tabs = [
      ['worlds', '存档', `${worlds.length} 个`],
      ['mods', '模组', ''],
      ['shaderpacks', '光影包', ''],
      ['resourcepacks', '材质包', ''],
    ];
    const subTabs = `<div class="segmented worlds-subtabs" role="tablist">
      ${tabs.map(([k, n, c]) => `<button type="button" role="tab" data-act="worlds-tab" data-tab="${k}" class="${tab === k ? 'active' : ''}">${n}${c ? ` <em>${c}</em>` : ''}</button>`).join('')}
    </div>`;
    const worldsHtml = worlds.length ? `<div class="world-list">
        ${worlds.map((w) => `<div class="world-row wm-world-row" data-act="world-manage" data-path="${attr(w.path)}" data-group="${attr(active.id)}" role="button" tabindex="0">
          <span class="world-icon">${w.icon ? `<img src="${attr(w.icon)}" alt="">` : '<span data-icon="box" data-icon-size="18"></span>'}</span>
          <div class="world-main">
            <div class="world-name">${esc(w.name)}</div>
            <div class="world-meta">${w.mcVersion ? esc(w.mcVersion) + ' · ' : ''}${esc(window.U.timeAgo(w.mtime))} · ${esc(window.U.formatBytes(w.size))}</div>
          </div>
          <div class="world-actions">
            <button class="btn btn-soft btn-sm" data-act="world-manage" data-path="${attr(w.path)}" data-group="${attr(active.id)}">管理</button>
            <button class="btn btn-ghost btn-sm" data-act="world-open" data-path="${attr(w.path)}">打开</button>
            <button class="btn btn-danger btn-sm" data-act="world-delete" data-path="${attr(w.path)}" data-name="${attr(w.name)}">删除</button>
          </div>
        </div>`).join('')}
      </div>` : `<div class="panel">${window.Components.empty('globe', '这个版本还没有存档', '启动一次该版本并创建世界后，存档会出现在这里')}</div>`;
    return `<section class="page">
      <div class="page-head">
        <h1 class="page-title">世界管理</h1>
        <div class="page-head-actions">
          <button class="btn btn-ghost btn-sm" data-act="worlds-refresh">刷新</button>
          <button class="btn btn-ghost btn-sm" data-act="open-saves">打开存档目录</button>
        </div>
      </div>
      ${versionBarHtml}
      ${subTabs}
      ${tab === 'worlds' ? worldsHtml : P.worldRes(app, st.wmRes, tab)}
    </section>`;
  };

  // 版本级资源管理面板（模组 / 光影包 / 材质包），跟随当前选中的版本
  P.worldRes = function (app, res, tab) {
    const label = WM_KIND_LABELS[tab] || '模组';
    if (!res || res.kind !== tab) {
      return `<div class="panel">${window.Components.loading(`正在读取${label}…`)}</div>`;
    }
    const items = Array.isArray(res.items) ? res.items : [];
    const q = String(res.query || '').trim().toLowerCase();
    const filtered = q ? items.filter((it) => `${it.title} ${it.name} ${it.version || ''}`.toLowerCase().includes(q)) : items;
    const selectedCount = items.filter((it) => res.selected && res.selected[it.name]).length;
    const allChecked = filtered.length > 0 && filtered.every((it) => res.selected && res.selected[it.name]);
    const rowsHtml = res.loading
      ? window.Components.loading(`正在读取${label}…`)
      : (filtered.length ? filtered.map((it) => {
        const upd = res.updates && res.updates[it.name];
        const isUpgrading = res.upgrading === it.name;
        const titlePrefix = it.modId && it.title && it.modId.toLowerCase() !== it.title.toLowerCase() ? `[${it.modId}] ` : '';
        const sel = Boolean(res.selected && res.selected[it.name]);
        return `<div class="wm-item ${sel ? 'selected' : ''} ${it.enabled ? '' : 'is-disabled'}" data-wm-item="${attr(it.name)}">
          <label class="wm-check-wrap" data-stop="1"><input type="checkbox" class="wm-check" data-name="${attr(it.name)}" ${sel ? 'checked' : ''}></label>
          <span class="wm-item-ico">${icon(tab === 'shaderpacks' ? 'sparkles' : tab === 'resourcepacks' ? 'layers' : 'box', 22, 1.5)}</span>
          <div class="wm-item-main" data-act="wm-item-select" data-name="${attr(it.name)}">
            <div class="wm-item-title">${esc(titlePrefix + it.title)}</div>
            <div class="wm-item-meta">${it.version ? esc('v' + it.version + ' · ') : ''}${esc(it.name)}${it.enabled ? '' : ' · 已禁用'}</div>
          </div>
          <div class="wm-item-side">
            ${upd && upd.status === 'update' ? `<button class="btn btn-primary btn-xs wm-upd-btn" data-act="wm-item-upgrade" data-name="${attr(it.name)}" ${isUpgrading ? 'disabled' : ''}>${isUpgrading ? '升级中…' : `升级 → ${esc(upd.latestVersion)}`}</button>` : ''}
            ${upd && upd.status === 'latest' ? '<span class="wm-state-tag ok">已最新</span>' : ''}
            ${upd && upd.status === 'manual' ? '<span class="wm-state-tag">手动安装</span>' : ''}
            <div class="wm-item-acts">
              <button class="wm-ico-btn" title="详情" aria-label="详情" data-act="wm-item-info" data-name="${attr(it.name)}">${icon('info', 16)}</button>
              <button class="wm-ico-btn" title="打开所在文件夹" aria-label="打开所在文件夹" data-act="wm-item-folder" data-name="${attr(it.name)}">${icon('folder', 16)}</button>
              <button class="wm-ico-btn" title="${it.enabled ? '禁用' : '启用'}" aria-label="${it.enabled ? '禁用' : '启用'}" data-act="wm-item-toggle" data-name="${attr(it.name)}">${it.enabled ? '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8 12h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>' : icon('plus', 16)}</button>
              <button class="wm-ico-btn danger" title="删除" aria-label="删除" data-act="wm-item-delete" data-name="${attr(it.name)}">${icon('trash', 16)}</button>
            </div>
          </div>
        </div>`;
      }).join('') : `<div class="wm-empty">${window.Components.empty('box', `暂无${label}`, '')}</div>`);
    return `
      <div class="panel wm-toolbar-panel">
        <div class="wm-search-row">
          <div class="search-box wm-search-box">
            ${icon('search', 15)}
            <input class="input" id="wmItemSearch" placeholder="搜索 ${label} 名称 / 文件名" value="${attr(res.query || '')}" autocomplete="off">
          </div>
          ${res.checkingUpdates ? `<span class="wm-check-status" id="wmUpdateStatus">正在检查更新… ${res.updateProgress || ''}</span>` : ''}
        </div>
      </div>
      <div class="panel wm-actions-panel">
        <button class="btn btn-ghost btn-sm" data-act="wm-open-dir">打开文件夹</button>
        <button class="btn btn-ghost btn-sm" data-act="wm-install-local">从文件安装</button>
        <button class="btn btn-ghost btn-sm" data-act="wm-download-new" data-kind="${tab}">下载新${label}</button>
        ${tab === 'mods' ? `<button class="btn btn-ghost btn-sm" data-act="wm-check-updates" ${res.checkingUpdates ? 'disabled' : ''}>${res.checkingUpdates ? '检查中…' : '检查更新'}</button>` : ''}
        <button class="btn btn-ghost btn-sm" data-act="wm-select-all" data-checked="${allChecked ? '0' : '1'}">${allChecked ? '取消全选' : '全选'}</button>
        ${selectedCount > 0 ? `<button class="btn btn-soft btn-sm" data-act="wm-bulk-toggle">启用/禁用所选 (${selectedCount})</button>
        <button class="btn btn-danger btn-sm" data-act="wm-bulk-delete">删除所选 (${selectedCount})</button>` : ''}
      </div>
      <div class="panel wm-list-panel">
        <div class="wm-list-head"><span>全部 (${filtered.length})</span></div>
        <div class="wm-list">${rowsHtml}</div>
      </div>`;
  };

  P.worldDetail = function (app, wd) {
    return `<section class="page wm-detail-page">
      <div class="page-head wm-detail-head">
        <div class="wm-head-left">
          <button class="btn btn-ghost btn-sm" data-act="world-detail-back">← 返回</button>
          <h1 class="page-title">${esc(wd.name)}</h1>
        </div>
        <div class="page-head-actions">
          <button class="btn btn-ghost btn-sm" data-act="wm-refresh">刷新</button>
        </div>
      </div>
      <div class="panel wm-overview-card">
        <div class="wm-ov-top">
          <span class="world-icon wm-ov-icon">${wd.icon ? `<img src="${attr(wd.icon)}" alt="">` : icon('globe', 24)}</span>
          <div>
            <div class="wm-ov-name">${esc(wd.name)}</div>
            <div class="wm-ov-meta">${esc(wd.groupLabel || wd.groupId)}</div>
          </div>
        </div>
        <div class="wm-ov-grid">
          <div class="wm-ov-item"><span>世界版本</span><b>${esc(wd.mcVersion || '未知')}</b></div>
          <div class="wm-ov-item"><span>所属版本组</span><b>${esc(wd.versionId || wd.groupId || '共享目录')}</b></div>
          <div class="wm-ov-item"><span>最后游玩</span><b>${esc(window.U.timeAgo(wd.mtime || Date.now()))}</b></div>
          <div class="wm-ov-item"><span>占用空间</span><b>${esc(window.U.formatBytes(wd.size || 0))}</b></div>
        </div>
        <div class="wm-ov-actions">
          <button class="btn btn-primary btn-sm" data-act="world-transfer">换版本</button>
          ${wd.groupId !== '__shared__' ? '<button class="btn btn-soft btn-sm" data-act="world-upgrade-version">升级所属版本</button>' : ''}
          <button class="btn btn-ghost btn-sm" data-act="world-export">导出备份</button>
          <button class="btn btn-ghost btn-sm" data-act="world-open" data-path="${attr(wd.worldPath)}">打开文件夹</button>
          <button class="btn btn-danger btn-sm" data-act="world-delete" data-path="${attr(wd.worldPath)}" data-name="${attr(wd.name)}">删除世界</button>
        </div>
      </div>
    </section>`;
  };

  // ---------------- 种子地图 ----------------

  P.seedmap = function (app) {
    const prefs = (window.SeedMap && window.SeedMap.getPrefs)
      ? window.SeedMap.getPrefs()
      : { seed: '云杉', version: 'java:1.21.4', size: 128, chunks: 20, mode: '2d' };
    const versionKey = prefs.version || 'java:1.21.4';
    const versionLabel = (window.SeedMap && window.SeedMap.resolveVersion)
      ? window.SeedMap.resolveVersion(versionKey).label
      : 'Java 1.21.4';
    const versionOpts = ['<option value="bedrock:latest">基岩版（最新）</option>'];
    if (versionKey !== 'bedrock:latest') {
      versionOpts.push(`<option value="${attr(versionKey)}" selected>${attr(versionLabel)}</option>`);
    }
    const sizes = [96, 128, 160];
    const chunks = Number(prefs.chunks) || 20;
    const allow3d = Boolean(app && app.state && app.state.settings && app.state.settings.seedmap3d);
    const mode3d = allow3d && prefs.mode === '3d';
    return `<section class="page seedmap-page ${mode3d ? 'mode-3d' : 'mode-2d'}">
      <div class="page-head">
        <div>
          <h1 class="page-title">种子地图</h1>
          <p class="page-sub">输入世界种子并选择游戏版本（Java 全部版本 / 基岩版最新），默认以 2D 地图显示 20×20 区块（400 个区块）的真实群系与结构标记（村庄、神殿、要塞、矿井等，按所选版本的世界生成算法计算），滚动鼠标滚轮缩放地图即可调整区块范围（放大范围变小、缩小范围变大，最小 5×5、缩小无上限），也可以直接打开本地存档查询。</p>
        </div>
        <div class="page-head-actions">
          <button class="btn btn-ghost btn-sm" data-sm="random">随机种子</button>
          <button class="btn btn-ghost btn-sm" data-sm="copy">复制种子</button>
        </div>
      </div>
      <div class="sm-modebar">
        <div class="segmented sm-mode-seg" id="smModeSeg" aria-label="地图模式">
          <button type="button" data-sm-mode="2d" class="${mode3d ? '' : 'active'}">2D 地图</button>
          ${allow3d ? `<button type="button" data-sm-mode="3d" class="${mode3d ? 'active' : ''}">3D 地形</button>` : ''}
        </div>
        <span class="sm-mode-tip">${allow3d ? '2D 区块地图（默认 20×20 区块，滚轮缩放调整范围：最小 5×5、缩小无上限）· 3D 地形预览已开启（默认仍为 2D）' : '默认 2D 区块地图 · 20×20 区块默认范围 · 滚轮平滑缩放并调整区块范围（最小 5×5、缩小无上限）'}</span>
      </div>
      <div class="sm-controls">
        <div class="sm-field sm-field-seed">
          <span class="sm-label">世界种子</span>
          <div class="sm-seed-row">
            <input id="smSeedInput" class="input" type="text" maxlength="48" spellcheck="false" autocomplete="off" placeholder="输入数字或文字种子" value="${attr(prefs.seed)}">
            <button type="button" class="btn btn-primary btn-sm" data-sm="generate">生成地形</button>
          </div>
        </div>
        <div class="sm-field sm-field-version">
          <span class="sm-label">游戏版本</span>
          <select id="smVersionSelect" class="input sm-select" data-search="1" title="选择要查询的游戏版本" aria-label="游戏版本">${versionOpts.join('')}</select>
        </div>
        <div class="sm-field sm-field-3d">
          <span class="sm-label">采样范围</span>
          <div class="segmented sm-seg" id="smSizeSeg">
            ${sizes.map((n) => `<button type="button" data-sm-size="${n}" class="${Number(prefs.size) === n ? 'active' : ''}">${n}</button>`).join('')}
          </div>
        </div>
        <div class="sm-field sm-field-world">
          <span class="sm-label">本地存档</span>
          <select id="smWorldSelect" class="input sm-select" data-search="1" disabled><option value="">正在读取存档…</option></select>
        </div>
      </div>
      <div class="sm-stage" id="smStage">
        <canvas id="smCanvas2d" class="sm-canvas2d" aria-label="2D 区块地图"></canvas>
        <canvas id="smCanvas" aria-label="3D 种子地形预览"></canvas>
        <div class="sm-hud sm-hud-info" id="smHudInfo"></div>
        <div class="sm-hud-actions">
          <button type="button" class="sm-chip-btn" data-sm="auto" title="让地形缓慢自动旋转">自动旋转</button>
          <button type="button" class="sm-chip-btn" data-sm="top" title="从正上方俯视">俯视</button>
          <button type="button" class="sm-chip-btn" data-sm="reset" title="${mode3d ? '重置相机视角' : '恢复整图居中显示'}">重置视角</button>
          <button type="button" class="sm-chip-btn" data-sm="save" title="把当前画面保存为 PNG 图片">保存图片</button>
        </div>
        <div class="sm-legend" id="smLegend"></div>
        <div class="sm-hint">${mode3d ? '左键拖动旋转 · 滚轮缩放 · 右键拖动平移 · 双击重置 · 悬停/点击图钉查看标记' : '拖动平移地图（拖到未加载区域按需加载）· 滚轮缩放视野（最小 5×5，缩小无上限）· 双击恢复 20×20 · 悬停/点击图钉查看标记'}</div>
        <div class="sm-notice" id="smNotice" hidden></div>
        <div class="sm-tip" id="smTip" hidden></div>
      </div>
      <div class="sm-markers" id="smMarkers">
        <div class="sm-markers-head">
          <span class="sm-markers-title">结构标记</span>
          <span class="sm-markers-sub">按所选版本的真实世界生成算法计算结构坐标，仅列出该版本存在的结构；点击圆片开关图层，点击地图上的图标查看坐标与说明。</span>
          <span class="sm-markers-actions">
            <button type="button" class="sm-chip-btn sm-chip-btn-sm" data-sm="all-on">全部显示</button>
            <button type="button" class="sm-chip-btn sm-chip-btn-sm" data-sm="all-off">全部隐藏</button>
          </span>
        </div>
        <div class="sm-marker-chips" id="smMarkerChips"></div>
      </div>
      <div class="sm-stats" id="smStats"></div>
    </section>`;
  };

  // ---------------- 多人 / 联系 ----------------

  P.terracottaStateText = function (tc) {
    const t = tc || {};
    if (!t.loaded) return '检测中…';
    if (t.downloading) return `下载中 ${Number(t.percent) || 0}%`;
    if (!t.installed) return '未下载';
    if (!t.running) return '已下载 · 未启动';
    const st = (t.state && t.state.state) || 'waiting';
    const map = {
      waiting: '已启动 · 待机', 'host-scanning': '等待开放局域网', 'host-starting': '正在创建房间',
      'host-ok': '房间已就绪', 'guest-connecting': '正在加入', 'guest-starting': '正在加入',
      'guest-ok': '已加入房间', exception: '连接异常',
    };
    return map[st] || '运行中';
  };

  P.terracottaStateTone = function (tc) {
    const t = tc || {};
    if (!t.loaded || t.downloading) return '';
    if (!t.installed) return 'off';
    if (!t.running) return 'warn';
    const st = (t.state && t.state.state) || 'waiting';
    if (st === 'host-ok' || st === 'guest-ok') return 'ok';
    if (st === 'exception') return 'warn';
    return '';
  };

  // 陶瓦联机房间：人数按当前玩家列表统计；Minecraft 局域网「最大玩家数」默认上限为 8 人
  const TC_ROOM_MAX = 8;

  P.terracottaPlayers = function (app, fallbackRole, list) {
    const tc = (app.state && app.state.terracotta) || {};
    const st = tc.state || {};
    const accounts = (app.state && app.state.accounts) || {};
    const accountName = accounts.active && accounts.active.name ? String(accounts.active.name) : '';
    const selfName = (tc.playerInput && tc.playerInput.trim()) || accountName || '玩家';
    const raw = list === undefined ? st.profiles : list;
    let items = Array.isArray(raw) ? raw.filter((p) => p && (p.name || p.machine_id)) : [];
    if (!items.length) {
      if (!fallbackRole) return [];
      items = [{ name: selfName, kind: fallbackRole === 'host' ? 'HOST' : 'LOCAL', self: true }];
    }
    // 房主始终置顶，其余玩家保持原有顺序（稳定排序）
    return items
      .map((p, i) => ({ p, i, host: String(p.kind || '').toUpperCase() === 'HOST' }))
      .sort((a, b) => (Number(b.host) - Number(a.host)) || (a.i - b.i))
      .map((x) => x.p);
  };

  P.terracottaRoomInfo = function (app) {
    const tc = (app.state && app.state.terracotta) || {};
    if (!tc.running) return { count: 0, max: TC_ROOM_MAX, show: false };
    const st = tc.state || {};
    const kind = String(st.state || 'waiting');
    const role = tc.role === 'host' || tc.role === 'guest' ? tc.role : '';
    const active = kind.indexOf('host-') === 0 || kind.indexOf('guest-') === 0;
    const fallbackRole = kind.indexOf('host-') === 0 ? 'host' : kind.indexOf('guest-') === 0 ? 'guest' : role;
    const count = P.terracottaPlayers(app, fallbackRole).length;
    return { count, max: Math.max(TC_ROOM_MAX, count), show: Boolean(active || role) };
  };

  P.terracottaLive = function (app) {
    const tc = (app.state && app.state.terracotta) || {};
    if (!tc.running) return '';
    const st = tc.state || {};
    const kind = st.state || 'waiting';
    const role = tc.role === 'host' || tc.role === 'guest' ? tc.role : '';
    const hostCode = tc.hostCode || st.room || '';
    const roomHero = (code, withRefresh = true) => `<div class="tc-room-hero">
        <code class="tc-room-big" id="tcRoomCode">${esc(code || '')}</code>
        <span class="tc-room-actions">
          <button type="button" class="tc-room-btn" data-act="tc-copy" data-copy="room">复制</button>
          ${withRefresh ? '<button type="button" class="tc-room-btn" data-act="tc-new-code">刷新</button>' : ''}
        </span>
      </div>`;
    const players = (list, fallbackRole) => {
      const items = P.terracottaPlayers(app, fallbackRole, list);
      if (!items.length) return '';
      return `<div class="tc-players" id="tcPlayers">${items.map((p) => {
        const name = String(p.name || '玩家');
        const isHost = String(p.kind || '').toUpperCase() === 'HOST';
        const letter = name.slice(0, 1).toUpperCase() || '?';
        const avatar = `https://minotar.net/avatar/${encodeURIComponent(name)}/64`;
        return `<div class="tc-player">
          <span class="avatar tc-player-avatar"><img src="${attr(avatar)}" alt="" loading="lazy" onerror="this.remove()"><span class="avatar-letter">${esc(letter)}</span></span>
          <span class="tc-player-name">${esc(name)}</span>
          <span class="tc-player-role ${isHost ? 'host' : 'guest'}">${isHost ? '房主' : '访客'}</span>
        </div>`;
      }).join('')}</div>`;
    };
    const roleSwitch = `<div class="tc-role-switch" role="group" aria-label="联机身份">
      <button type="button" class="tc-role-tab ${role === 'host' ? 'active' : ''}" data-act="tc-role" data-role="host"><span data-icon="gamepad" data-icon-size="15"></span>我是房主</button>
      <button type="button" class="tc-role-tab ${role === 'guest' ? 'active' : ''}" data-act="tc-role" data-role="guest"><span data-icon="send" data-icon-size="15"></span>我是访客</button>
    </div>`;

    if (kind === 'host-scanning' || kind === 'host-starting') {
      const text = kind === 'host-scanning' ? '等待游戏内「对局域网开放」…' : '正在创建房间…';
      return `<div class="tc-stage">
        ${roomHero(st.room || hostCode, true)}
        <div class="tc-status"><span class="tc-pulse"></span><span>${text}</span><button class="btn btn-ghost btn-sm" data-act="tc-reset">取消</button></div>
        ${players(st.profiles, 'host')}
      </div>`;
    }
    if (kind === 'host-ok') {
      return `<div class="tc-stage">
        ${roomHero(st.room || hostCode, false)}
        <div class="tc-status"><span class="tc-pulse"></span><span>房间已开启</span><button class="btn btn-ghost btn-sm" data-act="tc-reset">关闭房间</button></div>
        ${players(st.profiles, 'host')}
      </div>`;
    }
    if (kind === 'guest-connecting' || kind === 'guest-starting') {
      return `<div class="tc-stage"><div class="tc-status"><span class="tc-pulse"></span><span>正在加入房间…</span><button class="btn btn-ghost btn-sm" data-act="tc-reset">取消</button></div></div>`;
    }
    if (kind === 'guest-ok') {
      return `<div class="tc-stage"><div class="tc-result">
        <span class="tc-label">已加入 · 直连地址</span>
        <code class="tc-code">${esc(st.url || '127.0.0.1:25565')}</code>
        <button class="btn btn-primary btn-sm" data-act="tc-copy" data-copy="url">复制地址</button>
        <button class="btn btn-ghost btn-sm" data-act="tc-reset">离开房间</button>
      </div>${players(st.profiles, 'guest')}</div>`;
    }
    if (kind === 'exception') {
      const reason = { 0: '无法连接房主', 1: '与房主的连接中断', 2: '联机核心崩溃', 3: '房主联机核心崩溃', 4: '房主已退出存档', 5: '协议错误' }[Number(st.type)] || '连接异常';
      return `<div class="tc-stage"><div class="tc-result"><span class="tc-label">${esc(reason)}</span><button class="btn btn-soft btn-sm" data-act="tc-reset">返回待机</button></div></div>`;
    }
    // 待机：先选择身份（房主 / 访客），再展开对应联机菜单
    if (!role) {
      return `<div class="tc-roles">
        <button type="button" class="tc-role" data-act="tc-role" data-role="host">
          <span class="tc-role-ico" data-icon="gamepad" data-icon-size="26"></span>
          <span class="tc-role-name">我是房主</span>
        </button>
        <button type="button" class="tc-role" data-act="tc-role" data-role="guest">
          <span class="tc-role-ico" data-icon="send" data-icon-size="26"></span>
          <span class="tc-role-name">我是访客</span>
        </button>
      </div>`;
    }
    if (role === 'host') {
      return `<div class="tc-stage">${roleSwitch}
        ${roomHero(hostCode, true)}
        <div class="tc-form">
          <label class="tc-field">
            <span class="tc-field-label">显示名</span>
            <input class="input" id="tcPlayer" placeholder="可选" value="${attr(tc.playerInput || '')}">
          </label>
          <button class="btn btn-primary" data-act="tc-create"><span data-icon="plus" data-icon-size="15"></span>创建房间</button>
        </div>
        ${players(null, 'host')}
      </div>`;
    }
    return `<div class="tc-stage">${roleSwitch}
      <div class="tc-form">
        <label class="tc-field">
          <span class="tc-field-label">邀请码</span>
          <input class="input" id="tcRoom" placeholder="输入房主发来的邀请码" value="${attr(tc.roomInput || '')}">
        </label>
        <label class="tc-field">
          <span class="tc-field-label">显示名</span>
          <input class="input" id="tcPlayer" placeholder="可选" value="${attr(tc.playerInput || '')}">
        </label>
        <button class="btn btn-primary" data-act="tc-join"><span data-icon="link" data-icon-size="15"></span>加入房间</button>
      </div>
      ${players(null, 'guest')}
    </div>`;
  };

  P.multiplayer = function (app) {
    const s = app.state;
    const servers = (s.settings && Array.isArray(s.settings.servers)) ? s.settings.servers : [];
    const cur = s.selectedVersion || '';
    const tc = s.terracotta || {};
    const tcState = P.terracottaStateText(tc);
    const tcTone = P.terracottaStateTone(tc);
    const room = P.terracottaRoomInfo(app);
    const tcAction = !tc.downloading && !tc.installed
      ? `<button class="btn btn-primary btn-sm" id="tcDlBtn" data-act="tc-download">下载陶瓦联机</button>
         <button class="btn btn-ghost btn-sm" data-act="tc-refresh">重新检测</button>`
      : tc.downloading
        ? `<button class="btn btn-primary btn-sm" id="tcDlBtn" disabled>下载中 ${Number(tc.percent) || 0}%</button>
           <button class="btn btn-ghost btn-sm" data-act="tc-refresh">重新检测</button>`
        : tc.running
          ? `<button class="btn btn-primary btn-sm" data-act="tc-refresh">重新检测</button>
             <button class="btn btn-ghost btn-sm" data-act="tc-stop">停止联机</button>`
          : `<button class="btn btn-primary btn-sm" data-act="tc-start">一键启动</button>
             <button class="btn btn-ghost btn-sm" data-act="tc-refresh">重新检测</button>`;
    return `<section class="page">
      <div class="page-head"><div><h1 class="page-title">多人联机</h1></div></div>
      <div class="panel" style="padding:14px 16px">
        <div class="section-title" style="margin:0 0 10px">添加服务器</div>
        <div class="toolbar" style="flex-wrap:wrap">
          <input class="input" id="serverName" placeholder="名称（可选）" style="max-width:160px">
          <input class="input" id="serverAddr" placeholder="服务器地址，如 mc.hypixel.net" style="max-width:260px">
          <input class="input" id="serverPort" placeholder="端口 25565" value="25565" style="max-width:110px">
          <button class="btn btn-primary btn-sm" data-act="server-add">添加</button>
        </div>
        <div class="status-line" style="margin:10px 0 0"><span>当前启动版本：${cur ? esc(cur) : '未选择（加入时会提示前往下载页选择版本）'}。</span></div>
      </div>
      <div class="section-title" style="margin-top:18px">收藏的服务器 <span class="count">${servers.length}</span></div>
      ${servers.length ? `<div class="world-list">
        ${servers.map((sv, i) => `<div class="world-row">
          <div class="world-main">
            <div class="world-name">${esc(sv.name || '未命名服务器')}</div>
            <div class="world-meta">${esc(sv.address)}:${esc(String(sv.port || 25565))}</div>
          </div>
          <div class="world-actions">
            <button class="btn btn-soft btn-sm" data-act="server-join" data-index="${i}">加入服务器</button>
            <button class="btn btn-danger btn-sm" data-act="server-delete" data-index="${i}">删除</button>
          </div>
        </div>`).join('')}
      </div>` : `<div class="panel">${window.Components.empty('globe', '还没有收藏服务器', '在上方填写服务器地址并添加，之后可以一键启动进入。局域网世界可在游戏内「对局域网开放」后，通过 多人游戏 → 直接连接 输入本机端口加入。')}</div>`}
      <div class="section-title" style="margin-top:18px">陶瓦联机 <span class="et-state ${tcTone}" id="tcBadge">${esc(tcState)}</span></div>
      <div class="panel et-panel ${tc.running ? 'et-panel-live' : ''}">
        <div class="et-head">
          <div class="et-copy et-copy-room">
            <div class="et-title">陶瓦联机 · 一键开房联机</div>
            <span class="tc-count" id="tcCount"${room.show ? '' : ' hidden'}>房间人数 <b>${room.count}</b>/${room.max}</span>
          </div>
          <div class="et-actions">${tcAction}</div>
        </div>
        ${tc.downloading ? `<div class="progress-track tc-progress"><div class="progress-fill" id="tcProgFill" style="width:${Number(tc.percent) || 0}%"></div></div>` : ''}
        <div id="tcLive">${P.terracottaLive(app)}</div>
      </div>
      <div class="contact-grid" style="margin-top:16px">
        <button class="contact-card" data-act="open-url" data-url="https://www.minecraft.net/realms">
          <span><span class="contact-title">Realms</span></span>
        </button>
        <button class="contact-card" data-act="open-url" data-url="https://www.minecraft.net/download/server">
          <span><span class="contact-title">自建服务器</span></span>
        </button>
      </div>
    </section>`;
  };

  P.contact = function () {
    return `<section class="page">
      <div class="page-head"><div><h1 class="page-title">联系我们</h1></div></div>
      <div class="contact-grid">
        <button class="contact-card" data-act="contact-official">
          <span><span class="contact-title">原作者 GitHub：FunnyBoxCute · 唯一官网 fuhua0209.top</span></span>
        </button>
        <button class="contact-card" data-act="open-logs">
          <span><span class="contact-title">启动日志</span></span>
        </button>
        <button class="contact-card" data-act="open-url" data-url="https://modrinth.com/">
          <span><span class="contact-title">Modrinth</span></span>
        </button>
        <button class="contact-card" data-act="open-url" data-url="https://authlib-injector.yushi.moe/">
          <span><span class="contact-title">authlib-injector</span></span>
        </button>
        <button class="contact-card" data-act="open-url" data-url="https://www.minecraft.net/">
          <span><span class="contact-title">Minecraft 官网</span></span>
        </button>
        <button class="contact-card" data-act="contact-disclaimer">
          <span><span class="contact-title">免责声明</span></span>
        </button>
      </div>
    </section>`;
  };

  // ---------------- 设置 ----------------

  // ---------------- 更多 / 主题 ----------------

  P.themeCard = function (app) {
    const s = app.state;
    const activeTheme = s.theme || null;
    const themes = Array.isArray(s.themes) ? s.themes : [];
    const noticeMode = s.settings && s.settings.themeNoticeMode === 'default' ? 'default' : 'always';
    return `<div class="settings-card">
  <div class="settings-head"><span class="settings-title">主题</span></div>
  <div class="setting-row">
    <div class="setting-label">当前主题</div>
    <div class="setting-control">
      <div class="path-text theme-current-name">${activeTheme ? esc(activeTheme.name) : '默认主题'}</div>
      <button type="button" class="btn btn-soft btn-sm" data-act="theme-import">导入主题</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="theme-open-dir">主题文件夹</button>
      ${activeTheme ? '<button type="button" class="btn btn-ghost btn-sm" data-act="theme-reset">恢复默认</button>' : ''}
    </div>
  </div>
  <div class="setting-row">
    <div class="setting-label">主题通知</div>
    <div class="setting-control">
      <div class="segmented" id="themeNoticeSeg">
        <button type="button" class="${noticeMode === 'default' ? 'active' : ''}" data-act="theme-notice-mode" data-mode="default">默认</button>
        <button type="button" class="${noticeMode === 'always' ? 'active' : ''}" data-act="theme-notice-mode" data-mode="always">总是通知</button>
      </div>
    </div>
  </div>
  <div class="theme-list">
    ${themes.length ? themes.map((t) => `<div class="theme-item ${t.active ? 'active' : ''}">
      <div class="theme-item-main">
        <div class="theme-item-name">${esc(t.name)}</div>
        <div class="theme-item-meta">${esc([t.author ? `by ${t.author}` : '', `v${t.version || '1.0.0'}`, t.builtin ? '内置自带' : '', t.hasBackground ? '含背景图' : '', t.hasSounds ? '含音效' : ''].filter(Boolean).join(' · '))}</div>
      </div>
      <div class="theme-item-actions">
        ${t.active ? '<span class="badge">使用中</span>' : `<button type="button" class="btn btn-soft btn-sm" data-act="theme-apply" data-id="${attr(t.id)}">应用</button>`}
        ${t.builtin ? '<span class="badge theme-builtin-badge">内置</span>' : `<button type="button" class="btn btn-ghost btn-sm" data-act="theme-delete" data-id="${attr(t.id)}">删除</button>`}
      </div>
    </div>`).join('') : '<div class="theme-empty">还没有主题包，点击「导入主题」选择 .lanchtheme 文件</div>'}
  </div>
</div>`;
  };

  // 音乐盒：主题包音效开关 / 音量 + 主题提供曲目的播放控制（见 sound.js 与 theme.json → sounds）
  P.musicBoxCard = function (app) {
    const s = app.state;
    const st = s.settings || {};
    const sfxOn = st.sfxEnabled !== false;
    const sfxVol = Number.isFinite(Number(st.sfxVolume)) ? Math.max(0, Math.min(100, Math.round(Number(st.sfxVolume)))) : 80;
    const musVol = Number.isFinite(Number(st.musicVolume)) ? Math.max(0, Math.min(100, Math.round(Number(st.musicVolume)))) : 60;
    const sfx = window.Sfx || null;
    const m = (sfx && sfx.getMusic) ? sfx.getMusic() : { list: [], index: 0, playing: false, title: '' };
    const list = Array.isArray(m.list) ? m.list : [];
    const cur = list[m.index] || null;
    const hasSfx = Boolean(sfx && sfx.hasSlot && ['click', 'hover', 'toggle', 'navigate', 'notify', 'success', 'error', 'launch', 'launched', 'welcome'].some((k) => sfx.hasSlot(k)));
    return `<div class="settings-card music-box-card">
      <div class="settings-head"><span class="settings-title">音乐盒</span><button type="button" class="btn btn-ghost btn-sm" data-act="music-import">导入音乐</button><span class="settings-sub">${cur ? esc(cur.title) : (list.length ? '未选择曲目' : '当前主题暂无曲目')}</span></div>
      <div class="setting-row">
        <div class="setting-label">界面音效</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${!hasSfx ? '当前主题无音效' : (sfxOn ? '开启' : '关闭')}</span>
          <button type="button" class="toggle ${sfxOn ? 'on' : ''}" data-act="toggle-sfx" aria-label="界面音效"${hasSfx ? '' : ' disabled'}></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">音效音量</div>
        <div class="setting-control">
          <input type="range" class="range" id="sfxVolumeRange" min="0" max="100" step="1" value="${sfxVol}"${hasSfx ? '' : ' disabled'}>
          <span class="setting-value" id="sfxVolumeValue">${sfxVol}%</span>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">音乐播放</div>
        <div class="setting-control">
          <button type="button" class="btn btn-ghost btn-sm" data-act="music-prev"${list.length ? '' : ' disabled'}>上一首</button>
          <button type="button" class="btn btn-soft btn-sm" data-act="music-toggle"${list.length ? '' : ' disabled'}>${m.playing ? '暂停' : '播放'}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="music-next"${list.length ? '' : ' disabled'}>下一首</button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">音乐音量</div>
        <div class="setting-control">
          <input type="range" class="range" id="musicVolumeRange" min="0" max="100" step="1" value="${musVol}"${list.length ? '' : ' disabled'}>
          <span class="setting-value" id="musicVolumeValue">${musVol}%</span>
        </div>
      </div>
      ${list.length ? `<div class="music-list">${list.map((t, i) => `<button type="button" class="music-item${i === m.index ? ' active' : ''}" data-act="music-play" data-index="${i}">
        <span class="music-item-title">${esc(t.title || `曲目 ${i + 1}`)}</span>
        <span class="music-item-state">${i === m.index ? (m.playing ? '播放中' : '已选') : ''}</span>
      </button>`).join('')}</div>` : ''}
    </div>`;
  };

  P.experimentalCard = function (app) {
    const s = app.state;
    const animOn = !(s.settings && s.settings.uiAnimations === false);
    const fwOn = Boolean(s.settings && s.settings.fireworkDanmaku);
    const liteOn = Boolean(s.settings && s.settings.liteMode);
    const betaOn = Boolean(s.settings && s.settings.betaMode);
    const bdVerOn = Boolean(s.settings && s.settings.bedrockAsVersion);
    const bdEngOn = Boolean(s.settings && s.settings.bedrockEngine);
    const anyLocalOn = Boolean(s.settings && s.settings.seedmapAnyLocal);
    const sm3dOn = Boolean(s.settings && s.settings.seedmap3d);
    const vinylSize = Number.isFinite(Number(s.settings && s.settings.vinylSize)) ? Math.max(40, Math.min(160, Math.round(Number(s.settings.vinylSize)))) : 68;
    const newHomeOn = Boolean(s.settings && s.settings.newHomeMenu);
    const layers3dOn = Boolean(s.settings && s.settings.skinLayers3d);
    const ysmStyleOn = Boolean(s.settings && s.settings.ysmStyle);
    // 节日彩蛋：文案与贴图来自 festivals.js 注册表（如 4 月 1 日 → 标题「惊喜！」/ 卡片贴图）
    const festival = (() => { try { return (window.SpruceFestivals && window.SpruceFestivals.getActive()) || null; } catch { return null; } })();
    const expTitle = (festival && festival.experimentalTitle) || '实验性';
    const expImg = (festival && festival.images && festival.images.experimentalCard) || '';
    return `<div class="settings-card">
      <div class="settings-head"><span class="settings-title">${expTitle}</span><span class="settings-sub">节省内存</span></div>
      ${expImg ? `<div class="festival-deco"><img src="${attr(expImg)}" alt=""></div>` : ''}
      <div class="setting-row">
        <div class="setting-label">新式菜单</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${newHomeOn ? '开启 · 3D 玩家模型 / 日历 / 衣柜' : '关闭（默认）'}</span>
          <button type="button" class="toggle ${newHomeOn ? 'on' : ''}" data-act="toggle-newhome" aria-label="新式菜单"></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">3D皮肤层样式</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${layers3dOn ? '开启 · 外层皮肤按像素凸起为 3D 皮肤层' : '关闭（默认）'}</span>
          <button type="button" class="toggle ${layers3dOn ? 'on' : ''}" data-act="toggle-skin-layers3d" aria-label="3D皮肤层样式"></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">YSM样式</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${ysmStyleOn ? '开启 · 衣柜与主页显示 YSM 模型（无需实例内安装）' : '关闭（默认）'}</span>
          <button type="button" class="toggle ${ysmStyleOn ? 'on' : ''}" data-act="toggle-ysm-style" aria-label="YSM样式"></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">Beta模式</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${betaOn ? '开启 · 仅 1.8 以下版本 / Java 8 及以下' : '关闭（默认）'}</span>
          <button type="button" class="toggle ${betaOn ? 'on' : ''}" data-act="toggle-beta" aria-label="Beta模式"></button>
        </div>
      </div>
      ${window.U.isWindows() ? `<div class="setting-row">
        <div class="setting-label">基岩版并入版本列表</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${bdVerOn ? '开启 · Bedrock（正式版）/ BedrockPre（预览版）' : '关闭（默认）'}</span>
          <button type="button" class="toggle ${bdVerOn ? 'on' : ''}" data-act="toggle-bedrock-version" aria-label="基岩版并入版本列表"></button>
        </div>
      </div>` : ''}
      ${window.U.isWindows() ? `<div class="setting-row">
        <div class="setting-label">基岩版多版本与 LeviLamina</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${bdEngOn ? '开启 · 多版本隔离 / 叶子加载器与模组' : '关闭（默认）'}</span>
          <button type="button" class="toggle ${bdEngOn ? 'on' : ''}" data-act="toggle-bedrock-engine" aria-label="基岩版多版本与 LeviLamina"></button>
        </div>
      </div>` : ''}
      <div class="setting-row">
        <div class="setting-label">低配模式</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${liteOn ? '开启 · 纯色无模糊' : '关闭（默认）'}</span>
          <button type="button" class="toggle ${liteOn ? 'on' : ''}" data-act="toggle-lite" aria-label="低配模式"></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">界面动画</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${animOn ? '开启（默认）' : '关闭 · 节省内存'}</span>
          <button type="button" class="toggle ${animOn ? 'on' : ''}" data-act="toggle-animations" aria-label="界面动画"></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">烟花弹幕</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${fwOn ? '开启' : '关闭（默认）'}</span>
          <button type="button" class="toggle ${fwOn ? 'on' : ''}" data-act="toggle-firework" aria-label="烟花弹幕"></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">种子地图 3D 预览</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${sm3dOn ? '开启 · 可切换到 3D 地形' : '关闭（默认）· 仅 2D 区块地图'}</span>
          <button type="button" class="toggle ${sm3dOn ? 'on' : ''}" data-act="toggle-seedmap-3d" aria-label="种子地图 3D 预览"></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">种子地图：任意本地版本</div>
        <div class="setting-control" style="justify-content:flex-end">
          <span class="setting-value">${anyLocalOn ? '开启 · 列出全部本地版本' : '关闭（默认）· 只列可启动版本'}</span>
          <button type="button" class="toggle ${anyLocalOn ? 'on' : ''}" data-act="toggle-seedmap-any" aria-label="种子地图任意本地版本"></button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">唱片大小</div>
        <div class="setting-control">
          <input type="range" class="range" id="vinylSizeRange" min="40" max="160" step="2" value="${vinylSize}">
          <span class="setting-value" id="vinylSizeValue">${vinylSize}px</span>
        </div>
      </div>
    </div>`;
  };

  P.more = function (app) {
    return `<section class="page more-page">
      <div class="page-head">
        <div>
          <h1 class="page-title">更多</h1>
        </div>
        <div class="page-head-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-act="more-back">返回设置</button>
        </div>
      </div>
      <div class="settings">
        ${P.themeCard(app)}
        ${P.musicBoxCard(app)}
        ${P.experimentalCard(app)}
      </div>
    </section>`;
  };

  P.settings = function (app) {
    const s = app.state;
    const cfg = s.settings || {};
    const betaOn = Boolean(cfg.betaMode);
    const javasAll = s.java || [];
    // Beta模式：隐藏 Java 8 以上的 Java，只显示 Java 8 及以下
    const javas = betaOn ? javasAll.filter((j) => Number(j.major) <= 8) : javasAll;
    const selectedJava = cfg.javaPath || '';
    const selectedJavaHit = javasAll.find((j) => j && j.path && selectedJava && String(j.path).toLowerCase() === String(selectedJava).toLowerCase()) || null;
    const javaBlocked = betaOn && selectedJavaHit && Number(selectedJavaHit.major) > 8;
    const memGb = ((cfg.memoryMb || 4096) / 1024).toFixed(1);
    const bgColor = /^#[0-9a-fA-F]{6}$/.test(cfg.bgColor || '') ? cfg.bgColor.toLowerCase() : '#ced0b8';
    const bgOpacity = Number.isFinite(Number(cfg.bgOpacity)) ? Math.max(25, Math.min(85, Math.round(Number(cfg.bgOpacity)))) : 58;
    const bgPresets = [
      ['云杉', '#ced0b8'], ['雾蓝', '#bfd4e2'], ['藕紫', '#d7c9e6'],
      ['樱粉', '#e9cdd4'], ['暖杏', '#e8d6b8'], ['雾灰', '#b9c4c0'],
    ];
    const transMode = ['opaque', 'default', 'acrylic'].includes(cfg.transparencyMode)
      ? cfg.transparencyMode
      : (cfg.acrylicEnabled ? 'acrylic' : 'default');
    const geoUnlocked = Boolean(cfg.hasLaunched);
    const auroraUnlocked = ((s.accounts && s.accounts.accounts) || []).some((a) => a && a.type === 'microsoft');
    // 未解锁前直接隐藏对应内置背景，只保留已解锁选项
    const bgBuiltins = [['纯色', '']]
      .concat(geoUnlocked ? [['简约几何', 'builtin:geometry']] : [])
      .concat(auroraUnlocked ? [['极光流体', 'builtin:aurora']] : []);
    const bgImageReady = Boolean(cfg.bgImage)
      && !(cfg.bgImage === 'builtin:geometry' && !geoUnlocked)
      && !(cfg.bgImage === 'builtin:aurora' && !auroraUnlocked);
    // 主题接口：可隐藏 / 重命名「外观」卡片中的部分项目
    const activeTheme = s.theme || null;
    const themes = Array.isArray(s.themes) ? s.themes : [];
    const apHide = new Set((activeTheme && activeTheme.appearance && Array.isArray(activeTheme.appearance.hide)) ? activeTheme.appearance.hide : []);
    const apLabels = (activeTheme && activeTheme.appearance && activeTheme.appearance.labels) || {};
    const apAttr = (key) => (apHide.has(key) ? ' hidden' : '');
    const apLabel = (key, def) => esc(apLabels[key] || def);
    return `<section class="page">
      <div class="page-head"><div><h1 class="page-title">设置</h1></div></div>
      <div class="settings">

        <div class="settings-card">
          <div class="settings-head"><span class="settings-title">游戏目录</span></div>
          <div class="setting-row">
            <div class="setting-label">游戏根目录</div>
            <div class="setting-control">
              <div class="path-text" title="${attr(cfg.gameDir || '')}">${esc(cfg.gameDir || '')}</div>
              <button class="btn btn-ghost btn-sm" data-act="browse-game-dir">浏览</button>
              <button class="btn btn-ghost btn-sm" data-act="open-game-dir">打开</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-label">版本隔离</div>
            <div class="setting-control" style="justify-content:flex-end">
              <button type="button" class="toggle ${cfg.versionIsolation !== false ? 'on' : ''}" data-setting-toggle="versionIsolation" aria-label="版本隔离"></button>
            </div>
          </div>
        </div>

        <div class="settings-card">
          <div class="settings-head"><span class="settings-title">Java 运行时</span></div>
          <div class="setting-row" style="align-items:flex-start">
            <div class="setting-label">选择 Java</div>
            <div class="setting-control" style="flex-direction:column;align-items:stretch;gap:6px">
              ${betaOn ? `<div class="setting-desc" id="betaJavaHint">Beta模式已开启：只显示 Java 8 及以下的 Java，更高的版本已隐藏（启动时会被拒绝并提示关闭 Beta模式）。${javaBlocked ? ` 当前选择的 Java ${selectedJavaHit.major} 不能用于 Beta模式，请改选 Java 8 或关闭 Beta模式。` : ''}</div>` : ''}
              <div class="java-list">
                <div class="java-row ${!selectedJava ? 'selected' : ''}" data-act="select-java" data-path="">
                  <span class="java-radio"></span>
                  <span class="java-path">自动选择（推荐）</span>
                  <span class="java-ver">按版本匹配</span>
                </div>
                ${javas.map((j) => `<div class="java-row ${selectedJava && selectedJava.toLowerCase() === j.path.toLowerCase() ? 'selected' : ''}" data-act="select-java" data-path="${attr(j.path)}">
                  <span class="java-radio"></span>
                  <span class="java-path" title="${attr(j.path)}">${esc(j.path)}</span>
                  <span class="java-ver">Java ${j.major} · ${esc(j.vendor || '')}</span>
                </div>`).join('')}
                ${!javas.length ? `<div class="java-path" style="padding:8px 2px;color:var(--ink-3)">${betaOn ? 'Beta模式已开启：没有检测到 Java 8 及以下的 Java，可以点击下方「下载 Java 8」。' : '没有检测到 Java。可以下载一个，或手动选择 java.exe。'}</div>` : ''}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:3px">
                <button class="btn btn-ghost btn-sm" data-act="java-refresh">重新检测</button>
                <button class="btn btn-ghost btn-sm" data-act="java-browse">手动选择</button>
                ${betaOn ? '' : `<button class="btn btn-soft btn-sm" data-act="java-download" data-major="25">下载 Java 25</button>
                <button class="btn btn-ghost btn-sm" data-act="java-download" data-major="21">下载 Java 21</button>
                <button class="btn btn-ghost btn-sm" data-act="java-download" data-major="17">下载 Java 17</button>
                `}<button class="btn btn-ghost btn-sm" data-act="java-download" data-major="8">下载 Java 8</button>
              </div>
            </div>
          </div>
          <div id="javaProgress"></div>
        </div>

        <div class="settings-card">
          <div class="settings-head"><span class="settings-title">标题栏</span></div>
          <div class="setting-row">
            <div class="setting-label">标题栏名称</div>
            <div class="setting-control">
              <input type="text" class="input" id="brandTitleInput" maxlength="32" placeholder="云杉启动器" value="${attr(cfg.brandTitle || '')}" style="max-width:240px">
              <button type="button" class="btn btn-ghost btn-sm" data-act="brand-title-reset">恢复默认</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-label">标题栏图标</div>
            <div class="setting-control">
              <img class="brand-preview-img" id="brandIconPreview" src="${cfg.brandIcon ? attr(cfg.brandIcon) : 'assets/icon.png'}" alt="">
              <div class="path-text" id="brandIconName">${esc(cfg.brandIcon ? (cfg.brandIconName || '自定义图标') : '默认图标')}</div>
              <button type="button" class="btn btn-soft btn-sm" id="brandIconPick">选择图标</button>
              <button type="button" class="btn btn-ghost btn-sm" data-act="brand-icon-reset">恢复默认</button>
            </div>
          </div>
        </div>

        <div class="settings-card">
          <div class="settings-head"><span class="settings-title">外观</span></div>
          <div class="setting-row${apAttr('transparency')}">
            <div class="setting-label">${apLabel('transparency', '界面通透')}</div>
            <div class="setting-control">
              <div class="segmented" id="transparencySeg">
                <button type="button" data-transparency="opaque" class="${transMode === 'opaque' ? 'active' : ''}">不透明</button>
                <button type="button" data-transparency="default" class="${transMode === 'default' ? 'active' : ''}">默认</button>
                <button type="button" data-transparency="acrylic" class="${transMode === 'acrylic' ? 'active' : ''}">液态玻璃</button>
              </div>
            </div>
          </div>
          <div class="setting-row${apAttr('cornerRadius')}">
            <div class="setting-label">${apLabel('cornerRadius', '圆角幅度')}</div>
            <div class="setting-control">
              <input type="range" class="range" id="cornerRange" min="0" max="15" step="1" value="${Number.isFinite(Number(cfg.cornerRadius)) ? Number(cfg.cornerRadius) : 6}">
              <span class="setting-value" id="cornerValue">${Number.isFinite(Number(cfg.cornerRadius)) ? Number(cfg.cornerRadius) : 6}</span>
            </div>
          </div>
          <div class="setting-row${apAttr('bgColor')}">
            <div class="setting-label">${apLabel('bgColor', '主题色')}</div>
            <div class="setting-control bg-color-control">
              <div class="bg-swatches">
                ${bgPresets.map(([name, val]) => `<button type="button" class="bg-swatch ${val === bgColor ? 'active' : ''}" data-bg-color="${val}" title="${name}" aria-label="${name}" style="background:${val}"></button>`).join('')}
              </div>
              <label class="bg-picker-wrap" title="自定义背景颜色">
                <input type="color" id="bgColorPicker" value="${bgColor}">
                <span class="bg-color-code" id="bgColorValue">${bgColor.toUpperCase()}</span>
              </label>
            </div>
          </div>
          <div class="setting-row${apAttr('bgImage')}">
            <div class="setting-label">${apLabel('bgImage', '背景图片 / 视频')}</div>
            <div class="setting-control bg-image-control">
              <div class="path-text bg-image-name" id="bgImageName" title="${attr(cfg.bgImageName || '')}">${esc(bgImageReady ? (cfg.bgImageName || '已设置背景') : '未设置（纯色）')}</div>
              <button type="button" class="btn btn-soft btn-sm" id="bgImagePick">选择媒体</button>
            </div>
          </div>
          <div class="setting-row${apAttr('builtinBg')}">
            <div class="setting-label">${apLabel('builtinBg', '内置背景')}</div>
            <div class="setting-control">
              <div class="bg-builtin-list">
                ${bgBuiltins.map(([name, url]) => {
                  const isPlain = url === '';
                  const active = isPlain ? !bgImageReady : cfg.bgImage === url;
                  const tip = isPlain ? '纯色（不使用背景图片）' : name;
                  return `<button type="button" class="bg-builtin ${isPlain ? 'bg-builtin-plain' : ''} ${active ? 'active' : ''}" data-builtin-bg="${attr(url)}" title="${attr(tip)}" aria-label="${attr(name)}"${isPlain ? ` style="background:${bgColor}"` : ''}>
                    <span class="bg-builtin-name">${esc(name)}</span>
                  </button>`;
                }).join('')}
              </div>
            </div>
          </div>
          ${(() => {
            const legacyTone = { off: 'light', black: 'light', white: 'dark' }[cfg.textColorMode];
            const tm = legacyTone || (['light', 'dark', 'system', 'auto'].includes(cfg.textColorMode) ? cfg.textColorMode : 'light');
            return `<div class="setting-row${apAttr('textColorMode')}">
            <div class="setting-label">${apLabel('textColorMode', '深浅色模式')}</div>
            <div class="setting-control">
              <div class="tone-seg" id="toneSeg" data-mode="${tm}" role="group" aria-label="深浅色模式">
                <span class="tone-seg-pill" aria-hidden="true"></span>
                <button type="button" class="tone-seg-btn ${tm === 'light' ? 'active' : ''}" data-tone-mode="light">浅色</button>
                <button type="button" class="tone-seg-btn ${tm === 'dark' ? 'active' : ''}" data-tone-mode="dark">深色</button>
                <button type="button" class="tone-seg-btn ${tm === 'system' ? 'active' : ''}" data-tone-mode="system">跟随系统</button>
                <button type="button" class="tone-seg-btn ${tm === 'auto' ? 'active' : ''}" data-tone-mode="auto">自由</button>
              </div>
            </div>
          </div>`;
          })()}
          <div class="setting-row${apAttr('bgOpacity')}">
            <div class="setting-label">${apLabel('bgOpacity', '液态玻璃通透度')}</div>
            <div class="setting-control">
              <input type="range" class="range" id="bgOpacityRange" min="25" max="85" step="1" value="${bgOpacity}">
              <span class="setting-value" id="bgOpacityValue">${bgOpacity}%</span>
            </div>
          </div>
          ${window.U.isWindows() ? `<div class="setting-row${apAttr('defaultEdition')}">
            <div class="setting-label">${apLabel('defaultEdition', '默认版本')}</div>
            <div class="setting-control">
              <select class="input" data-setting="defaultEdition" style="max-width:240px">
                <option value="java" ${cfg.defaultEdition !== 'bedrock' ? 'selected' : ''}>Java 版</option>
                <option value="bedrock" ${cfg.defaultEdition === 'bedrock' ? 'selected' : ''}>基岩版</option>
              </select>
            </div>
          </div>` : ''}
          <div class="setting-row${apAttr('toastDuration')}">
            <div class="setting-label">${apLabel('toastDuration', '通知显示时长')}</div>
            <div class="setting-control">
              <select class="input" data-setting="toastDuration" style="max-width:240px">
                ${[[1000, '1 秒'], [1500, '1.5 秒'], [2000, '2 秒（默认）'], [3000, '3 秒'], [4000, '4 秒'], [6000, '6 秒'], [8000, '8 秒'], [10000, '10 秒']].map(([v, label]) => `<option value="${v}" ${(Number(cfg.toastDuration) || 2000) === v ? 'selected' : ''}>${label}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="setting-row${apAttr('versionLayout')}">
            <div class="setting-label">${apLabel('versionLayout', '版本列表布局')}</div>
            <div class="setting-control">
              <select class="input" data-setting="versionLayout" style="max-width:240px">
                <option value="list" ${cfg.versionLayout !== 'grid' ? 'selected' : ''}>列表（默认）</option>
                <option value="grid" ${cfg.versionLayout === 'grid' ? 'selected' : ''}>网格</option>
              </select>
            </div>
          </div>
          <div class="setting-row${apAttr('worldTabStyle')}">
            <div class="setting-label">${apLabel('worldTabStyle', '世界管理版本栏样式')}</div>
            <div class="setting-control">
              <select class="input" data-setting="worldTabStyle" style="max-width:240px">
                <option value="static" ${cfg.worldTabStyle !== 'marquee' ? 'selected' : ''}>经典</option>
                <option value="marquee" ${cfg.worldTabStyle === 'marquee' ? 'selected' : ''}>多行弹幕滚动</option>
              </select>
            </div>
          </div>
          <div class="setting-row${apAttr('worldTabRows')}">
            <div class="setting-label">${apLabel('worldTabRows', '世界管理行数')}</div>
            <div class="setting-control">
              <select class="input" data-setting="worldTabRows" style="max-width:240px">
                ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => `<option value="${v}" ${(Number(cfg.worldTabRows) || 2) === v ? 'selected' : ''}>${v} 行${v === 2 ? '（默认）' : ''}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="setting-row${apAttr('resetScale')}">
            <div class="setting-label">${apLabel('resetScale', '界面比例')}</div>
            <div class="setting-control">
              <button class="btn btn-ghost btn-sm" data-act="reset-ui-scale">恢复默认大小</button>
            </div>
          </div>
        </div>

        <div class="settings-card">
          <div class="settings-head"><span class="settings-title">性能</span></div>
          <div class="setting-row">
            <div class="setting-label">内存分配</div>
            <div class="setting-control">
              <div class="segmented" id="memoryModeSeg">
                <button type="button" data-memory-mode="auto" class="${cfg.memoryAuto !== false ? 'active' : ''}">动态调优</button>
                <button type="button" data-memory-mode="manual" class="${cfg.memoryAuto === false ? 'active' : ''}">手动</button>
              </div>
            </div>
          </div>
          <div class="mem-dynamic" id="memDynamic"${cfg.memoryAuto !== false ? '' : ' hidden'}>
            <span class="mem-dynamic-label">当前动态内存</span>
            <span class="mem-dynamic-value"><span id="memoryDynamicValue">${memGb}</span><span class="mem-dynamic-unit">GB</span></span>
          </div>
          <div class="setting-row" id="memoryManualRow"${cfg.memoryAuto === false ? '' : ' hidden'}>
            <div class="setting-label">分配大小</div>
            <div class="setting-control">
              <input type="range" class="range" id="memoryRange" min="1024" max="16384" step="256" value="${Number(cfg.memoryMb) || 4096}">
              <span class="setting-value" id="memoryValue">${memGb} GB</span>
            </div>
          </div>
        </div>

        <div class="settings-card">
          <div class="settings-head"><span class="settings-title">下载</span></div>
          <div class="setting-row">
            <div class="setting-label">下载源</div>
            <div class="setting-control">
              <select class="input" data-setting="downloadSource" style="max-width:240px">
                <option value="official" ${cfg.downloadSource === 'official' ? 'selected' : ''}>Mojang 官方源</option>
                <option value="bmclapi" ${cfg.downloadSource === 'bmclapi' ? 'selected' : ''}>BMCLAPI 镜像（国内加速）</option>
                <option value="smart" ${cfg.downloadSource === 'smart' ? 'selected' : ''}>智能多源（官方 + 多镜像回退）</option>
              </select>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-label">自动安装必选依赖</div>
            <div class="setting-control" style="justify-content:flex-end">
              <button class="toggle ${cfg.installDependencies ? 'on' : ''}" data-setting-toggle="installDependencies" aria-label="自动安装依赖"></button>
            </div>
          </div>
        </div>

        <div class="settings-card">
          <div class="settings-head"><span class="settings-title">账号与数据</span></div>
          <div class="setting-row">
            <div class="setting-label">账号管理</div>
            <div class="setting-control" style="justify-content:flex-end">
              <button class="btn btn-soft btn-sm" data-act="account-open">管理账号</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-label">日志与数据</div>
            <div class="setting-control" style="justify-content:flex-end">
              <button class="btn btn-ghost btn-sm" data-act="open-logs">打开日志</button>
              <button class="btn btn-ghost btn-sm" data-act="open-data-dir">数据目录</button>
            </div>
          </div>
        </div>

        <div class="settings-card">
          <div class="settings-head"><span class="settings-title">关于</span><span class="settings-sub">${esc((() => { const raw = String(s.info ? s.info.version : '1.2.1'); return /^v/i.test(raw) ? raw : (/^\d/.test(raw) ? `v${raw}` : raw); })())}</span></div>
          <div class="setting-row">
            <div class="setting-label">自动检查更新</div>
            <div class="setting-control" style="justify-content:flex-end">
              <button type="button" class="toggle ${cfg.autoUpdate !== false ? 'on' : ''}" data-act="toggle-auto-update" aria-label="自动检查更新"></button>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-label">版本更新</div>
            <div class="setting-control" style="justify-content:flex-end">
              ${s.selfUpdate && s.selfUpdate.hasUpdate && s.selfUpdate.latest ? `<button type="button" class="btn btn-soft btn-sm" data-act="selfupdate-open-modal">新版本 ${esc(s.selfUpdate.latest.version)}</button>` : ''}
              <button type="button" class="btn btn-ghost btn-sm" data-act="selfupdate-check" ${s.selfUpdate && s.selfUpdate.checking ? 'disabled' : ''}>${s.selfUpdate && s.selfUpdate.checking ? '检查中…' : '检查更新'}</button>
            </div>
          </div>
        </div>

        <div class="settings-card more-card">
          <button type="button" class="more-entry" data-act="goto" data-page="more">
            <span class="more-entry-title">更多</span>
            <span class="more-entry-arrow" data-icon="chevronRight" data-icon-size="16"></span>
          </button>
        </div>

      </div>
    </section>`;
  };

  // ---------------- 新式菜单（实验性：主菜单 3D 玩家模型 / 日历 / 衣柜） ----------------

  const nhPad = (n) => String(n).padStart(2, '0');

  P.newHomeCalendar = function (app) {
    const s = app.state;
    const nh = (s.newHome = s.newHome || {});
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${nhPad(now.getMonth() + 1)}-${nhPad(now.getDate())}`;
    if (!nh.selectedDate || !/^\d{4}-\d{2}-\d{2}$/.test(nh.selectedDate)) nh.selectedDate = todayKey;
    if (!nh.month || !/^\d{4}-\d{2}$/.test(nh.month)) nh.month = todayKey.slice(0, 7);
    const [yy, mm] = nh.month.split('-').map(Number);
    const first = new Date(yy, mm - 1, 1);
    const daysInMonth = new Date(yy, mm, 0).getDate();
    const lead = (first.getDay() + 6) % 7; // 周一为第一列
    const cells = [];
    for (let i = 0; i < lead; i += 1) cells.push('<span class="nh-cal-day nh-off" aria-hidden="true"></span>');
    for (let d = 1; d <= daysInMonth; d += 1) {
      const key = `${yy}-${nhPad(mm)}-${nhPad(d)}`;
      const cls = ['nh-cal-day'];
      if (key === todayKey) cls.push('today');
      if (key === nh.selectedDate) cls.push('selected');
      cells.push(`<button type="button" class="${cls.join(' ')}" data-act="nh-cal-day" data-date="${key}">${d}</button>`);
    }
    while (cells.length % 7 !== 0) cells.push('<span class="nh-cal-day nh-off" aria-hidden="true"></span>');
    const sel = nh.selectedDate;
    const [sy, sm, sd] = sel.split('-').map(Number);
    const days = (nh.playLog && nh.playLog.days) || {};
    const rec = days[sel];
    let recordText = '这一天没有游玩记录。';
    if (rec && Number(rec.seconds) > 0) {
      const n = Number(rec.seconds);
      const h = Math.floor(n / 3600);
      const m = Math.floor((n % 3600) / 60);
      const sec = n % 60;
      const dur = h > 0 ? `${h} 小时 ${m} 分钟` : (m > 0 ? `${m} 分钟` : `${Math.max(1, sec)} 秒`);
      const cnt = Array.isArray(rec.sessions) ? rec.sessions.length : 0;
      recordText = `游玩了 ${dur}${cnt > 1 ? ` · 启动 ${cnt} 次` : ''}`;
    } else if (sel === todayKey && s.runningId) {
      recordText = `正在游玩 ${s.runningId}（退出游戏后会记录时长）`;
    }
    return `<div class="nh-cal-head">
        <div class="nh-cal-title"><span class="nh-cal-ic" data-icon="calendar" data-icon-size="18"></span>日历</div>
        <div class="nh-cal-nav">
          <button type="button" class="nh-cal-arrow" data-act="nh-cal-prev" aria-label="上个月"><span data-icon="chevronLeft" data-icon-size="15"></span></button>
          <span class="nh-cal-month">${yy}年${mm}月</span>
          <button type="button" class="nh-cal-arrow" data-act="nh-cal-next" aria-label="下个月"><span data-icon="chevronRight" data-icon-size="15"></span></button>
        </div>
      </div>
      <div class="nh-cal-week">${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="nh-cal-grid">${cells.join('')}</div>
      <div class="nh-cal-record">
        <div class="nh-cal-record-title">${sm}月${sd}日你游玩了：</div>
        <div class="nh-cal-record-text">${esc(recordText)}</div>
      </div>`;
  };

  P.newHomeActions = function (app) {
    const s = app.state;
    const nh = s.newHome || {};
    const ysm = Boolean(nh.ctx && nh.ctx.ysm && nh.ctx.ysm.hasYsm);
    const count = ysm ? ((nh.ctx.ysm.models || []).length) : ((nh.ctx && Array.isArray(nh.ctx.skins)) ? nh.ctx.skins.length : 0);
    // 添加衣服 / 模型只能从衣柜里进行，这里只保留更换皮肤与打开衣柜
    return `<button type="button" class="btn btn-soft nh-action" data-act="nh-change-skin"><span data-icon="shirt" data-icon-size="15"></span><span>更换皮肤</span></button>
        <button type="button" class="btn btn-ghost nh-action" data-act="nh-open-wardrobe"><span data-icon="hanger" data-icon-size="15"></span><span>打开衣柜${count ? `（${count}）` : ''}</span></button>
        ${ysm ? `<div class="nh-ysm-note">${nh.ctx.ysm.launcherStyle ? '已开启 YSM 样式（实验性）：衣柜与主页显示 YSM 模型，模型保存在启动器数据目录，不需要实例内安装 YesSteveModel。' : '当前实例已安装 YesSteveModel：衣柜显示 YSM 模型，添加模型请点「打开衣柜」里的「添加 YSM 模型」。'}</div>` : (count ? `<div class="nh-ysm-note nh-ysm-off">衣柜里已有 ${count} 件皮肤，点「打开衣柜」切换或继续添加。</div>` : '<div class="nh-ysm-note nh-ysm-off">还没有衣柜衣服？点「打开衣柜」，在衣柜里点「添加衣柜衣服」导入皮肤 PNG（64×64 或 64×32）。</div>')}`;
  };

  P.newHome = function (app) {
    const s = app.state;
    const nh = (s.newHome = s.newHome || {});
    const acc = s.accounts && s.accounts.active;
    const ysm = Boolean(nh.ctx && nh.ctx.ysm && nh.ctx.ysm.hasYsm);
    const rotateOn = !s.settings || s.settings.nhAutoRotate !== false;
    const name = (acc && acc.name) || (nh.ctx && nh.ctx.accountName) || (s.selectedVersion || '玩家');
    let sub = '正在读取玩家模型…';
    if (nh.ctx) {
      if (ysm) {
        const models = nh.ctx.ysm.models || [];
        const m = models.find((x) => x.id === nh.ctx.ysm.selected) || models[0];
        sub = m ? `YesSteveModel · ${m.name}` : 'YesSteveModel · 还没有 YSM 模型';
      } else if (nh.ctx.currentSkin) {
        sub = nh.ctx.currentSkin.source === 'account' ? '账号当前皮肤' : `衣柜 · ${nh.ctx.currentSkin.name || '我的皮肤'}`;
      } else {
        sub = '默认皮肤（可在衣柜里导入皮肤 PNG）';
      }
    } else if (nh.error) {
      sub = nh.error;
    }
    return `<section class="page home newhome">
      <div class="nh-grid">
        <aside class="nh-side">
          <div class="nh-card nh-cal" id="nhCalendar">${P.newHomeCalendar(app)}</div>
          <div class="nh-card nh-actions" id="nhActions">${P.newHomeActions(app)}</div>
        </aside>
        <div class="nh-card nh-stage">
          <canvas id="nhCanvas" class="nh-canvas" aria-label="玩家模型，按住拖动旋转"></canvas>
          <div class="nh-fallback" id="nhFallback" hidden></div>
          <div class="nh-player">
            <div class="nh-player-name" id="nhPlayerName">${esc(name)}</div>
            <div class="nh-player-sub" id="nhPlayerSub">${esc(sub)}</div>
          </div>
          <div class="nh-drag-hint">
            <button type="button" class="nh-rotate-btn" id="nhRotateBtn" data-act="nh-toggle-rotate" aria-pressed="${rotateOn}" title="点击切换皮肤是否自动旋转"><span class="nh-rotate-ic" data-icon="refresh" data-icon-size="13"></span><span id="nhRotateLabel">自动旋转：${rotateOn ? '开' : '关'}</span></button>
            <span class="nh-drag-tip">按住拖动旋转模型</span>
          </div>
        </div>
      </div>
    </section>`;
  };

  window.Pages = P;
})();
