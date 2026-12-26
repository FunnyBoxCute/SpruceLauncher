'use strict';

// 安装/下载取消：按任务隔离的取消标记。
// 每个安装任务通过 task(fn) 建立独立的取消上下文（AsyncLocalStorage），
// 只有该任务内部发起的请求/下载会检查并响应取消；任务结束后自动清理，
// 不会影响任务外或后续的其他网络请求（修复取消一次后所有接口都报已取消的 BUG）。
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const tasks = new Set();
let latest = null;

function makeError(message = '已取消下载') {
  const err = new Error(message);
  err.code = 'CANCELED';
  return err;
}

// 在当前异步上下文中建立任务级取消标记，任务结束自动移除
function task(fn) {
  const token = { canceled: false };
  tasks.add(token);
  latest = token;
  return als.run(token, async () => {
    try {
      return await fn();
    } finally {
      tasks.delete(token);
      if (latest === token) latest = null;
    }
  });
}

// 兼容旧接口：仅作用于当前任务（不再影响后续全局请求）
function reset() {
  const t = als.getStore();
  if (t) t.canceled = false;
}
function cancel() {
  for (const t of tasks) t.canceled = true;
}
function isCancelled() {
  const t = als.getStore();
  return Boolean(t && t.canceled);
}

function check(message) {
  if (isCancelled()) throw makeError(message);
}

function isCancelError(err) {
  if (!err) return false;
  if (err.code === 'CANCELED') return true;
  return /已取消/.test(String(err.message || ''));
}

module.exports = { task, reset, cancel, isCancelled, check, makeError, isCancelError };
