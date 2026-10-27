/**
 * platform — 界面调系统能力的唯一入口。
 *
 * 业务代码一律 `import { invoke, openUrl, ... } from '@/platform'`，不直接引 Electron
 * （守门测试 platformBoundary.test.ts 拦着）。实现按运行环境挑：Electron 壳的预加载脚本在
 * window 上挂了 wenji 桥就用 Electron 那份，否则用浏览器那份（浏览器预览、测试；命令和数据库
 * 调用会失败，业务侧照旧先用 isTauri() 守卫）。
 */

import { browserPlatform } from './browser';
import { createElectronPlatform } from './electron';
import type {
  AppUpdate,
  ConfirmDialogOptions,
  OpenDialogOptions,
  Platform,
  PlatformDatabase,
  PlatformEvent,
  SaveDialogOptions,
  Unlisten,
} from './types';

export type {
  AppUpdate,
  ConfirmDialogOptions,
  DialogFilter,
  OpenDialogOptions,
  Platform,
  PlatformDatabase,
  PlatformEvent,
  SaveDialogOptions,
  Unlisten,
} from './types';

let override: Platform | null = null;
let electron: Platform | null = null;

// Electron 壳：给根元素打标记，拖窗区域的样式（App.css 的 .shell-electron）靠它生效；
// Windows 上右上角是系统画的窗口按钮，顶栏要给它让位（.shell-win）
if (typeof window !== 'undefined' && window.wenji) {
  document.documentElement.classList.add('shell-electron');
  if (window.wenji.platform === 'win32') document.documentElement.classList.add('shell-win');
}

/** 测试塞一份假的平台；传 null 恢复按环境挑选 */
export function setPlatform(p: Platform | null): void {
  override = p;
}

export function currentPlatform(): Platform {
  if (override) return override;
  if (typeof window !== 'undefined' && window.wenji) {
    electron ??= createElectronPlatform(window.wenji);
    return electron;
  }
  return browserPlatform;
}

export function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return currentPlatform().invoke<T>(cmd, args);
}

export function listen<T = unknown>(event: string, handler: (event: PlatformEvent<T>) => void): Promise<Unlisten> {
  return currentPlatform().listen<T>(event, handler);
}

export function convertFileSrc(path: string): string {
  return currentPlatform().convertFileSrc(path);
}

export function openDatabase(url: string): Promise<PlatformDatabase> {
  return currentPlatform().openDatabase(url);
}

export function platformFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return currentPlatform().fetch(input, init);
}

export function openUrl(url: string): Promise<void> {
  return currentPlatform().openUrl(url);
}

export function readFile(path: string): Promise<Uint8Array> {
  return currentPlatform().readFile(path);
}

export function writeTextFile(path: string, text: string): Promise<void> {
  return currentPlatform().writeTextFile(path, text);
}

export function appendAppDataFile(relPath: string, text: string): Promise<string> {
  return currentPlatform().appendAppDataFile(relPath, text);
}

export function pathForFile(file: File): string {
  return currentPlatform().pathForFile(file);
}

export function openDialog(options: OpenDialogOptions): Promise<string | string[] | null> {
  return currentPlatform().openDialog(options);
}

export function saveDialog(options: SaveDialogOptions): Promise<string | null> {
  return currentPlatform().saveDialog(options);
}

export function confirmDialog(message: string, options?: ConfirmDialogOptions): Promise<boolean> {
  return currentPlatform().confirmDialog(message, options);
}

export function getAppVersion(): Promise<string> {
  return currentPlatform().getAppVersion();
}

export function checkUpdate(): Promise<AppUpdate | null> {
  return currentPlatform().checkUpdate();
}

export function relaunch(): Promise<void> {
  return currentPlatform().relaunch();
}

export function onWindowResized(handler: () => void): Promise<Unlisten> {
  return currentPlatform().onWindowResized(handler);
}
