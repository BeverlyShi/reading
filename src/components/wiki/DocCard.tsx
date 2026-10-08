/**
 * DocCard — 主题工作区与整屏阅读共用的文档卡片（照原型 pages.js 的 `P.pageBody`，views.css 的 `.doc-wrap .doc .doc-card`）。
 *
 * 外层白底，留白 24 / 28 / 110；卡片最大宽 760 居中，圆角 14、1px 描边，内边距 28 / 36 / 40。
 * 卡片里只放页头与正文，不嵌标签条、局部关系图、文件路径头。这里是骨架与几块零件：
 * 原文信息条、概念 / 实体页的共享横幅、页尾「出现在这些资料里」。
 */

import type { ReactNode, Ref } from 'react';
import { ExternalLink, Pencil, Users } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { useBookStore } from '@/stores/bookStore';
import { Button } from '@/components/ui/button';
import { BookInfoBar } from '@/components/materials/BookInfoBar';
import { FormatIcon, truncateTitle } from '@/components/topics/topicVisuals';

/** .doc-wrap：滚动容器 */
export const DOC_WRAP = 'h-full min-h-0 overflow-y-auto scrollbar-thin bg-background px-7 pt-6 pb-[110px]';
/** .doc */
export const DOC = 'mx-auto w-full max-w-[760px]';
/** .doc-card */
export const DOC_CARD = 'min-w-0 rounded-xl px-9 pt-7 pb-10 shadow-[0_0_0_1px_rgba(0,0,0,.07)]';
/**
 * 卡片旁边并排一列目录：展开时目录占 140–220、整体放宽到 1000；收起成小横线时只留 28 宽一条，放宽到 800
 */
export const outlineDocWidth = (open: boolean) => (open ? 'max-w-[1000px]' : 'max-w-[800px]');
export const outlineGrid = (open: boolean) => cn(
  'grid items-start',
  open ? 'grid-cols-[minmax(0,1fr)_clamp(140px,22%,220px)] gap-4 xl:gap-8' : 'grid-cols-[minmax(0,1fr)_28px] gap-3',
);
/** .doc h1 */
export const DOC_H1 = 'mb-2.5 text-base leading-[1.35] font-semibold break-words';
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
 * 文档卡片与工作区标签的标题：内容总结「内容总结 · 书名」、摘录「摘录 · 书名」、概念「概念 · 名称」、实体「实体 · 名称」，
 * 其余用页面标题。max 只截书名（标签上用 16 字）。
 */
export function docTitle(page: WikiPage, books: Book[], max?: number): string {
  const cut = (text: string) => (max ? truncateTitle(text, max) : text);
  if (page.type === 'source') {
    const book = page.bookId ? books.find(item => item.id === page.bookId) : undefined;
    return `内容总结 · ${cut(book?.title ?? page.title)}`;
  }
  if (page.type === 'excerpt') {
    const book = page.bookId ? books.find(item => item.id === page.bookId) : undefined;
    return `摘录 · ${cut(book?.title ?? page.title)}`;
  }
  if (page.type === 'concept') return `概念 · ${page.title}`;
  if (page.type === 'entity') return `实体 · ${page.title}`;
  return page.title;
}

/** .doc-wrap > .doc > .doc-card；给了 label 卡片就是一个带名字的 article */
export function DocCardFrame({ label, scrollRef, dataPeek, onFocusIn, outline, children }: {
  label?: string;
  scrollRef?: Ref<HTMLDivElement>;
  /** 测试与定位用的标记（同 ColumnFrame） */
  dataPeek?: string;
  /** 卡片内一有鼠标按下或焦点进来就认作聚焦 */
  onFocusIn?: () => void;
  /** 卡片右边并排的目录（随卡片外层滚动，目录自己吸顶） */
  outline?: { open: boolean; content: ReactNode };
  children: ReactNode;
}) {
  const Card = label ? 'article' : 'div';
  const card = <Card aria-label={label} data-doc-card="" className={DOC_CARD}>{children}</Card>;
  return (
    <div ref={scrollRef} data-peek={dataPeek} onMouseDownCapture={onFocusIn} onFocusCapture={onFocusIn} className={DOC_WRAP}>
      <div className={cn(DOC, outline && outlineDocWidth(outline.open))}>
        {outline ? (
          <div className={outlineGrid(outline.open)}>
            {card}
            <aside className="sticky top-0 min-w-0">{outline.content}</aside>
          </div>
        ) : card}
      </div>
    </div>
  );
}

/** 原文卡片的内容：资料信息条（.orig-bar）+「整屏阅读」+ 摘要 */
export function BookOriginalBody({ book, onRead }: { book: Book; onRead: () => void }) {
  return (
    <>
      <BookInfoBar
        book={book}
        className="mb-[22px]"
        action={(
          <Button className="h-7 gap-1.5 rounded-md px-2.5 text-xs" onClick={onRead}>
            整屏阅读<ExternalLink className="size-3" />
          </Button>
        )}
      />
      {book.aiSummary?.trim()
        ? <p className="text-[13px] leading-[1.75] whitespace-pre-line text-foreground/85">{book.aiSummary}</p>
        : <p className="text-[13px] leading-[1.75] text-muted-foreground">点「整屏阅读」打开原文</p>}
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
  return (
    <div
      role="group"
      aria-label="外部改动"
      className="mb-4 flex items-center gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2"
    >
      <span className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="flex-1 text-xs text-foreground">
        这一页刚被 Claude 改过，磁盘上的版本和你未保存的改动不一致。
      </span>
      <button
        type="button"
        onClick={onLoadDisk}
        title="放弃屏幕上这一版，换成磁盘上 Claude 改过的那一版"
        className="h-6 shrink-0 rounded-md px-2 text-xs text-foreground/80 transition-colors hover:bg-muted hover:text-foreground"
      >
        载入磁盘版本（丢弃我的改动）
      </button>
      <button
        type="button"
        onClick={onKeepMine}
        title="继续写你的这一版；下一次自动保存会覆盖磁盘上 Claude 改过的那一版"
        className="h-6 shrink-0 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        保留我的改动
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
      aria-label="共享页"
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
            <span>正在编辑共享页，改动会同步到这些主题：</span>
          ) : count === 1 ? (
            <span>正在编辑 · 目前只有这个主题在用：</span>
          ) : (
            <span>正在编辑 · 还没有主题在用这页</span>
          )
        ) : count > 1 ? (
          <span>共享页 · 在用的主题：</span>
        ) : count === 1 ? (
          <span>目前只有这个主题在用：</span>
        ) : (
          <span>还没有主题在用</span>
        )}
        {chips}
      </div>
      {editing ? (
        <Button className="h-7 shrink-0 rounded-md px-2.5 text-xs" onClick={onToggle}>完成</Button>
      ) : (
        <Button variant="outline" className="h-7 shrink-0 gap-1.5 rounded-md px-2.5 text-xs" onClick={onToggle}>
          <Pencil className="size-3" />编辑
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
  if (items.length === 0) return null;
  return (
    <div role="group" aria-label="出现在这些资料里" className="mt-[26px] border-t border-border pt-3.5">
      <div className="mb-2 text-[11px] text-muted-foreground">出现在这些资料里</div>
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
