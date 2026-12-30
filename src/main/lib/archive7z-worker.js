'use strict';

/**
 * .rar / .7z 解压子线程（由 archive7z.js 通过 worker_threads 启动）。
 * 用 7z-wasm 把 workerData.archivePath 解压到 workerData.destDir，通过 postMessage 回传进度 / 完成 / 错误。
 */

const path = require('path');
const { parentPort, workerData } = require('worker_threads');

function post(msg) {
  if (parentPort) parentPort.postMessage(msg);
}

async function main() {
  let SevenZip = null;
  let helper = null;
  try {
    SevenZip = require('7z-wasm');
    helper = require('./archive7z');
  } catch (err) {
    post({ type: 'error', message: `缺少解压组件（7z-wasm），请重新安装启动器后再导入 .rar / .7z 压缩包` });
    return;
  }

  const { archivePath, destDir, rarCharset } = workerData || {};
  let tail = '';
  let lastPercent = -1;

  // 7-Zip 的输出：print/printErr 每行回调一次，进度用 \r / \b 覆盖百分比；保留最近一段文本用于判断结果与错误类型
  const onOutput = (s) => {
    const text = String(s == null ? '' : s);
    tail = `${tail}\n${text}`.slice(-6000);
    const re = /(\d{1,3})%/g;
    let m;
    let pct = -1;
    while ((m = re.exec(text)) !== null) pct = Number(m[1]);
    if (pct >= 0 && pct <= 100 && pct !== lastPercent) {
      lastPercent = pct;
      post({ type: 'progress', percent: pct });
    }
  };

  const sz = await SevenZip({
    stdin: () => null,
    print: onOutput,
    printErr: onOutput,
  });

  // 挂载：压缩包所在目录只读用途挂到 /in，临时目录挂到 /out 并作为工作目录
  const FS = sz.FS;
  FS.mkdir('/in');
  FS.mount(sz.NODEFS, { root: path.dirname(archivePath) }, '/in');
  FS.mkdir('/out');
  FS.mount(sz.NODEFS, { root: destDir }, '/out');
  FS.chdir('/out');

  const args = helper.buildExtractArgs(`/in/${path.basename(archivePath)}`, { rarCharset });
  let thrown = null;
  try {
    sz.callMain(args);
  } catch (err) {
    thrown = err;
  }

  if (/Everything is Ok/i.test(tail) && thrown == null) {
    post({ type: 'done' });
    return;
  }
  post({ type: 'error', message: helper.describeExtractError(tail) });
}

main().catch((err) => {
  const msg = err && err.message ? err.message : String(err);
  post({ type: 'error', message: /Everything is Ok/i.test(msg) ? '压缩包解压失败' : (msg || '压缩包解压失败') });
});
