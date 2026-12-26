'use strict';

const fs = require('fs');
const path = require('path');
const P = require('./paths');
const H = require('./http');
const Cancel = require('./cancel');
const { getConfig } = require('./store');

const OFFICIAL_BASE = 'https://api.curseforge.com/v1';
// MCIM 镜像：官方接口失败时作为后备（不需要 API Key）
const MIRROR_BASE = 'https://mod.mcimirror.top/curseforge/v1';
const MINECRAFT_GAME_ID = 432;
const MODS_CLASS_ID = 6;
const UA = 'SpruceLauncher/2.0 (+https://www.curseforge.com)';

// CurseForge ModLoaderType 枚举
const LOADER_TYPE = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
// relationType: 3 = RequiredDependency
const REQUIRED_RELATION = 3;

function settings() {
  const cfg = getConfig();
  return {
    base: String(cfg.curseforgeApiBase || '').trim().replace(/\/+$/, '') || OFFICIAL_BASE,
    key: String(cfg.curseforgeApiKey || '').trim(),
  };
}

function configured() {
  const s = settings();
  if (!s.key && s.base === OFFICIAL_BASE) return false;
  return Boolean(s.base);
}

function status() {
  const s = settings();
  return {
    configured: configured(),
    base: s.base,
    official: s.base === OFFICIAL_BASE,
    hasKey: Boolean(s.key),
    officialBase: OFFICIAL_BASE,
  };
}

async function request(endpoint, { params = null, retries = 2 } = {}) {
  const s = settings();
  if (!configured()) {
    const err = new Error('CurseForge 尚未配置：请在 CurseForge 页面填写 API Key，或填写可用的公共镜像地址。');
    err.code = 'CF_NOT_CONFIGURED';
    throw err;
  }
  const bases = s.base === OFFICIAL_BASE ? [OFFICIAL_BASE, MIRROR_BASE] : [s.base];
  let lastErr;
  for (const base of bases) {
    const url = new URL(base + endpoint);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
      }
    }
    const headers = { Accept: 'application/json', 'User-Agent': UA };
    // API Key 只发送给用户配置的原始地址，不泄露给镜像
    if (s.key && base === s.base) headers['x-api-key'] = s.key;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20000);
      try {
        const res = await fetch(url, { headers, signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          const detail = body ? ` - ${body.slice(0, 240)}` : '';
          const err = new Error(`CurseForge 请求失败：HTTP ${res.status}${detail}`);
          err.status = res.status;
          if (res.status === 403 || res.status === 401) err.code = 'CF_AUTH';
          if (res.status >= 500 || res.status === 429 || res.status === 408) throw err;
          lastErr = err;
          break;
        }
        return await res.json();
      } catch (err) {
        clearTimeout(timer);
        lastErr = err;
        if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
    }
  }
  if (lastErr && lastErr.code === 'CF_AUTH') {
    throw new Error(`${lastErr.message}。请检查 API Key 或镜像地址。`);
  }
  throw lastErr || new Error('CurseForge 请求失败');
}

function loaderType(loader) {
  return LOADER_TYPE[String(loader || '').toLowerCase()] || undefined;
}

function downloadUrl(file) {
  if (file && file.downloadUrl) return file.downloadUrl;
  const id = Number(file && file.id) || 0;
  const name = encodeURIComponent((file && file.fileName) || `${id}.jar`);
  // CurseForge CDN 规则：/files/{id/1000}/{id%1000}/{filename}
  return `https://mediafilez.forgecdn.net/files/${Math.floor(id / 1000)}/${id % 1000}/${name}`;
}

function hashesOf(file) {
  const out = {};
  for (const h of (file && file.hashes) || []) {
    if (Number(h.algo) === 1) out.sha1 = String(h.value || '').toLowerCase();
    if (Number(h.algo) === 2) out.md5 = String(h.value || '').toLowerCase();
  }
  return out;
}

function mapVersion(f, projectId) {
  const gameVersions = Array.isArray(f.gameVersions) ? f.gameVersions : [];
  const loaders = gameVersions
    .map((g) => String(g).toLowerCase())
    .filter((g) => Object.prototype.hasOwnProperty.call(LOADER_TYPE, g));
  const releaseMap = { 1: 'release', 2: 'beta', 3: 'alpha' };
  return {
    id: f.id,
    projectId,
    name: f.displayName || f.fileName || String(f.id),
    versionNumber: f.fileName || String(f.id),
    versionType: releaseMap[Number(f.releaseType)] || 'release',
    gameVersions: gameVersions.filter((g) => /^\d/.test(String(g))),
    loaders: loaders.length ? [...new Set(loaders)] : ['forge'],
    datePublished: f.fileDate ? new Date(f.fileDate).toISOString() : '',
    downloads: f.downloadCount || 0,
    changelog: '',
    dependencies: (f.dependencies || [])
      .filter((d) => Number(d.relationType) === REQUIRED_RELATION && d.modId)
      .map((d) => ({ dependency_type: 'required', project_id: d.modId, version_id: d.fileId || null })),
    files: [{
      url: downloadUrl(f),
      filename: f.fileName || `${f.id}.jar`,
      primary: true,
      size: f.fileLength || 0,
      hashes: hashesOf(f),
    }],
  };
}

function mapHit(m) {
  return {
    id: m.id,
    slug: m.slug,
    title: m.name,
    description: m.summary || '',
    author: (m.authors && m.authors[0] && m.authors[0].name) || '',
    iconUrl: (m.logo && (m.logo.thumbnailUrl || m.logo.url)) || '',
    downloads: m.downloadCount || 0,
    follows: m.thumbsUpCount || 0,
    categories: (m.categories || []).map((c) => c.name).filter(Boolean),
    latestVersion: m.latestFiles && m.latestFiles[0] ? m.latestFiles[0].fileName : '',
    projectType: 'mod',
  };
}

async function search({ query = '', gameVersion = '', loader = '', offset = 0, limit = 20, sort = 'relevance' } = {}) {
  const params = {
    gameId: MINECRAFT_GAME_ID,
    classId: MODS_CLASS_ID,
    searchFilter: query || '',
    gameVersion: gameVersion || undefined,
    modLoaderType: loaderType(loader),
    index: offset,
    pageSize: Math.min(50, limit),
    sortOrder: 'desc',
  };
  const sortField = { downloads: 6, follows: 2, newest: 3 }[sort];
  if (sortField) params.sortField = sortField;
  const data = await request('/mods/search', { params });
  const raw = Array.isArray(data.data) ? data.data : [];
  return {
    hits: raw.map(mapHit),
    total: (data.pagination && data.pagination.totalCount) || raw.length,
    offset,
    limit,
  };
}

async function getProject(id) {
  const data = await request(`/mods/${encodeURIComponent(id)}`);
  const m = data.data || {};
  return {
    id: m.id,
    slug: m.slug,
    title: m.name || '',
    description: m.summary || '',
    author: (m.authors && m.authors[0] && m.authors[0].name) || '',
    icon_url: (m.logo && (m.logo.thumbnailUrl || m.logo.url)) || '',
    downloads: m.downloadCount || 0,
    followers: m.thumbsUpCount || 0,
    categories: (m.categories || []).map((c) => c.name).filter(Boolean),
    source_url: (m.links && m.links.websiteUrl) || `https://www.curseforge.com/minecraft/mc-mods/${m.slug || ''}`,
  };
}

async function getVersions(projectId, { gameVersion = '', loader = '' } = {}) {
  const data = await request(`/mods/${encodeURIComponent(projectId)}/files`, {
    params: {
      index: 0,
      pageSize: 50,
      gameVersion: gameVersion || undefined,
      modLoaderType: loaderType(loader),
    },
  });
  const list = Array.isArray(data.data) ? data.data : [];
  return list.map((f) => mapVersion(f, Number(projectId)));
}

async function getFile(projectId, fileId) {
  const data = await request(`/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`);
  if (!data || !data.data) throw new Error('找不到该 CurseForge 文件');
  return mapVersion(data.data, Number(projectId));
}

async function downloadVersion(version, gameDir, { onProgress } = {}) {
  const file = (version.files || []).find((f) => f.primary) || (version.files || [])[0];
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
    sha1: file.hashes && file.hashes.sha1,
    md5: file.hashes && file.hashes.md5,
    size: file.size,
    onProgress,
  });
  return { path: dest, filename: safeName, size: file.size || (fs.existsSync(dest) ? fs.statSync(dest).size : 0) };
}

async function resolveDependencies(version, { gameVersion, loader, depth = 0, seen = new Set(), out = [] } = {}) {
  if (depth > 4) return out;
  const required = (version.dependencies || []).filter((d) => d.dependency_type === 'required' && d.project_id);
  for (const dep of required) {
    let depVersion = null;
    if (dep.version_id) {
      try { depVersion = await getFile(dep.project_id, dep.version_id); } catch { depVersion = null; }
    }
    if (!depVersion) {
      try {
        const list = await getVersions(dep.project_id, { gameVersion, loader });
        depVersion = list.find((v) => v.versionType === 'release') || list[0] || null;
      } catch { depVersion = null; }
    }
    const key = depVersion ? `${depVersion.projectId}:${depVersion.id}` : `project:${dep.project_id}`;
    if (!depVersion || seen.has(key)) continue;
    seen.add(key);
    out.push(depVersion);
    await resolveDependencies(depVersion, { gameVersion, loader, depth: depth + 1, seen, out });
  }
  return out;
}

async function install(projectId, versionId, { gameVersion = '', loader = '', withDependencies = true, onProgress } = {}) {
  Cancel.check();
  let version = null;
  if (versionId) {
    try { version = await getFile(projectId, versionId); } catch { version = null; }
  }
  if (!version) {
    const versions = await getVersions(projectId, { gameVersion, loader });
    version = versions.find((v) => String(v.id) === String(versionId)) || versions[0] || null;
  }
  if (!version) throw new Error('找不到适用于当前版本/加载器的模组文件');

  const installed = [];
  if (withDependencies) {
    const deps = await resolveDependencies(version, { gameVersion, loader, seen: new Set([`${version.projectId}:${version.id}`]) });
    for (let i = 0; i < deps.length; i += 1) {
      Cancel.check();
      let title = String(deps[i].projectId);
      try { const p = await getProject(deps[i].projectId); title = p.title || title; } catch { /* ignore */ }
      if (onProgress) onProgress({ phase: 'dependency', index: i, total: deps.length, title });
      const r = await downloadVersion(deps[i], null, {
        onProgress: (p) => onProgress && onProgress({ phase: 'download', title, ...p }),
      });
      installed.push({ ...r, title, versionNumber: deps[i].versionNumber, dependency: true });
    }
  }
  if (onProgress) onProgress({ phase: 'main', title: version.name });
  const main = await downloadVersion(version, null, {
    onProgress: (p) => onProgress && onProgress({ phase: 'download', title: version.name, ...p }),
  });
  return {
    main: { ...main, versionNumber: version.versionNumber, name: version.name, projectId },
    dependencies: installed,
  };
}

module.exports = {
  OFFICIAL_BASE, settings, configured, status, search, getProject, getVersions, getFile,
  downloadVersion, install,
};
