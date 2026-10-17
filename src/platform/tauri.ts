/**
 * platform/tauri.ts — 平台层的 Tauri 实现。整个界面只有这个文件引 @tauri-apps。
 *
 * 插件按需动态加载（文件、弹窗、更新这些不常用的不进首屏包）；核心、事件、sql、http、
 * opener 原来就是静态引入，照旧。
 */

import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { openUrl } from '@tauri-apps/plugin-opener';
import Database from '@tauri-apps/plugin-sql';
import type { AppUpdate, Platform } from './types';

export const tauriPlatform: Platform = {
  shell: 'tauri',

  invoke: (cmd, args) => invoke(cmd, args),
  listen: (event, handler) => listen(event, handler),
  convertFileSrc: path => convertFileSrc(path),

  openDatabase: url => Database.load(url),
  fetch: (input, init) => tauriFetch(input, init),
  openUrl: url => openUrl(url),

  async readFile(path) {
    const { readFile } = await import('@tauri-apps/plugin-fs');
    return readFile(path);
  },
  async writeTextFile(path, text) {
    const { writeTextFile } = await import('@tauri-apps/plugin-fs');
    await writeTextFile(path, text);
  },
  async appendAppDataFile(relPath, text) {
    const { mkdir, writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    const { appDataDir, join } = await import('@tauri-apps/api/path');
    const dir = relPath.split('/').slice(0, -1).join('/');
    if (dir) {
      try {
        await mkdir(dir, { baseDir: BaseDirectory.AppData, recursive: true });
      } catch {
        // 目录已存在
      }
    }
    await writeTextFile(relPath, text, { baseDir: BaseDirectory.AppData, append: true, create: true });
    return join(await appDataDir(), relPath);
  },

  async openDialog(options) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    return open(options);
  },
  async saveDialog(options) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    return save(options);
  },
  async confirmDialog(message, options) {
    const { confirm } = await import('@tauri-apps/plugin-dialog');
    return confirm(message, options);
  },

  async getAppVersion() {
    const { getVersion } = await import('@tauri-apps/api/app');
    return getVersion();
  },
  async checkUpdate() {
    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check();
    if (!update) return null;
    const wrapped: AppUpdate = {
      version: update.version,
      body: update.body,
      async downloadAndInstall(onProgress) {
        let downloaded = 0;
        let total = 0;
        await update.downloadAndInstall(event => {
          switch (event.event) {
            case 'Started':
              total = event.data.contentLength ?? 0;
              onProgress(downloaded, total);
              break;
            case 'Progress':
              downloaded += event.data.chunkLength;
              onProgress(downloaded, total);
              break;
            case 'Finished':
              onProgress(total || downloaded, total || downloaded);
              break;
          }
        });
      },
    };
    return wrapped;
  },
  async relaunch() {
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  },

  async onWindowResized(handler) {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    return getCurrentWindow().onResized(() => handler());
  },
};
