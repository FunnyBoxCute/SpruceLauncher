'use strict';

/**
 * 游戏崩溃 / 异常退出本地报错分析器（纯规则匹配，离线可用，不上传任何日志）。
 *
 * 输入：启动日志文本、最新 crash-reports/*.txt、hs_err_pid*.log（可选）、退出码、实例 mods 目录文件列表。
 * 输出：结构化分析结果（类别、结论标题、原因简述、关键报错摘要、涉及模组、一键处理动作）。
 */

const fs = require('fs');
const path = require('path');

function tailLines(text, maxLines = 20000) {
  const lines = String(text || '').split(/\r?\n/);
  return lines.length > maxLines ? lines.slice(-maxLines) : lines;
}

function pickEvidence(lines, patterns, maxCount = 4) {
  const out = [];
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    if (patterns.some((re) => re.test(s))) {
      const clean = s.length > 200 ? `${s.slice(0, 200)}…` : s;
      if (!out.includes(clean)) out.push(clean);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

function readNewestMatching(dir, filter, maxAgeMs = 20 * 60 * 1000) {
  try {
    if (!dir || !fs.existsSync(dir)) return null;
    const now = Date.now();
    let best = null;
    for (const name of fs.readdirSync(dir)) {
      if (!filter.test(name)) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || (maxAgeMs && now - st.mtimeMs > maxAgeMs)) continue;
        if (!best || st.mtimeMs > best.mtimeMs) best = { path: full, mtimeMs: st.mtimeMs, size: st.size };
      } catch { /* ignore */ }
    }
    return best;
  } catch { return null; }
}

function readFileCapped(file, maxBytes = 3 * 1024 * 1024) {
  try {
    if (!file || !fs.existsSync(file)) return '';
    const size = fs.statSync(file).size;
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      return buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

function majorFromClassVersion(v) {
  const map = { 45: 1, 46: 1, 47: 1, 48: 1, 49: 1, 50: 1, 51: 1, 52: 8, 53: 9, 54: 10, 55: 11, 56: 12, 57: 13, 58: 14, 59: 15, 60: 16, 61: 17, 62: 18, 63: 19, 64: 20, 65: 21, 66: 22, 67: 23, 68: 24, 69: 25 };
  return map[v] || (v > 69 ? v - 44 : null);
}

/** 从本地 mods 目录文件名中模糊匹配 modid / 包名片段 */
function matchModFiles(modIds, modFiles) {
  const found = [];
  const seen = new Set();
  for (const id of modIds || []) {
    const clean = String(id || '').toLowerCase().replace(/^mod\s*/i, '').trim();
    if (clean.length < 3 || ['minecraft', 'fabricloader', 'fabric-loader', 'forge', 'neoforge', 'mixin', 'java'].includes(clean)) continue;
    for (const f of modFiles || []) {
      const fname = String(f.name || '').toLowerCase();
      if (!fname.endsWith('.jar') && !fname.endsWith('.jar.disabled')) continue;
      const base = fname.replace(/\.jar(\.disabled)?$/, '');
      if (base.includes(clean) && !seen.has(f.path)) {
        seen.add(f.path);
        found.push({ id: clean, name: String(f.name).replace(/\.jar\.disabled$/, '').replace(/\.jar$/, ''), file: f.name, path: f.path, disabled: f.name.endsWith('.disabled') });
      }
    }
  }
  return found.slice(0, 12);
}

function analyzeCrash(input = {}) {
  const exitCode = Number(input.exitCode);
  const instanceDir = input.instanceDir || '';
  const modsDir = input.modsDir || (instanceDir ? path.join(instanceDir, 'mods') : '');
  const cfgGameDir = input.gameDir || '';

  let logText = String(input.logText || '');
  if (!logText && input.logFile) logText = readFileCapped(input.logFile);
  const crashReport = input.crashReportPath
    ? { path: input.crashReportPath }
    : (readNewestMatching(path.join(instanceDir, 'crash-reports'), /^crash-.*\.txt$/i, 15 * 60 * 1000)
      || readNewestMatching(path.join(cfgGameDir, 'crash-reports'), /^crash-.*\.txt$/i, 15 * 60 * 1000));
  const crashText = crashReport ? readFileCapped(crashReport.path, 2 * 1024 * 1024) : '';
  const nativeReport = readNewestMatching(instanceDir, /^hs_err_pid\d+\.log$/i, 30 * 60 * 1000);
  const nativeText = nativeReport ? readFileCapped(nativeReport.path, 1024 * 1024) : '';
  const full = `${logText}\n${crashText}\n${nativeText}`;
  const lines = tailLines(full);

  let modFiles = [];
  try {
    if (modsDir && fs.existsSync(modsDir)) {
      modFiles = fs.readdirSync(modsDir).filter((n) => /\.jar(\.disabled)?$/i.test(n)).map((n) => ({ name: n, path: path.join(modsDir, n) }));
    }
  } catch { modFiles = []; }

  const fixes = [];
  const addFix = (id, label, style = 'ghost', extra = {}) => {
    if (!fixes.some((f) => f.id === id)) fixes.push({ id, label, style, ...extra });
  };

  let category = 'unknown';
  let title = '游戏异常退出';
  let reason = exitCode ? `游戏进程以退出码 ${exitCode} 结束，未匹配到已知典型特征，可查看关键报错或导出日志进一步排查。` : '游戏进程意外终止。';
  let modIds = [];
  const evidences = [];
  const extra = {};

  const pushEv = (arr) => { for (const s of arr || []) if (evidences.length < 5 && !evidences.includes(s)) evidences.push(s); };

  // 1. JVM 原生崩溃（显卡驱动 / native lib）优先看 Problematic frame
  const pfMatch = /Problematic frame:\s*\r?\n?\s*#\s*C\s+\[([^\]]+)\]/i.exec(full) || /Problematic frame:.*?\[([^\]]+)\]/i.exec(full);
  const gpuDriverRe = /^(ig\d|ig9icd|ig4icd|atio|atig|nvoglv|nvwgf|amdvlk|vulkan)/i;
  if (/A fatal error has been detected by the Java Runtime Environment|EXCEPTION_ACCESS_VIOLATION|hs_err_pid/i.test(full) || nativeReport) {
    if (pfMatch) {
      const dll = pfMatch[1];
      if (gpuDriverRe.test(dll) || /ig\d+icd/i.test(dll)) {
        category = 'graphics';
        title = '显卡驱动导致原生崩溃';
        reason = `崩溃发生在显卡驱动模块 ${dll} 中，常见于驱动过旧、显卡不兼容光影 / OptiFine，或硬件加速渲染异常。`;
        pushEv(pickEvidence(lines, [/Problematic frame/i, /\[i?g\d.*\.dll\]/i, /\[atio.*\]/i, /\[nv.*\.dll\]/i]));
        extra.driver = dll;
        addFix('open-settings-java', '检查 Java 与显卡环境', 'primary');
        addFix('verify-version', '校验游戏文件');
      } else {
        category = 'native-crash';
        title = 'Java 原生层崩溃（JVM / Native）';
        reason = `JVM 在执行原生代码时崩溃（模块 ${dll}），通常与 Java 运行时版本不匹配或本地库冲突有关。`;
        pushEv(pickEvidence(lines, [/Problematic frame/i, /\[.*\.dll\]/i]));
        addFix('switch-java', '重新检测 / 更换 Java', 'primary');
        addFix('verify-version', '校验游戏文件');
      }
      if (nativeReport) extra.nativeReportPath = nativeReport.path;
    } else {
      category = 'native-crash';
      title = 'Java 原生层崩溃';
      reason = 'JVM 发生致命错误并生成崩溃转储，常见原因是显卡驱动、Java 版本或模组本地库冲突。';
      pushEv(pickEvidence(lines, [/fatal error/i, /Problematic frame/i, /EXCEPTION_/i]));
      addFix('switch-java', '重新检测 / 更换 Java', 'primary');
      if (nativeReport) extra.nativeReportPath = nativeReport.path;
    }
  }

  // 2. 内存溢出
  if (!category && /java\.lang\.OutOfMemoryError|OutOfMemoryError:\s*Java heap space|GC overhead limit exceeded|Requested array size exceeds VM limit/i.test(full)) {
    category = 'memory';
    title = '游戏内存不足';
    reason = 'Java 堆内存耗尽（OutOfMemoryError），通常是分配内存太小、大型整合包 / 光影占用过高或存在内存泄漏模组。';
    pushEv(pickEvidence(lines, [/OutOfMemoryError/i, /GC overhead/i, /Java heap space/i]));
    const curMb = Number(input.memoryMb) || 2048;
    extra.recommendMb = Math.min(16384, Math.max(curMb + 1024, Math.ceil((curMb * 1.5) / 1024) * 1024));
    addFix('increase-memory', `加大内存并重启`, 'primary', { recommendMb: extra.recommendMb });
    addFix('relaunch', '直接重新启动');
  }

  // 3. Java 版本不匹配
  if (!category && /UnsupportedClassVersionError|Unsupported major\.minor version|class file version \d+\.\d+|UnsupportedOperationException.*Java|has been compiled by a more recent version of the Java Runtime/i.test(full)) {
    category = 'java-version';
    title = 'Java 版本不兼容';
    const m = /class file version (\d+)\.0/.exec(full);
    const needMajor = m ? majorFromClassVersion(Number(m[1])) : null;
    reason = needMajor
      ? `模组或游戏类文件需要 Java ${needMajor} 编译级别，而当前运行的 Java 版本过低或过高。`
      : '当前运行的 Java 版本与该游戏版本 / 模组要求不一致。';
    pushEv(pickEvidence(lines, [/UnsupportedClassVersionError/i, /class file version/i, /major\.minor/i, /more recent version/i]));
    addFix('switch-java', '重新检测 / 更换 Java', 'primary');
    extra.needMajor = needMajor;
  }

  // 4. 登录 / 会话认证失败
  if (!category && /Invalid session|Failed to authenticate|Authentication unavailable|Invalid token|MultiplayerSessionFailure|Session validation failed|401 Unauthorized/i.test(full)) {
    category = 'auth';
    title = '登录态失效或账号验证失败';
    reason = 'Minecraft 会话认证未通过，正版账号 token 可能已过期，或外置登录服务器暂时不可用。';
    pushEv(pickEvidence(lines, [/Invalid session/i, /authenticate/i, /Authentication unavailable/i, /token/i, /401/i]));
    addFix('relogin', '重新登录账号', 'primary');
  }

  // 5. 重复模组
  if (!category && /DuplicateModsFoundException|Duplicate mods found|Found a duplicate mod|duplicate mod .* found|Mod .* is already loaded/i.test(full)) {
    category = 'duplicate-mod';
    title = '存在重复的模组文件';
    const dm = /duplicate mod[:\s]+([^\s,]+)/i.exec(full) || /Mod ([\w.-]+) is already loaded/i.exec(full);
    if (dm) modIds.push(dm[1]);
    reason = 'mods 文件夹中同时存在同一模组的多个版本或重复文件（例如 .jar 与副本 .jar），请删除多余的一份。';
    pushEv(pickEvidence(lines, [/Duplicate/i, /already loaded/i]));
    const matched = matchModFiles(modIds, modFiles);
    extra.mods = matched;
    addFix('open-mods-folder', '打开 mods 文件夹处理', 'primary');
  }

  // 6. Fabric / Quilt 模组解析与前置缺失
  if (!category && /Incompatible mod set|IncompatibleModsException|Mod resolution failed|ModLoadingException|requires version .* of |Missing or unsupported mandatory dependencies|Dependencies not satisfied/i.test(full)) {
    category = 'mod-missing';
    title = '模组不兼容或缺少前置';
    reason = '部分模组要求的 Minecraft / 加载器 / 前置模组版本不满足，或存在互相冲突的模组版本。';
    pushEv(pickEvidence(lines, [/Incompatible mod set/i, /requires version/i, /depends on/i, /Mod resolution failed/i, /missing|unsupported/i], 5));
    // 提取涉及的 mod id（Fabric formatted message 中的 'modid' 或 (modid)）
    const re = /(?:Mod|'|")([a-zA-Z0-9_-]{3,40})(?:'|")\s*(?:\(([^)]+)\)|requires|depends|conflicts)/gi;
    let mm;
    while ((mm = re.exec(full)) && modIds.length < 20) modIds.push(mm[2] || mm[1]);
    const re2 = /\(([a-z][a-z0-9_-]{2,35})\)\s+(?:requires|depends on|is incompatible)/gi;
    while ((mm = re2.exec(full)) && modIds.length < 20) modIds.push(mm[1]);
    const matched = matchModFiles(modIds, modFiles);
    extra.mods = matched;
    addFix('open-mods-folder', '打开 mods 文件夹检查', 'primary');
    if (matched.length) addFix('disable-mods', '禁用可疑模组', 'ghost');
    addFix('open-mod-download', '下载 / 更新模组');
  }

  // 7. Mixin 冲突 / 模组代码报错
  if (!category && /org\.spongepowered\.mixin|MixinTransformerError|Mixin apply.*failed|InjectionError|Mixin apply for mod/i.test(full)) {
    category = 'mixin';
    title = '模组冲突（Mixin 注入失败）';
    reason = '某个模组在修改游戏代码（Mixin）时与其他模组或当前游戏版本冲突，需要禁用或升级对应模组。';
    pushEv(pickEvidence(lines, [/Mixin apply.*failed/i, /MixinTransformerError/i, /InjectionError/i, /Caused by:/i], 5));
    const re = /mixins\.([a-z0-9_.-]+)\.json|Mixin apply for mod ([a-z0-9_.-]+) failed|in mixin ([a-z0-9_.-]+)\.mixins/i;
    const m1 = re.exec(full);
    if (m1) modIds.push(m1[1] || m1[2] || m1[3]);
    const rePkg = /([a-z][a-z0-9_]+)\.mixin\.[A-Za-z0-9_.]+\.(?:java|apply)/g;
    let mp;
    while ((mp = rePkg.exec(full)) && modIds.length < 12) modIds.push(mp[1]);
    // 兜底：从 Caused by 栈顶类包名尝试匹配
    const cb = /Caused by: [^\r\n]+\r?\n\s+at ([a-z0-9_.]+)\./i.exec(full);
    if (cb) modIds.push(cb[1].split('.').slice(0, 3).join(' ').replace(/\s+/g, ''));
    extra.mods = matchModFiles(modIds, modFiles);
    if (extra.mods.length) {
      addFix('disable-mods', '禁用可疑模组', 'primary');
      addFix('open-mods-folder', '打开 mods 文件夹');
    } else {
      addFix('open-mods-folder', '打开 mods 文件夹排查', 'primary');
    }
    addFix('relaunch', '重试启动');
  }

  // 8. 通用模组加载失败 / NoSuchMethod / NoClassDefFound
  if (!category && /ModLoadingException|Mod loading has failed|net\.fabricmc\.loader.*Exception|NoSuchMethodError|NoClassDefFoundException|ClassNotFoundException.*mod/i.test(full)) {
    category = 'mod-error';
    title = '模组加载失败';
    reason = '某个模组在加载时发生类或方法缺失错误，常见于模组与游戏版本 / 加载器版本不对应，或缺少前置。';
    pushEv(pickEvidence(lines, [/NoSuchMethodError/i, /NoClassDefFoundError/i, /ClassNotFoundException/i, /ModLoadingException/i, /Caused by:/i], 5));
    const mcls = /Caused by: java\.(?:lang\.)?No(?:SuchMethod|ClassDef)Error:\s+([^\r\n]+)/i.exec(full);
    if (mcls) {
      const seg = mcls[1].split(/[\/$\.]/).filter(Boolean);
      if (seg.length >= 2) modIds.push(seg.slice(0, 3).join(' ').replace(/\s+/g, ''));
    }
    const fmod = /\[([a-z][a-z0-9_-]{2,30})\]/i.exec(full);
    if (fmod) modIds.push(fmod[1]);
    extra.mods = matchModFiles(modIds, modFiles);
    if (extra.mods.length) addFix('disable-mods', '禁用可疑模组', 'primary');
    addFix('open-mods-folder', '打开 mods 文件夹');
    addFix('open-mod-download', '下载匹配版本的模组');
  }

  // 9. OpenGL / 渲染报错（非 native hs_err）
  if (!category && /org\.lwjgl\.LWJGLException|Couldn't set pixel format|Pixel format not accelerated|GLException|OpenGL Error|Failed to create window|GLFW error|WGL:|CreateContext/i.test(full)) {
    category = 'graphics';
    title = '图形渲染 / OpenGL 初始化失败';
    reason = '游戏无法初始化 OpenGL 图形环境，常见于显卡驱动过旧、远程桌面环境限制，或光影 / OptiFine 不兼容。';
    pushEv(pickEvidence(lines, [/OpenGL/i, /LWJGL/i, /GLFW/i, /pixel format/i, /CreateContext/i]));
    addFix('switch-java', '检查 Java 环境', 'primary');
    addFix('open-mods-folder', '移除或检查光影与渲染模组');
  }

  // 10. 存档损坏 / 世界加载失败 / 死锁
  if (!category && /ServerHangWatchdog|A single server tick took|java\.util\.concurrent\.TimeoutException|Failed to load world|Unable to read level|No key .* in MapLike|DataFixer|Exception while updating neighbours/i.test(full)) {
    category = 'world';
    title = '存档加载异常或游戏卡死';
    reason = '游戏在读取世界数据或处理方块更新时出错 / 超时，可能与跨版本打开存档、数据包不兼容或区块卡死有关。';
    pushEv(pickEvidence(lines, [/ServerHangWatchdog/i, /single server tick/i, /DataFixer/i, /MapLike/i, /TimeoutException/i], 5));
    addFix('relaunch', '重新启动游戏', 'primary');
    addFix('open-version-saves', '打开存档目录');
  }

  // 11. 网络 / 端口
  if (!category && /java\.net\.BindException|Address already in use|Connection refused|java\.net\.SocketException|UnknownHostException/i.test(full)) {
    category = 'network';
    title = '网络连接或端口异常';
    reason = '游戏连接服务器 / 局域网端口失败，请检查地址、端口占用、防火墙或网络连接。';
    pushEv(pickEvidence(lines, [/BindException/i, /Connection refused/i, /UnknownHostException/i, /SocketException/i]));
    addFix('relaunch', '重新启动游戏', 'primary');
  }

  // 兜底：通用未分类，提取 Caused by / Exception 行
  if (!category) {
    pushEv(pickEvidence(lines, [/Caused by:/i, /Exception/i, /Error:/i, /FATAL/i], 5));
    if (!evidences.length) pushEv(lines.filter((l) => l.trim()).slice(-5).map((l) => l.trim().slice(0, 200)));
    addFix('open-mods-folder', '打开 mods 文件夹');
    addFix('relaunch', '重新启动游戏', 'primary');
  }

  if (crashReport) addFix('open-crash-report', '打开崩溃报告', 'ghost', { path: crashReport.path });
  addFix('open-logs', '查看完整日志目录');

  const mods = extra.mods || (modIds.length ? matchModFiles(modIds, modFiles) : []);
  const disableTargets = mods.filter((m) => !m.disabled).map((m) => m.file);

  return {
    category,
    title,
    reason,
    exitCode: Number.isFinite(exitCode) ? exitCode : null,
    signal: input.signal || '',
    versionId: input.versionId || '',
    logFile: input.logFile || '',
    crashReportPath: crashReport ? crashReport.path : '',
    nativeReportPath: nativeReport ? nativeReport.path : '',
    evidences: evidences.slice(0, 5),
    mods,
    disableTargets,
    recommendMb: extra.recommendMb || null,
    needMajor: extra.needMajor || null,
    driver: extra.driver || '',
    instanceDir,
    modsDir,
    fixes: fixes.slice(0, 5),
  };
}

module.exports = { analyzeCrash, readNewestMatching, readFileCapped, majorFromClassVersion };
