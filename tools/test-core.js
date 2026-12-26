const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const P = require('../src/main/lib/paths');
const J = require('../src/main/lib/java');
const M = require('../src/main/lib/mojang');
const I = require('../src/main/lib/install');
const L = require('../src/main/lib/launch');
const A = require('../src/main/lib/auth');
const Modrinth = require('../src/main/lib/modrinth');
const News = require('../src/main/lib/news');
const Bedrock = require('../src/main/lib/bedrock');
const S = require('../src/main/lib/store');

function log(...a) { console.log('[TEST]', ...a); }

app.whenReady().then(async () => {
  const t0 = Date.now();
  try {
    P.ensureBaseDirs();
    log('dataRoot', P.dataRoot());
    log('config', JSON.stringify(S.getConfig()));

    const javas = await J.detect(true);
    log('java', javas.map(j => `${j.major}:${j.path}`));

    const manifest = await M.getManifest();
    log('manifest', manifest.versions.length, manifest.latest);

    const v = await M.getVersion('26.3');
    log('26.3', 'java', v.javaVersion, 'libs', v.libraries.length, 'assets', v.assetIndex && v.assetIndex.id, 'main', v.mainClass);

    for (const loader of ['fabric', 'forge', 'neoforge', 'quilt']) {
      try {
        const list = await I.fetchLoaderVersions('26.3', loader);
        log('loader', loader, 'count', list.length, 'first', list[0] && list[0].version);
      } catch (e) { log('loader', loader, 'ERR', e.message); }
    }

    const search = await Modrinth.search({ query: 'sodium', gameVersion: '26.3', loader: 'fabric', limit: 3 });
    log('modrinth', search.total, search.hits.map(h => h.title));

    const news = await News.getNews();
    log('news', news.items.length, news.items[0].title, news.items[0].image);

    const br = await Bedrock.detect();
    log('bedrock', JSON.stringify(br).slice(0, 300));

    // 设备码登录（只取码然后取消）
    try {
      const flow = await A.startMicrosoftLogin((ev) => {
        if (ev.type === 'code') log('ms-code', ev.userCode, ev.verificationUri);
      });
      log('ms-flow', flow.userCode, flow.verificationUri);
      A.cancelMicrosoftLogin();
    } catch (e) { log('ms ERR', e.message); }

    // 安装一个很小的旧版本，验证下载链路
    log('install 1.0 start');
    const last = { stage: '', percent: 0 };
    await I.installVersion('1.0', { onProgress: (p) => { last.stage = p.stage; last.percent = p.percent; } });
    log('install 1.0 done', last);
    const inst = M.listInstalled();
    log('installed', inst.map(x => `${x.id}:${x.loader}:${x.installed}`));
    const verify = await I.verifyVersion('1.0');
    log('verify', verify);

    const javaPath = '/root/NIHAO/.tools/jdk25/bin/java';
    if (fs.existsSync(javaPath)) {
      try {
        const res = await L.launch('1.0', { type: 'offline', name: 'TestUser', uuid: '00000000-0000-3000-8000-000000000000', accessToken: '0' }, { javaPath, memoryMb: 2048, dryRun: true });
        log('dryrun', 'args', res.args.length, 'classpath entries', String(res.args).split(':').length);
        log('dryrun main', res.args[res.args.indexOf('net.minecraft.client.main.Main')] || 'no-main');
        log('dryrun last', res.args.slice(-12).join(' '));
      } catch (e) { log('dryrun ERR', e.message); }
    } else {
      log('dryrun skipped, java not found');
    }

    log('elapsed', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  } catch (e) {
    console.error('[TEST] FATAL', e);
  }
  app.quit();
});
