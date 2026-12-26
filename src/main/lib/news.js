'use strict';

const fs = require('fs');
const path = require('path');
const P = require('./paths');
const H = require('./http');

const NEWS_URL = 'https://launchercontent.mojang.com/v2/news.json';

const FEATURED_FALLBACK = {
  id: 'spruce-26-3',
  title: 'Minecraft Java 26.3 “奔赴荒野” 发布更新',
  text: '26.3 是奔赴荒野的正式版，也是 Java 版的一次小更新，发布于 2026 年 9 月 15 日。此次更新新增了斑驳森林生物群系，加入了杨树及其系列方块，以及相关自然方块，另加入了台阶和楼梯的羊毛和混凝土材质变种、坐垫和麦秆床，以及废弃营地，并修复了一些漏洞。',
  date: '2026-09-15',
  category: 'Minecraft: Java Edition',
  link: 'https://www.minecraft.net/',
  image: 'assets/news-wilderness.png',
  fallback: true,
};

function safeName(url) {
  const base = path.basename(String(url).split('?')[0]) || `news-${Date.now()}.png`;
  return base.replace(/[^\w.-]/g, '_');
}

async function cacheImage(url) {
  if (!url) return '';
  const file = safeName(url);
  const dest = path.join(P.cacheDir(), 'news', file);
  try {
    if (!fs.existsSync(dest)) {
      const full = /^https?:/i.test(url) ? url : `https://launchercontent.mojang.com${url}`;
      await H.download(full, dest, { retries: 1 });
    }
    return `spruce-asset://cache/news/${file}`;
  } catch {
    return /^https?:/i.test(url) ? url : `https://launchercontent.mojang.com${url}`;
  }
}

async function getNews({ force = false } = {}) {
  const cacheFile = path.join(P.cacheDir(), 'news.json');
  let data = null;
  try {
    if (!force && fs.existsSync(cacheFile) && Date.now() - fs.statSync(cacheFile).mtimeMs < 30 * 60 * 1000) {
      data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    }
  } catch { data = null; }
  if (!data) {
    try {
      data = await H.json(NEWS_URL);
      P.ensureDir(P.cacheDir());
      fs.writeFileSync(cacheFile, JSON.stringify(data));
    } catch {
      return { items: [FEATURED_FALLBACK], offline: true };
    }
  }
  const entries = (data.entries || []).filter((e) => {
    const types = e.newsType || [];
    return types.includes('Java') || /Java/i.test(e.category || '');
  });
  const items = [];
  for (const e of entries.slice(0, 6)) {
    const image = await cacheImage(e.newsPageImage ? e.newsPageImage.url : (e.playPageImage && e.playPageImage.url));
    items.push({
      id: e.id,
      title: e.title,
      text: e.articleBody || e.text || '',
      date: e.date,
      category: e.category || 'Minecraft: Java Edition',
      link: e.readMoreLink || 'https://www.minecraft.net/',
      image,
      fallback: false,
    });
  }
  // 首页第一屏固定展示 26.3 中文精选，之后再接官方新闻
  const rest = items.filter((i) => i.date !== FEATURED_FALLBACK.date);
  return { items: [FEATURED_FALLBACK, ...rest].slice(0, 7), offline: false };
}

module.exports = { getNews, FEATURED_FALLBACK };
