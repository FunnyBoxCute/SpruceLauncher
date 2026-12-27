'use strict';

/**
 * 主题包音效引擎（theme.json → sounds）与音乐盒播放控制。
 *
 * 主题可提供的界面音效槽位：
 *   click / hover / toggle / navigate / notify / success / error / launch / launched / welcome
 * 音乐盒曲目：sounds.music = [{ title, src }]
 * 贴图/音频均通过 spruce-asset://theme/<主题目录>/<相对路径> 读取。
 */
(function (global) {
  const S = {};
  const SLOTS = ['click', 'hover', 'toggle', 'navigate', 'notify', 'success', 'error', 'launch', 'launched', 'welcome'];

  let theme = null;
  let themeKey = '';
  let cfg = { volume: 1, musicVolume: 1, slots: {}, music: [] };
  let settings = { sfxEnabled: true, sfxVolume: 80, musicVolume: 60 };
  const listeners = [];
  let musicAudio = null;
  let musicSrc = '';
  let musicIndex = 0;
  let musicPlaying = false;
  let hooksInstalled = false;
  let lastHover = 0;
  let lastSlotAt = {};
  let fadeTimer = 0;
  let themeTracks = [];     // 主题包 sounds.music 曲目
  let importedTracks = [];  // 用户导入的本机音乐（与主题无关，持久保留）

  function cancelFade() {
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = 0; }
  }

  function finite(v, def) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : def;
  }

  function assetUrl(ref) {
    const raw = String(ref || '');
    if (/^spruce-asset:\/\//i.test(raw)) return raw;
    if (!theme) return '';
    const folder = String(theme.folder || theme.id || '');
    const ver = String(theme.assetVersion || '0');
    const clean = raw.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    return `spruce-asset://theme/${encodeURIComponent(folder)}/${clean}?v=${encodeURIComponent(ver)}`;
  }

  function sfxGain() {
    if (settings.sfxEnabled === false) return 0;
    const base = settings.sfxVolume === undefined ? 80 : Number(settings.sfxVolume);
    const user = Number.isFinite(base) ? Math.max(0, Math.min(100, base)) / 100 : 0.8;
    return Math.max(0, Math.min(1, user * cfg.volume));
  }

  function musicGain() {
    const base = settings.musicVolume === undefined ? 60 : Number(settings.musicVolume);
    const user = Number.isFinite(base) ? Math.max(0, Math.min(100, base)) / 100 : 0.6;
    return Math.max(0, Math.min(1, user * cfg.musicVolume));
  }

  function emit() {
    for (const fn of listeners) { try { fn(); } catch { /* ignore */ } }
  }

  function stopMusicAudio() {
    cancelFade();
    if (musicAudio) {
      try { musicAudio.pause(); } catch { /* ignore */ }
      try { musicAudio.removeAttribute('src'); musicAudio.load(); } catch { /* ignore */ }
    }
    musicAudio = null;
    musicSrc = '';
  }

  // 播放一个界面音效槽位
  S.play = function play(slot) {
    if (typeof Audio === 'undefined') return false;
    if (!theme || !cfg.slots[slot] || settings.sfxEnabled === false) return false;
    const vol = sfxGain();
    if (vol <= 0) return false;
    // 同一槽位极短时间内重复触发（如快速连点）节流，避免叠音刺耳
    const now = Date.now();
    if (lastSlotAt[slot] && now - lastSlotAt[slot] < 40) return false;
    lastSlotAt[slot] = now;
    try {
      const a = new Audio(assetUrl(cfg.slots[slot]));
      a.volume = Math.min(1, vol);
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
      return true;
    } catch {
      return false;
    }
  };

  // 主题包是否配置了某个音效槽位
  S.hasSlot = function hasSlot(slot) {
    return Boolean(theme && cfg.slots[slot]);
  };

  function ensureMusicAudio() {
    if (typeof Audio === 'undefined') return null;
    if (!cfg.music.length) return null;
    if (musicIndex < 0) musicIndex = 0;
    if (musicIndex >= cfg.music.length) musicIndex = cfg.music.length - 1;
    const track = cfg.music[musicIndex];
    const url = assetUrl(track && track.src);
    if (!musicAudio || musicSrc !== url) {
      stopMusicAudio();
      musicSrc = url;
      musicAudio = new Audio(url);
      musicAudio.preload = 'auto';
      musicAudio.addEventListener('ended', () => {
        if (!musicPlaying) return;
        if (musicIndex >= cfg.music.length - 1) {
          musicPlaying = false;
          try { musicAudio.currentTime = 0; } catch { /* ignore */ }
          emit();
        } else {
          musicIndex += 1;
          startMusic();
          emit();
        }
      });
      musicAudio.addEventListener('error', () => {
        if (musicPlaying) { musicPlaying = false; emit(); }
      });
    }
    musicAudio.volume = Math.min(1, musicGain());
    return musicAudio;
  }

  function startMusic() {
    cancelFade();
    const a = ensureMusicAudio();
    if (!a) { musicPlaying = false; return false; }
    musicPlaying = true;
    a.volume = Math.min(1, musicGain());
    try {
      const p = a.play();
      if (p && p.catch) p.catch(() => { musicPlaying = false; emit(); });
    } catch {
      musicPlaying = false;
      return false;
    }
    return true;
  }

  S.playTrack = function playTrack(i) {
    if (!cfg.music.length) return false;
    const n = Math.max(0, Math.min(cfg.music.length - 1, Number(i) || 0));
    const changed = n !== musicIndex;
    musicIndex = n;
    if (changed) stopMusicAudio();
    const ok = startMusic();
    emit();
    return ok;
  };

  S.toggleMusic = function toggleMusic() {
    cancelFade();
    if (!cfg.music.length) return false;
    if (musicPlaying) {
      if (musicAudio) { try { musicAudio.pause(); } catch { /* ignore */ } }
      musicPlaying = false;
      emit();
      return false;
    }
    const ok = startMusic();
    emit();
    return ok;
  };

  S.nextTrack = function nextTrack() {
    if (!cfg.music.length) return false;
    musicIndex = (musicIndex + 1) % cfg.music.length;
    stopMusicAudio();
    const ok = startMusic();
    emit();
    return ok;
  };

  S.prevTrack = function prevTrack() {
    if (!cfg.music.length) return false;
    musicIndex = (musicIndex - 1 + cfg.music.length) % cfg.music.length;
    stopMusicAudio();
    const ok = startMusic();
    emit();
    return ok;
  };

  S.stopMusic = function stopMusic() {
    stopMusicAudio();
    musicPlaying = false;
    emit();
  };

  // 在 ms 毫秒内把音乐音量缓慢减小到 0 再停止（点击唱片停止用，默认 200ms）
  S.stopMusicFade = function stopMusicFade(ms, done) {
    const dur = Math.max(0, Number(ms) || 0);
    cancelFade();
    const finish = () => {
      stopMusicAudio();
      musicPlaying = false;
      emit();
      if (typeof done === 'function') { try { done(); } catch { /* ignore */ } }
    };
    if (!musicPlaying || !musicAudio || dur <= 0) { finish(); return; }
    const startVol = Number.isFinite(musicAudio.volume) ? musicAudio.volume : musicGain();
    const t0 = performance.now();
    fadeTimer = setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / dur);
      if (musicAudio) {
        try { musicAudio.volume = Math.max(0, Math.min(1, startVol * (1 - k))); } catch { /* ignore */ }
      }
      if (k >= 1) { cancelFade(); finish(); }
    }, 16);
  };

  S.getMusic = function getMusic() {
    const list = cfg.music.map((m) => ({ title: m.title, src: m.src, local: Boolean(m.local) }));
    const cur = list[musicIndex] || null;
    return {
      list,
      index: musicIndex,
      playing: musicPlaying,
      title: cur ? cur.title : '',
      volume: Math.round(musicGain() * 100),
    };
  };

  function importedTracksFrom(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((m) => m && m.file).slice(0, 300).map((m) => ({
      title: String(m.title || m.file),
      src: `spruce-asset://music/${encodeURIComponent(String(m.file))}`,
      local: true,
    }));
  }

  // 重建播放列表：主题曲目 + 导入音乐；尽量保持当前选中的曲目不变
  function rebuildMusic(stopWhenMissing) {
    const curSrc = cfg.music[musicIndex] ? cfg.music[musicIndex].src : '';
    cfg.music = themeTracks.concat(importedTracks);
    if (!cfg.music.length) {
      if (musicPlaying) { stopMusicAudio(); musicPlaying = false; }
      musicIndex = 0;
      return;
    }
    if (curSrc) {
      const i = cfg.music.findIndex((m) => m.src === curSrc);
      if (i >= 0) { musicIndex = i; return; }
    }
    const wasPlaying = musicPlaying;
    if (stopWhenMissing && wasPlaying) { stopMusicAudio(); musicPlaying = false; }
    musicIndex = Math.min(Math.max(0, musicIndex), cfg.music.length - 1);
  }

  // 只接收音乐盒相关的用户设置（音效开关/音量、音乐音量、导入音乐列表），避免整份配置混入音效引擎
  function mergeSettings(next) {
    const n = next && typeof next === 'object' ? next : {};
    if (n.sfxEnabled !== undefined) settings.sfxEnabled = Boolean(n.sfxEnabled);
    if (n.sfxVolume !== undefined && Number.isFinite(Number(n.sfxVolume))) {
      settings.sfxVolume = Math.max(0, Math.min(100, Number(n.sfxVolume)));
    }
    if (n.musicVolume !== undefined && Number.isFinite(Number(n.musicVolume))) {
      settings.musicVolume = Math.max(0, Math.min(100, Number(n.musicVolume)));
    }
    if (n.importedMusic !== undefined) {
      importedTracks = importedTracksFrom(n.importedMusic);
      settings.importedMusic = Array.isArray(n.importedMusic) ? n.importedMusic : [];
    }
  }

  // 主题切换 / 刷新时调用：解析当前主题的音效配置（导入的本地音乐会合并进播放列表）
  S.configure = function configure(nextTheme, nextSettings) {
    if (nextSettings !== undefined) mergeSettings(nextSettings);
    const t = nextTheme && nextTheme.sounds && typeof nextTheme.sounds === 'object' ? nextTheme : null;
    const key = t ? `${t.folder || t.id || ''}|${t.assetVersion || '0'}` : '';
    const prevKey = themeKey;
    theme = t;
    themeKey = key;
    cfg = { volume: 1, musicVolume: 1, slots: {}, music: cfg.music || [] };
    themeTracks = [];
    if (t) {
      const sd = t.sounds;
      cfg.volume = finite(sd.volume, 1);
      cfg.musicVolume = finite(sd.musicVolume, 1);
      for (const slot of SLOTS) if (sd[slot]) cfg.slots[slot] = String(sd[slot]);
      const list = Array.isArray(sd.music) ? sd.music : [];
      themeTracks = list.filter((m) => m && m.src).slice(0, 12).map((m) => ({ title: String(m.title || m.src), src: String(m.src) }));
    }
    if (key !== prevKey) {
      // 主题变化：停止旧音乐、曲目回到第一首
      stopMusicAudio();
      musicPlaying = false;
      musicIndex = 0;
      cfg.music = themeTracks.concat(importedTracks);
    } else {
      rebuildMusic(true);
      if (musicAudio) musicAudio.volume = Math.min(1, musicGain());
    }
    emit();
  };

  // 用户音量 / 开关变化（不重建主题配置）
  S.applySettings = function applySettings(nextSettings) {
    mergeSettings(nextSettings);
    rebuildMusic(true);
    if (musicAudio) musicAudio.volume = Math.min(1, musicGain());
    emit();
  };

  S.getSettings = function getSettings() {
    return Object.assign({}, settings);
  };

  S.onChange = function onChange(fn) {
    if (typeof fn === 'function') listeners.push(fn);
    return () => {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  };

  // 绑定全局界面音效触发：按钮点击 / 开关 / 导航 / 悬停（主题定义对应槽位时才生效）
  S.install = function install() {
    if (hooksInstalled) return;
    hooksInstalled = true;
    document.addEventListener('click', (e) => {
      const t = e.target && e.target.closest ? e.target.closest('button, [data-act], .toggle, .nav-item, .theme-item') : null;
      if (!t || t.disabled) return;
      const act = (t.dataset && t.dataset.act) || '';
      let slot = 'click';
      if (t.classList.contains('toggle') || act.startsWith('toggle-') || (t.closest && t.closest('.segmented'))) slot = 'toggle';
      else if (t.classList.contains('nav-item') || act === 'goto') slot = 'navigate';
      S.play(slot);
    }, true);
    document.addEventListener('pointerover', (e) => {
      if (!cfg.slots.hover) return;
      const t = e.target && e.target.closest ? e.target.closest('button, .nav-item, .theme-item') : null;
      if (!t || t.disabled) return;
      const now = Date.now();
      if (now - lastHover < 120) return;
      lastHover = now;
      S.play('hover');
    }, true);
  };

  global.Sfx = S;
})(typeof window !== 'undefined' ? window : globalThis);
