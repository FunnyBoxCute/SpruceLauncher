'use strict';

/**
 * 启动器自身自动更新（基于 GitHub Releases，无需 electron-updater 原生依赖）。
 *
 * 工作流：
 *   1. 你在 GitHub 网页仓库的 Releases 页面点「Draft a new release」，填写 tag（如 1.0.3），
 *      上传 Windows 安装包（云杉启动器-BETA1.8-安装程序.exe）或 macOS 发布包（*-macos-arm64.tar.gz），
 *      可同时上传 SHA256SUMS.txt 供自动校验完整性。正式发布与 Pre-release 均可识别。
 *   2. 启动器启动后按设置自动检查（也可在「设置 → 关于」手动点「检查更新」），
 *      拉取 https://api.github.com/repos/<owner>/<repo>/releases?per_page=10，
 *      与 package.json 的 version（如 1.0.3）比较，有新版本时弹窗提示。
 *   3. 用户点击「下载并安装」后下载对应平台的安装包并校验 SHA-256（若提供）：
 *      - Windows 安装版（目录含 installed.flag）：提权静默运行 Inno 安装包并重启启动器，数据保留在 %APPDATA%\.spruce；
 *      - Windows 便携版：打开安装程序界面引导覆盖安装（不强制写入 Program Files）；
 *      - macOS：解压 tar.gz，后台脚本等待主进程退出后替换 .app、去除隔离属性并重新打开。
 *   4. 下载更新包与校验文件默认优先走内置 GitHub 加速镜像（DEFAULT_MIRRORS，按顺序尝试），
 *      全部失败后回退官方 GitHub 直连；设置项 updateProxy 非空时则以自定义加速前缀优先。
 */

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const P = require('./paths');
const S = require('./store');

const DEFAULT_REPO = 'FunnyBoxCute/SpruceLauncher';
const API_TIMEOUT = 16000;
// 默认 GitHub 加速镜像（下载更新包 / 校验文件时按顺序尝试，全部失败后回退官方直连）
const DEFAULT_MIRRORS = [
  'https://hk.gh-proxy.com/',
  'https://cdn.gh-proxy.com/',
  'https://edgeone.gh-proxy.com/',
  'https://gh-proxy.com/',
  'https://ghfast.top/',
];

let pushToRenderer = null;
const state = {
  checking: false,
  downloading: false,
  applying: false,
  ready: false,        // 安装包已下载到本地并通过校验
  hasUpdate: false,
  noRelease: false,
  current: '',
  latest: null,        // { tag, version, name, notes, htmlUrl, publishedAt }
  asset: null,         // { name, url, size, sha256 }
  percent: 0,
  received: 0,
  total: 0,
  filePath: '',
  error: '',
};

function getPush() {
  if (pushToRenderer) return pushToRenderer;
  return null;
}

function emit() {
  const push = getPush();
  if (push) {
    try { push('selfupdate:state', snapshot()); } catch { /* ignore */ }
  }
}

function getRepo() {
  const cfg = S.getConfig();
  const r = String(cfg.updateRepo || DEFAULT_REPO).trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  return /^[\w.-]+\/[\w.-]+$/.test(r) ? r : DEFAULT_REPO;
}

function currentVersion() {
  if (!state.current) {
    try { state.current = app.getVersion(); } catch { state.current = ''; }
  }
  return state.current || '0.0.0';
}

function normalizePrefix(p) {
  const s = String(p || '').trim();
  if (!s || !/^https?:\/\//i.test(s)) return '';
  return s.endsWith('/') ? s : `${s}/`;
}

/** 用户自定义的更新加速前缀（设置项 updateProxy）；为空时使用内置 DEFAULT_MIRRORS */
function getProxyPrefix() {
  const cfg = S.getConfig();
  return normalizePrefix(cfg.updateProxy);
}

/** 更新包 / 校验文件的候选地址：自定义前缀或内置镜像优先，官方直连兜底 */
function updateCandidates(url) {
  const src = String(url || '');
  if (!src) return [];
  if (!/^https:\/\/(?:github\.com|objects\.githubusercontent\.com)\//i.test(src)) return [src];
  const out = [];
  const push = (u) => { if (u && !out.includes(u)) out.push(u); };
  const custom = getProxyPrefix();
  if (custom) {
    push(`${custom}${src}`);
  } else {
    for (const prefix of DEFAULT_MIRRORS) push(`${prefix}${src}`);
  }
  push(src); // 官方直连兜底
  return out;
}

/** 提取版本数字段用于比较：BETA1.7 -> [1,7]，BETA1.10 -> [1,10]，v1.7.0 -> [1,7,0] */
function versionSegments(v) {
  const s = String(v || '').trim().toLowerCase().replace(/^v/, '').replace(/beta/g, '.');
  const nums = s.match(/\d+/g) || ['0'];
  return nums.map((n) => parseInt(n, 10) || 0);
}

/** 比较两个版本号：a>b 返回 1，相等 0，a<b 返回 -1 */
function compareVersions(a, b) {
  const x = versionSegments(a);
  const y = versionSegments(b);
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i += 1) {
    const l = x[i] || 0;
    const r = y[i] || 0;
    if (l !== r) return l > r ? 1 : -1;
  }
  return 0;
}

/** 从 releases 列表挑选最新一个非草稿发布（兼容 GitHub 勾选了 Pre-release 的测试版） */
function pickRelease(releases) {
  if (!Array.isArray(releases)) return null;
  return releases.find((r) => r && !r.draft && r.tag_name) || null;
}

/**
 * 按当前平台挑选安装包资源，并查找 SHA256SUMS / .sha256 校验文件。
 */
function pickAsset(release, platform = process.platform, arch = process.arch) {
  const assets = (release && Array.isArray(release.assets)) ? release.assets : [];
  let chosen = null;
  if (platform === 'win32') {
    const exes = assets.filter((a) => /\.exe$/i.test(a.name || '') && !/blockmap/i.test(a.name));
    chosen = exes.find((a) => /安装程序|setup/i.test(a.name)) || exes[0] || null;
  } else if (platform === 'darwin') {
    const tars = assets.filter((a) => /macos|darwin/i.test(a.name || '') && /\.tar\.gz$/i.test(a.name));
    const archRe = arch === 'arm64' ? /arm64|aarch64/i : /x64|x86_64|amd64/i;
    chosen = tars.find((a) => archRe.test(a.name)) || tars[0] || null;
  }
  // 校验文件
  let shaAsset = null;
  if (chosen) {
    shaAsset = assets.find((a) => a.name === `${chosen.name}.sha256`)
      || assets.find((a) => /^sha256sums\.txt$/i.test(a.name))
      || null;
  }
  return chosen ? {
    name: String(chosen.name),
    url: String(chosen.browser_download_url || ''),
    size: Number(chosen.size) || 0,
    sha256Url: shaAsset ? String(shaAsset.browser_download_url || '') : '',
  } : null;
}

/** 解析 sha256 校验文本，支持标准 sha256sum 输出或纯 64 位 hex */
function parseSha256Text(text, targetFileName = '') {
  const s = String(text || '').trim();
  if (!s) return '';
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const targetLower = targetFileName.toLowerCase();
  for (const line of lines) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (m) {
      const fn = m[2].trim().replace(/^\.\//, '').toLowerCase();
      if (!targetLower || fn === targetLower || targetLower.endsWith(fn) || fn.endsWith(targetLower)) return m[1].toLowerCase();
    }
  }
  const onlyHex = lines.map((l) => l.split(/\s+/)[0]).find((t) => /^[0-9a-f]{64}$/i.test(t));
  return onlyHex ? onlyHex.toLowerCase() : '';
}

function proxyUrl(url) {
  const p = getProxyPrefix();
  return p ? `${p}${url}` : url;
}

/**
 * 优先使用 Electron 的 Chromium 网络栈（net.fetch：跟随系统代理、自动处理 IPv4/IPv6 回退），
 * 失败时再退回 Node 的全局 fetch。在某些网络环境下 Node undici 直连 api.github.com 会 10 秒连接超时。
 */
async function robustFetch(url, init) {
  let firstErr = null;
  try {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') {
      try {
        return await net.fetch(url, init);
      } catch (err) {
        firstErr = err;
      }
    }
  } catch { /* 非 Electron 环境 */ }
  try {
    return await fetch(url, init);
  } catch (err) {
    throw firstErr || err;
  }
}

async function fetchJson(url, timeout = API_TIMEOUT, attempts = 2) {
  let lastErr = null;
  for (let i = 0; i < attempts; i += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await robustFetch(url, {
        headers: {
          'User-Agent': 'SpruceLauncher-Updater',
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const err = new Error(`GitHub API HTTP ${res.status}`);
        err.status = res.status;
        if (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408) throw err;
        lastErr = err;
      } else {
        return await res.json();
      }
    } catch (err) {
      lastErr = err;
      if (err && err.status && err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 408) throw err;
    } finally {
      clearTimeout(timer);
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 900));
  }
  throw lastErr || new Error('fetch failed');
}

async function fetchText(url, timeout = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await robustFetch(url, { headers: { 'User-Agent': 'SpruceLauncher-Updater' }, signal: ctrl.signal });
    if (!res.ok) return '';
    return await res.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/** 依次尝试镜像与直连读取文本（用于 SHA256SUMS.txt 等校验文件） */
async function fetchTextMirror(url, timeout = 12000) {
  for (const candidate of updateCandidates(url)) {
    const txt = await fetchText(candidate, timeout);
    if (txt) return txt;
  }
  return '';
}

function snapshot() {
  return JSON.parse(JSON.stringify({
    ...state,
    current: currentVersion(),
    repo: getRepo(),
  }));
}

/** 把网络层错误翻译成用户能看懂的中文提示 */
function describeCheckError(err) {
  const msg = err && err.message ? String(err.message) : String(err);
  if (err && err.status === 403) return 'GitHub 拒绝了请求（HTTP 403，可能触发了访问频率限制，请稍后再试）';
  if (err && err.status === 404) return '仓库不存在或未公开 Releases，请确认 GitHub 仓库地址与可见性';
  if (err && err.status) return msg;
  if (/abort|timeout|timed out|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|connect/i.test(msg)) {
    return '无法连接 GitHub 更新服务（网络超时或被拦截），请检查网络或代理设置后重试';
  }
  return msg;
}

/**
 * 检查更新。
 * @param {{ manual?: boolean }} opts manual=true 时不因「暂不更新过该版本」而隐藏提示（由渲染层控制弹窗）
 */
async function check({ manual = false } = {}) {
  if (state.checking) return snapshot();
  state.checking = true;
  state.error = '';
  emit();
  try {
    const repo = getRepo();
    const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=10`;
    let list;
    try {
      list = await fetchJson(apiUrl);
    } catch (err) {
      // 可选镜像兜底（若配置了 updateProxy）
      if (getProxyPrefix() && proxyUrl(apiUrl) !== apiUrl) {
        list = await fetchJson(proxyUrl(apiUrl));
      } else if (err.status === 404) {
        throw new Error('仓库不存在或未公开 Releases，请确认 GitHub 仓库地址与可见性');
      } else {
        throw err;
      }
    }
    const rel = pickRelease(list);
    state.noRelease = !rel;
    state.latest = null;
    state.asset = null;
    state.hasUpdate = false;
    state.ready = false;
    if (rel) {
      const tag = String(rel.tag_name || '');
      const versionLabel = tag.replace(/^v/i, '') || tag;
      const htmlUrl = String(rel.html_url || `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`);
      state.latest = {
        tag,
        version: versionLabel,
        name: String(rel.name || tag),
        notes: String(rel.body || '').trim().slice(0, 8000),
        htmlUrl,
        publishedAt: rel.published_at || '',
        prerelease: Boolean(rel.prerelease),
      };
      state.asset = pickAsset(rel, process.platform, process.arch);
      if (compareVersions(tag, currentVersion()) > 0) {
        state.hasUpdate = true;
        if (!manual) {
          // 静默检查：渲染层根据 settings.dismissedUpdateVersion 决定是否弹窗
        }
      }
    }
    state.percent = 0;
    state.received = 0;
    state.total = 0;
    state.filePath = '';
  } catch (err) {
    state.error = describeCheckError(err);
  } finally {
    state.checking = false;
    emit();
    return snapshot();
  }
}

async function download() {
  if (state.downloading || state.applying) return snapshot();
  if (!state.hasUpdate || !state.asset) {
    await check({ manual: true });
    if (!state.hasUpdate) return snapshot();
  }
  if (!state.asset) throw new Error(process.platform === 'darwin'
    ? '该 Release 暂未上传 macOS 的 .tar.gz 发布包'
    : '该 Release 暂未上传 Windows 安装包（.exe）');

  state.downloading = true;
  state.error = '';
  state.ready = false;
  state.percent = 0;
  emit();

  try {
    // 1) 读取期望 SHA-256（优先 .sha256 / SHA256SUMS.txt，其次 Release 正文）
    let expectedSha = state.asset.sha256 || '';
    if (state.asset.sha256Url) {
      const txt = await fetchTextMirror(state.asset.sha256Url);
      expectedSha = parseSha256Text(txt, state.asset.name);
    }
    if (!expectedSha && state.latest && state.latest.notes) {
      const m = state.latest.notes.match(/\b[0-9a-f]{64}\b/i);
      if (m) expectedSha = m[0].toLowerCase();
    }

    // 2) 下载到缓存目录：默认镜像优先，逐个回退，最后官方直连
    const dir = path.join(P.cacheDir(), 'selfupdate');
    fs.mkdirSync(dir, { recursive: true });
    const safeName = path.basename(state.asset.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    const dest = path.join(dir, safeName);
    const H = require('./http');
    const candidates = updateCandidates(state.asset.url);
    let lastErr = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const target = candidates[i];
      state.percent = 0;
      state.received = 0;
      state.total = Number(state.asset.size) || 0;
      emit();
      try {
        await H.download(target, dest, {
          sha256: expectedSha || undefined,
          size: state.asset.size || undefined,
          retries: i === candidates.length - 1 ? 2 : 1,
          timeout: 30000,
          source: 'official', // 不套用 MC 下载源改写逻辑，使用更新候选（镜像 / 自定义前缀 / 官方直连）
          onProgress: ({ received, total }) => {
            state.received = Number(received) || 0;
            state.total = Number(total) || state.asset.size || 0;
            state.percent = state.total ? Math.min(99.5, (state.received / state.total) * 100) : 0;
            emit();
          },
        });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        state.percent = 0;
        state.received = 0;
        emit();
        await fsp.rm(dest, { force: true }).catch(() => {});
      }
    }
    if (lastErr) throw lastErr;
    state.filePath = dest;
    state.percent = 100;
    state.received = state.total || (await fsp.stat(dest)).size;
    state.ready = true;
  } catch (err) {
    state.error = err && err.message ? String(err.message) : String(err);
  } finally {
    state.downloading = false;
    emit();
    return snapshot();
  }
}

// ---------------- Windows 自动更新助手（cmd 批处理） ----------------
// 旧实现用 wscript 提权后隐藏运行 PowerShell 脚本，在部分机器上会被安全策略 / 杀软静默拦截，
// 表现为「点了重启并安装，启动器直接退出，但安装根本没发生，也不会重新打开」。
// 新方案不依赖 PowerShell / VBScript：启动器把只含 ASCII 的批处理写到临时目录，路径全部通过参数传入
// （避免中文 / 空格路径的编码问题），批处理负责：
//   1) 等旧启动器进程退出 → 2) 用 start /wait 启动安装包（由安装包自己弹 UAC 提权）→
//   3) 校验安装目录里的 package.json 版本是否变成新版本（失败重试一次）→
//   4) 重新拉起启动器（优先交给安装程序，其次 explorer 去提权，最后直接启动）。
// 全程记录 logs/selfupdate.log，结果写入 logs/selfupdate-result.txt 供下次启动时提示。

const RESULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UPDATE_NOTICE_FAIL = '上次自动更新没有完成：可能取消了管理员授权，或安装程序没能成功写入新版本。可以在「关于」页重新检查更新，或前往 GitHub 手动下载安装包。';

function appendUpdateLog(logFile, line) {
  if (!logFile) return;
  try {
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
    fs.appendFileSync(logFile, `[${stamp}] ${line}\r\n`);
  } catch { /* ignore */ }
}

/** 生成 Windows 更新助手批处理内容（纯 ASCII，逐行拼接） */
// 说明：v1 助手用 tasklist 轮询旧启动器进程是否退出，但在隐藏的 cmd 控制台里（Electron 退出后）
// tasklist 会直接挂起，导致安装从未开始。v2 改为：启动器以 detached 方式拉起助手（不被主进程退出连带），
// 助手不再调用 tasklist：固定等待让启动器自行退出，残余进程交给安装包的 /FORCECLOSEAPPLICATIONS 关闭。
function buildWinApplyCmd() {
  return [
    '@echo off',
    'setlocal EnableExtensions DisableDelayedExpansion',
    'rem Spruce Launcher self-update helper v2. Generated by selfupdate.js; safe to delete.',
    'rem Args: 1 installer 2 install-dir 3 target-exe 4 fallback-exe 5 installed-flag 6 log-file 7 had-flag 8 expect-version',
    'set "INST=%~1"',
    'set "DIR=%~2"',
    'set "TARGET=%~3"',
    'set "EXE=%~4"',
    'set "FLAG=%~5"',
    'set "LOG=%~6"',
    'set "HADFLAG=%~7"',
    'set "EXPECT=%~8"',
    'set "WORK=%~dp0"',
    'set "MARK=%WORK%started.flag"',
    'set "RES="',
    'for %%L in ("%LOG%") do set "RES=%%~dpLselfupdate-result.txt"',
    'call :log "=== helper start expect=%EXPECT% ==="',
    '> "%MARK%" echo started',
    'rem 1) give the old launcher time to exit (it quits ~0.4s after seeing the marker);',
    'rem    if it is still alive the installer closes it via /FORCECLOSEAPPLICATIONS',
    'call :sleep 3',
    'if exist "%WORK%cancel.flag" goto cancelled',
    '',
    'rem 2) run the installer (UAC is requested by the installer itself)',
    'set /a ATTEMPT=0',
    ':install',
    'if exist "%WORK%cancel.flag" goto cancelled',
    'set /a ATTEMPT+=1',
    'call :checkver',
    'if not errorlevel 1 goto installed',
    'if %ATTEMPT% GTR 2 goto gaveup',
    'call :log "run installer attempt %ATTEMPT%"',
    'start "" /wait "%INST%" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /CLOSEAPPLICATIONS /FORCECLOSEAPPLICATIONS /DIR="%DIR%"',
    'call :log "installer returned %ERRORLEVEL%"',
    'set /a POLL=0',
    ':waitinstall',
    'call :checkver',
    'if not errorlevel 1 goto installed',
    'if %POLL% GEQ 5 goto installfailed',
    'set /a POLL+=1',
    'call :sleep 2',
    'goto waitinstall',
    ':installfailed',
    'call :log "attempt %ATTEMPT% failed (version not updated)"',
    'call :sleep 3',
    'goto install',
    '',
    ':cancelled',
    'call :log "cancelled by launcher before install"',
    'exit /b 1',
    '',
    ':installed',
    'call :log "installed version %EXPECT% confirmed"',
    'if "%HADFLAG%"=="1" goto relaunch',
    'if not exist "%FLAG%" goto relaunch',
    'del /f /q "%FLAG%" >nul 2>nul',
    'call :log "removed installed.flag for portable dir"',
    '',
    ':relaunch',
    'set "RESULT=ok"',
    'call :sleep 2',
    'if exist "%TARGET%" goto relaunch_target',
    'if exist "%EXE%" goto relaunch_exe',
    'goto done',
    ':relaunch_target',
    'call :launch "%TARGET%"',
    'goto done',
    ':relaunch_exe',
    'call :launch "%EXE%"',
    'goto done',
    '',
    ':gaveup',
    'set "RESULT=fail"',
    'call :log "=== update not completed ==="',
    'call :sleep 2',
    'if exist "%TARGET%" goto fail_target',
    'if exist "%EXE%" goto fail_exe',
    'goto done',
    ':fail_target',
    'call :launch "%TARGET%"',
    'goto done',
    ':fail_exe',
    'call :launch "%EXE%"',
    'goto done',
    '',
    ':launch',
    'if not exist "%~1" goto :eof',
    'call :log "launching %~1"',
    'explorer.exe "%~1"',
    'call :sleep 4',
    'rem single-instance lock in the launcher makes this harmless when explorer already opened it',
    'start "" "%~1"',
    'goto :eof',
    '',
    ':done',
    '> "%RES%" echo %RESULT%',
    'if "%RESULT%"=="ok" goto endok',
    'call :log "=== helper end FAILED ==="',
    'exit /b 1',
    ':endok',
    'call :log "=== helper end OK ==="',
    'exit /b 0',
    '',
    ':checkver',
    'if "%EXPECT%"=="" exit /b 1',
    'if not exist "%DIR%\\resources\\app\\package.json" exit /b 1',
    'rem v3: match the exact version field value "version": "<EXPECT>" so that dependency versions',
    'rem such as "7z-wasm": "^1.2.0" in package.json can never be mistaken for the app version.',
    'findstr /R /C:"\\"version\\"[ ]*:[ ]*\\"%EXPECT%\\"" "%DIR%\\resources\\app\\package.json" >nul 2>nul',
    'exit /b %ERRORLEVEL%',
    '',
    ':sleep',
    'if "%~1"=="" goto :eof',
    'ping -n %~1 127.0.0.1 >nul',
    'goto :eof',
    '',
    ':log',
    'if "%LOG%"=="" goto :eof',
    '>>"%LOG%" echo [%DATE% %TIME%] %~1',
    'goto :eof',
    '',
  ].join('\r\n');
}

/** 生成 `cmd.exe <返回值>` 的完整命令行：/s + 最外层引号，保证带空格 / 中文的路径参数原样传递 */
function buildWinHelperCommand(helperPath, args = []) {
  const list = [helperPath, ...args].map((a) => `"${String(a)}"`).join(' ');
  return `/d /s /c "${list}"`;
}

/** 以隐藏窗口启动更新助手（不等待其结束：启动器随后自行退出，由助手继续完成安装） */
function launchWinHelper(helperPath, args = []) {
  const comspec = process.env.ComSpec || 'cmd.exe';
  const child = spawn(comspec, [buildWinHelperCommand(helperPath, args)], {
    windowsVerbatimArguments: true,
    windowsHide: true,
    stdio: 'ignore',
    // 必须 detached：否则启动器 app.exit(0) 时子进程会被一起终结（或卡死在隐藏控制台里），安装永远不会开始
    detached: true,
  });
  child.unref();
  return child;
}

/** 轮询等待文件出现（返回 Promise<boolean>） */
function waitForPath(target, timeoutMs) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      try { if (fs.existsSync(target)) return resolve(true); } catch { /* ignore */ }
      if (Date.now() >= deadline) return resolve(false);
      return setTimeout(tick, 80);
    };
    tick();
  });
}

/** 把 selfupdate-result.txt 的内容翻译成下次启动时要提示的文案（纯函数，便于测试） */
function noticeFromResult(text, ageMs) {
  if (!text) return '';
  if (typeof ageMs === 'number' && ageMs > RESULT_TTL_MS) return '';
  if (!/^fail\b/im.test(String(text))) return '';
  return UPDATE_NOTICE_FAIL;
}

/** 读取并消费上次自动更新的结果文件（读到即删除，只在下次启动提示一次） */
function consumeUpdateResult() {
  try {
    const f = path.join(P.logsDir(), 'selfupdate-result.txt');
    if (!fs.existsSync(f)) return '';
    const st = fs.statSync(f);
    const text = fs.readFileSync(f, 'utf8');
    try { fs.unlinkSync(f); } catch { /* ignore */ }
    return noticeFromResult(text, Date.now() - st.mtimeMs);
  } catch { return ''; }
}

/** 清理超过一天的自更新临时目录（spruce-su-*） */
function pruneUpdateWorkDirs() {
  try {
    const tmp = os.tmpdir();
    for (const name of fs.readdirSync(tmp)) {
      if (!/^spruce-su-/i.test(name)) continue;
      const p = path.join(tmp, name);
      try {
        const st = fs.statSync(p);
        if (st.isDirectory() && Date.now() - st.mtimeMs > 24 * 60 * 60 * 1000) fs.rmSync(p, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

async function apply() {
  if (!state.ready || !state.filePath || !fs.existsSync(state.filePath)) {
    throw new Error('安装包尚未下载完成');
  }
  if (state.applying) return { ok: true };
  state.applying = true;
  emit();

  const file = state.filePath;
  try {
    if (process.platform === 'win32') {
      // 开发模式（electron.exe）：不往 Electron 发行目录写 Inno 安装文件，改打开安装向导
      if (!app.isPackaged) {
        const child = spawn(file, ['/NORESTART'], { detached: true, stdio: 'ignore' });
        child.unref();
        setTimeout(() => { try { app.quit(); } catch { /* ignore */ } }, 1200);
        return { ok: true, mode: 'win-installer-ui' };
      }
      const exePath = app.getPath('exe');
      const installDir = path.dirname(exePath).replace(/\\+$/, '');
      const targetExe = path.join(installDir, 'SpruceLauncher.exe');
      const flagPath = path.join(installDir, 'installed.flag');
      const logFile = path.join(P.ensureDir(P.logsDir()), 'selfupdate.log');
      const hadFlag = fs.existsSync(flagPath);
      const expectVersion = String((state.latest && (state.latest.version || state.latest.tag)) || '')
        .replace(/^v/i, '').trim();
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spruce-su-'));
      const helperPath = path.join(workDir, 'apply.cmd');
      const markerPath = path.join(workDir, 'started.flag');
      const cancelPath = path.join(workDir, 'cancel.flag');
      fs.writeFileSync(helperPath, buildWinApplyCmd(), 'ascii');
      appendUpdateLog(logFile, `=== apply requested pid=${process.pid} dir=${installDir} expect=${expectVersion} ===`);
      launchWinHelper(helperPath, [
        file, installDir, targetExe, exePath, flagPath, logFile,
        hadFlag ? '1' : '0', expectVersion,
      ]);
      // 等助手写出启动标记再退出启动器；等不到就中止并保留窗口报错，绝不“悄悄退出却没装”
      const started = await waitForPath(markerPath, 8000);
      if (!started) {
        try { fs.writeFileSync(cancelPath, 'cancel'); } catch { /* ignore */ }
        appendUpdateLog(logFile, '=== helper did not start; update aborted ===');
        throw new Error('自动更新助手没能启动（可能被安全软件拦截），安装没有开始。请重试，或前往 GitHub 手动下载安装包。');
      }
      appendUpdateLog(logFile, '=== helper started; launcher exiting ===');
      emit();
      setTimeout(() => { try { app.exit(0); } catch { try { process.exit(0); } catch { /* ignore */ } } }, 400);
      return { ok: true, mode: 'win-helper-silent' };
    }

    if (process.platform === 'darwin') {
      const exe = app.getPath('exe');
      // 推导当前 .app 路径
      let appBundle = '';
      let cur = exe;
      for (let i = 0; i < 6 && cur && cur !== path.dirname(cur); i += 1) {
        if (cur.endsWith('.app')) { appBundle = cur; break; }
        cur = path.dirname(cur);
      }
      if (!appBundle) {
        // 非 .app 运行（开发模式）：打开 Release 页面手动下载
        await openPage();
        return { ok: true, mode: 'open-page' };
      }
      const work = path.join(os.tmpdir(), `spruce-selfupdate-${Date.now()}`);
      const extractDir = path.join(work, 'x');
      fs.mkdirSync(extractDir, { recursive: true });
      const { execFileSync } = require('child_process');
      execFileSync('tar', ['-xzf', file, '-C', extractDir], { timeout: 180000 });
      const entries = fs.readdirSync(extractDir);
      const newAppName = entries.find((n) => n.endsWith('.app'));
      if (!newAppName) throw new Error('压缩包中未找到 .app 应用包');
      const newAppPath = path.join(extractDir, newAppName);
      const targetApp = appBundle;
      const backup = `${targetApp}.old-${Date.now()}`;
      const scriptPath = path.join(work, 'apply.sh');
      const shScript = [
        '#!/bin/sh',
        `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done`,
        'sleep 1',
        `mv ${JSON.stringify(targetApp)} ${JSON.stringify(backup)} || exit 1`,
        `if mv ${JSON.stringify(newAppPath)} ${JSON.stringify(targetApp)}; then`,
        `  xattr -dr com.apple.quarantine ${JSON.stringify(targetApp)} 2>/dev/null || true`,
        `  rm -rf ${JSON.stringify(backup)}`,
        `  open -n ${JSON.stringify(targetApp)}`,
        'else',
        `  mv ${JSON.stringify(backup)} ${JSON.stringify(targetApp)}`,
        'fi',
        `rm -rf ${JSON.stringify(work)}`,
        '',
      ].join('\n');
      fs.writeFileSync(scriptPath, shScript, { mode: 0o755 });
      const child = spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' });
      child.unref();
      setTimeout(() => { try { app.exit(0); } catch { /* ignore */ } }, 600);
      return { ok: true, mode: 'mac-replace-app' };
    }

    // Linux 等暂未自动替换的平台：打开 Release 页
    await openPage();
    return { ok: true, mode: 'open-page' };
  } catch (err) {
    state.applying = false;
    state.error = err && err.message ? String(err.message) : String(err);
    emit();
    throw err;
  }
}

async function openPage() {
  const { shell } = require('electron');
  const url = (state.latest && /^https:\/\/github\.com\//i.test(state.latest.htmlUrl))
    ? state.latest.htmlUrl
    : `https://github.com/${getRepo()}/releases/latest`;
  await shell.openExternal(url);
  return { ok: true };
}

function init({ send } = {}) {
  pushToRenderer = typeof send === 'function' ? send : null;
  // 上次自动更新若未完成（取消提权 / 安装器失败），下次启动给用户一个明确说明
  try { state.notice = consumeUpdateResult(); } catch { /* ignore */ }
  pruneUpdateWorkDirs();
}

module.exports = {
  DEFAULT_REPO,
  DEFAULT_MIRRORS,
  UPDATE_NOTICE_FAIL,
  updateCandidates,
  compareVersions,
  versionSegments,
  pickRelease,
  pickAsset,
  parseSha256Text,
  describeCheckError,
  getRepo,
  getState: snapshot,
  check,
  download,
  apply,
  buildWinApplyCmd,
  buildWinHelperCommand,
  noticeFromResult,
  openPage,
  init,
};
