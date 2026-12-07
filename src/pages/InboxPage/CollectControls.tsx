/**
 * CollectControls — 订阅条目的「收录 ⌄」分裂按钮与「✓ 已收录到 X」标签（照原型 feeds.js 的 `.split / .done-tag`）。
 *
 * 收录默认进未归类（主按钮）；⌄ 菜单里另有「收录到主题…」：先收录拿到 bookId，再开放进主题弹窗，
 * 取消弹窗资料就留在未归类。列表行与正文面板共用，控件上的点击一律不冒泡（列表行本身点了要开正文）。
 *
 * 已收录标签按 savedBookId 实时查归属（buildBookTopicIndex），放进主题、移出之后自己跟着变。
 * 消息表格的浮条另有批量收录（collectItems），撤销规则与单条相同。
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, FolderPlus, Inbox } from '@/components/ui/icons';
import { toast } from 'sonner';
import { AssignTopicsDialog } from '@/components/topics/AssignTopicsDialog';
import { truncateTitle } from '@/components/topics/topicVisuals';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { useBookStore } from '@/stores/bookStore';
import { useInboxStore, type SaveOrigin } from '@/stores/inboxStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStructure } from '@/hooks/data';

/** 已收录去向的说法：没有主题 → 未归类；一个 → 「名」；多个 → 「名」 等多个主题（名取前 10 字，照原型「等」前空一格） */
export function savedTopicLabel(rels: string[], index: WikiIndex): string {
  const titles = rels.map(rel => index.byRel.get(rel)?.title).filter((title): title is string => !!title);
  if (titles.length === 0) return i18n.t('feeds:collect.unsorted');
  const first = i18n.t('feeds:collect.topicQuoted', { title: truncateTitle(titles[0], 10) });
  return titles.length > 1 ? i18n.t('feeds:collect.multipleTopics', { first }) : first;
}

/** 按 bookId 查已收录去向；索引一变（放进主题、移出）标签就跟着变 */
export function useSavedTopicLabel(): (bookId: string | null) => string {
  const index = useWikiStructure();
  const bookTopics = useMemo(() => buildBookTopicIndex(index), [index]);
  return useCallback(
    (bookId: string | null) => savedTopicLabel(bookId ? bookTopics.get(bookId) ?? [] : [], index),
    [bookTopics, index],
  );
}

/** .done-tag：整块可点，整屏阅读这份资料；没有去向（老数据）就只是一行字 */
export function SavedTag({ label, onOpen }: { label: string; onOpen?: () => void }) {
  const { t } = useTranslation('feeds');
  const body = <><Check aria-hidden="true" className="size-2.5" />{t('collect.savedTagPrefix')} <b className="font-normal text-foreground">{label}</b></>;
  const cls = 'inline-flex shrink-0 items-center gap-1 text-meta text-muted-foreground';
  if (!onOpen) return <span className={cls} onClick={event => event.stopPropagation()}>{body}</span>;
  return (
    <button
      type="button"
      title={t('collect.openSource')}
      onClick={event => { event.stopPropagation(); onOpen(); }}
      className={cn(cls, 'rounded-sm transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring')}
    >
      {body}
    </button>
  );
}

/**
 * 列表行里的收录按钮平时隐藏（留占位、点不中），这些时候才出现：悬停这一行（行要带 `group`）、行内有键盘焦点
 * （隐藏时照样能 Tab 到）、⌄ 菜单开着（鼠标移出行也不收）、正在收录、设备没有悬停能力。
 */
export const REVEAL_ON_HOVER = cn(
  'pointer-events-none opacity-0 transition-opacity',
  'group-hover:pointer-events-auto group-hover:opacity-100',
  'group-focus-within:pointer-events-auto group-focus-within:opacity-100',
  'has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100',
  '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
);

/**
 * 分裂按钮的两种样式：solid = .split .btn.sm.primary（实心主色，中间一道 30% 白），正文面板用；
 * quiet = 安静款（淡主色底，中间一道淡主色线），列表每行都有一个，按颜色预算不用实心（design-spec 1.5）。
 */
export type CollectSplitVariant = 'quiet' | 'solid';
const SPLIT_BTN = 'h-6 rounded-none px-2.5 text-meta';
const SPLIT_TONE: Record<CollectSplitVariant, { button: string; divider: string }> = {
  solid: { button: 'hover:bg-primary/90', divider: 'border-l-white/30' },
  quiet: { button: 'bg-primary/10 text-primary hover:bg-primary/15', divider: 'border-l-primary/20' },
};
const OPT = 'min-h-8 gap-2.5 px-2 py-1.5 text-xs';

export function CollectSplitButton({ variant = 'solid', className, busy, onCollect, onCollectTo, onMenuOpenChange }: {
  variant?: CollectSplitVariant;
  /** 加在外层容器上（列表行用它控制悬停才出现） */
  className?: string;
  busy?: boolean;
  /** ⌄ 菜单开合：正文面板要在菜单开着时停掉翻篇快捷键 */
  onMenuOpenChange?: (open: boolean) => void;
  /** 收录到未归类 */
  onCollect: () => void;
  /** 收录到主题… */
  onCollectTo: () => void;
}) {
  const { t } = useTranslation('feeds');
  const tone = SPLIT_TONE[variant];
  return (
    // 菜单弹层在 portal 里，但 React 事件仍沿组件树冒泡：在这一层拦住，行的「打开正文」就不会被带着触发
    <div
      data-variant={variant}
      className={cn('inline-flex shrink-0 overflow-hidden rounded-md', className)}
      onClick={event => event.stopPropagation()}
    >
      <Button className={cn(SPLIT_BTN, tone.button)} disabled={busy} onClick={onCollect}>{busy ? t('collect.collecting') : t('collect.collect')}</Button>
      <DropdownMenu onOpenChange={open => onMenuOpenChange?.(open)}>
        <DropdownMenuTrigger
          disabled={busy}
          render={<Button aria-label={t('collect.collectToMenu')} title={t('collect.collectToMenu')} className={cn(SPLIT_BTN, tone.button, tone.divider, 'px-1.5')} />}
        >
          <ChevronDown className="size-2.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-[196px]">
          <DropdownMenuItem className={OPT} onClick={onCollect}>
            <Inbox className="size-3" />
            <span className="min-w-0 flex-1 truncate">{t('collect.collectToUnsorted')}</span>
            <span className="text-meta text-muted-foreground">{t('collect.default')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem className={OPT} onClick={onCollectTo}>
            <FolderPlus className="size-3" />
            <span className="min-w-0 flex-1 truncate">{t('collect.collectToTopic')}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * 撤销「收录到未归类」：删掉这次新建的资料，条目退回收录前的状态。
 * 期间已经被放进主题的就不撤了——删它会连带改主题，不是一句「撤销」该做的事。
 */
async function undoCollect(itemId: string, { bookId, prevStatus }: SaveOrigin) {
  const index = useWikiIndexStore.getState().index;
  if ((buildBookTopicIndex(index).get(bookId) ?? []).length > 0) {
    toast.error(i18n.t('feeds:collect.undoBlocked'));
    return;
  }
  try {
    await useBookStore.getState().removeBook(bookId);
    await useInboxStore.getState().unsave(itemId, prevStatus);
  } catch (error) {
    toast.error(error instanceof Error ? error.message : i18n.t('feeds:collect.undoFailed'));
  }
}

/**
 * 消息浮条的「收录」：逐条走收录到未归类那条路（已收录的跳过），收完弹一次「已收录到资料库」；
 * 这次新建了资料的那些能一起撤销（逐条照单条撤销的规则）。
 */
export async function collectItems(itemIds: string[]) {
  const saved = new Set(useInboxStore.getState().items.filter(i => i.status === 'saved').map(i => i.id));
  const pending = itemIds.filter(id => !saved.has(id));
  const done: Array<[string, SaveOrigin]> = [];
  let failed = 0;
  for (const itemId of pending) {
    try {
      done.push([itemId, await useInboxStore.getState().saveWithOrigin(itemId)]);
    } catch {
      failed++;
    }
  }
  // 整屏阅读、放进主题都按 id 从 bookStore 里找书，新收的得先进内存
  if (done.length) await useBookStore.getState().loadBooks();
  if (failed) toast.error(done.length ? i18n.t('feeds:collect.partialFailed', { count: failed }) : i18n.t('feeds:collect.failed'));
  if (failed && !done.length) return;
  const undoable = done.filter(([, origin]) => origin.created);
  toast(i18n.t('feeds:collect.savedToLibrary'), undoable.length
    ? {
      action: {
        label: i18n.t('feeds:undo'),
        onClick: () => void (async () => {
          for (const [itemId, origin] of undoable) await undoCollect(itemId, origin);
        })(),
      },
    }
    : undefined);
}

/** 两条收录路径 + 放进主题弹窗（弹窗节点由调用方摆进树里，一屏一个） */
export function useCollectItem(): {
  busyId: string | null;
  collect: (itemId: string) => Promise<void>;
  collectTo: (itemId: string) => Promise<void>;
  dialog: ReactNode;
  /** 放进主题弹窗开着 */
  dialogOpen: boolean;
} {
  const { t } = useTranslation('feeds');
  const saveWithOrigin = useInboxStore(s => s.saveWithOrigin);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [assignBookId, setAssignBookId] = useState<string | null>(null);
  const busyRef = useRef(false);

  const run = useCallback(async (itemId: string): Promise<SaveOrigin | null> => {
    if (busyRef.current) return null;
    busyRef.current = true;
    setBusyId(itemId);
    try {
      const origin = await saveWithOrigin(itemId);
      // 整屏阅读、放进主题弹窗都按 id 从 bookStore 里找书，新收的这份得先进内存
      await useBookStore.getState().loadBooks();
      return origin;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('collect.failed'));
      return null;
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  }, [saveWithOrigin, t]);

  const collect = useCallback(async (itemId: string) => {
    const origin = await run(itemId);
    if (!origin) return;
    // 认下的旧资料可能早就在主题里：照实说去向，而不是一律「未归类」
    const index = useWikiIndexStore.getState().index;
    const label = savedTopicLabel(buildBookTopicIndex(index).get(origin.bookId) ?? [], index);
    toast(label === t('collect.unsorted') ? t('collect.savedToUnsorted') : t('collect.savedTo', { label }), origin.created
      ? { action: { label: t('undo'), onClick: () => { void undoCollect(itemId, origin); } } }
      : undefined);
  }, [run, t]);

  const collectTo = useCallback(async (itemId: string) => {
    const origin = await run(itemId);
    if (origin) setAssignBookId(origin.bookId);
  }, [run]);

  const dialog = (
    <AssignTopicsDialog
      bookIds={assignBookId ? [assignBookId] : null}
      onOpenChange={open => { if (!open) setAssignBookId(null); }}
    />
  );

  return { busyId, collect, collectTo, dialog, dialogOpen: assignBookId !== null };
}
