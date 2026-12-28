#!/usr/bin/env node
/**
 * 界面可读性自动扫描：主题 × 深浅色 × 自定义背景 组合态对比度检查
 *
 * 通过 Chrome DevTools Protocol 驱动启动器（不依赖任何第三方 npm 包）：
 *   1. 用独立便携目录（SPRUCE_PORTABLE_DIR）启动启动器，避免污染日常数据；
 *   2. 遍历 主题 × 深浅色模式 × 背景图 组合，逐页截图并列出页面上的文字 / 图标元素；
 *   3. 在截图像素上取元素区域的中位亮度作为实际背景，按 WCAG 对比度公式计算与文字前景色的对比度；
 *   4. 低于阈值（普通文字 4.5、大字 3.0、图标 3.0）的项会被列出，存在任何一项时脚本以退出码 1 结束。
 *
 * 用法：
 *   node tools/ui-contrast-scan.mjs
 *   node tools/ui-contrast-scan.mjs --exe "D:/云杉启动器/Sprue Launcher .../Spruce Launcher BETA1.7.exe"
 *   node tools/ui-contrast-scan.mjs --pages home,settings --themes '',twilight-demo --tones light,dark --bgs '',builtin:geometry
 *   node tools/ui-contrast-scan.mjs --out ./report.json --keep
 *
 * 说明：使用前需先把待测源码同步到 --exe 所在目录的 resources/app（或直接对已打包产物运行）。
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

// ---------------- 参数 ----------------
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
};
const has = (name) => argv.includes('--' + name);
const listArg = (name, def) => String(arg(name, def)).split(',').map((s) => s.trim());
const EXE = arg('exe', process.env.SPRUCE_EXE || 'D:/云杉启动器/发布/BETA1.7/Spruce Launcher BETA1.7/Spruce Launcher BETA1.7.exe');
const PORT = Number(arg('port', '9337'));
const OUT = arg('out', '');
const KEEP = has('keep');
const LITE = has('lite'); // 以「低配模式」启动测试实例
const PAGES = listArg('pages', 'home,settings,more');
const THEMES = listArg('themes', ',twilight-demo,scan-light');
const TONES = listArg('tones', 'light,dark');
const BGS = listArg('bgs', ',builtin:geometry');
const WAIT = Number(arg('wait', '700'));

const THEME_LIGHT_FIXTURE = {
  schema: 1,
  id: 'scan-light',
  name: '扫描用浅色主题',
  version: '1.0.0',
  author: 'contrast-scan',
  description: '浅色 + 保留用户自定义背景，用于组合态对比度扫描',
  keepUserBackground: true,
  colors: {
    '--green': '#2f7d46',
    '--green-deep': '#256338',
    '--green-dark': '#1d5230',
    '--green-soft': '#bfe3c8',
    '--sand': '#f2ecdf',
    '--cream': '#efe8d8',
    '--cream-bright': '#fbf7ec',
    '--olive': '#8a9a6b',
    '--olive-deep': '#44522f',
    '--ink': '#22281f',
    '--ink-2': '#2c3427',
    '--ink-3': '#38412f',
    '--bg-color': '#f2ecdf',
    '--solid-side': '#e3dccb',
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- PNG 解码（8bit RGB / RGBA，zlib + 反滤波） ----------------
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('截图不是 PNG');
  let pos = 8;
  let w = 0; let h = 0; let ct = 0; let bd = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bd !== 8 || (ct !== 2 && ct !== 6)) throw new Error(`不支持的 PNG 格式 bd=${bd} ct=${ct}`);
  const bpp = ct === 6 ? 4 : 3;
  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(w * h * bpp);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      }
      cur[x] = v & 255;
    }
    prev = cur;
  }
  return { w, h, data: out, bpp };
}

// ---------------- 颜色与对比度 ----------------
const srgbToLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (r, g, b) => 0.2126 * srgbToLin(r) + 0.7152 * srgbToLin(g) + 0.0722 * srgbToLin(b);
const contrast = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
function parseCssColor(str) {
  const s = String(str || '').trim();
  // color-mix() 的计算结果会序列化为 color(srgb r g b / a)（分量为 0–1）
  let m = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/i.exec(s);
  if (m) return [+m[1] * 255, +m[2] * 255, +m[3] * 255, m[4] !== undefined ? +m[4] : 1];
  m = /rgba?\(([^)]+)\)/i.exec(s);
  if (!m) return [255, 255, 255, 1];
  const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return [p[0] || 0, p[1] || 0, p[2] || 0, p.length > 3 ? p[3] : 1];
}

// ---------------- 页内元素收集 ----------------
const COLLECT_JS = `(() => {
  const out = [];
  const vw = window.innerWidth, vh = window.innerHeight;
  const nodes = document.querySelectorAll('body *');
  for (const el of nodes) {
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'option', 'optgroup', 'br', 'hr', 'canvas', 'video'].includes(tag)) continue;
    const isIcon = tag === 'svg' || el.hasAttribute('data-icon');
    let text = '';
    if (!isIcon) {
      for (const n of el.childNodes) if (n.nodeType === 3) text += n.nodeValue;
      text = text.replace(/\\s+/g, ' ').trim();
      if (!text) continue;
    }
    if (el.closest('.bg-video, #bgVideo, .modal-backdrop')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (parseFloat(cs.opacity || '1') < 0.55) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 5 || r.height < 5) continue;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
    if (r.width * r.height > 160000) continue;
    // 被更高层元素（如右下角悬浮的启动按钮 / 弹层）完全遮住的元素跳过，避免把遮挡物的颜色当成背景
    const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2));
    const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
    const hit = document.elementFromPoint(cx, cy);
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) continue;
    const cls = (typeof el.className === 'string' ? el.className : (el.getAttribute('class') || ''))
      .trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.');
    out.push({
      tag, cls, icon: isIcon, text: text.slice(0, 24),
      x: r.left, y: r.top, w: r.width, h: r.height,
      color: cs.color, fs: parseFloat(cs.fontSize) || 12, fw: parseInt(cs.fontWeight, 10) || 400,
    });
  }
  return out;
})()`;

function analyze(img, c, scaleX, scaleY) {
  const x0 = Math.max(0, Math.round(c.x * scaleX));
  const y0 = Math.max(0, Math.round(c.y * scaleY));
  const x1 = Math.min(img.w - 1, Math.round((c.x + c.w) * scaleX) - 1);
  const y1 = Math.min(img.h - 1, Math.round((c.y + c.h) * scaleY) - 1);
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  const bw = x1 - x0 + 1; const bh = y1 - y0 + 1;
  const step = Math.max(1, Math.floor(Math.sqrt((bw * bh) / 4000)));
  // 背景估计：把区域内像素亮度量化到 64 档后取众数（背景是均匀大片，文字笔画是连续抗锯齿的少数像素，
  // 即便大号粗体文字占满一半以上面积，众数仍落在背景上；中位数会被笔画带偏）
  const bins = new Float64Array(64);
  const sumR = new Float64Array(64); const sumG = new Float64Array(64); const sumB = new Float64Array(64);
  const lums = [];
  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const i = (y * img.w + x) * img.bpp;
      const r = img.data[i]; const g = img.data[i + 1]; const b = img.data[i + 2];
      const l = luminance(r, g, b);
      const bi = Math.min(63, Math.floor(l * 64));
      bins[bi]++; sumR[bi] += r; sumG[bi] += g; sumB[bi] += b;
      lums.push(l);
    }
  }
  const order = Array.from(bins.keys()).filter((i) => bins[i] > 0).sort((a, b) => bins[b] - bins[a]);
  if (!order.length) return null;
  const [fr, fg, fb, fa] = parseCssColor(c.color);
  const fgRawLum = luminance(fr, fg, fb);
  // 背景候选：跳过与前景色几乎相同的峰（大号粗体字内部像素可能占多数）；若没有其他像样的峰则仍用最大峰
  let best = order[0];
  for (const i of order) {
    const binLum = (i + 0.5) / 64;
    if (Math.abs(binLum - fgRawLum) > 0.12) { best = i; break; }
  }
  if (bins[best] < bins[order[0]] * 0.3) best = order[0];
  const br = sumR[best] / bins[best]; const bgc = sumG[best] / bins[best]; const bb = sumB[best] / bins[best];
  const bgLum = luminance(br, bgc, bb);
  const er = fa * fr + (1 - fa) * br;
  const eg = fa * fg + (1 - fa) * bgc;
  const eb = fa * fb + (1 - fa) * bb;
  const fgLum = luminance(er, eg, eb);
  const ratio = contrast(fgLum, bgLum);
  const large = c.fs >= 24 || (c.fs >= 18.66 && c.fw >= 700);
  const threshold = c.icon || large ? 3.0 : 4.5;
  lums.sort((a, b) => a - b);
  const spread = lums[Math.floor(lums.length * 0.9)] - lums[Math.floor(lums.length * 0.1)];
  // 图标与极小元素：像素方差很低时（可能采样到了纯背景或整块同色）不误判
  if (c.icon && spread < 0.01) return null;
  return {
    ratio: Math.round(ratio * 100) / 100,
    threshold,
    pass: ratio >= threshold,
    fg: hex(er, eg, eb),
    bg: hex(br, bgc, bb),
    spread: Math.round(spread * 1000) / 1000,
  };
}

// ---------------- CDP ----------------
class Cdp {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = (e) => rej(new Error('CDP 连接失败: ' + (e && e.message || 'error')));
    });
    this.ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error)));
        else res(m.result);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面脚本异常: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text || JSON.stringify(d)));
    }
    return r.result ? r.result.value : undefined;
  }
  close() { try { this.ws && this.ws.close(); } catch { /* ignore */ } }
}

async function fetchTargets(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!res.ok) return [];
    return await res.json();
  } catch { return []; }
}

// ---------------- 主流程 ----------------
async function main() {
  if (!fs.existsSync(EXE)) throw new Error('找不到启动器可执行文件：' + EXE + '（可用 --exe 指定）');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spruce-scan-'));
  const cfgDir = path.join(tmp, '.spruce', 'launcher');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({
    onboarded: true, hasLaunched: true, gameDir: path.join(tmp, 'game'),
    themeId: '', textColorMode: 'light', bgImage: '', bgColor: '#ced0b8',
    transparencyMode: 'default', acrylicEnabled: false, toastDuration: 1200, liteMode: LITE,
  }, null, 2));
  const themeDir = path.join(tmp, '.spruce', 'themes', THEME_LIGHT_FIXTURE.id);
  fs.mkdirSync(themeDir, { recursive: true });
  fs.writeFileSync(path.join(themeDir, 'theme.json'), JSON.stringify(THEME_LIGHT_FIXTURE, null, 2));

  const env = { ...process.env, SPRUCE_PORTABLE_DIR: tmp };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, '--force-device-scale-factor=1'], { env, stdio: 'ignore' });
  let cdp = null;
  let exitCode = 0;
  try {
    let target = null;
    for (let i = 0; i < 80 && !target; i++) {
      await sleep(400);
      const list = await fetchTargets(PORT);
      target = list.find((t) => t.type === 'page' && /index\.html/i.test(t.url || '')) || list.find((t) => t.type === 'page');
      if (!target && i === 30) {
        const list2 = await fetchTargets(PORT);
        if (!list2.length) throw new Error('启动器未打开调试端口（端口可能被占用，可用 --port 更换）');
      }
    }
    if (!target) throw new Error('等待启动器窗口超时');
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    // 不强制模拟视口：始终按测试窗口的真实大小渲染与截图，避免排版尺寸大于窗口造成裁切或与实际界面不一致
    // 把测试窗口移到屏幕外：扫描过程不打扰正在使用电脑的人（启动器已关闭原生遮挡检测，离屏仍能正常截图）
    try {
      const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId: target.id });
      const wb = await cdp.send('Browser.getWindowBounds', { windowId });
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { left: -4000, top: -4000, width: wb.bounds.width, height: wb.bounds.height, windowState: 'normal' },
      });
    } catch { /* 移动失败不影响扫描 */ }
    // 等首屏渲染完成
    for (let i = 0; i < 40; i++) {
      const ok = await cdp.eval(`Boolean(window.App && document.querySelector('#pageStack, .page-stack'))`);
      if (ok) break;
      await sleep(300);
    }
    await sleep(800);

    const combos = [];
    for (const theme of THEMES) for (const tone of TONES) for (const bg of BGS) combos.push({ theme, tone, bg });

    const report = { exe: EXE, time: new Date().toISOString(), pages: PAGES, combos: [], violations: [], totalChecked: 0 };
    for (const combo of combos) {
      const label = `${combo.theme || '默认主题'} / ${combo.tone === 'dark' ? '深色' : '浅色'} / ${combo.bg || '纯色'}`;
      await cdp.eval(`(async () => {
        const theme = ${JSON.stringify(combo.theme)};
        await window.api.theme.apply(theme);
        await window.api.settings.set({
          textColorMode: ${JSON.stringify(combo.tone)},
          bgImage: ${JSON.stringify(combo.bg)},
          hasLaunched: true,
        });
        return true;
      })()`);
      // 配置写入后整页重载，确保应用按正常启动流程套用主题 / 深浅色 / 背景
      await cdp.send('Page.reload', { ignoreCache: false });
      await sleep(400);
      for (let i = 0; i < 40; i++) {
        const ok = await cdp.eval(`Boolean(window.App && document.querySelector('#pageStack, .page-stack'))`);
        if (ok) break;
        await sleep(250);
      }
      await sleep(WAIT + 400);
      await cdp.eval(`document.querySelectorAll('.toast').forEach((n) => n.remove()); true`);
      await sleep(120);

      const comboEntry = { label, theme: combo.theme || '(default)', tone: combo.tone, bg: combo.bg || '(solid)', pages: {}, violations: 0 };
      for (const page of PAGES) {
        await cdp.eval(`(async () => {
          window.App.navigate(${JSON.stringify(page)});
          await new Promise((r) => setTimeout(r, 500));
          const st = document.querySelector('#pageStack') || document.querySelector('.page-stack');
          if (st) st.scrollTop = 0;
          return true;
        })()`);
        await sleep(page === 'downloads' ? 1600 : 500);
        const dims = await cdp.eval(`({ w: window.innerWidth, h: window.innerHeight })`);
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const img = decodePng(Buffer.from(shot.data, 'base64'));
        const scaleX = img.w / dims.w;
        const scaleY = img.h / dims.h;
        const cands = await cdp.eval(COLLECT_JS);
        const pageViolations = [];
        let checked = 0;
        for (const c of cands) {
          const r = analyze(img, c, scaleX, scaleY);
          if (!r) continue;
          checked++;
          if (!r.pass) {
            pageViolations.push({
              page, combo: label, tag: c.tag, cls: c.cls, icon: c.icon, text: c.text || '',
              ratio: r.ratio, threshold: r.threshold, fg: r.fg, bg: r.bg, fs: c.fs,
            });
          }
        }
        report.totalChecked += checked;
        comboEntry.violations += pageViolations.length;
        comboEntry.pages[page] = { checked, violations: pageViolations.length };
        report.violations.push(...pageViolations);
        // 每页保留一张截图便于人工复核（KEEP 或 --shots 时）
        if (has('shots')) {
          const shotsDir = path.join(OUT ? path.dirname(path.resolve(OUT)) : process.cwd(), 'contrast-shots');
          fs.mkdirSync(shotsDir, { recursive: true });
          const name = `${(combo.theme || 'default')}_${combo.tone}_${(combo.bg || 'solid').replace(/[^a-z0-9]/gi, '-')}_${page}.png`;
          fs.writeFileSync(path.join(shotsDir, name), Buffer.from(shot.data, 'base64'));
        }
      }
      report.combos.push(comboEntry);
      console.log(`[${label}] 检查 ${Object.values(comboEntry.pages).reduce((a, p) => a + p.checked, 0)} 项，对比度不足 ${comboEntry.violations} 项` + Object.entries(comboEntry.pages).map(([p, v]) => `  ${p}:${v.violations}`).join(''));
    }

    console.log('\n================ 对比度不足明细（按组合） ================');
    for (const v of report.violations) {
      console.log(`${v.combo} | ${v.page} | ${v.icon ? '[图标] ' : ''}<${v.tag}${v.cls ? '.' + v.cls : ''}> "${v.text}" ${v.ratio} < ${v.threshold} (前景 ${v.fg} / 背景 ${v.bg}${v.icon ? '' : `, ${v.fs}px`})`);
    }
    console.log(`\n合计：检查 ${report.totalChecked} 项，对比度不足 ${report.violations.length} 项`);
    if (OUT) {
      const outPath = path.resolve(OUT);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
      console.log('报告已写入：' + outPath);
    }
    exitCode = report.violations.length ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
    await sleep(500);
    if (!KEEP) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } }
    else console.log('临时目录保留在：' + tmp);
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error('扫描失败：' + (err && err.stack || err));
  process.exit(2);
});
