/**
 * electron/preload.ts — 预加载脚本：只向界面开放 wenji 这一个桥，里面是一组白名单接口。
 *
 * 界面拿不到 Node 和 ipcRenderer 本身，只能调这里列出来的方法（src/platform/electron.ts 用它）。
 */

import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { ChangeMessage } from '@reading/core/api';
import {
  createPortApiClient,
  fromMessagePort,
  isServiceCommand,
  toEnvelope,
  type ServiceBridge,
  type UiHandlers,
} from '@reading/core/service/client';

type Handler = (...args: unknown[]) => void;

function on(channel: string, handler: Handler): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]) => handler(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// ── 知识库服务：端口留在预加载脚本（隔离世界）里，界面只拿到下面几个函数 ──
// 主进程只在这里撮合一次（窗口加载 / 刷新 / 服务重启时推一个新端口），之后每条消息都直连服务进程。
/** 等服务握手的上限：服务启动时先跑 schema 迁移，老库大版本升级可能要好几分钟，宁可等也别报错 */
const CONNECT_TIMEOUT_MS = 10 * 60_000;
const service = createPortApiClient({ origin: 'ui', connectTimeoutMs: CONNECT_TIMEOUT_MS });
ipcRenderer.on('wenji:service-port', e => {
  const port = e.ports[0];
  if (port) service.attach(fromMessagePort(port));
});
ipcRenderer.send('wenji:service:connect');

/** 老通道（裸 SQL、搬进服务的原 Tauri 命令）：错误只给 message，和以前经 ipcRenderer.invoke 时一样按文字处理 */
function legacy(op: string, args: unknown): Promise<unknown> {
  return service.request(op, args).catch(e => {
    throw new Error(e instanceof Error ? e.message : String(e));
  });
}

/**
 * 界面经 invoke 调的服务内部操作（契约之外，任务 B6 设置页用）：备份列表与恢复、数据体检、按天的模型用量。
 * 名字沿用 invoke 的蛇形写法，直接发给服务，不经主进程
 */
const SERVICE_INTERNAL: Record<string, string> = {
  backup_list: 'x.backup.list',
  backup_restore: 'x.backup.restore',
  doctor_report: 'x.doctor.report',
  model_usage_by_day: 'x.models.usageByDay',
};

const cancels = new Map<number, AbortController>();
const api: ServiceBridge & { serveUi(handlers: UiHandlers): void } = {
  call(op, args, callId, onChunk) {
    const ctrl = new AbortController();
    cancels.set(callId, ctrl);
    // 流式操作的片经界面传来的回调送回（函数过 contextBridge 是代理，调用会跨回界面世界）
    const opts = typeof onChunk === 'function' ? { signal: ctrl.signal, onChunk } : { signal: ctrl.signal };
    return toEnvelope(service.request(op, args, opts)).finally(() => cancels.delete(callId));
  },
  cancel: callId => cancels.get(callId)?.abort(),
  onChange: (handler: (msg: ChangeMessage) => void) => service.onChange(handler),
  /** 服务反向问界面的事（ui.appContext）；处理函数在界面里 */
  serveUi: handlers => service.serveUi(handlers),
};

const bridge = {
  platform: process.platform,

  /** 契约 v1 的 ApiClient 底座：界面用 @reading/core/service 的 createBridgeApiClient(window.wenji.api) 包一层 */
  api,

  invoke: (cmd: string, args?: Record<string, unknown>) =>
    isServiceCommand(cmd)
      ? legacy('x.cmd', { cmd, args: args ?? {} })
      : // 界面的诊断记录直接交给服务写（统一诊断日志），不经主进程
        cmd === 'diag_log'
        ? legacy('x.diag.write', { records: args?.records ?? [] })
        : Object.hasOwn(SERVICE_INTERNAL, cmd)
          ? legacy(SERVICE_INTERNAL[cmd], args ?? {})
          : ipcRenderer.invoke('wenji:cmd', cmd, args),
  /** 订阅主进程事件，返回取消订阅 */
  onEvent: (name: string, handler: (payload: unknown) => void) =>
    on('wenji:event', (eventName, payload) => {
      if (eventName === name) handler(payload);
    }),

  /** 过渡期的裸 SQL（任务 16 删）：直接发给知识库服务，不经主进程 */
  db: {
    load: (url: string) => legacy('x.sql.load', { url }),
    execute: (sql: string, params?: unknown[]) => legacy('x.sql.execute', { sql, params: params ?? [] }),
    select: (sql: string, params?: unknown[]) => legacy('x.sql.select', { sql, params: params ?? [] }),
  },

  http: {
    start: (id: string, req: unknown) => ipcRenderer.invoke('wenji:http:start', id, req),
    abort: (id: string) => ipcRenderer.send('wenji:http:abort', id),
    onChunk: (handler: (id: string, chunk: Uint8Array) => void) => on('wenji:http:chunk', handler as Handler),
    onEnd: (handler: (id: string) => void) => on('wenji:http:end', handler as Handler),
    onError: (handler: (id: string, message: string) => void) => on('wenji:http:error', handler as Handler),
  },

  openUrl: (url: string) => ipcRenderer.invoke('wenji:shell:openUrl', url),

  /** 拖进来的文件在本机的路径（粘贴的、网页里拖来的没有路径，返回空串） */
  pathForFile: (file: File) => webUtils.getPathForFile(file),

  dialog: {
    open: (options: unknown) => ipcRenderer.invoke('wenji:dialog:open', options),
    save: (options: unknown) => ipcRenderer.invoke('wenji:dialog:save', options),
    confirm: (message: string, options?: unknown) => ipcRenderer.invoke('wenji:dialog:confirm', message, options),
  },

  fs: {
    readFile: (path: string) => ipcRenderer.invoke('wenji:fs:readFile', path),
    writeTextFile: (path: string, text: string) => ipcRenderer.invoke('wenji:fs:writeTextFile', path, text),
    appendAppData: (rel: string, text: string) => ipcRenderer.invoke('wenji:fs:appendAppData', rel, text),
  },

  app: {
    version: () => ipcRenderer.invoke('wenji:app:version'),
    relaunch: () => ipcRenderer.invoke('wenji:app:relaunch'),
    /** 查更新（开发版恒为 null）；下载进度走事件 update-progress */
    checkUpdate: () => ipcRenderer.invoke('wenji:update:check'),
    downloadUpdate: () => ipcRenderer.invoke('wenji:update:download'),
  },
};

export type WenjiBridge = typeof bridge;

contextBridge.exposeInMainWorld('wenji', bridge);
