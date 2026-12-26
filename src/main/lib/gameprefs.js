const fs = require('fs');
const path = require('path');

// Minecraft 1.11 之前的语言代码使用 zh_CN，之后统一为 zh_cn
function isLegacyLang(versionId) {
  const s = String(versionId || '');
  // 只认独立的 1.x 旧版本号（1.0 ~ 1.10），前面不能是数字或点：
  // 否则 26.1.2 会被误判为「1.2」旧版，写入大写的 zh_CN 导致新版游戏回退英文。
  const m = /(?:^|[^0-9.])1\.(\d+)(?![0-9])/.exec(s);
  if (!m) return false;
  return Number(m[1]) < 11;
}

// 为新下载/首次启动的游戏写入默认选项：中文语言 + 关闭垂直同步。
// 只补齐缺失的键（并规范化中文语言代码的大小写），不覆盖用户已修改的值。
function applyDefaultOptions(gameDir, versionId, options = {}) {
  try {
    if (!gameDir) return false;
    fs.mkdirSync(gameDir, { recursive: true });
    const file = path.join(gameDir, 'options.txt');
    const exists = fs.existsSync(file);
    let lines = exists ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    const legacy = isLegacyLang(versionId);
    const wantLang = legacy ? 'zh_CN' : 'zh_cn';
    let changed = false;

    let langIdx = -1;
    let vsyncIdx = -1;
    lines.forEach((line, i) => {
      if (langIdx < 0 && /^lang:/.test(line)) langIdx = i;
      if (vsyncIdx < 0 && /^enableVsync:/.test(line)) vsyncIdx = i;
    });

    if (langIdx < 0) {
      lines.push('lang:' + wantLang);
      changed = true;
    } else {
      const cur = lines[langIdx].slice(5);
      if (/^zh_(CN|cn)$/.test(cur) && cur !== wantLang) {
        lines[langIdx] = 'lang:' + wantLang;
        changed = true;
      }
    }

    if (vsyncIdx < 0) {
      lines.push('enableVsync:false');
      changed = true;
    } else if (options.force && lines[vsyncIdx] === 'enableVsync:true') {
      // 首次接管旧版本时，把游戏默认开启的垂直同步关闭
      lines[vsyncIdx] = 'enableVsync:false';
      changed = true;
    }

    if (!changed) return false;
    if (!exists) lines = lines.filter((l) => l !== '');
    fs.writeFileSync(file, lines.join('\n').replace(/\n*$/, '\n'), 'utf8');
    return true;
  } catch {
    return false;
  }
}

module.exports = { applyDefaultOptions, isLegacyLang };
