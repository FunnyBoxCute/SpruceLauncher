const { app } = require('electron');
const I = require('../src/main/lib/install');
const M = require('../src/main/lib/mojang');
const L = require('../src/main/lib/launch');
app.whenReady().then(async () => {
  try {
    const res = await I.installLoader('26.3', 'fabric', '0.19.5', {
      javaPath: '/root/NIHAO/.tools/jdk25/bin/java',
      onProgress: (p) => { if (p.percent === 100 || p.stage === 'done') console.log('[FB]', p.percent, p.stage, p.message); },
    });
    console.log('[FB] installed', res);
    console.log('[FB] list', M.listInstalled().filter(v => v.loader === 'fabric').map(v => `${v.id}|${v.installed}`));
    const acc = { type: 'offline', name: 'TestUser', uuid: '00000000-0000-3000-8000-000000000000', accessToken: '0' };
    const dry = await L.launch(res.id, acc, { javaPath: '/root/NIHAO/.tools/jdk25/bin/java', memoryMb: 4096, dryRun: true });
    console.log('[FB] dryrun args', dry.args.length, 'main', M.resolveMerged(res.id).mainClass);
    console.log('[FB] unreplaced', dry.args.some(a => /\$\{/.test(a)));
    console.log('[FB] tail', dry.args.slice(-8).join(' '));
  } catch (e) { console.error('[FB] FATAL', e && e.stack || e); }
  app.quit();
});
