'use strict';

// 游玩记录：按本地日期统计每次启动游戏的时长（新式菜单日历用）
const fs = require('fs');
const path = require('path');
const P = require('./paths');

const active = new Map(); // versionId -> 启动时间戳

function file() {
  return path.join(P.dataRoot(), 'play-log.json');
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function dateKey(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function read() {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (j && typeof j === 'object' && j.days && typeof j.days === 'object') return j;
  } catch { /* 没有记录或损坏 */ }
  return { days: {} };
}

function write(data) {
  try {
    P.ensureDir(path.dirname(file()));
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file());
  } catch { /* 写入失败不影响启动 */ }
}

function begin(versionId, ts = Date.now()) {
  const key = String(versionId || '').trim();
  if (!key) return false;
  if (!active.has(key)) active.set(key, Number(ts) || Date.now());
  return true;
}

function end(versionId, ts = Date.now()) {
  const key = String(versionId || '').trim();
  if (!key) return null;
  const start = active.get(key);
  if (!start) return null;
  active.delete(key);
  const seconds = Math.max(0, Math.round(((Number(ts) || Date.now()) - start) / 1000));
  if (seconds < 3) return null;
  const data = read();
  const day = dateKey(start);
  const rec = data.days[day] && typeof data.days[day] === 'object' ? data.days[day] : { seconds: 0, sessions: [] };
  const sessions = Array.isArray(rec.sessions) ? rec.sessions : [];
  rec.seconds = (Number(rec.seconds) || 0) + seconds;
  rec.sessions = sessions.concat([{ versionId: key, start: Math.round(start), end: Math.round(Number(ts) || Date.now()), seconds }]).slice(-50);
  data.days[day] = rec;
  write(data);
  return { day, seconds };
}

function summary() {
  return read();
}

function isActive(versionId) {
  return active.has(String(versionId || '').trim());
}

module.exports = { begin, end, summary, dateKey, isActive, active, file };
