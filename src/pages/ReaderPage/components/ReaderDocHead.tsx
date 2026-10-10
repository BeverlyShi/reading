/**
 * ReaderDocHead — 嵌入阅读器（主题工作区的原文标签）正文最上方的文档头，版式与总结页的标题 + 元信息行一致。
 *
 * 第一行书名；第二行淡色小字「作者 · 格式」，书还在当前主题以外的主题里时接「· 所在主题」和这本书所在的
 * 每个主题一枚 chip（状态色点 + 名字，点了打开那个主题）；不属于当前主题时末尾再给一个「放进「主题」」，
 * 写入走放进主题弹窗同一个 setBooksTopics，toast 可撤销。所在主题与资料列表、整屏阅读同一口径（buildBookTopicIndex）。
 * 文章与 PDF 放进正文的滚动容器里随正文走；EPUB 分页没有外层滚动，固定在阅读区上方。
 */

import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { FORMAT_NAME } from '@/services/library/materialsFilter';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { revertBooksTopics, setBooksTopics } from '@/services/topics/setBooksTopics';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { Button } from '@/components/ui/button';
import { CHIP, CHIP_LINK, DOC_H1, DOC_META } from '@/components/wiki/DocCard';
import { StatusDot, truncateTitle } from '@/components/topics/topicVisuals';
import type { Book } from '@/types/book';
import type { ReaderEmbedded } from '@/types/reader';

export function ReaderDocHead({ book, embedded, className }: {
  book: Pick<Book, 'id' | 'title' | 'author' | 'format'>;
  embedded: ReaderEmbedded;
  className?: string;
}) {
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const [busy, setBusy] = useState(false);
  const { topicRel, onOpenTopic } = embedded;

  const topics = useMemo(() => (buildBookTopicIndex(index).get(book.id) ?? [])
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page !== undefined), [index, book.id]);
  const current = topicRel ? index.byRel.get(topicRel) : undefined;
  const inCurrent = !!topicRel && topics.some(page => page.rel === topicRel);
  const hasOthers = topics.some(page => page.rel !== topicRel);

  const author = book.author?.trim();
  const meta = [author, FORMAT_NAME[book.format] ?? '资料'].filter(Boolean).join(' · ');

  const putIntoCurrent = async () => {
    if (!root || !current || busy) return;
    setBusy(true);
    try {
      const changes = await setBooksTopics(root, [book.id], [current.rel], []);
      toast(`已放进「${truncateTitle(current.title, 12)}」`, {
        action: {
          label: '撤销',
          onClick: () => { void revertBooksTopics(root, changes).catch(e => toast.error(e instanceof Error ? e.message : '撤销失败')); },
        },
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '放进主题失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <header data-reader-doc-head="" className={className}>
      <h1 className={DOC_H1}>{book.title}</h1>
      <div className={cn(DOC_META, 'text-xs text-muted-foreground')}>
        <span>{meta}</span>
        {hasOthers && (
          <>
            <span>· 所在主题</span>
            <span role="group" aria-label="所在主题" className="flex flex-wrap items-center gap-1.5">
              {topics.map(page => {
                const content = (
                  <>
                    <StatusDot status={page.status as QuestionStatus} />
                    <span className="truncate">{truncateTitle(page.title, 12)}</span>
                  </>
                );
                return onOpenTopic ? (
                  <button key={page.rel} type="button" title={page.title} onClick={() => onOpenTopic(page.rel)} className={CHIP_LINK}>
                    {content}
                  </button>
                ) : (
                  <span key={page.rel} title={page.title} className={CHIP}>{content}</span>
                );
              })}
            </span>
          </>
        )}
        {current && !inCurrent && (
          <Button
            variant="outline"
            className="h-6 gap-1 px-2 text-xs"
            disabled={!root || busy}
            onClick={() => void putIntoCurrent()}
          >
            <Plus className="size-3" />放进「{truncateTitle(current.title, 12)}」
          </Button>
        )}
      </div>
    </header>
  );
}
