const { app } = require('electron');
const I = require('../src/main/lib/install');
const M = require('../src/main/lib/mojang');
const P = require('../src/main/lib/paths');
app.whenReady().then(async () => {
  try {
    console.log('[I] start', new Date().toISOString());
    let last = -1;
    await I.installVersion('26.3', { onProgress: (p) => {
      if (p.percent != null && (p.percent - last >= 5 || p.stage === 'done')) {
        last = p.percent;
        console.log(`[I] ${p.percent}% ${p.stage} ${p.current || ''}/${p.total || ''} ${p.message || ''}`);
      }
    }});
    console.log('[I] done', await I.verifyVersion('26.3'));
    console.log('[I] installed', M.listInstalled().map(v => `${v.id}|${v.installed}`));
    console.log('[I] size', require('child_process').execSync(`du -sh ${P.versionDir(require('../src/main/lib/store').getConfig().gameDir, '26.3')} ${P.librariesDir()} ${P.assetsDir()} 2>/dev/null`).toString());
  } catch (e) { console.error('[I] FATAL', e && e.stack || e); }
  app.quit();
});
