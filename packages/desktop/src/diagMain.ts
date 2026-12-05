/**
 * diagMain.ts — 诊断日志在 Electron 主进程这边的接线。
 *
 * 诊断日志统一由知识库服务进程写（@reading/core/service/node 的 DiagLog；目录见 diagDir.ts）：
 *  - 主进程未捕获异常 / 未处理的 Promise 拒绝、界面或子进程崩溃、窗口无响应 → 送给服务记一条
 *  - 慢命令：wenji:cmd 超过阈值记命令名和耗时（ipc.ts 调 timed）；慢 SQL 由服务自己记
 *  - 界面的记录（错误、长任务）由预加载脚本直接送服务（x.diag.write）；命令 diag_log 只是兜底转发
 *  - diag_export：先让服务把排队的写完，再由这里读目录、存成一个文件给开发者
 * 服务不在（正在重启）时这里临时自己追加；主进程马上要崩时同步写。
 */

import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { tr } from '@reading/core/uiLang';
import { DiagLog, type DiagRecord } from '@reading/core/service/node';
import { registerCommand } from './commands';
import { diagDir } from './diagDir';
import { serviceClient } from './serviceHost';

/** 命令超过这个毫秒数记慢命令 */
export const SLOW_COMMAND_MS = 1000;
/** 界面一次最多送多少条（防止异常情况下刷爆） */
const MAX_BATCH = 200;

let log: DiagLog | null = null;

/** 本进程直接读写日志目录用（导出、服务不在时兜底、崩溃前同步写） */
export function diagLog(): DiagLog {
  if (!log) log = new DiagLog({ dir: diagDir() });
  return log;
}

/** 送一批记录给服务写；服务不在就自己追加（行级追加，和服务交错也不会写坏一行） */
function forward(records: DiagRecord[]): void {
  serviceClient()
    .request('x.diag.write', { records })
    .catch(() => {
      for (const r of records) void diagLog().write(r);
    });
}

export function diag(record: DiagRecord): void {
  forward([{ src: 'main', ...record }]);
}

/**
 * 给一个异步调用计时，超过阈值记 slow-command。只记名字和耗时；出错时也记耗时（错误本身调用方会处理）。
 */
export async function timed<T>(kind: 'cmd', name: string, fn: () => T | Promise<T>): Promise<T> {
  const t0 = performance.now();
  let ok = true;
  try {
    return await fn();
  } catch (e) {
    ok = false;
    throw e;
  } finally {
    const ms = performance.now() - t0;
    if (ms >= SLOW_COMMAND_MS) {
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
  // 旧日志的清理由服务启动时做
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

// 兜底：预加载脚本正常会把 diag_log 直接发给服务，走到这里说明是老预加载或别的调用方
registerCommand('diag_log', args => {
  const records = (Array.isArray(args.records) ? (args.records as unknown[]).slice(0, MAX_BATCH) : []).filter(
    (r): r is DiagRecord => !!r && typeof r === 'object' && typeof (r as DiagRecord).kind === 'string',
  );
  if (records.length) forward(records.map(r => ({ ...r, src: 'renderer' })));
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
  // 服务那边排队没写完的先落盘（服务不在就算了）
  await serviceClient().request('x.diag.flush', {}).catch(() => {});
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
