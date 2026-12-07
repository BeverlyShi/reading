/**
 * longTaskProbe.ts — 长任务探针：界面主线程一帧超过 50ms 就记一条。
 *
 * 优先用 long-animation-frame（Chromium 123+，Electron 有），它能说出这一帧里哪段脚本最耗时；
 * 拿不到就退回 longtask。每条记：耗时、阻塞时长、当时的页面类型、最近一次用户操作（1 秒内的点击 / 按键种类），
 * 以及耗时最长的脚本入口（只记函数名和打包后的文件名，不记内容）。
 *
 * 记录去向：
 *  - 本地诊断日志（diagSink，正式版也写）
 *  - 内存环形缓冲 window.__longTasks（最近 500 条），scripts/perf 的预算脚本从这里读
 */

import { diagRecord, getDiagView } from './diagSink';

export const LONG_TASK_MS = 50;
const RING = 500;

export interface LongTaskEntry {
  /** performance.now() 时间轴上的起点 */
  start: number;
  duration: number;
  blocking?: number;
  view: string;
  action?: string;
  script?: string;
}

declare global {
  interface Window {
    __longTasks?: LongTaskEntry[];
  }
}

let installed = false;
let lastAction: { what: string; at: number } | null = null;

/** 最近一次操作的种类：click:button「按钮的 aria-label」/ key:Enter / key:char（字符键不记具体是哪个） */
function describeAction(e: Event): string {
  if (e instanceof KeyboardEvent) return e.key.length === 1 ? 'key:char' : `key:${e.key}`;
  const el = (e.target as Element | null)?.closest?.('button,a,[role],input,textarea,[contenteditable]');
  if (!el) return e.type;
  const label = el.getAttribute('aria-label') || el.getAttribute('data-testid') || el.getAttribute('role') || '';
  return `${e.type}:${el.tagName.toLowerCase()}${label ? `[${label.slice(0, 40)}]` : ''}`;
}

interface LoafScript {
  duration: number;
  invoker?: string;
  sourceFunctionName?: string;
  sourceURL?: string;
}

function topScript(entry: PerformanceEntry): string | undefined {
  const scripts = (entry as PerformanceEntry & { scripts?: LoafScript[] }).scripts;
  if (!scripts?.length) return undefined;
  const top = scripts.reduce((a, b) => (b.duration > a.duration ? b : a));
  const file = top.sourceURL ? top.sourceURL.split(/[?#]/)[0].split('/').pop() : '';
  return [top.invoker, top.sourceFunctionName, file].filter(Boolean).join(' @ ').slice(0, 200);
}

export function installLongTaskProbe(): void {
  if (installed || typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') return;
  installed = true;
  const ring: LongTaskEntry[] = (window.__longTasks = []);

  for (const type of ['pointerdown', 'keydown', 'wheel'] as const) {
    window.addEventListener(type, e => { lastAction = { what: describeAction(e), at: performance.now() }; }, { capture: true, passive: true });
  }

  const supported = PerformanceObserver.supportedEntryTypes ?? [];
  const type = supported.includes('long-animation-frame') ? 'long-animation-frame' : supported.includes('longtask') ? 'longtask' : null;
  if (!type) return;

  const po = new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      if (e.duration < LONG_TASK_MS) continue;
      const action = lastAction && e.startTime - lastAction.at < 1000 && e.startTime >= lastAction.at - 50 ? lastAction.what : undefined;
      const entry: LongTaskEntry = {
        start: Math.round(e.startTime),
        duration: Math.round(e.duration),
        blocking: (e as PerformanceEntry & { blockingDuration?: number }).blockingDuration,
        view: getDiagView(),
        action,
        script: topScript(e),
      };
      ring.push(entry);
      if (ring.length > RING) ring.splice(0, ring.length - RING);
      diagRecord({ kind: 'longtask', ms: entry.duration, blockingMs: entry.blocking, action, script: entry.script });
    }
  });
  try {
    po.observe({ type, buffered: true });
  } catch {
    /* 不支持就算了 */
  }
}
