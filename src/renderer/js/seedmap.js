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

  // ---------------- 群系（引擎数字 id → 中文名 / 配色） ----------------
  // 群系 id 与名称由 Cubiomes WASM 引擎按版本给出（同一 id 在 1.12 与 1.21 名称可能不同），
  // 这里按英文资源名映射中文名；配色取自引擎的 Cubiomes 群系调色板（与 Chunkbase 风格一致）。

  const BIOME_ZH = {
    ocean: '海洋', deep_ocean: '深海', frozen_ocean: '冻洋', deep_frozen_ocean: '深海冻洋',
    cold_ocean: '冷水海洋', deep_cold_ocean: '深海冷水海洋', lukewarm_ocean: '温水海洋', deep_lukewarm_ocean: '深海温水海洋',
    warm_ocean: '暖水海洋', deep_warm_ocean: '暖水深海', river: '河流', frozen_river: '冻河',
    beach: '沙滩', snowy_beach: '积雪的沙滩', stony_shore: '石岸', stone_shore: '石岸',
    plains: '平原', sunflower_plains: '向日葵平原', meadow: '草甸',
    snowy_plains: '雪原', snowy_tundra: '雪原', ice_spikes: '冰刺平原',
    desert: '沙漠', desert_lakes: '沙漠湖泊', desert_hills: '沙漠山丘',
    swamp: '沼泽', swamp_hills: '沼泽山丘', mangrove_swamp: '红树林沼泽',
    forest: '森林', flower_forest: '繁花森林', wooded_hills: '森林山丘',
    birch_forest: '桦木森林', birch_forest_hills: '桦木森林山丘', tall_birch_forest: '高大桦木森林',
    old_growth_birch_forest: '原始桦木森林', tall_birch_hills: '高大桦木山丘',
    dark_forest: '黑森林', dark_forest_hills: '黑森林山丘', old_growth_dark_forest: '原始黑森林', pale_garden: '苍白之园',
    taiga: '针叶林', taiga_hills: '针叶林山丘', taiga_mountains: '针叶林山地',
    snowy_taiga: '积雪针叶林', snowy_taiga_hills: '积雪针叶林山丘', snowy_taiga_mountains: '积雪针叶林山地',
    giant_tree_taiga: '巨型针叶林', giant_tree_taiga_hills: '巨型针叶林山丘',
    giant_spruce_taiga: '巨型云杉针叶林', giant_spruce_taiga_hills: '巨型云杉针叶林山丘',
    old_growth_pine_taiga: '原始松木针叶林', old_growth_spruce_taiga: '原始云杉针叶林',
    wooded_mountains: '林地山地', windswept_forest: '风袭森林', windswept_hills: '风袭丘陵', mountains: '山地', mountain_edge: '山地边缘',
    windswept_gravelly_hills: '风袭砂砾丘陵', gravelly_mountains: '砂砾山地', modified_gravelly_mountains: '变种砂砾山地',
    windswept_savanna: '风袭热带草原', shattered_savanna: '破碎热带草原', shattered_savanna_plateau: '破碎热带草原高原',
    savanna: '热带草原', savanna_plateau: '热带草原高原',
    jungle: '丛林', jungle_hills: '丛林山丘', modified_jungle: '变种丛林', jungle_edge: '丛林边缘',
    sparse_jungle: '稀疏丛林', modified_jungle_edge: '变种丛林边缘',
    bamboo_jungle: '竹林', bamboo_jungle_hills: '竹林山丘',
    badlands: '恶地', eroded_badlands: '风蚀恶地', wooded_badlands: '繁茂的恶地', wooded_badlands_plateau: '繁茂的恶地高原',
    modified_wooded_badlands_plateau: '变种繁茂恶地高原', badlands_plateau: '恶地高原', modified_badlands_plateau: '变种恶地高原',
    mushroom_fields: '蘑菇岛', mushroom_field_shore: '蘑菇岛岸',
    cherry_grove: '樱花树林', grove: '雪林', snowy_slopes: '积雪山坡', frozen_peaks: '冰封山峰',
    jagged_peaks: '尖峭山峰', stony_peaks: '裸岩山峰', snowy_mountains: '积雪山地',
    deep_dark: '深暗之域', dripstone_caves: '溶洞', lush_caves: '繁茂洞穴',
    seasonal_forest: '季节性森林', rainforest: '雨林', shrubland: '灌木丛', the_void: '虚空',
    nether_wastes: '下界荒地', crimson_forest: '绯红森林', warped_forest: '诡异森林',
    soul_sand_valley: '灵魂沙峡谷', basalt_deltas: '玄武岩三角洲',
    the_end: '末地', small_end_islands: '末地小岛', end_midlands: '末地内陆', end_highlands: '末地高地', end_barrens: '末地荒地',
  };
  const BIOME_FALLBACK_RGB = [111, 133, 119];
  // 海洋 / 河流类群系（用于水域占比统计）
  const WATER_BIOME_IDS = new Set([0, 7, 10, 11, 24, 44, 45, 46, 47, 48, 49, 50]);
  function isWaterBiome(id) { return WATER_BIOME_IDS.has(id); }

  // 3D 网格里按群系点缀树木（键为引擎英文群系名）
  const TREE_RULES = {
    forest: { p: 0.05, color: '#3f7d3a' }, flower_forest: { p: 0.045, color: '#4e8f3f' },
    birch_forest: { p: 0.045, color: '#7ba64e' }, birch_forest_hills: { p: 0.045, color: '#7ba64e' },
    tall_birch_forest: { p: 0.045, color: '#7ba64e' }, tall_birch_hills: { p: 0.045, color: '#7ba64e' },
    old_growth_birch_forest: { p: 0.045, color: '#7ba64e' },
    dark_forest: { p: 0.07, color: '#2f6b34' }, dark_forest_hills: { p: 0.07, color: '#2f6b34' },
    taiga: { p: 0.05, color: '#2f5a3c' }, taiga_hills: { p: 0.05, color: '#2f5a3c' }, taiga_mountains: { p: 0.05, color: '#2f5a3c' },
    snowy_taiga: { p: 0.04, color: '#406b58' }, snowy_taiga_hills: { p: 0.04, color: '#406b58' }, snowy_taiga_mountains: { p: 0.04, color: '#406b58' },
    giant_tree_taiga: { p: 0.06, color: '#2c5b3c' }, giant_tree_taiga_hills: { p: 0.06, color: '#2c5b3c' },
    giant_spruce_taiga: { p: 0.06, color: '#2c5b3c' }, giant_spruce_taiga_hills: { p: 0.06, color: '#2c5b3c' },
    old_growth_pine_taiga: { p: 0.06, color: '#2c5b3c' }, old_growth_spruce_taiga: { p: 0.06, color: '#2c5b3c' },
    jungle: { p: 0.09, color: '#2b8a3a' }, jungle_hills: { p: 0.09, color: '#2b8a3a' }, modified_jungle: { p: 0.09, color: '#2b8a3a' },
    bamboo_jungle: { p: 0.09, color: '#3a9642' }, bamboo_jungle_hills: { p: 0.09, color: '#3a9642' }, sparse_jungle: { p: 0.05, color: '#2b8a3a' },
    swamp: { p: 0.02, color: '#4a6a40' }, swamp_hills: { p: 0.02, color: '#4a6a40' }, mangrove_swamp: { p: 0.03, color: '#3d6b46' },
    plains: { p: 0.006, color: '#4b8543' }, sunflower_plains: { p: 0.008, color: '#4b8543' }, meadow: { p: 0.004, color: '#5a8f55' },
    savanna: { p: 0.012, color: '#7a8a47' }, windswept_savanna: { p: 0.012, color: '#7a8a47' }, shattered_savanna: { p: 0.012, color: '#7a8a47' },
    snowy_plains: { p: 0.004, color: '#5d7f6a' }, snowy_tundra: { p: 0.004, color: '#5d7f6a' },
    cherry_grove: { p: 0.03, color: '#e6a8c8' }, pale_garden: { p: 0.05, color: '#6f8a7a' },
  };

  const PROFILES = {
    modern: { key: 'modern', name: '1.18+', label: '1.18+（洞穴与山崖）', sea: 30, maxHeight: 100 },
    classic: { key: 'classic', name: '1.7–1.17', label: '1.7–1.17', sea: 28, maxHeight: 78 },
    beta: { key: 'beta', name: '远古版本', label: '远古版本（Beta）', sea: 26, maxHeight: 76 },
    bedrock: { key: 'bedrock', name: '基岩版', label: '基岩版（最新）', sea: 32, maxHeight: 100 },
  };
  const SIZES = [96, 128, 160];
  // 2D 地图范围：缩放对应视口可见的 N×N 区块（默认 20×20，由鼠标滚轮缩放动态调整，最小 5×5，缩小无上限）；
  // 地图世界无固定边界：可向任意方向拖动、一直缩小，拖到未加载区域时只按可见范围按需生成瓦片与结构标记。
  // CHUNKS 为历史预设列表（保留导出）
  const CHUNK_MIN = 5;
  const CHUNK_MAX = 1 << 26; // 67108864 区块：实际上的无上限（世界 ±67108864 区块 = ±536870912 方块）
  const CHUNK_DEFAULT = 20;
  const CHUNKS = [5, 10, 20, 50, 100, 256, 512, 1024, 2048];
  const WORLD_HALF = CHUNK_MAX * 8;   // 世界范围半边长（方块）：±33554432 区块
  const WORLD_CHUNKS = CHUNK_MAX / 2; // 世界范围半边长（区块）：区块坐标 -33554432..33554431
  const MARKER_LOAD_MAX_CHUNKS = 2048 * 2048; // 视野区块数超过这个值（缩小到原来 2048×2048 以外）时不再逐个加载结构标记
  const DIRECT_CHUNK_LIMIT = 64; // generate() 直接生成整张数组的上限；更大的范围由界面瓦片按需采样
  const MARKER_CACHE_MAX = 160000; // 2D 结构标记的区域格缓存上限（超出后按插入顺序丢弃最早的一批）
  const MARKER_LIMIT_2D = 400000;  // 2D 已加载标记上限（长时间大幅拖动时重置为当前视野附近）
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
      if (hit) {
        const releaseTime = hit.releaseTime || '';
        return { ...base, label: hit.label, profile: hit.profile, releaseTime, mc: mcForVersion(base.key, releaseTime) };
      }
    }
    return { ...base, releaseTime: '', mc: mcForVersion(base.key, '') };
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

  // ---------------- 地形高度（近似噪声，仅用于 3D 预览网格） ----------------
  // 2D 地图的群系、结构、出生点、要塞全部由下面的 Cubiomes WASM 引擎按真实世界生成算法计算；
  // 只有 3D 立体预览的地表高度/海平面沿用轻量噪声近似，让 3D 预览保持流畅。

  function normalizeSize(size) {
    const n = Math.round(Number(size)) || 128;
    return clamp(n, 64, 192);
  }

  // 对噪声做粗采样求均值 / 标准差，把不同种子的分布归一到一致的量纲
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

  function makeHeightFn(seedInfo, profileKey) {
    const profile = PROFILES[profileKey] || PROFILES.modern;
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

    return function heightAt(bx, bz) {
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
        if (cont < -0.18) {
          h = sea - 1.0 + (cont + 0.18) * 30 + det * 2.2;
        } else {
          const ridge = clamp(1 - Math.abs(rdg) * 2.3, 0, 1);
          h = sea + 1.0 + cont * 15 + ridge * (12 + cont * 14) + det * (5.5 + cont * 2);
        }
      } else {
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
      return Math.round(clamp(h, 2, profile.maxHeight));
    };
  }

  // ---------------- Cubiomes WASM 引擎（真实群系 / 结构 / 出生点 / 要塞） ----------------
  // 世界生成算法来自 Cubiomes（MIT，Cubitect）编译成的 WebAssembly，打包在 js/vendor/ 下：
  //   seed_engine_wasm.js  base64 内嵌的 wasm 字节
  //   seed_engine.js      经典脚本版 Emscripten 加载器（挂到 __SpruceSeedEngineLoader）
  // 群系、结构位置、出生点、要塞都按所选 Minecraft Java 版本的生成算法计算，与游戏内一致。

  const ENGINE_MC_LATEST = 28;
  const BIOME_SAMPLE_Y = 64;
  let ENGINE = null;
  let ENGINE_PROMISE = null;
  let ENGINE_ERROR = '';

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
    return s;
  }

  function loadEngine() {
    if (ENGINE) return Promise.resolve(ENGINE);
    if (ENGINE_PROMISE) return ENGINE_PROMISE;
    ENGINE_PROMISE = new Promise((resolve) => {
      const loader = typeof globalThis !== 'undefined' ? globalThis.__SpruceSeedEngineLoader : null;
      const b64 = typeof globalThis !== 'undefined' ? globalThis.SPRUCE_SEED_ENGINE_WASM_B64 : '';
      if (typeof loader !== 'function' || typeof b64 !== 'string' || !b64) {
        ENGINE_ERROR = '引擎文件未加载';
        resolve(null);
        return;
      }
      let bytes;
      try {
        const bin = atob(b64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      } catch (err) {
        ENGINE_ERROR = String((err && err.message) || err);
        resolve(null);
        return;
      }
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        ENGINE_ERROR = String((err && err.message) || err || 'engine init failed');
        resolve(null);
      };
      try {
        loader({
          print() {},
          printErr() {},
          instantiateWasm(info, cb) {
            WebAssembly.instantiate(bytes, info).then((res) => cb(res.instance), fail);
          },
        }).then((mod) => {
          if (settled) return;
          try {
            const rc = mod._wasm_init();
            if (rc !== 0) throw new Error(`wasm_init ${rc}`);
            ENGINE = wrapEngine(mod);
            settled = true;
            ENGINE_ERROR = '';
            resolve(ENGINE);
          } catch (err) { fail(err); }
        }, fail);
      } catch (err) { fail(err); }
    });
    return ENGINE_PROMISE;
  }

  function rgbHex(r, g, b) {
    const h = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
    return `#${h(r)}${h(g)}${h(b)}`;
  }

  function wrapEngine(mod) {
    const SCRATCH_BYTES = 1 << 20; // 262144 个 i32：一次最多批量生成 512×512 个群系单元
    const scratch = mod._malloc(SCRATCH_BYTES);
    const posPtr = mod._malloc(64);
    const strPtr = mod._malloc(256);
    const maxCells = SCRATCH_BYTES >> 2;
    const eng = { mod, scratch, posPtr, maxCells, palette: null };

    const utf8 = (ptr, len) => (ptr && len > 0 ? decodeUtf8(mod.HEAPU8.subarray(ptr, ptr + len)) : '');

    // 群系配色表：Cubiomes 的 256×3 调色板（与 Chunkbase 风格一致）
    try {
      mod._wasm_biome_colors(scratch);
      const raw = mod.HEAPU8.slice(scratch, scratch + 768);
      const palette = new Array(256);
      for (let i = 0; i < 256; i += 1) {
        let r = raw[i * 3];
        let g = raw[i * 3 + 1];
        let b = raw[i * 3 + 2];
        if (r + g + b < 24) { r = BIOME_FALLBACK_RGB[0]; g = BIOME_FALLBACK_RGB[1]; b = BIOME_FALLBACK_RGB[2]; }
        palette[i] = {
          rgb: [r, g, b],
          color: rgbHex(r, g, b),
          side: rgbHex(r * 0.68, g * 0.68, b * 0.68),
        };
      }
      eng.palette = palette;
    } catch { eng.palette = null; }

    eng.versionFromString = function versionFromString(str) {
      try {
        const s = String(str || '');
        if (!s || s.length > 60) return -1;
        const u8 = mod.HEAPU8;
        for (let i = 0; i < s.length; i += 1) u8[strPtr + i] = s.charCodeAt(i) & 0x7f;
        u8[strPtr + s.length] = 0;
        return mod._wasm_version_from_string(strPtr) | 0;
      } catch { return -1; }
    };

    eng.biomeName = function biomeName(mc, id) {
      try {
        const len = mod._wasm_biome_name_length(mc, id);
        if (!len) return '';
        return utf8(mod._wasm_biome_name_ptr(mc, id), len);
      } catch { return ''; }
    };

    eng.regionSize = function regionSize(stype, mc) {
      try { return mod._wasm_structure_region_size(stype, mc) | 0; } catch { return 0; }
    };

    eng.createCtx = function createCtx(mc, lo, hi) {
      try { return mod._wasm_create(mc, 0, lo, hi) | 0; } catch { return 0; }
    };
    eng.destroyCtx = function destroyCtx(ctx) {
      try { if (ctx) mod._wasm_destroy(ctx); } catch { /* ignore */ }
    };

    // 单点群系：x、z 为方块坐标。注意引擎的 scale 参数表示「坐标单位」——
    // scale = 1 时传入方块坐标（与 generate_biomes(scale=1) 逐方块一致），
    // scale = 4 时必须传入 4×4 方块群系单元的坐标（方块坐标 >> 2），不能直接传方块坐标。
    eng.biomeAt = function biomeAt(ctx, x, y, z) {
      return mod._wasm_ctx_get_biome(ctx, 1, x, y, z) | 0;
    };

    // 批量群系：cubiomes 的 Range 坐标以「scale 单元」为单位，输出 w×h 个群系 id（行优先）
    // 返回的视图直接指向内部暂存区，调用方需在下一次引擎调用前读取完
    eng.fillBiomes = function fillBiomes(ctx, cellX, cellZ, w, h, scale, y) {
      if (w <= 0 || h <= 0 || w * h > maxCells) return null;
      const rc = mod._wasm_ctx_generate_biomes(ctx, cellX, cellZ, w, h, scale, y, scratch);
      if (rc !== 0) return null;
      return new Int32Array(mod.HEAP32.buffer, scratch, w * h);
    };

    eng.spawn = function spawn(ctx) {
      try {
        if (mod._wasm_ctx_get_spawn(ctx, posPtr) !== 1) return null;
        const v = new Int32Array(mod.HEAP32.buffer, posPtr, 2);
        return { x: v[0], z: v[1] };
      } catch { return null; }
    };

    // 结构候选位置：区域坐标 (rx, rz) → 结构所在方块坐标；该区域没有候选点时返回 null
    eng.structurePos = function structurePos(stype, mc, lo, hi, rx, rz) {
      if (mod._wasm_structure_pos(stype, mc, lo, hi, rx, rz, posPtr) !== 1) return null;
      const v = new Int32Array(mod.HEAP32.buffer, posPtr, 2);
      return { x: v[0], z: v[1] };
    };

    eng.viable = function viable(ctx, stype, x, z) {
      return mod._wasm_ctx_structure_viable(ctx, stype, x, z) === 1;
    };

    return eng;
  }

  // ---------------- 版本号 → 引擎版本枚举（mc） ----------------

  // 1.M → 引擎 enum（1.7.10 = 10 … 1.12.2 = 15 … 1.21 = 28）
  const JAVA_MINOR_MC = { 0: 3, 1: 4, 2: 5, 3: 6, 4: 7, 5: 8, 6: 9, 7: 10, 8: 11, 9: 12, 10: 13, 11: 14, 12: 15, 13: 16, 14: 17, 15: 18, 16: 19, 17: 21, 18: 22, 19: 23, 20: 25, 21: 28 };
  const MC_RELEASE_DATES = [
    [Date.parse('2024-06-13T00:00:00Z'), 28],
    [Date.parse('2023-06-07T00:00:00Z'), 25],
    [Date.parse('2022-06-07T00:00:00Z'), 24],
    [Date.parse('2022-02-28T00:00:00Z'), 22],
    [Date.parse('2021-06-08T00:00:00Z'), 21],
    [Date.parse('2020-06-23T00:00:00Z'), 20],
    [Date.parse('2019-12-10T00:00:00Z'), 19],
    [Date.parse('2019-04-23T00:00:00Z'), 18],
    [Date.parse('2018-10-24T00:00:00Z'), 17],
    [Date.parse('2018-07-18T00:00:00Z'), 16],
    [Date.parse('2017-06-07T00:00:00Z'), 15],
    [Date.parse('2016-06-08T00:00:00Z'), 14],
    [Date.parse('2016-02-29T00:00:00Z'), 13],
    [Date.parse('2014-07-30T00:00:00Z'), 12],
    [Date.parse('2014-06-26T00:00:00Z'), 11],
    [Date.parse('2013-10-25T00:00:00Z'), 10],
    [Date.parse('2013-06-13T00:00:00Z'), 9],
    [Date.parse('2013-03-13T00:00:00Z'), 8],
    [Date.parse('2013-01-09T00:00:00Z'), 7],
    [Date.parse('2012-08-01T00:00:00Z'), 6],
    [Date.parse('2012-03-01T00:00:00Z'), 5],
    [Date.parse('2012-01-12T00:00:00Z'), 4],
    [Date.parse('2011-11-18T00:00:00Z'), 3],
    [Date.parse('2011-09-14T00:00:00Z'), 2],
    [Date.parse('2011-06-30T00:00:00Z'), 1],
  ];

  function mcForJavaName(name) {
    const raw = String(name || '').trim().toLowerCase();
    if (ENGINE) {
      const hit = ENGINE.versionFromString(raw);
      if (hit >= 1 && hit <= ENGINE_MC_LATEST) return hit;
    }
    if (!raw) return ENGINE_MC_LATEST;
    if (/^(b1\.|a1\.|c0\.|inf-|infdev|indev|rd-|beta|alpha)/.test(raw)) return 1;
    const rel = /^1\.(\d+)(?:\.(\d+))?/.exec(raw);
    if (rel) {
      const minor = Number(rel[1]);
      const patch = rel[2] === undefined ? 0 : Number(rel[2]);
      if (minor === 16) return patch === 1 ? 19 : 20;
      if (minor === 19) return patch === 2 ? 23 : 24;
      if (minor >= 21) return ENGINE_MC_LATEST;
      if (JAVA_MINOR_MC[minor] !== undefined) return JAVA_MINOR_MC[minor];
      return ENGINE_MC_LATEST;
    }
    return 0; // 快照等无法直接识别的名称 → 由发布日期回退
  }

  function mcForDate(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return 0;
    for (let i = 0; i < MC_RELEASE_DATES.length; i += 1) {
      if (t >= MC_RELEASE_DATES[i][0]) return MC_RELEASE_DATES[i][1];
    }
    return 1;
  }

  // 种子地图版本键（java:1.12.2 / bedrock:latest 等）→ 引擎版本枚举
  function mcForVersion(key, releaseTime) {
    const v = resolveVersion(key);
    if (v.type === 'bedrock') return ENGINE_MC_LATEST;
    const byName = mcForJavaName(v.name);
    if (byName) return byName;
    return mcForDate(releaseTime) || ENGINE_MC_LATEST;
  }

  // 64 位世界种子拆成两个无符号 32 位半字（引擎接口以 f64 接收，按 uint32 截断）
  function seedHalves(seed64) {
    let v;
    try { v = BigInt.asUintN(64, BigInt(String(seed64 == null ? '0' : seed64).trim() || '0')); } catch { v = 0n; }
    return { lo: Number(v & 0xffffffffn), hi: Number((v >> 32n) & 0xffffffffn) };
  }

  const biomeTableCache = new Map();
  function biomeTable(mc) {
    const key = clamp(Number(mc) || ENGINE_MC_LATEST, 1, ENGINE_MC_LATEST);
    if (biomeTableCache.has(key)) return biomeTableCache.get(key);
    const eng = ENGINE;
    const list = new Array(256);
    for (let id = 0; id < 256; id += 1) {
      const raw = eng ? eng.biomeName(key, id) : '';
      const named = Boolean(raw && raw !== 'unknown');
      const pal = eng && eng.palette ? eng.palette[id] : null;
      const rgb = pal ? pal.rgb : BIOME_FALLBACK_RGB;
      list[id] = {
        id,
        key: named ? raw : `unknown_${id}`,
        name: named ? (BIOME_ZH[raw] || raw) : '未知群系',
        color: pal && named ? pal.color : '#6f8577',
        side: pal && named ? pal.side : '#50615a',
        rgb: named ? rgb : BIOME_FALLBACK_RGB,
        water: isWaterBiome(id),
      };
    }
    biomeTableCache.set(key, list);
    return list;
  }

  const BIOME_FALLBACK_DEF = { key: 'unknown', name: '未知群系', color: '#6f8577', side: '#50615a', rgb: BIOME_FALLBACK_RGB };

  // ---------------- 结构标记目录（与游戏内真实世界生成一致） ----------------
  // stype 为 Cubiomes 结构枚举；special = 出生点 / 要塞（单独算法）；overlay = 史莱姆区块图层。
  // 某个结构是否出现在所选版本由引擎的 structure_region_size(stype, mc) 决定（返回 0 表示该版本不生成）。

  const VILLAGE_NAMES = { plains: '平原村庄', desert: '沙漠村庄', savanna: '热带草原村庄', taiga: '针叶林村庄', snowy_plains: '积雪村庄', snowy_tundra: '积雪村庄', snowy_taiga: '积雪村庄', sunflower_plains: '平原村庄', meadow: '平原村庄' };

  // shape：0 = 地表结构 / 1 = 地下结构 / 2 = 世界出生点 / 3 = 区块图层（不画图钉）
  const MARKERS = [
    { key: 'spawn', name: '世界出生点', color: '#f2c230', shape: 2, special: true, note: '玩家首次进入世界时的出生位置' },
    { key: 'village', name: '村庄', color: '#f0a020', shape: 0, stype: 5, sub: (b) => VILLAGE_NAMES[b.key] || '村庄', note: '村民与铁傀儡聚集的聚落' },
    { key: 'outpost', name: '掠夺者前哨站', color: '#8a5a3a', shape: 0, stype: 10, note: '掠夺者队长驻守的塔楼' },
    { key: 'mansion', name: '林地府邸', color: '#7b4a2d', shape: 0, stype: 9, note: '远离出生点的灾厄村民宅邸' },
    { key: 'monument', name: '海底神殿', color: '#2f8fbf', shape: 0, stype: 8, note: '远古守卫者守护的海底建筑' },
    { key: 'desert_pyramid', name: '沙漠神殿', color: '#e3b43c', shape: 0, stype: 1, note: '地下的四个宝箱与 TNT 陷阱' },
    { key: 'jungle_temple', name: '丛林神庙', color: '#2f9e63', shape: 0, stype: 2, note: '带绊线机关与发射器的石质神庙' },
    { key: 'swamp_hut', name: '沼泽小屋', color: '#5b8c4a', shape: 0, stype: 3, note: '女巫居住的高脚小屋' },
    { key: 'igloo', name: '雪屋', color: '#8fd0ea', shape: 0, stype: 4, note: '部分雪屋带有秘密地下室' },
    { key: 'ruined_portal', name: '废弃传送门', color: '#9b59d0', shape: 0, stype: 11, note: '1.16 起带金块与哭曜石的下界传送门遗迹' },
    { key: 'ocean_ruins', name: '海底废墟', color: '#58a7a0', shape: 0, stype: 6, note: '1.13 起可能藏有藏宝图的海底遗迹' },
    { key: 'shipwreck', name: '沉船', color: '#6d5b45', shape: 0, stype: 7, note: '1.13 起带宝箱、地图或补给的海底沉船' },
    { key: 'buried_treasure', name: '埋藏的宝藏', color: '#e0b84f', shape: 0, stype: 14, note: '1.13 起沙滩下藏有海洋之心的宝藏箱' },
    { key: 'trail_ruins', name: '古迹废墟', color: '#b98a5a', shape: 0, stype: 23, note: '1.20 起可用刷子考古的砖石遗迹' },
    { key: 'desert_well', name: '沙漠水井', color: '#d8c070', shape: 0, stype: 16, note: '沙漠中的砂岩小水井' },
    { key: 'trial_chambers', name: '试炼密室', color: '#d9772b', shape: 1, deep: true, stype: 24, note: '1.21 起铜灯与试炼刷怪笼构成的地下密室' },
    { key: 'ancient_city', name: '远古城市', color: '#3f6e8c', shape: 1, deep: true, stype: 13, note: '1.19 起深板岩层的幽匿古城，有回声碎片与快速潜行附魔' },
    { key: 'stronghold', name: '要塞', color: '#4f8f78', shape: 1, deep: true, special: true, note: '末地传送门所在，按环形分布' },
    { key: 'mineshaft', name: '废弃矿井', color: '#8e8e8e', shape: 1, deep: true, stype: 15, note: '带铁轨、蜘蛛网与刷怪笼的地下矿道' },
    { key: 'amethyst_geode', name: '紫晶洞', color: '#a06fd0', shape: 1, deep: true, stype: 17, note: '1.17 起紫水晶、方解石与平滑玄武岩构成的地下晶洞' },
    { key: 'slime', name: '史莱姆区块', color: '#4ccf5a', shape: 3, overlay: true, note: '史莱姆可自然生成的区块（约 1/10）' },
  ];
  const MARKERS_BY_KEY = {};
  MARKERS.forEach((d) => { MARKERS_BY_KEY[d.key] = d; });
  const MARKER_ORDER = {};
  MARKERS.forEach((d, i) => { MARKER_ORDER[d.key] = i; });

  function markerAvailable(def, mc) {
    if (!def) return false;
    if (def.overlay || def.special) return true;
    if (def.stype === undefined || !ENGINE) return false;
    return ENGINE.regionSize(def.stype, mc) > 0;
  }

  function availableMarkers(mc) {
    return MARKERS.filter((d) => markerAvailable(d, mc));
  }

  // ---------------- 世界坐标采样器 ----------------

  function resolveMc(o) {
    if (o && o.mc !== undefined && o.mc !== null && Number.isFinite(Number(o.mc)) && Number(o.mc) > 0) {
      return clamp(Math.round(Number(o.mc)), 1, ENGINE_MC_LATEST);
    }
    if (o && o.version) return mcForVersion(o.version, o.releaseTime);
    const legacy = o && o.profile && LEGACY_PROFILE_VERSION[o.profile];
    return mcForVersion(legacy || 'java:1.21.4', o && o.releaseTime);
  }

  // 输入「世界方块坐标 (bx, bz)」，输出打包值 (群系 id << 8 | 近似高度)。
  // 群系来自 Cubiomes 引擎的真实世界生成；高度来自近似噪声（仅 3D 预览 / 图钉投影使用）。
  function makeSampler(opts) {
    const o = opts || {};
    const profileKey = PROFILES[o.profile] ? o.profile : 'modern';
    const profile = PROFILES[profileKey];
    const profileLabel = o.label ? String(o.label) : profile.label;
    const seedInfo = parseSeed(o.seed == null ? '云杉' : o.seed);
    const eng = ENGINE;
    if (!eng) throw new Error('种子地图引擎尚未初始化');
    const mc = resolveMc(o);
    const halves = seedHalves(seedInfo.seed64);
    const ctx = eng.createCtx(mc, halves.lo, halves.hi);
    if (!ctx) throw new Error('无法创建世界生成上下文');
    const heightAt = makeHeightFn(seedInfo, profileKey);
    const table = biomeTable(mc);
    let disposed = false;

    function biomeAt(bx, bz) {
      return eng.biomeAt(ctx, Math.floor(bx), BIOME_SAMPLE_Y, Math.floor(bz));
    }
    function sample(bx, bz) {
      const x = Math.floor(bx);
      const z = Math.floor(bz);
      const id = eng.biomeAt(ctx, x, BIOME_SAMPLE_Y, z);
      const h = heightAt(x, z);
      return ((id & 0xff) << 8) | (h & 0xff);
    }

    return {
      seedInfo,
      mc,
      profileKey,
      profile,
      profileLabel,
      sea: profile.sea,
      maxHeight: profile.maxHeight,
      table,
      ctx,
      biomeAt,
      heightAt,
      sample,
      dispose() {
        if (disposed) return;
        disposed = true;
        try { eng.destroyCtx(ctx); } catch { /* ignore */ }
      },
    };
  }

  /**
   * 按种子生成完整高度场与群系数组（3D 网格与离线测试用；2D 界面请用 createMap）。
   * @param {{seed?: string|number, profile?: string, version?: string, mc?: number, size?: number, chunks?: number, label?: string}} opts
   */
  function generate(opts) {
    const o = opts || {};
    const chunkMode = Number(o.chunks) > 0;
    const chunkN = chunkMode ? Math.min(clampChunks(o.chunks), DIRECT_CHUNK_LIMIT) : 0;
    const size = chunkMode ? chunkN * 16 : normalizeSize(o.size);
    const sampler = makeSampler({ seed: o.seed, profile: o.profile, version: o.version, mc: o.mc, releaseTime: o.releaseTime, label: o.label });
    const profileKey = sampler.profileKey;
    const profile = sampler.profile;
    const sea = sampler.sea;
    const origin = -Math.floor(size / 2); // 地图左上角对应的世界方块坐标
    const eng = ENGINE;
    const table = sampler.table;
    const mc = sampler.mc;

    const heights = new Uint8Array(size * size);
    const biomes = new Uint8Array(size * size);
    const count = size * size;
    const biomeCounts = new Uint32Array(256);
    let minH = 255;
    let maxH = 0;
    let sumH = 0;
    let waterCount = 0;

    // 真实群系：逐方块（scale = 1）分块批量生成（引擎暂存区一次最多容纳 512×512 个群系单元）
    const biomeIds = new Uint8Array(count);
    const TILE = 512;
    for (let tz = 0; tz < size; tz += TILE) {
      const th = Math.min(TILE, size - tz);
      for (let tx = 0; tx < size; tx += TILE) {
        const tw = Math.min(TILE, size - tx);
        const ids = eng.fillBiomes(sampler.ctx, origin + tx, origin + tz, tw, th, 1, BIOME_SAMPLE_Y);
        if (ids) {
          for (let r = 0; r < th; r += 1) {
            const src = r * tw;
            const dst = (tz + r) * size + tx;
            for (let c = 0; c < tw; c += 1) biomeIds[dst + c] = ids[src + c] & 0xff;
          }
        } else {
          for (let r = 0; r < th; r += 1) {
            for (let c = 0; c < tw; c += 1) biomeIds[(tz + r) * size + tx + c] = sampler.sample(origin + tx + c, origin + tz + r) >> 8 & 0xff;
          }
        }
      }
    }
    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        const idx = row * size + col;
        const h = sampler.heightAt(col + origin, row + origin);
        const b = biomeIds[idx];
        heights[idx] = h;
        biomes[idx] = b;
        biomeCounts[b] += 1;
        if (isWaterBiome(b)) waterCount += 1;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        sumH += h;
      }
    }

    const legend = [];
    for (let id = 0; id < 256; id += 1) {
      if (!biomeCounts[id]) continue;
      const b = table[id] || BIOME_FALLBACK_DEF;
      legend.push({ id, key: b.key, name: b.name, color: b.color, count: biomeCounts[id], pct: Math.round((biomeCounts[id] / count) * 1000) / 10 });
    }
    legend.sort((a, b) => (b.count - a.count) || (a.id - b.id));

    // 史莱姆区块：按 Java 版判定公式
    // 3D 模式：地图的「1 格」当作 1 个区块映射到区块坐标；
    // 2D 区块模式：1 格 = 1 个方块，每 16×16 格为一个区块，命中的区块整块铺满绿色掩码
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
      mc,
      version: String(o.version || ''),
      biomeTable: table,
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
        waterPct: Math.round((waterCount / count) * 1000) / 10,
        biomeCount: legend.length,
      },
      legend,
      sampler,
      is2dMap: false,
      dispose() { if (this.sampler) this.sampler.dispose(); },
    };
    gen.markers = placeMarkers(gen);
    return gen;
  }

  /**
   * 2D 区块地图状态（5×5 起、无上限区块）：不生成整张高分辨率数组，而是保留世界采样器；
   * 界面按缩放级别把地图切成 32×32 像素的瓦片按需查询引擎群系绘制，结构标记由 collectMarkers
   * 按当前可见的区块范围按区域格加载（可向任意方向拖动，拖到未加载区域只算看到的部分）。
   */
  function createMap(opts) {
    const o = opts || {};
    const chunkN = clampChunks(o.chunks);
    const size = chunkN * 16;
    const origin = -Math.floor(size / 2);
    const sampler = makeSampler({ seed: o.seed, profile: o.profile, version: o.version, mc: o.mc, releaseTime: o.releaseTime, label: o.label });
    const table = sampler.table;
    const sampleAt = (col, row) => sampler.sample(col + origin, row + origin);

    // 16×16 粗采样：真实群系占比 / 图例 / 水域占比
    const G = 16;
    const counts = new Uint32Array(256);
    let water = 0;
    let total = 0;
    for (let j = 0; j < G; j += 1) {
      for (let i = 0; i < G; i += 1) {
        const col = Math.min(size - 1, Math.floor(((i + 0.5) / G) * size));
        const row = Math.min(size - 1, Math.floor(((j + 0.5) / G) * size));
        const id = sampler.biomeAt(col + origin, row + origin) & 0xff;
        counts[id] += 1;
        if (isWaterBiome(id)) water += 1;
        total += 1;
      }
    }
    const legend = [];
    for (let id = 0; id < 256; id += 1) {
      if (!counts[id]) continue;
      const b = table[id] || BIOME_FALLBACK_DEF;
      legend.push({ id, key: b.key, name: b.name, color: b.color, count: counts[id], pct: Math.round((counts[id] / total) * 1000) / 10 });
    }
    legend.sort((a, b) => (b.count - a.count) || (a.id - b.id));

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
      mc: sampler.mc,
      version: String(o.version || ''),
      biomeTable: table,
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
        minHeight: 0,
        maxHeight: 0,
        meanHeight: 0,
        waterPct: Math.round((water / total) * 1000) / 10,
        biomeCount: legend.length,
        approx: true,
      },
      legend,
      sampler,
      sampleAt,
      is2dMap: true,
      dispose() { if (this.sampler) this.sampler.dispose(); },
    };
    // 结构标记不在建图时整幅预计算（2048×2048 区块整幅有二十多万个标记，会卡顿）：
    // 2D 界面把 gen.markers 指向自己按可见范围加载的数组，用 collectMarkers 增量补齐；
    // 需要一次性取某个矩形的全部标记时直接调用 collectMarkers(gen, rect)。
    gen.markers = [];
    return gen;
  }

  // ---------------- 要塞（移植自 Cubiomes：initFirstStronghold / nextStronghold / locateBiome） ----------------

  const J_MASK48 = (1n << 48n) - 1n;
  function jSetSeed(s48) {
    return (BigInt.asUintN(64, BigInt(s48)) ^ 0x5deece66dn) & J_MASK48;
  }
  function jNext(state, bits) {
    state.v = (state.v * 0x5deece66dn + 0xbn) & J_MASK48;
    return Number(state.v >> BigInt(48 - bits));
  }
  function jNextInt(state, n) {
    if (n <= 0) return 0;
    const m = n - 1;
    if ((m & n) === 0) return Number((BigInt(n) * BigInt(jNext(state, 31))) >> 31n);
    let bits = jNext(state, 31);
    let val = bits % n;
    while (((bits - val + m) | 0) < 0) {
      bits = jNext(state, 31);
      val = bits % n;
    }
    return val;
  }
  function jNextDouble(state) {
    const hi = BigInt(jNext(state, 26));
    const lo = BigInt(jNext(state, 27));
    return Number((hi << 27n) + lo) / 9007199254740992;
  }
  function jNextLong(state) {
    const hi = BigInt(jNext(state, 32) >>> 0);
    const lo = BigInt(jNext(state, 32) >>> 0);
    return ((hi << 32n) | lo) & 0xffffffffffffn;
  }

  function isOceanicId(id) {
    return id === 0 || id === 24 || (id >= 44 && id <= 50);
  }
  function isOverworldBiome(mc, id) {
    if (id >= 54 && id <= 126) return false;
    if (id >= 40 && id <= 43) return false;
    if (id >= 170 && id <= 173) return false;
    switch (id) {
      case 8: case 9: return false;                 // nether_wastes / the_end
      case 10: return mc <= 9 || mc >= 16;          // frozen_ocean
      case 20: return mc <= 9;                      // mountain_edge
      case 47: case 127: return false;              // deep_warm_ocean / the_void
      case 155: return mc <= 11 || mc >= 14;        // tall_birch_forest
      case 174: case 175: return mc >= 22;          // dripstone_caves / lush_caves
      default: return true;
    }
  }
  function isStrongholdBiome(mc, id) {
    if (!isOverworldBiome(mc, id)) return false;
    if (isOceanicId(id)) return false;
    switch (id) {
      case 1: case 14: case 19: return mc >= 10;    // plains / mushroom_fields / taiga_hills
      case 6: return mc <= 9;                       // swamp (<=1.6)
      case 7: case 11: case 16: case 26: case 134: return false; // river / frozen_river / beach / snowy_beach / swamp_hills
      case 15: return mc >= 16;                     // mushroom_field_shore
      case 25: return mc <= 21;                     // stone_shore (<=1.17)
      case 168: case 169: return mc <= 18 || mc >= 22; // bamboo_jungle / bamboo_jungle_hills
      case 183: case 184: return false;             // deep_dark / mangrove_swamp
      default: return true;
    }
  }
  function strongholdValidMasks(mc) {
    let validB = 0n;
    let validM = 0n;
    for (let i = 0; i < 64; i += 1) {
      if (isStrongholdBiome(mc, i)) validB |= 1n << BigInt(i);
      if (isStrongholdBiome(mc, i + 128)) validM |= 1n << BigInt(i);
    }
    return { validB, validM };
  }
  function matchStrongholdId(id, validB, validM) {
    if (id < 0) return false;
    if (id < 128) return ((validB >> BigInt(id)) & 1n) === 1n;
    if (id < 192) return ((validM >> BigInt(id - 128)) & 1n) === 1n;
    return false;
  }

  // locateBiome：在 (x, z) 附近半径 112 方块内寻找符合强要塞群系的位置（含随机流消耗，与 cubiomes 逐位一致）
  function locateStrongholdBiome(ctx, mc, x, y, z, radius, validB, validM, rng) {
    const eng = ENGINE;
    const out = { x, z };
    let found = 0;
    if (mc >= 22) {
      // 1.18+：按 4 方块单元螺旋扫描，单元坐标 = 方块 >> 2
      const cx = x >> 2;
      const cz = z >> 2;
      const rad = radius >> 2;
      const side = rad * 2 + 1;
      const ids = eng.fillBiomes(ctx, cx - rad, cz - rad, side, side, 4, y);
      if (ids) {
        for (let j = -rad; j <= rad; j += 1) {
          const rowOff = (j + rad) * side;
          for (let i = -rad; i <= rad; i += 1) {
            const id = ids[rowOff + (i + rad)];
            if (!matchStrongholdId(id, validB, validM)) continue;
            if (found === 0 || jNextInt(rng, found + 1) === 0) {
              out.x = (cx + i) * 4;
              out.z = (cz + j) * 4;
            }
            found += 1;
          }
        }
      }
    } else {
      const x1 = (x - radius) >> 2;
      const z1 = (z - radius) >> 2;
      const x2 = (x + radius) >> 2;
      const z2 = (z + radius) >> 2;
      const width = x2 - x1 + 1;
      const height = z2 - z1 + 1;
      const ids = eng.fillBiomes(ctx, x1, z1, width, height, 4, y);
      if (ids) {
        if (mc >= 16) {
          let j = 2;
          for (let i = 0; i < width * height; i += 1) {
            if (!matchStrongholdId(ids[i], validB, validM)) continue;
            if (found === 0 || jNextInt(rng, j++) === 0) {
              out.x = (x1 + (i % width)) * 4;
              out.z = (z1 + Math.floor(i / width)) * 4;
              found = 1;
            }
          }
        } else {
          for (let i = 0; i < width * height; i += 1) {
            if (!matchStrongholdId(ids[i], validB, validM)) continue;
            if (found === 0 || jNextInt(rng, found + 1) === 0) {
              out.x = (x1 + (i % width)) * 4;
              out.z = (z1 + Math.floor(i / width)) * 4;
            }
            found += 1;
          }
        }
      }
    }
    return out;
  }

  const strongholdCache = new Map();
  function strongholdsFor(ctx, mc, seed64, maxCount) {
    const limit = Math.max(1, maxCount || 9);
    const key = `${mc}:${seed64}`;
    const cached = strongholdCache.get(key);
    if (cached && cached.length >= limit) return cached.slice(0, limit);
    if (mc < 2) return [];
    const list = cached ? cached.slice() : [];
    const state = { v: jSetSeed(BigInt.asUintN(64, BigInt(String(seed64)))) };
    let angle = 2 * Math.PI * jNextDouble(state);
    let dist;
    if (mc >= 12) dist = 4 * 32 + (jNextDouble(state) - 0.5) * 32 * 2.5;
    else dist = (1.25 + jNextDouble(state)) * 32;
    let approx = { x: Math.round(Math.cos(angle) * dist) * 16 + 8, z: Math.round(Math.sin(angle) * dist) * 16 + 8 };
    let ringnum = 0;
    let ringmax = 3;
    let ringidx = 0;
    let index = 0;
    const maxTotal = mc >= 12 ? 128 : 3;
    const masks = strongholdValidMasks(mc);
    while (list.length < limit && index < maxTotal) {
      let pos;
      if (mc > 23) {
        const lbr = { v: jSetSeed(jNextLong(state)) };
        pos = locateStrongholdBiome(ctx, mc, approx.x, 0, approx.z, 112, masks.validB, masks.validM, lbr);
      } else {
        pos = locateStrongholdBiome(ctx, mc, approx.x, 0, approx.z, 112, masks.validB, masks.validM, state);
      }
      list.push({ x: (pos.x & ~15) + 4, z: (pos.z & ~15) + 4 });
      ringidx += 1;
      angle += (2 * Math.PI) / ringmax;
      if (ringidx === ringmax) {
        ringnum += 1;
        ringidx = 0;
        ringmax = ringmax + Math.floor((2 * ringmax) / (ringnum + 1));
        if (ringmax > maxTotal - index) ringmax = maxTotal - index;
        angle += jNextDouble(state) * Math.PI * 2;
      }
      if (mc >= 12) dist = 4 * 32 + 6 * ringnum * 32 + (jNextDouble(state) - 0.5) * 32 * 2.5;
      else dist = (1.25 + jNextDouble(state)) * 32;
      approx = { x: Math.round(Math.cos(angle) * dist) * 16 + 8, z: Math.round(Math.sin(angle) * dist) * 16 + 8 };
      index += 1;
    }
    strongholdCache.set(key, list);
    if (strongholdCache.size > 32) {
      const oldest = strongholdCache.keys().next().value;
      strongholdCache.delete(oldest);
    }
    return list.slice(0, limit);
  }

  // ---------------- 史莱姆区块 ----------------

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

  // ---------------- 结构标记（真实位置） ----------------

  function placeMarkers(gen) {
    const eng = ENGINE;
    if (!eng || !gen || !gen.sampler || !gen.sampler.ctx) return [];
    const size = gen.size;
    const half = size / 2;
    const origin = gen.origin !== undefined ? gen.origin : -Math.floor(size / 2);
    const mc = gen.mc || gen.sampler.mc || ENGINE_MC_LATEST;
    const ctx = gen.sampler.ctx;
    const table = gen.biomeTable || gen.sampler.table || biomeTable(mc);
    const halves = seedHalves(gen.seedInfo.seed64);
    const out = [];

    // 统一取格子数据：数组模式（generate）直接查表；2D 地图模式（createMap）向采样器按需取值并记忆
    const hasArrays = Boolean(gen.heights && gen.biomes);
    const memo = hasArrays ? null : new Map();
    const cellAt = (col, row) => {
      if (col < 0 || col >= size || row < 0 || row >= size) return 0;
      if (hasArrays) return gen.heights[row * size + col] | (gen.biomes[row * size + col] << 8);
      const k = row * size + col;
      let v = memo.get(k);
      if (v === undefined) { v = gen.sampleAt(col, row); memo.set(k, v); }
      return v;
    };

    const makeMarker = (def, col, row, wx, wz, extra) => {
      const safeCol = clamp(Math.round(col), 0, size - 1);
      const safeRow = clamp(Math.round(row), 0, size - 1);
      let biomeId = -1;
      let h = 0;
      if (hasArrays) {
        const pk = cellAt(safeCol, safeRow);
        biomeId = pk >> 8;
        h = pk & 255;
      } else if (def.sub) {
        // 2D 地图模式：需要按群系区分名称的结构（村庄）才即时查询群系，其余标记在显示提示时再查
        biomeId = gen.sampler.biomeAt(wx, wz) & 0xff;
      }
      const biome = biomeId >= 0 ? (table[biomeId] || BIOME_FALLBACK_DEF) : null;
      const m = {
        type: def.key,
        name: def.name,
        color: def.color,
        shape: def.shape,
        deep: Boolean(def.deep),
        col: safeCol,
        row: safeRow,
        bx: wx,
        bz: wz,
        x: wx + 0.5,
        y: h + 0.75,
        z: wz + 0.5,
        ground: h,
        biome: biome ? biome.key : '',
        biomeName: biome ? biome.name : '',
        sub: extra && extra.sub !== undefined ? extra.sub : (def.sub && biome ? def.sub(biome) : ''),
        note: extra && extra.note !== undefined ? extra.note : (def.note || ''),
      };
      if (extra && extra.offMap) {
        m.offMap = true;
        m.px = extra.px;
        m.pz = extra.pz;
      }
      return m;
    };

    const seenByType = new Map();
    const addUnique = (def, wx, wz, extra) => {
      const col = wx - origin;
      const row = wz - origin;
      if (col < 0 || col >= size || row < 0 || row >= size) return;
      let set = seenByType.get(def.key);
      if (!set) { set = new Set(); seenByType.set(def.key, set); }
      const k = `${col},${row}`;
      if (set.has(k)) return;
      set.add(k);
      out.push(makeMarker(def, col, row, wx, wz, extra));
    };

    // 1) 真实结构：按各结构的区域尺寸遍历地图覆盖的区域，取候选点并做群系可行性校验
    const cMin = Math.floor(origin / 16);
    const cMax = Math.floor((origin + size - 1) / 16);
    MARKERS.forEach((def) => {
      if (def.special || def.overlay || def.stype === undefined) return;
      if (!markerAvailable(def, mc)) return;
      const rs = eng.regionSize(def.stype, mc);
      if (rs <= 0) return;
      const r0 = Math.floor(cMin / rs);
      const r1 = Math.floor(cMax / rs);
      for (let rz = r0; rz <= r1; rz += 1) {
        for (let rx = r0; rx <= r1; rx += 1) {
          const pos = eng.structurePos(def.stype, mc, halves.lo, halves.hi, rx, rz);
          if (!pos) continue;
          if (pos.x < origin || pos.x >= origin + size || pos.z < origin || pos.z >= origin + size) continue;
          if (!eng.viable(ctx, def.stype, pos.x, pos.z)) continue;
          addUnique(def, pos.x, pos.z);
        }
      }
    });

    // 2) 世界出生点：引擎按真实出生点算法计算；在地图范围外时钉在最近的地图边缘并显示真实坐标
    const spawnDef = MARKERS_BY_KEY.spawn;
    const sp = eng.spawn(ctx);
    if (sp) {
      const inside = sp.x >= origin && sp.x < origin + size && sp.z >= origin && sp.z < origin + size;
      if (inside) {
        addUnique(spawnDef, sp.x, sp.z);
      } else {
        const px = clamp(sp.x, -half + 2, half - 3);
        const pz = clamp(sp.z, -half + 2, half - 3);
        out.push(makeMarker(spawnDef, px - origin, pz - origin, sp.x, sp.z, {
          sub: '出生点在当前地图范围外',
          offMap: true,
          px: px + 0.5,
          pz: pz + 0.5,
        }));
      }
    }

    // 3) 要塞：按 cubiomes 的环形分布算法计算，取落在地图范围内的若干座。
    // 最近的要塞也在地图中心约 1300 格以外，范围不够时跳过（结果按 种子+版本 缓存，放大范围时只算一次）
    if (half >= 1296) {
      const shDef = MARKERS_BY_KEY.stronghold;
      const centrals = strongholdsFor(ctx, mc, gen.seedInfo.seed64, 9);
      centrals.forEach((p, k) => {
        if (p.x < origin || p.x >= origin + size || p.z < origin || p.z >= origin + size) return;
        addUnique(shDef, p.x, p.z, { sub: `第 ${k + 1} 座` });
      });
    }

    // 按目录顺序排列，保证输出稳定
    const order = {};
    MARKERS.forEach((d, i) => { order[d.key] = i; });
    out.sort((a, b) => (order[a.type] - order[b.type]) || (a.row - b.row) || (a.col - b.col));
    return out;
  }

  // ---------------- 2D 按需结构标记（拖动 / 缩放到未加载区域时只计算可见范围） ----------------

  // 构造单个结构标记（世界坐标）；def.sub 存在时（村庄等）即时查询群系以给出具体名称
  function buildMarker(gen, def, wx, wz, extra) {
    const origin = gen.origin !== undefined ? gen.origin : 0;
    const table = gen.biomeTable || (gen.sampler && gen.sampler.table) || biomeTable(gen.mc || ENGINE_MC_LATEST);
    let biome = null;
    if (def.sub && gen.sampler && typeof gen.sampler.biomeAt === 'function') {
      const id = gen.sampler.biomeAt(wx, wz) & 0xff;
      biome = table[id] || BIOME_FALLBACK_DEF;
    }
    const m = {
      type: def.key,
      name: def.name,
      color: def.color,
      shape: def.shape,
      deep: Boolean(def.deep),
      col: wx - origin,
      row: wz - origin,
      bx: wx,
      bz: wz,
      x: wx + 0.5,
      y: 0.75,
      z: wz + 0.5,
      ground: 0,
      biome: biome ? biome.key : '',
      biomeName: biome ? biome.name : '',
      sub: extra && extra.sub !== undefined ? extra.sub : (def.sub && biome ? def.sub(biome) : ''),
      note: extra && extra.note !== undefined ? extra.note : (def.note || ''),
      ord: MARKER_ORDER[def.key] || 0,
    };
    if (extra && extra.offMap) {
      m.offMap = true;
      m.px = extra.px;
      m.pz = extra.pz;
    }
    return m;
  }

  /**
   * 收集落在区块矩形 rect（{ cMin, cMax, rMin, rMax }，含端点，单位：区块）内的结构标记。
   * - 稀疏结构按各自区域尺寸遍历区域格；密集结构（区域尺寸 ≤ 1 区块：矿井 / 紫晶洞 / 埋藏宝藏 / 沙漠水井）
   *   用 skipDense / denseOnly 控制：缩小时数量太多，由界面决定是否加载；
   * - opts.cache（Map）跨调用缓存「类型:区域X,区域Z → 标记 | false」，拖动地图时只计算新增区域；
   * - 世界出生点与要塞落在 rect 内时一并返回；返回结果按目录顺序、行、列排序，稳定可复现。
   */
  function collectMarkers(gen, rect, opts) {
    const eng = ENGINE;
    const o = opts || {};
    const out = [];
    if (!eng || !gen || !gen.sampler || !gen.sampler.ctx || !rect) return out;
    const mc = gen.mc || gen.sampler.mc || ENGINE_MC_LATEST;
    const ctx = gen.sampler.ctx;
    const halves = seedHalves(gen.seedInfo.seed64);
    const cMin = Math.floor(rect.cMin);
    const cMax = Math.ceil(rect.cMax);
    const rMin = Math.floor(rect.rMin);
    const rMax = Math.ceil(rect.rMax);
    if (cMax < cMin || rMax < rMin) return out;
    const bx0 = cMin * 16;
    const bx1 = (cMax + 1) * 16;
    const bz0 = rMin * 16;
    const bz1 = (rMax + 1) * 16;
    const cache = o.cache || null;
    const inRect = (m) => m && m.bx >= bx0 && m.bx < bx1 && m.bz >= bz0 && m.bz < bz1;

    MARKERS.forEach((def) => {
      if (def.special || def.overlay || def.stype === undefined) return;
      if (!markerAvailable(def, mc)) return;
      const rs = eng.regionSize(def.stype, mc);
      if (rs <= 0) return;
      const dense = rs <= 1;
      if (dense) { if (o.skipDense) return; } else if (o.denseOnly) return;
      // 密集结构（每区块一格，区域尺寸 ≤ 1 区块）条目数巨大且随视野移动几乎不重复命中，直接当场计算，不进区域缓存
      const useCache = Boolean(cache) && !dense;
      const rx0 = Math.floor(cMin / rs);
      const rx1 = Math.floor(cMax / rs);
      const rz0 = Math.floor(rMin / rs);
      const rz1 = Math.floor(rMax / rs);
      for (let rz = rz0; rz <= rz1; rz += 1) {
        for (let rx = rx0; rx <= rx1; rx += 1) {
          let val;
          const ck = useCache ? (def.key + ':' + rx + ',' + rz) : '';
          if (useCache && cache.has(ck)) {
            val = cache.get(ck);
          } else {
            val = false;
            const pos = eng.structurePos(def.stype, mc, halves.lo, halves.hi, rx, rz);
            if (pos && eng.viable(ctx, def.stype, pos.x, pos.z)) val = buildMarker(gen, def, pos.x, pos.z);
            if (useCache) {
              cache.set(ck, val);
              if (cache.size > MARKER_CACHE_MAX) {
                let drop = Math.max(1024, Math.floor(MARKER_CACHE_MAX * 0.2));
                for (const key of cache.keys()) {
                  cache.delete(key);
                  drop -= 1;
                  if (drop <= 0) break;
                }
              }
            }
          }
          if (val && inRect(val)) out.push(val);
        }
      }
    });

    if (!o.denseOnly) {
      // 世界出生点：落在 rect 内时返回（视野外由界面钉在画面边缘显示方向）
      if (gen._spawnPos === undefined) gen._spawnPos = eng.spawn(ctx) || false;
      const sp = gen._spawnPos;
      if (sp && sp.x >= bx0 && sp.x < bx1 && sp.z >= bz0 && sp.z < bz1) {
        out.push(buildMarker(gen, MARKERS_BY_KEY.spawn, sp.x, sp.z));
      }
      // 要塞：环形分布的 9 座，落在 rect 内时返回（结果按 种子+版本 缓存）
      const shDef = MARKERS_BY_KEY.stronghold;
      if (markerAvailable(shDef, mc)) {
        strongholdsFor(ctx, mc, gen.seedInfo.seed64, 9).forEach((p, k) => {
          if (p.x < bx0 || p.x >= bx1 || p.z < bz0 || p.z >= bz1) return;
          out.push(buildMarker(gen, shDef, p.x, p.z, { sub: `第 ${k + 1} 座` }));
        });
      }
    }

    out.sort((a, b) => (a.ord - b.ord) || (a.row - b.row) || (a.col - b.col) || (a.bx - b.bx) || (a.bz - b.bz));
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
  function buildMesh(gen) {
    const size = gen.size;
    const heights = gen.heights;
    const biomes = gen.biomes;
    const sea = gen.seaLevel;
    const half = size / 2;
    const table = gen.biomeTable || biomeTable(gen.mc || ENGINE_MC_LATEST);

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
        const bio = table[biomes[idx]] || BIOME_FALLBACK_DEF;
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
    const markerImgs = {};            // 结构标记图标（原版物品材质，预加载后直接画在 2D 地图上）
    let drawn2d = [];                 // 2D 当前帧实际绘制的标记（含屏幕坐标），用于悬停 / 点击命中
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
    const TILE_BANDS = Array.from({ length: 23 }, (_, k) => 32 * Math.pow(2, k)); // 每瓦片覆盖方块数（32·2^k，32 … 134217728；缩得再小也有瓦片档位）
    const TILE_TARGET_PX = TILE_PX;     // 瓦片在屏幕上的边长下限：尽量让 1 个瓦片像素 ≈ 1 屏幕像素（清晰不糊）
    const TILE_BUDGET = 2400;           // 每帧瓦片生成预算（引擎单元 / 单点采样次数，约 15~20ms；为空时至少生成 1 块）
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
          : '拖动平移地图（拖到未加载区域按需加载）· 滚轮缩放视野（最小 5×5，缩小无上限）· 双击恢复 20×20 · 悬停/点击图钉查看标记';
      }
      if (modeSeg) setActiveButton(modeSeg, 'data-sm-mode', mode3d ? '3d' : '2d');
      if (btnReset) btnReset.title = mode3d ? '重置相机视角' : '恢复默认视图（20×20 区块居中）';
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

    // 由缩放比例换算视野区块范围 N（N×N 区块，5..CHUNK_MAX）：放大 → 范围变小，缩小 → 范围变大
    function rangeFromScale(sc) {
      const span = view2d.span || baseSpan2D();
      return clamp(Math.round(span / (Math.max(0.0001, sc) * 16)), CHUNK_MIN, CHUNK_MAX);
    }

    // 某个区块范围 N×N 整幅贴合视口时的缩放比例
    function fitScaleForRange(n) {
      const span = view2d.span || baseSpan2D();
      return clamp(span / (clampChunks(n) * 16), view2d.minScale || 0.01, view2d.maxScale || 16);
    }

    // 平移限位：dx/dy 是世界原点 (0,0) 在画布上的位置。
    // 地图世界为 ±WORLD_HALF 方块（±33,554,432 区块），视口可在世界范围内向任意方向自由拖动，但不允许拖出世界之外；
    // 缩到最小时整幅世界恰好铺满视口长边，超出世界的那一维自动居中（世界比原来的 2048×2048 大 16384 倍，等同无上限）。
    function clampPan2D(sc, dx, dy) {
      if (!current) return [dx, dy];
      const { cw, ch } = mapDims2D();
      const half = WORLD_HALF * sc;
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
      // 缩小下限 = 整幅世界（±33,554,432 区块）恰好铺满视口长边（世界始终盖满视口，不留黑边）
      view2d.minScale = Math.max(1e-9, fitAll);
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

    // 提交视野范围：按新范围更新统计 / 图例 / 区块数（瓦片按世界坐标缓存、采样器不变，无需清空）
    function commitRange2D(n) {
      const v = clamp(Math.round(Number(n)) || CHUNK_DEFAULT, CHUNK_MIN, CHUNK_MAX);
      if (prefs.chunks !== v) { prefs.chunks = v; savePrefs(); }
      syncRangeLabel(v);
      if (!current || mode3d || (current.is2dMap && current.chunks === v)) return;
      const t0 = (window.performance && performance.now) ? performance.now() : Date.now();
      const meta = findVersionMeta(prefs.version);
      disposeCurrent();
      current = createMap({ seed: prefs.seed, version: prefs.version, mc: meta.mc, releaseTime: meta.releaseTime, profile: meta.profile, chunks: v, label: meta.label });
      current.elapsed = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
      // 地图的 origin 随范围变化，已加载标记的 col/row 以新 origin 重新计算；瓦片按世界坐标缓存，不受影响
      current.markers = markers2d;
      resetMarkers2D();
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

    // 当前地图中属于「每区块级」密集结构的标记类型（区域尺寸 ≤ 1 区块），用于缩小时自动隐藏
    let denseTypesSrc = null;
    let denseTypesCache = null;
    function denseTypesOf(g) {
      if (denseTypesSrc === g && denseTypesCache) return denseTypesCache;
      const set = new Set();
      if (g && ENGINE) {
        MARKERS.forEach((d) => {
          if (d.stype !== undefined && ENGINE.regionSize(d.stype, g.mc || ENGINE_MC_LATEST) <= 1) set.add(d.key);
        });
      }
      denseTypesSrc = g;
      denseTypesCache = set;
      return set;
    }

    // ---------- 2D 结构标记按需加载（拖动 / 缩放到未加载区域时只计算可见范围） ----------
    const markers2d = [];              // 已加载的结构标记（current.markers 指向本数组）
    const markerKeys2d = new Set();    // 去重：类型 + 世界方块坐标
    const markerCache2d = new Map();   // 区域格缓存：`类型:区域X,区域Z` → 标记 | false
    let markerRect2d = null;           // 已加载稀疏结构标记的区块矩形
    let denseRect2d = null;            // 已加载密集结构标记（区域尺寸 ≤ 1 区块）的区块矩形
    let spawnMarker2d = null;          // 世界出生点标记（每张地图一个）
    let chipsHtml = '';                // 图例芯片上次渲染的 HTML（内容没变时不重写 DOM，避免拖动地图时闪烁）
    const markerTasks2d = [];          // 待加载的区块矩形队列（范围很大时切条逐帧加载，避免一次卡住）

    function resetMarkers2D() {
      markers2d.length = 0;
      markerKeys2d.clear();
      markerCache2d.clear();
      markerTasks2d.length = 0;
      markerRect2d = null;
      denseRect2d = null;
      spawnMarker2d = null;
    }

    function addMarker2d(m) {
      const k = m.type + ':' + m.bx + ',' + m.bz;
      if (markerKeys2d.has(k)) return false;
      markerKeys2d.add(k);
      markers2d.push(m);
      return true;
    }

    // 世界出生点：每个地图算一次并始终保留，拖到别的区域时钉在画面边缘提示方向
    function ensureSpawnMarker2d() {
      if (spawnMarker2d !== null || !current || !current.sampler || !current.sampler.ctx || !ENGINE) return;
      const sp = ENGINE.spawn(current.sampler.ctx);
      if (!sp) { spawnMarker2d = false; return; }
      spawnMarker2d = buildMarker(current, MARKERS_BY_KEY.spawn, sp.x, sp.z);
      addMarker2d(spawnMarker2d);
    }

    // 当前视口（裁到世界范围内）覆盖的区块矩形
    function viewChunkRect2d() {
      if (!current || !canvas2d) return null;
      const { cw, ch } = mapDims2D();
      const sc = Math.max(1e-6, view2d.scale);
      const bx0 = Math.max(-WORLD_HALF, (0 - view2d.dx) / sc);
      const bx1 = Math.min(WORLD_HALF, (cw - view2d.dx) / sc);
      const bz0 = Math.max(-WORLD_HALF, (0 - view2d.dy) / sc);
      const bz1 = Math.min(WORLD_HALF, (ch - view2d.dy) / sc);
      if (bx1 <= bx0 || bz1 <= bz0) return null;
      return {
        cMin: Math.max(-WORLD_CHUNKS, Math.floor(bx0 / 16)),
        cMax: Math.min(WORLD_CHUNKS - 1, Math.ceil(bx1 / 16) - 1),
        rMin: Math.max(-WORLD_CHUNKS, Math.floor(bz0 / 16)),
        rMax: Math.min(WORLD_CHUNKS - 1, Math.ceil(bz1 / 16) - 1),
      };
    }

    // a 中不在 b 内的若干矩形（a、b 均为区块矩形 { cMin, cMax, rMin, rMax }）
    function rectSubtract2d(a, b) {
      if (!b) return [a];
      if (a.cMax < b.cMin || a.cMin > b.cMax || a.rMax < b.rMin || a.rMin > b.rMax) return [a];
      const out = [];
      if (a.rMin < b.rMin) out.push({ cMin: a.cMin, cMax: a.cMax, rMin: a.rMin, rMax: Math.min(a.rMax, b.rMin - 1) });
      if (a.rMax > b.rMax) out.push({ cMin: a.cMin, cMax: a.cMax, rMin: Math.max(a.rMin, b.rMax + 1), rMax: a.rMax });
      const rMin = Math.max(a.rMin, b.rMin);
      const rMax = Math.min(a.rMax, b.rMax);
      if (a.cMin < b.cMin) out.push({ cMin: a.cMin, cMax: Math.min(a.cMax, b.cMin - 1), rMin, rMax });
      if (a.cMax > b.cMax) out.push({ cMin: Math.max(a.cMin, b.cMax + 1), cMax: a.cMax, rMin, rMax });
      return out.filter((r) => r.cMin <= r.cMax && r.rMin <= r.rMax);
    }

    function rectUnion2d(a, b) {
      if (!a) return { cMin: b.cMin, cMax: b.cMax, rMin: b.rMin, rMax: b.rMax };
      return {
        cMin: Math.min(a.cMin, b.cMin), cMax: Math.max(a.cMax, b.cMax),
        rMin: Math.min(a.rMin, b.rMin), rMax: Math.max(a.rMax, b.rMax),
      };
    }

    function loadMarkers2d(rect, which) {
      let added = 0;
      const list = collectMarkers(current, rect, {
        cache: markerCache2d,
        skipDense: which === 'sparse',
        denseOnly: which === 'dense',
      });
      for (let i = 0; i < list.length; i += 1) {
        if (addMarker2d(list[i])) added += 1;
      }
      return added;
    }

    // 把需要加载的区块矩形放进队列：范围很大时横向切成条带，逐帧按时间预算加载；
    // 稀疏结构跨条带重复的区域格由区域缓存命中，密集结构（区域尺寸 ≤ 1 区块）只在放大时加载、面积很小，不再切分
    function enqueueMarkerRects(rect, which) {
      const w = rect.cMax - rect.cMin + 1;
      const h = rect.rMax - rect.rMin + 1;
      const maxCells = which === 'dense' ? 20000 : 12000;
      if (w <= 0 || h <= 0) return;
      const strips = Math.ceil((w * h) / maxCells);
      if (strips <= 1) { markerTasks2d.push({ rect, which }); return; }
      const rows = Math.max(1, Math.ceil(h / strips));
      for (let r = rect.rMin; r <= rect.rMax; r += rows) {
        markerTasks2d.push({ rect: { cMin: rect.cMin, cMax: rect.cMax, rMin: r, rMax: Math.min(rect.rMax, r + rows - 1) }, which });
      }
    }

    // 补齐当前可见范围内尚未加载的结构标记：稀疏结构随拖动加载；密集结构（区域尺寸 ≤ 1 区块）仅在放大到能看清区块网格时加载。
    // 单次调用最多花约 10ms 计算标记，剩余任务留给接下来的帧（draw2D 会继续 request2D），拖拽 / 缩放动画不卡顿。
    function ensureMarkersForView() {
      if (!current || mode3d || !current.sampler || !current.sampler.ctx || !ENGINE) return false;
      const rect = viewChunkRect2d();
      if (!rect) return false;
      // 缩得很远（视野区块数超过原来 2048×2048 的上限）时不再逐个加载结构标记：
      // 只保留已加载的标记与出生点，避免一次请求上亿个区块把页面卡死
      const skipLoad = (rect.cMax - rect.cMin + 1) * (rect.rMax - rect.rMin + 1) > MARKER_LOAD_MAX_CHUNKS;
      const need = {
        cMin: clamp(rect.cMin - 1, -WORLD_CHUNKS, WORLD_CHUNKS - 1),
        cMax: clamp(rect.cMax + 1, -WORLD_CHUNKS, WORLD_CHUNKS - 1),
        rMin: clamp(rect.rMin - 1, -WORLD_CHUNKS, WORLD_CHUNKS - 1),
        rMax: clamp(rect.rMax + 1, -WORLD_CHUNKS, WORLD_CHUNKS - 1),
      };
      const outside = (box) => !box || need.cMin < box.cMin || need.cMax > box.cMax || need.rMin < box.rMin || need.rMax > box.rMax;
      const wantDense = view2d.scale * 16 >= 14;
      let added = 0;
      if (!skipLoad && outside(markerRect2d)) {
        const parts = rectSubtract2d(need, markerRect2d);
        for (let i = 0; i < parts.length; i += 1) enqueueMarkerRects(parts[i], 'sparse');
        markerRect2d = rectUnion2d(markerRect2d, need);
      }
      if (!skipLoad && wantDense && outside(denseRect2d)) {
        const parts = rectSubtract2d(need, denseRect2d);
        for (let i = 0; i < parts.length; i += 1) enqueueMarkerRects(parts[i], 'dense');
        denseRect2d = rectUnion2d(denseRect2d, need);
      }
      if (markerTasks2d.length) {
        const nowFn = () => ((window.performance && performance.now) ? performance.now() : Date.now());
        const t0 = nowFn();
        while (markerTasks2d.length) {
          const task = markerTasks2d.shift();
          added += loadMarkers2d(task.rect, task.which);
          if (nowFn() - t0 > 10 && markerTasks2d.length) break;
        }
      }
      if (!skipLoad && !markerTasks2d.length && markers2d.length > MARKER_LIMIT_2D) {
        // 保护：长时间大幅拖动后只保留当前视野附近（区域格缓存保留最近结果，拖回看过的区域仍然很快）
        const keep = spawnMarker2d;
        markers2d.length = 0;
        markerKeys2d.clear();
        if (keep) addMarker2d(keep);
        enqueueMarkerRects(need, 'sparse');
        if (wantDense) enqueueMarkerRects(need, 'dense');
        markerRect2d = rectUnion2d(null, need);
        denseRect2d = wantDense ? rectUnion2d(null, need) : null;
        added += 1;
      }
      if (added > 0) {
        markers2d.sort((a, b) => (a.ord - b.ord) || (a.row - b.row) || (a.col - b.col) || (a.bx - b.bx) || (a.bz - b.bz));
        visibleMarkers = markers2d.filter((m) => !hiddenSet.has(m.type));
        renderChips();
      }
      return added > 0;
    }

    // 标记的世界坐标（地图中心为世界原点）；offMap 的出生点用钳制到地图边缘的显示坐标 px/pz
    function markerWorldX(m) { return m.px !== undefined ? m.px : m.x; }
    function markerWorldZ(m) { return m.pz !== undefined ? m.pz : m.z; }

    function projectMarker2d(m) {
      if (!current || !canvas2d) return null;
      let x = view2d.dx + markerWorldX(m) * view2d.scale;
      let y = view2d.dy + markerWorldZ(m) * view2d.scale;
      // 出生点（以及范围外标记）：在画面外时钉在可见边缘提示方向（而不是钉在地图方块边缘）
      if (m.offMap || m.type === 'spawn') {
        const pad = 18;
        const cw = view2d.cw || canvas2d.clientWidth || 0;
        const ch = view2d.ch || canvas2d.clientHeight || 0;
        const px = cw > pad * 2 ? clamp(x, pad, cw - pad) : x;
        const py = ch > pad * 2 ? clamp(y, pad, ch - pad) : y;
        m._off = Math.abs(px - x) > 0.5 || Math.abs(py - y) > 0.5;
        x = px;
        y = py;
      } else if (m._off) {
        m._off = false;
      }
      return { x, y };
    }

    function pickMarker2d(cssX, cssY) {
      let best = null;
      let bestD = 9999;
      for (let i = 0; i < drawn2d.length; i += 1) {
        const it = drawn2d[i];
        const d = Math.hypot(it.x - cssX, it.y - cssY);
        if (d <= it.r && d < bestD) { best = it.m; bestD = d; }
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

    // 生成一块瓦片：以世界方块坐标 (tx·band, tz·band) 为左上角的 band×band 方块区域，32×32 像素，
    // 每个像素直接按「群系纯色」上色（Chunkbase 风格：不做高程明暗、不做颜色平均），颜色取自引擎的真实群系。
    // 细档位用引擎按 4 方块精度批量生成群系后取像素内多数；粗档位对像素中心做单点查询，2048×2048 区块也能快速铺满。
    function buildTile2D(g, band, tx, tz) {
      if (typeof document === 'undefined') return null;
      const eng = ENGINE;
      if (!eng || !g || !g.sampler || !g.sampler.ctx) return null;
      const S = TILE_PX;
      const cv = document.createElement('canvas');
      cv.width = S;
      cv.height = S;
      const c2 = cv.getContext('2d');
      if (!c2) return null;
      const img = c2.createImageData(S, S);
      const data = img.data;
      const ctx = g.sampler.ctx;
      const mod = eng.mod;
      const step = band / S;
      const bx0 = tx * band;
      const bz0 = tz * band;
      const showSlime = !hiddenSet.has('slime');
      const cellSide = band >> 2; // 4 方块精度下的单元数（band 为 32 的倍数）
      const bulkMax = g.mc <= 21 ? eng.maxCells : 2048;
      let bulk = null;
      if (cellSide * cellSide <= bulkMax) {
        bulk = eng.fillBiomes(ctx, tx * cellSide, tz * cellSide, cellSide, cellSide, 4, BIOME_SAMPLE_Y);
      }
      const ids = new Uint8Array(S * S);
      if (bulk) {
        const vals = new Int32Array(16);
        for (let j = 0; j < S; j += 1) {
          const r0 = Math.min(cellSide - 1, Math.floor((j * step) / 4));
          const r1 = Math.min(cellSide, Math.max(r0 + 1, Math.ceil(((j + 1) * step) / 4)));
          for (let i = 0; i < S; i += 1) {
            const c0 = Math.min(cellSide - 1, Math.floor((i * step) / 4));
            const c1 = Math.min(cellSide, Math.max(c0 + 1, Math.ceil(((i + 1) * step) / 4)));
            // 每个像素最多取 4×4 个单元做多数表决（单元多于 4 个时等距抽样）
            const nStep = Math.max(1, Math.ceil((r1 - r0) / 4));
            const cStep = Math.max(1, Math.ceil((c1 - c0) / 4));
            let n = 0;
            for (let rr = r0; rr < r1; rr += nStep) {
              const rowOff = rr * cellSide;
              for (let cc = c0; cc < c1; cc += cStep) {
                if (n < 16) vals[n++] = bulk[rowOff + cc];
              }
            }
            let bestId = vals[0];
            let bestN = 0;
            for (let a = 0; a < n; a += 1) {
              let cnt = 0;
              for (let b = 0; b < n; b += 1) if (vals[b] === vals[a]) cnt += 1;
              if (cnt > bestN) { bestN = cnt; bestId = vals[a]; }
            }
            ids[j * S + i] = bestId & 0xff;
          }
        }
      } else {
        for (let j = 0; j < S; j += 1) {
          const wz = bz0 + Math.floor((j + 0.5) * step);
          for (let i = 0; i < S; i += 1) {
            const wx = bx0 + Math.floor((i + 0.5) * step);
            ids[j * S + i] = mod._wasm_ctx_get_biome(ctx, 1, wx, BIOME_SAMPLE_Y, wz) & 0xff;
          }
        }
      }
      const pal = eng.palette;
      for (let j = 0; j < S; j += 1) {
        for (let i = 0; i < S; i += 1) {
          const id = ids[j * S + i];
          const rgb = (pal && pal[id] && pal[id].rgb) || BIOME_FALLBACK_RGB;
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

    // 在地图上直接绘制结构标记：底板 + 对应的原版物品图标（16×16 材质，像素风最近邻缩放）
    function drawMarkerIcon(ctx, m, sx, sy, big) {
      const sz = big ? 24 : 18;
      const plate = sz + 6;
      const r = 5;
      const x0 = -plate / 2;
      const y0 = -plate / 2;
      ctx.save();
      ctx.translate(Math.round(sx), Math.round(sy));
      ctx.beginPath();
      ctx.moveTo(x0 + r, y0);
      ctx.lineTo(x0 + plate - r, y0);
      ctx.quadraticCurveTo(x0 + plate, y0, x0 + plate, y0 + r);
      ctx.lineTo(x0 + plate, y0 + plate - r);
      ctx.quadraticCurveTo(x0 + plate, y0 + plate, x0 + plate - r, y0 + plate);
      ctx.lineTo(x0 + r, y0 + plate);
      ctx.quadraticCurveTo(x0, y0 + plate, x0, y0 + plate - r);
      ctx.lineTo(x0, y0 + r);
      ctx.quadraticCurveTo(x0, y0, x0 + r, y0);
      ctx.closePath();
      ctx.fillStyle = m.shape === 1 ? 'rgba(16, 20, 30, 0.86)' : 'rgba(18, 24, 20, 0.82)';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
      ctx.shadowBlur = big ? 7 : 3;
      ctx.shadowOffsetY = 1;
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.lineWidth = big ? 2.2 : 1.4;
      ctx.strokeStyle = big ? '#ffffff' : (m.shape === 2 ? '#ffd75e' : 'rgba(255, 255, 255, 0.92)');
      ctx.stroke();
      const im = markerImgs[m.type];
      if (im && im.complete && im.naturalWidth > 0) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(im, -sz / 2, -sz / 2, sz, sz);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.3, 0, Math.PI * 2);
        ctx.fillStyle = m.color;
        ctx.fill();
      }
      ctx.restore();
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
      const W = WORLD_HALF;             // 世界范围半边长（方块）：±33,554,432 区块，拖到未加载区域时按可见范围按需生成瓦片与标记
      const S = W * 2;
      const x0 = ox - W * scale;
      const y0 = oy - W * scale;
      const side = S * scale;
      view2d.cw = cw;
      view2d.ch = ch;
      // 按当前可见范围补齐结构标记（未加载区域只算看到的部分）
      ensureSpawnMarker2d();
      ensureMarkersForView();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.fillRect(x0 - 1, y0 - 1, side + 2, side + 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, side, side);
      ctx.clip();
      const visL = Math.max(-W, (0 - ox) / scale);
      const visT = Math.max(-W, (0 - oy) / scale);
      const visR = Math.min(W, (cw - ox) / scale);
      const visB = Math.min(W, (ch - oy) / scale);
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
          const sideCells = band >> 2;
          const bulkMax = g.mc <= 21 ? (ENGINE ? ENGINE.maxCells : 0) : 2048;
          const cost = sideCells * sideCells <= bulkMax ? sideCells * sideCells : 1024;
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
        const cA = Math.max(Math.ceil(-W / 16), Math.floor(visL / 16)) * 16;
        const cB = Math.min(Math.floor(W / 16), Math.ceil(visR / 16)) * 16;
        const rA = Math.max(Math.ceil(-W / 16), Math.floor(visT / 16)) * 16;
        const rB = Math.min(Math.floor(W / 16), Math.ceil(visB / 16)) * 16;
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
      // 结构标记：在地图上直接绘制对应的原版物品图标；缩得很小时按屏幕占位去重，避免图标相互压盖
      const activeM = hoverMarker || selectedMarker;
      drawn2d = [];
      const drawnKeys = new Set();
      // 密集的「每区块级」地下结构（废弃矿井、紫晶洞等，区域尺寸为 1 区块）只在放大到能看清区块网格时绘制，
      // 缩小后若全部画出会把整张地图铺满图标，反而看不到地形与其它结构
      const denseTypes = denseTypesOf(g);
      const showDense = scale * 16 >= 14;
      // 图标去重网格：标记很多时自动加大间距，避免缩小时图标互相压盖
      const CELL = visibleMarkers.length > 80 ? Math.min(64, Math.round(24 * Math.sqrt(visibleMarkers.length / 80))) : 24;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, side, side);
      ctx.clip();
      for (let i = 0; i < visibleMarkers.length; i += 1) {
        const m = visibleMarkers[i];
        if (m.shape === 3 || m === activeM) continue;
        if (!showDense && denseTypes.has(m.type)) continue;
        const p = projectMarker2d(m);
        if (!p) continue;
        if (p.x < -CELL || p.y < -CELL || p.x > cw + CELL || p.y > ch + CELL) continue;
        const ck = (Math.floor(p.x / CELL) + 4096) * 8192 + (Math.floor(p.y / CELL) + 4096);
        if (drawnKeys.has(ck)) continue;
        drawnKeys.add(ck);
        drawMarkerIcon(ctx, m, p.x, p.y, false);
        drawn2d.push({ m, x: p.x, y: p.y, r: 13 });
      }
      // 悬停 / 选中的标记最后画，始终在最上层
      if (activeM && activeM.shape !== 3) {
        const p = projectMarker2d(activeM);
        if (p) {
          drawMarkerIcon(ctx, activeM, p.x, p.y, true);
          drawn2d.push({ m: activeM, x: p.x, y: p.y, r: 17 });
        }
      }
      ctx.restore();
      frames += 1;
      // 瓦片或结构标记还没加载完时继续下一帧（结构标记按每帧约 10ms 预算分批补齐）
      if (pending2d > 0 || markerTasks2d.length > 0) request2D();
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
          arr.push(markerWorldX(m), m.y, markerWorldZ(m), corners[k], corners[k + 1], rgb[0], rgb[1], rgb[2], size, m.shape);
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
      // 只列出当前所选版本真实存在的结构（例如 1.12 不会出现废弃传送门 / 试炼密室）
      const mc = current ? current.mc : mcForVersion(prefs.version);
      const list = ENGINE ? availableMarkers(mc) : MARKERS;
      // 2D 地图的稀疏结构只统计已加载（看过）的视野范围；密集结构仅在放大到加载后显示数量，缩小时显示占位
      const denseSet = (!mode3d && current) ? denseTypesOf(current) : null;
      const denseOn = view2d.scale * 16 >= 14;
      const html = list.map((d) => {
        const n = d.overlay ? (current ? (current.chunks ? current.slimeChunks : current.slimeCount) : 0) : (counts[d.key] || 0);
        const densePending = Boolean(denseSet && denseSet.has(d.key) && !denseOn);
        const on = !hiddenSet.has(d.key);
        const zeroCls = (!densePending && !n) ? ' zero' : '';
        return `<button type="button" class="sm-mchip${on ? '' : ' off'}${zeroCls}" data-mk="${d.key}" title="${escap(d.name)}：${escap(d.note || '')}"><img class="sm-mchip-ico" src="assets/markers/${d.key}.png" alt="" draggable="false"><span>${escap(d.name)}</span><em>${densePending ? '—' : n}</em></button>`;
      }).join('');
      if (html !== chipsHtml) {
        chipsHtml = html;
        chipsEl.innerHTML = html;
      }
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
      const dx = markerWorldX(m);
      const dz = markerWorldZ(m);
      const vx = mv[0] * dx + mv[4] * m.y + mv[8] * dz + mv[12];
      const vy = mv[1] * dx + mv[5] * m.y + mv[9] * dz + mv[13];
      const vz = mv[2] * dx + mv[6] * m.y + mv[10] * dz + mv[14];
      const vw = mv[3] * dx + mv[7] * m.y + mv[11] * dz + mv[15];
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
      // 2D 标记的群系按需解析（避免为成千上万个地下结构逐个查询群系）
      let biomeName = m.biomeName;
      let subText = m.sub;
      if (!biomeName && current && current.sampler && m.bx !== undefined && !m.offMap) {
        const id = current.sampler.biomeAt(m.bx, m.bz) & 0xff;
        const b = (current.biomeTable && current.biomeTable[id]) || BIOME_FALLBACK_DEF;
        m.biome = b.key;
        m.biomeName = b.name;
        biomeName = b.name;
        const def = MARKERS_BY_KEY[m.type];
        if (!subText && def && def.sub) subText = def.sub(b);
      }
      // 2D 地图可自由拖动：出生点被钉在画面边缘时提示它在当前视野外（3D 的 offMap 文案由 placeMarkers 给出）
      if (!subText && m.type === 'spawn' && m._off) subText = '出生点在当前视野外';
      const kind = m.deep ? '地下结构' : (m.type === 'spawn' ? '出生点' : '地表结构');
      const sub = subText ? (biomeName ? `${subText} · ${biomeName}` : subText) : biomeName;
      const bx = m.bx !== undefined ? m.bx : Math.round(m.x);
      const bz = m.bz !== undefined ? m.bz : Math.round(m.z);
      return `<div class="sm-tip-head"><img class="sm-tip-ico" src="assets/markers/${m.type}.png" alt="" draggable="false"><span>${escap(m.name)}</span></div>`
        + (sub ? `<div class="sm-tip-sub">${escap(sub)}</div>` : '')
        + `<div class="sm-tip-meta">X ${bx} · Z ${bz}<br>${escap(kind)}${pinned ? ' · <span class="sm-tip-pin">已固定</span>' : ''}</div>`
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
      const key = `${m.type}|${m.col}|${m.row}|${pinned ? 1 : 0}|${m._off ? 1 : 0}`;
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
          ['水域占比', `${water}%`, `陆地 ${Math.round((100 - water) * 10) / 10}%`],
          ['群系数量', `${g.stats.biomeCount} 种`, g.is2dMap ? `地图 ${g.size}×${g.size} 方块 · ${g.chunks}×${g.chunks} 区块` : (g.chunks ? `地图 ${g.size}×${g.size} · ${g.chunks * g.chunks} 区块` : `采样 ${g.size}×${g.size}`)],
          ['结构标记', `${g.markers.length} 处`, `地表 ${surface} · 地下 ${under}`],
          ['生成耗时', `${Math.max(1, Math.round(g.elapsed || 0))} ms`, g.is2dMap ? '2D 区块地图 · 瓦片按需渲染' : (g.chunks ? '2D 区块地图' : `地形网格 ${tris} 万面`)],
        ];
        statsEl.innerHTML = cards.map(([label, value, sub]) => `<div class="sm-stat"><span class="sm-stat-label">${escap(label)}</span><span class="sm-stat-value">${escap(value)}</span><span class="sm-stat-sub">${escap(sub)}</span></div>`).join('');
      }
    }

    function disposeCurrent() {
      if (current && current.sampler && typeof current.sampler.dispose === 'function') {
        try { current.sampler.dispose(); } catch { /* ignore */ }
      }
    }

    function showEngineNotice(text) {
      if (!noticeEl) return;
      if (text) {
        noticeEl.hidden = false;
        noticeEl.textContent = text;
        noticeEl.dataset.smEngine = '1';
      } else if (noticeEl.dataset.smEngine === '1') {
        noticeEl.hidden = true;
        noticeEl.textContent = '';
        delete noticeEl.dataset.smEngine;
      }
    }

    function regenerate() {
      if (destroyed) return;
      // 引擎异步初始化：先显示加载状态，就绪后自动生成；失败时给出提示
      if (!ENGINE) {
        showEngineNotice(ENGINE_ERROR ? `地图引擎加载失败：${ENGINE_ERROR}` : '正在加载世界生成引擎…');
        loadEngine().then((eng) => {
          if (destroyed) return;
          if (!eng) {
            showEngineNotice(`地图引擎加载失败：${ENGINE_ERROR || '未知错误'}`);
            return;
          }
          showEngineNotice('');
          if (!current) {
            renderVersionOptions();
            regenerate();
          }
        });
        return;
      }
      showEngineNotice('');
      const t0 = (window.performance && performance.now) ? performance.now() : Date.now();
      const meta = findVersionMeta(prefs.version);
      hoverMarker = null;
      selectedMarker = null;
      tipKey = '';
      disposeCurrent();
      if (mode3d) {
        current = generate({ seed: prefs.seed, version: prefs.version, mc: meta.mc, releaseTime: meta.releaseTime, profile: meta.profile, size: prefs.size, label: meta.label });
        mesh = buildMesh(current);
        current.elapsed = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
        resetView();
        uploadMesh();
        rebuildMarkers();
        rebuildOverlay();
      } else {
        current = createMap({ seed: prefs.seed, version: prefs.version, mc: meta.mc, releaseTime: meta.releaseTime, profile: meta.profile, chunks: prefs.chunks, label: meta.label });
        mesh = null;
        tiles.clear();
        slimeChunkMemo.clear();
        tileClock = 0;
        current.elapsed = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
        // 换种子 / 换版本 / 切回 2D：清空已加载的结构标记，随后由 draw2D 按当前可见范围重新加载
        current.markers = markers2d;
        resetMarkers2D();
        current._spawnPos = undefined;
        snapViewToRange2D(prefs.chunks);
        syncRangeLabel(prefs.chunks);
        rebuildMarkers();
      }
      updateInfo();
      updateTip(true);
    }

    // 版本目录异步就绪后刷新下拉；若当前版本的实际生成版本 / 标签因此变化则重绘
    function refreshVersions() {
      const before = current ? `${current.profile}|${current.profileLabel}|${current.mc}` : '';
      renderVersionOptions();
      const meta = findVersionMeta(prefs.version);
      if (!current || before !== `${meta.profile}|${meta.label}|${meta.mc}`) regenerate();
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
      // 滚轮平滑缩放，同时决定视野区块范围：缩小（滚轮向下）→ 范围变大，无上限；
      // 放大（滚轮向上）→ 范围变小，最少 5×5。滚轮只更新目标缩放（以鼠标位置为锚），实际缩放逐帧缓动到位，
      // 动画停下后由 settle2D() 提交范围并刷新统计 / 图例。
      on(canvas2d, 'wheel', (e) => {
        if (mode3d || !current) return;
        e.preventDefault();
        const r = canvas2d.getBoundingClientRect();
        const mx = e.clientX - r.left;
        const my = e.clientY - r.top;
        const unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? (view2d.ch || 480) : 1);
        const dy = e.deltaY * unit;
        if (!dy) return;
        const minS = view2d.minScale || 0.0005;
        const maxS = view2d.maxScale || 16;
        const cur = view2d.tScale || view2d.scale;
        const next = clamp(cur * Math.exp(-dy * 0.0016), minS, maxS);
        if (Math.abs(next - cur) <= cur * 1e-5) return;
        // 以鼠标位置为锚：保持指针下的方块在缩放前后不动（相对当前目标状态计算）；
        // 地图可在世界范围内（±WORLD_HALF 方块）自由平移，clampPan2D 只把它限制在世界范围内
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
    // 预加载结构标记图标（原版物品材质），加载完成后触发一次重绘
    MARKERS.forEach((d) => {
      if (d.overlay) return;
      const im = new Image();
      im.onload = () => { if (!destroyed && !mode3d) request2D(); };
      im.src = `assets/markers/${d.key}.png`;
      markerImgs[d.key] = im;
    });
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
        disposeCurrent();
        tiles.clear();
        slimeChunkMemo.clear();
        drawn2d = [];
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
        if (!mode3d) {
          const it = drawn2d.find((d) => d.m.type === type) || drawn2d[0];
          if (it) {
            const r = canvas2d.getBoundingClientRect();
            return { x: r.left + it.x, y: r.top + it.y, type: it.m.type, name: it.m.name };
          }
        }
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
              half: Math.round((view2d.span || 0) / (2 * Math.max(1e-6, view2d.scale)) * 10) / 10,
              worldHalf: WORLD_HALF,
              range: rangeFromScale(view2d.tScale || view2d.scale),
              shown: view2d.shown,
              markerRect: markerRect2d ? Object.assign({}, markerRect2d) : null,
              denseRect: denseRect2d ? Object.assign({}, denseRect2d) : null,
              markersLoaded: markers2d.length,
              markerCache: markerCache2d.size,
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
          engine: Boolean(ENGINE),
          engineError: ENGINE_ERROR,
          mc: current ? current.mc : 0,
          drawn2d: drawn2d.length,
          iconsLoaded: Object.keys(markerImgs).filter((k) => markerImgs[k].complete && markerImgs[k].naturalWidth > 0).length,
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
  SM.loadEngine = loadEngine;
  SM.mcForVersion = mcForVersion;
  SM.biomeTable = biomeTable;
  SM.BIOME_ZH = BIOME_ZH;
  SM.markerAvailable = markerAvailable;
  SM.availableMarkers = availableMarkers;
  SM.BEDROCK_VERSION = BEDROCK_VERSION;
  SM.FALLBACK_JAVA_VERSIONS = FALLBACK_JAVA_VERSIONS;
  SM.profileForJavaVersion = profileForJavaVersion;
  SM.resolveVersion = resolveVersion;
  SM.MARKERS = MARKERS;
  SM.isSlimeChunk = isSlimeChunk;
  SM.placeMarkers = placeMarkers;
  SM.buildMarker = buildMarker;
  SM.collectMarkers = collectMarkers;
  SM.WORLD_HALF = WORLD_HALF;
  SM.WORLD_CHUNKS = WORLD_CHUNKS;
  SM.markerScreen = function markerScreen(type) {
    return (active && typeof active.markerScreen === 'function') ? active.markerScreen(type) : null;
  };

  global.SeedMap = SM;
})(typeof window !== 'undefined' ? window : globalThis);
