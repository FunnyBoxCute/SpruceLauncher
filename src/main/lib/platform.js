'use strict';

/**
 * 平台差异集中定义（纯函数，不依赖 Electron，可在离线单测中直接调用）。
 * 目前 Windows 与 macOS 为正式支持；Linux 为基础兼容，尚未完整测试。
 */

const path = require('path');

const WIN = 'win32';
const MAC = 'darwin';
const LINUX = 'linux';

function isWindows(platform = process.platform) { return platform === WIN; }
function isMac(platform = process.platform) { return platform === MAC; }
function isLinux(platform = process.platform) { return platform === LINUX; }

// Mojang 版本清单里的系统名
function osName(platform = process.platform) {
  if (isWindows(platform)) return 'windows';
  if (isMac(platform)) return 'osx';
  return 'linux';
}

// Adoptium API / 清华 TUNA 镜像里的系统名
function adoptiumOs(platform = process.platform) {
  if (isWindows(platform)) return 'windows';
  if (isMac(platform)) return 'mac';
  return 'linux';
}

function adoptiumArch(arch = process.arch) {
  return arch === 'arm64' ? 'aarch64' : 'x64';
}

function javaBinName(platform = process.platform) {
  return isWindows(platform) ? 'java.exe' : 'java';
}

// Adoptium 提供的 JRE 归档格式：Windows 是 zip，macOS / Linux 是 tar.gz
function jreArchiveExt(platform = process.platform) {
  return isWindows(platform) ? '.zip' : '.tar.gz';
}

// 非 Windows 平台的 Java 常见安装目录（用于自动检测本机 Java）
function unixJavaRoots(opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const home = opts.home !== undefined ? opts.home : (env.HOME || env.USERPROFILE || '');
  const roots = [];
  if (platform === MAC) {
    roots.push('/Library/Java/JavaVirtualMachines', '/System/Library/Java/JavaVirtualMachines');
    roots.push('/opt/homebrew/opt', '/usr/local/opt');
    if (home) {
      roots.push(
        path.join(home, 'Library/Java/JavaVirtualMachines'),
        path.join(home, '.sdkman/candidates/java'),
        path.join(home, '.jdks'),
      );
    }
  } else {
    roots.push('/usr/lib/jvm', '/usr/java', '/opt/java', '/opt/jdk', '/opt/jdks');
    if (home) {
      roots.push(
        path.join(home, '.sdkman/candidates/java'),
        path.join(home, '.jdks'),
        path.join(home, '.local/share/jdks'),
      );
    }
  }
  return roots;
}

// 非 Windows 平台常见的 java 可执行文件直连路径
function unixJavaBinaries(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform === MAC) return ['/usr/bin/java', '/opt/homebrew/bin/java', '/usr/local/bin/java'];
  return ['/usr/bin/java', '/usr/local/bin/java'];
}

// 陶瓦联机官方发布包命名：terracotta-<版本>-<系统>-<架构>-pkg.tar.gz
function terracottaOsKey(platform = process.platform) {
  if (isWindows(platform)) return 'windows';
  if (isMac(platform)) return 'macos';
  return 'linux';
}

function terracottaArchKey(arch = process.arch) {
  return arch === 'arm64' ? 'arm64' : 'x86_64';
}

function terracottaAssetName(version, platform = process.platform, arch = process.arch) {
  const v = String(version || '').replace(/^v/i, '');
  return `terracotta-${v}-${terracottaOsKey(platform)}-${terracottaArchKey(arch)}-pkg.tar.gz`;
}

function terracottaAssetPattern(platform = process.platform, arch = process.arch) {
  return `-${terracottaOsKey(platform)}-${terracottaArchKey(arch)}-pkg\\.tar\\.gz$`;
}

module.exports = {
  isWindows, isMac, isLinux,
  osName, adoptiumOs, adoptiumArch, javaBinName, jreArchiveExt,
  unixJavaRoots, unixJavaBinaries,
  terracottaOsKey, terracottaArchKey, terracottaAssetName, terracottaAssetPattern,
};
