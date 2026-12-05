/**
 * 知识库服务进程的入口（Electron utilityProcess，scripts/build.mjs 打成 dist/service.cjs）。
 *
 * 数据库连接、仓储、意图日志、各领域的处理函数都在这个进程里（组装见 @reading/core/service/node 的 runtime）；
 * 慢查询只占这个进程，不再卡主进程的窗口与 IPC。主进程只做撮合：每来一个客户端（界面窗口、主进程外壳），
 * 主进程建一对 MessagePort，一端连同客户端角色（origin）发到这里，另一端交给客户端，之后两边直连。
 *
 * 父进程消息：{ type: 'connect', origin } + ports[0]。
 */
import type { Origin } from '@reading/core/api';
import { startKnowledgeService, type DiagLogger } from '@reading/core/service/node';
import { fromPortMain } from './portMain';

const ORIGINS: readonly Origin[] = ['ui', 'agent', 'mcp', 'relay', 'watcher', 'service'];

// 诊断：只记操作名、耗时、错误码；stdout / stderr 由主进程加 [service] 前缀转出去
const log: DiagLogger = (level, event, data) => {
  const line = `[service] ${event}${data ? ` ${JSON.stringify(data)}` : ''}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
};

const parentPort = process.parentPort;
const service = startKnowledgeService({
  appVersion: process.env.WENJI_APP_VERSION ?? '0.0.0',
  log,
});

service.then(
  () => parentPort.postMessage({ type: 'ready' }),
  e => {
    log('error', 'service-start-failed', { error: e instanceof Error ? e.message : String(e) });
    // 起不来：退出，由主进程按退避重启
    process.exit(1);
  },
);

parentPort.on('message', e => {
  const msg = e.data as { type?: string; origin?: string } | null;
  if (msg?.type !== 'connect') return;
  const port = e.ports[0];
  if (!port) return;
  const origin = ORIGINS.includes(msg.origin as Origin) ? (msg.origin as Origin) : null;
  if (!origin) {
    port.close();
    return;
  }
  // 服务还在启动时端口先攒着消息（端口 start 之前不派发），起来再接
  void service.then(s => s.server.connect(fromPortMain(port), origin), () => port.close());
});

process.on('uncaughtException', e => log('error', 'uncaught', { error: e.message, stack: e.stack?.split('\n').slice(0, 5).join(' | ') }));
process.on('unhandledRejection', e => log('error', 'unhandled-rejection', { error: e instanceof Error ? e.message : String(e) }));

/** 主进程要关时会 kill；收到 SIGTERM 先关库，WAL 落盘 */
process.on('SIGTERM', () => {
  void service.then(s => s.close()).finally(() => process.exit(0));
});
