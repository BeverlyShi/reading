import type { BookPageInput } from '@reading/core/bookPages';
import { getApi } from './api';
import { isDesktop } from './env';

/** 库里原样存的正文（文章 HTML / 纯文本、音视频的简介）；没有返回空串 */
export async function getContentRawText(bookId: string): Promise<string> {
  if (!isDesktop()) return '';
  return (await getApi().call('books.storedText', { id: bookId })) ?? '';
}

/** 整本重写一本书的逐页文字（服务里先删旧行再插，同一个事务） */
export async function saveBookPages(bookId: string, pages: readonly BookPageInput[]): Promise<void> {
  if (!isDesktop()) return;
  await getApi().call('books.savePages', { id: bookId, pages: pages.map(p => ({ page: p.page, text: p.text })) });
}

/** 补抽失败：整本换成失败哨兵，以后启动不再补抽 */
export async function markBookPagesFailed(bookId: string): Promise<void> {
  if (!isDesktop()) return;
  await getApi().call('books.savePages', { id: bookId, pages: [], failed: true });
}
