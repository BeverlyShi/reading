/**
 * 过渡期，任务 6/9 推真批次后删除：界面本地生成的变更批次走这条总线进 entityCache。
 * seq 规则与服务进程同一套（契约的 ChangeBus），实例名固定为 ui-local。
 * 单独成文件是为了让 bookStore 能发进度变更而不和 entityBridge 循环引用。
 */
import { ChangeBus, type Change, type ReadingProgress } from '@reading/core/api';
import type { BookProgress } from '@/types/book';
import { applyChangeMessage, type LocalChange, type LocalChangeMessage } from './entityCache';

const bus = new ChangeBus('ui-local');
bus.subscribe(msg => applyChangeMessage(msg as unknown as LocalChangeMessage));

/** 发一批本地变更（形状与契约 Change 同构，仅 page / book 的 data 是过渡类型，见 entityCache 头注释） */
export function publishLocal(changes: LocalChange[]): void {
  bus.publish('ui', null, changes as unknown as Change[]);
}

/** BookProgress（界面老形状）→ 契约 ReadingProgress */
export function toReadingProgress(bookId: string, p: BookProgress): ReadingProgress {
  return {
    bookId,
    progressPercent: Math.max(0, Math.min(100, p.progressPercent ?? 0)),
    currentChapter: p.currentChapter ?? null,
    lastReadAt: p.lastReadAt ?? null,
    position: p.cfiPosition ?? null,
  };
}

/** 阅读进度变了：只发 progress 变更，不动书库 */
export function publishProgress(bookId: string, p: BookProgress): void {
  publishLocal([{ entity: 'progress', op: 'upsert', key: bookId, data: toReadingProgress(bookId, p) }]);
}

/** 整份书库读回来时：把各书的进度一次发出去（只有和缓存里不同的才真的换，见 entityCache） */
export function publishProgressList(books: ReadonlyArray<{ id: string; progress?: BookProgress }>): void {
  const changes: LocalChange[] = [];
  for (const b of books) if (b.progress) changes.push({ entity: 'progress', op: 'upsert', key: b.id, data: toReadingProgress(b.id, b.progress) });
  if (changes.length > 0) publishLocal(changes);
}
