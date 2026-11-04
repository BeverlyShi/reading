/**
 * OutputCitations — 概念/实体页页头的「被 N 篇输出引用」（输出接入 wiki · 批 3）
 *
 * 这一页被自己写的哪几篇文章用过：入链里筛出输出页就是答案，零新增存储。
 * 视觉上只是一行元信息（不是警示条）——默认报数，点开才列篇名，引用多的时候不该顶掉正文。
 * 一篇都没有就整块不出：没写过输出的库不该多出一行永远是 0 的字。
 */

import { useState } from 'react';
import { ChevronDown, ChevronRight } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

/** 引用这一页的输出页：入链里筛出 type=output 就是全部答案 */
export function outputCitations(page: WikiPage, index: WikiIndex): WikiPage[] {
  return (index.backlinks.get(page.rel) ?? [])
    .map(rel => index.byRel.get(rel))
    .filter((p): p is WikiPage => p?.type === 'output');
}

/** 只要个数：右栏图标轨上的被引数角标用它，不必把整块组件搬过去 */
export function countOutputCitations(page: WikiPage, index: WikiIndex): number {
  return outputCitations(page, index).length;
}

export function OutputCitations({ page, index, onOpenPage }: {
  page: WikiPage;
  index: WikiIndex;
  onOpenPage: (rel: string) => void;
}) {
  const { t } = useTranslation('editor');
  const [open, setOpen] = useState(false);
  const outputs = outputCitations(page, index);

  if (outputs.length === 0) return null;

  return (
    <div className="mt-1">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-1 text-meta text-muted-foreground hover:text-foreground transition-colors"
      >
        <span>{t('outputCitations.label')}</span>
        {open ? <ChevronDown className="size-2.5" /> : <ChevronRight className="size-2.5" />}
      </button>
      {open && (
        <div className="mt-1 flex flex-col items-start gap-1">
          {outputs.map(p => (
            <button
              key={p.rel}
              onClick={() => onOpenPage(p.rel)}
              title={p.rel}
              className="max-w-full truncate text-meta text-primary hover:underline"
            >
              {p.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
