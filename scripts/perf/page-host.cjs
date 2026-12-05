/**
 * 预算脚本用的最小 Electron 主进程：开一个窗口加载命令行最后一个参数给的地址。
 * 让独立页面（pages/*.html）和真 app 跑在同一个 Chromium 版本里，不用另装浏览器。
 */
const { app, BrowserWindow } = require('electron');

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 1400, height: 900, show: true });
  void win.loadURL(process.argv[process.argv.length - 1]);
});
app.on('window-all-closed', () => app.quit());
