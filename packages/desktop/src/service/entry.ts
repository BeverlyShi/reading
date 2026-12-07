/**
 * 知识库服务进程的入口（Electron utilityProcess，scripts/build.mjs 打成 dist/service.cjs）。
 *
 * 数据库连接、仓储、意图日志、各领域的处理函数都在这个进程里（组装见 @reading/core/service/node 的 runtime）；
 * 慢查询只占这个进程，不再卡主进程的窗口与 IPC。主进程只做撮合：每来一个客户端（界面窗口、主进程外壳），
 * 主进程建一对 MessagePort，一端连同客户端角色（origin）发到这里，另一端交给客户端，之后两边直连。
 *
 * 父进程消息：{ type: 'connect', origin } + ports[0]；{ type: 'keys', keys }（模型 Key，主进程读钥匙串交来，见 serviceHost.ts）。
 */
import type { Origin } from '@reading/core/api';
import path from 'node:path';
import { getAppDataDir } from '@reading/core/paths';
import { setHandedKeys } from '@reading/core/keychain';
import { DataDirLockedError, DiagLog, MigrationBackupError, startBlockedService, startKnowledgeService } from '@reading/core/service/node';
import { fromPortMain } from './portMain';

const ORIGINS: readonly Origin[] = ['ui', 'agent', 'mcp', 'relay', 'watcher', 'service'];

/** 统一诊断日志：服务是唯一写入方（目录由主进程按正式版 / 开发版给，见 diagMain.ts） */
const diag = new DiagLog({ dir: process.env.WENJI_DIAG_DIR || path.join(getAppDataDir(), 'logs') });
void diag.prune();

function errFields(e: unknown): { message: string; stack?: string } {
  return e instanceof Error ? { message: e.message, stack: e.stack } : { message: String(e) };
}

// 模型 Key 只用主进程交来的（父进程消息 { type: 'keys' }），本进程不读钥匙串：读了会在 app 之外再弹一次授权框
setHandedKeys({});

const parentPort = process.parentPort;
/** 数据目录被别的活进程锁着：告诉主进程（它弹窗问用户），以这个退出码退，主进程据此不再重启 */
export const EXIT_DATA_LOCKED = 3;
/** 要求主进程马上重启本服务（从备份恢复：换库文件在下次启动、开库之前做，见 core 的 service/node/restore.ts） */
export const EXIT_RESTART = 4;

const appPid = Number(process.env.WENJI_APP_PID) || undefined;
const appVersion = process.env.WENJI_APP_VERSION ?? '0.0.0';
const started = startKnowledgeService({
  appVersion,
  diag,
  // 等 5 秒：开发版重启窗口、服务崩了重拉时，上一个服务进程可能还在收尾放锁
  lock: { waitMs: 5_000, ...(appPid ? { appPid } : {}) },
  // 从备份恢复：关库（放锁、WAL 落盘）后以 EXIT_RESTART 退出，主进程立刻重拉
  requestRestart: () => {
    void started
      .then(s => s.close())
      .then(() => diag.flush())
      .finally(() => process.exit(EXIT_RESTART));
  },
});

/**
 * 接客户端的那个服务。迁移前备份失败（任务 A2）时换成停住的服务：不退出（退出会被主进程反复拉起、界面只看到
 * 一直在启动），界面的请求回备份失败的原因，也就不会绕过备份自己去迁库
 */
const service: Promise<Pick<Awaited<typeof started>, 'server' | 'close'>> = started.then(
  s => {
    console.log(`[service] 知识库服务就绪（${s.bus.instance}）`);
    parentPort.postMessage({ type: 'ready' });
    return s;
  },
  e => {
    if (e instanceof DataDirLockedError) {
      console.error(`[service] ${e.message}`);
      diag.writeSync({ src: 'service', kind: 'data-locked', holderKind: e.holder?.kind ?? null, holderVersion: e.holder?.version ?? null });
      parentPort.postMessage({ type: 'locked', dataDir: e.dataDir, holder: e.holder });
      // 等消息送出去再退
      setTimeout(() => process.exit(EXIT_DATA_LOCKED), 200);
      // 不接客户端：进程马上就退
      return new Promise<never>(() => {});
    }
    console.error('[service] 知识库服务起不来', e);
    diag.writeSync({ src: 'service', kind: 'error', phase: 'start', ...errFields(e) });
    if (e instanceof MigrationBackupError) return startBlockedService({ appVersion, reason: e.message });
    // 起不来：退出，由主进程按退避重启
    process.exit(1);
  },
);

parentPort.on('message', e => {
  const msg = e.data as { type?: string; origin?: string; keys?: Record<string, string> } | null;
  if (msg?.type === 'keys') {
    setHandedKeys(msg.keys ?? {});
    return;
  }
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

// 只旁听不改默认处理（未捕获异常照样让进程退出，主进程会按退避重启）
process.on('uncaughtExceptionMonitor', e => diag.writeSync({ src: 'service', kind: 'error', ...errFields(e) }));
process.on('unhandledRejection', e => {
  console.error('[service] unhandledRejection', e);
  void diag.write({ src: 'service', kind: 'unhandledrejection', ...errFields(e) });
});

/** 主进程要关时会 kill；收到 SIGTERM 先关库，WAL 落盘 */
process.on('SIGTERM', () => {
  void service
    .then(s => s.close())
    .then(() => diag.flush())
    .finally(() => process.exit(0));
});
