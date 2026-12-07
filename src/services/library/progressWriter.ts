/**
 * 阅读进度写入（任务 16b）：经 getApi() 的 progress.save 落库，按资料防抖合并。
 *
 * 阅读器自己已经节流（翻页 2s、播放 3s），这里再兜一层：同一份资料 PROGRESS_DEBOUNCE_MS 内的几笔只写最后一笔，
 * 所有调用方一起等这一笔落定（失败一起拿到错误）。界面上的进度不等这里：bookStore.saveProgress 先把进度
 * 发进实体缓存，再交给这里排队。
 *
 * 要立刻落定的场合调 flushProgressWrites()：整份重读书库之前（不然读回旧进度盖掉新的）、窗口要关的时候。
 */
import type { ReadingProgress } from '@reading/core/api';
import { getApi } from '@/services/api';
import type { BookProgress } from '@/types/book';
import { toReadingProgress } from './bookMeta';

export { toReadingProgress };

export const PROGRESS_DEBOUNCE_MS = 1000;

interface Pending {
  value: ReadingProgress;
  timer: ReturnType<typeof setTimeout>;
  done: Promise<void>;
  resolve: () => void;
  reject: (e: unknown) => void;
}

const pending = new Map<string, Pending>();
let unloadHooked = false;

function hookUnload(): void {
  if (unloadHooked || typeof window === 'undefined') return;
  unloadHooked = true;
  // 窗口关掉 / 刷新：没到期的几笔立刻发出去（发得出去就落得了库，服务进程不随窗口退出）
  window.addEventListener('pagehide', () => { void flushProgressWrites(); });
}

function write(bookId: string): Promise<void> {
  const entry = pending.get(bookId);
  if (!entry) return Promise.resolve();
  pending.delete(bookId);
  clearTimeout(entry.timer);
  getApi().call('progress.save', entry.value).then(() => entry.resolve(), entry.reject);
  return entry.done;
}

/** 排一笔进度：防抖合并，返回这笔（或合并进的那一笔）落定的 Promise */
export function queueProgressWrite(bookId: string, progress: BookProgress): Promise<void> {
  hookUnload();
  const value = toReadingProgress(bookId, progress);
  const existing = pending.get(bookId);
  if (existing) {
    existing.value = value;
    clearTimeout(existing.timer);
    existing.timer = setTimeout(() => void write(bookId), PROGRESS_DEBOUNCE_MS);
    return existing.done;
  }
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const done = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  // 没人接的失败不落成 unhandled rejection（调用方 await 的照样拿到）
  done.catch(() => {});
  pending.set(bookId, { value, timer: setTimeout(() => void write(bookId), PROGRESS_DEBOUNCE_MS), done, resolve, reject });
  return done;
}

/** 没到期的进度立刻全部写出去，等它们落定（失败不抛，由各自的调用方处理） */
export async function flushProgressWrites(): Promise<void> {
  const ids = [...pending.keys()];
  await Promise.allSettled(ids.map(write));
}

/** 有没有还没写出去的进度 */
export function hasPendingProgressWrites(): boolean {
  return pending.size > 0;
}

/** 仅测试用 */
export function __resetProgressWriter(): void {
  for (const e of pending.values()) clearTimeout(e.timer);
  pending.clear();
}
