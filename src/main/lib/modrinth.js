'use strict';

const fs = require('fs');
const path = require('path');
const P = require('./paths');
const Cancel = require('./cancel');
const H = require('./http');
const { getConfig } = require('./store');

const API = 'https://api.modrinth.com/v2';
// MCIM 镜像：Modrinth 接口与文件下载的国内加速（官方接口失败时作为后备）
const MCIM = 'https://mod.mcimirror.top/modrinth/v2';

// 接口候选顺序：选择 BMCLAPI 镜像时优先走 MCIM，其余情况官方优先、失败回退 MCIM
function apiBases() {
  let source = 'official';
  try { source = (getConfig() || {}).downloadSource || 'official'; } catch { /* ignore */ }
  return source === 'bmclapi' ? [MCIM, API] : [API, MCIM];
}

async function apiJson(pathAndQuery) {
  let lastErr = null;
  for (const base of apiBases()) {
    try {
      return await H.json(`${base}${pathAndQuery}`, { retries: 1 });
    } catch (err) {
      if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
      lastErr = err;
    }
  }
  throw lastErr || new Error('Modrinth 请求失败');
}

function cleanLoader(loader) {
  if (!loader || loader === 'vanilla') return '';
  if (loader === 'neoforge') return 'neoforge';
  // Cleanroom 是 Forge 1.12.2 的延续分支，模组生态沿用 Forge
  if (loader === 'cleanroom') return 'forge';
  return loader;
}

const PROJECT_TYPES = {
  mod: { label: '模组', folder: 'mods', filterLoader: true },
  modpack: { label: '整合包', folder: '', filterLoader: true },
  resourcepack: { label: '资源包 / 材质包', folder: 'resourcepacks', filterLoader: false },
  shader: { label: '光影', folder: 'shaderpacks', filterLoader: false },
  datapack: { label: '数据包', folder: 'datapacks', filterLoader: false },
};

function normalizeProjectType(t) {
  return Object.prototype.hasOwnProperty.call(PROJECT_TYPES, t) ? t : 'mod';
}

// 防止把自定义版本档案名（如中文整合包名、“1.20.1-Fabric 0.19.3”）直接当作 Modrinth 的 versions 过滤值
function cleanGameVersion(gv) {
  const s = String(gv || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d+\.\d+(?:\.\d+)?(?:-(?:pre|rc)\d+)?)(?![\d.])/);
  if (m) return m[1];
  if (/^(?:b\d|a\d|rd-|c\d|Infdev|Indev)/.test(s)) return s;
  return '';
}

async function search({ query = '', gameVersion = '', loader = '', projectType = 'mod', offset = 0, limit = 20, sort = 'default' } = {}) {
  const pt = normalizeProjectType(projectType);
  const facets = [[`project_type:${pt}`]];
  const gv = cleanGameVersion(gameVersion);
  if (gv) facets.push([`versions:${gv}`]);
  const l = cleanLoader(loader);
  // 资源包、光影、数据包不使用 Fabric/Forge 等加载器分类过滤
  if (l && PROJECT_TYPES[pt].filterLoader) facets.push([`categories:${l}`]);
  const params = new URLSearchParams({
    query: query || '',
    facets: JSON.stringify(facets),
    offset: String(offset),
    limit: String(Math.min(50, limit)),
  });
  // 默认排序（尤其没有关键词时）不传 index，由 Modrinth 服务端默认排序决定
  if (sort && sort !== 'default') params.set('index', sort);
  const data = await apiJson(`/search?${params}`);
  return {
    hits: (data.hits || []).map((h) => ({
      id: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      author: h.author,
      iconUrl: h.icon_url,
      downloads: h.downloads,
      follows: h.follows,
      categories: h.display_categories || h.categories || [],
      versions: h.versions || [],
      latestVersion: h.latest_version,
      projectType: pt,
    })),
    total: data.total_hits || 0,
    offset: data.offset || 0,
    limit: data.limit || limit,
  };
}

async function getProject(id) {
  return apiJson(`/project/${encodeURIComponent(id)}`);
}

// 通过文件哈希反查 Modrinth 版本（用于识别已安装模组并从其所属项目查找兼容版本）
async function versionByFileHash(hash, algorithm = 'sha1') {
  const data = await apiJson(`/version_file/${encodeURIComponent(hash)}?algorithm=${encodeURIComponent(algorithm)}`);
  return mapVersion(data);
}

function mapVersion(v) {
  return {
    id: v.id,
    projectId: v.project_id,
    name: v.name,
    versionNumber: v.version_number,
    versionType: v.version_type,
    gameVersions: v.game_versions,
    loaders: v.loaders,
    datePublished: v.date_published,
    downloads: v.downloads,
    changelog: v.changelog || '',
    dependencies: v.dependencies || [],
    files: (v.files || []).map((f) => ({
      url: f.url,
      filename: f.filename,
      primary: Boolean(f.primary),
      size: f.size,
      hashes: f.hashes || {},
    })),
  };
}

async function getVersions(projectId, { gameVersion = '', loader = '', projectType = '' } = {}) {
  const params = new URLSearchParams();
  const gv = cleanGameVersion(gameVersion);
  if (gv) params.set('game_versions', JSON.stringify([gv]));
  const filterLoader = projectType ? PROJECT_TYPES[normalizeProjectType(projectType)].filterLoader : true;
  const l = cleanLoader(loader);
  if (l && filterLoader) params.set('loaders', JSON.stringify([l]));
  const qs = params.toString();
  const list = await apiJson(`/project/${encodeURIComponent(projectId)}/version${qs ? `?${qs}` : ''}`);
  return (Array.isArray(list) ? list : []).map(mapVersion);
}

function pickFile(version) {
  const files = version.files || [];
  return files.find((f) => f.primary) || files[0];
}

async function downloadVersion(version, gameDir, { onProgress } = {}) {
  const file = pickFile(version);
  if (!file) throw new Error('该版本没有可下载的文件');
  let targetRoot = gameDir;
  if (!targetRoot) {
    const cfg = getConfig();
    targetRoot = P.versionGameDir(cfg, cfg.selectedVersion || cfg.lastLaunchVersion || '');
  }
  const dir = P.ensureDir(P.modsDir(targetRoot));
  const safeName = path.basename(file.filename || `${version.id}.jar`).replace(/[<>:"/\\|?*]/g, '_');
  const dest = path.join(dir, safeName);
  await H.download(file.url, dest, {
    sha512: file.hashes && file.hashes.sha512,
    sha1: file.hashes && file.hashes.sha1,
    size: file.size,
    onProgress,
  });
  return { path: dest, filename: safeName, size: file.size };
}

async function resolveDependencies(version, { gameVersion, loader, depth = 0, seen = new Set(), out = [] } = {}) {
  Cancel.check();
  if (depth > 4) return out;
  const required = (version.dependencies || []).filter((d) => d.dependency_type === 'required');
  for (const dep of required) {
    let versions = [];
    if (dep.version_id) {
      try {
        const data = await apiJson(`/version/${dep.version_id}`);
        versions = [mapVersion(data)];
      } catch { /* fall through */ }
    }
    if (!versions.length && dep.project_id) {
      versions = await getVersions(dep.project_id, { gameVersion, loader });
    }
    const depVersion = versions.find((v) => v.id === dep.version_id) || versions[0];
    if (!depVersion || seen.has(depVersion.id)) continue;
    seen.add(depVersion.id);
    out.push(depVersion);
    await resolveDependencies(depVersion, { gameVersion, loader, depth: depth + 1, seen, out });
  }
  return out;
}

async function downloadToDir(version, dir, { onProgress, preferMrpack = false, preferZip = false } = {}) {
  const files = version.files || [];
  const file = (preferMrpack ? files.find((f) => /\.mrpack$/i.test(f.filename || '')) : null)
    || (preferZip ? files.find((f) => /\.zip$/i.test(f.filename || '')) : null)
    || pickFile(version);
  if (!file) throw new Error('该版本没有可下载的文件');
  const targetDir = P.ensureDir(dir);
  const safeName = path.basename(file.filename || `${version.id}.zip`).replace(/[<>:"/\\|?*]/g, '_');
  const dest = path.join(targetDir, safeName);
  await H.download(file.url, dest, {
    sha512: file.hashes && file.hashes.sha512,
    sha1: file.hashes && file.hashes.sha1,
    size: file.size,
    onProgress,
  });
  return { path: dest, filename: safeName, size: file.size };
}

async function install(projectId, versionId, { gameVersion = '', loader = '', projectType = 'mod', worldDir = '', selectedVersion = '', targetRoot: targetRootOverride = '', withDependencies = true, onProgress } = {}) {
  Cancel.check();
  const pt = normalizeProjectType(projectType);
  const filterLoader = PROJECT_TYPES[pt].filterLoader;
  const effLoader = filterLoader ? loader : '';
  const versions = await getVersions(projectId, { gameVersion, loader: effLoader, projectType: pt });
  let version = versions.find((v) => v.id === versionId) || versions[0];
  if (!version && versionId) {
    try { version = mapVersion(await apiJson(`/version/${versionId}`)); } catch { /* ignore */ }
  }
  if (!version) throw new Error(`找不到适用于当前筛选条件的${PROJECT_TYPES[pt].label}文件`);

  const cfg = getConfig();
  const instId = selectedVersion || cfg.selectedVersion || cfg.lastLaunchVersion || '';
  const targetRoot = targetRootOverride ? path.resolve(targetRootOverride) : P.versionGameDir(cfg, instId);

  // 整合包：下载 .mrpack 后走现有的整合包导入器（自动装加载器、下载 Mod、解压覆盖文件）
  if (pt === 'modpack') {
    const cacheDir = P.ensureDir(P.cacheDir());
    const tmpPack = path.join(cacheDir, `modpack-${projectId}-${version.id}.mrpack`);
    if (onProgress) onProgress({ phase: 'pack', percent: 0, title: version.name });
    const dl = await downloadToDir(version, cacheDir, {
      preferMrpack: true,
      onProgress: (p) => {
        const pct = p && p.total ? Math.round(((p.received || 0) / p.total) * 30) : 0;
        if (onProgress) onProgress({ phase: 'pack', percent: pct, title: `下载整合包 ${version.name}`, received: p.received, total: p.total });
      },
    });
    const tmpPath = dl.path;
    try {
      const VH = require('./versionhub');
      const res = await VH.importPack(tmpPath, {
        onProgress: (p) => {
          // 下载阶段已占 0–30%，导入解压/安装占 30–100%
          const inner = p && p.percent != null ? p.percent : 0;
          if (onProgress) onProgress({ phase: 'pack', percent: 30 + Math.round(inner * 0.7), title: p.message || '正在导入整合包' });
        },
      });
      if (onProgress) onProgress({ phase: 'pack', percent: 100, title: `整合包「${res.name || ''}」导入完成` });
      return {
        kind: 'modpack',
        main: { filename: res.versionId || res.name || path.basename(tmpPath), path: tmpPath },
        dependencies: [],
        modpack: res,
      };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  }

  // 模组：保持原有逻辑，下载到 mods/ 并处理必选依赖
  if (pt === 'mod') {
    const installed = [];
    if (withDependencies) {
      const deps = await resolveDependencies(version, {
        gameVersion, loader: effLoader, seen: new Set([version.id]),
      });
      for (let i = 0; i < deps.length; i += 1) {
        Cancel.check();
        const depProject = deps[i].projectId;
        let title = depProject;
        try { const p = await getProject(depProject); title = p.title; } catch { /* ignore */ }
        if (onProgress) onProgress({ phase: 'dependency', index: i, total: deps.length, title });
        const r = await downloadVersion(deps[i], targetRoot, {
          onProgress: (p) => onProgress && onProgress({ phase: 'download', title, ...p }),
        });
        installed.push({ ...r, title, versionNumber: deps[i].versionNumber, dependency: true });
      }
    }
    Cancel.check();
    if (onProgress) onProgress({ phase: 'main', title: version.name });
    const main = await downloadVersion(version, targetRoot, {
      onProgress: (p) => onProgress && onProgress({ phase: 'download', title: version.name, ...p }),
    });
    return {
      kind: 'mod',
      main: { ...main, versionNumber: version.versionNumber, name: version.name, projectId },
      dependencies: installed,
      destDir: path.join(targetRoot, 'mods'),
    };
  }

  // 数据包：优先放进所选存档的 <存档>/datapacks/，否则放到实例根目录 datapacks/
  let destDir = path.join(targetRoot, PROJECT_TYPES[pt].folder);
  if (pt === 'datapack' && worldDir) {
    const resolved = path.resolve(String(worldDir));
    const isSave = path.basename(path.dirname(resolved)) === 'saves' || fs.existsSync(path.join(resolved, 'level.dat'));
    if (isSave && fs.existsSync(resolved)) destDir = path.join(resolved, 'datapacks');
  }
  if (onProgress) onProgress({ phase: 'main', title: version.name });
  const main = await downloadToDir(version, destDir, {
    preferZip: pt === 'datapack',
    onProgress: (p) => onProgress && onProgress({ phase: 'download', title: version.name, ...p }),
  });
  return {
    kind: pt,
    main: { ...main, versionNumber: version.versionNumber, name: version.name, projectId },
    dependencies: [],
    destDir,
  };
}

async function listInstalledMods() {
  const cfg = getConfig();
  const dir = P.modsDir(P.versionGameDir(cfg, cfg.selectedVersion || cfg.lastLaunchVersion || ''));
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(jar|zip|mcaddon|mcpack)$/i.test(e.name))
    .map((e) => {
      const full = path.join(dir, e.name);
      let size = 0;
      let modifiedAt = 0;
      try { const st = fs.statSync(full); size = st.size; modifiedAt = st.mtimeMs; } catch { /* ignore */ }
      return { filename: e.name, path: full, size, modifiedAt };
    })
    .sort((a, b) => b.modifiedAt - a.modifiedAt);
}

async function deleteMod(filename) {
  const cfg = getConfig();
  const dir = P.modsDir(P.versionGameDir(cfg, cfg.selectedVersion || cfg.lastLaunchVersion || ''));
  const full = path.join(dir, path.basename(filename));
  if (!full.startsWith(dir)) throw new Error('非法路径');
  if (fs.existsSync(full)) fs.unlinkSync(full);
  return true;
}

module.exports = {
  search, getProject, getVersions, install, downloadVersion, versionByFileHash,
  listInstalledMods, deleteMod, pickFile, apiBases, MCIM,
  mapVersion,
};
