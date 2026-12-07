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
import type { LockHolder } from '@reading/core/db/node';
import { keychainProviders } from '@reading/core/gateway';
import { getApiKey } from '@reading/core/keychain';
import { createPortApiClient, type PortApiClient } from '@reading/core/service';
import { diagDir } from './diagDir';
import { fromPortMain } from './service/portMain';

/** 和 main.cjs 同在 dist/（开发时 dev.mjs 的 build --watch 也会打这一份） */
const ENTRY = path.join(__dirname, 'service.cjs');

let child: UtilityProcess | null = null;
let stopping = false;
let restarts = 0;
let restartTimer: ReturnType<typeof setTimeout> | null = null;

/** 与 service/entry.ts 的 EXIT_DATA_LOCKED 一致（不从那边 import：那是服务进程的入口，一 import 就会跑起来） */
const EXIT_DATA_LOCKED = 3;
/** 与 service/entry.ts 的 EXIT_RESTART 一致：服务要求重启（从备份恢复），马上拉起、不算崩溃 */
const EXIT_RESTART = 4;

/** 服务因数据目录被别的进程锁着起不来时的回调（main.ts 弹窗）；holder 为 null 是锁文件读不出来 */
export type DataLockedHandler = (info: { dataDir: string | null; holder: LockHolder | null }) => void;
let onDataLocked: DataLockedHandler | null = null;
let lockedInfo: { dataDir: string | null; holder: LockHolder | null } | null = null;

/** 等服务握手的上限：服务启动时先跑 schema 迁移，老库大版本升级可能要好几分钟 */
const CONNECT_TIMEOUT_MS = 10 * 60_000;
const shellClient = createPortApiClient({ origin: 'service', connectTimeoutMs: CONNECT_TIMEOUT_MS });

/** 主进程外壳连服务的客户端（origin = service） */
export function serviceClient(): PortApiClient {
  return shellClient;
}

/**
 * 外部工具调用方的连接（任务 14b）：本地 MCP（/mcp/call）与云端中转转来的主题工具交给服务执行，
 * 各用自己角色的连接，服务据此把写入记成 AI 改的、批次标上发起方。懒建，服务重启后换新端口。
 */
const toolClients = new Map<'mcp' | 'relay', PortApiClient>();

export function toolClient(origin: 'mcp' | 'relay'): PortApiClient {
  let c = toolClients.get(origin);
  if (!c) {
    c = createPortApiClient({ origin, connectTimeoutMs: CONNECT_TIMEOUT_MS });
    toolClients.set(origin, c);
    const port = pair(origin);
    if (port) c.attach(fromPortMain(port));
  }
  return c;
}

/** 建一对端口：一端连同角色发给服务，另一端返回给调用方 */
function pair(origin: Origin): Electron.MessagePortMain | null {
  if (!child) return null;
  const { port1, port2 } = new MessageChannelMain();
  child.postMessage({ type: 'connect', origin }, [port1]);
  return port2;
}

/**
 * 模型 Key 交给服务（模型网关在服务里跑）：服务进程不读钥匙串（换个进程读会再弹一次授权框），
 * 由主进程读好交过去。服务起来时交一次，设置里改了 Key 再交一次（refreshServiceKeys）。
 */
/** 模型之外服务也要用的 Key（任务 15）：百炼转写、硅基流动向量化与精排（含改名前的旧条目） */
const SERVICE_KEY_ACCOUNTS = ['dashscope', 'siliconflow', 'siliconflow-proxy'];

function modelKeys(): Record<string, string> {
  const keys: Record<string, string> = {};
  const accounts = [...keychainProviders().map(p => p.keychainAccount!), ...SERVICE_KEY_ACCOUNTS];
  for (const account of new Set(accounts)) {
    try {
      const key = getApiKey(account);
      if (key) keys[account] = key;
    } catch (e) {
      console.warn(`[service] 读 ${account} Key 失败`, e);
    }
  }
  return keys;
}

export function refreshServiceKeys(): void {
  child?.postMessage({ type: 'keys', keys: modelKeys() });
}

/** 要一直连着服务的别的子进程（助手）：服务每次起来都给它们发一个新端口 */
const consumers = new Set<{ origin: Origin; deliver(port: Electron.MessagePortMain): void }>();

/** 登记一个要连服务的子进程：现在就发一个端口（服务在跑的话），服务重启后再发；返回注销 */
export function subscribeServicePort(origin: Origin, deliver: (port: Electron.MessagePortMain) => void): () => void {
  const c = { origin, deliver };
  consumers.add(c);
  const port = pair(origin);
  if (port) deliver(port);
  return () => consumers.delete(c);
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
    env: { ...process.env, WENJI_APP_VERSION: app.getVersion(), WENJI_DIAG_DIR: diagDir(), WENJI_APP_PID: String(process.pid) },
  });
  child = proc;
  lockedInfo = null;
  proc.stdout?.on('data', d => process.stdout.write(String(d)));
  proc.stderr?.on('data', d => process.stderr.write(String(d)));
  proc.on('message', (msg: { type?: string; dataDir?: string; holder?: LockHolder | null }) => {
    if (msg?.type === 'ready') restarts = 0;
    if (msg?.type === 'locked') lockedInfo = { dataDir: msg.dataDir ?? null, holder: msg.holder ?? null };
  });
  proc.on('exit', code => {
    if (child === proc) child = null;
    if (stopping) return;
    // 数据目录被别的活进程拿着：重启也是一样，交给主进程问用户（切过去 / 重试 / 退出）
    if (code === EXIT_DATA_LOCKED || lockedInfo) {
      const info = lockedInfo ?? { dataDir: null, holder: null };
      console.error('[service] 数据目录被另一个进程占着，知识库服务不启动');
      onDataLocked?.(info);
      return;
    }
    if (code === EXIT_RESTART) {
      console.log('[service] 知识库服务要求重启（从备份恢复）');
      start();
      return;
    }
    console.error(`[service] 知识库服务退出（${code}），准备重启`);
    // 退避：0.5s、1s、2s… 最多 10s；起来跑稳（发了 ready）就清零
    const delay = Math.min(10_000, 500 * 2 ** restarts++);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!stopping) start();
    }, delay);
  });

  // Key 在任何连接之前交（同一条 parentPort 按序送达，服务处理第一个请求前一定已经拿到）
  refreshServiceKeys();
  const shellPort = pair('service');
  if (shellPort) shellClient.attach(fromPortMain(shellPort));
  for (const w of BrowserWindow.getAllWindows()) connectRenderer(w.webContents);
  for (const c of consumers) {
    const port = pair(c.origin);
    if (port) c.deliver(port);
  }
  for (const [origin, c] of toolClients) {
    const port = pair(origin);
    if (port) c.attach(fromPortMain(port));
  }
}

function start(): void {
  if (child || stopping) return;
  spawn();
}

/** app 就绪后调一次：起服务、接受窗口要端口。onLocked：数据目录被别的进程锁着时调（服务不会自己重启） */
export function startService(onLocked?: DataLockedHandler): void {
  onDataLocked = onLocked ?? null;
  ipcMain.on('wenji:service:connect', e => connectRenderer(e.sender));
  start();
}

/** 锁被放开后（用户点了重试）再起一次服务 */
export function retryService(): void {
  restarts = 0;
  start();
}

export function stopService(): void {
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  shellClient.close();
  for (const c of toolClients.values()) c.close();
  toolClients.clear();
  child?.kill();
  child = null;
}
