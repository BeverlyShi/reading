/**
 * bookLocationService — 原文文件在 wiki 里的位置（主题即文件夹 · 批 1，迁移 v110）
 *
 * book_id 是身份，`books.rel_path` / `books.file_hash` 只记位置：原文文件相对 wiki 根的路径与内容指纹。
 * 单独成一个轻模块（不进 bookService）：wiki 索引要按它推「主题里有哪些原文」，不该为此拖进解析器那一大串依赖。
 * 位置一变就广播（onBookLocationsChanged），wiki 索引据此换一份位置重新装配（不重读盘）。
 *
 * 读写经契约（架构 v2 任务 B4）：位置在 books.list 的 relPath，写走 books.patch；挪动 / 删除之后的批量改前缀、置空
 * 随页面状态一起走 files.noteLocalChanges（见 pageAttribution.moveRelStates / clearRemovedLocations）。
 *
 * 非桌面环境下读空写空。
 */

import { getApi } from '@/services/api';
import { isDesktop } from '@/services/env';

type Listener = () => void;
const listeners = new Set<Listener>();

/** 订阅「原文位置变了」；返回退订函数 */
export function onBookLocationsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 广播「原文位置变了」：导入、删除、挪动原文之后调（本模块自己写位置时已经调过） */
export function notifyBookLocationsChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (e) {
      console.warn('[bookLocations] listener failed:', e);
    }
  }
}

/** 全部已落盘原文的位置：书 id → rel_path（rel_path 为空的不在里面） */
export async function getBookLocations(): Promise<Map<string, string>> {
  if (!isDesktop()) return new Map();
  const metas = await getApi().call('books.list', {});
  return new Map(metas.filter(meta => meta.relPath).map(meta => [meta.id, meta.relPath!]));
}

/** 记一本书的位置（导入 / 迁移落盘后）。relPath 为 null = 文件不见了（书留在库里） */
export async function setBookLocation(bookId: string, relPath: string | null, fileHash: string | null): Promise<void> {
  if (!isDesktop()) return;
  await getApi().call('books.patch', { id: bookId, patch: { relPath, fileHash } });
  notifyBookLocationsChanged();
}

/** wiki 根下一个 rel 的绝对路径（原文副本写进 books.file_path 用；挪动时按同一口径改前缀） */
export function wikiAbsPath(root: string, rel: string): string {
  return `${root.replace(/[\\/]+$/, '')}/${rel}`;
}

/** 记一本书的文件路径（epub / pdf 落进 wiki 后指向副本，现有阅读器按它读文件） */
export async function setBookFilePath(bookId: string, absPath: string): Promise<void> {
  if (!isDesktop()) return;
  await getApi().call('books.patch', { id: bookId, patch: { filePath: absPath } });
}
