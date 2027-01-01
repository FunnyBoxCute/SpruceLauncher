'use strict';

// Minecraft 皮肤 / YSM（基岩版几何）模型的轻量 WebGL 渲染器
// - 皮肤：按 64×64 / 64×32 皮肤展开图生成头、身体、手臂、腿与第二层（帽子 / 外套）方块
// - YSM：把基岩版 geometry（bones / cubes / uv）烘成带纹理的三角网格，静态摆姿势显示
// - 支持用鼠标 / 触摸拖动旋转；未拖动时自动缓慢旋转；可离屏渲染缩略图给衣柜用

(function () {
  const M = {};

  // ---------------- mat4（列主序） ----------------
  function m4Identity() { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
  function m4Mul(a, b) {
    const o = new Array(16);
    for (let c = 0; c < 4; c += 1) {
      for (let r = 0; r < 4; r += 1) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  function m4Translate(x, y, z) { const m = m4Identity(); m[12] = x; m[13] = y; m[14] = z; return m; }
  function m4RotX(a) { const c = Math.cos(a); const s = Math.sin(a); const m = m4Identity(); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m; }
  function m4RotY(a) { const c = Math.cos(a); const s = Math.sin(a); const m = m4Identity(); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m; }
  function m4RotZ(a) { const c = Math.cos(a); const s = Math.sin(a); const m = m4Identity(); m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m; }
  function m4Perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const nf = 1 / (near - far);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  }
  function m4Point(m, p) {
    return [
      m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
      m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
      m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ];
  }
  function m4Dir(m, n) {
    const x = m[0] * n[0] + m[4] * n[1] + m[8] * n[2];
    const y = m[1] * n[0] + m[5] * n[1] + m[9] * n[2];
    const z = m[2] * n[0] + m[6] * n[1] + m[10] * n[2];
    const len = Math.hypot(x, y, z) || 1;
    return [x / len, y / len, z / len];
  }

  // ---------------- 方块 UV 展开（Minecraft 皮肤 / 基岩版盒式 UV 通用） ----------------
  // 返回 6 个面（px/nx/py/ny/pz/nz）在贴图中的像素矩形 { u, v, w, h }
  function faceRects(u, v, w, h, d) {
    return {
      pz: { u: u + d, v: v + d, w, h },           // 正面（+Z）
      nz: { u: u + d + w + d, v: v + d, w, h },   // 背面（-Z）
      nx: { u: u, v: v + d, w: d, h },            // 右侧（-X）
      px: { u: u + d + w, v: v + d, w: d, h },    // 左侧（+X）
      py: { u: u + d, v: v, w, h: d },            // 顶面
      ny: { u: u + d + w, v: v, w, h: d },        // 底面
    };
  }

  const FACE_CORNERS = (x0, x1, y0, y1, z0, z1) => ({
    pz: { pts: [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]], n: [0, 0, 1] },
    nz: { pts: [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]], n: [0, 0, -1] },
    nx: { pts: [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]], n: [-1, 0, 0] },
    px: { pts: [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]], n: [1, 0, 0] },
    py: { pts: [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], n: [0, 1, 0] },
    ny: { pts: [[x1, y0, z0], [x0, y0, z0], [x0, y0, z1], [x1, y0, z1]], n: [0, -1, 0] },
  });

  function pushQuad(arr, p1, p2, p3, p4, uv, n) {
    // uv: [[u,v] x4] 对应 p1(TL) p2(TR) p3(BR) p4(BL)
    const tri = [p1, p2, p3, p1, p3, p4];
    const tuv = [uv[0], uv[1], uv[2], uv[0], uv[2], uv[3]];
    for (let i = 0; i < 6; i += 1) {
      const p = tri[i];
      const t = tuv[i];
      arr.push(p[0], p[1], p[2], n[0], n[1], n[2], t[0], t[1]);
    }
  }

  // 通用网格生成：boxes = [{ x0,x1,y0,y1,z0,z1, faces:{face:{u,v,w,h}}, matrix?, skipFaces?:[] }]
  function buildBoxes(boxes) {
    const arr = [];
    const bb = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    const track = (p) => {
      if (p[0] < bb.min[0]) bb.min[0] = p[0];
      if (p[1] < bb.min[1]) bb.min[1] = p[1];
      if (p[2] < bb.min[2]) bb.min[2] = p[2];
      if (p[0] > bb.max[0]) bb.max[0] = p[0];
      if (p[1] > bb.max[1]) bb.max[1] = p[1];
      if (p[2] > bb.max[2]) bb.max[2] = p[2];
    };
    for (const b of boxes) {
      const corners = FACE_CORNERS(b.x0, b.x1, b.y0, b.y1, b.z0, b.z1);
      const mat = b.matrix || null;
      const skip = b.skipFaces || [];
      for (const face of Object.keys(corners)) {
        if (skip.includes(face)) continue;
        const r = b.faces[face];
        if (!r || !r.w || !r.h) continue;
        const def = corners[face];
        let pts = def.pts;
        if (mat) pts = pts.map((p) => m4Point(mat, p));
        for (const p of pts) track(p);
        const n = mat ? m4Dir(mat, def.n) : def.n;
        const u0 = r.u; const v0 = r.v; const u1 = r.u + r.w; const v1 = r.v + r.h;
        pushQuad(arr, pts[0], pts[1], pts[2], pts[3], [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], n);
      }
    }
    return { array: new Float32Array(arr), count: arr.length / 8, bbox: bb };
  }

  // ---------------- 玩家皮肤模型 ----------------

  function buildSkinMeshData(slim, texW, texH, opts = {}) {
    const w0 = texW || 64;
    const h0 = texH || 64;
    const legacy = h0 < 64;
    const s = w0 / 64; // 高清皮肤缩放
    const layers3d = Boolean(opts && opts.layers3d);
    const alphaAt = opts && typeof opts.alphaAt === 'function' ? opts.alphaAt : null;
    const boxes = [];
    const vox = []; // 3D 皮肤层：按不透明像素凸起的面片顶点（8 floats / 顶点，与 buildBoxes 输出一致）
    const layerBox = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    const trackLayer = (p) => {
      for (let k = 0; k < 3; k += 1) {
        if (p[k] < layerBox.min[k]) layerBox.min[k] = p[k];
        if (p[k] > layerBox.max[k]) layerBox.max[k] = p[k];
      }
    };
    const add = (x0, x1, y0, y1, z0, z1, u, v, inflate, addOpts = {}) => {
      const w = x1 - x0; const h = y1 - y0; const d = z1 - z0;
      const raw = faceRects(u, v, w, h, d);
      const faces = {};
      for (const k of Object.keys(raw)) faces[k] = { u: raw[k].u * s, v: raw[k].v * s, w: raw[k].w * s, h: raw[k].h * s };
      const inf = inflate || 0;
      const box = { x0: x0 - inf, x1: x1 + inf, y0: y0 - inf, y1: y1 + inf, z0: z0 - inf, z1: z1 + inf, faces };
      if (addOpts.skipBottom && legacy) box.skipFaces = ['ny'];
      boxes.push(box);
    };
    // 3D 皮肤层：外层每个不透明像素向外凸起 depth，生成外表面 + 四周侧壁（类似 3D Skin Layers）
    const addPixelLayer = (x0, x1, y0, y1, z0, z1, u, v, depth) => {
      const w = x1 - x0; const h = y1 - y0; const d = z1 - z0;
      const raw = faceRects(u, v, w, h, d);
      const outer = FACE_CORNERS(x0 - depth, x1 + depth, y0 - depth, y1 + depth, z0 - depth, z1 + depth);
      const base = FACE_CORNERS(x0, x1, y0, y1, z0, z1);
      const ptOn = (c, a, b) => [
        c[0][0] + (c[1][0] - c[0][0]) * a + (c[3][0] - c[0][0]) * b,
        c[0][1] + (c[1][1] - c[0][1]) * a + (c[3][1] - c[0][1]) * b,
        c[0][2] + (c[1][2] - c[0][2]) * a + (c[3][2] - c[0][2]) * b,
      ];
      for (const face of ['pz', 'nz', 'nx', 'px', 'py', 'ny']) {
        const r = raw[face];
        if (!r || !r.w || !r.h) continue;
        const oc = outer[face].pts; const bc = base[face].pts; const n = outer[face].n;
        const fw = r.w; const fh = r.h; // 模型像素网格列 / 行数
        for (let j = 0; j < fh; j += 1) {
          for (let i = 0; i < fw; i += 1) {
            const sx = Math.floor((r.u + ((i + 0.5) * r.w) / fw) * s);
            const sy = Math.floor((r.v + ((j + 0.5) * r.h) / fh) * s);
            const alpha = alphaAt ? alphaAt(sx, sy) : 255;
            if (!(alpha > 20)) continue;
            const a0 = i / fw; const a1 = (i + 1) / fw;
            const b0 = j / fh; const b1 = (j + 1) / fh;
            const o00 = ptOn(oc, a0, b0); const o10 = ptOn(oc, a1, b0); const o11 = ptOn(oc, a1, b1); const o01 = ptOn(oc, a0, b1);
            const g00 = ptOn(bc, a0, b0); const g10 = ptOn(bc, a1, b0); const g11 = ptOn(bc, a1, b1); const g01 = ptOn(bc, a0, b1);
            trackLayer(o00); trackLayer(o10); trackLayer(o11); trackLayer(o01);
            const tu0 = (r.u + a0 * r.w) * s; const tu1 = (r.u + a1 * r.w) * s;
            const tv0 = (r.v + b0 * r.h) * s; const tv1 = (r.v + b1 * r.h) * s;
            const uv = [[tu0, tv0], [tu1, tv0], [tu1, tv1], [tu0, tv1]];
            pushQuad(vox, o00, o10, o11, o01, uv, n);
            pushQuad(vox, o00, o10, g10, g00, uv, n);
            pushQuad(vox, o01, g01, g11, o11, uv, n);
            pushQuad(vox, o00, g00, g01, o01, uv, n);
            pushQuad(vox, o10, o11, g11, g10, uv, n);
          }
        }
      }
    };
    const addOuter = (x0, x1, y0, y1, z0, z1, u, v, inflate) => {
      if (layers3d && alphaAt && !legacy) addPixelLayer(x0, x1, y0, y1, z0, z1, u, v, inflate || 0.5);
      else add(x0, x1, y0, y1, z0, z1, u, v, inflate);
    };
    const armW = slim ? 3 : 4;
    // 头 + 帽子
    add(-4, 4, 24, 32, -4, 4, 0, 0, 0);
    addOuter(-4, 4, 24, 32, -4, 4, 32, 0, 0.55);
    // 身体 + 外套
    add(-4, 4, 12, 24, -2, 2, 16, 16, 0, { skipBottom: true });
    if (!legacy) addOuter(-4, 4, 12, 24, -2, 2, 16, 32, 0.28);
    // 右手臂（-X 侧）
    const raX0 = slim ? -4 - armW - 0.0 : -8;
    add(raX0, -4, 12, 24, -2, 2, 40, 16, 0, { skipBottom: true });
    if (!legacy) addOuter(raX0, -4, 12, 24, -2, 2, 40, 32, 0.28);
    // 左手臂（+X 侧）；64×32 旧版贴图没有独立的左臂区域，复用右臂贴图（原版为镜像取样）
    add(4, 4 + armW, 12, 24, -2, 2, legacy ? 40 : 32, legacy ? 16 : 48, 0, { skipBottom: true });
    if (!legacy) addOuter(4, 4 + armW, 12, 24, -2, 2, 48, 48, 0.28);
    // 右腿
    add(-4, 0, 0, 12, -2, 2, 0, 16, 0, { skipBottom: true });
    if (!legacy) addOuter(-4, 0, 0, 12, -2, 2, 0, 32, 0.22);
    // 左腿（旧版同样复用右腿区域）
    add(0, 4, 0, 12, -2, 2, legacy ? 0 : 16, legacy ? 16 : 48, 0, { skipBottom: true });
    if (!legacy) addOuter(0, 4, 0, 12, -2, 2, 0, 48, 0.22);
    const built = buildBoxes(boxes);
    if (!vox.length) return built;
    const merged = new Float32Array(built.array.length + vox.length);
    merged.set(built.array, 0);
    merged.set(vox, built.array.length);
    const bbox = {
      min: built.bbox.min.map((v, k) => Math.min(v, layerBox.min[k])),
      max: built.bbox.max.map((v, k) => Math.max(v, layerBox.max[k])),
    };
    return { array: merged, count: merged.length / 8, bbox };
  }
  // ---------------- 基岩版几何模型（YSM） ----------------

  function pickGeometryDefs(geometry) {
    if (!geometry || typeof geometry !== 'object') return [];
    const out = [];
    if (Array.isArray(geometry['minecraft:geometry'])) {
      for (const d of geometry['minecraft:geometry']) if (d && Array.isArray(d.bones)) out.push(d);
    }
    if (!out.length) {
      for (const k of Object.keys(geometry)) {
        const v = geometry[k];
        if (v && Array.isArray(v.bones)) out.push(v);
        else if (v && v.geometry && Array.isArray(v.geometry.bones)) out.push(v.geometry);
      }
    }
    return out;
  }

  const BEDROCK_FACE_MAP = { south: 'pz', north: 'nz', west: 'nx', east: 'px', up: 'py', down: 'ny' };

  function buildBedrockMeshData(geometry, imgW, imgH) {
    const defs = pickGeometryDefs(geometry);
    if (!defs.length) return null;
    const def = defs[0];
    const desc = def.description || {};
    const tw = Number(desc.texture_width) || 64;
    const th = Number(desc.texture_height) || 64;
    const sx = (imgW || tw) / tw;
    const sy = (imgH || th) / th;
    const bones = Array.isArray(def.bones) ? def.bones : [];
    const byName = new Map();
    for (const b of bones) if (b && b.name) byName.set(b.name, b);
    const matCache = new Map();
    const boneMatrix = (bone, depth) => {
      if (!bone || !bone.name) return m4Identity();
      if (matCache.has(bone.name)) return matCache.get(bone.name);
      if (depth > 64) return m4Identity();
      let m = m4Identity();
      if (bone.parent && byName.has(bone.parent)) m = boneMatrix(byName.get(bone.parent), depth + 1);
      const piv = Array.isArray(bone.pivot) ? bone.pivot : [0, 0, 0];
      const rot = Array.isArray(bone.rotation) ? bone.rotation : [0, 0, 0];
      let local = m4Translate(Number(piv[0]) || 0, Number(piv[1]) || 0, Number(piv[2]) || 0);
      const rx = (Number(rot[0]) || 0) * Math.PI / 180;
      const ry = (Number(rot[1]) || 0) * Math.PI / 180;
      const rz = (Number(rot[2]) || 0) * Math.PI / 180;
      if (rx) local = m4Mul(local, m4RotX(rx));
      if (ry) local = m4Mul(local, m4RotY(ry));
      if (rz) local = m4Mul(local, m4RotZ(rz));
      local = m4Mul(local, m4Translate(-(Number(piv[0]) || 0), -(Number(piv[1]) || 0), -(Number(piv[2]) || 0)));
      m = m4Mul(m, local);
      matCache.set(bone.name, m);
      return m;
    };

    const boxes = [];
    for (const bone of bones) {
      if (!bone || !Array.isArray(bone.cubes)) continue;
      const bm = boneMatrix(bone, 0);
      for (const cube of bone.cubes) {
        if (!cube) continue;
        const o = Array.isArray(cube.origin) ? cube.origin : [0, 0, 0];
        const sz = Array.isArray(cube.size) ? cube.size : [0, 0, 0];
        let x0 = Number(o[0]) || 0; let y0 = Number(o[1]) || 0; let z0 = Number(o[2]) || 0;
        let w = Number(sz[0]) || 0; let h = Number(sz[1]) || 0; let d = Number(sz[2]) || 0;
        if (!w || !h || !d) continue;
        let x1 = x0 + w; let y1 = y0 + h; let z1 = z0 + d;
        if (w < 0) { const t = x0; x0 = x1; x1 = t; w = -w; }
        if (h < 0) { const t = y0; y0 = y1; y1 = t; h = -h; }
        if (d < 0) { const t = z0; z0 = z1; z1 = t; d = -d; }
        const inf = Number(cube.inflate) || 0;
        x0 -= inf; x1 += inf; y0 -= inf; y1 += inf; z0 -= inf; z1 += inf;
        let cm = m4Identity();
        if (Array.isArray(cube.pivot) && Array.isArray(cube.rotation)) {
          const pv = cube.pivot; const rt = cube.rotation;
          let local = m4Translate(Number(pv[0]) || 0, Number(pv[1]) || 0, Number(pv[2]) || 0);
          const rx = (Number(rt[0]) || 0) * Math.PI / 180;
          const ry = (Number(rt[1]) || 0) * Math.PI / 180;
          const rz = (Number(rt[2]) || 0) * Math.PI / 180;
          if (rx) local = m4Mul(local, m4RotX(rx));
          if (ry) local = m4Mul(local, m4RotY(ry));
          if (rz) local = m4Mul(local, m4RotZ(rz));
          local = m4Mul(local, m4Translate(-(Number(pv[0]) || 0), -(Number(pv[1]) || 0), -(Number(pv[2]) || 0)));
          cm = local;
        }
        const matrix = m4Mul(bm, cm);
        const faces = {};
        const uv = cube.uv;
        if (uv && typeof uv === 'object' && !Array.isArray(uv)) {
          for (const bk of Object.keys(BEDROCK_FACE_MAP)) {
            const e = uv[bk];
            if (!e || typeof e !== 'object') continue;
            const base = Array.isArray(e.uv) ? e.uv : [0, 0];
            const size = Array.isArray(e.uv_size) ? e.uv_size : [w, h];
            const fw = Number(size[0]) || 0; const fh = Number(size[1]) || 0;
            if (!fw || !fh) continue;
            faces[BEDROCK_FACE_MAP[bk]] = { u: (Number(base[0]) || 0) * sx, v: (Number(base[1]) || 0) * sy, w: fw * sx, h: fh * sy };
          }
        } else if (Array.isArray(uv)) {
          const raw = faceRects(Number(uv[0]) || 0, Number(uv[1]) || 0, w, h, d);
          for (const k of Object.keys(raw)) faces[k] = { u: raw[k].u * sx, v: raw[k].v * sy, w: raw[k].w * sx, h: raw[k].h * sy };
        } else {
          const raw = faceRects(0, 0, w, h, d);
          for (const k of Object.keys(raw)) faces[k] = { u: raw[k].u * sx, v: raw[k].v * sy, w: raw[k].w * sx, h: raw[k].h * sy };
        }
        boxes.push({ x0, x1, y0, y1, z0, z1, faces, matrix });
      }
    }
    if (!boxes.length) return null;
    return buildBoxes(boxes);
  }

  // ---------------- WebGL 渲染器 ----------------

  const VS_SRC = `
    attribute vec3 aPos;
    attribute vec3 aNormal;
    attribute vec2 aUV;
    uniform mat4 uMVP;
    uniform mat4 uRot;
    varying vec2 vUV;
    varying vec3 vN;
    void main() {
      gl_Position = uMVP * vec4(aPos, 1.0);
      vUV = aUV;
      vN = (uRot * vec4(aNormal, 0.0)).xyz;
    }
  `;
  const FS_SRC = `
    precision mediump float;
    uniform sampler2D uTex;
    uniform vec2 uTexSize;
    varying vec2 vUV;
    varying vec3 vN;
    void main() {
      vec4 c = texture2D(uTex, vUV / uTexSize);
      if (c.a < 0.08) discard;
      vec3 n = normalize(vN);
      float diff = max(dot(n, normalize(vec3(0.35, 0.72, 0.55))), 0.0);
      float shade = 0.74 + 0.32 * diff;
      gl_FragColor = vec4(c.rgb * shade, 1.0);
    }
  `;

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { try { gl.deleteShader(sh); } catch { /* ignore */ } return null; }
    return sh;
  }

  function createRenderer(canvas) {
    let gl = null;
    try {
      gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false, preserveDrawingBuffer: true, depth: true });
      if (!gl) gl = canvas.getContext('experimental-webgl', { alpha: true, antialias: true, preserveDrawingBuffer: true });
    } catch { gl = null; }
    if (!gl) return null;
    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) return null;
    const vs = compile(gl, gl.VERTEX_SHADER, VS_SRC);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    const loc = {
      pos: gl.getAttribLocation(prog, 'aPos'),
      normal: gl.getAttribLocation(prog, 'aNormal'),
      uv: gl.getAttribLocation(prog, 'aUV'),
      mvp: gl.getUniformLocation(prog, 'uMVP'),
      rot: gl.getUniformLocation(prog, 'uRot'),
      tex: gl.getUniformLocation(prog, 'uTex'),
      texSize: gl.getUniformLocation(prog, 'uTexSize'),
    };
    const posBuf = gl.createBuffer();
    const normBuf = gl.createBuffer();
    const uvBuf = gl.createBuffer();
    const tex = gl.createTexture();
    let meshObj = null;

    function setMesh(mesh) {
      meshObj = mesh;
      const n = mesh.count;
      const pos = new Float32Array(n * 3);
      const nor = new Float32Array(n * 3);
      const uv = new Float32Array(n * 2);
      for (let i = 0; i < n; i += 1) {
        const o = i * 8;
        pos[i * 3] = mesh.array[o]; pos[i * 3 + 1] = mesh.array[o + 1]; pos[i * 3 + 2] = mesh.array[o + 2];
        nor[i * 3] = mesh.array[o + 3]; nor[i * 3 + 1] = mesh.array[o + 4]; nor[i * 3 + 2] = mesh.array[o + 5];
        uv[i * 2] = mesh.array[o + 6]; uv[i * 2 + 1] = mesh.array[o + 7];
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf); gl.bufferData(gl.ARRAY_BUFFER, nor, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf); gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mesh.image); } catch { /* ignore */ }
      return mesh;
    }

    function draw(mesh, yaw, pitch) {
      if (!mesh || !meshObj) return;
      const w = canvas.width; const h = canvas.height;
      if (w < 1 || h < 1) return;
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(prog);
      const bb = mesh.bbox;
      const cx = (bb.min[0] + bb.max[0]) / 2;
      const cy = (bb.min[1] + bb.max[1]) / 2;
      const cz = (bb.min[2] + bb.max[2]) / 2;
      const sizeY = Math.max(1, bb.max[1] - bb.min[1]);
      const sizeX = Math.max(1, bb.max[0] - bb.min[0]);
      const sizeZ = Math.max(1, bb.max[2] - bb.min[2]);
      const radius = Math.max(sizeY, sizeX, sizeZ) * 0.5;
      const fov = 30 * Math.PI / 180;
      const dist = radius / Math.tan(fov / 2) * 1.18 + sizeZ * 0.5;
      const proj = m4Perspective(fov, w / h, Math.max(0.05, dist - radius * 5), dist + radius * 6);
      let view = m4Translate(0, 0, -dist);
      view = m4Mul(view, m4RotX(pitch));
      view = m4Mul(view, m4RotY(yaw));
      view = m4Mul(view, m4Translate(-cx, -cy, -cz));
      const mvp = m4Mul(proj, view);
      const rot = m4Mul(m4RotX(pitch), m4RotY(yaw));
      gl.uniformMatrix4fv(loc.mvp, false, new Float32Array(mvp));
      gl.uniformMatrix4fv(loc.rot, false, new Float32Array(rot));
      gl.uniform2f(loc.texSize, mesh.texW, mesh.texH);
      gl.uniform1i(loc.tex, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.enableVertexAttribArray(loc.pos); gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
      gl.enableVertexAttribArray(loc.normal); gl.vertexAttribPointer(loc.normal, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.enableVertexAttribArray(loc.uv); gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }

    function destroy() {
      try {
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      } catch { /* ignore */ }
    }

    return { setMesh, draw, destroy, isLost() { try { return Boolean(gl.isContextLost && gl.isContextLost()); } catch { return true; } } };
  }

  // 主页挂载只保留一个 WebGL 上下文：
  // - 同一块 canvas（切换皮肤 / YSM 模型）直接复用，不丢上下文
  // - 页面重绘换成了新的 canvas 时，先释放旧上下文再创建，避免累积触发浏览器的上下文上限（会被强制丢失）
  let mountRenderer = null;
  let mountCanvas = null;
  function getMountRenderer(canvas) {
    if (mountRenderer && mountCanvas === canvas && !(mountRenderer.isLost && mountRenderer.isLost())) return mountRenderer;
    if (mountRenderer) { try { mountRenderer.destroy(); } catch { /* ignore */ } mountRenderer = null; mountCanvas = null; }
    const r = createRenderer(canvas);
    if (!r) return null;
    mountRenderer = r;
    mountCanvas = canvas;
    return r;
  }

  // ---------------- 纹理图加载 / 网格构建 ----------------

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      if (!src) { reject(new Error('缺少纹理')); return; }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('纹理加载失败'));
      img.src = src;
    });
  }

  // 读取皮肤贴图每个像素的 alpha（3D 皮肤层按不透明像素生成凸起）
  let alphaScratch = null;
  function makeAlphaReader(img) {
    try {
      const w = img.naturalWidth || img.width || 64;
      const h = img.naturalHeight || img.height || 64;
      if (!alphaScratch) alphaScratch = document.createElement('canvas');
      alphaScratch.width = w;
      alphaScratch.height = h;
      const g = alphaScratch.getContext('2d', { willReadFrequently: true });
      if (!g) return null;
      g.clearRect(0, 0, w, h);
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 0, 0, w, h);
      const px = g.getImageData(0, 0, w, h).data;
      return (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? px[(y * w + x) * 4 + 3] : 0);
    } catch { return null; }
  }

  async function buildMeshForSpec(spec) {
    if (!spec || !spec.texture) return null;
    const img = await loadImage(spec.texture);
    const texW = img.naturalWidth || img.width || 64;
    const texH = img.naturalHeight || img.height || 64;
    let data = null;
    if (spec.kind === 'bedrock') {
      data = buildBedrockMeshData(spec.geometry, texW, texH);
      if (!data || !data.count) return null;
    } else if (spec.kind === 'skin') {
      const alphaAt = spec.layers3d ? makeAlphaReader(img) : null;
      data = buildSkinMeshData(Boolean(spec.slim), texW, texH, { layers3d: Boolean(spec.layers3d), alphaAt });
      if (!data || !data.count) return null;
    } else {
      return null;
    }
    return { array: data.array, count: data.count, bbox: data.bbox, image: img, texW, texH };
  }

  // ---------------- 挂载可旋转查看器 ----------------

  M.mount = function (canvas, spec, opts = {}) {
    const state = { ready: false, error: '', kind: (spec && spec.kind) || '' };
    let destroyed = false;
    let renderer = null;
    let mesh = null;
    let yaw = typeof opts.yaw === 'number' ? opts.yaw : 0;
    let pitch = typeof opts.pitch === 'number' ? opts.pitch : 0.02;
    let auto = opts.autoRotate !== false;
    let dragging = false;
    let lastX = 0; let lastY = 0;
    let raf = 0; let lastT = 0;
    let loadSeq = 0;

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round((rect.width || canvas.clientWidth || 320) * dpr));
      const h = Math.max(1, Math.round((rect.height || canvas.clientHeight || 360) * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    }

    function frame(t) {
      if (destroyed) return;
      raf = requestAnimationFrame(frame);
      if (!mesh || !renderer) return;
      const dt = lastT ? Math.min(0.06, (t - lastT) / 1000) : 0;
      lastT = t;
      if (auto && !dragging) yaw += dt * 0.5;
      if (document.hidden) return;
      resize();
      if (canvas.width < 2 || canvas.height < 2) return;
      try { renderer.draw(mesh, yaw, pitch); } catch { /* ignore */ }
    }

    function onDown(e) {
      if (e.button !== undefined && e.button !== 0) return;
      dragging = true;
      lastX = e.clientX; lastY = e.clientY;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      canvas.classList.add('dragging');
    }
    function onMove(e) {
      if (!dragging) return;
      const dx = e.clientX - lastX; const dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      yaw += dx * 0.012;
      pitch = Math.max(-0.55, Math.min(0.55, pitch + dy * 0.008));
    }
    function onUp(e) {
      if (!dragging) return;
      dragging = false;
      canvas.classList.remove('dragging');
      try { if (e && e.pointerId !== undefined) canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    canvas.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    async function setSpec(next, keepYaw) {
      const seq = ++loadSeq;
      if (!keepYaw) { yaw = 0; pitch = 0.02; }
      state.kind = (next && next.kind) || '';
      try {
        const m = await buildMeshForSpec(next);
        if (destroyed || seq !== loadSeq) return false;
        if (!m) { mesh = null; state.ready = false; state.error = 'unsupported'; if (opts.onState) opts.onState(state); return false; }
        resize();
        if (!renderer) renderer = getMountRenderer(canvas);
        if (!renderer) { mesh = null; state.error = 'no-webgl'; if (opts.onState) opts.onState(state); return false; }
        renderer.setMesh(m);
        mesh = m;
        state.ready = true; state.error = '';
        if (opts.onState) opts.onState(state);
        return true;
      } catch (err) {
        if (destroyed || seq !== loadSeq) return false;
        mesh = null; state.ready = false; state.error = 'load-failed';
        if (opts.onState) opts.onState(state);
        return false;
      }
    }

    setSpec(spec, true);
    raf = requestAnimationFrame(frame);

    return {
      state,
      setSpec,
      setAuto(v) { auto = Boolean(v); },
      setYaw(v) { yaw = Number(v) || 0; },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        cancelAnimationFrame(raf);
        canvas.removeEventListener('pointerdown', onDown);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        // 不移交/不销毁 WebGL 上下文：主页同一块 canvas 上切换皮肤或 YSM 模型时复用共享渲染器（见 getMountRenderer），
        // 只有页面重绘换了新 canvas 或上下文真的丢失时才释放旧上下文；在这里 loseContext 会让新挂载的模型整块变白。
        renderer = null; mesh = null;
      },
    };
  };

  // ---------------- 离屏缩略图（衣柜网格用） ----------------

  let thumbCanvas = null;
  let thumbRenderer = null;
  let thumbQueue = Promise.resolve();

  M.renderThumb = function (spec, w = 132, h = 168, yaw = 0.6) {
    const job = async () => {
      try {
        const m = await buildMeshForSpec(spec);
        if (!m) return '';
        if (!thumbCanvas) thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = Math.max(8, w);
        thumbCanvas.height = Math.max(8, h);
        if (thumbRenderer && thumbRenderer.isLost && thumbRenderer.isLost()) thumbRenderer = null;
        if (!thumbRenderer) thumbRenderer = createRenderer(thumbCanvas);
        if (!thumbRenderer) return '';
        thumbRenderer.setMesh(m);
        thumbRenderer.draw(m, yaw, 0.04);
        return thumbCanvas.toDataURL('image/png');
      } catch { return ''; }
    };
    const p = thumbQueue.then(job, job);
    thumbQueue = p.catch(() => '');
    return p;
  };

  // ---------------- 内置默认皮肤（没有账号皮肤、衣柜为空时兜底） ----------------

  let defaultSkinCache = '';

  M.defaultSkinDataUrl = function () {
    if (defaultSkinCache) return defaultSkinCache;
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    const fillRect = (r, color) => { g.fillStyle = color; g.fillRect(Math.round(r.u), Math.round(r.v), Math.round(r.w), Math.round(r.h)); };
    const SKIN = '#b98a68'; const SKIN_D = '#9a6f52'; const HAIR = '#3a2a1c'; const SHIRT = '#2c9e9e'; const SHIRT_D = '#237f7f';
    const PANTS = '#3c418f'; const PANTS_D = '#2e3270'; const SHOE = '#4a4a4a';
    const box = (x0, x1, y0, y1, z0, z1, u, v, base, extra = {}) => {
      const rects = faceRects(u, v, x1 - x0, y1 - y0, z1 - z0);
      for (const k of Object.keys(rects)) fillRect(rects[k], extra[k] || base);
      return rects;
    };
    // 头
    const head = box(-4, 4, 24, 32, -4, 4, 0, 0, SKIN, { py: HAIR, nz: HAIR, nx: HAIR, px: HAIR });
    // 脸（正面 8,8 起 8×8）
    g.fillStyle = HAIR; g.fillRect(8, 8, 8, 2); g.fillRect(8, 10, 1, 1); g.fillRect(15, 10, 1, 1);
    g.fillStyle = '#f4f4f4'; g.fillRect(9, 11, 2, 1); g.fillRect(13, 11, 2, 1);
    g.fillStyle = '#3b3f6b'; g.fillRect(10, 11, 1, 1); g.fillRect(13, 11, 1, 1);
    g.fillStyle = SKIN_D; g.fillRect(11, 13, 2, 1); g.fillRect(10, 14, 4, 1);
    // 身体
    const body = box(-4, 4, 12, 24, -2, 2, 16, 16, SHIRT, { ny: PANTS_D, nz: SHIRT_D });
    g.fillStyle = SHIRT_D; g.fillRect(20, 26, 8, 1);
    // 手臂（含露出的手）
    const armL = box(-8, -4, 12, 24, -2, 2, 40, 16, SHIRT, { nz: SHIRT_D });
    const armR = box(4, 8, 12, 24, -2, 2, 32, 48, SHIRT, { nz: SHIRT_D });
    for (const rects of [armL, armR]) {
      for (const k of ['pz', 'nz', 'nx', 'px']) {
        const r = rects[k];
        g.fillStyle = SKIN; g.fillRect(r.u, r.v + r.h - 3, r.w, 3);
      }
      g.fillStyle = SKIN; g.fillRect(rects.ny.u, rects.ny.v, rects.ny.w, rects.ny.h);
    }
    // 腿（含鞋）
    const legL = box(-4, 0, 0, 12, -2, 2, 0, 16, PANTS, { nz: PANTS_D });
    const legR = box(0, 4, 0, 12, -2, 2, 16, 48, PANTS, { nz: PANTS_D });
    for (const rects of [legL, legR]) {
      for (const k of ['pz', 'nz', 'nx', 'px']) {
        const r = rects[k];
        g.fillStyle = SHOE; g.fillRect(r.u, r.v + r.h - 2, r.w, 2);
      }
      g.fillStyle = SHOE; g.fillRect(rects.ny.u, rects.ny.v, rects.ny.w, rects.ny.h);
    }
    defaultSkinCache = c.toDataURL('image/png');
    return defaultSkinCache;
  };

  M._internal = { faceRects, buildBoxes, buildSkinMeshData, buildBedrockMeshData, pickGeometryDefs, m4Mul, m4Identity };
  window.Model3D = M;
})();
