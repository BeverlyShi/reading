/**
 * electron/main.ts — Electron 壳的主进程入口。
 *
 * 窗口照 Tauri 版的配置复刻（1280×900、隐藏标题栏、红绿灯在 12,26；Windows 用系统画的窗口按钮）；菜单去掉 Close Window，
 * ⌘W 留给界面里的「关标签页」。外网请求、文件、弹窗在主进程，界面经预加载脚本的
 * wenji 桥调用（安全开关全开：界面隔离、沙箱、不给界面 Node）。数据库在知识库服务进程（serviceHost.ts），
 * 主进程不执行 SQL，只在窗口加载时给它和服务撮合一对 MessagePort。
 *
 * 开发时界面来自 vite 开发服务器（WENJI_RENDERER_URL），打包后来自 app://bundle/。
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { app, BrowserWindow, dialog, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import { registerHttpProxy } from './http';
import { installMainDiagnostics } from './diagMain';
import { registerIpc } from './ipc';
import { retryService, startService, stopService, type DataLockedHandler } from './serviceHost';
import { startLocalServer } from './localServer';
import { shutdownRelay, startRelay } from './relay';
import { shutdownAgent } from './agentHost';
import { cleanOrphanAttachments } from './agentAttachments';
import './articleImages';
import './photos';
import './remoteEbook';
import './remotePdf';
import './transcribe';
import './youtube/media';
import './zhihu';
import { shutdownYouTubeStream } from './youtube/stream';
import { stopWikiWatcher } from './wikiWatcher';
import { registerPreviewCommands } from './preview';
import { registerProtocolHandlers, registerSchemes } from './protocol';
import { registerUpdater } from './updater';

const DEV_URL = process.env.WENJI_RENDERER_URL;
/**
 * 用的不是真实数据时（pnpm dev:branch 的快照、pnpm sw 拿不到锁退到快照）由启动脚本给一个标签，
 * 写进窗口标题（程序坞、窗口菜单、调度中心里看得到），免得把快照当成真数据
 */
const DATA_LABEL = process.env.WENJI_DATA_LABEL?.trim() || '';
const WINDOW_TITLE = DATA_LABEL ? `深读（${DATA_LABEL}）` : '深读';
const isDev = !app.isPackaged;
// 开发时由 pnpm dev:electron（scripts/dev.mjs）直接拉起，父进程就是它
const devLauncherPid = DEV_URL ? process.ppid : 0;

// 开发时界面来自 vite（热更新要内联脚本），没有 CSP；警告只在开发时出现，关掉免得刷屏
if (DEV_URL) process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

// Electron 自己的浏览器缓存放在 ReadingWiki 目录，和 core 的数据目录（com.tauri-app.reading-sby）分开
app.setName('ReadingWiki');
app.setPath('userData', path.join(app.getPath('appData'), isDev ? 'ReadingWiki-dev' : 'ReadingWiki'));
// 与安装包的 appId 一致（electron-builder.yml），任务栏图标和通知才认得是同一个 app
if (process.platform === 'win32') app.setAppUserModelId('com.readingwiki.app');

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

/**
 * 标题栏：都藏起来，界面自己画顶栏。Mac 留红绿灯：Electron 的 y 是按钮顶边，按钮高约 14，
 * y = 25 时中线约 32，各页第一行（标题行 / 工具条 / 主题页树顶与标签 / 侧栏收起按钮）都对这条线
 * （2026-11-04 照主题即文件夹的原型从 24 下挪到 32：主题白纸离窗口顶 8、托盘再往里 8，第一行才放得下）；
 * x = 10：三颗灯实测约 60 宽，正好居中压在折叠侧栏 80px 窄栏的中轴上（两边各留 10，见 AppSidebar）；
 * Windows 用系统画的最小化 / 最大化 / 关闭（titleBarOverlay），底色同界面顶栏的白、高度同顶栏 48，
 * 界面给右上角让位（App.css 的 .shell-win）
 */
const TITLE_BAR: Electron.BrowserWindowConstructorOptions =
  process.platform === 'darwin'
    ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 10, y: 25 } }
    : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#ffffff', symbolColor: '#0a0a0a', height: 48 } };

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    title: WINDOW_TITLE,
    ...TITLE_BAR,
    show: false,
    // 与启动页同色：页面画出第一帧前窗口底色也是白的
    backgroundColor: '#ffffff',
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
  // 带数据标签时不让页面的 <title> 盖掉
  if (DATA_LABEL) win.on('page-title-updated', e => e.preventDefault());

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

/** 给人看的一句：谁占着（与 core/db/lock.ts 的 describeHolder 同口径；主进程不 import 库模块） */
function describeHolder(h: Parameters<DataLockedHandler>[0]['holder']): string {
  if (!h) return '未知进程';
  const who = h.kind === 'app' ? 'Reading app' : h.kind === 'mcp' ? '无头 MCP' : h.kind === 'eval' ? '评测脚本' : '其他进程';
  return `${who} v${h.version}，进程 ${h.appPid ?? h.pid}`;
}

/** Mac：把占着数据的那个 app 调到前台（按进程号找到它的 .app 再 open，不用辅助功能权限） */
function activateProcess(pid: number): Promise<void> {
  return new Promise(resolve => {
    if (process.platform !== 'darwin') return resolve();
    execFile('ps', ['-p', String(pid), '-o', 'comm='], (err, stdout) => {
      const bundle = err ? null : /^(.*?\.app)\//.exec(stdout.trim())?.[1];
      if (!bundle) return resolve();
      execFile('open', [bundle], () => resolve());
    });
  });
}

/**
 * 服务因数据目录被别的进程锁着起不来（db/lock.ts）：说清楚是谁占着，给「切到那个窗口」或「重试」，再给「退出」。
 * 不弹第二次：重试又撞上锁会再走到这里。
 */
const onDataLocked: DataLockedHandler = ({ dataDir, holder }) => {
  const isApp = holder?.kind === 'app';
  const canActivate = isApp && process.platform === 'darwin' && !!(holder.appPid ?? holder.pid);
  const buttons = canActivate ? ['切到那个窗口', '退出'] : ['重试', '退出'];
  const detail = [
    `占用者：${describeHolder(holder)}`,
    dataDir ? `数据目录：${dataDir}` : '',
    isApp
      ? '同一份数据同时只能由一个 Reading 窗口写入。开发版请用 pnpm dev:branch（默认用自己的快照数据）。'
      : '对方写完就会放开，稍等片刻点「重试」。',
  ].filter(Boolean).join('\n');
  void dialog
    .showMessageBox({
      type: 'warning',
      message: isApp ? '这份数据已经在另一个 Reading 窗口里打开了' : '这份数据正被别的程序写入',
      detail,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true,
    })
    .then(async ({ response }) => {
      if (buttons[response] === '重试') return retryService();
      if (buttons[response] === '切到那个窗口' && holder) await activateProcess(holder.appPid ?? holder.pid);
      app.quit();
    });
};

app.whenReady().then(() => {
  // 开发时跑的是 Electron 自带程序，程序坞默认是 Electron 的图标；换成深读的（打包后图标来自安装包）
  if (isDev && process.platform === 'darwin') app.dock?.setIcon(path.join(__dirname, '..', 'assets', 'icon.png'));
  // 诊断日志最先装：后面任何一步出错都能记下来
  installMainDiagnostics();
  Menu.setApplicationMenu(buildMenu());
  // 界面文件：打包后在 app 里的 renderer/（scripts/stage.mjs 拷进去），开发时是仓库根的 vite 产物 dist/。
  // 只放这一个目录，界面读不到主进程的 dist/*.cjs
  registerProtocolHandlers(app.isPackaged ? path.join(app.getAppPath(), 'renderer') : path.resolve(__dirname, '../../../dist'));
  registerIpc();
  // 知识库服务先起：窗口一加载就会来要端口
  startService(onDataLocked);
  registerUpdater();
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
  // 云端中转：开发版默认不连（和正在跑的正式版共用一个设备身份，两边会互相顶掉），WENJI_RELAY=1 才连；
  // pnpm sw 起的预览默认带 WENJI_RELAY=1（scripts/dev-view.sh）
  if (!isDev || process.env.WENJI_RELAY === '1') {
    void startRelay();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  // 启动脚本没了（终端关掉、被强杀）vite 也跟着没了，窗口留着只会是个连不上的孤儿，
  // 下次 pnpm sw 看 1420 空着又起一个，越开越多——启动脚本一没就跟着退
  if (devLauncherPid > 1) {
    setInterval(() => {
      try {
        process.kill(devLauncherPid, 0);
      } catch {
        console.log('[dev] 启动脚本已退出，窗口跟着退出');
        app.quit();
      }
    }, 2000).unref();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  stopWikiWatcher();
  shutdownRelay();
  shutdownAgent();
  shutdownYouTubeStream();
  stopService();
});
