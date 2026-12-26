'use strict';

/**
 * 纯 Node 实现的 tar / tar.gz 解压（用于 macOS / Linux 的 JRE 归档）。
 * 仅使用内置 zlib / fs / path，不依赖系统 tar 命令，Windows 上也能解压。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function readString(buf, start, len) {
  const slice = buf.subarray(start, start + len);
  let end = slice.indexOf(0);
  if (end < 0) end = slice.length;
  return slice.subarray(0, end).toString('utf8');
}

function readOctal(buf, start, len) {
  const s = readString(buf, start, len).trim();
  if (!s) return 0;
  const n = parseInt(s, 8);
  return Number.isFinite(n) ? n : 0;
}

// 解析 PAX 扩展头中的 path
function parsePaxPath(data) {
  let out = '';
  const text = data.toString('utf8');
  let pos = 0;
  while (pos < text.length) {
    const sp = text.indexOf(' ', pos);
    if (sp < 0) break;
    const len = parseInt(text.slice(pos, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(sp + 1, pos + len).replace(/\n$/, '');
    const eq = record.indexOf('=');
    if (eq > 0) {
      const key = record.slice(0, eq);
      const value = record.slice(eq + 1);
      if (key === 'path') out = value;
      else if (key === 'linkpath') out = out || '';
    }
    pos += len;
  }
  return out;
}

/**
 * 解析未压缩的 tar 数据，返回文件 / 目录 / 符号链接条目。
 * @param {Buffer} tar
 * @returns {{name: string, type: string, mode: number, data: Buffer, linkname: string}[]}
 */
function parseTar(tar) {
  const entries = [];
  let off = 0;
  let nextLongName = '';
  let nextPaxName = '';
  while (off + 512 <= tar.length) {
    const hdr = tar.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const name = readString(hdr, 0, 100);
    const mode = readOctal(hdr, 100, 8);
    const size = readOctal(hdr, 124, 12);
    const type = String.fromCharCode(hdr[156] || 48);
    const linkname = readString(hdr, 157, 100);
    const prefix = readString(hdr, 345, 155);
    const dataStart = off + 512;
    const data = tar.subarray(dataStart, Math.min(tar.length, dataStart + size));
    off = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'L') { // GNU 长文件名
      nextLongName = readString(data, 0, data.length).replace(/\0+$/, '');
      continue;
    }
    if (type === 'x' || type === 'X') { // PAX 扩展头
      const pax = parsePaxPath(data);
      if (pax) nextPaxName = pax;
      continue;
    }
    if (type === 'g') continue; // 全局 PAX 头

    let fullName = prefix ? `${prefix}/${name}` : name;
    if (nextPaxName) fullName = nextPaxName;
    else if (nextLongName) fullName = nextLongName;
    nextLongName = '';
    nextPaxName = '';
    entries.push({ name: fullName, type, mode, data, linkname });
  }
  return entries;
}

function safeJoin(destDir, relName) {
  const base = path.resolve(destDir);
  const target = path.resolve(base, relName.replace(/\\/g, '/').replace(/^\/+/, ''));
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

/**
 * 解压 tar.gz 到目标目录，保留可执行权限（macOS / Linux 的 java 必须有执行位）。
 * @param {Buffer} gzBuffer
 * @param {string} destDir
 * @returns {string[]} 实际写出的文件路径
 */
function extractTarGz(gzBuffer, destDir, opts = {}) {
  const tar = zlib.gunzipSync(gzBuffer);
  return extractTar(tar, destDir, opts);
}

function extractTar(tar, destDir, opts = {}) {
  const isWin = (opts.platform || process.platform) === 'win32';
  const written = [];
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of parseTar(tar)) {
    const rel = entry.name.replace(/^\.\//, '');
    if (!rel || rel === '.' || /(^|\/)\.\.(\/|$)/.test(rel)) continue;
    const target = safeJoin(destDir, rel);
    if (!target) continue;
    if (entry.type === '5') {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }
    if (entry.type === '0' || entry.type === '\0' || entry.type === '7') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, entry.data);
      const exec = (entry.mode & 0o111) !== 0 || /(^|\/)bin\//.test(rel);
      if (!isWin) fs.chmodSync(target, exec ? 0o755 : 0o644);
      written.push(target);
      continue;
    }
    if (entry.type === '2') { // 符号链接
      if (isWin) continue;
      try {
        const linkTarget = entry.linkname;
        if (!linkTarget || path.isAbsolute(linkTarget)) continue;
        const resolved = path.resolve(path.dirname(target), linkTarget);
        const base = path.resolve(destDir);
        if (!resolved.startsWith(base + path.sep) && resolved !== base) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
        fs.symlinkSync(linkTarget, target);
      } catch { /* 忽略无法创建的链接 */ }
      continue;
    }
    if (entry.type === '1') { // 硬链接：复制被链接文件
      const srcTarget = safeJoin(destDir, entry.linkname);
      if (srcTarget && fs.existsSync(srcTarget)) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(srcTarget, target);
        if (!isWin) fs.chmodSync(target, 0o755);
        written.push(target);
      }
    }
  }
  return written;
}

/**
 * 在目录内查找 Java 可执行文件（macOS JRE 位于 jdk-xxx/Contents/Home/bin/java）。
 */
function findJavaBinary(rootDir, platform = process.platform, maxDepth = 6) {
  const exeName = platform === 'win32' ? 'java.exe' : 'java';
  function walk(dir, depth) {
    if (depth > maxDepth) return '';
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return ''; }
    // 优先当前目录
    const direct = path.join(dir, 'bin', exeName);
    try {
      if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
    } catch { /* ignore */ }
    if (depth === maxDepth) return '';
    // 优先 Contents/Home 结构与常见 bin 目录
    const ordered = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    ordered.sort((a, b) => {
      const score = (n) => (n === 'Contents' || n === 'Home' || /^jdk|^jre|^temurin/i.test(n) ? 0 : 1);
      return score(a) - score(b);
    });
    for (const name of ordered) {
      const hit = walk(path.join(dir, name), depth + 1);
      if (hit) return hit;
    }
    return '';
  }
  return walk(rootDir, 0);
}

module.exports = { parseTar, extractTar, extractTarGz, findJavaBinary };
