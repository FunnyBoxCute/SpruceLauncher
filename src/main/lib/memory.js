'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// 统计某个实例的模组数量，用于动态估算内存需求（仅本地轻量读目录，不阻塞启动）
function countMods(gameDir, versionId) {
  if (!gameDir || !versionId) return 0;
  const dirs = [
    path.join(gameDir, 'versions', versionId, 'mods'),
    path.join(gameDir, 'versions', versionId),
  ];
  let max = 0;
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const jars = entries.filter((e) => e.isFile() && /\.jar$/i.test(e.name)).length;
      if (jars > max) max = jars;
    } catch { /* ignore */ }
  }
  return max;
}

const round256 = (mb) => Math.round(mb / 256) * 256;

// 动态内存调优（仿常见启动器的「自动分配」）：
// 每次调用都读取此刻系统真实可用内存，按「当前可用」而非固定总量计算：
// 1) 以当前可用内存的 70% 为基准（给系统与其他程序留 30% 余量）；
// 2) 模组加成：每 32 个模组 +256MB，最多 +2GB；
// 3) 最高不超过当前可用内存的 80%，且不超过物理内存的 50%（>8GB 机型 60%）与 16GB；
// 4) 保底 1GB 并按 256MB 对齐。
// 可用内存多时自动给大、系统吃紧时自动收紧，每次启动都会重新计算。
function tuneMemory(opts = {}) {
  const totalMb = Math.max(1024, Math.round(os.totalmem() / 1048576));
  const freeMb = Math.max(0, Math.round(os.freemem() / 1048576));
  const minMb = 1024;
  const capRatio = totalMb <= 8192 ? 0.5 : 0.6;
  const maxMb = Math.max(minMb, Math.min(16384, Math.floor((totalMb * capRatio) / 256) * 256));
  const mods = countMods(opts.gameDir, opts.versionId);
  const modBonus = Math.min(2048, Math.ceil(mods / 32) * 256);
  let recommended;
  if (freeMb > 0) {
    recommended = Math.min(freeMb * 0.7 + modBonus, freeMb * 0.8);
  } else {
    recommended = totalMb * 0.35 + modBonus;
  }
  recommended = Math.max(minMb, Math.min(maxMb, round256(recommended)));
  return { totalMb, freeMb, minMb, maxMb, recommendedMb: recommended, mods };
}

module.exports = { tuneMemory, countMods };
