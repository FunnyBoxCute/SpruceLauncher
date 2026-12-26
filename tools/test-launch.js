const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const P = require('../src/main/lib/paths');
const M = require('../src/main/lib/mojang');
const L = require('../src/main/lib/launch');
const I = require('../src/main/lib/install');
const S = require('../src/main/lib/store');

app.whenReady().then(async () => {
  try {
    console.log('[L] dataRoot', P.dataRoot());
    console.log('[L] installed', M.listInstalled().map(v => `${v.id}|${v.loader}|${v.gameVersion}|${v.installed}`));
    console.log('[L] verify 1.0', await I.verifyVersion('1.0'));
    const javaPath = '/root/NIHAO/.tools/jdk25/bin/java';
    const account = { type: 'offline', name: 'TestUser', uuid: '00000000-0000-3000-8000-000000000000', accessToken: '0' };
    for (const id of ['1.0', '26.3']) {
      try {
        if (id === '26.3') {
          const dir = P.versionDir(S.getConfig().gameDir, id);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, '26.3.jar'), 'dummy');
        }
        const res = await L.launch(id, account, { javaPath, memoryMb: 2048, dryRun: true });
        console.log('[L]', id, 'args', res.args.length, 'main', res.args[res.args.indexOf('net.minecraft.client.main.Main')]);
        console.log('[L]', id, 'jvm-head', res.args.slice(0, 10).join(' '));
        console.log('[L]', id, 'tail', res.args.slice(-14).join(' '));
        console.log('[L]', id, 'has-unreplaced', res.args.some(a => /\$\{/.test(a)));
      } catch (e) { console.log('[L]', id, 'ERR', e.message); }
    }
  } catch (e) { console.error('[L] FATAL', e); }
  app.quit();
});
