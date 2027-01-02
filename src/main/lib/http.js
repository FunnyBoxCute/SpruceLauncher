'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const P = require('./paths');
const Cancel = require('./cancel');
const EA = require('./erroranalyze');
const { getConfig } = require('./store');

const UA = 'SpruceLauncher/1.0.0 (Electron; +https://github.com/spruce-launcher)';
const DEFAULT_TIMEOUT = 30000;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const BMCLAPI = 'https://bmclapi2.bangbang93.com';
const MCIM = 'https://mod.mcimirror.top';
const ALIYUN_MAVEN = 'https://maven.aliyun.com/repository/public';
const TENCENT_MAVEN = 'https://mirrors.cloud.tencent.com/nexus/repository/maven-public';

function currentSource() {
  try { return getConfig().downloadSource || 'official'; } catch { return 'official'; }
}

// 将官方地址改写为 BMCLAPI 镜像地址（覆盖游戏本体、依赖库、资源、Forge / Fabric / NeoForge / Quilt 等）
function bmclapiUrl(url) {
  if (!url) return url;
  return String(url)
    .replace(/^https:\/\/launchermeta\.mojang\.com/, BMCLAPI)
    .replace(/^https:\/\/piston-meta\.mojang\.com/, BMCLAPI)
    .replace(/^https:\/\/piston-data\.mojang\.com/, BMCLAPI)
    .replace(/^https:\/\/launcher\.mojang\.com/, BMCLAPI)
    .replace(/^https:\/\/libraries\.minecraft\.net/, `${BMCLAPI}/maven`)
    .replace(/^https:\/\/resources\.download\.minecraft\.net/, `${BMCLAPI}/assets`)
    .replace(/^https:\/\/launchercontent\.mojang\.com/, BMCLAPI)
    .replace(/^https:\/\/meta\.fabricmc\.net/, `${BMCLAPI}/fabric-meta`)
    .replace(/^https:\/\/maven\.fabricmc\.net/, `${BMCLAPI}/maven`)
    .replace(/^https:\/\/maven\.minecraftforge\.net/, `${BMCLAPI}/maven`)
    .replace(/^https:\/\/files\.minecraftforge\.net\/maven/, `${BMCLAPI}/maven`)
    .replace(/^https:\/\/maven\.neoforged\.net\/(?:releases|snapshots)/, `${BMCLAPI}/maven`)
    .replace(/^https:\/\/maven\.quiltmc\.org\/repository\/release/, `${BMCLAPI}/maven`);
}

// 将 Modrinth / CurseForge 的文件地址改写为 MCIM 镜像地址（cdn.modrinth.com / edge.forgecdn.net 等 → mod.mcimirror.top）
function mcimUrl(url) {
  if (!url) return url;
  return String(url)
    .replace(/^https:\/\/cdn\.modrinth\.com\//i, `${MCIM}/`)
    .replace(/^https:\/\/cdn-raw\.modrinth\.com\//i, `${MCIM}/`)
    .replace(/^https:\/\/(?:edge|mediafilez)\.forgecdn\.net\//i, `${MCIM}/`);
}

function hostOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase(); } catch { return ''; }
}

// 这些源使用专用镜像：Forge / NeoForge Maven 走 BMCLAPI，Modrinth / CurseForge 文件走 MCIM
const FORGE_MAVEN_HOSTS = new Set(['maven.minecraftforge.net', 'files.minecraftforge.net', 'maven.neoforged.net']);
const MOD_CDN_HOSTS = new Set(['cdn.modrinth.com', 'cdn-raw.modrinth.com', 'edge.forgecdn.net', 'mediafilez.forgecdn.net']);

// 通用 Maven 公共库（Mojang 官方库地址中大量构件同时发布在 Maven Central）可额外走阿里云 / 腾讯云镜像兜底
function mavenCentralPath(url) {
  const s = String(url || '');
  const m = /^https:\/\/libraries\.minecraft\.net\/(.+)$/.exec(s);
  if (m) return m[1];
  return '';
}

// 按当前下载源返回候选地址（按优先级排列，失败时依次回退）
// Forge / NeoForge Maven 与 Modrinth / CurseForge 文件：即使选择官方源也会把镜像作为失败回退
function mirrorCandidates(url, mode = currentSource()) {
  const s = String(url || '');
  if (!s || !/^https?:\/\//i.test(s)) return s ? [s] : [];
  // 已经是镜像地址的不再改写，避免二次替换
  if (/^https:\/\/(?:bmclapi2\.bangbang93\.com|mod\.mcimirror\.top)\//i.test(s)) return [s];
  const list = [];
  const push = (u) => { if (u && !list.includes(u)) list.push(u); };
  const host = hostOf(s);
  const forgeHost = FORGE_MAVEN_HOSTS.has(host);
  const modHost = MOD_CDN_HOSTS.has(host);
  const pushMirrors = () => {
    if (forgeHost) push(bmclapiUrl(s));
    if (modHost) push(mcimUrl(s));
  };
  if (mode === 'bmclapi') {
    pushMirrors();
    push(s);
  } else if (mode === 'smart') {
    push(s);
    pushMirrors();
  } else {
    // 官方源：Forge / NeoForge Maven 与 Modrinth / CurseForge 文件附带镜像作为失败回退
    push(s);
    pushMirrors();
  }
  if (mode !== 'official') {
    const rel = mavenCentralPath(s);
    if (rel) {
      push(`${ALIYUN_MAVEN}/${rel}`);
      push(`${TENCENT_MAVEN}/${rel}`);
    }
  }
  return list;
}

function mirrorUrl(url) {
  return mirrorCandidates(url)[0] || url;
}

// 把最后一次失败（fetch / HTTP 状态 / 校验值等）翻译成用户看得懂的报错分析
function failureError(kind, url, lastErr, { timeout = 0, candidates = [], errorContext = null } = {}) {
  const analysis = EA.explainHttpFailure({ kind, url, err: lastErr, timeout, candidates, ctx: errorContext || {} });
  const err = new Error(analysis.message);
  err.analysis = analysis;
  err.cause = lastErr;
  err.category = analysis.category;
  const status = analysis.status || (lastErr && lastErr.status);
  if (status) err.status = status;
  return err;
}

async function request(url, opts = {}) {
  Cancel.check();
  const { retries = 2, timeout = DEFAULT_TIMEOUT, candidates: candOpt, source, errorContext, ...rest } = opts;
  const candidates = Array.isArray(candOpt) ? candOpt : mirrorCandidates(url, source);
  let lastErr;
  for (const finalUrl of candidates) {
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      Cancel.check();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      try {
        const res = await fetch(finalUrl, {
          ...rest,
          headers: { 'User-Agent': UA, ...(rest.headers || {}) },
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          const err = new Error(`HTTP ${res.status} ${res.statusText}${body ? ` - ${body.slice(0, 200)}` : ''}`);
          err.status = res.status;
          if (res.status >= 500 || res.status === 429 || res.status === 408) throw err;
          // 4xx：该地址/镜像没有此文件，直接换下一个候选源
          lastErr = err;
          break;
        }
        return res;
      } catch (err) {
        clearTimeout(timer);
        if (Cancel.isCancelled()) throw Cancel.makeError();
        lastErr = err;
        if (err.noRetry) break;
        if (attempt < retries) await sleep(600 * (attempt + 1));
      }
    }
  }
  throw failureError('request', url, lastErr, { timeout, candidates, errorContext });
}

async function json(url, opts = {}) {
  const res = await request(url, opts);
  const body = await res.text().catch(() => '');
  try {
    return JSON.parse(body);
  } catch {
    const analysis = EA.explainBadResponse({ url, preview: body, status: res.status, ctx: opts.errorContext || {} });
    const err = new Error(analysis.message);
    err.analysis = analysis;
    err.category = analysis.category;
    throw err;
  }
}

async function text(url, opts = {}) {
  const res = await request(url, opts);
  return res.text();
}

async function download(url, dest, { sha1, sha256, sha512, md5, size, onProgress, retries = 3, source, candidates: candOpt, timeout = 60000, errorContext } = {}) {
  Cancel.check();
  P.ensureDir(path.dirname(dest));
  if (fs.existsSync(dest)) {
    try {
      const st = await fsp.stat(dest);
      const sizeOk = !size || st.size === size;
      const sha1Ok = !sha1 || (await hashFile(dest, 'sha1')) === sha1;
      const sha256Ok = !sha256 || (await hashFile(dest, 'sha256')) === sha256;
      const sha512Ok = !sha512 || (await hashFile(dest, 'sha512')) === sha512;
      const md5Ok = !md5 || (await hashFile(dest, 'md5')) === md5;
      if (sizeOk && sha1Ok && sha256Ok && sha512Ok && md5Ok) {
        if (onProgress) onProgress({ received: st.size, total: st.size, skipped: true });
        return dest;
      }
    } catch { /* redownload */ }
  }

  const candidates = Array.isArray(candOpt) && candOpt.length ? candOpt : mirrorCandidates(url, source);
  let lastErr;
  for (const finalUrl of candidates) {
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      Cancel.check();
      const tmp = `${dest}.${process.pid}.part`;
      const ctrl = new AbortController();
      // timeout 为「无数据流动」的宽松超时：下载过程中每收到数据就重置，避免大文件被总时长误杀
      let timer = setTimeout(() => ctrl.abort(), timeout);
      const touch = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), timeout); };
      try {
        const res = await fetch(finalUrl, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status} ${res.statusText}`);
          err.status = res.status;
          err.noRetry = res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408;
          throw err;
        }
        const total = Number(res.headers.get('content-length')) || size || 0;
        let received = 0;
        let lastEmit = 0;
        const counter = new Transform({
          transform(chunk, _enc, cb) {
            touch();
            if (Cancel.isCancelled()) {
              ctrl.abort();
              cb(Cancel.makeError());
              return;
            }
            received += chunk.length;
            const now = Date.now();
            if (onProgress && (now - lastEmit > 120)) {
              lastEmit = now;
              onProgress({ received, total, url: finalUrl });
            }
            cb(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(tmp));
        clearTimeout(timer);
        Cancel.check();
        if (sha1) {
          const actual = await hashFile(tmp, 'sha1');
          if (actual !== sha1) throw new Error(`SHA1 校验失败：${path.basename(dest)}`);
        }
        if (sha256) {
          const actual = await hashFile(tmp, 'sha256');
          if (actual !== sha256) throw new Error(`SHA256 校验失败：${path.basename(dest)}`);
        }
        if (sha512) {
          const actual = await hashFile(tmp, 'sha512');
          if (actual !== sha512) throw new Error(`SHA512 校验失败：${path.basename(dest)}`);
        }
        if (md5) {
          const actual = await hashFile(tmp, 'md5');
          if (actual !== md5) throw new Error(`MD5 校验失败：${path.basename(dest)}`);
        }
        await fsp.rename(tmp, dest);
        if (onProgress) onProgress({ received, total: total || received, done: true, url: finalUrl });
        return dest;
      } catch (err) {
        clearTimeout(timer);
        try { ctrl.abort(); } catch { /* ignore */ }
        await fsp.rm(tmp, { force: true }).catch(() => {});
        if (Cancel.isCancelled() || Cancel.isCancelError(err)) throw Cancel.makeError();
        lastErr = err;
        if (err.noRetry) break; // 该源没有此文件，换下一个候选源
        if (attempt < retries) await sleep(800 * (attempt + 1));
      }
    }
  }
  throw failureError('download', url, lastErr, { timeout, candidates, errorContext });
}

async function hashFile(file, algo = 'sha1') {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * 并发执行器，带进度聚合。
 */
async function pool(items, limit, worker, { onProgress } = {}) {
  const results = new Array(items.length);
  let cursor = 0;
  let done = 0;
  const total = items.length;
  async function runner() {
    while (true) {
      if (Cancel.isCancelled()) throw Cancel.makeError();
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      try {
        results[idx] = await worker(items[idx], idx);
      } catch (err) {
        results[idx] = { __error: err };
      } finally {
        done += 1;
        if (onProgress) onProgress({ done, total, index: idx, item: items[idx] });
      }
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(limit, items.length); i += 1) workers.push(runner());
  await Promise.all(workers);
  Cancel.check();
  const errors = results.filter((r) => r && r.__error);
  if (errors.length) {
    const first = errors[0].__error;
    const a = first && first.analysis;
    const detail = a ? `${a.title}。${a.reason}` : ((first && first.message) || '');
    const tips = a && a.suggestions && a.suggestions.length ? `\n建议：${a.suggestions.join('；')}。` : '';
    const err = new Error(`${errors.length} 个文件未能下载完成：${detail}${tips}`);
    err.errors = errors.map((e) => e.__error);
    err.analysis = a || null;
    err.category = (a && a.category) || '';
    throw err;
  }
  return results;
}

module.exports = { request, json, text, download, hashFile, pool, mirrorUrl, mirrorCandidates, bmclapiUrl, mcimUrl, sleep, UA, BMCLAPI, MCIM };
