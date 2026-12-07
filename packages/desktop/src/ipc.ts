/**
 * electron/ipc.ts — 界面能调的主进程接口（预加载脚本只暴露这些通道）。
 *
 * 命名：wenji:<类>:<动作>。界面拿不到 Node，所有系统能力都从这里过一道。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell, type OpenDialogOptions } from 'electron';
import { getAppDataDir } from '@reading/core/paths';
import { tr } from '@reading/core/uiLang';
import { runCommand } from './commands';
import { dbExecute, dbSelect, openDb } from './db';
import { sqlShape, timed } from './diagMain';
import { installDownloadedUpdate } from './updater';

interface DialogFilter {
  name: string;
  extensions: string[];
}

/** 界面能读的文件类型：导入的书、音视频、OPML。订阅文章里混进来的脚本即使拿到调用权，也读不到 ~/.ssh 这类文件 */
const READABLE_EXT = new Set([
  '.epub', '.pdf', '.txt', '.md', '.markdown', '.opml', '.xml', '.html', '.htm',
  '.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac', '.mp4', '.m4v', '.mov', '.webm', '.mkv',
]);

/** 本次运行里用户在保存框里选过的路径，只有这些能写 */
const savePaths = new Set<string>();

function win(event: Electron.IpcMainInvokeEvent): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(event.sender) ?? undefined;
}

/** 主进程推事件给所有窗口（原 Tauri 的 app.emit） */
export function emit(name: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.webContents.isDestroyed()) w.webContents.send('wenji:event', name, payload);
  }
}

export function registerIpc(): void {
  // ── 命令 ──
  ipcMain.handle('wenji:cmd', (_e, cmd: string, args?: Record<string, unknown>) => timed('cmd', cmd, () => runCommand(cmd, args ?? {})));

  // ── 数据库 ──
  ipcMain.handle('wenji:db:load', (_e, url: string) => {
    if (url !== 'sqlite:reading-sby.db') throw new Error(`未知数据库：${url}`);
    openDb();
    return true;
  });
  // 慢于阈值的记进诊断日志（只记「动词 + 表名」）；耗时含排队，正是界面等的时间
  ipcMain.handle('wenji:db:execute', (_e, sql: string, params?: unknown[]) => timed('db', sqlShape(sql), () => dbExecute(sql, params)));
  ipcMain.handle('wenji:db:select', (_e, sql: string, params?: unknown[]) => timed('db', sqlShape(sql), () => dbSelect(sql, params)));

  // ── 打开链接 ──
  ipcMain.handle('wenji:shell:openUrl', (_e, url: string) => {
    const protocol = new URL(url).protocol;
    if (!['http:', 'https:', 'mailto:'].includes(protocol)) throw new Error(`不支持的链接：${url}`);
    return shell.openExternal(url);
  });

  // ── 弹窗 ──
  ipcMain.handle(
    'wenji:dialog:open',
    async (
      e,
      o: { multiple?: boolean; directory?: boolean; allowDirectories?: boolean; filters?: DialogFilter[]; title?: string; defaultPath?: string },
    ) => {
      // allowDirectories：文件与文件夹同时可选（只有 mac 的对话框支持，其他平台退回只选文件）
      const properties: OpenDialogOptions['properties'] = o.allowDirectories
        ? process.platform === 'darwin' ? ['openFile', 'openDirectory', 'createDirectory'] : ['openFile']
        : [o.directory ? 'openDirectory' : 'openFile', 'createDirectory'];
      if (o.multiple) properties.push('multiSelections');
      const opts: OpenDialogOptions = { properties, filters: o.filters, title: o.title, defaultPath: o.defaultPath };
      const w = win(e);
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
      if (r.canceled || r.filePaths.length === 0) return null;
      return o.multiple ? r.filePaths : r.filePaths[0];
    },
  );
  ipcMain.handle('wenji:dialog:save', async (e, o: { filters?: DialogFilter[]; title?: string; defaultPath?: string }) => {
    const w = win(e);
    const opts = { filters: o.filters, title: o.title, defaultPath: o.defaultPath };
    const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return null;
    savePaths.add(path.resolve(r.filePath));
    return r.filePath;
  });
  ipcMain.handle(
    'wenji:dialog:confirm',
    async (e, message: string, o: { title?: string; okLabel?: string; cancelLabel?: string } = {}) => {
      const w = win(e);
      const opts = {
        type: 'question' as const,
        message,
        title: o.title,
        buttons: [o.okLabel ?? tr('确定', 'OK'), o.cancelLabel ?? tr('取消', 'Cancel')],
        defaultId: 0,
        cancelId: 1,
      };
      const r = w ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts);
      return r.response === 0;
    },
  );

  // ── 文件 ──
  ipcMain.handle('wenji:fs:readFile', async (_e, p: string) => {
    if (!path.isAbsolute(p) || !READABLE_EXT.has(path.extname(p).toLowerCase())) {
      throw new Error(tr(`不能读取这个文件：${p}`, `Can't read this file: ${p}`));
    }
    return new Uint8Array(await fs.readFile(p));
  });
  ipcMain.handle('wenji:fs:writeTextFile', async (_e, p: string, text: string) => {
    if (!savePaths.has(path.resolve(p))) throw new Error(tr(`不能写入这个文件：${p}`, `Can't write this file: ${p}`));
    await fs.writeFile(p, text, 'utf8');
  });
  ipcMain.handle('wenji:fs:appendAppData', async (_e, rel: string, text: string) => {
    const root = getAppDataDir();
    const target = path.resolve(root, rel);
    const relCheck = path.relative(root, target);
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) throw new Error(`路径越界：${rel}`);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.appendFile(target, text, 'utf8');
    return target;
  });

  // ── app ──
  ipcMain.handle('wenji:app:version', () => app.getVersion());
  // 有下好的更新：装上并由安装流程重开新版；没有就普通重启
  ipcMain.handle('wenji:app:relaunch', async () => {
    if (await installDownloadedUpdate()) return;
    app.relaunch();
    app.exit(0);
  });
}
