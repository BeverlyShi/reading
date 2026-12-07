/**
 * platform/browser.ts — 不在桌面壳里时的平台层（`pnpm dev` 纯浏览器预览、单元测试）。
 *
 * 没有主进程：命令、数据库、读写本地文件一律报错，业务侧照旧先用 isDesktop() 守卫不走到这里；
 * 外网请求退回浏览器自己的 fetch，弹窗退回浏览器原生的。
 */

import type { Platform } from './types';

function desktopOnly(what: string): Promise<never> {
  return Promise.reject(new Error(`${what} is only available in the desktop app`));
}

export const browserPlatform: Platform = {
  shell: 'browser',

  invoke: cmd => desktopOnly(`command ${cmd}`),
  listen: async () => () => {},
  localFileUrl: path => path,

  openDatabase: () => desktopOnly('database'),
  fetch: (input, init) => fetch(input, init),
  openUrl: async url => {
    window.open(url, '_blank', 'noopener');
  },

  readFile: () => desktopOnly('readFile'),
  writeTextFile: () => desktopOnly('writeTextFile'),
  appendAppDataFile: () => desktopOnly('appendAppDataFile'),

  pathForFile: () => '',
  openDialog: async () => null,
  saveDialog: async () => null,
  confirmDialog: async message => window.confirm(message),

  getAppVersion: async () => '',
  checkUpdate: async () => null,
  relaunch: async () => {
    window.location.reload();
  },

  // 浏览器自己会发 window.resize，调用方已在监听
  onWindowResized: async () => () => {},
};
