/**
 * platform/electron.ts — 平台层的 Electron 实现：全部经预加载脚本挂在 window.wenji 上的桥
 * （electron/preload.ts）调主进程。界面拿不到 Node。
 */

import type { ServiceBridge } from '@reading/core/service';
import type { AppUpdate, Platform, PlatformDatabase, PlatformEvent, Unlisten } from './types';

interface ProxyHead {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  url: string;
}

/** 预加载脚本暴露的桥（形状与 electron/preload.ts 保持一致） */
export interface WenjiBridge {
  platform: string;
  /** 知识库服务（契约 v1）的桥：端口在预加载脚本里，用 createBridgeApiClient 包成 ApiClient。老预加载没有 */
  api?: ServiceBridge;
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
  onEvent(name: string, handler: (payload: unknown) => void): () => void;
  db: {
    load(url: string): Promise<boolean>;
    execute(sql: string, params?: unknown[]): Promise<{ rowsAffected: number; lastInsertId?: number }>;
    select(sql: string, params?: unknown[]): Promise<unknown>;
  };
  http: {
    start(id: string, req: unknown): Promise<ProxyHead>;
    abort(id: string): void;
    onChunk(handler: (id: string, chunk: Uint8Array) => void): () => void;
    onEnd(handler: (id: string) => void): () => void;
    onError(handler: (id: string, message: string) => void): () => void;
  };
  openUrl(url: string): Promise<void>;
  pathForFile(file: File): string;
  dialog: {
    open(options: unknown): Promise<string | string[] | null>;
    save(options: unknown): Promise<string | null>;
    confirm(message: string, options?: unknown): Promise<boolean>;
  };
  fs: {
    readFile(path: string): Promise<Uint8Array>;
    writeTextFile(path: string, text: string): Promise<void>;
    appendAppData(rel: string, text: string): Promise<string>;
  };
  app: {
    version(): Promise<string>;
    relaunch(): Promise<void>;
    checkUpdate(): Promise<{ version: string; notes?: string; manualDownloadUrl?: string } | null>;
    downloadUpdate(): Promise<void>;
  };
}

declare global {
  interface Window {
    wenji?: WenjiBridge;
  }
}

/** 把主进程推来的响应头 + 正文块拼回一个标准 Response */
function createFetch(bridge: WenjiBridge): Platform['fetch'] {
  type Pending = { controller: ReadableStreamDefaultController<Uint8Array> | null; queue: Uint8Array[]; done: boolean; error: string | null };
  const pending = new Map<string, Pending>();
  let seq = 0;

  bridge.http.onChunk((id, chunk) => {
    const p = pending.get(id);
    if (!p) return;
    if (p.controller) p.controller.enqueue(chunk);
    else p.queue.push(chunk);
  });
  bridge.http.onEnd(id => {
    const p = pending.get(id);
    if (!p) return;
    p.done = true;
    if (p.controller) {
      p.controller.close();
      pending.delete(id);
    }
  });
  bridge.http.onError((id, message) => {
    const p = pending.get(id);
    if (!p) return;
    p.error = message;
    if (p.controller) {
      p.controller.error(new TypeError(message));
      pending.delete(id);
    }
  });

  return async (input, init) => {
    const request = new Request(input, init);
    const id = `${Date.now().toString(36)}-${++seq}`;
    const state: Pending = { controller: null, queue: [], done: false, error: null };
    pending.set(id, state);

    const body = request.method === 'GET' || request.method === 'HEAD' ? null : new Uint8Array(await request.arrayBuffer());
    const signal = init?.signal ?? request.signal;
    if (signal?.aborted) {
      pending.delete(id);
      throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    const onAbort = () => {
      bridge.http.abort(id);
      const p = pending.get(id);
      p?.controller?.error(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      pending.delete(id);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    let head: ProxyHead;
    try {
      head = await bridge.http.start(id, {
        url: request.url,
        method: request.method,
        headers: [...request.headers.entries()],
        body,
      });
    } catch (e) {
      pending.delete(id);
      signal?.removeEventListener('abort', onAbort);
      throw new TypeError(e instanceof Error ? e.message : String(e));
    }

    const nullBody = request.method === 'HEAD' || [101, 204, 205, 304].includes(head.status);
    let stream: ReadableStream<Uint8Array> | null = null;
    if (nullBody) {
      pending.delete(id);
    } else {
      stream = new ReadableStream<Uint8Array>({
        start(controller) {
          state.controller = controller;
          for (const chunk of state.queue) controller.enqueue(chunk);
          state.queue = [];
          if (state.error) {
            controller.error(new TypeError(state.error));
            pending.delete(id);
          } else if (state.done) {
            controller.close();
            pending.delete(id);
          }
        },
        cancel() {
          bridge.http.abort(id);
          pending.delete(id);
        },
      });
    }
    const response = new Response(stream, { status: head.status, statusText: head.statusText, headers: head.headers });
    Object.defineProperty(response, 'url', { value: head.url });
    return response;
  };
}

export function createElectronPlatform(bridge: WenjiBridge): Platform {
  const fetchImpl = createFetch(bridge);

  return {
    shell: 'electron',

    invoke: <T>(cmd: string, args?: Record<string, unknown>) => bridge.invoke(cmd, args) as Promise<T>,
    listen: async <T>(event: string, handler: (event: PlatformEvent<T>) => void): Promise<Unlisten> =>
      bridge.onEvent(event, payload => handler({ payload: payload as T })),
    // 与 Tauri 在 mac 上的地址格式一致：正文里存的老地址照样能显示
    convertFileSrc: path => `asset://localhost/${encodeURIComponent(path)}`,

    async openDatabase(url) {
      await bridge.db.load(url);
      const db: PlatformDatabase = {
        execute: (sql, params) => bridge.db.execute(sql, params),
        select: <T>(sql: string, params?: unknown[]) => bridge.db.select(sql, params) as Promise<T>,
        close: async () => true,
      };
      return db;
    },
    fetch: fetchImpl,
    openUrl: url => bridge.openUrl(url),

    readFile: path => bridge.fs.readFile(path),
    writeTextFile: (path, text) => bridge.fs.writeTextFile(path, text),
    appendAppDataFile: (rel, text) => bridge.fs.appendAppData(rel, text),

    pathForFile: file => bridge.pathForFile(file),
    openDialog: options => bridge.dialog.open(options),
    saveDialog: options => bridge.dialog.save(options),
    confirmDialog: (message, options) => bridge.dialog.confirm(message, options),

    getAppVersion: () => bridge.app.version(),
    // 主进程查清单（Mac 自己比版本、Windows 走 electron-updater）；下载进度经事件 update-progress 推回来，
    // 装在重启时（relaunch → 主进程先装下好的更新）
    async checkUpdate(): Promise<AppUpdate | null> {
      const info = await bridge.app.checkUpdate();
      if (!info) return null;
      return {
        version: info.version,
        body: info.notes,
        manualDownloadUrl: info.manualDownloadUrl,
        async downloadAndInstall(onProgress) {
          const off = bridge.onEvent('update-progress', payload => {
            const p = payload as { downloaded: number; total: number };
            onProgress(p.downloaded, p.total);
          });
          try {
            await bridge.app.downloadUpdate();
          } finally {
            off();
          }
        },
      };
    },
    relaunch: () => bridge.app.relaunch(),

    async onWindowResized(handler) {
      const listener = () => handler();
      window.addEventListener('resize', listener);
      return () => window.removeEventListener('resize', listener);
    },
  };
}
