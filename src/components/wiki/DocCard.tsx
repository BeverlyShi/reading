/**
 * DocCard — 主题工作区与整屏阅读共用的文档卡片（照原型 pages.js 的 `P.pageBody`，views.css 的 `.doc-wrap .doc .doc-card`）。
 *
 * 外层白底，留白 24 / 28 / 110；版心不封顶、跟着可用宽度走，内边距 28 / 36 / 40。正文直接铺白，不再画圆角描边的外框。
 * 卡片里只放页头与正文，不嵌标签条、局部关系图、文件路径头。这里是骨架与几块零件：
 * 原文信息条、概念 / 实体页的共享横幅、页尾「出现在这些资料里」。
 */

import { useCallback, useState, type ReactNode, type Ref } from 'react';
import { ExternalLink, Pencil, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import { useElementWidth } from '@/hooks/useElementWidth';
import { OutlineFloatContext } from './TopicDocumentOutline';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { useBookStore } from '@/stores/bookStore';
import { Button } from '@/components/ui/button';
import { BookInfoBar } from '@/components/materials/BookInfoBar';
import { FormatIcon, truncateTitle } from '@/components/topics/topicVisuals';

/** .doc-wrap：滚动容器 */
export const DOC_WRAP = 'h-full min-h-0 overflow-y-auto bg-background px-7 pt-6 pb-[110px]';
/** .doc */
/** 正文列不封顶：跟着可用宽度走，两侧只留 DOC_WRAP / DOC_CARD 的内边距（2026-10-19 拍板） */
export const DOC = 'mx-auto w-full';
/** .doc-card：只留版心内边距，不带外框 */
export const DOC_CARD = 'min-w-0 px-9 pt-7 pb-10';
/**
 * 卡片左边并排一列目录：目录贴着内容区左边（-ml-4 让它和第一个标签的左边对齐），展开 148 宽、收起成小横线 28 宽；
 * 卡片占满剩下的宽度（版心不封顶）。展开时目录到正文只留 30（不加栏间距，卡片左内边距从 36 收到 30，见 OUTLINE_OPEN_CARD）。
 */
export const outlineGrid = (open: boolean) => cn(
  'grid items-start',
  open ? 'grid-cols-[148px_minmax(0,1fr)]' : 'grid-cols-[28px_minmax(0,1fr)] gap-3',
);
/** 目录展开时卡片的左内边距：和目录之间留 30 */
export const OUTLINE_OPEN_CARD = 'pl-7.5';
/** 目录那一列：吸顶、和卡片标题同一高度起、左边与标签条第一个标签对齐 */
export const OUTLINE_ASIDE = 'sticky top-0 z-20 -ml-4 min-w-0 pt-7';
/** 窗口窄到放不下并排目录时（滚动容器宽度低于它），目录只留一列小横线、点开浮在正文上 */
export const OUTLINE_FLOAT_BELOW = 720;
/** 放批注的版心：版心已不封顶，留着这个名字给批注态的调用方，不再额外放宽 */
export const DOC_WIDE = 'max-w-none';
/** .doc h1：页面名是整页最大的字，比正文一级标题（18，见 App.css .wiki-headings）大一档 */
// design-token-exception: 页面名 22，正文标题三级之上
export const DOC_H1 = 'mb-2.5 text-[22px] leading-[1.35] font-semibold break-words';
/** .doc .meta */
export const DOC_META = 'mb-5 flex flex-wrap items-center gap-1.5';
/** .chip */
export const CHIP = 'inline-flex h-[22px] max-w-[240px] shrink-0 items-center gap-[5px] rounded-full bg-muted px-2 text-[11px] whitespace-nowrap text-foreground/70';
/** .chip.link */
export const CHIP_LINK = cn(CHIP, 'cursor-pointer hover:bg-foreground/8 hover:text-foreground');
/** .chip.brand */
export const CHIP_BRAND = cn(CHIP, 'bg-primary/10 text-primary');

/** 工作区里「原文」标签的哨兵 rel：`book:<id>`（阅读器正文标签同一套写法） */
export const BOOK_TAB_PREFIX = 'book:';

export function bookTabRel(bookId: string): string {
  return `${BOOK_TAB_PREFIX}${bookId}`;
}

export function bookIdOfTabRel(rel: string): string | null {
  return rel.startsWith(BOOK_TAB_PREFIX) ? rel.slice(BOOK_TAB_PREFIX.length) || null : null;
}

/**
 * 文档卡片与工作区标签的标题：摘录「摘录 · 书名」、概念「概念 · 名称」、实体「实体 · 名称」，
 * 其余用页面标题。max 只截书名（标签上用 16 字）。
 */
export function docTitle(page: WikiPage, books: Book[], max?: number): string {
  const cut = (text: string) => (max ? truncateTitle(text, max) : text);
  if (page.type === 'excerpt') {
    const book = page.bookId ? books.find(item => item.id === page.bookId) : undefined;
    return i18n.t('page:docTitle.excerpt', { title: cut(book?.title ?? page.title) });
  }
  if (page.type === 'concept') return i18n.t('page:docTitle.concept', { title: page.title });
  if (page.type === 'entity') return i18n.t('page:docTitle.entity', { title: page.title });
  return page.title;
}

/**
 * .doc-wrap > .doc > .doc-card；给了 label 卡片就是一个带名字的 article。
 * 目录在卡片左边；窗口窄（滚动容器不到 OUTLINE_FLOAT_BELOW）时目录改成浮层，只占一列小横线。
 * wide：正文右边要放一列 AI 改动批注，版心放宽 300（批注处理完 wide 撤掉，版心收回去）。
 */
export function DocCardFrame({ label, scrollRef, dataPeek, onFocusIn, outline, wide = false, wrapClassName, cardClassName, children }: {
  label?: string;
  scrollRef?: Ref<HTMLDivElement>;
  /** 测试与定位用的标记（同 ColumnFrame） */
  dataPeek?: string;
  /** 卡片内一有鼠标按下或焦点进来就认作聚焦 */
  onFocusIn?: () => void;
  /** 卡片左边并排的目录（随卡片外层滚动，目录自己吸顶） */
  outline?: { open: boolean; content: ReactNode };
  wide?: boolean;
  /** 嵌在别的容器里时收一收外层留白（概览里的速递卡片） */
  wrapClassName?: string;
  cardClassName?: string;
  children: ReactNode;
}) {
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(wrapEl);
  const floating = width > 0 && width < OUTLINE_FLOAT_BELOW;
  const setRefs = useCallback((el: HTMLDivElement | null) => {
    setWrapEl(el);
    if (typeof scrollRef === 'function') scrollRef(el);
    else if (scrollRef) (scrollRef as { current: HTMLDivElement | null }).current = el;
  }, [scrollRef]);
  const Card = label ? 'article' : 'div';
  const open = !!outline?.open && !floating;
  const card = <Card aria-label={label} data-doc-card="" className={cn(DOC_CARD, open && OUTLINE_OPEN_CARD, cardClassName)}>{children}</Card>;
  return (
    <div ref={setRefs} data-peek={dataPeek} onMouseDownCapture={onFocusIn} onFocusCapture={onFocusIn} className={cn(DOC_WRAP, wrapClassName)}>
      {outline ? (
        <div className={outlineGrid(open)}>
          <aside className={OUTLINE_ASIDE}>
            <OutlineFloatContext.Provider value={floating}>{outline.content}</OutlineFloatContext.Provider>
          </aside>
          <div className={cn(DOC, 'transition-[max-width] duration-300', wide && DOC_WIDE)}>{card}</div>
        </div>
      ) : (
        <div className={cn(DOC, 'transition-[max-width] duration-300', wide && DOC_WIDE)}>{card}</div>
      )}
    </div>
  );
}

/** 原文卡片的内容：资料信息条（.orig-bar）+「整屏阅读」+ 摘要 */
export function BookOriginalBody({ book, onRead }: { book: Book; onRead: () => void }) {
  const { t } = useTranslation('page');
  return (
    <>
      <BookInfoBar
        book={book}
        className="mb-[22px]"
        action={(
          <Button className="h-7 gap-1.5 rounded-md px-2.5 text-xs" onClick={onRead}>
            {t('docCard.readFullScreen')}<ExternalLink className="size-3" />
          </Button>
        )}
      />
      {book.aiSummary?.trim()
        ? <p className="text-[13px] leading-[1.75] whitespace-pre-line text-foreground/85">{book.aiSummary}</p>
        : <p className="text-[13px] leading-[1.75] text-muted-foreground">{t('docCard.readFullScreenHint')}</p>}
    </>
  );
}

/**
 * 撞写提示条：正开着这一页时 Claude 走 MCP 改了同一个文件，而手上还有没保存的改动。
 * 不静默覆盖任何一边——自动保存暂停着，由用户选载入磁盘版本还是保留自己的改动。
 * 没有未保存改动的那种情况不出这条：编辑器已经自动重载了（见 useWikiDocument）。
 */
export function ExternalWriteBar({ onLoadDisk, onKeepMine }: {
  onLoadDisk: () => void;
  onKeepMine: () => void;
}) {
  const { t } = useTranslation('page');
  return (
    <div
      role="group"
      aria-label={t('externalWrite.label')}
      className="mb-4 flex items-center gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2"
    >
      <span className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="flex-1 text-xs text-foreground">
        {t('externalWrite.message')}
      </span>
      <button
        type="button"
        onClick={onLoadDisk}
        title={t('externalWrite.loadDiskTitle')}
        className="h-6 shrink-0 rounded-md px-2 text-xs text-foreground/80 transition-colors hover:bg-muted hover:text-foreground"
      >
        {t('externalWrite.loadDisk')}
      </button>
      <button
        type="button"
        onClick={onKeepMine}
        title={t('externalWrite.keepMineTitle')}
        className="h-6 shrink-0 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        {t('externalWrite.keepMine')}
      </button>
    </div>
  );
}

/**
 * 概念 / 实体页的共享横幅（.shared）：写明哪些主题在用（不报人数），默认只读；点「编辑」进暖色警示态（文案同样按多个 / 一个 / 没有分三种），「完成」退出。
 */
export function SharedKnowledgeBanner({ users, editing, bannerRef, onToggle, onOpenTopic }: {
  /** 在用这一页的主题页 */
  users: WikiPage[];
  editing: boolean;
  bannerRef?: Ref<HTMLDivElement>;
  onToggle: () => void;
  onOpenTopic: (rel: string) => void;
}) {
  const { t } = useTranslation('page');
  const count = users.length;
  const chips = users.map(topic => (
    <button
      key={topic.rel}
      type="button"
      title={topic.title}
      onClick={() => onOpenTopic(topic.rel)}
      className={cn(CHIP_LINK, 'bg-background')}
    >
      <span className="truncate">{truncateTitle(topic.title, 12)}</span>
    </button>
  ));
  return (
    <div
      ref={bannerRef}
      role="group"
      aria-label={t('shared.label')}
      data-editing={editing || undefined}
      className={cn(
        'mb-[18px] flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-[11px] leading-[1.55]',
        editing
          ? 'border-warning/35 bg-warning/10 text-[color-mix(in_srgb,var(--warning),black_55%)]'
          : 'border-black/[0.06] bg-muted/70 text-foreground/75',
      )}
    >
      {editing
        ? <Pencil aria-hidden="true" className="size-3.5 shrink-0" />
        : <Users aria-hidden="true" className="size-3.5 shrink-0" />}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {editing ? (
          count > 1 ? (
            <span>{t('shared.editingMany')}</span>
          ) : count === 1 ? (
            <span>{t('shared.editingOne')}</span>
          ) : (
            <span>{t('shared.editingNone')}</span>
          )
        ) : count > 1 ? (
          <span>{t('shared.viewMany')}</span>
        ) : count === 1 ? (
          <span>{t('shared.viewOne')}</span>
        ) : (
          <span>{t('shared.viewNone')}</span>
        )}
        {chips}
      </div>
      {editing ? (
        <Button className="h-7 shrink-0 rounded-md px-2.5 text-xs" onClick={onToggle}>{t('shared.done')}</Button>
      ) : (
        <Button variant="outline" className="h-7 shrink-0 gap-1.5 rounded-md px-2.5 text-xs" onClick={onToggle}>
          <Pencil className="size-3" />{t('shared.edit')}
        </Button>
      )}
    </div>
  );
}

/** 页尾「出现在这些资料里」（.backlinks）：书库里已经不在的资料不列 */
export function KnowledgeBacklinks({ bookIds, onOpen }: { bookIds: string[]; onOpen: (bookId: string) => void }) {
  const books = useBookStore(s => s.books);
  const items = bookIds
    .map(id => books.find(book => book.id === id))
    .filter((book): book is Book => book !== undefined);
  const { t } = useTranslation('page');
  if (items.length === 0) return null;
  return (
    <div role="group" aria-label={t('backlinks.title')} className="mt-[26px] border-t border-border pt-3.5">
      <div className="mb-2 text-[11px] text-muted-foreground">{t('backlinks.title')}</div>
      <div className="flex flex-wrap gap-1.5">
        {items.map(book => (
          <button key={book.id} type="button" title={book.title} onClick={() => onOpen(book.id)} className={CHIP_LINK}>
            <FormatIcon format={book.format} className="size-2.5 shrink-0" />

            <span className="truncate">{truncateTitle(book.title, 26)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
