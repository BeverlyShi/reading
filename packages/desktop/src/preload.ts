/**
 * electron/preload.ts — 预加载脚本：只向界面开放 wenji 这一个桥，里面是一组白名单接口。
 *
 * 界面拿不到 Node 和 ipcRenderer 本身，只能调这里列出来的方法（src/platform/electron.ts 用它）。
 */

import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';

type Handler = (...args: unknown[]) => void;

function on(channel: string, handler: Handler): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]) => handler(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const bridge = {
  platform: process.platform,

  invoke: (cmd: string, args?: Record<string, unknown>) => ipcRenderer.invoke('wenji:cmd', cmd, args),
  /** 订阅主进程事件，返回取消订阅 */
  onEvent: (name: string, handler: (payload: unknown) => void) =>
    on('wenji:event', (eventName, payload) => {
      if (eventName === name) handler(payload);
    }),

  db: {
    load: (url: string) => ipcRenderer.invoke('wenji:db:load', url),
    execute: (sql: string, params?: unknown[]) => ipcRenderer.invoke('wenji:db:execute', sql, params),
    select: (sql: string, params?: unknown[]) => ipcRenderer.invoke('wenji:db:select', sql, params),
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
