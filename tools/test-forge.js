const { app } = require('electron');
const I = require('../src/main/lib/install');
const M = require('../src/main/lib/mojang');
const L = require('../src/main/lib/launch');
app.whenReady().then(async () => {
  try {
    console.log('[F] start', new Date().toISOString());
    let last = -1;
    const res = await I.installLoader('26.3', 'forge', '66.0.13', {
      javaPath: '/root/NIHAO/.tools/jdk25/bin/java',
      onProgress: (p) => {
        if (p.percent != null && (p.percent - last >= 5 || p.stage === 'done' || p.stage === 'installer')) {
          last = p.percent;
          console.log(`[F] ${p.percent}% ${p.stage} ${p.message || ''}`);
        }
      },
    });
    console.log('[F] installed', res);
    console.log('[F] list', M.listInstalled().filter(v => v.loader !== 'vanilla').map(v => `${v.id}|${v.loader}|${v.gameVersion}|${v.installed}`));
    const acc = { type: 'offline', name: 'TestUser', uuid: '00000000-0000-3000-8000-000000000000', accessToken: '0' };
    try {
      const dry = await L.launch(res.id, acc, { javaPath: '/root/NIHAO/.tools/jdk25/bin/java', memoryMb: 4096, dryRun: true });
      console.log('[F] dryrun args', dry.args.length, 'main', dry.args[dry.args.indexOf(M.resolveMerged(res.id).mainClass)]);
      console.log('[F] dryrun head', dry.args.slice(0, 14).join(' '));
      console.log('[F] dryrun tail', dry.args.slice(-10).join(' '));
      console.log('[F] unreplaced', dry.args.some(a => /\$\{/.test(a)));
    } catch (e) { console.log('[F] dryrun ERR', e.message); }
  } catch (e) { console.error('[F] FATAL', e && e.stack || e); }
  app.quit();
});
