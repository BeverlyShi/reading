/**
 * electron/main.ts — Electron 壳的主进程入口。
 *
 * 窗口照 Tauri 版的配置复刻（1280×900、隐藏标题栏、红绿灯在 12,26）；菜单去掉 Close Window，
 * ⌘W 留给界面里的「关标签页」。数据库、外网请求、文件、弹窗都在主进程，界面经预加载脚本的
 * wenji 桥调用（安全开关全开：界面隔离、沙箱、不给界面 Node）。
 *
 * 开发时界面来自 vite 开发服务器（WENJI_RENDERER_URL），打包后来自 app://bundle/。
 */

import path from 'node:path';
import { app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import { APP_IDENTIFIER } from '@reading/core/paths';
import { closeDb, openDb } from './db';
import { registerHttpProxy } from './http';
import { registerIpc } from './ipc';
import { startLocalServer } from './localServer';
import { shutdownRelay, startRelay } from './relay';
import { shutdownAgent } from './agentHost';
import { cleanOrphanAttachments } from './agentAttachments';
import './articleImages';
import './transcribe';
import './zhihu';
import { registerPreviewCommands } from './preview';
import { registerProtocolHandlers, registerSchemes } from './protocol';

const DEV_URL = process.env.WENJI_RENDERER_URL;
const isDev = !app.isPackaged;

// 开发时界面来自 vite（热更新要内联脚本），没有 CSP；警告只在开发时出现，关掉免得刷屏
if (DEV_URL) process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

// Electron 自己的浏览器缓存放在 ReadingWiki 目录，和 core 的数据目录（com.tauri-app.reading-sby）分开
app.setName('ReadingWiki');
app.setPath('userData', path.join(app.getPath('appData'), isDev ? 'ReadingWiki-dev' : 'ReadingWiki'));
if (process.platform === 'win32') app.setAppUserModelId(APP_IDENTIFIER);

registerSchemes();

// 开发时开远程调试端口，方便用脚本连上界面检查（只在设了 WENJI_DEBUG_PORT 时）
if (isDev && process.env.WENJI_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.WENJI_DEBUG_PORT);
}

function buildMenu(): Menu {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [];
  if (isMac) {
    template.push({
      label: '深读',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }
  template.push({
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
      { type: 'separator' },
      // 页内查找框在界面里画（FindInPage），这里只给快捷键、推一声给当前窗口
      {
        label: 'Find…',
        accelerator: 'CmdOrCtrl+F',
        click: () => BrowserWindow.getFocusedWindow()?.webContents.send('wenji:event', 'app:find', null),
      },
    ],
  });
  template.push({
    label: 'View',
    submenu: [
      { role: 'togglefullscreen' },
      ...(isDev
        ? ([{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[])
        : []),
    ],
  });
  template.push({ role: 'window', submenu: [{ role: 'minimize' }, { role: 'zoom' }] });
  template.push({ role: 'help', submenu: [] });
  return Menu.buildFromTemplate(template);
}

function isAppUrl(url: string): boolean {
  if (DEV_URL && url.startsWith(DEV_URL)) return true;
  return url.startsWith('app://bundle/');
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    title: '深读',
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 12, y: 26 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  // 新窗口、跳到外站一律交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });

  if (DEV_URL) {
    void win.loadURL(DEV_URL);
    if (!process.env.WENJI_DEBUG_PORT) win.webContents.openDevTools({ mode: 'detach' });
  } else {
    void win.loadURL('app://bundle/index.html');
  }
  return win;
}

app.whenReady().then(() => {
  // 开发时跑的是 Electron 自带程序，程序坞默认是 Electron 的图标；换成深读的（打包后图标来自安装包）
  if (isDev && process.platform === 'darwin') app.dock?.setIcon(path.join(__dirname, '..', 'assets', 'icon.png'));
  Menu.setApplicationMenu(buildMenu());
  registerProtocolHandlers(path.join(__dirname, '..', 'dist'));
  registerIpc();
  if (isDev) registerPreviewCommands();
  registerHttpProxy();
  createWindow();
  // 助手附件里加了没发的残留：启动稳了再清，不和开窗抢
  setTimeout(() => {
    cleanOrphanAttachments().then(
      n => { if (n) console.log(`[agent] 清掉 ${n} 个没发出去的附件`); },
      e => console.error('[agent] 清理附件失败', e),
    );
  }, 10_000);
  // 浏览器插件导入、Claude 桌面版 MCP、助手写入都走这个本地服务；起不来只打日志
  void startLocalServer();
  // 云端中转：开发版默认不连（和正在跑的正式版共用一个设备身份，两边会互相顶掉），WENJI_RELAY=1 才连
  if (!isDev || process.env.WENJI_RELAY === '1') {
    openDb();
    void startRelay();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  shutdownRelay();
  shutdownAgent();
  closeDb();
});
