/**
 * ReaderDocHead — 阅读器（主题工作区的原文标签 / 专注态 / 未归类的阅读壳）正文上方的文档头，只有一行、钉在阅读区顶上。
 *
 * 书名不再写：标签条上已经有，专注态里在面包屑上。
 * 左：淡色小字「作者 · 格式 · 所在主题」+ 主题 chip（状态色点 + 名字，点了打开那个主题）。最多显示两枚，
 * 当前主题包含这本书时排第一、实底；其余收进「…」，点开是放进主题弹窗（单选换主题）。不写「N 个主题」计数。
 * 书不在当前主题里时末尾给「放进「主题」」，写入走放进主题弹窗同一个 moveBooksToTopic（单一归属：会从原主题移出），toast 可撤销；
 * 不在任何主题、也没有当前主题（未归类的阅读壳）时给「放进主题」，开同一个弹窗。
 * 右：三枚纯图标——目录（只有 EPUB 有）、阅读设置（EPUB / 文章）、专注（⤢，专注态里是按下态，再点退出）。
 * 所在主题与资料列表同一口径（buildBookTopicIndex）。
 *
 * 外壳（DocHeadBar）与右侧图标（DocHeadSettingsButton / DocHeadFocusButton）单独导出：订阅正文（FeedItemReaderPane）
 * 用同一只外壳，左边换成「源名 · 时间 · 时长 + 收录」，保证资料、主题、订阅三处的文档头长得一样。
 */

import { useMemo, useState, type ReactNode } from 'react';
import { List, Maximize2, MoreHorizontal, Plus, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { FORMAT_NAME } from '@/services/library/materialsFilter';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { moveBooksToTopic, revertBooksTopics } from '@/services/topics/setBooksTopics';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { Button } from '@/components/ui/button';
import { CHIP, CHIP_LINK } from '@/components/wiki/DocCard';
import { AssignTopicsDialog } from '@/components/topics/AssignTopicsDialog';
import { StatusDot, truncateTitle } from '@/components/topics/topicVisuals';
import type { Book } from '@/types/book';
import type { ReaderEmbedded } from '@/types/reader';

/** 一行里最多摆几枚主题 chip，其余收进「…」 */
export const TOPIC_CHIP_LIMIT = 2;

/** 右侧纯图标按钮 */
const ICON_BTN = 'size-7 text-muted-foreground hover:text-foreground';
/** 当前主题的 chip：实底 */
const CHIP_CURRENT = 'bg-foreground text-background hover:bg-foreground/90 hover:text-background';

/** 文档头外壳：一行、钉在阅读区顶上；左边元信息与归属动作，右边纯图标工具条 */
export function DocHeadBar({ left, tools, className }: { left: ReactNode; tools: ReactNode; className?: string }) {
  const { t } = useTranslation('reader');
  return (
    <header
      data-reader-doc-head=""
      className={cn('flex min-h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-6 py-1.5', className)}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{left}</div>
      <div role="toolbar" aria-label={t('docHead.toolbar')} className="flex shrink-0 items-center gap-0.5">{tools}</div>
    </header>
  );
}

/** 右侧纯图标：阅读设置 */
export function DocHeadSettingsButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('reader');
  return (
    <Button variant="ghost" size="icon" aria-label={t('docHead.settings')} title={t('docHead.settings')} className={ICON_BTN} onClick={onClick}>
      <SlidersHorizontal className="size-3" />
    </Button>
  );
}

/** 右侧纯图标：专注（整屏阅读），专注态里是按下态 */
export function DocHeadFocusButton({ focused, onToggle }: { focused?: boolean; onToggle: () => void }) {
  const { t } = useTranslation('reader');
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={focused ? t('docHead.exitFocus') : t('docHead.focus')}
      title={focused ? t('docHead.exitFocusWithKey') : t('docHead.focus')}
      aria-pressed={!!focused}
      className={cn(ICON_BTN, focused && 'bg-muted text-foreground')}
      onClick={onToggle}
    >
      <Maximize2 className="size-3" />
    </Button>
  );
}

/** 右侧纯图标按钮的样式（别处加图标时对齐用） */
export const DOC_HEAD_ICON_BTN = ICON_BTN;

export function ReaderDocHead({ book, embedded, toc, onOpenSettings, extraTools, className }: {
  book: Pick<Book, 'id' | 'title' | 'author' | 'format'>;
  embedded: ReaderEmbedded;
  /** 右侧图标前面再加的动作（音视频的「提取文字」） */
  extraTools?: ReactNode;
  /** 目录开关：只有 EPUB 给 */
  toc?: { open: boolean; onToggle: () => void };
  /** 打开阅读设置：没有设置面板的格式（PDF / 纯文本）不给 */
  onOpenSettings?: () => void;
  className?: string;
}) {
  const { t } = useTranslation('reader');
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const [busy, setBusy] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const { topicRel, onOpenTopic, focused, onToggleFocus } = embedded;

  const topics = useMemo(() => (buildBookTopicIndex(index).get(book.id) ?? [])
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page !== undefined), [index, book.id]);
  const current = topicRel ? index.byRel.get(topicRel) : undefined;
  const inCurrent = !!topicRel && topics.some(page => page.rel === topicRel);
  // 当前主题排第一，其余照原顺序
  const ordered = inCurrent ? [...topics.filter(page => page.rel === topicRel), ...topics.filter(page => page.rel !== topicRel)] : topics;
  const shown = ordered.slice(0, TOPIC_CHIP_LIMIT);
  const hasMore = ordered.length > shown.length;

  const author = book.author?.trim();
  const meta = [author, FORMAT_NAME[book.format] ?? t('docHead.sourceFallback')].filter(Boolean).join(' · ');

  const putIntoCurrent = async () => {
    if (!root || !current || busy) return;
    setBusy(true);
    try {
      const changes = await moveBooksToTopic(root, [book.id], current.rel);
      const moved = changes.some(change => change.rel !== current.rel && change.removed.length > 0);
      toast(t(moved ? 'docHead.putIntoDoneMoved' : 'docHead.putIntoDone', { title: truncateTitle(current.title, 12) }), {
        action: {
          label: t('docHead.undo'),
          onClick: () => { void revertBooksTopics(root, changes).catch(e => toast.error(e instanceof Error ? e.message : t('docHead.undoFailed'))); },
        },
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('docHead.putIntoFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <DocHeadBar
      className={className}
      left={(
      <>
        <span>{meta}</span>
        {(ordered.length > 0 || !current) && <span>{`· ${t('docHead.inTopics')}`}</span>}
        {ordered.length > 0 && (
          <span role="group" aria-label={t('docHead.inTopics')} className="flex flex-wrap items-center gap-1.5">
            {shown.map(page => {
              const isCurrent = page.rel === topicRel;
              const content = (
                <>
                  <StatusDot status={page.status as QuestionStatus} />
                  <span className="truncate">{truncateTitle(page.title, 12)}</span>
                </>
              );
              return onOpenTopic ? (
                <button
                  key={page.rel}
                  type="button"
                  title={page.title}
                  aria-current={isCurrent || undefined}
                  onClick={() => onOpenTopic(page.rel)}
                  className={cn(CHIP_LINK, isCurrent && CHIP_CURRENT)}
                >
                  {content}
                </button>
              ) : (
                <span key={page.rel} title={page.title} className={cn(CHIP, isCurrent && CHIP_CURRENT)}>{content}</span>
              );
            })}
            {hasMore && (
              <button
                type="button"
                aria-label={t('docHead.allTopics')}
                title={t('docHead.allTopics')}
                disabled={!root}
                onClick={() => setAssigning(true)}
                className={cn(CHIP_LINK, 'w-[22px] justify-center px-0')}
              >
                <MoreHorizontal className="size-3" />
              </button>
            )}
          </span>
        )}
        {ordered.length === 0 && !current && <span className={CHIP}>{t('docHead.unsorted')}</span>}
        {current && !inCurrent ? (
          <Button
            variant="outline"
            className="h-[22px] gap-1 rounded-full px-2 text-xs"
            disabled={!root || busy}
            onClick={() => void putIntoCurrent()}
          >
            <Plus className="size-3" />{t('docHead.putInto', { title: truncateTitle(current.title, 12) })}
          </Button>
        ) : !current && (
          <Button
            variant="outline"
            className="h-[22px] gap-1 rounded-full px-2 text-xs"
            disabled={!root}
            onClick={() => setAssigning(true)}
          >
            <Plus className="size-3" />{t('docHead.putIntoTopic')}
          </Button>
        )}
      </>
      )}
      tools={(
      <>
        {extraTools}
        {toc && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('toc.title')}
            title={t('toc.title')}
            aria-pressed={toc.open}
            data-toc-trigger
            className={cn(ICON_BTN, toc.open && 'bg-muted text-foreground')}
            onClick={toc.onToggle}
          >
            <List className="size-3" />
          </Button>
        )}
        {onOpenSettings && <DocHeadSettingsButton onClick={onOpenSettings} />}
        <DocHeadFocusButton focused={focused} onToggle={onToggleFocus} />
      </>
      )}
    />
    <AssignTopicsDialog bookIds={assigning ? [book.id] : null} onOpenChange={setAssigning} />
    </>
  );
}
