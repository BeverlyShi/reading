/**
 * serviceHost.ts — 知识库服务进程在主进程这一端：起服务（utilityProcess）、崩了按退避重启、给客户端撮合端口。
 *
 * 主进程不再碰数据库：界面经预加载脚本拿到的端口直连服务（主进程不转发每条消息）；
 * 主进程里还没搬进服务的后台活（转写、照片导入、中转读语言）用 serviceClient() 这条 origin = service 的连接。
 *
 * 服务重启后：主进程自己的连接换新端口；每个窗口也推一个新端口，预加载脚本换上后重新握手，
 * 服务实例号变了，界面收到 resync(all) 整体重拉。
 */
import path from 'node:path';
import { app, BrowserWindow, ipcMain, MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import type { Origin } from '@reading/core/api';
import { createPortApiClient, type PortApiClient } from '@reading/core/service';
import { diagDir } from './diagDir';
import { fromPortMain } from './service/portMain';

/** 和 main.cjs 同在 dist/（开发时 dev.mjs 的 build --watch 也会打这一份） */
const ENTRY = path.join(__dirname, 'service.cjs');

let child: UtilityProcess | null = null;
let stopping = false;
let restarts = 0;
let restartTimer: ReturnType<typeof setTimeout> | null = null;

/** 等服务握手的上限：服务启动时先跑 schema 迁移，老库大版本升级可能要好几分钟 */
const CONNECT_TIMEOUT_MS = 10 * 60_000;
const shellClient = createPortApiClient({ origin: 'service', connectTimeoutMs: CONNECT_TIMEOUT_MS });

/** 主进程外壳连服务的客户端（origin = service） */
export function serviceClient(): PortApiClient {
  return shellClient;
}

/** 建一对端口：一端连同角色发给服务，另一端返回给调用方 */
function pair(origin: Origin): Electron.MessagePortMain | null {
  if (!child) return null;
  const { port1, port2 } = new MessageChannelMain();
  child.postMessage({ type: 'connect', origin }, [port1]);
  return port2;
}

/** 给一个窗口推服务端口（窗口刚加载、刷新、服务重启时） */
export function connectRenderer(contents: WebContents): void {
  if (contents.isDestroyed()) return;
  const port = pair('ui');
  if (!port) return; // 服务正在重启：起来后会给所有窗口推
  contents.postMessage('wenji:service-port', null, [port]);
}

function spawn(): void {
  const proc = utilityProcess.fork(ENTRY, [], {
    serviceName: 'wenji-knowledge',
    stdio: 'pipe',
    env: { ...process.env, WENJI_APP_VERSION: app.getVersion(), WENJI_DIAG_DIR: diagDir() },
  });
  child = proc;
  proc.stdout?.on('data', d => process.stdout.write(String(d)));
  proc.stderr?.on('data', d => process.stderr.write(String(d)));
  proc.on('message', (msg: { type?: string }) => {
    if (msg?.type === 'ready') restarts = 0;
  });
  proc.on('exit', code => {
    if (child === proc) child = null;
    if (stopping) return;
    console.error(`[service] 知识库服务退出（${code}），准备重启`);
    // 退避：0.5s、1s、2s… 最多 10s；起来跑稳（发了 ready）就清零
    const delay = Math.min(10_000, 500 * 2 ** restarts++);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!stopping) start();
    }, delay);
  });

  const shellPort = pair('service');
  if (shellPort) shellClient.attach(fromPortMain(shellPort));
  for (const w of BrowserWindow.getAllWindows()) connectRenderer(w.webContents);
}

function start(): void {
  if (child || stopping) return;
  spawn();
}

/** app 就绪后调一次：起服务、接受窗口要端口 */
export function startService(): void {
  ipcMain.on('wenji:service:connect', e => connectRenderer(e.sender));
  start();
}

export function stopService(): void {
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  shellClient.close();
  child?.kill();
  child = null;
}
