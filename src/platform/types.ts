/**
 * platform/types.ts — 界面能用的全部系统能力（平台层的接口）。
 *
 * 界面代码只认这里的形状，不直接碰 Electron。实现两份：electron.ts（桌面壳）与
 * browser.ts（浏览器预览 / 测试），index.ts 按运行环境挑一份。换壳只动实现，不动业务。
 *
 * 形状沿用换壳前 Tauri 的 API（命令名和参数原样保留），Electron 主进程按同名命令接住。
 */

import type { SqlExecutor } from '@reading/core/db';

/** 事件回调收到的包：沿用 Tauri 的 { payload } 形状 */
export interface PlatformEvent<T> {
  payload: T;
}

export type Unlisten = () => void;

/** 前端用的数据库连接：core 的 SqlExecutor + close */
export interface PlatformDatabase extends SqlExecutor {
  close(): Promise<unknown>;
}

export interface DialogFilter {
  name: string;
  extensions: string[];
}

export interface OpenDialogOptions {
  multiple?: boolean;
  directory?: boolean;
  /** 文件与文件夹同时可选（mac）；其他平台退回只选文件 */
  allowDirectories?: boolean;
  filters?: DialogFilter[];
  title?: string;
  defaultPath?: string;
}

export interface SaveDialogOptions {
  filters?: DialogFilter[];
  title?: string;
  defaultPath?: string;
}

export interface ConfirmDialogOptions {
  title?: string;
  okLabel?: string;
  cancelLabel?: string;
}

/** 一个可安装的新版本（壳无关） */
export interface AppUpdate {
  version: string;
  body?: string;
  /** 有值 = 这台机器上不能自动装（如 Mac 上 app 所在目录不可写），界面改给「去下载」，打开这个地址 */
  manualDownloadUrl?: string;
  /** total 在服务端没给大小时为 0 */
  downloadAndInstall(onProgress: (downloaded: number, total: number) => void): Promise<void>;
}

export interface Platform {
  /** 壳的名字：'electron' | 'browser'（浏览器预览 / 测试） */
  readonly shell: 'electron' | 'browser';

  /** 调主进程命令（命令名、参数沿用换壳前的 Rust 命令） */
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  /** 订阅主进程推来的事件 */
  listen<T = unknown>(event: string, handler: (event: PlatformEvent<T>) => void): Promise<Unlisten>;
  /** 本地文件 → 界面里能用的地址（img / video 的 src），口径见 @reading/core/localFileUrl */
  localFileUrl(path: string): string;

  /** 打开 app 数据库（url 形如 sqlite:reading-sby.db） */
  openDatabase(url: string): Promise<PlatformDatabase>;
  /** 走主进程的外网请求（绕过 CORS） */
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  /** 用系统浏览器打开链接 */
  openUrl(url: string): Promise<void>;

  readFile(path: string): Promise<Uint8Array>;
  writeTextFile(path: string, text: string): Promise<void>;
  /** 往 app 数据目录下的相对路径追加文本（目录不存在就建），返回绝对路径 */
  appendAppDataFile(relPath: string, text: string): Promise<string>;

  /** 拖进来的 File → 本地绝对路径；拿不到（浏览器）为空串 */
  pathForFile(file: File): string;
  openDialog(options: OpenDialogOptions): Promise<string | string[] | null>;
  saveDialog(options: SaveDialogOptions): Promise<string | null>;
  confirmDialog(message: string, options?: ConfirmDialogOptions): Promise<boolean>;

  getAppVersion(): Promise<string>;
  checkUpdate(): Promise<AppUpdate | null>;
  relaunch(): Promise<void>;

  /** 窗口尺寸变化（mac 的 WKWebView 不发 window.resize） */
  onWindowResized(handler: () => void): Promise<Unlisten>;
}
