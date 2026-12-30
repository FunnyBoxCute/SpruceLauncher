'use strict';

/**
 * 下载 / 安装报错日志分析器（纯本地规则匹配，不联网、不上传任何内容）。
 *
 * 把 fetch、HTTP 状态码、Java 安装器堆栈这类「原始错误」翻译成看得懂的原因与建议：
 *   - explainHttpFailure({ kind, url, err, ... })  网络请求 / 下载失败分析（http.js 调用）
 *   - analyzeInstallerLog(log, ctx)                安装器（NeoForge / Forge / OptiFine / Cleanroom）日志分析
 *   - formatAnalysis(analysis)                     面向用户的多行文案（首行结论，支持多行展示）
 *   - saveInstallerLog(log, ctx)                   把原始安装器日志保存到 dataRoot/logs
 */

const fs = require('fs');
const path = require('path');

// ---------------- 服务 / 域名识别 ----------------

const SERVICES = [
  { name: 'NeoForge', re: /neoforged|neoforge/i },
  { name: 'Forge', re: /minecraftforge|files\.minecraftforge\.net/i },
  { name: 'Fabric', re: /fabricmc|\bfabric(?:-meta|-loader)?\b/i },
  { name: 'Quilt', re: /quiltmc|\bquilt\b/i },
  { name: 'OptiFine', re: /optifine/i },
  { name: 'LiteLoader', re: /liteloader|mumfrey/i },
  { name: 'Cleanroom', re: /cleanroommc|cleanroom/i },
  { name: 'Modrinth', re: /modrinth|mcimirror/i },
  { name: 'CurseForge', re: /curseforge|forgecdn/i },
  { name: 'GitHub', re: /github(?:usercontent)?\.com|github\.com|\bgithub\b/i },
  { name: 'Minecraft 官方服务器', re: /mojang\.com|minecraft\.net|piston-meta|piston-data|launchermeta|launchercontent/i },
  { name: 'Java 运行时', re: /adoptium|adoptopenjdk|tuna\.tsinghua|azul\.com|corretto/i },
  { name: '基岩版下载', re: /mcappx|xboxlive|xbox\.com|bedrock/i },
];

const LOADER_NAMES = {
  neoforge: 'NeoForge', forge: 'Forge', fabric: 'Fabric', quilt: 'Quilt', optifine: 'OptiFine',
  liteloader: 'LiteLoader', cleanroom: 'Cleanroom', vanilla: '原版', minecraft: 'Minecraft',
};

function hostOf(text) {
  const m = /https?:\/\/([^/\s"'<>:]+)/i.exec(String(text || ''));
  return m ? m[1].toLowerCase() : '';
}

function serviceFromText(text) {
  const s = String(text || '');
  for (const item of SERVICES) {
    if (item.re.test(s)) return item.name;
  }
  return '';
}

function loaderDisplay(label) {
  const s = String(label == null ? '' : label).trim();
  if (!s) return '加载器';
  return LOADER_NAMES[s.toLowerCase()] || s;
}

// ---------------- 错误链收集 ----------------

function collectErrorInfo(err, out, depth) {
  const acc = out || { texts: [], codes: [], names: [], statuses: [] };
  if (depth > 6 || err == null) return acc;
  if (typeof err === 'string') {
    if (err && !acc.texts.includes(err)) acc.texts.push(err);
    return acc;
  }
  if (Array.isArray(err)) {
    for (const item of err) collectErrorInfo(item, acc, depth + 1);
    return acc;
  }
  if (typeof err !== 'object') return acc;
  if (err.message && !acc.texts.includes(String(err.message))) acc.texts.push(String(err.message));
  if (err.code) acc.codes.push(String(err.code));
  if (err.name) acc.names.push(String(err.name));
  const st = Number(err.status || err.statusCode);
  if (Number.isFinite(st) && st >= 100 && st < 600) acc.statuses.push(st);
  if (err.cause) collectErrorInfo(err.cause, acc, depth + 1);
  if (Array.isArray(err.errors)) for (const e of err.errors) collectErrorInfo(e, acc, depth + 1);
  return acc;
}

// ---------------- 分类 ----------------

const NETWORK_CATEGORIES = new Set(['dns', 'timeout', 'refused', 'reset', 'unreachable', 'tls', 'proxy', 'unknown']);

function classifyNetwork(text, codeList, nameList) {
  const codes = new Set((codeList || []).map((c) => String(c).toUpperCase()));
  const has = (...list) => list.some((c) => codes.has(c));
  const names = (nameList || []).join(' ');
  const all = String(text || '');

  if (has('ERR_PROXY_CONNECTION_FAILED', 'ERR_PROXY_AUTH') || /ERR_PROXY|proxy[^\n]{0,40}(refused|failed|unreachable)|tunnel connection failed/i.test(all)) return 'proxy';
  if (has('ENOTFOUND', 'EAI_AGAIN', 'ENODATA', 'ESERVFAIL') || /getaddrinfo\s+ENOTFOUND|\bENOTFOUND\b|\bEAI_AGAIN\b/i.test(all)) return 'dns';
  if (has('CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_TLS_HANDSHAKE_TIMEOUT')
    || /certificate|SSLHandshake|PKIX|self[- ]signed|ERR_TLS_|ERR_SSL_/i.test(all)) return 'tls';
  if (has('ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ERR_SOCKET_CONNECTION_TIMEOUT')
    || /\bAbortError\b|\bTimeoutError\b|timed? ?out|operation was aborted/i.test(`${names}\n${all}`)) return 'timeout';
  if (has('ECONNREFUSED')) return 'refused';
  if (has('ECONNRESET', 'EPIPE', 'ECONNABORTED', 'UND_ERR_SOCKET', 'ERR_STREAM_PREMATURE_CLOSE')
    || /socket hang up|other side closed|connection reset|ECONNRESET/i.test(all)) return 'reset';
  if (has('EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EHOSTDOWN') || /network is unreachable|no route to host/i.test(all)) return 'unreachable';
  return '';
}

function classifyCategory(info, url, extraText) {
  const all = `${url || ''}\n${(info.texts || []).join('\n')}\n${extraText || ''}`;
  // 本地文件写入类错误优先于网络判断
  const codes = new Set((info.codes || []).map((c) => String(c).toUpperCase()));
  if (codes.has('ENOSPC') || /no space left on device|enospc|disk full|not enough space on the disk/i.test(all)) return 'disk';
  if (codes.has('EACCES') || codes.has('EPERM') || codes.has('EROFS') || codes.has('EBUSY')
    || /access is denied|permission denied|being used by another process|read-only file system/i.test(all)) return 'disk';
  if (/校验失败|checksum|hash mismatch|sha1 mismatch|sha256 mismatch|sha512 mismatch|md5 mismatch/i.test(all)) return 'checksum';
  const net = classifyNetwork(all, info.codes, info.names);
  if (net) return net;
  const status = (info.statuses && info.statuses[0])
    || Number((/\bHTTP\s+(\d{3})\b/i.exec(all) || [])[1]) || 0;
  if (status === 404 || status === 410) return 'http-404';
  if (status === 401 || status === 403) return 'http-403';
  if (status === 429) return 'http-429';
  if (status === 408) return 'timeout';
  if (status >= 500 && status < 600) return 'http-5xx';
  if (status >= 400) return 'http-other';
  return 'unknown';
}

function statusOf(info, extraText) {
  if (info && info.statuses && info.statuses.length) return info.statuses[0];
  const m = /\bHTTP\s+(\d{3})\b/i.exec(String((info && info.texts || []).join('\n') + '\n' + (extraText || '')));
  return m ? Number(m[1]) : 0;
}

// ---------------- 文案 ----------------

const SHORT = {
  dns: '域名解析失败',
  timeout: '网络连接超时',
  refused: '连接被服务器拒绝',
  reset: '连接被中断',
  unreachable: '网络不可达',
  tls: 'HTTPS 证书校验失败',
  proxy: '代理连接失败',
  'http-404': '文件不存在（HTTP 404）',
  'http-403': '访问被拒绝',
  'http-429': '请求过于频繁（HTTP 429）',
  'http-5xx': '服务器暂时出错',
  'http-other': '服务器返回异常',
  checksum: '文件校验失败',
  disk: '文件写入失败',
  unknown: '网络请求失败',
  'java-version': 'Java 版本过低',
  'java-missing': '找不到可用的 Java',
  'java-oom': '安装器内存不足',
  'installer-corrupt': '安装器文件损坏或不完整',
  'file-locked': '文件被占用或没有写入权限',
};

function shortOf(category, status) {
  if (category === 'http-5xx') return `服务器暂时出错（HTTP ${status || '5xx'}）`;
  return SHORT[category] || '操作失败';
}

function describeCategory(category, { service, host, status, timeoutSec }) {
  const at = host ? `（${host}）` : '';
  switch (category) {
    case 'dns':
      return {
        reason: `无法解析 ${service} 的下载地址${at}，通常是网络未连接、DNS 异常，或当前网络无法访问这个域名。`,
        tips: ['检查网络连接是否正常', '尝试更换 DNS，或开启 / 更换加速器后重试'],
      };
    case 'timeout':
      return {
        reason: `连接 ${service} 服务器${at}超时${timeoutSec ? `（超过 ${timeoutSec} 秒没有响应）` : ''}，常见于网络不稳定、服务器拥堵，或代理 / 加速器没有生效。`,
        tips: ['检查网络后重试', '如果使用了代理或加速器，确认它工作正常'],
      };
    case 'refused':
      return {
        reason: `${service} 服务器${at}拒绝了连接，可能是服务暂时维护、端口被拦截，或代理设置不正确。`,
        tips: ['稍后重试', '检查代理 / 防火墙设置'],
      };
    case 'reset':
      return {
        reason: `与 ${service} 服务器${at}的连接在传输过程中被中断，常见于网络抖动、代理不稳定，或服务器主动断开。`,
        tips: ['检查网络后重试', '关闭或更换代理 / 加速器后再试'],
      };
    case 'unreachable':
      return {
        reason: `当前网络无法到达 ${service} 服务器${at}，可能是没有联网、路由异常或防火墙拦截。`,
        tips: ['检查网络连接是否正常', '检查防火墙 / 代理设置后重试'],
      };
    case 'tls':
      return {
        reason: `与 ${service} 服务器${at}建立 HTTPS 安全连接时证书校验失败，常见于系统时间不正确、代理 / 抓包工具拦截，或网络被劫持。`,
        tips: ['检查系统日期和时间是否正确', '关闭抓包 / 广告拦截类代理软件后重试'],
      };
    case 'proxy':
      return {
        reason: `通过代理访问 ${service} 服务器${at}失败，代理软件可能没有启动或端口配置不正确。`,
        tips: ['确认代理软件正在运行', '检查系统代理设置后重试'],
      };
    case 'http-404':
      return {
        reason: `${service} 服务器${at}上没有找到需要下载的文件（404），可能是该版本还没同步到镜像、文件已被移除，或下载源不完整。`,
        tips: ['换一个版本或稍后重试'],
      };
    case 'http-403':
      return {
        reason: `${service} 服务器拒绝了对该文件的访问${status ? `（HTTP ${status}）` : ''}，可能是下载源限流、防盗链，或需要更新启动器。`,
        tips: ['稍后重试，或切换下载源'],
      };
    case 'http-429':
      return {
        reason: `${service} 服务器认为请求过于频繁，暂时限制了访问（HTTP 429）。`,
        tips: ['稍等一两分钟后再试', '在「设置 → 下载」切换下载源'],
      };
    case 'http-5xx':
      return {
        reason: `${service} 服务器暂时不可用（HTTP ${status || '5xx'}），通常是官方或镜像临时故障，不是你的网络问题。`,
        tips: ['稍后重试', '如果一直失败，可以切换下载源'],
      };
    case 'http-other':
      return {
        reason: `${service} 服务器${at}返回了异常状态${status ? `（HTTP ${status}）` : ''}，请求没有成功完成。`,
        tips: ['稍后重试或切换下载源'],
      };
    case 'checksum':
      return {
        reason: '下载完成的文件与官方校验值不一致，可能是下载过程中数据损坏、镜像文件未同步，或网络传输被篡改。',
        tips: ['重新下载（启动器会自动清理损坏文件）', '在「设置 → 下载」切换下载源'],
      };
    case 'disk':
      return {
        reason: '保存文件时写入失败，可能是磁盘空间不足、没有写入权限，或文件正被其他程序占用。',
        tips: ['检查磁盘剩余空间与目录权限', '关闭占用该文件的程序（如正在运行的游戏）后重试'],
      };
    default:
      return {
        reason: `请求 ${service}${at}时出错，可能是网络不稳定或服务端临时异常。`,
        tips: ['检查网络后重试', '如果持续失败，可切换下载源'],
      };
  }
}

function serviceTips(category, service, host) {
  const tips = [];
  const mirror = /bmclapi|bangbang93/i.test(host || '');
  const official = !mirror && /mojang\.com|minecraft\.net|minefabric|fabricmc|quiltmc|neoforged\.net|minecraftforge\.net|adoptium|azul|github/i.test(host || '');
  const network = NETWORK_CATEGORIES.has(category) || category === 'checksum';
  if (service === 'NeoForge') {
    if (category === 'http-404') tips.push('NeoForge 镜像可能还没同步该文件，换一个 NeoForge 版本或稍后再试');
    else if (network || category === 'http-5xx') tips.push('NeoForge 的版本列表与安装器来自 BMCLAPI 镜像，可稍后重试或在「设置 → 下载」切换下载源');
  } else if (mirror && network) {
    tips.push('在「设置 → 下载」切换下载源（如官方源 / 智能多源）后重试');
  } else if (official && network) {
    tips.push('在「设置 → 下载」把下载源改为 BMCLAPI 镜像或智能多源后重试');
  }
  return tips;
}

function dedupeCap(list, cap = 3) {
  const out = [];
  for (const s of list || []) {
    const t = String(s || '').trim();
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= cap) break;
  }
  return out;
}

function buildAnalysis({ title, category, service, host, status, timeoutSec, reasonPrefix, extraTips, ctx, technical }) {
  const base = describeCategory(category, { service, host, status, timeoutSec });
  const suggestions = dedupeCap([
    ...(base.tips || []).slice(0, 2),
    ...(extraTips || []),
    ...(ctx && ctx.suggestions ? ctx.suggestions : []),
    ...serviceTips(category, service, host),
    ...(base.tips || []).slice(2),
  ], 3);
  const analysis = {
    title,
    category,
    service,
    host: host || '',
    status: status || null,
    reason: `${reasonPrefix || ''}${base.reason}`,
    suggestions,
    technical: technical || '',
  };
  analysis.message = formatAnalysis(analysis);
  return analysis;
}

function formatAnalysis(a) {
  const lines = [];
  if (a.title) lines.push(a.title);
  if (a.reason) lines.push(a.reason);
  if (a.suggestions && a.suggestions.length) {
    lines.push(`建议：${a.suggestions.map((s) => String(s).replace(/[。；;，,.\s]+$/, '')).join('；')}。`);
  }
  if (a.logFile) lines.push(`完整日志已保存到：${a.logFile}`);
  return lines.join('\n');
}

// ---------------- 网络请求 / 下载失败 ----------------

/**
 * @param {object} opts
 * @param {'request'|'download'} opts.kind
 * @param {string} opts.url 原始请求地址
 * @param {any} opts.err 最后一次失败的错误（可带 cause）
 * @param {number} [opts.timeout] 毫秒
 * @param {string[]} [opts.candidates] 实际尝试过的候选地址（含镜像）
 * @param {number} [opts.attempts] 每个地址重试次数
 * @param {object} [opts.ctx] { action: '下载安装器', label: 'NeoForge', service, suggestions: [] }
 */
function explainHttpFailure(opts = {}) {
  const kind = opts.kind === 'download' ? 'download' : 'request';
  const url = String(opts.url || '');
  const candidates = Array.isArray(opts.candidates) ? opts.candidates.filter(Boolean) : [];
  const ctx = opts.ctx || opts.errorContext || {};
  const info = collectErrorInfo(opts.err, null, 0);
  const extra = `${(opts.extraTexts || []).join('\n')}\n${candidates.join('\n')}`;
  const combined = `${url}\n${info.texts.join('\n')}\n${extra}`;
  const host = hostOf(url) || hostOf(combined);
  const service = ctx.service || serviceFromText(`${url} ${(ctx.label || '')}`) || ctx.label || host || '下载服务器';
  const category = classifyCategory(info, url, extra);
  const status = statusOf(info, extra);
  const action = ctx.action || (kind === 'download' ? '下载' : '请求');
  const timeoutSec = opts.timeout ? Math.max(1, Math.round(Number(opts.timeout) / 1000)) : 0;
  const title = `${service} ${action}失败：${shortOf(category, status)}`;

  const extraTips = [];
  if (candidates.length > 1 && (NETWORK_CATEGORIES.has(category) || String(category).startsWith('http-'))) {
    extraTips.push(`已自动尝试 ${candidates.length} 个下载源（含镜像回退）均未成功`);
  }

  const technical = [
    `[erroranalyze] kind=${kind} category=${category} service=${service} host=${host} status=${status || ''} codes=${info.codes.join(',')} names=${info.names.join(',')}`,
    `url=${url}`,
    ...candidates.filter((c) => c !== url).map((c) => `candidate=${c}`),
    ...info.texts,
  ].join('\n');

  return {
    kind,
    ...buildAnalysis({
      title, category, service, host, status,
      timeoutSec: category === 'timeout' ? timeoutSec : 0,
      reasonPrefix: '',
      extraTips,
      ctx,
      technical,
    }),
  };
}

// ---------------- 返回内容异常（不是有效 JSON / HTML 错误页） ----------------

function explainBadResponse(opts = {}) {
  const url = String(opts.url || '');
  const host = hostOf(url);
  const ctx = opts.ctx || {};
  const service = ctx.service || serviceFromText(`${url} ${ctx.label || ''}`) || ctx.label || host || '下载服务器';
  const title = `${service} ${ctx.action || '请求'}失败：返回的数据无法解析`;
  const preview = clipLine(String(opts.preview || '').replace(/\s+/g, ' '), 80);
  const reason = `${service} 服务器${host ? `（${host}）` : ''}返回的内容不是有效的 JSON，可能是镜像临时出错、被网络拦截或返回了网页而不是数据。${preview ? `（返回内容开头：${preview}）` : ''}`;
  const suggestions = dedupeCap([...(ctx.suggestions || []), '稍后重试', '在「设置 → 下载」切换下载源后重试'], 3);
  const a = {
    category: 'bad-response',
    service,
    host: host || '',
    status: opts.status || null,
    title,
    reason,
    suggestions,
    technical: preview,
  };
  a.message = formatAnalysis(a);
  return a;
}

// ---------------- 安装器日志 ----------------

function clipLine(s, max = 200) {
  const t = String(s || '').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function pickEvidenceLines(log, patterns, maxCount = 3) {
  const out = [];
  const lines = String(log || '').split(/\r?\n/);
  for (const line of lines) {
    const s = line.trim();
    if (!s || /^at\s+[\w.$/]+\(/.test(s) || /^\.\.\.\s+\d+\s+more$/.test(s) || /^\^+$/.test(s)) continue;
    if (patterns.some((re) => re.test(s))) {
      const c = clipLine(s, 180);
      if (!out.includes(c)) out.push(c);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

function extractUrlHost(text) {
  const m = /https?:\/\/[^\s"'<>]+/i.exec(String(text || ''));
  return m ? m[0].replace(/[)\]},.;'"`]+$/, '') : '';
}

const INSTALLER_RULES = [
  {
    id: 'java-version',
    re: /UnsupportedClassVersionError|has been compiled by a more recent version of the Java Runtime|Unsupported major\.minor version/i,
    category: 'java-version',
    tips: ['在「设置 → Java 运行时」下载或指定更新的 Java 后重试'],
  },
  {
    id: 'java-oom',
    re: /OutOfMemoryError|Java heap space|GC overhead limit exceeded/i,
    category: 'java-oom',
    tips: ['关闭其他占用内存的程序后重试', '在「设置 → Java 运行时」换用 64 位 Java 后重试'],
  },
  {
    id: 'disk',
    re: /No space left on device|not enough space on the disk|There is not enough space/i,
    category: 'disk',
    tips: ['清理磁盘空间后重试'],
  },
  {
    id: 'file-locked',
    re: /AccessDeniedException|Access is denied|Permission denied|being used by another process|The process cannot access the file|Read-only file system/i,
    category: 'file-locked',
    tips: ['关闭正在占用游戏目录的程序（如已打开的游戏或资源管理器预览）后重试', '确认游戏目录有写入权限'],
  },
  {
    id: 'installer-corrupt',
    re: /Invalid or corrupt jarfile|Unable to access jarfile|zip END header not found|invalid CEN header|error in opening zip file/i,
    category: 'installer-corrupt',
    tips: ['删除安装器缓存后重试', '在「设置 → 下载」切换下载源后重试'],
  },
  {
    id: 'checksum',
    re: /Hash mismatch|hash mismatch|Failed to verify|Invalid checksum|checksum.*(?:fail|mismatch)|SHA-?1?.*mismatch/i,
    category: 'checksum',
    tips: ['重新安装一次（安装器会重新下载校验失败的文件）'],
  },
  {
    id: 'http',
    re: /Server returned HTTP response code:\s*(\d{3})\s+for URL:\s*(\S+)/i,
    category: 'http',
  },
  {
    id: 'dns',
    re: /UnknownHostException[:\s]+[^\s:]+|getaddrinfo\s+ENOTFOUND\s+[^\s:]+/i,
    category: 'dns',
  },
  {
    id: 'tls',
    re: /SSLHandshakeException|PKIX path building failed|unable to find valid certification path|CertificateException|SSLException|certificate_unknown/i,
    category: 'tls',
  },
  {
    id: 'timeout',
    re: /SocketTimeoutException|Connect timed out|Read timed out|connect timed out|request timed out|Connection timed out|timed out waiting/i,
    category: 'timeout',
  },
  {
    id: 'refused',
    re: /ConnectException|Connection refused/i,
    category: 'refused',
  },
  {
    id: 'reset',
    re: /Connection reset|reset by peer|Unexpected end of (?:file|stream)|Broken pipe|Premature EOF/i,
    category: 'reset',
  },
  {
    id: 'unreachable',
    re: /Network is unreachable|No route to host|java\.net\.NoRouteToHostException/i,
    category: 'unreachable',
  },
  {
    id: 'download-generic',
    re: /(?:Failed|Unable|Could not|Cannot|Error)\s+(?:to\s+)?(?:download|fetch|retrieve|resolve)\b|Download(?:ing)?\s+[^\r\n]{0,120}\bfailed|download failed/i,
    category: 'unknown',
  },
];

const EVIDENCE_PATTERNS = [
  /UnknownHostException|ConnectException|SocketTimeoutException|SSLHandshakeException|PKIX/i,
  /Server returned HTTP response code/i,
  /Failed to download|Could not download|Unable to download|Error downloading|download failed|Failed to fetch/i,
  /UnsupportedClassVersionError|Unsupported major\.minor/i,
  /OutOfMemoryError|Java heap space/i,
  /AccessDeniedException|Access is denied|being used by another process/i,
  /Invalid or corrupt jarfile|Unable to access jarfile/i,
  /Hash mismatch|checksum|Failed to verify/i,
  /^\s*(?:Error|Exception|Caused by|FATAL|FAILURE)[:\s]/i,
];

function analyzeInstallerLog(log, ctx = {}) {
  const label = loaderDisplay(ctx.label);
  const exitCode = ctx.exitCode == null ? null : Number(ctx.exitCode);
  const text = String(log || '');
  const evidence = pickEvidenceLines(text, EVIDENCE_PATTERNS, 3);
  const firstEvidence = evidence[0] || '';

  let matched = null;
  let match = null;
  for (const rule of INSTALLER_RULES) {
    const m = rule.re.exec(text);
    if (m) { matched = rule; match = m; break; }
  }

  // 没有任何已知特征：归为安装器一般性失败（保留超时场景）
  if (!matched) {
    if (ctx.timedOut) {
      return {
        category: 'timeout',
        service: label,
        host: '',
        exitCode,
        title: `${label} 安装器运行超时（超过 10 分钟）`,
        reason: '安装器长时间没有结束，通常是卡在下载依赖库或等待网络响应上。',
        suggestions: ['检查网络连接后重试', '如果一直卡住，可在「设置 → 下载」切换下载源后重试'],
        evidence,
        technical: text,
        message: formatAnalysis({
          title: `${label} 安装器运行超时（超过 10 分钟）`,
          reason: '安装器长时间没有结束，通常是卡在下载依赖库或等待网络响应上。',
          suggestions: ['检查网络连接后重试', '如果一直卡住，可在「设置 → 下载」切换下载源后重试'],
        }),
      };
    }
    const hint = firstEvidence ? `日志中最后的关键信息：${firstEvidence}` : '';
    const title = `${label} 安装器运行失败${exitCode != null ? `（退出码 ${exitCode}）` : ''}`;
    const reason = `安装器没有正常完成，日志里没有匹配到典型的网络或环境问题。${hint ? ` ${hint}` : ''}`;
    const suggestions = ['重试一次安装', '如果仍然失败，请把完整日志反馈给开发者'];
    const base = { title, reason, suggestions: dedupeCap(suggestions, 2), category: 'installer-failed', service: label, host: '', exitCode, evidence, technical: text };
    base.message = formatAnalysis(base);
    return base;
  }

  // 归类：http 规则按状态码细分
  let category = matched.category;
  let status = 0;
  let host = '';
  let url = '';
  if (matched.id === 'http') {
    status = Number(match[1]) || 0;
    url = match[2] || '';
    host = hostOf(url);
    if (status === 404 || status === 410) category = 'http-404';
    else if (status === 401 || status === 403) category = 'http-403';
    else if (status === 429) category = 'http-429';
    else if (status === 408) category = 'timeout';
    else if (status >= 500 && status < 600) category = 'http-5xx';
    else category = 'http-other';
  } else {
    const dnsM = /UnknownHostException[:\s]+([A-Za-z0-9._-]+)|getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)\s+([A-Za-z0-9._-]+)/i.exec(text);
    const urlInLine = extractUrlHost(match[0]) || extractUrlHost(text);
    host = hostOf(urlInLine) || (dnsM ? (dnsM[1] || dnsM[2] || '') : '');
    host = String(host || '').toLowerCase();
  }
  const service = serviceFromText(`${host} ${label}`) || label;

  // 标题与原因
  const httpLike = String(category).startsWith('http-');
  const isNetwork = NETWORK_CATEGORIES.has(category) || httpLike || category === 'checksum';
  let title = `${label} 安装器运行失败：${shortOf(category, status)}`;
  let reasonPrefix = '';
  if (matched.category === 'java-version') {
    title = `${label} 安装失败：Java 版本过低`;
    reasonPrefix = '安装器需要更高版本的 Java 才能运行，但启动器当前选用的 Java 太旧。';
  } else if (matched.category === 'java-oom') {
    title = `${label} 安装失败：安装器内存不足`;
    reasonPrefix = '安装器运行时 Java 内存不足（OutOfMemoryError），通常是同时开了太多程序或 Java 位数不匹配。';
  } else if (matched.category === 'file-locked') {
    title = `${label} 安装失败：文件被占用或没有写入权限`;
    reasonPrefix = '安装器写入游戏文件时被拒绝，通常是有程序正在占用这些文件，或目录权限不足。';
  } else if (matched.category === 'installer-corrupt') {
    title = `${label} 安装失败：安装器文件损坏或不完整`;
    reasonPrefix = '下载到的安装器 jar 不完整（或缓存文件损坏），导致 Java 无法打开它。';
  } else if (isNetwork) {
    title = `${label} 安装器运行失败：下载依赖时${shortOf(category, status)}`;
    reasonPrefix = '安装器在下载依赖库时网络出错：';
  }

  let suggestions;
  let reason;
  if (isNetwork) {
    const base = describeCategory(category, { service, host, status, timeoutSec: 0 });
    suggestions = dedupeCap([
      ...(matched.tips || []),
      ...base.tips.slice(0, 2),
      ...serviceTips(category, service, host),
      ...(ctx.suggestions || []),
      ...base.tips.slice(2),
    ], 3);
    reason = `${reasonPrefix}${base.reason}`;
  } else {
    suggestions = dedupeCap([...(matched.tips || []), ...(ctx.suggestions || [])], 2);
    reason = reasonPrefix;
  }
  const analysis = {
    category,
    service,
    host,
    status: status || null,
    exitCode,
    title,
    reason,
    suggestions,
    evidence,
    technical: text,
  };
  analysis.message = formatAnalysis(analysis);
  return analysis;
}

// ---------------- 日志落盘 ----------------

function pruneOldLogs(dir, prefix, keep = 12) {
  try {
    const files = fs.readdirSync(dir).filter((n) => n.startsWith(prefix) && n.endsWith('.log'));
    if (files.length <= keep) return;
    const withTime = files.map((n) => {
      try { return { n, t: fs.statSync(path.join(dir, n)).mtimeMs }; } catch { return { n, t: 0 }; }
    }).sort((a, b) => b.t - a.t);
    for (const f of withTime.slice(keep)) {
      try { fs.unlinkSync(path.join(dir, f.n)); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function saveInstallerLog(log, ctx = {}) {
  try {
    const P = require('./paths');
    const dir = P.ensureDir(P.logsDir());
    const label = loaderDisplay(ctx.label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'installer';
    const d = new Date();
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const file = path.join(dir, `install-${label}-${stamp}.log`);
    const header = [
      `[${d.toISOString()}] ${loaderDisplay(ctx.label)} 安装器日志`,
      ctx.gameVersion ? `gameVersion=${ctx.gameVersion}` : '',
      ctx.exitCode != null ? `exitCode=${ctx.exitCode}` : '',
      ctx.timedOut ? 'timedOut=true' : '',
      '',
    ].filter((x) => x !== '').join('\n');
    fs.writeFileSync(file, `${header}\n${String(log || '')}`, 'utf8');
    pruneOldLogs(dir, `install-${label}-`, 12);
    return file;
  } catch { return ''; }
}

// ---------------- 启动安装器失败（spawn 层） ----------------

function explainSpawnError(err, ctx = {}) {
  const label = loaderDisplay(ctx.label);
  const code = String((err && err.code) || '').toUpperCase();
  const msg = String((err && err.message) || err || '');
  let title = `${label} 安装器无法启动`;
  let reason = '启动 Java 安装器进程失败。';
  const suggestions = ['在「设置 → Java 运行时」重新检测 Java 后重试'];
  if (code === 'ENOENT') {
    title = `${label} 安装器无法启动：找不到 Java`;
    reason = '启动器没有找到可用的 Java 程序，虚拟机可能未安装或路径已失效。';
    suggestions.unshift('在「设置 → Java 运行时」下载或指定 Java 后重试');
  } else if (code === 'EACCES' || code === 'EPERM') {
    reason = '没有权限执行 Java 程序，可能被安全软件拦截。';
    suggestions.unshift('检查安全软件是否拦截了 Java，或以管理员身份运行启动器后重试');
  }
  const analysis = {
    category: 'spawn', service: label, host: '', title, reason,
    suggestions: dedupeCap(suggestions, 2), evidence: msg ? [clipLine(msg, 180)] : [], technical: msg,
  };
  analysis.message = formatAnalysis(analysis);
  return analysis;
}

module.exports = {
  explainHttpFailure,
  explainBadResponse,
  analyzeInstallerLog,
  explainSpawnError,
  formatAnalysis,
  saveInstallerLog,
  serviceFromText,
  hostOf,
  loaderDisplay,
  collectErrorInfo,
  classifyCategory,
  pickEvidenceLines,
};
