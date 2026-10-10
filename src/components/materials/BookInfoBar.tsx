/**
 * BookInfoBar — 资料信息条：格式色块 + 标题 +「来源域名 · 格式 · N月N日加入」。
 *
 * 两种排法：
 * - card：浅底圆角的两行条（原型 `.orig-bar`），原文卡片与嵌入阅读器文章正文顶部用；右侧可挂一个动作。
 * - inline：无底色的单行，标题与来源各自截断，嵌入阅读器（PDF / EPUB / 纯文本）顶部工具行左侧用。
 */

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { FORMAT_NAME, sourceHost } from '@/services/library/materialsFilter';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { Book } from '@/types/book';
import { FormatTile } from '@/components/topics/topicVisuals';
import i18n from '@/i18n';

/** 「来源域名 · 格式 · N月N日加入」，缺的那段直接略去 */
export function bookInfoSubtitle(book: Pick<Book, 'sourceUrl' | 'format' | 'createdAt'>): string {
  const added = formatMonthDayFromMs(book.createdAt);
  return [sourceHost(book.sourceUrl), FORMAT_NAME[book.format] ?? i18n.t('materials:source'), added && i18n.t('materials:bookInfo.added', { date: added })]
    .filter(Boolean)
    .join(' · ');
}

export function BookInfoBar({ book, variant = 'card', action, className }: {
  book: Book;
  variant?: 'card' | 'inline';
  /** 条右端的动作（原文卡片的「整屏阅读」）；inline 一般不放 */
  action?: ReactNode;
  className?: string;
}) {
  const subtitle = bookInfoSubtitle(book);

  if (variant === 'inline') {
    return (
      <div data-book-info="inline" className={cn('flex min-w-0 items-center gap-2', className)}>
        <FormatTile format={book.format} />
        <span className="min-w-0 truncate text-xs font-semibold" title={book.title}>{book.title}</span>
        <span className="min-w-0 shrink-[2] truncate text-[11px] text-muted-foreground" title={subtitle}>{subtitle}</span>
        {action}
      </div>
    );
  }

  return (
    <div data-book-info="card" className={cn('flex items-center gap-2.5 rounded-lg bg-muted px-3.5 py-3', className)}>
      <FormatTile format={book.format} size="md" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-semibold" title={book.title}>{book.title}</div>
        <div className="truncate text-[11px] text-muted-foreground">{subtitle}</div>
      </div>
      {action}
    </div>
  );
}
