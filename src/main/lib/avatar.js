'use strict';

// 本地生成 Minecraft 头像：从官方皮肤 PNG 裁切脸部 + 第二层叠加，最近邻放大为 data URL。
// 不再依赖第三方头像网站（crafatar 返回 500 等问题不会影响到启动器）。

const { nativeImage } = require('electron');

function httpsUrl(u) {
  return String(u || '').replace(/^http:\/\//i, 'https://');
}

// 从 api.minecraftservices.com /minecraft/profile 返回的 skins 列表中取当前生效皮肤
function skinUrlFromProfile(profile) {
  const skins = profile && Array.isArray(profile.skins) ? profile.skins : [];
  const active = skins.find((s) => s && s.state === 'ACTIVE') || skins[0];
  return active && active.url ? httpsUrl(active.url) : '';
}

// 从公开 sessionserver 档案 properties.textures 中取皮肤 URL（不需要令牌）
function skinUrlFromSessionProfile(data) {
  const props = data && Array.isArray(data.properties) ? data.properties : [];
  const tex = props.find((p) => p && p.name === 'textures');
  if (!tex || !tex.value) return '';
  try {
    const decoded = JSON.parse(Buffer.from(String(tex.value), 'base64').toString('utf8'));
    const url = decoded.textures && decoded.textures.SKIN && decoded.textures.SKIN.url;
    return url ? httpsUrl(url) : '';
  } catch {
    return '';
  }
}

// 皮肤 PNG Buffer -> 96x96 头像 data URL（像素最近邻放大，保留锐利的像素边缘）
function avatarFromSkinBuffer(skinBuf, size = 96) {
  const img = nativeImage.createFromBuffer(skinBuf);
  if (img.isEmpty()) return '';
  const { width, height } = img.getSize();
  if (width < 64 || (height !== 32 && height < 64)) return '';
  const raw = img.toBitmap(); // BGRA
  const s = width / 64; // 经典 64x64 为 1，更高分辨率按比例取

  const scale = size / 8;
  const out = Buffer.alloc(size * size * 4, 0);

  const sample = (sx, sy) => {
    const x = Math.min(width - 1, Math.floor(sx * s));
    const y = Math.min(height - 1, Math.floor(sy * s));
    const idx = (y * width + x) * 4;
    return [raw[idx], raw[idx + 1], raw[idx + 2], raw[idx + 3]]; // B,G,R,A
  };

  const hasOverlay = height >= 64;
  for (let py = 0; py < size; py += 1) {
    const sy = py / scale;
    for (let px = 0; px < size; px += 1) {
      const sx = px / scale;
      let [b, g, r, a] = sample(8 + sx, 8 + sy);
      if (hasOverlay) {
        const [ob, og, or, oa] = sample(40 + sx, 8 + sy);
        if (oa > 0) {
          const af = oa / 255;
          const ba = a / 255;
          const outA = af + ba * (1 - af);
          if (outA > 0) {
            b = Math.round((ob * af + b * ba * (1 - af)) / outA);
            g = Math.round((og * af + g * ba * (1 - af)) / outA);
            r = Math.round((or * af + r * ba * (1 - af)) / outA);
            a = Math.round(outA * 255);
          }
        }
      }
      const o = (py * size + px) * 4;
      out[o] = b;
      out[o + 1] = g;
      out[o + 2] = r;
      out[o + 3] = a;
    }
  }
  const avatar = nativeImage.createFromBitmap(out, { width: size, height: size });
  return avatar.toDataURL();
}

async function fetchBuffer(url, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(httpsUrl(url), {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'SpruceLauncher/1.1' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function imageUrlToDataUrl(url) {
  try {
    const buf = await fetchBuffer(url);
    const img = nativeImage.createFromBuffer(buf);
    return img.isEmpty() ? '' : img.toDataURL();
  } catch {
    return '';
  }
}

async function fromSkinUrl(skinUrl, size = 96) {
  if (!skinUrl) return '';
  try {
    const buf = await fetchBuffer(skinUrl);
    return avatarFromSkinBuffer(buf, size);
  } catch {
    return '';
  }
}

// 兜底头像源（第三方，仅用于取图片数据并转存为本地 data URL，之后不再联网请求）
async function fromVisage(uuidPlain, size = 96) {
  return imageUrlToDataUrl(`https://visage.surgeplay.com/face/${size}/${uuidPlain}`);
}

// 统一入口：优先官方皮肤本地裁切，失败用兜底源，再失败返回空字符串（显示字母头像）
async function resolveAvatar({ skinUrl = '', uuid = '', size = 96 } = {}) {
  const plain = String(uuid || '').replace(/-/g, '');
  let dataUrl = skinUrl ? await fromSkinUrl(skinUrl, size) : '';
  if (!dataUrl && plain) dataUrl = await fromVisage(plain, size);
  return { avatarUrl: dataUrl, skinUrl: httpsUrl(skinUrl) };
}

async function skinUrlForUuid(uuidPlain) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let res;
    try {
      res = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${uuidPlain}`, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'SpruceLauncher/1.1' },
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return '';
    return skinUrlFromSessionProfile(await res.json());
  } catch {
    return '';
  }
}

// 判断已保存账号是否仍在使用旧的第三方头像链接（crafatar 等），需要本地迁移
function needsRepair(account) {
  if (!account || !account.uuid) return false;
  if (account.type === 'offline') return false;
  const av = String(account.avatarUrl || '');
  if (av.startsWith('data:image/png')) return false;
  return true;
}

// 披风 PNG Buffer -> 仅裁切披风正面（左上角 10x20 区域），最近邻放大为 80x160 预览图
function capeFrontFromBuffer(buf) {
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return '';
  const { width, height } = img.getSize();
  if (width < 32 || height < 20) return '';
  const raw = img.toBitmap(); // BGRA
  const s = width / 64; // 标准披风贴图宽 64，正面 UV 区域为 (0,0,10,20)
  const outW = 80;
  const outH = 160;
  const out = Buffer.alloc(outW * outH * 4, 0);
  for (let y = 0; y < outH; y += 1) {
    const sy = Math.min(height - 1, Math.floor((y / outH) * 20 * s));
    for (let x = 0; x < outW; x += 1) {
      const sx = Math.min(width - 1, Math.floor((x / outW) * 10 * s));
      const i = (sy * width + sx) * 4;
      const o = (y * outW + x) * 4;
      out[o] = raw[i];
      out[o + 1] = raw[i + 1];
      out[o + 2] = raw[i + 2];
      out[o + 3] = raw[i + 3];
    }
  }
  return nativeImage.createFromBitmap(out, { width: outW, height: outH }).toDataURL();
}

async function capeFrontDataUrl(url) {
  if (!url) return '';
  try {
    const buf = await fetchBuffer(url, 10000);
    return capeFrontFromBuffer(buf);
  } catch {
    return '';
  }
}

module.exports = {
  skinUrlFromProfile,
  skinUrlFromSessionProfile,
  avatarFromSkinBuffer,
  fromSkinUrl,
  resolveAvatar,
  skinUrlForUuid,
  needsRepair,
  capeFrontDataUrl,
};
