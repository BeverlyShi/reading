/**
 * headlessEpub.ts
 * 无头 epubjs Book 加载器（BEV-301）
 *
 * 用于导入/主题入口在无阅读器渲染器时进行 EPUB 分块索引。
 * 调用方用完必须 book.destroy()，避免资源泄漏。
 */

import ePub from 'epubjs';
import { isTauri } from '../env';
import type { Book } from '../../types/book';
import { resolveBookPath } from '@/services/sources/bookFolders';
import { useWikiStore } from '@/stores/wikiStore';

/**
 * headless 加载 epubjs Book（不 renderTo、不挂 DOM），供导入/主题入口在无阅读器时做分块索引。
 * 参考 parsers/epub.ts:toBuffer 的取字节方式。
 *
 * 调用方用完必须 book.destroy()。
 * @param book Book 对象（必须有 filePath）
 * @returns epubjs Book 实例，或 null 如果不支持（非 Tauri 或非 EPUB）
 */
export async function loadHeadlessEpubBook(book: Book): Promise<any | null> {
  if (!isTauri() || book.format !== 'epub') return null;

  const { readFile } = await import('@/platform');
  const bytes = await readFile(resolveBookPath(book, useWikiStore.getState().root));
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

  const epubBook = ePub(buffer);
  await epubBook.ready;

  return epubBook;
}
