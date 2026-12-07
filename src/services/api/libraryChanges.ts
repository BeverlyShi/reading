/**
 * 服务推来的书库变更进实体缓存之前的换算（任务 16b）。
 *
 * - book upsert：服务给的是契约 BookMeta；缓存里存的是界面的 Book 形状（带封面、目录）。合进缓存里已有的那本
 *   （见 library/bookMeta.mergeBookMeta），合完没变就还是原来那个对象，按条目订阅的组件不重渲。
 * - progress upsert：界面自己存进度时先把新值发进缓存，防抖后才落库，服务的批次会晚到。比缓存里的
 *   lastReadAt 旧的那笔丢掉，免得阅读位置往回跳一下。
 * 其余实体原样放过。批次本身（seq / instance）不动，缓存的跳号检测照常。
 */
import type { BookMeta, ChangeMessage, ReadingProgress } from '@reading/core/api';
import { mergeBookMeta } from '@/services/library/bookMeta';
import { getEntitySnapshot, type CachedBook, type LocalChange, type LocalChangeMessage } from '@/stores/entityCache';

type Change = Extract<ChangeMessage, { type: 'changes' }>['changes'][number];

function adaptOne(c: Change, books: ReadonlyMap<string, CachedBook>, progress: ReadonlyMap<string, ReadingProgress>): LocalChange | null {
  if (c.entity === 'book' && c.op === 'upsert') {
    return { entity: 'book', op: 'upsert', key: c.key, data: mergeBookMeta(books.get(c.key), c.data as BookMeta) };
  }
  if (c.entity === 'progress') {
    const cur = progress.get(c.key);
    if (cur?.lastReadAt != null && c.data.lastReadAt != null && c.data.lastReadAt < cur.lastReadAt) return null;
  }
  return c as unknown as LocalChange;
}

export function adaptLibraryChanges(msg: ChangeMessage): LocalChangeMessage {
  if (msg.type !== 'changes' || !msg.changes.some(c => c.entity === 'book' || c.entity === 'progress')) {
    return msg as unknown as LocalChangeMessage;
  }
  const snap = getEntitySnapshot();
  const changes: LocalChange[] = [];
  for (const c of msg.changes) {
    const next = adaptOne(c, snap.books, snap.progress);
    if (next) changes.push(next);
  }
  return { ...msg, changes };
}
