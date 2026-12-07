/**
 * diagMain.ts — 诊断日志在 Electron 主进程这边的接线。
 *
 *  - 日志目录：正式版 <数据目录>/logs，开发版 <数据目录>/dev-logs/diag（两边数据目录相同，分开免得混）
 *  - 主进程未捕获异常 / 未处理的 Promise 拒绝、界面或子进程崩溃、窗口无响应 → 记一条
 *  - 慢命令：wenji:cmd 与数据库请求超过阈值记命令名和耗时（ipc.ts 调 timed）
 *  - 命令 diag_log：界面批量送来的记录（错误、长任务）；diag_export：存成一个文件给开发者
 *
 * 写入、滚动、导出本身在 diagLog.ts（不依赖 Electron）。
 */

import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { getAppDataDir } from '@reading/core/paths';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { DiagLog, type DiagRecord } from './diagLog';

/** 命令超过这个毫秒数记慢命令；数据库是单队列，慢一条卡全部，阈值更低 */
export const SLOW_COMMAND_MS = 1000;
export const SLOW_DB_MS = 200;
/** 界面一次最多送多少条（防止异常情况下刷爆） */
const MAX_BATCH = 200;

let log: DiagLog | null = null;

export function diagLog(): DiagLog {
  if (!log) {
    const isDev = !app.isPackaged;
    log = new DiagLog({ dir: path.join(getAppDataDir(), ...(isDev ? ['dev-logs', 'diag'] : ['logs'])) });
  }
  return log;
}

export function diag(record: DiagRecord): void {
  void diagLog().write({ src: 'main', ...record });
}

/** SQL 只留「动词 + 表名」，不记参数和字面值 */
export function sqlShape(sql: string): string {
  const s = sql.trim().replace(/\s+/g, ' ');
  const verb = /^(\w+)/.exec(s)?.[1]?.toUpperCase() ?? '?';
  const table = /\b(?:FROM|INTO|UPDATE|TABLE)\s+["`]?([\w.]+)/i.exec(s)?.[1] ?? '';
  return table ? `${verb} ${table}` : verb;
}

/**
 * 给一个异步调用计时，超过阈值记 slow-command。只记名字和耗时；出错时也记耗时（错误本身调用方会处理）。
 */
export async function timed<T>(kind: 'cmd' | 'db', name: string, fn: () => T | Promise<T>): Promise<T> {
  const t0 = performance.now();
  let ok = true;
  try {
    return await fn();
  } catch (e) {
    ok = false;
    throw e;
  } finally {
    const ms = performance.now() - t0;
    if (ms >= (kind === 'db' ? SLOW_DB_MS : SLOW_COMMAND_MS)) {
      diag({ kind: 'slow-command', via: kind, name, ms: Math.round(ms), ok });
    }
  }
}

function errFields(e: unknown): { message: string; stack?: string } {
  if (e instanceof Error) return { message: e.message, stack: e.stack };
  return { message: String(e) };
}

let installed = false;

/** 在 app ready 之后调一次 */
export function installMainDiagnostics(): void {
  if (installed) return;
  installed = true;
  const l = diagLog();
  void l.prune();
  diag({ kind: 'session-start', version: app.getVersion(), packaged: app.isPackaged, platform: process.platform, arch: process.arch });

  // uncaughtExceptionMonitor 只旁听，不改变 Electron 默认的崩溃处理
  process.on('uncaughtExceptionMonitor', e => l.writeSync({ src: 'main', kind: 'error', ...errFields(e) }));
  // 加了监听会盖掉默认打印，自己再打一遍
  process.on('unhandledRejection', reason => {
    console.error('[main] unhandledRejection', reason);
    diag({ kind: 'unhandledrejection', ...errFields(reason) });
  });

  app.on('render-process-gone', (_e, _wc, details) => diag({ kind: 'process-gone', process: 'renderer', reason: details.reason, exitCode: details.exitCode }));
  app.on('child-process-gone', (_e, details) =>
    diag({ kind: 'process-gone', process: details.type, name: details.name ?? details.serviceName, reason: details.reason, exitCode: details.exitCode }),
  );
  const watch = (w: BrowserWindow) => {
    let since = 0;
    // 界面主线程卡住几秒没响应时 Electron 发 unresponsive，恢复时发 responsive；记卡了多久
    w.on('unresponsive', () => {
      since = Date.now();
      diag({ kind: 'unresponsive' });
    });
    w.on('responsive', () => {
      if (since) diag({ kind: 'responsive', afterMs: Date.now() - since });
      since = 0;
    });
  };
  BrowserWindow.getAllWindows().forEach(watch);
  app.on('browser-window-created', (_e, w) => watch(w));
}

registerCommand('diag_log', args => {
  const records = Array.isArray(args.records) ? (args.records as unknown[]).slice(0, MAX_BATCH) : [];
  for (const r of records) {
    if (r && typeof r === 'object' && typeof (r as DiagRecord).kind === 'string') {
      void diagLog().write({ ...(r as DiagRecord), src: 'renderer' });
    }
  }
  return records.length;
});

registerCommand('diag_export', async () => {
  const l = diagLog();
  const stamp = new Date().toISOString().slice(0, 10);
  const w = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const opts = {
    title: tr('导出诊断日志', 'Export diagnostics'),
    defaultPath: path.join(app.getPath('downloads'), `ReadingWiki-diagnostics-${stamp}.ndjson`),
    filters: [{ name: 'NDJSON', extensions: ['ndjson', 'txt'] }],
  };
  const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
  if (r.canceled || !r.filePath) return null;
  const text = await l.exportText({
    version: app.getVersion(),
    packaged: app.isPackaged,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    cpus: os.cpus().length,
    totalMemGB: +(os.totalmem() / 2 ** 30).toFixed(1),
    freeMemGB: +(os.freemem() / 2 ** 30).toFixed(1),
    uptimeSec: Math.round(process.uptime()),
  });
  await fsp.writeFile(r.filePath, text, 'utf8');
  return r.filePath;
});
