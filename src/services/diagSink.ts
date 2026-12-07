/**
 * diagSink.ts — 界面这边往本地诊断日志送记录（正式版、开发版都送）。
 *
 * 记录先攒在内存里，每 2 秒或攒够 50 条批量经命令 diag_log 交给主进程写盘（见 packages/desktop/src/diagMain.ts）。
 * 只送元数据：种类、耗时、页面类型、错误消息与堆栈。不送正文、Key、URL 查询串。
 * 每分钟最多 120 条，超出的只计数，下一批里补一条 dropped，免得异常情况下刷爆日志。
 * 纯浏览器（pnpm dev 无壳）与单元测试里 isDesktop() 为假，全部是空操作。
 */

import { isDesktop } from './env';

export interface DiagEntry {
  kind: string;
  [field: string]: unknown;
}

const FLUSH_MS = 2000;
const MAX_BUFFER = 50;
const PER_MINUTE = 120;

let buffer: DiagEntry[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let windowStart = 0;
let windowCount = 0;
let dropped = 0;
let disabled = false;
let sending: Promise<void> = Promise.resolve();

/** 当前所在的页面类型（App 栈顶一变就更新），每条记录都带上 */
let currentView = '';

export function setDiagView(view: { page: string; tab?: string } | null | undefined): void {
  if (!view) return;
  currentView = view.page === 'tab' && view.tab ? `tab:${view.tab}` : view.page;
}

export function getDiagView(): string {
  return currentView;
}

function enabled(): boolean {
  return !disabled && isDesktop();
}

export function diagRecord(entry: DiagEntry): void {
  if (!enabled()) return;
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    windowCount = 0;
  }
  if (windowCount >= PER_MINUTE) {
    dropped++;
    return;
  }
  windowCount++;
  buffer.push({ at: new Date(now).toISOString(), view: currentView, ...entry });
  if (buffer.length >= MAX_BUFFER) void flushDiag();
  else if (!timer) timer = setTimeout(() => void flushDiag(), FLUSH_MS);
}

export async function flushDiag(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (dropped) {
    buffer.push({ kind: 'dropped', count: dropped, view: currentView });
    dropped = 0;
  }
  if (buffer.length > 0 && enabled()) {
    const records = buffer;
    buffer = [];
    // 串起来送：flushDiag 返回时，之前排着的批次也都送完了（导出前要靠这一点）
    sending = sending.then(async () => {
      if (disabled) return;
      try {
        const { invoke } = await import('@/platform');
        await invoke('diag_log', { records });
      } catch {
        // 老版本主进程没有 diag_log、或桥坏了：这次运行不再送，免得每两秒报一次错
        disabled = true;
      }
    });
  }
  return sending;
}

/** 测试用 */
export function resetDiagSink(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  buffer = [];
  windowStart = 0;
  windowCount = 0;
  dropped = 0;
  disabled = false;
  sending = Promise.resolve();
  currentView = '';
}

if (typeof window !== 'undefined') {
  // 关窗、刷新前把还没送出的送掉（尽力而为）
  window.addEventListener('pagehide', () => void flushDiag());
}
