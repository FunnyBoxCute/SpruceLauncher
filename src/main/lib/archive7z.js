'use strict';

/**
 * .rar / .7z 整合包解压（7z-wasm：7-Zip 24.09 的 WebAssembly 版）。
 *
 * - 不依赖系统安装 WinRAR / 7-Zip，Windows 与 macOS 行为一致；支持 RAR4、RAR5、7z（LZMA/LZMA2/BCJ 等）。
 * - 解压在 worker_threads 子线程里执行：解压大包时主进程与窗口保持响应，取消任务可直接终止子线程。
 * - 通过 emscripten NODEFS 把压缩包所在目录挂载为 /in、临时目录挂载为 /out，由 7-Zip 直接把文件写到磁盘，
 *   不经内存拷贝；解压完成后由 dropimport 以目录形式读取，与「拖入已解压的整合包文件夹」走同一套解析逻辑。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const Cancel = require('./cancel');

const EXTRACT_EXTS = new Set(['.rar', '.7z']);

function isExtractArchive(filePath) {
  return EXTRACT_EXTS.has(path.extname(String(filePath || '')).toLowerCase());
}

// 7-Zip 命令行参数：x 解压（保留目录结构）、-y 全部覆盖询问、-p 空密码（带密码的包直接报错而不是等待输入）、
// -sccUTF-8 控制台输出统一 UTF-8、-bsp1 把进度百分比写到标准输出；rarCharset 仅用于 RAR 非 Unicode 文件名的代码页（如 936=GBK）
function buildExtractArgs(archivePathInFs, { rarCharset = '' } = {}) {
  const args = ['x', '-y', '-p', '-sccUTF-8', '-bsp1'];
  if (rarCharset) args.push(`-mcp=${String(rarCharset)}`);
  args.push(String(archivePathInFs));
  return args;
}

// 把 7-Zip 的输出映射为对用户友好的中文错误
function describeExtractError(output) {
  const t = String(output || '');
  if (/Wrong password|encrypted (file|archive)|Can not open encrypted/i.test(t)) {
    return '压缩包已加密（需要密码），请先解压去掉密码，或重新打包为无密码压缩包后再导入';
  }
  if (/Unsupported Method|Unsupported compression/i.test(t)) {
    return '压缩包使用了不支持的压缩算法，请重新打包（推荐 7z 或 zip 格式）后再导入';
  }
  if (/Can ?not open|Can't open|not archive|Is not archive|Headers Error|Unexpected end|CRC Failed|Data Error|There is no correct record/i.test(t)) {
    return '压缩包无法解压：文件可能已损坏，或不是有效的 .rar / .7z 压缩包';
  }
  return '压缩包解压失败，请确认文件完整后重试';
}

// 默认 RAR 文件名代码页：中文环境按 GBK（936）解码旧式 RAR 里的非 Unicode 文件名；其它环境交给 7-Zip 自行判断
function defaultRarCharset() {
  try {
    const loc = Intl.DateTimeFormat().resolvedOptions().locale || '';
    return /^zh/i.test(loc) ? '936' : '';
  } catch {
    return '';
  }
}

function cleanupExtractDir(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }); } catch { /* 临时目录清理失败不影响导入结果 */ }
}

/**
 * 解压 .rar / .7z 到独立临时目录，resolve 临时目录路径；调用方在 finally 里执行 cleanupExtractDir(dir)。
 * @param {string} archivePath 压缩包路径
 * @param {{ onProgress?: (p: {percent: number}) => void, rarCharset?: string }} [opts]
 * @returns {Promise<string>}
 */
function extractArchive(archivePath, opts = {}) {
  return new Promise((resolve, reject) => {
    let src = '';
    try {
      src = path.resolve(String(archivePath || ''));
      if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error('找不到要解压的压缩包文件');
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    const ext = path.extname(src).toLowerCase();
    if (!EXTRACT_EXTS.has(ext)) {
      reject(new Error(`仅支持解压 .rar / .7z 压缩包，收到的是 ${ext || '（无扩展名）'}`));
      return;
    }

    let destDir = '';
    try {
      destDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spruce-pack-'));
    } catch (err) {
      reject(new Error(`无法创建解压临时目录：${err && err.message ? err.message : err}`));
      return;
    }

    let worker = null;
    let settled = false;
    let poll = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (poll) { clearInterval(poll); poll = null; }
      if (worker) {
        worker.removeAllListeners();
        try { worker.terminate(); } catch { /* ignore */ }
      }
      if (err) {
        cleanupExtractDir(destDir);
        reject(err);
      } else {
        resolve(value);
      }
    };

    try {
      worker = new Worker(path.join(__dirname, 'archive7z-worker.js'), {
        workerData: {
          archivePath: src,
          destDir,
          rarCharset: ext === '.rar' ? (opts.rarCharset != null ? String(opts.rarCharset) : defaultRarCharset()) : '',
        },
      });
    } catch (err) {
      finish(new Error(`解压组件启动失败：${err && err.message ? err.message : err}`));
      return;
    }

    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    worker.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'progress') {
        if (onProgress) { try { onProgress({ percent: Math.max(0, Math.min(100, Number(msg.percent) || 0)) }); } catch { /* ignore */ } }
      } else if (msg.type === 'done') {
        finish(null, destDir);
      } else if (msg.type === 'error') {
        finish(new Error(msg.message || '压缩包解压失败'));
      }
    });
    worker.on('error', (err) => {
      const code = err && err.code;
      const msg = code === 'MODULE_NOT_FOUND'
        ? '缺少解压组件（7z-wasm），请重新安装启动器后再导入 .rar / .7z 压缩包'
        : `解压组件异常：${err && err.message ? err.message : err}`;
      finish(new Error(msg));
    });
    worker.on('exit', (code) => {
      if (!settled) finish(new Error(`解压组件意外退出（代码 ${code}）`));
    });

    // 取消：与下载/安装共用任务取消上下文（Cancel.task 的 AsyncLocalStorage），取消时立即终止子线程并清理临时目录
    poll = setInterval(() => {
      if (Cancel.isCancelled()) finish(Cancel.makeError('已取消解压'));
    }, 150);
    if (poll.unref) poll.unref();
  });
}

module.exports = {
  EXTRACT_EXTS,
  isExtractArchive,
  buildExtractArgs,
  describeExtractError,
  defaultRarCharset,
  cleanupExtractDir,
  extractArchive,
};
