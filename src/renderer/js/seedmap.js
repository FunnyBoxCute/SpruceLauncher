'use strict';

/**
 * 种子地图：根据世界种子确定性地生成地形与群系，并渲染成可旋转的 3D 预览。
 *
 * 纯逻辑部分（种子解析、噪声、地形/群系生成、网格构建）不依赖 DOM，可在 Node 中直接测试；
 * WebGL 渲染、交互与页面挂载只在浏览器环境启用。
 */
(function (global) {
  const SM = {};

  // ---------------- 种子 ----------------

  // Java String.hashCode（与 Minecraft 文字种子一致）
  function javaHash(str) {
    let h = 0;
    const s = String(str);
    for (let i = 0; i < s.length; i += 1) {
      h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
    }
    return h;
  }

  /**
   * 解析种子输入：纯整数（可带正负号、超出 32 位）按数字种子处理，其余按文字种子取 Java hashCode。
   * 返回 { raw, numeric, value, hash }，hash 为用于噪声的无符号 32 位整数。
   */
  function parseSeed(input) {
    const raw = String(input == null ? '' : input).trim();
    if (!raw) return { raw: '0', numeric: true, value: '0', hash: 0, seed64: '0' };
    if (/^[+-]?\d+$/.test(raw)) {
      const bi = BigInt(raw);
      const u64 = BigInt.asUintN(64, bi);
      const lo = Number(BigInt.asUintN(32, u64));
      const hi = Number(BigInt.asUintN(32, u64 >> 32n));
      const hash = (lo ^ Math.imul(hi, 0x9e3779b1)) >>> 0;
      return { raw, numeric: true, value: bi.toString(), hash, seed64: BigInt.asIntN(64, bi).toString() };
    }
    // 文字种子在 Java 中取 String.hashCode()（有符号 32 位）作为 64 位世界种子
    return { raw, numeric: false, value: raw, hash: javaHash(raw) >>> 0, seed64: String(javaHash(raw)) };
  }

  function mix32(h) {
    let x = h >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function rand() {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------------- 噪声 ----------------

  function makeNoise(seed) {
    const rand = mulberry32(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) p[i] = i;
    for (let i = 255; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      const t = p[i];
      p[i] = p[j];
      p[j] = t;
    }
    const perm = new Uint8Array(512);
    for (let i = 0; i < 512; i += 1) perm[i] = p[i & 255];
    const gx = [1, -1, 1, -1, 1, -1, 0, 0];
    const gy = [1, 1, -1, -1, 0, 0, 1, -1];
    return function noise2(x, y) {
      const X = Math.floor(x);
      const Y = Math.floor(y);
      const xf = x - X;
      const yf = y - Y;
      const xi = X & 255;
      const yi = Y & 255;
      const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
      const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
      const aa = perm[perm[xi] + yi] & 7;
      const ab = perm[perm[xi] + yi + 1] & 7;
      const ba = perm[perm[xi + 1] + yi] & 7;
      const bb = perm[perm[xi + 1] + yi + 1] & 7;
      const n00 = gx[aa] * xf + gy[aa] * yf;
      const n10 = gx[ba] * (xf - 1) + gy[ba] * yf;
      const n01 = gx[ab] * xf + gy[ab] * (yf - 1);
      const n11 = gx[bb] * (xf - 1) + gy[bb] * (yf - 1);
      const a = n00 + u * (n10 - n00);
      const b = n01 + u * (n11 - n01);
      return a + v * (b - a);
    };
  }

  function fbm(noise, x, y, octaves, lacunarity, gain) {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i += 1) {
      sum += noise(x * freq, y * freq) * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / norm;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(a, b, x) {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // ---------------- 群系与版本风格 ----------------

  const BIOMES = [
    { key: 'deep_ocean', name: '深海', color: '#274a66', side: '#3a4a52' },
    { key: 'ocean', name: '海洋', color: '#356580', side: '#4a5b5f' },
    { key: 'beach', name: '沙滩', color: '#d9cc90', side: '#c6b47f' },
    { key: 'plains', name: '平原', color: '#8fbf62', side: '#84694a' },
    { key: 'forest', name: '森林', color: '#559a4c', side: '#765a42' },
    { key: 'birch', name: '桦木森林', color: '#86b15e', side: '#8a7550' },
    { key: 'taiga', name: '针叶林', color: '#4c7a57', side: '#6b5946' },
    { key: 'snowy_plains', name: '雪原', color: '#e9eff2', side: '#9a968d' },
    { key: 'snowy_taiga', name: '积雪针叶林', color: '#cbd9da', side: '#85837c' },
    { key: 'mountains', name: '山地', color: '#959a90', side: '#75766f' },
    { key: 'snowy_peaks', name: '雪山', color: '#f3f7fa', side: '#9aa0a4' },
    { key: 'stony_peaks', name: '石峰', color: '#b4b8bc', side: '#82858a' },
    { key: 'desert', name: '沙漠', color: '#dcc67d', side: '#c9b167' },
    { key: 'savanna', name: '热带草原', color: '#aeae62', side: '#8a7a4d' },
    { key: 'jungle', name: '丛林', color: '#3e9a44', side: '#66543a' },
    { key: 'swamp', name: '沼泽', color: '#5d7c50', side: '#5b5140' },
    { key: 'badlands', name: '恶地', color: '#c47c4d', side: '#9f5b38' },
  ];
  const BIOME_INDEX = {};
  BIOMES.forEach((b, i) => { b.id = i; BIOME_INDEX[b.key] = i; });

  const TREE_RULES = {
    forest: { p: 0.05, color: '#3f7d3a' },
    birch: { p: 0.042, color: '#6f9c4a' },
    taiga: { p: 0.045, color: '#2f5a3c' },
    snowy_taiga: { p: 0.035, color: '#406b58' },
    jungle: { p: 0.085, color: '#2b8a3a' },
    swamp: { p: 0.02, color: '#4a6a40' },
    plains: { p: 0.006, color: '#4b8543' },
    savanna: { p: 0.012, color: '#7a8a47' },
    snowy_plains: { p: 0.004, color: '#5d7f6a' },
  };

  const PROFILES = {
    modern: { key: 'modern', name: '1.18+', label: '1.18+（洞穴与山崖）', sea: 30, maxHeight: 100 },
    classic: { key: 'classic', name: '1.7–1.17', label: '1.7–1.17', sea: 28, maxHeight: 78 },
    beta: { key: 'beta', name: '远古版本', label: '远古版本（Beta）', sea: 26, maxHeight: 76 },
    bedrock: { key: 'bedrock', name: '基岩版', label: '基岩版（最新）', sea: 32, maxHeight: 100 },
  };
  const SIZES = [96, 128, 160];
  // 2D 区块地图范围：N×N 区块（默认 20×20，由鼠标滚轮缩放动态调整，范围 5×5 至 512×512）；CHUNKS 为历史预设列表（保留导出）
  const CHUNK_MIN = 5;
  const CHUNK_MAX = 512;
  const CHUNK_DEFAULT = 20;
  const CHUNKS = [5, 10, 20, 50, 100, 256, 512];
  const DIRECT_CHUNK_LIMIT = 64; // generate() 直接生成整张数组的上限；更大的范围由界面瓦片按需采样
  function clampChunks(n) {
    const v = Math.round(Number(n));
    if (!Number.isFinite(v) || v <= 0) return CHUNK_DEFAULT;
    return clamp(v, CHUNK_MIN, CHUNK_MAX);
  }

  // ---------------- 版本与地形风格映射 ----------------

  const BEDROCK_VERSION = 'bedrock:latest';
  const FALLBACK_JAVA_VERSIONS = [
    ['1.21.4', '2024-12-03T10:00:00+00:00', 'release'],
    ['1.21.1', '2024-08-08T12:00:00+00:00', 'release'],
    ['1.21', '2024-06-13T10:00:00+00:00', 'release'],
    ['1.20.6', '2024-04-29T12:00:00+00:00', 'release'],
    ['1.20.1', '2023-06-12T12:00:00+00:00', 'release'],
    ['1.19.4', '2023-03-14T12:00:00+00:00', 'release'],
    ['1.19.2', '2022-08-05T10:00:00+00:00', 'release'],
    ['1.18.2', '2022-02-28T10:00:00+00:00', 'release'],
    ['1.16.5', '2021-01-15T10:00:00+00:00', 'release'],
    ['1.12.2', '2017-09-18T10:00:00+00:00', 'release'],
    ['1.8.9', '2015-12-09T10:00:00+00:00', 'release'],
    ['1.7.10', '2014-05-14T10:00:00+00:00', 'release'],
    ['1.5.2', '2013-04-25T10:00:00+00:00', 'release'],
    ['b1.7.3', '2011-07-08T10:00:00+00:00', 'old_beta'],
    ['a1.2.6', '2010-12-03T10:00:00+00:00', 'old_alpha'],
  ];

  // Java 版本 → 地形风格：1.18 起 modern，1.7.2 起 classic，更早（含 Beta / Alpha）为 beta
  function profileForJavaVersion(id, releaseTime, type) {
    const t = Date.parse(releaseTime || '');
    if (Number.isFinite(t)) {
      if (t >= Date.parse('2021-11-30T00:00:00Z')) return 'modern';
      if (t >= Date.parse('2013-10-25T00:00:00Z')) return 'classic';
      return 'beta';
    }
    const name = String(id || '');
    if (/^(b1\.|a1\.|c0\.|inf-|infdev|indev|rd-)/i.test(name) || (type && /^old_/.test(type))) return 'beta';
    const m = /^(\d+)\.(\d+)/.exec(name);
    if (m) {
      const maj = Number(m[1]);
      const min = Number(m[2]);
      if (maj > 1 || (maj === 1 && min >= 18)) return 'modern';
      if (maj === 1 && min >= 7) return 'classic';
      return 'beta';
    }
    return 'modern';
  }

  function resolveVersion(key) {
    if (key === BEDROCK_VERSION || key === 'bedrock') {
      return { key: BEDROCK_VERSION, type: 'bedrock', name: 'latest', label: '基岩版（最新）', profile: 'bedrock', group: 'bedrock' };
    }
    const raw = String(key || '').replace(/^java:/, '').trim() || '1.21.4';
    return {
      key: `java:${raw}`,
      type: 'java',
      name: raw,
      label: `Java ${raw}`,
      profile: profileForJavaVersion(raw),
      group: 'java',
    };
  }

  // ---------------- 版本目录（基岩最新 + Java 全部 + 本地版本） ----------------
  // 本地版本默认只列可启动的（installed）；实验性设置 seedmapAnyLocal 开启后列出全部本地版本。

  const versionData = { local: [], localAt: 0, localLoaded: false, java: [], javaLoaded: false };
  const seenJava = new Set();

  function javaTypeText(type) {
    if (type === 'old_beta') return '远古 Beta';
    if (type === 'old_alpha') return '远古 Alpha';
    return '';
  }

  function registerJava(id, releaseTime, type) {
    const raw = String(id == null ? '' : id).trim();
    if (!raw || seenJava.has(raw)) return;
    seenJava.add(raw);
    const profile = profileForJavaVersion(raw, releaseTime, type);
    const tag = javaTypeText(type);
    versionData.java.push({
      key: `java:${raw}`,
      label: tag ? `Java ${raw}（${tag}）` : `Java ${raw}`,
      profile,
      releaseTime: String(releaseTime || ''),
      type: String(type || 'release'),
    });
  }

  function seedJavaVersions(list) {
    (Array.isArray(list) ? list : []).forEach((v) => {
      if (Array.isArray(v)) registerJava(v[0], v[1], v[2]);
      else if (v && typeof v === 'object') registerJava(v.id, v.releaseTime, v.type);
    });
  }

  function localEntries(anyLocal) {
    const list = versionData.local.filter((v) => anyLocal || v.installed);
    const best = new Map();
    const score = (v) => (v.installed ? 4 : 0) + (v.id === v.gameVersion ? 2 : 0) + (v.loader === 'vanilla' ? 1 : 0);
    list.forEach((v) => {
      const key = `java:${v.gameVersion}`;
      const prev = best.get(key);
      if (!prev || score(v) > score(prev)) best.set(key, v);
    });
    return [...best.values()].sort((a, b) => {
      const ia = a.installed ? 0 : 1;
      const ib = b.installed ? 0 : 1;
      if (ia !== ib) return ia - ib;
      const va = a.id === a.gameVersion ? 0 : 1;
      const vb = b.id === b.gameVersion ? 0 : 1;
      if (va !== vb) return va - vb;
      return a.id.localeCompare(b.id);
    });
  }

  function buildVersionGroups(anyLocal) {
    const groups = [{
      id: 'bedrock',
      label: '基岩版',
      items: [{ key: BEDROCK_VERSION, label: '基岩版（最新）', profile: 'bedrock' }],
    }];
    const local = localEntries(anyLocal).map((v) => ({
      key: `java:${v.gameVersion}`,
      label: `Java ${v.gameVersion}${v.installed ? '' : '（未完整安装）'}`,
      profile: profileForJavaVersion(v.gameVersion, '', ''),
      local: true,
    }));
    if (local.length) {
      groups.push({ id: 'local', label: anyLocal ? '本地版本（全部）' : '本地可启动版本', items: local });
    }
    const java = versionData.java;
    if (java.length) {
      const releases = java.filter((v) => v.type === 'release');
      const snaps = java.filter((v) => v.type === 'snapshot');
      const olds = java.filter((v) => v.type !== 'release' && v.type !== 'snapshot');
      if (releases.length) groups.push({ id: 'java-release', label: 'Java 正式版', items: releases });
      if (snaps.length) groups.push({ id: 'java-snapshot', label: 'Java 快照', items: snaps });
      if (olds.length) groups.push({ id: 'java-old', label: 'Java 远古版本', items: olds });
    }
    return groups;
  }

  function findVersionMeta(key) {
    const base = resolveVersion(key);
    for (const g of buildVersionGroups(true)) {
      const hit = g.items.find((it) => it.key === base.key);
      if (hit) return { ...base, label: hit.label, profile: hit.profile };
    }
    return base;
  }

  function loadLocalVersions(force) {
    const api = typeof window !== 'undefined' ? window.api : null;
    if (versionData.localLoaded && !force && Date.now() - versionData.localAt < 60000) return Promise.resolve(true);
    if (!api || !api.versions || typeof api.versions.folders !== 'function') {
      versionData.localLoaded = true;
      return Promise.resolve(false);
    }
    return api.versions.folders().then((data) => {
      const folders = (data && Array.isArray(data.folders)) ? data.folders : [];
      const out = [];
      folders.forEach((f) => {
        if (!f) return;
        const isMain = f.kind === 'main';
        (Array.isArray(f.versions) ? f.versions : []).forEach((v) => {
          if (!v || !v.id) return;
          out.push({
            id: String(v.id),
            gameVersion: String(v.gameVersion || v.id),
            loader: String(v.loader || 'vanilla'),
            installed: isMain ? Boolean(v.installed) : true,
            external: !isMain,
            folder: String(f.label || ''),
          });
        });
      });
      versionData.local = out;
      versionData.localLoaded = true;
      versionData.localAt = Date.now();
      return true;
    }).catch(() => {
      versionData.localLoaded = true;
      return false;
    });
  }

  function loadJavaVersions(app) {
    if (versionData.java.length) return Promise.resolve(true);
    const fromState = (app && app.state && Array.isArray(app.state.versions)) ? app.state.versions : [];
    if (fromState.length) {
      seedJavaVersions(fromState);
      versionData.javaLoaded = true;
      return Promise.resolve(true);
    }
    const api = typeof window !== 'undefined' ? window.api : null;
    if (!api || !api.versions || typeof api.versions.manifest !== 'function') {
      seedJavaVersions(FALLBACK_JAVA_VERSIONS);
      versionData.javaLoaded = true;
      return Promise.resolve(false);
    }
    return api.versions.manifest({}).then((data) => {
      const list = (data && Array.isArray(data.versions)) ? data.versions : [];
      seedJavaVersions(list.length ? list : FALLBACK_JAVA_VERSIONS);
      versionData.javaLoaded = true;
      return true;
    }).catch(() => {
      seedJavaVersions(FALLBACK_JAVA_VERSIONS);
      versionData.javaLoaded = true;
      return false;
    });
  }

  function versionKeyForWorld(w) {
    const vid = w && w.versionId ? String(w.versionId) : '';
    if (!vid || vid === '__shared__') return '';
    const local = versionData.local.find((v) => v.id === vid);
    return `java:${local ? local.gameVersion : vid}`;
  }

  // ---------------- 地形生成 ----------------

  function normalizeSize(size) {
    const n = Math.round(Number(size)) || 128;
    return clamp(n, 64, 192);
  }

  function classify(profileKey, h, sea, temp, humid, weird) {
    if (h <= sea - 8) return BIOME_INDEX.deep_ocean;
    if (h <= sea) return BIOME_INDEX.ocean;
    if (h <= sea + 1) return BIOME_INDEX.beach;

    const rise = h - sea;
    if (rise >= 46) return temp < 0.08 ? BIOME_INDEX.snowy_peaks : BIOME_INDEX.stony_peaks;
    if (rise >= 30) return temp < -0.28 ? BIOME_INDEX.snowy_peaks : BIOME_INDEX.mountains;

    if (temp < -0.3) return humid > 0.02 ? BIOME_INDEX.snowy_taiga : BIOME_INDEX.snowy_plains;
    if (temp < 0.03) {
      if (humid > 0.2) return BIOME_INDEX.taiga;
      if (humid > 0.0) return BIOME_INDEX.birch;
      return BIOME_INDEX.plains;
    }
    if (temp > 0.34) {
      if (humid < -0.22) return weird > 0.3 ? BIOME_INDEX.badlands : BIOME_INDEX.desert;
      if (humid > 0.24) return BIOME_INDEX.jungle;
      if (humid > 0.06) return BIOME_INDEX.forest;
      return BIOME_INDEX.savanna;
    }
    if (humid > 0.3) return temp > 0.2 ? BIOME_INDEX.jungle : BIOME_INDEX.forest;
    if (humid > 0.16) return (rise <= 5 && weird > 0.05) ? BIOME_INDEX.swamp : BIOME_INDEX.forest;
    if (humid > -0.05) return weird > 0.2 ? BIOME_INDEX.birch : BIOME_INDEX.forest;
    return BIOME_INDEX.plains;
  }

  // 对噪声做粗采样求均值 / 标准差，把不同种子的分布归一到一致的量纲，避免某些种子全是海、某些全是陆
  function normalizeField(noise, ox, oz, freq, octaves, gain, zMul, half, span) {
    const steps = 12;
    let sum = 0;
    let sum2 = 0;
    let n = 0;
    for (let j = 0; j < steps; j += 1) {
      for (let i = 0; i < steps; i += 1) {
        const x = -half + (i / (steps - 1)) * span;
        const z = -half + (j / (steps - 1)) * span;
        const v = fbm(noise, (x + ox) * freq, (z + oz * zMul) * freq, octaves, 2.0, gain);
        sum += v;
        sum2 += v * v;
        n += 1;
      }
    }
    const mean = sum / n;
    const sd = Math.sqrt(Math.max(1e-9, sum2 / n - mean * mean));
    return { mean, sd };
  }

  // 世界坐标采样器：输入「世界方块坐标 (bx, bz)」，输出打包值 (群系 << 8 | 高度)。
  // 归一化统计固定在世界窗口 [-1024, 1024] 上计算，温度 / 湿度梯度按世界坐标平滑变化，
  // 因此同一世界在 5×5、20×20、512×512 区块或不同缩放瓦片下看到的地形完全一致。
  function makeSampler(opts) {
    const o = opts || {};
    const profileKey = PROFILES[o.profile] ? o.profile : 'modern';
    const profile = PROFILES[profileKey];
    const profileLabel = o.label ? String(o.label) : profile.label;
    const seedInfo = parseSeed(o.seed == null ? '云杉' : o.seed);
    const root = mix32((seedInfo.hash ^ 0x9e3779b9) >>> 0);
    const rand = mulberry32(root);
    const shift = () => rand() * 512;

    const nCont = makeNoise(mix32(root ^ 0x1b873593));
    const nEro = makeNoise(mix32(root ^ 0x2f1b3c4d));
    const nRdg = makeNoise(mix32(root ^ 0x51ed270b));
    const nDet = makeNoise(mix32(root ^ 0x6a09e667));
    const nTemp = makeNoise(mix32(root ^ 0x3c6ef372));
    const nHumid = makeNoise(mix32(root ^ 0x5be0cd19));
    const nWeird = makeNoise(mix32(root ^ 0x7f4a7c15));
    const oCont = shift();
    const oEro = shift();
    const oRdg = shift();
    const oDet = shift();
    const oTemp = shift();
    const oHumid = shift();
    const oWeird = shift();

    const sea = profile.sea;
    const NORM_R = 1024;
    const norm = (raw, st, targetSd) => ((raw - st.mean) / st.sd) * targetSd;
    const stCont = normalizeField(nCont, oCont, oCont, 0.0046, 4, 0.5, 0.71, NORM_R, NORM_R * 2);
    const stEro = normalizeField(nEro, oEro, oEro, 0.0085, 3, 0.5, 0.63, NORM_R, NORM_R * 2);
    const stRdg = normalizeField(nRdg, oRdg, oRdg, 0.0125, 4, 0.5, 0.57, NORM_R, NORM_R * 2);
    const stDet = normalizeField(nDet, oDet, oDet, 0.055, 3, 0.55, 0.83, NORM_R, NORM_R * 2);
    const stTemp = normalizeField(nTemp, oTemp, oTemp, 0.006, 2, 0.5, 0.69, NORM_R, NORM_R * 2);
    const stHumid = normalizeField(nHumid, oHumid, oHumid, 0.0072, 2, 0.5, 0.77, NORM_R, NORM_R * 2);
    const stWeird = normalizeField(nWeird, oWeird, oWeird, 0.009, 2, 0.5, 0.61, NORM_R, NORM_R * 2);

    function sample(bx, bz) {
      const x = bx + 0.5;
      const z = bz + 0.5;
      const cont = clamp(norm(fbm(nCont, (x + oCont) * 0.0046, (z + oCont * 0.71) * 0.0046, 4, 2.0, 0.5), stCont, 0.5), -1.4, 1.4);
      const ero = norm(fbm(nEro, (x + oEro) * 0.0085, (z + oEro * 0.63) * 0.0085, 3, 2.0, 0.5), stEro, 0.5);
      const rdg = norm(fbm(nRdg, (x + oRdg) * 0.0125, (z + oRdg * 0.57) * 0.0125, 4, 2.0, 0.5), stRdg, 0.24);
      const det = norm(fbm(nDet, (x + oDet) * 0.055, (z + oDet * 0.83) * 0.055, 3, 2.0, 0.55), stDet, 0.3);
      const temp = clamp(norm(fbm(nTemp, (x + oTemp) * 0.006, (z + oTemp * 0.69) * 0.006, 2, 2.0, 0.5), stTemp, 0.45) * 0.92
        + Math.tanh(z / 260) * 0.275, -1.4, 1.4);
      const humid = clamp(norm(fbm(nHumid, (x + oHumid) * 0.0072, (z + oHumid * 0.77) * 0.0072, 2, 2.0, 0.5), stHumid, 0.45) * 0.95
        + Math.tanh(x / 420) * 0.1, -1.4, 1.4);
      const weird = clamp(norm(fbm(nWeird, (x + oWeird) * 0.009, (z + oWeird * 0.61) * 0.009, 2, 2.0, 0.5), stWeird, 0.45) * 0.95, -1.4, 1.4);

      let h;
      if (profileKey === 'modern') {
        if (cont < -0.26) {
          h = sea - 1.4 + (cont + 0.26) * 32 + det * 2.2;
        } else {
          const inland = clamp((cont + 0.26) / 0.62, 0, 1);
          const base = smoothstep(0, 0.35, cont + 0.26) * (4 + inland * 10 + cont * 6);
          const ridge = Math.pow(clamp(1 - Math.abs(rdg) * 2.1, 0, 1), 2.6);
          const mountain = clamp((0.22 - ero) / 0.56, 0, 1) * smoothstep(0.1, 0.5, cont);
          h = sea + 0.6 + base + mountain * (ridge * 38 + 4) + det * (1.4 + mountain * 2.2);
        }
      } else if (profileKey === 'classic') {
        if (cont < -0.2) {
          h = sea - 1.2 + (cont + 0.2) * 30 + det * 1.8;
        } else {
          const inland = clamp((cont + 0.2) / 0.62, 0, 1);
          const hill = clamp(1 - Math.abs(rdg) * 1.9, 0, 1);
          const mountain = smoothstep(0.28, 0.62, cont) * clamp((0.08 - ero) / 0.5, 0, 1);
          h = sea + 0.6 + smoothstep(0, 0.3, cont + 0.2) * (3 + inland * 10 + cont * 6)
            + hill * (6 + mountain * 27) + det * 2.0;
        }
      } else if (profileKey === 'beta') {
        // 远古版本：更平缓的基底 + 更狂野的脊线
        if (cont < -0.18) {
          h = sea - 1.0 + (cont + 0.18) * 30 + det * 2.2;
        } else {
          const ridge = clamp(1 - Math.abs(rdg) * 2.3, 0, 1);
          h = sea + 1.0 + cont * 15 + ridge * (12 + cont * 14) + det * (5.5 + cont * 2);
        }
      } else {
        // 基岩版（最新）：更粗犷的山脊与更宽的海岸
        if (cont < -0.22) {
          h = sea - 2.0 + (cont + 0.22) * 38 + det * 2.5;
        } else {
          const inland = clamp((cont + 0.22) / 0.6, 0, 1);
          const ridge = Math.pow(clamp(1 - Math.abs(rdg) * 2.0, 0, 1), 2.2);
          const mountain = clamp((0.25 - ero) / 0.55, 0, 1) * smoothstep(0.06, 0.45, cont);
          h = sea + 1.2 + smoothstep(0, 0.3, cont + 0.22) * (5 + inland * 12 + cont * 5)
            + mountain * (ridge * 40 + 6) + det * (2.2 + mountain * 2.0);
        }
      }

      h = Math.round(clamp(h, 2, profile.maxHeight));
      const b = classify(profileKey, h, sea, temp, humid, weird);
      return (b << 8) | h;
    }

    return {
      seedInfo,
      profileKey,
      profile,
      profileLabel,
      sea,
      maxHeight: profile.maxHeight,
      sample,
    };
  }

  /**
   * 按种子生成完整高度场与群系数组（3D 网格与离线测试用；2D 界面请用 createMap）。
   * @param {{seed?: string|number, profile?: string, size?: number, chunks?: number, label?: string}} opts
   */
  function generate(opts) {
    const o = opts || {};
    const chunkMode = Number(o.chunks) > 0;
    const chunkN = chunkMode ? Math.min(clampChunks(o.chunks), DIRECT_CHUNK_LIMIT) : 0;
    const size = chunkMode ? chunkN * 16 : normalizeSize(o.size);
    const sampler = makeSampler({ seed: o.seed, profile: o.profile, label: o.label });
    const profileKey = sampler.profileKey;
    const profile = sampler.profile;
    const sea = sampler.sea;
    const origin = -Math.floor(size / 2); // 地图左上角对应的世界方块坐标

    const heights = new Uint8Array(size * size);
    const biomes = new Uint8Array(size * size);
    const count = size * size;
    const biomeCounts = new Array(BIOMES.length).fill(0);
    let minH = 255;
    let maxH = 0;
    let landCount = 0;
    let sumH = 0;

    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        const pk = sampler.sample(col + origin, row + origin);
        const h = pk & 255;
        const b = pk >> 8;
        const idx = row * size + col;
        heights[idx] = h;
        biomes[idx] = b;
        biomeCounts[b] += 1;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        sumH += h;
        if (h > sea) landCount += 1;
      }
    }

    const legend = BIOMES.map((b) => ({ key: b.key, name: b.name, color: b.color, count: biomeCounts[b.id], pct: Math.round((biomeCounts[b.id] / count) * 1000) / 10 }))
      .filter((b) => b.count > 0)
      .sort((a, b) => b.count - a.count);

    // 史莱姆区块：按 Java 版判定公式
    // 3D 模式：地图的「1 格」当作 1 个区块映射到区块坐标；
    // 2D 模式：1 格 = 1 个方块，每 16×16 格为一个区块，命中的区块整块铺满绿色掩码
    const slime = new Uint8Array(count);
    let slimeCount = 0;
    let slimeChunks = 0;
    const seedInfo = sampler.seedInfo;
    if (chunkMode) {
      const blockOrigin = Math.floor(size / 2);
      const cMin = Math.floor((-blockOrigin) / 16);
      const cMax = Math.floor((size - 1 - blockOrigin) / 16);
      for (let cz = cMin; cz <= cMax; cz += 1) {
        for (let cx = cMin; cx <= cMax; cx += 1) {
          if (!isSlimeChunk(seedInfo.seed64, cx, cz)) continue;
          const col0 = Math.max(0, cx * 16 + blockOrigin);
          const row0 = Math.max(0, cz * 16 + blockOrigin);
          const col1 = Math.min(size, cx * 16 + blockOrigin + 16);
          const row1 = Math.min(size, cz * 16 + blockOrigin + 16);
          if (col1 <= col0 || row1 <= row0) continue;
          slimeChunks += 1;
          for (let row = row0; row < row1; row += 1) {
            for (let col = col0; col < col1; col += 1) {
              slime[row * size + col] = 1;
              slimeCount += 1;
            }
          }
        }
      }
    } else {
      const slimeOrigin = Math.floor((size - 1) / 2);
      for (let row = 0; row < size; row += 1) {
        for (let col = 0; col < size; col += 1) {
          if (isSlimeChunk(seedInfo.seed64, col - slimeOrigin, row - slimeOrigin)) {
            slime[row * size + col] = 1;
            slimeCount += 1;
          }
        }
      }
      slimeChunks = slimeCount;
    }

    const gen = {
      seed: seedInfo.raw,
      seedInfo,
      profile: profileKey,
      profileLabel: sampler.profileLabel,
      size,
      origin,
      chunks: chunkMode ? chunkN : 0,
      seaLevel: sea,
      maxHeight: profile.maxHeight,
      heights,
      biomes,
      slime,
      slimeCount,
      slimeChunks,
      stats: {
        minHeight: minH,
        maxHeight: maxH,
        meanHeight: Math.round((sumH / count) * 10) / 10,
        waterPct: Math.round(((count - landCount) / count) * 1000) / 10,
        biomeCount: legend.length,
      },
      legend,
      is2dMap: false,
    };
    gen.markers = placeMarkers(gen);
    return gen;
  }

  /**
   * 2D 区块地图状态（5×5–512×512 区块）：不生成整张高分辨率数组，而是保留世界采样器；
   * 界面按缩放级别把地图切成 32×32 像素的瓦片按需采样绘制，所以 512×512 区块也能快速打开、流畅缩放。
   */
  function createMap(opts) {
    const o = opts || {};
    const chunkN = clampChunks(o.chunks);
    const size = chunkN * 16;
    const origin = -Math.floor(size / 2);
    const sampler = makeSampler({ seed: o.seed, profile: o.profile, label: o.label });
    const sampleAt = (col, row) => sampler.sample(col + origin, row + origin);

    // 48×48 粗采样：图例占比 / 海拔 / 水域（估算）
    const G = 48;
    const counts = new Array(BIOMES.length).fill(0);
    let minH = 255;
    let maxH = 0;
    let sumH = 0;
    let land = 0;
    let total = 0;
    for (let j = 0; j < G; j += 1) {
      for (let i = 0; i < G; i += 1) {
        const col = Math.min(size - 1, Math.floor(((i + 0.5) / G) * size));
        const row = Math.min(size - 1, Math.floor(((j + 0.5) / G) * size));
        const pk = sampleAt(col, row);
        const h = pk & 255;
        counts[pk >> 8] += 1;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        sumH += h;
        if (h > sampler.sea) land += 1;
        total += 1;
      }
    }
    const legend = BIOMES.map((b) => ({ key: b.key, name: b.name, color: b.color, count: counts[b.id], pct: Math.round((counts[b.id] / total) * 1000) / 10 }))
      .filter((b) => b.count > 0)
      .sort((a, b) => b.count - a.count);

    // 史莱姆区块数量：小范围精确统计，大范围按 64×64 区块抽样估算
    const cx0 = Math.floor(origin / 16);
    let slimeChunks = 0;
    if (chunkN <= 48) {
      for (let dz = 0; dz < chunkN; dz += 1) {
        for (let dx = 0; dx < chunkN; dx += 1) {
          if (isSlimeChunk(sampler.seedInfo.seed64, cx0 + dx, cx0 + dz)) slimeChunks += 1;
        }
      }
    } else {
      const K = 64;
      let hits = 0;
      for (let dz = 0; dz < K; dz += 1) {
        for (let dx = 0; dx < K; dx += 1) {
          const cx = cx0 + Math.floor(((dx + 0.5) / K) * chunkN);
          const cz = cx0 + Math.floor(((dz + 0.5) / K) * chunkN);
          if (isSlimeChunk(sampler.seedInfo.seed64, cx, cz)) hits += 1;
        }
      }
      slimeChunks = Math.round((hits / (K * K)) * chunkN * chunkN);
    }

    const seedInfo = sampler.seedInfo;
    const gen = {
      seed: seedInfo.raw,
      seedInfo,
      profile: sampler.profileKey,
      profileLabel: sampler.profileLabel,
      size,
      origin,
      chunks: chunkN,
      seaLevel: sampler.sea,
      maxHeight: sampler.maxHeight,
      heights: null,
      biomes: null,
      slime: null,
      slimeCount: slimeChunks * 256,
      slimeChunks,
      stats: {
        minHeight: minH,
        maxHeight: maxH,
        meanHeight: Math.round((sumH / total) * 10) / 10,
        waterPct: Math.round(((total - land) / total) * 1000) / 10,
        biomeCount: legend.length,
        approx: true,
      },
      legend,
      sampler,
      sampleAt,
      is2dMap: true,
    };
    gen.markers = placeMarkers(gen);
    return gen;
  }

  // ---------------- 结构标记（Chunkbase 同类标点） ----------------
  // 标记位置由「种子 + 地形 / 群系」按各类结构的生成规则确定性推算，用来预览种子里的分布；
  // 属于轻量估算，和游戏内真实世界生成（尤其快照、模组、群系微调）会有偏差。

  const LAND_BIOMES = ['plains', 'forest', 'birch', 'taiga', 'snowy_plains', 'snowy_taiga', 'mountains', 'snowy_peaks', 'stony_peaks', 'desert', 'savanna', 'jungle', 'swamp', 'badlands'];
  const OCEAN_BIOMES = ['ocean', 'deep_ocean'];
  const VILLAGE_BIOMES = ['plains', 'desert', 'savanna', 'taiga', 'snowy_plains', 'snowy_taiga'];
  const VILLAGE_NAMES = { plains: '平原村庄', desert: '沙漠村庄', savanna: '热带草原村庄', taiga: '针叶林村庄', snowy_plains: '积雪村庄', snowy_taiga: '积雪村庄' };

  // shape：0 = 圆形图钉（地表）/ 1 = 菱形（地下）/ 2 = 星形（出生点）/ 3 = 区块图层（不画图钉）
  const MARKERS = [
    { key: 'spawn', name: '世界出生点', color: '#f2c230', shape: 2, salt: 1, special: true, note: '玩家首次进入世界时的出生位置' },
    { key: 'village', name: '村庄', color: '#f0a020', shape: 0, salt: 11, spacing: 30, prob: 0.65, tries: 6, allow: VILLAGE_BIOMES, sub: (b) => VILLAGE_NAMES[b.key] || '村庄', note: '村民与铁傀儡聚集的聚落（按生物群系分 5 种）' },
    { key: 'outpost', name: '掠夺者前哨站', color: '#8a5a3a', shape: 0, salt: 12, spacing: 32, prob: 0.55, tries: 6, allow: LAND_BIOMES, note: '掠夺者队长驻守的塔楼' },
    { key: 'desert_pyramid', name: '沙漠神殿', color: '#e3b43c', shape: 0, salt: 13, spacing: 28, prob: 0.64, tries: 6, allow: ['desert'], note: '地下的四个宝箱与 TNT 陷阱' },
    { key: 'jungle_temple', name: '丛林神庙', color: '#2f9e63', shape: 0, salt: 14, spacing: 30, prob: 0.62, tries: 6, allow: ['jungle'], note: '带绊线机关与发射器的石质神庙' },
    { key: 'swamp_hut', name: '沼泽小屋', color: '#5b8c4a', shape: 0, salt: 15, spacing: 28, prob: 0.55, tries: 6, allow: ['swamp'], note: '女巫居住的高脚小屋' },
    { key: 'igloo', name: '雪屋', color: '#8fd0ea', shape: 0, salt: 16, spacing: 28, prob: 0.5, tries: 6, allow: ['snowy_plains', 'snowy_taiga'], note: '部分雪屋带有秘密地下室' },
    { key: 'mansion', name: '林地府邸', color: '#7b4a2d', shape: 0, salt: 17, spacing: 40, prob: 0.55, tries: 6, allow: ['forest', 'birch', 'taiga', 'mountains'], far: 0.16, note: '远离出生点的灾厄村民宅邸' },
    { key: 'monument', name: '海底神殿', color: '#2f8fbf', shape: 0, salt: 18, spacing: 32, prob: 0.72, tries: 6, allow: OCEAN_BIOMES, note: '远古守卫者守护的海底建筑' },
    { key: 'ocean_ruins', name: '海底废墟', color: '#58a7a0', shape: 0, salt: 19, spacing: 26, prob: 0.78, copies: 2, tries: 3, allow: ['ocean', 'deep_ocean', 'beach'], note: '可能藏有藏宝图' },
    { key: 'shipwreck', name: '沉船', color: '#6d5b45', shape: 0, salt: 20, spacing: 26, prob: 0.75, copies: 2, tries: 3, allow: ['ocean', 'deep_ocean', 'beach'], note: '带宝箱、地图或补给的海底沉船' },
    { key: 'buried_treasure', name: '埋藏的宝藏', color: '#e0b84f', shape: 0, salt: 21, spacing: 24, prob: 0.85, copies: 1, tries: 5, allow: ['beach'], note: '需要藏宝图定位的心形宝藏箱' },
    { key: 'ruined_portal', name: '废弃传送门', color: '#9b59d0', shape: 0, salt: 22, spacing: 28, prob: 0.72, tries: 3, allow: LAND_BIOMES, note: '带金块与哭曜石的下界传送门遗迹' },
    { key: 'trail_ruins', name: '古迹废墟', color: '#b98a5a', shape: 0, salt: 23, spacing: 30, prob: 0.62, tries: 4, allow: LAND_BIOMES, note: '可用刷子考古的砖石遗迹' },
    { key: 'trial_chambers', name: '试炼密室', color: '#d9772b', shape: 1, deep: true, salt: 24, spacing: 30, prob: 0.74, tries: 4, allow: LAND_BIOMES, note: '铜灯与试炼刷怪笼构成的地下密室' },
    { key: 'ancient_city', name: '远古城市', color: '#3f6e8c', shape: 1, deep: true, salt: 25, spacing: 34, prob: 0.7, tries: 4, allow: LAND_BIOMES, far: 0.08, note: '深板岩层的幽匿古城，有回声碎片与快速潜行附魔' },
    { key: 'stronghold', name: '要塞', color: '#4f8f78', shape: 1, deep: true, salt: 26, special: true, note: '末地传送门所在，共 3 座呈环状分布' },
    { key: 'mineshaft', name: '废弃矿井', color: '#8e8e8e', shape: 1, deep: true, salt: 27, spacing: 34, prob: 0.85, copies: 2, tries: 4, allow: LAND_BIOMES, note: '带铁轨、蜘蛛网与刷怪笼的地下矿道' },
    { key: 'dungeon', name: '地牢', color: '#7a6f66', shape: 1, deep: true, salt: 28, spacing: 32, prob: 0.8, copies: 2, tries: 2, allow: LAND_BIOMES, note: '带刷怪笼与宝箱的圆石房间' },
    { key: 'desert_well', name: '沙漠水井', color: '#d8c070', shape: 0, salt: 29, spacing: 24, prob: 0.55, tries: 4, allow: ['desert'], note: '沙漠中的砂岩小水井' },
    { key: 'fossil', name: '化石', color: '#c9b8a0', shape: 1, deep: true, salt: 30, spacing: 28, prob: 0.6, copies: 2, tries: 3, allow: ['desert', 'swamp'], note: '骨块构成的地下化石' },
    { key: 'amethyst_geode', name: '紫晶洞', color: '#a06fd0', shape: 1, deep: true, salt: 31, spacing: 28, prob: 0.72, tries: 3, allow: LAND_BIOMES, note: '紫水晶、方解石与平滑玄武岩构成的地下晶洞' },
    { key: 'slime', name: '史莱姆区块', color: '#4ccf5a', shape: 3, overlay: true, salt: 32, note: '史莱姆可自然生成的区块（约 1/10）' },
  ];
  const MARKERS_BY_KEY = {};
  MARKERS.forEach((d) => { MARKERS_BY_KEY[d.key] = d; });

  const SLIME_MASK48 = (1n << 48n) - 1n;
  const SLIME_MASK64 = (1n << 64n) - 1n;

  // Java 版史莱姆区块判定：new Random(seed + x*x*4987142 + x*5947611 + z*z*4392871 + z*389711 ^ 987234911).nextInt(10) === 0
  // seed 必须是完整的 64 位世界种子（数字字符串 / BigInt / 数字均可；文字种子用其 String.hashCode()）
  function slimeSeedBig(seed) {
    if (typeof seed === 'bigint') return BigInt.asIntN(64, seed);
    const s = String(seed == null ? '' : seed).trim();
    if (/^[+-]?\d+$/.test(s)) return BigInt.asIntN(64, BigInt(s));
    return BigInt(javaHash(s));
  }
  function isSlimeChunk(seed, cx, cz) {
    const x = BigInt(Math.trunc(Number(cx) || 0));
    const z = BigInt(Math.trunc(Number(cz) || 0));
    const h = slimeSeedBig(seed);
    let s = ((h + x * x * 4987142n + x * 5947611n + z * z * 4392871n + z * 389711n) ^ 987234911n) & SLIME_MASK64;
    s = (s ^ 0x5deece66dn) & SLIME_MASK48;
    let bits = Number(((s * 0x5deece66dn + 0xbn) & SLIME_MASK48) >> 17n);
    let val = bits % 10;
    for (let guard = 0; guard < 8 && ((bits - val + 9) | 0) < 0; guard += 1) {
      s = (s * 0x5deece66dn + 0xbn) & SLIME_MASK48;
      bits = Number((s >> 17n) & 0x7fffffffn);
      val = bits % 10;
    }
    return val === 0;
  }

  function placeMarkers(gen) {
    const size = gen.size;
    const half = size / 2;
    const sea = gen.seaLevel;
    const hash = gen.seedInfo.hash >>> 0;
    const out = [];
    // 统一取格子数据：数组模式（generate）直接查表；2D 地图模式（createMap）向采样器按需取值并记忆
    const hasArrays = Boolean(gen.heights && gen.biomes);
    let memo = null;
    const cellAt = (col, row) => {
      if (hasArrays) return gen.heights[row * size + col] | (gen.biomes[row * size + col] << 8);
      if (!memo) memo = new Map();
      const k = row * size + col;
      let v = memo.get(k);
      if (v === undefined) { v = gen.sampleAt(col, row); memo.set(k, v); }
      return v;
    };

    const makeMarker = (def, col, row, extra) => {
      const pk = cellAt(col, row);
      const biome = BIOMES[pk >> 8];
      const h = pk & 255;
      return {
        type: def.key,
        name: def.name,
        color: def.color,
        shape: def.shape,
        deep: Boolean(def.deep),
        col,
        row,
        x: col - half + 0.5,
        y: h + 0.75,
        z: row - half + 0.5,
        ground: h,
        biome: biome.key,
        biomeName: biome.name,
        sub: extra && extra.sub !== undefined ? extra.sub : (def.sub ? def.sub(biome) : ''),
        note: extra && extra.note !== undefined ? extra.note : (def.note || ''),
      };
    };
    const sameCell = (col, row, type) => out.some((m) => m.col === col && m.row === row && m.type === type);

    // 1) 区域网格类结构：每个 spacing×spacing 的区域里按概率与群系条件落点
    // 2D 大范围地图按面积等比放大 spacing，保持整张图的标记密度与 3D 局部预览一致
    const spacingScale = gen.chunks ? size / 128 : 1;
    MARKERS.forEach((def) => {
      if (def.special || def.overlay) return;
      const S = Math.max(1, Math.round(def.spacing * spacingScale));
      const regions = Math.ceil(size / S);
      for (let rz = 0; rz < regions; rz += 1) {
        for (let rx = 0; rx < regions; rx += 1) {
          const base = mix32((hash ^ Math.imul(def.salt, 0x9e3779b1) ^ Math.imul(rx + 1, 0x85ebca6b) ^ Math.imul(rz + 1, 0xc2b2ae35)) >>> 0);
          const rng = mulberry32(base);
          if (rng() > def.prob) continue;
          const copies = def.copies || 1;
          for (let c = 0; c < copies; c += 1) {
            let placed = false;
            for (let t = 0; t < (def.tries || 1) && !placed; t += 1) {
              const col = rx * S + Math.floor(rng() * S);
              const row = rz * S + Math.floor(rng() * S);
              if (col < 0 || col >= size || row < 0 || row >= size) continue;
              const pk = cellAt(col, row);
              const bkey = BIOMES[pk >> 8].key;
              const h = pk & 255;
              if (def.allow && def.allow.indexOf(bkey) === -1) continue;
              if (def.deep && h <= sea) continue;
              if (def.allow !== OCEAN_BIOMES && h < sea - 1 && OCEAN_BIOMES.indexOf(bkey) !== -1) continue;
              if (def.far && Math.hypot(col - half, row - half) < def.far * size) continue;
              if (sameCell(col, row, def.key)) continue;
              out.push(makeMarker(def, col, row));
              placed = true;
            }
          }
        }
      }
    });

    // 2) 世界出生点：从地图中心向外螺旋找第一块陆地（最多探 128 格，避免大图极端情况耗时）
    const spawnDef = MARKERS_BY_KEY.spawn;
    let spawnCell = null;
    const spawnMax = Math.min(size, 128);
    for (let radius = 0; radius <= spawnMax && !spawnCell; radius += 1) {
      for (let dz = -radius; dz <= radius && !spawnCell; dz += 1) {
        for (let dx = -radius; dx <= radius && !spawnCell; dx += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue;
          const col = Math.floor(half) + dx;
          const row = Math.floor(half) + dz;
          if (col < 0 || col >= size || row < 0 || row >= size) continue;
          const pk = cellAt(col, row);
          const bkey = BIOMES[pk >> 8].key;
          if ((pk & 255) > sea && bkey !== 'ocean' && bkey !== 'deep_ocean' && bkey !== 'beach') spawnCell = { col, row };
        }
      }
    }
    if (!spawnCell) spawnCell = { col: Math.min(size - 1, Math.floor(half)), row: Math.min(size - 1, Math.floor(half)) };
    out.push(makeMarker(spawnDef, spawnCell.col, spawnCell.row, { sub: '中心附近的陆地' }));

    // 3) 要塞：3 座围绕出生点呈环状分布
    const shDef = MARKERS_BY_KEY.stronghold;
    const shRng = mulberry32(mix32((hash ^ Math.imul(shDef.salt, 0x9e3779b1)) >>> 0));
    const shBase = shRng() * Math.PI * 2;
    for (let k = 0; k < 3; k += 1) {
      const ang = shBase + (k * Math.PI * 2) / 3 + (shRng() - 0.5) * 0.65;
      const rad = (0.28 + shRng() * 0.13) * size;
      let col = Math.round(half + Math.cos(ang) * rad - 0.5);
      let row = Math.round(half + Math.sin(ang) * rad - 0.5);
      col = Math.min(size - 1, Math.max(0, col));
      row = Math.min(size - 1, Math.max(0, row));
      for (let guard = 0; guard < 8 && sameCell(col, row, shDef.key); guard += 1) col = (col + 1) % size;
      out.push(makeMarker(shDef, col, row, { sub: `第 ${k + 1} 座` }));
    }

    // 按目录顺序排列，保证输出稳定
    const order = {};
    MARKERS.forEach((d, i) => { order[d.key] = i; });
    out.sort((a, b) => (order[a.type] - order[b.type]) || (a.row - b.row) || (a.col - b.col));
    return out;
  }

  // ---------------- 网格构建 ----------------

  function FloatBuf(initialFloats) {
    this.data = new Float32Array(Math.max(4096, initialFloats | 0));
    this.len = 0;
  }
  FloatBuf.prototype.push3 = function push3(a, b, c) {
    if (this.len + 3 > this.data.length) {
      let cap = this.data.length * 2;
      while (cap < this.len + 3) cap *= 2;
      const next = new Float32Array(cap);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    const i = this.len;
    d[i] = a;
    d[i + 1] = b;
    d[i + 2] = c;
    this.len = i + 3;
  };

  const STONE = [0.35, 0.32, 0.29];

  function hexRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  }

  /**
   * 把高度场转成体素地形网格（非索引三角形）。
   * 返回 { pos: Float32Array, col: Float32Array, vertexCount, triangleCount }。
   */
  // 2D 瓦片着色用的群系颜色表（0~255 RGB）
  const BIOME_RGB = BIOMES.map((b) => hexRgb(b.color).map((v) => v * 255));

  function buildMesh(gen) {
    const size = gen.size;
    const heights = gen.heights;
    const biomes = gen.biomes;
    const sea = gen.seaLevel;
    const half = size / 2;

    const pos = new FloatBuf(size * size * 110);
    const col = new FloatBuf(size * size * 110);

    const rand = mulberry32(mix32((gen.seedInfo.hash ^ 0xa5a5a5a5) >>> 0));
    // 每格随机数预先生成，供顶面微弱明暗变化与种树使用，避免逐格哈希的分布偏差
    const cellVar = new Float32Array(size * size);
    const treeRand = new Float32Array(size * size);
    for (let i = 0; i < cellVar.length; i += 1) {
      cellVar[i] = rand();
      treeRand[i] = rand();
    }

    // 光照：顶面最亮，+X/+Z 次之，-X/-Z 较暗
    const SHADE_TOP = 0.97;
    const SHADE_PX = 0.78;
    const SHADE_NX = 0.58;
    const SHADE_PZ = 0.74;
    const SHADE_NZ = 0.56;

    function pushTriRaw(ax, ay, az, bx, by, bz, cx, cy, cz, ca, cb, cc) {
      pos.push3(ax, ay, az); pos.push3(bx, by, bz); pos.push3(cx, cy, cz);
      col.push3(ca[0], ca[1], ca[2]); col.push3(cb[0], cb[1], cb[2]); col.push3(cc[0], cc[1], cc[2]);
    }

    // 竖直侧壁：由 (p0 -> p1) 的水平线段与 low..high 高度构成，顶点色从顶部群系侧面色过渡到底部岩石色
    function sideQuad(p0, p1, low, high, topColor, shade) {
      const upper = [topColor[0] * shade, topColor[1] * shade, topColor[2] * shade];
      const bottom = [STONE[0] * shade * 0.86, STONE[1] * shade * 0.86, STONE[2] * shade * 0.86];
      pushTriRaw(p0[0], high, p0[1], p1[0], high, p1[1], p1[0], low, p1[1], upper, upper, bottom);
      pushTriRaw(p0[0], high, p0[1], p1[0], low, p1[1], p0[0], low, p0[1], upper, bottom, bottom);
    }

    // 小方块（树干 / 树冠）
    function box(x0, x1, z0, z1, y0, y1, base, topShade, withTop) {
      const px = [base[0] * 0.76, base[1] * 0.76, base[2] * 0.76];
      const nx = [base[0] * 0.58, base[1] * 0.58, base[2] * 0.58];
      const pz = [base[0] * 0.74, base[1] * 0.74, base[2] * 0.74];
      const nz = [base[0] * 0.57, base[1] * 0.57, base[2] * 0.57];
      // +X / -X / +Z / -Z 四个侧面（两侧顶底同色，小体素简化渐变）
      const bot = (c) => [c[0] * 0.86, c[1] * 0.86, c[2] * 0.86];
      pushTriRaw(x1, y1, z0, x1, y1, z1, x1, y0, z1, px, px, bot(px));
      pushTriRaw(x1, y1, z0, x1, y0, z1, x1, y0, z0, px, bot(px), bot(px));
      pushTriRaw(x0, y1, z0, x0, y1, z1, x0, y0, z1, nx, nx, bot(nx));
      pushTriRaw(x0, y1, z0, x0, y0, z1, x0, y0, z0, nx, bot(nx), bot(nx));
      pushTriRaw(x0, y1, z1, x1, y1, z1, x1, y0, z1, pz, pz, bot(pz));
      pushTriRaw(x0, y1, z1, x1, y0, z1, x0, y0, z1, pz, bot(pz), bot(pz));
      pushTriRaw(x0, y1, z0, x1, y1, z0, x1, y0, z0, nz, nz, bot(nz));
      pushTriRaw(x0, y1, z0, x1, y0, z0, x0, y0, z0, nz, bot(nz), bot(nz));
      if (withTop) {
        const tc = [base[0] * topShade, base[1] * topShade, base[2] * topShade];
        pushTriRaw(x0, y1, z0, x1, y1, z0, x1, y1, z1, tc, tc, tc);
        pushTriRaw(x0, y1, z0, x1, y1, z1, x0, y1, z1, tc, tc, tc);
      }
    }

    function buildTree(cx, cz, h, leafHex, vary) {
      const leaf = hexRgb(leafHex);
      const tv = 0.92 + vary * 0.16;
      const trunk = [0.4 * tv, 0.3 * tv, 0.2 * tv];
      const leafC = [leaf[0] * tv, leaf[1] * tv, leaf[2] * tv];
      box(cx - 0.09, cx + 0.09, cz - 0.09, cz + 0.09, h, h + 1.45, trunk, 0.9, false);
      box(cx - 0.36, cx + 0.36, cz - 0.36, cz + 0.36, h + 1.1, h + 1.9, leafC, 0.92, false);
      box(cx - 0.26, cx + 0.26, cz - 0.26, cz + 0.26, h + 1.9, h + 2.45, leafC, 0.98, true);
    }

    for (let row = 0; row < size; row += 1) {
      for (let colIdx = 0; colIdx < size; colIdx += 1) {
        const idx = row * size + colIdx;
        const h = heights[idx];
        const bio = BIOMES[biomes[idx]];
        const x0 = colIdx - half;
        const x1 = x0 + 1;
        const z0 = row - half;
        const z1 = z0 + 1;

        const vary = 0.93 + cellVar[idx] * 0.12;
        const top = hexRgb(bio.color);
        const topCol = [top[0] * vary * SHADE_TOP, top[1] * vary * SHADE_TOP, top[2] * vary * SHADE_TOP];
        const sideBase = hexRgb(bio.side);
        const sideTop = [sideBase[0] * vary, sideBase[1] * vary, sideBase[2] * vary];

        // 顶面
        pushTriRaw(x0, h, z0, x1, h, z0, x1, h, z1, topCol, topCol, topCol);
        pushTriRaw(x0, h, z0, x1, h, z1, x0, h, z1, topCol, topCol, topCol);

        // +X 侧壁（地图边缘向下延伸到 0，水下部分补到海平面，形成完整的剖面）
        const edgeX = colIdx + 1 >= size;
        const nhX = edgeX ? -1 : heights[idx + 1];
        if (edgeX || nhX < h) {
          const low = edgeX ? 0 : nhX;
          const high = edgeX ? Math.max(h, sea) : h;
          if (high > low) sideQuad([x1, z0], [x1, z1], low, high, sideTop, SHADE_PX);
        }
        // -X
        const edgeNX = colIdx - 1 < 0;
        const nhNX = edgeNX ? -1 : heights[idx - 1];
        if (edgeNX || nhNX < h) {
          const low = edgeNX ? 0 : nhNX;
          const high = edgeNX ? Math.max(h, sea) : h;
          if (high > low) sideQuad([x0, z0], [x0, z1], low, high, sideTop, SHADE_NX);
        }
        // +Z
        const edgeZ = row + 1 >= size;
        const nhZ = edgeZ ? -1 : heights[idx + size];
        if (edgeZ || nhZ < h) {
          const low = edgeZ ? 0 : nhZ;
          const high = edgeZ ? Math.max(h, sea) : h;
          if (high > low) sideQuad([x0, z1], [x1, z1], low, high, sideTop, SHADE_PZ);
        }
        // -Z
        const edgeNZ = row - 1 < 0;
        const nhNZ = edgeNZ ? -1 : heights[idx - size];
        if (edgeNZ || nhNZ < h) {
          const low = edgeNZ ? 0 : nhNZ;
          const high = edgeNZ ? Math.max(h, sea) : h;
          if (high > low) sideQuad([x0, z0], [x1, z0], low, high, sideTop, SHADE_NZ);
        }

        // 树
        if (h > sea) {
          const rule = TREE_RULES[bio.key];
          if (rule && treeRand[idx] < rule.p) buildTree(x0 + 0.5, z0 + 0.5, h, rule.color, cellVar[idx]);
        }
      }
    }

    return {
      pos: pos.data.slice(0, pos.len),
      col: col.data.slice(0, col.len),
      vertexCount: pos.len / 3,
      triangleCount: pos.len / 9,
    };
  }

  // ---------------- 页面偏好 ----------------

  const PREFS_KEY = 'spruce.seedmap.prefs';
  const prefs = { seed: '云杉', version: 'java:1.21.4', size: 128, chunks: 20, mode: '2d', hidden: [] };
  const LEGACY_PROFILE_VERSION = { modern: 'java:1.21.4', classic: 'java:1.16.5', beta: 'java:1.7.10' };

  function loadPrefs() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (!p || typeof p !== 'object') return;
      if (typeof p.seed === 'string' && p.seed.trim()) prefs.seed = p.seed.trim().slice(0, 48);
      if (typeof p.version === 'string' && p.version.trim()) {
        prefs.version = resolveVersion(p.version).key;
      } else if (p.profile && LEGACY_PROFILE_VERSION[p.profile]) {
        prefs.version = LEGACY_PROFILE_VERSION[p.profile];
      }
      const sz = Number(p.size);
      if (SIZES.includes(sz)) prefs.size = sz;
      const ck = Number(p.chunks);
      if (Number.isFinite(ck) && ck > 0) prefs.chunks = clampChunks(ck);
      if (p.mode === '2d' || p.mode === '3d') prefs.mode = p.mode;
      if (Array.isArray(p.hidden)) {
        prefs.hidden = p.hidden.filter((k) => typeof k === 'string' && MARKERS_BY_KEY[k] && k !== 'spawn').slice(0, 64);
      }
    } catch { /* ignore */ }
  }

  function savePrefs() {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch { /* ignore */ }
  }

  SM.getPrefs = function getPrefs() {
    return { seed: prefs.seed, version: prefs.version, size: prefs.size, chunks: prefs.chunks, mode: prefs.mode, hidden: prefs.hidden.slice() };
  };

  if (typeof window !== 'undefined') loadPrefs();

  // ---------------- WebGL 渲染 ----------------

  function escap(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function clipText(v) {
    const s = String(v == null ? '' : v);
    return s.length > 16 ? `${s.slice(0, 15)}…` : s;
  }

  const SKY_VS = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }`;
  const SKY_FS = `
    precision mediump float;
    varying vec2 vUv;
    uniform vec3 uTop;
    uniform vec3 uBottom;
    void main() {
      float t = smoothstep(0.05, 0.95, vUv.y);
      gl_FragColor = vec4(mix(uBottom, uTop, t), 1.0);
    }`;

  const TERRAIN_VS = `
    attribute vec3 aPos;
    attribute vec3 aCol;
    uniform mat4 uProj;
    uniform mat4 uView;
    varying vec3 vCol;
    varying float vDist;
    void main() {
      vec4 mv = uView * vec4(aPos, 1.0);
      gl_Position = uProj * mv;
      vCol = aCol;
      vDist = length(mv.xyz);
    }`;
  const TERRAIN_FS = `
    precision mediump float;
    varying vec3 vCol;
    varying float vDist;
    uniform vec3 uFog;
    uniform float uFogStart;
    uniform float uFogEnd;
    void main() {
      float f = smoothstep(uFogStart, uFogEnd, vDist);
      gl_FragColor = vec4(mix(vCol, uFog, f * 0.82), 1.0);
    }`;

  const WATER_VS = `
    attribute vec3 aPos;
    uniform mat4 uProj;
    uniform mat4 uView;
    uniform float uTime;
    varying float vDist;
    varying float vWave;
    void main() {
      vec3 p = aPos;
      float w1 = sin(p.x * 0.32 + uTime * 1.5);
      float w2 = cos(p.z * 0.38 + uTime * 1.1);
      p.y += (w1 + w2) * 0.085;
      vec4 mv = uView * vec4(p, 1.0);
      gl_Position = uProj * mv;
      vDist = length(mv.xyz);
      vWave = w1 * 0.5 + 0.5;
    }`;
  const WATER_FS = `
    precision mediump float;
    varying float vDist;
    varying float vWave;
    uniform vec3 uFog;
    uniform vec3 uDeep;
    uniform vec3 uLight;
    uniform float uFogStart;
    uniform float uFogEnd;
    void main() {
      vec3 col = mix(uDeep, uLight, 0.25 + vWave * 0.35);
      float f = smoothstep(uFogStart, uFogEnd, vDist);
      col = mix(col, uFog, f * 0.8);
      gl_FragColor = vec4(col, 0.7);
    }`;

  // 标记图钉：屏幕空间恒定像素大小的公告板四边形
  // 渲染距离（伪无限）：远裁剪面与雾范围都覆盖整张采样地形，任何缩放 / 采样范围下都完整可见
  const VIEW_FAR = 1000000;

  const MARKER_VS = `
    attribute vec3 aCenter;
    attribute vec2 aCorner;
    attribute vec3 aColor;
    attribute float aSize;
    attribute float aShape;
    uniform mat4 uProj;
    uniform mat4 uView;
    uniform vec2 uCanvas;
    uniform float uDpr;
    varying vec2 vUv;
    varying vec3 vColor;
    varying float vShape;
    void main() {
      vec4 clip = uProj * uView * vec4(aCenter, 1.0);
      vColor = aColor;
      vShape = aShape;
      vUv = aCorner;
      if (clip.w <= 0.001) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      float px = aSize * uDpr;
      clip.xy += aCorner * px * vec2(2.0 / uCanvas.x, 2.0 / uCanvas.y) * clip.w;
      gl_Position = clip;
    }`;
  const MARKER_FS = `
    precision mediump float;
    varying vec2 vUv;
    varying vec3 vColor;
    varying float vShape;
    void main() {
      vec2 p = vUv;
      if (vShape < 0.5) {
        // 圆形图钉（地表结构）
        float d = length(p);
        if (d > 1.0) discard;
        if (d > 0.76) { gl_FragColor = vec4(1.0, 1.0, 1.0, 0.96); return; }
        vec3 c = vColor;
        c = mix(c, vec3(1.0), smoothstep(0.55, 0.0, length(p - vec2(-0.28, 0.32))) * 0.32);
        gl_FragColor = vec4(c, 1.0);
        return;
      }
      if (vShape < 1.5) {
        // 菱形（地下结构，中间镂空）
        float d = abs(p.x) + abs(p.y);
        if (d > 1.0) discard;
        if (d > 0.72) { gl_FragColor = vec4(1.0, 1.0, 1.0, 0.96); return; }
        if (d < 0.27) { gl_FragColor = vec4(0.08, 0.1, 0.13, 0.92); return; }
        gl_FragColor = vec4(vColor, 1.0);
        return;
      }
      // 五角星（世界出生点）
      float ang = atan(p.y, p.x);
      float rad = length(p);
      float spikes = 0.6 + 0.38 * cos(ang * 5.0);
      if (rad > spikes) discard;
      if (rad > spikes * 0.8) { gl_FragColor = vec4(1.0, 1.0, 1.0, 0.96); return; }
      gl_FragColor = vec4(vColor, 1.0);
    }`;

  // 史莱姆区块覆盖层：贴在地表的半透明绿块
  const OVERLAY_VS = `
    attribute vec3 aPos;
    uniform mat4 uProj;
    uniform mat4 uView;
    varying float vDist;
    void main() {
      vec4 mv = uView * vec4(aPos, 1.0);
      gl_Position = uProj * mv;
      vDist = length(mv.xyz);
    }`;
  const OVERLAY_FS = `
    precision mediump float;
    uniform vec3 uColor;
    uniform vec3 uFog;
    uniform float uAlpha;
    uniform float uFogStart;
    uniform float uFogEnd;
    varying float vDist;
    void main() {
      float f = smoothstep(uFogStart, uFogEnd, vDist);
      gl_FragColor = vec4(mix(uColor, uFog, f * 0.55), uAlpha * (1.0 - f * 0.5));
    }`;

  function mat4Perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function mat4LookAt(eye, center, up) {
    let zx = eye[0] - center[0];
    let zy = eye[1] - center[1];
    let zz = eye[2] - center[2];
    let len = 1 / Math.hypot(zx, zy, zz);
    zx *= len; zy *= len; zz *= len;
    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    len = 1 / Math.hypot(xx, xy, xz);
    xx *= len; xy *= len; xz *= len;
    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }

  function compileShader(gl, type, source) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || 'shader compile failed';
      gl.deleteShader(sh);
      throw new Error(log);
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'program link failed';
      gl.deleteProgram(prog);
      throw new Error(log);
    }
    return prog;
  }

  function buildWaterMesh(size, seaLevel) {
    const SEG = 28;
    const half = size / 2;
    const y = seaLevel + 0.55;
    const out = new Float32Array(SEG * SEG * 6 * 3);
    let ptr = 0;
    for (let j = 0; j < SEG; j += 1) {
      const z0 = -half + (j / SEG) * size;
      const z1 = -half + ((j + 1) / SEG) * size;
      for (let i = 0; i < SEG; i += 1) {
        const x0 = -half + (i / SEG) * size;
        const x1 = -half + ((i + 1) / SEG) * size;
        out[ptr++] = x0; out[ptr++] = y; out[ptr++] = z0;
        out[ptr++] = x1; out[ptr++] = y; out[ptr++] = z0;
        out[ptr++] = x1; out[ptr++] = y; out[ptr++] = z1;
        out[ptr++] = x0; out[ptr++] = y; out[ptr++] = z0;
        out[ptr++] = x1; out[ptr++] = y; out[ptr++] = z1;
        out[ptr++] = x0; out[ptr++] = y; out[ptr++] = z1;
      }
    }
    return out;
  }

  // 史莱姆区块覆盖层网格：每个史莱姆区块在陆地表面铺一块略小的方片
  function buildSlimeMesh(gen) {
    const size = gen.size;
    const half = size / 2;
    const heights = gen.heights;
    const slime = gen.slime;
    const sea = gen.seaLevel;
    if (!slime) return new Float32Array(0);
    const out = [];
    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        const idx = row * size + col;
        if (!slime[idx]) continue;
        const h = heights[idx];
        if (h <= sea) continue; // 水中区块由水面覆盖，避免重叠闪烁
        const x0 = col - half + 0.08;
        const x1 = x0 + 0.84;
        const z0 = row - half + 0.08;
        const z1 = z0 + 0.84;
        const y = h + 0.16;
        out.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z0, x1, y, z1, x0, y, z1);
      }
    }
    return new Float32Array(out);
  }

  let active = null;

  SM.unmount = function unmount() {
    if (active) {
      try { active.destroy(); } catch { /* ignore */ }
      active = null;
    }
  };

  SM.debug = function debug() {
    return active ? active.debug() : null;
  };

  SM.mount = function mount(root, app) {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    SM.unmount();
    const stage = root && root.querySelector ? root.querySelector('#smStage') : null;
    const canvas = root && root.querySelector ? root.querySelector('#smCanvas') : null;
    const pageEl = root && root.querySelector ? root.querySelector('.seedmap-page') : null;
    const canvas2d = root && root.querySelector ? root.querySelector('#smCanvas2d') : null;
    const modeSeg = root && root.querySelector ? root.querySelector('#smModeSeg') : null;
    if (!stage || !canvas) return;

    const seedInput = root.querySelector('#smSeedInput');
    const versionSelect = root.querySelector('#smVersionSelect');
    const sizeSeg = root.querySelector('#smSizeSeg');
    const worldSelect = root.querySelector('#smWorldSelect');
    const hudEl = root.querySelector('#smHudInfo');
    const legendEl = root.querySelector('#smLegend');
    const statsEl = root.querySelector('#smStats');
    const noticeEl = root.querySelector('#smNotice');
    const hintEl = root.querySelector('.sm-hint');
    const btnReset = root.querySelector('[data-sm="reset"]');
    const btnTop = root.querySelector('[data-sm="top"]');
    const btnAuto = root.querySelector('[data-sm="auto"]');
    const btnSave = root.querySelector('[data-sm="save"]');
    const chipsEl = root.querySelector('#smMarkerChips');
    const tipEl = root.querySelector('#smTip');
    const btnAllOn = root.querySelector('[data-sm="all-on"]');
    const btnAllOff = root.querySelector('[data-sm="all-off"]');

    loadPrefs();
    const anyLocal = Boolean(app && app.state && app.state.settings && app.state.settings.seedmapAnyLocal);
    const allow3dSetting = Boolean(app && app.state && app.state.settings && app.state.settings.seedmap3d);
    if (prefs.mode !== '2d' && !allow3dSetting) { prefs.mode = '2d'; savePrefs(); }
    if (seedInput) seedInput.value = prefs.seed;
    if (sizeSeg) sizeSeg.querySelectorAll('[data-sm-size]').forEach((b) => b.classList.toggle('active', Number(b.dataset.smSize) === prefs.size));

    function syncVersionWrap() {
      if (!versionSelect) return;
      const wrap = versionSelect.closest ? versionSelect.closest('.cselect') : null;
      if (wrap && typeof wrap._syncSelect === 'function') wrap._syncSelect();
    }

    // 版本下拉：基岩版（最新）/ 本地版本 / Java 正式版·快照·远古版本
    function renderVersionOptions() {
      if (!versionSelect) return;
      const groups = buildVersionGroups(anyLocal);
      const key = resolveVersion(prefs.version).key;
      const has = groups.some((g) => g.items.some((it) => it.key === key));
      if (!has) {
        // 保底：当前偏好版本还不在目录里（例如清单尚未加载）时补上，避免选中项丢失
        const raw = key.replace(/^java:/, '');
        groups.push({
          id: 'java-current',
          label: 'Java 版本（全部）',
          items: [{ key, label: `Java ${raw}`, profile: profileForJavaVersion(raw, '', '') }],
        });
      }
      versionSelect.innerHTML = groups.map((g) => `<optgroup label="${escap(g.label)}">${g.items
        .map((it) => `<option value="${escap(it.key)}">${escap(it.label)}</option>`).join('')}</optgroup>`).join('');
      versionSelect.value = key;
      if (versionSelect.selectedIndex < 0) versionSelect.selectedIndex = 0;
      syncVersionWrap();
    }

    let gl = null;
    let skyProg = null;
    let terrainProg = null;
    let waterProg = null;
    let skyBuf = null;
    let terrPosBuf = null;
    let terrColBuf = null;
    let waterBuf = null;
    let waterKey = '';
    let glLocs = null;
    let terrVerts = 0;
    let waterVerts = 0;
    let markerProg = null;
    let overlayProg = null;
    let markerBuf = null;
    let overlayBuf = null;
    let markerLocs = null;
    let overlayLocs = null;
    let markerVerts = 0;
    let overlayVerts = 0;
    let visibleMarkers = [];
    let hoverMarker = null;
    let selectedMarker = null;
    let tipKey = '';
    let lastProj = null;
    let lastViewM = null;
    let lastFar = VIEW_FAR;
    let lastFogStart = 0;
    let lastFogEnd = 0;
    const hiddenSet = new Set(Array.isArray(prefs.hidden) ? prefs.hidden : []);
    let allow3d = false;
    let webglOk = false;
    let mode3d = false;
    let map2dCtx = null;
    // 2D 视图状态：scale = 每方块像素数；dx/dy = 世界原点 (0,0) 在画布上的位置；t* 为目标状态，anim 时逐帧缓动到目标（平滑缩放 / 复位）
    // 区块范围 N×N 由缩放比例动态决定（放大 → 范围变小，缩小 → 范围变大），span = 视口短边（含 32px 边距）的基准像素
    let view2d = { fit: 1, minScale: 0.02, maxScale: 16, scale: 1, tScale: 1, dx: 0, dy: 0, tdx: 0, tdy: 0, anim: false, cw: 0, ch: 0, span: 320, shown: 0 };
    let drag2d = null;
    let raf2 = 0;
    let last2dTs = 0;
    let pending2d = 0;
    let tileClock = 0;
    const tiles = new Map();            // 2D 瓦片缓存（按世界方块坐标分块）：`${band}:${tx},${tz}` → { canvas, used }
    const slimeChunkMemo = new Map();   // 瓦片着色用的史莱姆区块判定缓存
    const TILE_PX = 32;                 // 每个瓦片 32×32 像素
    const TILE_BANDS = [32, 64, 128, 256, 512, 1024, 2048, 4096, 8192]; // 每瓦片覆盖方块数（32·2^k）
    const TILE_TARGET_PX = TILE_PX;     // 瓦片在屏幕上的边长下限：尽量让 1 个瓦片像素 ≈ 1 屏幕像素（清晰不糊）
    const TILE_BUDGET = 20000;          // 每帧最多采样次数（约 15~20ms，` + "`" + `built===0` + "`" + ` 时至少生成 1 块）
    const TILE_CACHE_MAX = 1800;        // 瓦片缓存上限（LRU 淘汰）
    let current = null;
    let mesh = null;
    let raf = 0;
    let destroyed = false;
    let frames = 0;
    let lastTs = 0;
    let autoRotate = false;
    let error = '';
    let view = { yaw: -0.68, pitch: 0.62, dist: 168, tx: 0, tz: 0, ty: 36 };
    const listeners = [];

    function on(target, type, handler, opts) {
      target.addEventListener(type, handler, opts);
      listeners.push(() => target.removeEventListener(type, handler, opts));
    }

    function toast(title, text) {
      try {
        if (window.Components && window.Components.toast) window.Components.toast({ type: 'success', title, text });
      } catch { /* ignore */ }
    }

    function resetView() {
      if (!current) return;
      const N = current.size;
      view.yaw = -0.68;
      view.pitch = 0.62;
      view.dist = N * 1.3;
      view.tx = 0;
      view.tz = 0;
      view.ty = current.seaLevel + 6;
    }

    // ---------- 2D 区块地图（默认模式）：瓦片金字塔 + 平滑缩放 / 平移 ----------

    function syncModeUI() {
      if (pageEl) {
        pageEl.classList.toggle('mode-3d', mode3d);
        pageEl.classList.toggle('mode-2d', !mode3d);
      }
      if (canvas) canvas.hidden = !mode3d;
      if (canvas2d) canvas2d.hidden = mode3d;
      if (hintEl) {
        hintEl.textContent = mode3d
          ? '左键拖动旋转 · 滚轮缩放 · 右键拖动平移 · 双击重置 · 悬停/点击图钉查看标记'
          : '滚轮缩放调整区块范围（放大变少 / 缩小变多）· 双击恢复 20×20 · 悬停/点击图钉查看标记';
      }
      if (modeSeg) setActiveButton(modeSeg, 'data-sm-mode', mode3d ? '3d' : '2d');
      if (btnReset) btnReset.title = mode3d ? '重置相机视角' : '恢复整图居中显示';
    }

    function mapDims2D() {
      const cw = Math.max(1, (canvas2d && canvas2d.clientWidth) || (stage ? stage.clientWidth : 0) || 720);
      const ch = Math.max(1, (canvas2d && canvas2d.clientHeight) || (stage ? stage.clientHeight : 0) || 480);
      return { cw, ch };
    }

    // 可视基准边长：取视口长边（左右方向铺满整块画布，不留黑边）。
    // 区块范围 N×N = 覆盖整个可视区域所需的正方形边长：默认 20×20 即整幅画面横向恰好看到 20 个区块，
    // 长边方向被地图铺满、短边方向自动裁切（地图始终覆盖全部可见区域）。
    function baseSpan2D() {
      const { cw, ch } = mapDims2D();
      return Math.max(64, Math.max(cw, ch));
    }

    // 当前缩放对应的显示范围（世界方块半径）：随缩放反比变化，夹在 5×5 区块（80 方块）与 512×512 区块（8192 方块）之间。
    // 在 5×5 与 512×512 之间时范围方块正好贴合视口；放大超过 5×5 / 缩小超过 512×512 后范围固定，可继续放大或在方块内拖拽平移。
    function worldHalf2D(sc) {
      const span = view2d.span || baseSpan2D();
      return clamp(span / (2 * Math.max(0.0001, sc)), (CHUNK_MIN * 16) / 2, (CHUNK_MAX * 16) / 2);
    }

    // 由缩放比例换算区块范围 N（N×N 区块，5..512）：放大 → 范围变小，缩小 → 范围变大
    function rangeFromScale(sc) {
      const span = view2d.span || baseSpan2D();
      return clamp(Math.round(span / (Math.max(0.0001, sc) * 16)), CHUNK_MIN, CHUNK_MAX);
    }

    // 某个区块范围 N×N 整图贴合视口时的缩放比例
    function fitScaleForRange(n) {
      const span = view2d.span || baseSpan2D();
      return clamp(span / (clampChunks(n) * 16), view2d.minScale || 0.01, view2d.maxScale || 16);
    }

    // 平移限位：dx/dy 是世界原点 (0,0) 在画布上的位置；范围方块比视口小时居中，否则不允许拖出方块外
    function clampPan2D(sc, dx, dy) {
      if (!current) return [dx, dy];
      const { cw, ch } = mapDims2D();
      const half = worldHalf2D(sc) * sc;
      if (half * 2 <= cw) dx = cw / 2; else dx = clamp(dx, cw - half, half);
      if (half * 2 <= ch) dy = ch / 2; else dy = clamp(dy, ch - half, half);
      return [dx, dy];
    }

    function computeFit2D() {
      if (!current || !canvas2d) return;
      const span = baseSpan2D();
      const fitAll = span / (CHUNK_MAX * 16);
      const fitMin = span / (CHUNK_MIN * 16);
      view2d.span = span;
      view2d.fit = span / (CHUNK_DEFAULT * 16); // 默认 20×20 范围贴合视口时的缩放（基准）
      // 缩小下限 = 512×512 整幅范围恰好铺满视口长边（任何缩放级别地图都覆盖整块画布，不留黑边）
      view2d.minScale = Math.max(0.004, fitAll);
      view2d.maxScale = Math.max(16, fitMin * 3);
    }

    // 直接切到某个区块范围的整图贴合视图（换种子 / 换版本 / 首屏）
    function snapViewToRange2D(n) {
      if (!current || !canvas2d) return;
      computeFit2D();
      const { cw, ch } = mapDims2D();
      const sc = fitScaleForRange(n);
      view2d.scale = sc;
      view2d.tScale = sc;
      view2d.dx = view2d.tdx = cw / 2;
      view2d.dy = view2d.tdy = ch / 2;
      view2d.anim = false;
    }

    // 重置视图：平滑回到默认 20×20 区块并居中；immediate=true 直接到位
    function reset2D(immediate) {
      if (!current || !canvas2d) return;
      computeFit2D();
      const { cw, ch } = mapDims2D();
      const sc = fitScaleForRange(CHUNK_DEFAULT);
      view2d.tScale = sc;
      view2d.tdx = cw / 2;
      view2d.tdy = ch / 2;
      if (immediate) {
        view2d.scale = sc;
        view2d.dx = cw / 2;
        view2d.dy = ch / 2;
        view2d.anim = false;
      } else {
        view2d.anim = true;
        request2D();
      }
    }

    // 当前区块范围（仅内部记录，HUD 与统计卡在缩放停下后更新；页面上不再有单独的范围读数块）
    function syncRangeLabel(n) {
      const v = clampChunks(n);
      if (view2d.shown === v) return;
      view2d.shown = v;
    }

    // 提交区块范围：按新范围重建标记 / 图例 / 统计（瓦片按世界坐标缓存、采样器不变，无需清空）
    function commitRange2D(n) {
      const v = clamp(Math.round(Number(n)) || CHUNK_DEFAULT, CHUNK_MIN, CHUNK_MAX);
      if (prefs.chunks !== v) { prefs.chunks = v; savePrefs(); }
      syncRangeLabel(v);
      if (!current || mode3d || (current.is2dMap && current.chunks === v)) return;
      const t0 = (window.performance && performance.now) ? performance.now() : Date.now();
      const meta = findVersionMeta(prefs.version);
      current = createMap({ seed: prefs.seed, profile: meta.profile, chunks: v, label: meta.label });
      current.elapsed = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
      hoverMarker = null;
      selectedMarker = null;
      tipKey = '';
      rebuildMarkers();
      updateInfo();
      updateTip(true);
    }

    // 缩放 / 复位动画结束：把当前缩放对应的区块范围落盘并刷新
    function settle2D() {
      if (!current || mode3d) return;
      commitRange2D(rangeFromScale(view2d.tScale || view2d.scale));
      updateTip(false);
    }

    function projectMarker2d(m) {
      if (!current || !canvas2d) return null;
      // 标记的 m.x / m.z 就是以地图中心（世界原点）为基准的世界方块坐标
      return { x: view2d.dx + m.x * view2d.scale, y: view2d.dy + m.z * view2d.scale };
    }

    function pickMarker2d(cssX, cssY) {
      let best = null;
      let bestD = 9999;
      for (let i = 0; i < visibleMarkers.length; i += 1) {
        const m = visibleMarkers[i];
        if (m.shape === 3) continue;
        const s = projectMarker2d(m);
        if (!s) continue;
        const d = Math.hypot(s.x - cssX, s.y - cssY);
        const r = m.shape === 2 ? 13 : 11;
        if (d <= r && d < bestD) { best = m; bestD = d; }
      }
      return best;
    }

    // 选瓦片档位：让每块瓦片在屏幕上约 96–192 像素宽
    function pickBand2D(scale) {
      for (let i = 0; i < TILE_BANDS.length; i += 1) {
        if (TILE_BANDS[i] * scale >= TILE_TARGET_PX) return TILE_BANDS[i];
      }
      return TILE_BANDS[TILE_BANDS.length - 1];
    }

    function touchTile(t) { tileClock += 1; t.used = tileClock; }

    function trimTileCache() {
      if (tiles.size <= TILE_CACHE_MAX) return;
      const entries = Array.from(tiles.entries()).sort((a, b) => a[1].used - b[1].used);
      const drop = Math.min(entries.length, Math.max(64, Math.floor(TILE_CACHE_MAX * 0.15)));
      for (let i = 0; i < drop; i += 1) tiles.delete(entries[i][0]);
    }

    function slimeAt2D(g, wx, wz) {
      const cx = Math.floor(wx / 16);
      const cz = Math.floor(wz / 16);
      const k = cx + ',' + cz;
      let v = slimeChunkMemo.get(k);
      if (v === undefined) {
        v = isSlimeChunk(g.seedInfo.seed64, cx, cz) ? 1 : 0;
        if (slimeChunkMemo.size > 80000) slimeChunkMemo.clear();
        slimeChunkMemo.set(k, v);
      }
      return v;
    }

    // 生成一块瓦片：以世界方块坐标 (tx·band, tz·band) 为左上角的 band×band 方块区域，32×32 像素，每个像素直接按「群系纯色」上色（Chunkbase 风格：不做高程明暗、不做颜色平均）。
    // 每像素代表 step = band / 32 个方块；粗档位对像素内多个采样点做「多数表决」只取出现最多的群系，
    // 颜色仍是群系原色，所以边界清晰、不发糊。
    function buildTile2D(g, band, tx, tz) {
      if (typeof document === 'undefined') return null;
      const S = TILE_PX;
      const cv = document.createElement('canvas');
      cv.width = S;
      cv.height = S;
      const c2 = cv.getContext('2d');
      if (!c2) return null;
      const img = c2.createImageData(S, S);
      const data = img.data;
      const sampler = g.sampler;
      const step = band / S;
      const ss = band >= 2048 ? 3 : (band >= 64 ? 2 : 1);
      const bx0 = tx * band;
      const bz0 = tz * band;
      const showSlime = !hiddenSet.has('slime');
      const votes = new Array(9);
      for (let j = 0; j < S; j += 1) {
        for (let i = 0; i < S; i += 1) {
          let n = 0;
          for (let sy = 0; sy < ss; sy += 1) {
            for (let sx = 0; sx < ss; sx += 1) {
              const lx = bx0 + (i + (sx + 0.5) / ss) * step;
              const lz = bz0 + (j + (sy + 0.5) / ss) * step;
              // 直接按世界方块坐标采样（不夹取）：同一方块在任何缩放 / 区块范围下群系一致
              votes[n] = sampler.sample(lx, lz) >> 8;
              n += 1;
            }
          }
          // 多数表决：取像素范围内出现最多的群系（并列取先出现的）
          let bestBi = votes[0];
          let bestN = 0;
          for (let a = 0; a < n; a += 1) {
            let cnt = 0;
            for (let b = 0; b < n; b += 1) if (votes[b] === votes[a]) cnt += 1;
            if (cnt > bestN) { bestN = cnt; bestBi = votes[a]; }
          }
          const rgb = BIOME_RGB[bestBi];
          let r = rgb[0];
          let gg = rgb[1];
          let b = rgb[2];
          if (showSlime) {
            const lx = bx0 + (i + 0.5) * step;
            const lz = bz0 + (j + 0.5) * step;
            if (slimeAt2D(g, lx, lz)) {
              r = r * 0.55 + 76 * 0.45;
              gg = gg * 0.55 + 207 * 0.45;
              b = b * 0.55 + 90 * 0.45;
            }
          }
          const o = (j * S + i) * 4;
          data[o] = Math.round(r);
          data[o + 1] = Math.round(gg);
          data[o + 2] = Math.round(b);
          data[o + 3] = 255;
        }
      }
      c2.putImageData(img, 0, 0);
      return cv;
    }

    // 缺失瓦片时找已缓存的更粗档位祖先瓦片先放大垫底，避免空白闪烁
    function ancestorTile2D(band, tx, tz) {
      let b = band;
      let x = tx;
      let z = tz;
      let rel = 1;
      for (let guard = 0; guard < TILE_BANDS.length; guard += 1) {
        const i = TILE_BANDS.indexOf(b);
        if (i < 0 || i >= TILE_BANDS.length - 1) break;
        b = TILE_BANDS[i + 1];
        x = Math.floor(x / 2);
        z = Math.floor(z / 2);
        rel *= 2;
        const t = tiles.get(b + ':' + x + ',' + z);
        if (t) return { tile: t, rel };
      }
      return null;
    }

    function draw2D() {
      pending2d = 0;
      if (!canvas2d || mode3d || !current) return 0;
      if (!map2dCtx) map2dCtx = canvas2d.getContext('2d');
      const ctx = map2dCtx;
      if (!ctx) return 0;
      const { cw, ch } = mapDims2D();
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      const pw = Math.max(1, Math.round(cw * dpr));
      const ph = Math.max(1, Math.round(ch * dpr));
      if (canvas2d.width !== pw || canvas2d.height !== ph) { canvas2d.width = pw; canvas2d.height = ph; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#14251b';
      ctx.fillRect(0, 0, cw, ch);
      const g = current;
      const scale = view2d.scale;
      const ox = view2d.dx;             // 世界原点 (0,0) 在画布上的位置
      const oy = view2d.dy;
      const half = worldHalf2D(scale);  // 当前显示范围的世界方块半径（由缩放决定，5×5–512×512 区块）
      const S = half * 2;
      const x0 = ox - half * scale;
      const y0 = oy - half * scale;
      const side = S * scale;
      view2d.cw = cw;
      view2d.ch = ch;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.fillRect(x0 - 1, y0 - 1, side + 2, side + 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, side, side);
      ctx.clip();
      const visL = Math.max(-half, (0 - ox) / scale);
      const visT = Math.max(-half, (0 - oy) / scale);
      const visR = Math.min(half, (cw - ox) / scale);
      const visB = Math.min(half, (ch - oy) / scale);
      if (S > 0 && visR > visL && visB > visT) {
        const band = pickBand2D(scale);
        // 瓦片按世界方块坐标分块：屏幕位置取整到 CSS 像素 + 关闭插值，相邻瓦片严丝合缝，像素风格清晰不糊
        const X = (blocks) => Math.round(ox + blocks * scale);
        const Y = (blocks) => Math.round(oy + blocks * scale);
        const tx0 = Math.floor(visL / band);
        const tx1 = Math.floor((visR - 1e-6) / band);
        const tz0 = Math.floor(visT / band);
        const tz1 = Math.floor((visB - 1e-6) / band);
        const missing = [];
        const cxMid = (tx0 + tx1) / 2;
        const czMid = (tz0 + tz1) / 2;
        ctx.imageSmoothingEnabled = false;
        for (let tz = tz0; tz <= tz1; tz += 1) {
          for (let tx = tx0; tx <= tx1; tx += 1) {
            const key = band + ':' + tx + ',' + tz;
            const tile = tiles.get(key);
            const dx = X(tx * band);
            const dy = Y(tz * band);
            const dw = X((tx + 1) * band) - dx;
            const dh = Y((tz + 1) * band) - dy;
            if (dw <= 0 || dh <= 0) continue;
            if (tile) {
              touchTile(tile);
              ctx.drawImage(tile.canvas, dx, dy, dw, dh);
            } else {
              const anc = ancestorTile2D(band, tx, tz);
              if (anc) {
                const sub = TILE_PX / anc.rel;
                const sx = (tx - Math.floor(tx / anc.rel) * anc.rel) * sub;
                const sy = (tz - Math.floor(tz / anc.rel) * anc.rel) * sub;
                ctx.drawImage(anc.tile.canvas, sx, sy, sub, sub, dx, dy, dw, dh);
              }
              missing.push({ tx, tz, dx, dy, dw, dh, d: Math.abs(tx - cxMid) + Math.abs(tz - czMid) });
            }
          }
        }
        if (missing.length) {
          // 离视口中心近的瓦片先生成，每帧限制采样预算保证缩放 / 拖拽始终流畅
          missing.sort((a, b) => a.d - b.d);
          let budget = TILE_BUDGET;
          const cost = TILE_PX * TILE_PX * (band >= 2048 ? 9 : (band >= 64 ? 4 : 1));
          let built = 0;
          for (let i = 0; i < missing.length; i += 1) {
            if (built > 0 && budget < cost) break;
            budget -= cost;
            const m = missing[i];
            const cv = buildTile2D(g, band, m.tx, m.tz);
            if (!cv) break;
            const t = { canvas: cv, used: 0 };
            touchTile(t);
            tiles.set(band + ':' + m.tx + ',' + m.tz, t);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(cv, m.dx, m.dy, m.dw, m.dh);
            built += 1;
          }
          pending2d = missing.length - built;
          if (tiles.size > TILE_CACHE_MAX) trimTileCache();
        }
      }
      // 区块网格（每 16 方块 = 1 区块），放大到每区块 ≥ 14 像素才显示
      if (scale * 16 >= 14) {
        // 区块边界对齐世界坐标的 16 方块网格（缩放 / 换范围时网格位置保持稳定）
        const cA = Math.max(Math.ceil(-half / 16), Math.floor(visL / 16)) * 16;
        const cB = Math.min(Math.floor(half / 16), Math.ceil(visR / 16)) * 16;
        const rA = Math.max(Math.ceil(-half / 16), Math.floor(visT / 16)) * 16;
        const rB = Math.min(Math.floor(half / 16), Math.ceil(visB / 16)) * 16;
        ctx.save();
        ctx.beginPath();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        for (let c = cA; c <= cB; c += 16) {
          const px = Math.round(ox + c * scale) + 0.5;
          ctx.moveTo(px, y0);
          ctx.lineTo(px, y0 + side);
        }
        for (let r = rA; r <= rB; r += 16) {
          const py = Math.round(oy + r * scale) + 0.5;
          ctx.moveTo(x0, py);
          ctx.lineTo(x0 + side, py);
        }
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
      // 地图边框
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(side), Math.round(side));
      // 结构标记图钉（只画视口内的）
      const activeM = hoverMarker || selectedMarker;
      for (let i = 0; i < visibleMarkers.length; i += 1) {
        const m = visibleMarkers[i];
        if (m.shape === 3) continue;
        const p = projectMarker2d(m);
        if (!p) continue;
        if (p.x < -16 || p.y < -16 || p.x > cw + 16 || p.y > ch + 16) continue;
        const big = m === activeM;
        const r = (m.shape === 2 ? 6.8 : m.shape === 1 ? 4.8 : 5.2) + (big ? 2.6 : 0);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.beginPath();
        if (m.shape === 1) {
          ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0); ctx.closePath();
        } else if (m.shape === 2) {
          for (let k = 0; k < 10; k += 1) {
            const rad = (k % 2) ? r * 0.46 : r;
            const a = -Math.PI / 2 + k * Math.PI / 5;
            const fx = Math.cos(a) * rad;
            const fy = Math.sin(a) * rad;
            if (k === 0) ctx.moveTo(fx, fy); else ctx.lineTo(fx, fy);
          }
          ctx.closePath();
        } else {
          ctx.arc(0, 0, r, 0, Math.PI * 2);
        }
        ctx.fillStyle = m.color;
        ctx.fill();
        ctx.lineWidth = big ? 2.2 : 1.5;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        ctx.stroke();
        ctx.restore();
      }
      frames += 1;
      if (pending2d > 0) request2D();
      return pending2d;
    }

    // 2D 动画循环：平滑缩放 / 平移动画逐帧缓动到目标状态（指数缓动，帧率无关）
    function request2D() {
      if (raf2 || destroyed || mode3d || !current) return;
      raf2 = requestAnimationFrame(frame2d);
    }

    function frame2d(ts) {
      raf2 = 0;
      if (destroyed || mode3d || !current) return;
      const now = typeof ts === 'number' ? ts : ((window.performance && performance.now) ? performance.now() : Date.now());
      let moving = false;
      let settled = false;
      if (view2d.anim) {
        const dt = Math.min(80, Math.max(4, now - (last2dTs || now - 16)));
        const k = 1 - Math.exp(-dt / 72);
        view2d.scale += (view2d.tScale - view2d.scale) * k;
        view2d.dx += (view2d.tdx - view2d.dx) * k;
        view2d.dy += (view2d.tdy - view2d.dy) * k;
        const near = Math.abs(view2d.tScale - view2d.scale) <= view2d.tScale * 0.0008
          && Math.abs(view2d.tdx - view2d.dx) < 0.08 && Math.abs(view2d.tdy - view2d.dy) < 0.08;
        if (near) {
          view2d.scale = view2d.tScale;
          view2d.dx = view2d.tdx;
          view2d.dy = view2d.tdy;
          view2d.anim = false;
          settled = true;
        } else moving = true;
      }
      last2dTs = now;
      draw2D();
      if (settled) settle2D();
      if (moving) request2D();
    }

    function switchMode(want3d) {
      if (want3d === mode3d) return;
      if (want3d && !allow3d) {
        toast('3D 地形预览未开启', allow3dSetting ? '当前环境不支持 WebGL，已使用 2D 地图' : '请在 设置 → 更多 → 实验性 中开启种子地图 3D 预览');
        if (modeSeg) setActiveButton(modeSeg, 'data-sm-mode', '2d');
        return;
      }
      mode3d = want3d;
      autoRotate = false;
      if (btnAuto) btnAuto.classList.remove('active');
      hoverMarker = null;
      selectedMarker = null;
      tipKey = '';
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (raf2) { cancelAnimationFrame(raf2); raf2 = 0; }
      syncModeUI();
      regenerate();
      if (mode3d && !raf) raf = requestAnimationFrame(frame);
    }

    function initGL() {
      try {
        gl = canvas.getContext('webgl', { antialias: true, alpha: false, depth: true })
          || canvas.getContext('experimental-webgl', { antialias: true, alpha: false, depth: true });
      } catch { gl = null; }
      if (!gl) return false;
      try {
        skyProg = createProgram(gl, SKY_VS, SKY_FS);
        terrainProg = createProgram(gl, TERRAIN_VS, TERRAIN_FS);
        waterProg = createProgram(gl, WATER_VS, WATER_FS);
        markerProg = createProgram(gl, MARKER_VS, MARKER_FS);
        overlayProg = createProgram(gl, OVERLAY_VS, OVERLAY_FS);
        skyBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
        terrPosBuf = gl.createBuffer();
        terrColBuf = gl.createBuffer();
        waterBuf = gl.createBuffer();
        markerBuf = gl.createBuffer();
        overlayBuf = gl.createBuffer();
        glLocs = {
          sky: {
            aPos: gl.getAttribLocation(skyProg, 'aPos'),
            uTop: gl.getUniformLocation(skyProg, 'uTop'),
            uBottom: gl.getUniformLocation(skyProg, 'uBottom'),
          },
          terrain: {
            aPos: gl.getAttribLocation(terrainProg, 'aPos'),
            aCol: gl.getAttribLocation(terrainProg, 'aCol'),
            uProj: gl.getUniformLocation(terrainProg, 'uProj'),
            uView: gl.getUniformLocation(terrainProg, 'uView'),
            uFog: gl.getUniformLocation(terrainProg, 'uFog'),
            uFogStart: gl.getUniformLocation(terrainProg, 'uFogStart'),
            uFogEnd: gl.getUniformLocation(terrainProg, 'uFogEnd'),
          },
          water: {
            aPos: gl.getAttribLocation(waterProg, 'aPos'),
            uProj: gl.getUniformLocation(waterProg, 'uProj'),
            uView: gl.getUniformLocation(waterProg, 'uView'),
            uTime: gl.getUniformLocation(waterProg, 'uTime'),
            uFog: gl.getUniformLocation(waterProg, 'uFog'),
            uDeep: gl.getUniformLocation(waterProg, 'uDeep'),
            uLight: gl.getUniformLocation(waterProg, 'uLight'),
            uFogStart: gl.getUniformLocation(waterProg, 'uFogStart'),
            uFogEnd: gl.getUniformLocation(waterProg, 'uFogEnd'),
          },
          marker: {
            aCenter: gl.getAttribLocation(markerProg, 'aCenter'),
            aCorner: gl.getAttribLocation(markerProg, 'aCorner'),
            aColor: gl.getAttribLocation(markerProg, 'aColor'),
            aSize: gl.getAttribLocation(markerProg, 'aSize'),
            aShape: gl.getAttribLocation(markerProg, 'aShape'),
            uProj: gl.getUniformLocation(markerProg, 'uProj'),
            uView: gl.getUniformLocation(markerProg, 'uView'),
            uCanvas: gl.getUniformLocation(markerProg, 'uCanvas'),
            uDpr: gl.getUniformLocation(markerProg, 'uDpr'),
          },
          overlay: {
            aPos: gl.getAttribLocation(overlayProg, 'aPos'),
            uProj: gl.getUniformLocation(overlayProg, 'uProj'),
            uView: gl.getUniformLocation(overlayProg, 'uView'),
            uColor: gl.getUniformLocation(overlayProg, 'uColor'),
            uFog: gl.getUniformLocation(overlayProg, 'uFog'),
            uAlpha: gl.getUniformLocation(overlayProg, 'uAlpha'),
            uFogStart: gl.getUniformLocation(overlayProg, 'uFogStart'),
            uFogEnd: gl.getUniformLocation(overlayProg, 'uFogEnd'),
          },
        };
        markerLocs = glLocs.marker;
        overlayLocs = glLocs.overlay;
        return true;
      } catch (err) {
        error = String((err && err.message) || err);
        gl = null;
        return false;
      }
    }

    function uploadMesh() {
      if (!gl || !current || !mesh) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, terrPosBuf);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.pos, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, terrColBuf);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.col, gl.STATIC_DRAW);
      terrVerts = mesh.vertexCount;
      const key = `${current.size}:${current.seaLevel}`;
      if (waterKey !== key) {
        waterKey = key;
        const water = buildWaterMesh(current.size, current.seaLevel);
        gl.bindBuffer(gl.ARRAY_BUFFER, waterBuf);
        gl.bufferData(gl.ARRAY_BUFFER, water, gl.STATIC_DRAW);
        waterVerts = water.length / 3;
      }
    }

    function syncCanvasSize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(stage.clientWidth * dpr));
      const h = Math.max(1, Math.round(stage.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        return true;
      }
      return false;
    }

    function bindAttr(progLoc, size, buf) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(progLoc);
      gl.vertexAttribPointer(progLoc, size, gl.FLOAT, false, 0, 0);
    }

    function disableAttribs() {
      for (let i = 0; i < 8; i += 1) gl.disableVertexAttribArray(i);
    }

    function cameraVectors() {
      const cp = Math.cos(view.pitch);
      const sp = Math.sin(view.pitch);
      const sy = Math.sin(view.yaw);
      const cy = Math.cos(view.yaw);
      const eye = [
        view.tx + cp * sy * view.dist,
        view.ty + sp * view.dist,
        view.tz + cp * cy * view.dist,
      ];
      return { eye, target: [view.tx, view.ty, view.tz] };
    }

    // ---------- 结构标记 / 史莱姆区块图层 ----------

    function rebuildMarkers() {
      visibleMarkers = current ? current.markers.filter((m) => !hiddenSet.has(m.type)) : [];
      if (selectedMarker && visibleMarkers.indexOf(selectedMarker) === -1) selectedMarker = null;
      if (hoverMarker && visibleMarkers.indexOf(hoverMarker) === -1) hoverMarker = null;
      if (!mode3d) {
        renderChips();
        draw2D();
        return;
      }
      if (!gl || !markerProg || !markerBuf) {
        markerVerts = 0;
        renderChips();
        return;
      }
      const active = hoverMarker || selectedMarker;
      const corners = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1];
      const arr = [];
      for (let i = 0; i < visibleMarkers.length; i += 1) {
        const m = visibleMarkers[i];
        if (m.shape === 3) continue;
        const rgb = hexRgb(m.color);
        const base = m.shape === 2 ? 11 : 8.5;
        const size = m === active ? base + 3.5 : base;
        for (let k = 0; k < 12; k += 2) {
          arr.push(m.x, m.y, m.z, corners[k], corners[k + 1], rgb[0], rgb[1], rgb[2], size, m.shape);
        }
      }
      const data = new Float32Array(arr);
      gl.bindBuffer(gl.ARRAY_BUFFER, markerBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      markerVerts = data.length / 10;
      renderChips();
    }

    function rebuildOverlay() {
      overlayVerts = 0;
      if (!mode3d || !gl || !overlayProg || !overlayBuf || !current) return;
      if (hiddenSet.has('slime')) return;
      const data = buildSlimeMesh(current);
      if (!data.length) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, overlayBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      overlayVerts = data.length / 3;
    }

    function renderChips() {
      if (!chipsEl) return;
      const counts = {};
      if (current) current.markers.forEach((m) => { counts[m.type] = (counts[m.type] || 0) + 1; });
      chipsEl.innerHTML = MARKERS.map((d) => {
        const n = d.overlay ? (current ? (current.chunks ? current.slimeChunks : current.slimeCount) : 0) : (counts[d.key] || 0);
        const on = !hiddenSet.has(d.key);
        return `<button type="button" class="sm-mchip${on ? '' : ' off'}${n ? '' : ' zero'}" data-mk="${d.key}" title="${escap(d.name)}：${escap(d.note || '')}"><img class="sm-mchip-ico" src="assets/markers/${d.key}.png" alt="" draggable="false"><span>${escap(d.name)}</span><em>${n}</em></button>`;
      }).join('');
    }

    function persistHidden() {
      prefs.hidden = Array.from(hiddenSet);
      savePrefs();
    }

    // hidden 为 true 表示隐藏；省略时切换当前状态
    function toggleType(key, hidden) {
      if (!MARKERS_BY_KEY[key] || key === 'spawn') return;
      const nextHidden = hidden === undefined ? !hiddenSet.has(key) : Boolean(hidden);
      if (nextHidden) hiddenSet.add(key); else hiddenSet.delete(key);
      persistHidden();
      if (nextHidden) {
        if (hoverMarker && hoverMarker.type === key) hoverMarker = null;
        if (selectedMarker && selectedMarker.type === key) selectedMarker = null;
      }
      // 史莱姆图层直接烘焙在瓦片像素里，切换时需要清掉瓦片缓存重画
      if (key === 'slime') tiles.clear();
      rebuildMarkers();
      rebuildOverlay();
      updateInfo();
      updateTip(true);
    }

    function projectMarker(m) {
      if (!lastViewM || !lastProj) return null;
      const mv = lastViewM;
      const pr = lastProj;
      const vx = mv[0] * m.x + mv[4] * m.y + mv[8] * m.z + mv[12];
      const vy = mv[1] * m.x + mv[5] * m.y + mv[9] * m.z + mv[13];
      const vz = mv[2] * m.x + mv[6] * m.y + mv[10] * m.z + mv[14];
      const vw = mv[3] * m.x + mv[7] * m.y + mv[11] * m.z + mv[15];
      const cx = pr[0] * vx + pr[4] * vy + pr[8] * vz + pr[12] * vw;
      const cy = pr[1] * vx + pr[5] * vy + pr[9] * vz + pr[13] * vw;
      const cw = pr[3] * vx + pr[7] * vy + pr[11] * vz + pr[15] * vw;
      if (cw <= 0.0001) return null;
      const nx = cx / cw;
      const ny = cy / cw;
      if (nx < -1.3 || nx > 1.3 || ny < -1.3 || ny > 1.3) return null;
      return { x: (nx * 0.5 + 0.5) * canvas.clientWidth, y: (0.5 - ny * 0.5) * canvas.clientHeight };
    }

    function pickMarker(cssX, cssY) {
      let best = null;
      let bestD = 9999;
      for (let i = 0; i < visibleMarkers.length; i += 1) {
        const m = visibleMarkers[i];
        if (m.shape === 3) continue;
        const s = projectMarker(m);
        if (!s) continue;
        const d = Math.hypot(s.x - cssX, s.y - cssY);
        const r = m.shape === 2 ? 15 : 12;
        if (d <= r && d < bestD) { best = m; bestD = d; }
      }
      return best;
    }

    function tipHtml(m, pinned) {
      const kind = m.deep ? '地下结构' : (m.type === 'spawn' ? '出生点' : '地表结构');
      const sub = m.sub ? `${m.sub} · ${m.biomeName}` : m.biomeName;
      return `<div class="sm-tip-head"><img class="sm-tip-ico" src="assets/markers/${m.type}.png" alt="" draggable="false"><span>${escap(m.name)}</span></div>`
        + `<div class="sm-tip-sub">${escap(sub)}</div>`
        + `<div class="sm-tip-meta">X ${Math.round(m.x)} · Z ${Math.round(m.z)} · 地表 Y ${m.ground}<br>${escap(kind)}${pinned ? ' · <span class="sm-tip-pin">已固定</span>' : ''}</div>`
        + (m.note ? `<div class="sm-tip-meta">${escap(m.note)}</div>` : '');
    }

    function updateTip(force) {
      if (!tipEl) return;
      const m = hoverMarker || selectedMarker;
      if (!m) {
        if (!tipEl.hidden) tipEl.hidden = true;
        return;
      }
      const s = mode3d ? projectMarker(m) : projectMarker2d(m);
      if (!s) {
        if (!tipEl.hidden) tipEl.hidden = true;
        return;
      }
      const pinned = Boolean(selectedMarker && m === selectedMarker && m !== hoverMarker);
      const key = `${m.type}|${m.col}|${m.row}|${pinned ? 1 : 0}`;
      if (force || key !== tipKey) {
        tipKey = key;
        tipEl.innerHTML = tipHtml(m, pinned);
      }
      tipEl.hidden = false;
      const tw = tipEl.offsetWidth;
      const th = tipEl.offsetHeight;
      const sw = stage.clientWidth;
      const sh = stage.clientHeight;
      const left = Math.round(Math.min(sw - tw - 6, Math.max(6, s.x - tw / 2)));
      let top = Math.round(s.y - th - 16);
      if (top < 6) top = Math.round(Math.min(sh - th - 6, s.y + 18));
      tipEl.style.left = `${left}px`;
      tipEl.style.top = `${Math.max(6, top)}px`;
    }

    function draw(ts) {
      if (destroyed || !mode3d || !gl || !glLocs || !terrVerts) return;
      if (gl.isContextLost && gl.isContextLost()) return;
      syncCanvasSize();
      const w = canvas.width;
      const h = canvas.height;
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.83, 0.9, 0.94, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const cam = cameraVectors();
      // 默认渲染距离「伪无限」：地形范围有限，但远裁剪面放到 1e6，任何缩放 / 采样范围都不会裁掉远处地形
      lastFar = VIEW_FAR;
      const proj = mat4Perspective((42 * Math.PI) / 180, w / Math.max(1, h), 0.5, lastFar);
      const mview = mat4LookAt(cam.eye, cam.target, [0, 1, 0]);
      lastProj = proj;
      lastViewM = mview;
      const seconds = ts / 1000;
      const N = current ? current.size : 128;
      // 雾的起止同样推到地图最远角之外（最大缩放 / 最大采样范围也够不到），整张地表始终完整清晰
      const fogStart = view.dist + N * 5;
      const fogEnd = view.dist + N * 10;
      lastFogStart = fogStart;
      lastFogEnd = fogEnd;

      // 天空渐变
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      gl.useProgram(skyProg);
      disableAttribs();
      bindAttr(glLocs.sky.aPos, 2, skyBuf);
      gl.uniform3f(glLocs.sky.uTop, 0.66, 0.8, 0.9);
      gl.uniform3f(glLocs.sky.uBottom, 0.93, 0.95, 0.93);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.depthMask(true);

      // 地形
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      gl.useProgram(terrainProg);
      disableAttribs();
      bindAttr(glLocs.terrain.aPos, 3, terrPosBuf);
      bindAttr(glLocs.terrain.aCol, 3, terrColBuf);
      gl.uniformMatrix4fv(glLocs.terrain.uProj, false, proj);
      gl.uniformMatrix4fv(glLocs.terrain.uView, false, mview);
      gl.uniform3f(glLocs.terrain.uFog, 0.85, 0.91, 0.94);
      gl.uniform1f(glLocs.terrain.uFogStart, fogStart);
      gl.uniform1f(glLocs.terrain.uFogEnd, fogEnd);
      gl.drawArrays(gl.TRIANGLES, 0, terrVerts);

      // 史莱姆区块覆盖层（半透明绿块，贴在地表上方）
      if (overlayVerts && overlayProg) {
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(overlayProg);
        disableAttribs();
        bindAttr(glLocs.overlay.aPos, 3, overlayBuf);
        gl.uniformMatrix4fv(glLocs.overlay.uProj, false, proj);
        gl.uniformMatrix4fv(glLocs.overlay.uView, false, mview);
        gl.uniform3f(glLocs.overlay.uColor, 0.2, 0.82, 0.34);
        gl.uniform1f(glLocs.overlay.uAlpha, 0.44);
        gl.uniform3f(glLocs.overlay.uFog, 0.85, 0.91, 0.94);
        gl.uniform1f(glLocs.overlay.uFogStart, fogStart);
        gl.uniform1f(glLocs.overlay.uFogEnd, fogEnd);
        gl.drawArrays(gl.TRIANGLES, 0, overlayVerts);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }

      // 水面（半透明，不写深度）
      if (waterVerts) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.useProgram(waterProg);
        disableAttribs();
        bindAttr(glLocs.water.aPos, 3, waterBuf);
        gl.uniformMatrix4fv(glLocs.water.uProj, false, proj);
        gl.uniformMatrix4fv(glLocs.water.uView, false, mview);
        gl.uniform1f(glLocs.water.uTime, seconds);
        gl.uniform3f(glLocs.water.uFog, 0.85, 0.91, 0.94);
        gl.uniform3f(glLocs.water.uDeep, 0.2, 0.45, 0.72);
        gl.uniform3f(glLocs.water.uLight, 0.42, 0.7, 0.9);
        gl.uniform1f(glLocs.water.uFogStart, fogStart);
        gl.uniform1f(glLocs.water.uFogEnd, fogEnd);
        gl.drawArrays(gl.TRIANGLES, 0, waterVerts);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }

      // 结构标记图钉：不写深度、始终显示在最上层，屏幕空间恒定像素大小
      if (markerVerts && markerProg && markerLocs) {
        gl.disable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(markerProg);
        disableAttribs();
        const stride = 10 * 4;
        gl.bindBuffer(gl.ARRAY_BUFFER, markerBuf);
        const setA = (loc, n, off) => {
          if (loc === undefined || loc === null || loc < 0) return;
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, off * 4);
        };
        setA(markerLocs.aCenter, 3, 0);
        setA(markerLocs.aCorner, 2, 3);
        setA(markerLocs.aColor, 3, 5);
        setA(markerLocs.aSize, 1, 8);
        setA(markerLocs.aShape, 1, 9);
        gl.uniformMatrix4fv(markerLocs.uProj, false, proj);
        gl.uniformMatrix4fv(markerLocs.uView, false, mview);
        gl.uniform2f(markerLocs.uCanvas, w, h);
        gl.uniform1f(markerLocs.uDpr, w / Math.max(1, canvas.clientWidth));
        gl.drawArrays(gl.TRIANGLES, 0, markerVerts);
        gl.disable(gl.BLEND);
      }
      gl.disable(gl.DEPTH_TEST);
    }

    function frame(ts) {
      if (destroyed || !mode3d) { raf = 0; return; }
      const dt = lastTs ? Math.min(0.06, (ts - lastTs) / 1000) : 0;
      lastTs = ts;
      if (autoRotate) view.yaw += dt * 0.16;
      draw(ts);
      if (hoverMarker || selectedMarker) updateTip(false);
      frames += 1;
      raf = requestAnimationFrame(frame);
    }

    function updateInfo() {
      if (!current) return;
      const g = current;
      const seedShow = `种子「${clipText(g.seedInfo.raw)}」`;
      if (hudEl) {
        const dims = g.chunks ? `${g.chunks}×${g.chunks} 区块（${g.chunks * g.chunks} 块）` : `${g.size}×${g.size}`;
        hudEl.innerHTML = `<span class="sm-hud-strong">${escap(seedShow)}</span><span class="sm-hud-dot"></span><span>${escap(g.profileLabel)}</span><span class="sm-hud-dot"></span><span>${dims}</span><span class="sm-hud-dot"></span><span>标记 ${g.markers.length}</span>`;
      }
      if (legendEl) {
        legendEl.innerHTML = g.legend.slice(0, 6).map((b) => `<span class="sm-legend-item"><i style="background:${b.color}"></i>${escap(b.name)} ${b.pct}%</span>`).join('');
      }
      if (statsEl) {
        const water = g.stats.waterPct;
        const tris = mesh ? Math.round(mesh.triangleCount / 100) / 10 : 0;
        const surface = g.markers.filter((m) => m.shape !== 1 && m.type !== 'spawn').length;
        const under = g.markers.filter((m) => m.shape === 1).length;
        const cards = [
          ['最高海拔', `Y ${g.stats.maxHeight}`, g.is2dMap ? `粗采样估算 · 最低 Y ${g.stats.minHeight}` : `最低 Y ${g.stats.minHeight}`],
          ['水域占比', `${water}%`, `陆地 ${Math.round((100 - water) * 10) / 10}%`],
          ['群系数量', `${g.stats.biomeCount} 种`, g.is2dMap ? `地图 ${g.size}×${g.size} 方块 · ${g.chunks}×${g.chunks} 区块` : (g.chunks ? `地图 ${g.size}×${g.size} · ${g.chunks * g.chunks} 区块` : `采样 ${g.size}×${g.size}`)],
          ['结构标记', `${g.markers.length} 处`, `地表 ${surface} · 地下 ${under}`],
          ['生成耗时', `${Math.max(1, Math.round(g.elapsed || 0))} ms`, g.is2dMap ? '2D 区块地图 · 瓦片按需渲染' : (g.chunks ? '2D 区块地图' : `地形网格 ${tris} 万面`)],
        ];
        statsEl.innerHTML = cards.map(([label, value, sub]) => `<div class="sm-stat"><span class="sm-stat-label">${escap(label)}</span><span class="sm-stat-value">${escap(value)}</span><span class="sm-stat-sub">${escap(sub)}</span></div>`).join('');
      }
    }

    function regenerate() {
      const t0 = (window.performance && performance.now) ? performance.now() : Date.now();
      const meta = findVersionMeta(prefs.version);
      hoverMarker = null;
      selectedMarker = null;
      tipKey = '';
      if (mode3d) {
        current = generate({ seed: prefs.seed, profile: meta.profile, size: prefs.size, label: meta.label });
        mesh = buildMesh(current);
        current.elapsed = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
        resetView();
        uploadMesh();
        rebuildMarkers();
        rebuildOverlay();
      } else {
        current = createMap({ seed: prefs.seed, profile: meta.profile, chunks: prefs.chunks, label: meta.label });
        mesh = null;
        tiles.clear();
        slimeChunkMemo.clear();
        tileClock = 0;
        current.elapsed = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
        snapViewToRange2D(prefs.chunks);
        syncRangeLabel(prefs.chunks);
        rebuildMarkers();
      }
      updateInfo();
      updateTip(true);
    }

    // 版本目录异步就绪后刷新下拉    // 版本目录异步就绪后刷新下拉；若当前版本的地形风格 / 标签因此变化则重绘
    function refreshVersions() {
      const before = current ? `${current.profile}|${current.profileLabel}` : '';
      renderVersionOptions();
      const meta = findVersionMeta(prefs.version);
      if (!current || before !== `${meta.profile}|${meta.label}`) regenerate();
      else updateInfo();
    }

    function applySeed() {
      const v = seedInput ? String(seedInput.value || '').trim() : '';
      prefs.seed = v || '0';
      if (seedInput) seedInput.value = prefs.seed;
      savePrefs();
      regenerate();
    }

    function setActiveButton(container, attr, value) {
      if (!container) return;
      container.querySelectorAll(`[${attr}]`).forEach((b) => b.classList.toggle('active', b.getAttribute(attr) === String(value)));
    }

    function copySeed() {
      const text = prefs.seed;
      const done = () => toast('已复制种子', text);
      const fallbackCopy = () => {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          done();
        } catch { toast('复制失败', text); }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallbackCopy);
      } else fallbackCopy();
    }

    function saveImage() {
      try {
        if (mode3d) {
          draw((window.performance && performance.now) ? performance.now() : Date.now());
          const a = document.createElement('a');
          a.href = canvas.toDataURL('image/png');
          a.download = `seedmap-${prefs.seed}-${prefs.version.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'java'}.png`;
          a.click();
          toast('已保存图片', a.download);
        } else {
          if (!canvas2d) return;
          draw2D();
          const a = document.createElement('a');
          a.href = canvas2d.toDataURL('image/png');
          a.download = `seedmap-${prefs.seed}-${prefs.version.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'java'}-2d.png`;
          a.click();
          toast('已保存图片', a.download);
        }
      } catch { /* ignore */ }
    }

    // ---------- 事件绑定 ----------    // ---------- 事件绑定 ----------
    if (seedInput) {
      on(seedInput, 'keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applySeed();
        }
      });
    }
    const genBtn = root.querySelector('[data-sm="generate"]');
    if (genBtn) on(genBtn, 'click', applySeed);
    const randomBtn = root.querySelector('[data-sm="random"]');
    if (randomBtn) on(randomBtn, 'click', () => {
      const v = Math.floor(Math.random() * 2000000000) - 1000000000;
      if (seedInput) seedInput.value = String(v);
      applySeed();
    });
    const copyBtn = root.querySelector('[data-sm="copy"]');
    if (copyBtn) on(copyBtn, 'click', copySeed);
    if (chipsEl) {
      on(chipsEl, 'click', (e) => {
        const btn = e.target.closest ? e.target.closest('[data-mk]') : null;
        if (!btn) return;
        toggleType(btn.dataset.mk);
      });
    }
    if (btnAllOn) on(btnAllOn, 'click', () => {
      hiddenSet.clear();
      persistHidden();
      rebuildMarkers();
      rebuildOverlay();
      updateInfo();
      updateTip(true);
    });
    if (btnAllOff) on(btnAllOff, 'click', () => {
      MARKERS.forEach((d) => { if (d.key !== 'spawn') hiddenSet.add(d.key); });
      persistHidden();
      hoverMarker = null;
      rebuildMarkers();
      rebuildOverlay();
      updateInfo();
      updateTip(true);
    });

    if (versionSelect) {
      on(versionSelect, 'change', () => {
        const key = resolveVersion(versionSelect.value).key;
        syncVersionWrap();
        if (prefs.version === key) return;
        prefs.version = key;
        savePrefs();
        regenerate();
      });
    }
    if (sizeSeg) {
      on(sizeSeg, 'click', (e) => {
        const btn = e.target.closest ? e.target.closest('[data-sm-size]') : null;
        if (!btn) return;
        const sz = Number(btn.dataset.smSize);
        if (!SIZES.includes(sz) || prefs.size === sz) return;
        prefs.size = sz;
        savePrefs();
        setActiveButton(sizeSeg, 'data-sm-size', sz);
        regenerate();
      });
    }

    if (btnReset) on(btnReset, 'click', () => {
      if (!mode3d) { reset2D(false); updateTip(true); return; }
      resetView();
    });
    if (btnTop) on(btnTop, 'click', () => {
      if (!current || !mode3d) return;
      view.pitch = 1.5;
      view.yaw = 0;
      view.tx = 0;
      view.tz = 0;
      view.dist = current.size * 1.24;
      view.ty = current.seaLevel + 2;
    });
    if (btnAuto) on(btnAuto, 'click', () => {
      if (!mode3d) return;
      autoRotate = !autoRotate;
      btnAuto.classList.toggle('active', autoRotate);
    });
    if (btnSave) on(btnSave, 'click', saveImage);

    // 指针交互：左键旋转，右键 / Shift 平移，滚轮缩放，双击重置
    let drag = null;
    on(canvas, 'contextmenu', (e) => e.preventDefault());
    on(canvas, 'pointerdown', (e) => {
      if (!mode3d) return;
      if (e.button !== 0 && e.button !== 2 && e.button !== 1) return;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      drag = {
        id: e.pointerId,
        mode: (e.button === 2 || e.button === 1 || e.shiftKey) ? 'pan' : 'rotate',
        button: e.button,
        moved: false,
        x: e.clientX,
        y: e.clientY,
        yaw: view.yaw,
        pitch: view.pitch,
        tx: view.tx,
        tz: view.tz,
      };
      canvas.classList.add('dragging');
      canvas.style.cursor = '';
      if (hoverMarker) {
        hoverMarker = null;
        rebuildMarkers();
      }
      e.preventDefault();
    });
    on(canvas, 'pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.mode === 'rotate') {
        view.yaw = drag.yaw - dx * 0.0085;
        view.pitch = clamp(drag.pitch + dy * 0.0062, 0.08, 1.52);
      } else {
        const s = view.dist * 0.0017;
        const rx = Math.cos(view.yaw);
        const rz = -Math.sin(view.yaw);
        const fx = -Math.sin(view.yaw);
        const fz = -Math.cos(view.yaw);
        const lim = (current ? current.size : 128) * 0.85;
        view.tx = clamp(drag.tx - rx * dx * s + fx * dy * s, -lim, lim);
        view.tz = clamp(drag.tz - rz * dx * s + fz * dy * s, -lim, lim);
      }
    });
    // 悬停：选取鼠标下的标记并放大显示提示
    on(canvas, 'pointermove', (e) => {
      if (!mode3d || drag) return;
      const r = canvas.getBoundingClientRect();
      const hit = pickMarker(e.clientX - r.left, e.clientY - r.top);
      if (hit !== hoverMarker) {
        hoverMarker = hit;
        canvas.style.cursor = hit ? 'pointer' : '';
        rebuildMarkers();
        updateTip(true);
      }
    });
    on(canvas, 'pointerleave', () => {
      if (hoverMarker) {
        hoverMarker = null;
        canvas.style.cursor = '';
        rebuildMarkers();
        updateTip(false);
      }
    });
    const endDrag = (e) => {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      const wasClick = !drag.moved && drag.button === 0 && (!e || e.button === 0);
      drag = null;
      canvas.classList.remove('dragging');
      if (wasClick && e && mode3d && e.type === 'pointerup') {
        const r = canvas.getBoundingClientRect();
        const hit = pickMarker(e.clientX - r.left, e.clientY - r.top);
        hoverMarker = hit;
        if (hit) selectedMarker = selectedMarker === hit ? null : hit;
        else selectedMarker = null;
        canvas.style.cursor = hit ? 'pointer' : '';
        rebuildMarkers();
        updateTip(true);
      }
    };
    on(canvas, 'pointerup', endDrag);
    on(canvas, 'pointercancel', endDrag);
    on(canvas, 'wheel', (e) => {
      if (!mode3d) return;
      e.preventDefault();
      const N = current ? current.size : 128;
      view.dist = clamp(view.dist * Math.exp(e.deltaY * 0.0011), N * 0.55, N * 3.4);
    }, { passive: false });
    on(canvas, 'dblclick', () => { if (mode3d) resetView(); });

    // 2D 区块地图交互：左键/右键拖动平移、滚轮缩放、双击恢复整图；点击图钉固定提示
    if (canvas2d) {
      on(canvas2d, 'contextmenu', (e) => e.preventDefault());
      on(canvas2d, 'pointerdown', (e) => {
        if (mode3d) return;
        if (e.button !== 0 && e.button !== 2 && e.button !== 1) return;
        try { canvas2d.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        // 拖拽立即接管：结束正在进行的缩放动画，避免与缓动「打架」
        if (view2d.anim) {
          view2d.scale = view2d.tScale;
          view2d.dx = view2d.tdx;
          view2d.dy = view2d.tdy;
          view2d.anim = false;
          settle2D();
        }
        drag2d = { id: e.pointerId, button: e.button, moved: false, x: e.clientX, y: e.clientY, dx: view2d.tdx, dy: view2d.tdy };
        canvas2d.classList.add('dragging');
        canvas2d.style.cursor = '';
        if (hoverMarker) {
          hoverMarker = null;
          draw2D();
          updateTip(true);
        }
        e.preventDefault();
      });
      on(canvas2d, 'pointermove', (e) => {
        if (mode3d) return;
        if (drag2d && e.pointerId === drag2d.id) {
          const dx = e.clientX - drag2d.x;
          const dy = e.clientY - drag2d.y;
          if (!drag2d.moved && Math.abs(dx) + Math.abs(dy) > 4) drag2d.moved = true;
          if (drag2d.moved) {
            const p = clampPan2D(view2d.scale, drag2d.dx + dx, drag2d.dy + dy);
            view2d.tScale = view2d.scale;
            view2d.tdx = view2d.dx = p[0];
            view2d.tdy = view2d.dy = p[1];
            draw2D();
            if (hoverMarker || selectedMarker) updateTip(false);
          }
          return;
        }
        if (drag2d) return;
        const r = canvas2d.getBoundingClientRect();
        const hit = pickMarker2d(e.clientX - r.left, e.clientY - r.top);
        if (hit !== hoverMarker) {
          hoverMarker = hit;
          canvas2d.style.cursor = hit ? 'pointer' : '';
          draw2D();
          updateTip(true);
        }
      });
      on(canvas2d, 'pointerleave', () => {
        if (mode3d) return;
        if (hoverMarker) {
          hoverMarker = null;
          canvas2d.style.cursor = '';
          draw2D();
          updateTip(false);
        }
      });
      const endDrag2d = (e) => {
        if (mode3d || !drag2d || (e && e.pointerId !== drag2d.id)) return;
        const wasClick = !drag2d.moved && drag2d.button === 0 && (!e || e.button === 0);
        drag2d = null;
        canvas2d.classList.remove('dragging');
        if (wasClick && e && e.type === 'pointerup') {
          const r = canvas2d.getBoundingClientRect();
          const hit = pickMarker2d(e.clientX - r.left, e.clientY - r.top);
          hoverMarker = hit;
          if (hit) selectedMarker = selectedMarker === hit ? null : hit;
          else selectedMarker = null;
          canvas2d.style.cursor = hit ? 'pointer' : '';
          draw2D();
          updateTip(true);
        }
      };
      on(canvas2d, 'pointerup', endDrag2d);
      on(canvas2d, 'pointercancel', endDrag2d);
      // 滚轮平滑缩放，同时就是区块范围的调节方式：缩小（滚轮向下）→ 范围变大，最多 512×512；
      // 放大（滚轮向上）→ 范围变小，最少 5×5。滚轮只更新目标缩放（以鼠标位置为锚），实际缩放逐帧缓动到位，
      // 动画停下后由 settle2D() 提交范围并刷新标记 / 图例 / 统计。
      on(canvas2d, 'wheel', (e) => {
        if (mode3d || !current) return;
        e.preventDefault();
        const r = canvas2d.getBoundingClientRect();
        const mx = e.clientX - r.left;
        const my = e.clientY - r.top;
        const unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? (view2d.ch || 480) : 1);
        const dy = e.deltaY * unit;
        if (!dy) return;
        const minS = view2d.minScale || 0.004;
        const maxS = view2d.maxScale || 16;
        const cur = view2d.tScale || view2d.scale;
        const next = clamp(cur * Math.exp(-dy * 0.0016), minS, maxS);
        if (Math.abs(next - cur) <= cur * 1e-5) return;
        // 以鼠标位置为锚：保持指针下的方块在缩放前后不动（相对当前目标状态计算）；
        // 处在 5×5–512×512 自由区间时范围方块自动贴合视口、居中显示，clampPan2D 会把它夹回中心
        const bx = (mx - view2d.tdx) / cur;
        const by = (my - view2d.tdy) / cur;
        const p = clampPan2D(next, mx - bx * next, my - by * next);
        view2d.tScale = next;
        view2d.tdx = p[0];
        view2d.tdy = p[1];
        view2d.anim = true;
        syncRangeLabel(rangeFromScale(next));
        request2D();
      }, { passive: false });
      on(canvas2d, 'dblclick', () => {
        if (mode3d) return;
        reset2D(false);
        updateTip(true);
      });
    }

    if (modeSeg) {
      on(modeSeg, 'click', (e) => {
        const btn = e.target.closest ? e.target.closest('[data-sm-mode]') : null;
        if (!btn) return;
        const want3d = btn.dataset.smMode === '3d';
        if (want3d === mode3d) return;
        if (want3d && !allow3d) {
          switchMode(true);
          return;
        }
        prefs.mode = want3d ? '3d' : '2d';
        savePrefs();
        switchMode(want3d);
      });
    }
    // 2D 区块范围已改由鼠标滚轮缩放动态调整（见上方 wheel 事件 / settle2D / commitRange2D），不再有手动按钮或输入框

    // 本地存档种子：只列出底部「启动游戏」所选版本（app.state.selectedVersion）的存档
    let worldsBusy = false;
    let worldsSeq = 0;
    function fillWorlds() {
      if (!worldSelect || worldsBusy) return;
      worldsBusy = true;
      const seq = ++worldsSeq;
      const render = (data) => {
        if (seq === worldsSeq) worldsBusy = false;
        if (destroyed || seq !== worldsSeq) return;
        const worlds = (data && Array.isArray(data.worlds)) ? data.worlds : [];
        const groups = (data && Array.isArray(data.versions)) ? data.versions : [];
        const isolated = groups.some((g) => g && g.id && g.id !== '__shared__');
        const selVer = app && app.state && app.state.selectedVersion ? String(app.state.selectedVersion) : '';
        let withSeed = worlds.filter((w) => w && w.seed != null && String(w.seed) !== '');
        if (!selVer) withSeed = [];
        else if (isolated) withSeed = withSeed.filter((w) => w && w.versionId === selVer);
        const placeholder = !selVer
          ? '请先选择要启动的游戏'
          : (withSeed.length ? '打开存档查询地图…' : '所选游戏没有可查询的存档');
        const opts = [`<option value="">${placeholder}</option>`];
        withSeed.forEach((w, i) => {
          const label = w.versionLabel && w.versionLabel !== w.name && w.versionLabel !== '__shared__' && w.versionLabel !== selVer
            ? `${w.name} · ${w.versionLabel}` : w.name;
          opts.push(`<option value="${i}">${escap(label)}</option>`);
        });
        worldSelect.innerHTML = opts.join('');
        worldSelect.disabled = !withSeed.length;
        const wrap = worldSelect.closest ? worldSelect.closest('.cselect') : null;
        if (wrap && typeof wrap._syncSelect === 'function') wrap._syncSelect();
        worldSelect.onchange = () => {
          const idx = Number(worldSelect.value);
          if (!Number.isInteger(idx) || !withSeed[idx]) return;
          const w = withSeed[idx];
          // 存档所属版本可以直接对应到地形风格时，一并切换版本
          const vkey = versionKeyForWorld(w);
          const changedVersion = Boolean(vkey && resolveVersion(vkey).key !== prefs.version);
          if (changedVersion) {
            prefs.version = resolveVersion(vkey).key;
            renderVersionOptions();
          }
          if (seedInput) seedInput.value = String(w.seed);
          applySeed();
          const verText = changedVersion ? ` · ${findVersionMeta(prefs.version).label}` : '';
          toast('已打开存档地图', `${w.name}：${w.seed}${verText}`);
        };
      };
      if (window.api && window.api.worlds && typeof window.api.worlds.list === 'function') {
        window.api.worlds.list().then(render).catch(() => render(null));
      } else render(null);
    }

    // 打开存档下拉时按当前「启动游戏」重新过滤（enhanceSelects 在 mount 之后执行，故绑定可重复调用）
    function bindWorldRefresh() {
      if (destroyed || !worldSelect) return;
      const wWrap = worldSelect.closest ? worldSelect.closest('.cselect') : null;
      const wBtn = wWrap ? wWrap.querySelector('.cselect-btn') : null;
      if (!wBtn || wBtn.dataset.smWorldBound === '1') return;
      wBtn.dataset.smWorldBound = '1';
      wBtn.addEventListener('click', () => { fillWorlds(); });
    }
    bindWorldRefresh();

    // ---------- 初始化 ----------
    webglOk = initGL();
    allow3d = allow3dSetting && webglOk;
    mode3d = allow3d && prefs.mode === '3d';
    if (!webglOk && allow3dSetting && noticeEl) {
      noticeEl.hidden = false;
      noticeEl.textContent = '当前环境不支持 WebGL，3D 地形预览不可用，已使用 2D 地图';
    }
    syncModeUI();
    syncRangeLabel(prefs.chunks);
    renderVersionOptions();
    regenerate();
    loadJavaVersions(app).then(() => { if (!destroyed) refreshVersions(); });
    loadLocalVersions(false).then(() => { if (!destroyed) { refreshVersions(); bindWorldRefresh(); fillWorlds(); } });
    if (mode3d) raf = requestAnimationFrame(frame);
    on(window, 'resize', () => {
      if (destroyed || mode3d || !current || !canvas2d) return;
      const { cw, ch } = mapDims2D();
      const oldCw = view2d.cw || cw;
      const oldCh = view2d.ch || ch;
      // 窗口尺寸变化时保持区块范围 N×N 不变，按新视口短边重新贴合；并尽量保持视口中心对应的世界方块不动
      const n = rangeFromScale(view2d.tScale || view2d.scale);
      const wcx = (oldCw / 2 - view2d.tdx) / (view2d.scale || 1);
      const wcy = (oldCh / 2 - view2d.tdy) / (view2d.scale || 1);
      computeFit2D();
      const sc = fitScaleForRange(n);
      const p = clampPan2D(sc, cw / 2 - wcx * sc, ch / 2 - wcy * sc);
      view2d.scale = view2d.tScale = sc;
      view2d.dx = view2d.tdx = p[0];
      view2d.dy = view2d.tdy = p[1];
      view2d.anim = false;
      syncRangeLabel(n);
      draw2D();
    });

    active = {
      destroy() {
        destroyed = true;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        if (raf2) cancelAnimationFrame(raf2);
        raf2 = 0;
        tiles.clear();
        slimeChunkMemo.clear();
        listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
        listeners.length = 0;
        try {
          if (gl) {
            const ext = gl.getExtension('WEBGL_lose_context');
            if (ext) ext.loseContext();
          }
        } catch { /* ignore */ }
        gl = null;
        map2dCtx = null;
        drag2d = null;
        mode3d = false;
        current = null;
        mesh = null;
        markerProg = null;
        overlayProg = null;
        markerLocs = null;
        overlayLocs = null;
        markerBuf = null;
        overlayBuf = null;
        markerVerts = 0;
        overlayVerts = 0;
        visibleMarkers = [];
        hoverMarker = null;
        selectedMarker = null;
        lastProj = null;
        lastViewM = null;
      },
      markerScreen(type) {
        const m = visibleMarkers.find((x) => x.type === type) || visibleMarkers[0];
        if (!m) return null;
        const s = mode3d ? projectMarker(m) : projectMarker2d(m);
        if (!s) return null;
        const r = (mode3d ? canvas : canvas2d).getBoundingClientRect();
        return { x: r.left + s.x, y: r.top + s.y, type: m.type, name: m.name };
      },
      debug() {
        return {
          mode: mode3d ? 'webgl' : '2d',
          mapMode: mode3d ? '3d' : '2d',
          allow3d: Boolean(allow3dSetting),
          allow3dReady: Boolean(allow3d),
          webglOk: Boolean(webglOk),
          locked3d: !allow3dSetting,
          modePref: prefs.mode,
          chunks: prefs.chunks,
          chunkCount: prefs.chunks * prefs.chunks,
          blocks: current && current.chunks ? current.size : 0,
          slimeChunks: current ? current.slimeChunks : 0,
          canvas2d: canvas2d ? { w: canvas2d.width, h: canvas2d.height, cw: canvas2d.clientWidth, ch: canvas2d.clientHeight } : null,
          view2d: (() => {
            const v = {
              scale: Math.round(view2d.scale * 1000) / 1000,
              fit: Math.round(view2d.fit * 1000) / 1000,
              dx: Math.round(view2d.dx * 10) / 10,
              dy: Math.round(view2d.dy * 10) / 10,
              tScale: Math.round(view2d.tScale * 1000) / 1000,
              min: Math.round(view2d.minScale * 1000) / 1000,
              max: Math.round(view2d.maxScale * 1000) / 1000,
              anim: Boolean(view2d.anim),
              tiles: tiles.size,
              pending: pending2d,
              span: view2d.span,
              half: Math.round(worldHalf2D(view2d.scale) * 10) / 10,
              range: rangeFromScale(view2d.tScale || view2d.scale),
              shown: view2d.shown,
            };
            return v;
          })(),
          is2dMap: Boolean(current && current.is2dMap),
          chunkMin: CHUNK_MIN,
          chunkMax: CHUNK_MAX,
          chunkDefault: CHUNK_DEFAULT,
          error,
          frames,
          seed: prefs.seed,
          version: prefs.version,
          versionLabel: current ? current.profileLabel : '',
          profile: current ? current.profile : resolveVersion(prefs.version).profile,
          versionOptions: versionSelect ? versionSelect.options.length : 0,
          localVersions: localEntries(anyLocal).length,
          localTotal: versionData.local.length,
          anyLocal,
          size: prefs.size,
          seaLevel: current ? current.seaLevel : 0,
          stats: current ? current.stats : null,
          legend: current ? current.legend.map((b) => `${b.name}:${b.pct}`) : [],
          vertexCount: mesh ? mesh.vertexCount : 0,
          triangleCount: mesh ? mesh.triangleCount : 0,
          markers: current ? {
            total: current.markers.length,
            visible: visibleMarkers.length,
            types: current.markers.reduce((acc, m) => { acc[m.type] = (acc[m.type] || 0) + 1; return acc; }, {}),
            hidden: Array.from(hiddenSet),
            slime: current.slimeCount,
            overlayVerts,
            markerVerts,
          } : null,
          hover: hoverMarker ? hoverMarker.type : '',
          selected: selectedMarker ? selectedMarker.type : '',
          tip: tipEl ? { hidden: tipEl.hidden, text: tipEl.textContent } : null,
          autoRotate,
          canvas: { w: canvas.width, h: canvas.height, cw: canvas.clientWidth, ch: canvas.clientHeight },
          view: { yaw: view.yaw, pitch: view.pitch, dist: view.dist, tx: view.tx, tz: view.tz, ty: view.ty, far: lastFar, fogStart: lastFogStart, fogEnd: lastFogEnd },
          contextLost: gl && gl.isContextLost ? gl.isContextLost() : null,
        };
      },
    };
  };

  SM.javaHash = javaHash;
  SM.parseSeed = parseSeed;
  SM.generate = generate;
  SM.buildMesh = buildMesh;
  SM.buildSlimeMesh = buildSlimeMesh;
  SM.PROFILES = PROFILES;
  SM.SIZES = SIZES;
  SM.CHUNKS = CHUNKS;
  SM.CHUNK_MIN = CHUNK_MIN;
  SM.CHUNK_MAX = CHUNK_MAX;
  SM.CHUNK_DEFAULT = CHUNK_DEFAULT;
  SM.DIRECT_CHUNK_LIMIT = DIRECT_CHUNK_LIMIT;
  SM.clampChunks = clampChunks;
  SM.makeSampler = makeSampler;
  SM.createMap = createMap;
  SM.BIOMES = BIOMES;
  SM.BEDROCK_VERSION = BEDROCK_VERSION;
  SM.FALLBACK_JAVA_VERSIONS = FALLBACK_JAVA_VERSIONS;
  SM.profileForJavaVersion = profileForJavaVersion;
  SM.resolveVersion = resolveVersion;
  SM.MARKERS = MARKERS;
  SM.isSlimeChunk = isSlimeChunk;
  SM.placeMarkers = placeMarkers;
  SM.markerScreen = function markerScreen(type) {
    return (active && typeof active.markerScreen === 'function') ? active.markerScreen(type) : null;
  };

  global.SeedMap = SM;
})(typeof window !== 'undefined' ? window : globalThis);
