'use strict';

const { app } = require('electron');
const path = require('path');
const fs = require('fs');

/**
 * 所有运行时路径集中在这里。
 * 数据目录默认 <系统用户数据目录>/.spruce：
 *   Windows：%APPDATA%\.spruce
 *   macOS：~/Library/Application Support/.spruce
 *   Linux：~/.config/.spruce
 * （可在设置里改游戏目录，但配置/账号始终在数据目录）
 */
function appData() {
  return app.getPath('appData');
}

/**
 * 便携模式：外层自解压器或测试脚本通过 SPRUCE_PORTABLE_DIR 指定数据目录。
 * Windows 直接便携模式：EXE 与 resources/app 同目录时数据放在 EXE 同目录的 .spruce 下；
 * macOS / Linux 打包版数据固定写入系统用户数据目录（应用包内部是只读的）。
 */
function portableBase() {
  if (process.env.SPRUCE_PORTABLE_DIR) return process.env.SPRUCE_PORTABLE_DIR;
  if (process.platform !== 'win32') return '';
  try {
    const exe = app.getPath('exe');
    const dir = path.dirname(exe);
    if (path.basename(exe).toLowerCase() !== 'electron.exe' &&
        fs.existsSync(path.join(dir, 'resources', 'app', 'package.json'))) {
      // 安装版（安装向导会在安装目录放 installed.flag）：数据放到 %APPDATA%\.spruce，
      // 避免写入 Program Files 等只读目录
      if (fs.existsSync(path.join(dir, 'installed.flag'))) return '';
      return dir;
    }
  } catch { /* ignore */ }
  return '';
}

function dataRoot() {
  const base = portableBase();
  if (base) return path.join(base, '.spruce');
  return path.join(appData(), '.spruce');
}

function configDir() {
  return path.join(dataRoot(), 'launcher');
}

function configFile() {
  return path.join(configDir(), 'config.json');
}

function accountsFile() {
  return path.join(configDir(), 'accounts.json');
}

function cacheDir() {
  return path.join(dataRoot(), 'cache');
}

function themesDir() {
  return path.join(dataRoot(), 'themes');
}

function logsDir() {
  return path.join(dataRoot(), 'logs');
}

function musicDir() {
  return path.join(dataRoot(), 'music');
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

function ensureBaseDirs() {
  [dataRoot(), configDir(), cacheDir(), musicDir(), logsDir(), path.join(dataRoot(), 'java')].forEach(ensureDir);
}

function defaultGameDir() {
  return dataRoot();
}

function gameDir() {
  return path.join(dataRoot(), 'game');
}

function versionsDir(root) {
  return path.join(root || gameDir(), 'versions');
}

function librariesDir(root) {
  return path.join(root || gameDir(), 'libraries');
}

function assetsDir(root) {
  return path.join(root || gameDir(), 'assets');
}

// 版本隔离生效时的运行时游戏目录；未开启隔离则返回根目录
function versionGameDir(cfg, versionId) {
  const c = cfg || {};
  if (c.versionIsolation && versionId) return path.join(c.gameDir, 'versions', versionId);
  return c.gameDir;
}

function modsDir(root) {
  return path.join(root || gameDir(), 'mods');
}

function nativesDir(root, versionId) {
  return path.join(versionsDir(root), versionId, 'natives');
}

function versionDir(root, versionId) {
  return path.join(versionsDir(root), versionId);
}

module.exports = {
  appData, dataRoot, portableBase, configDir, configFile, accountsFile, cacheDir, musicDir, logsDir,
  ensureDir, ensureBaseDirs, defaultGameDir, gameDir, themesDir,
  versionsDir, librariesDir, assetsDir, modsDir, nativesDir, versionDir, versionGameDir,
};
