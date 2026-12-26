const { app } = require('electron');
const L = require('../src/main/lib/launch');
app.whenReady().then(async () => {
  const acc = { type: 'offline', name: 'TestUser', uuid: '00000000-0000-3000-8000-000000000000', accessToken: '0' };
  try {
    const res = await L.launch('26.3', acc, { javaPath: '/root/NIHAO/.tools/jdk25/bin/java', memoryMb: 4096 }, (ev) => {
      if (ev.type === 'spawn') console.log('[R] spawn', ev.command, 'args', ev.args.length, 'log', ev.logFile);
      if (ev.type === 'log') process.stdout.write(ev.text);
      if (ev.type === 'exit') console.log('\n[R] exit', ev.code, ev.signal || '');
    });
    console.log('[R] pid', res.pid);
    setTimeout(() => { console.log('[R] stopping'); L.stop('26.3'); }, 22000);
  } catch (e) { console.error('[R] ERR', e && e.stack || e); app.quit(); }
  setTimeout(() => app.quit(), 30000);
});
