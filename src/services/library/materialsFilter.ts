/**
 * materialsFilter — 资料的格式名、来源域名与搜索纯函数（主题资料表、主题列表搜索、阅读页信息栏共用）。
 */

import type { Book } from '@/types/book';
import i18n from '@/i18n';

/** 资料格式的展示名（transcript 归音视频），照原型 core.js 的 fmtName。取值时才翻译（getter），跟随界面语言 */
export const FORMAT_NAME: Record<Book['format'], string> = {
  get article() { return i18n.t('materials:format.article'); },
  epub: 'EPUB',
  get transcript() { return i18n.t('materials:format.transcript'); },
  pdf: 'PDF',
  get photos() { return i18n.t('materials:format.photos'); },
  get image() { return i18n.t('materials:format.image'); },
  get file() { return i18n.t('materials:format.file'); },
};

/** 格式筛选的全集与它们的类型色（与设计规范 v1.1 的内容类型色同一份） */
export const FORMAT_OPTIONS: Array<{ value: Book['format']; label: string; color: string }> = [
  { value: 'epub', get label() { return i18n.t('materials:formatOption.epub'); }, color: 'var(--type-epub)' },
  { value: 'pdf', label: 'PDF', color: 'var(--type-pdf)' },
  { value: 'article', get label() { return i18n.t('materials:formatOption.article'); }, color: 'var(--type-article)' },
  { value: 'transcript', get label() { return i18n.t('materials:formatOption.transcript'); }, color: 'var(--type-video)' },
  { value: 'photos', get label() { return i18n.t('materials:formatOption.photos'); }, color: 'var(--type-epub)' },
  { value: 'image', get label() { return i18n.t('materials:format.image'); }, color: 'var(--type-epub)' },
  { value: 'file', get label() { return i18n.t('materials:format.file'); }, color: 'var(--muted-foreground)' },
];

/** 来源域名：去掉 www. 前缀，取不到（没有 sourceUrl / 不是合法 URL）就是 null */
export function sourceHost(url?: string): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** 搜索：标题或来源域名包含关键词（不分大小写）；空关键词不筛 */
export function matchesMaterialQuery(book: Pick<Book, 'title' | 'sourceUrl'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return book.title.toLowerCase().includes(q) || (sourceHost(book.sourceUrl) ?? '').toLowerCase().includes(q);
}

