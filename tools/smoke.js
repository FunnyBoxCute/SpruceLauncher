const { app, BrowserWindow } = require('electron');
const fs = require('fs');
app.commandLine.appendSwitch('no-sandbox');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1000, height: 640, show: false, webPreferences: { contextIsolation: true } });
  await w.loadURL('data:text/html,<body style="margin:0;background:%23e5e6da;font-family:sans-serif"><h1 style="padding:40px;color:%23729e77">Electron 冒烟测试 你好</h1></body>');
  await new Promise(r => setTimeout(r, 500));
  const img = await w.webContents.capturePage();
  fs.writeFileSync('/root/NIHAO/qingshan-launcher/smoke.png', img.toPNG());
  console.log('SMOKE_OK', img.getSize());
  app.quit();
});
