/**
 * TabStrip — 一栏顶部的标签条（浏览器式标签页）
 *
 * 样式照定稿原型：整宽 36px、浅灰底（muted）、没有底线，标签贴底排；当前标签是白底、顶部两角圆角 7、
 * 与下方白底正文连成一片（两者之间不能有分界线），非当前标签只是淡色文字，悬停变深。标签 30px 高、
 * 最大宽 240、字号 12，名字前不出类型点、图钉或任何图形，当前标签名字加粗。✕ 悬停才出（visibility，
 * 不是 display：出不出都不改标签宽度），钉住的标签不出 ✕。分屏时右端多一个「关闭此栏」。
 * 前进 / 后退按钮只在调用方给了 onBack / onForward 时才出（整屏阅读页还在用；wiki 外壳不再给）。
 *
 * **标签条绝不横向滚**：标签一律 `flex:0 1 auto` + `min-w-0`，位置不够就一起压、标题 truncate，
 * 压到极限也还剩 ✕（它不参与收缩）。滚动条一出现就说明这条已经不是标签条了。
 *
 * 拖动排序（手势在 useTabDrag）：被拖的那个跟着指针平移并提到最上层，其余按落点用 transform
 * 滑开让位（150ms），松手才真正派 reorder / moveToPane —— 拖动中不动状态，React 只在收尾时重排，
 * 肉眼看不出跳变。让位的落点与 reducer 用同一只 insertIndex 算，钉住区与未钉住区不互相插队。
 * 投放命中区（`data-tab-strip`）是整条标签条，拖到最后一个标签右边的空白处也算落在条上。
 *
 * 右键菜单走 ui/context-menu；「在本页打开」「钉住」从原先的卡片栏头挪进来了——栏头已经撤掉，
 * 那两件事只剩这一个入口。宿主页标签（main）只是不能关、不能钉、不能拖，右键照样能复制链接。
 *
 * 主题工作区的顶行（`topRow`）照 Chrome：整条浅灰底、没有底线，标签贴底排、36px 高；当前标签白底、顶部两角圆角 8，
 * 底下两角往外弯出一段弧（脚），与下方白色正文连成一片；非当前标签只是淡色文字，标签间细竖线，悬停一块深一点的灰。
 * 名字前一个 12px 类型小图标（与地图图例同一套形状），✕ 常驻（标签窄到 120 以下只在当前标签上出），当前标签名字不加粗。
 * Chrome 的条是浅蓝，这里换成浅灰：蓝色只给 AI。
 *
 * 主题即文件夹（左边有文件树，`pills`）照原型换一套样子、行为不变：整条白底、48 高（标签中线与左边树顶那一行、红绿灯对齐），标签是 28 高的圆角小块，
 * 当前标签浅灰底，没有脚也没有竖线，✕ 悬停或当前才出；主标签不藏，画成最前面一个固定的「首页」小块（带房子图标、按内容宽）。
 *
 * 主题页与订阅速递给 `hideMain`：宿主标签（主题概览 / 速递目录）不画出来，标签条只放用户开的文档与原文；没开标签时
 * 速递这条仍在、一个标签都没有。主题的标签条是页面最上面一行（`topRow`），停在首页时整条不出
 * （WikiPageShell 不挂它，标签都还记着，再开任一篇时一起回来）。状态机不动——main 照旧存在、钉住、关不掉，
 * 「关掉最后一个标签落回 main」全靠它；藏掉之后 DOM 少一格，拖拽落点按 domIndexToTabIndex 补回来。
 *
 * 开关动效（useTabStripMotion，design-spec §7）：关掉标签，其余挪了位置的从旧位置 FLIP 滑过去（translateX 150ms）；
 * 新开的标签淡入 150ms（只淡）。被关的那个直接消失（留着挂载会搅乱拖拽）。预览标签换内容（同一格一减一加）不动；
 * 拖动中、松手那一下（含跨栏移走）不动——让位已经用 transform 演过了。
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, List, X } from '@/components/ui/icons';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { pageTitleFromRel } from '@/services/wiki/refClipboard';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { EASE_OUT, MOTION, flipFrom, motionMs } from '@/lib/motion';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { domIndexToTabIndex, insertIndex, type Pane, type PageTab } from './pageTabs';
import { REVIEW_DOT } from './wikiVisuals';
import type { TabDragState } from './useTabDrag';

/** 调用方自定的标签文案：主题工作区里原文标签显示书名（rel 是 `book:<id>` 哨兵，索引里查不到） */
export interface TabLabel {
  title: string;
  /** 悬停提示；不给就是 rel（标签窄会截断，靠它看全名） */
  tooltip?: string;
  /** 待审查小点按哪个文件查：标签 rel 不是文件路径时给（速递的日期标签 → digests/<日期>.md） */
  reviewRel?: string;
  /** 名字前的类型小图标（只有顶行画） */
  mark?: TabMark;
}

/** 标签类型小图标，形状与地图图例一致：原文实心圆、照片集小相框、总结小方块、摘录小点；资料表是列表图标 */
export type TabMark = 'book' | 'photos' | 'summary' | 'excerpt' | 'list';

const MARK_SHAPE: Record<Exclude<TabMark, 'list'>, string> = {
  book: 'size-2 rounded-full bg-current',
  photos: 'h-[9px] w-3 rounded-[2px] border-[1.5px] border-current',
  summary: 'size-2 rounded-[2px] bg-current',
  excerpt: 'size-1.5 rounded-full bg-current opacity-60',
};

export function TabMarkIcon({ mark }: { mark: TabMark }) {
  return (
    <span aria-hidden className="flex size-3 shrink-0 items-center justify-center">
      {mark === 'list' ? <List className="size-3" /> : <span className={MARK_SHAPE[mark]} />}
    </span>
  );
}

/** 当前标签底下两角往外弯的脚：一小格白底，挖掉朝标签外侧上角的四分之一圆 */
const FOOT = 'pointer-events-none absolute bottom-0 size-2';

export function TabStrip({
  pane, index, mainTitle, pageActions = true, labelOf, hideMain, drag, split, onActivate, onKeep, onClose, onCloseOthers, onCloseRight,
  onTogglePin, onSplit, onOpenPage, onDragStart, onBack, onForward, onClosePane, topRow = false, pills = false, leading, trailing,
}: {
  pane: Pane;
  index: WikiIndex;
  /** 宿主页标签（main）的标题由外壳给：输出页这类标题不在索引里的，只有调用方说了算 */
  mainTitle: string;
  /** 右键菜单里「在本页打开」「复制页面链接」：标签不是 wiki 页（订阅原文）时给 false 藏掉 */
  pageActions?: boolean;
  /** 给了就按它起标签名；返回 null 的标签退回页面标题 */
  labelOf?: (tab: PageTab) => TabLabel | null;
  /** 主题页：宿主标签不画出来（状态机里照旧在） */
  hideMain?: boolean;
  /** 正在拖的标签（任一栏）：本栏据此算让位 */
  drag: TabDragState | null;
  /** 已经分屏：右键菜单那一项从「在右侧分屏打开」变成「移到另一栏」 */
  split: boolean;
  onActivate: (tabId: string) => void;
  /** 双击预览标签：固定下来 */
  onKeep?: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onCloseOthers: (tabId: string) => void;
  onCloseRight: (tabId: string) => void;
  onTogglePin: (tabId: string) => void;
  /** 单栏时在右侧分出一栏放它；已分屏时移到另一栏 */
  onSplit: (tabId: string) => void;
  /** 在本页打开：离开标签工作区，整页跳到那一页 */
  onOpenPage: (rel: string) => void;
  onDragStart: (e: React.PointerEvent, tab: PageTab, paneId: string) => void;
  /** 给了才出后退 / 前进按钮（整屏阅读页用；wiki 外壳不给） */
  onBack?: () => void;
  onForward?: () => void;
  /** 仅分屏时给：点了关掉这一栏全部标签 */
  onClosePane?: () => void;
  /** 主题工作区：标签条就是页面最上面一行（高 48、Chrome 式灰条），左右各挂调用方给的按钮 */
  topRow?: boolean;
  /** 顶行换成原型的白底圆角小块（主题即文件夹的工作区）；只改样子 */
  pills?: boolean;
  /** 标签前面（主题工作区的「回到主题首页」） */
  leading?: ReactNode;
  /** 末尾靠右（主题工作区的「地图」） */
  trailing?: ReactNode;
}) {
  const { t } = useTranslation('page');
  const active = pane.tabs.find(tab => tab.id === pane.activeId);
  const from = drag && drag.paneId === pane.id ? pane.tabs.findIndex(tab => tab.id === drag.tabId) : -1;
  // 落点：拖到本栏标签条上才有，且要按钉住区夹一次——让位得停在松手后真正落的那一格
  const rest = drag ? pane.tabs.filter(tab => tab.id !== drag.tabId) : pane.tabs;
  const to = drag?.target?.kind === 'strip' && drag.target.paneId === pane.id
    ? insertIndex(rest, drag.pinned, domIndexToTabIndex(pane, drag.target.index, hideMain))
    : -1;

  // 标签一律等宽（同 Chrome）：放不下时一起等比例变窄，窄到 TAB_MIN 再多就横向滚动。
  // 点 ✕ 关掉一个后宽度先钉住不动，鼠标离开标签条再重排——下一个 ✕ 正好落在指针底下，能连着点
  const [frozenWidth, setFrozenWidth] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useTabStripMotion(listRef, pane.id, pane.tabs.filter(tab => !(hideMain && tab.main)).map(tab => tab.id).join('\n'), !!drag, frozenWidth);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [pane.activeId, pane.tabs.length]);

  /** 让位：拖动方向上被跨过的标签整体平移一个标签宽 */
  function shiftOf(i: number): number {
    if (!drag || to === -1 || i === from) return 0;
    if (from === -1) return i >= to ? drag.width : 0; // 从另一栏拖进来：插入位起往右让
    if (from < to && i > from && i <= to) return -drag.width;
    if (from > to && i >= to && i < from) return drag.width;
    return 0;
  }

  return (
    // 整条可拖窗口：标签（role=tab）与按钮由 App.css 标成不可拖，只有空白处拖得动
    <div
      data-tab-strip={pane.id}
      data-drag-region="deep"
      className={pills
        ? 'h-12 shrink-0 flex items-center gap-0.5 px-2 bg-background'
        : topRow
          ? 'h-12 shrink-0 flex items-end gap-0.5 px-3 bg-muted'
          : 'h-9 shrink-0 flex items-end gap-0.5 pl-3 pr-1.5 bg-muted'}
    >
      {/* 左右按钮与标签同高贴底、在标签里垂直居中：标签贴底连着正文，按钮要跟标签对齐，不跟整条居中 */}
      {leading && <div className="h-9 shrink-0 flex items-center">{leading}</div>}
      {onBack && onForward && (
        <div className="self-center shrink-0 flex items-center gap-0.5 mr-1">
          <NavButton label={t('tabs.back')} disabled={!active || active.cursor === 0} onClick={onBack}>
            <ChevronLeft className="size-3" />
          </NavButton>
          <NavButton label={t('tabs.forward')} disabled={!active || active.cursor >= active.history.length - 1} onClick={onForward}>
            <ChevronRight className="size-3" />
          </NavButton>
          <span aria-hidden className="shrink-0 w-px h-[18px] ml-1 bg-border" />
        </div>
      )}
      <div
        ref={listRef}
        role="tablist"
        aria-label={t('tabs.label')}
        onMouseLeave={() => setFrozenWidth(null)}
        // 顶行左右留 8：当前标签的脚伸出标签外 8px，第一个 / 最后一个的脚不能被滚动容器裁掉
        className={cn(
          'min-w-0 shrink flex gap-0.5 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          pills ? 'items-center' : 'items-end',
          topRow && !pills && 'px-2',
        )}
      >
        {pane.tabs.map((tab, i) => {
          // 藏起来的宿主标签连 data-tab-id 都不留：拖拽命中判定数的就是它
          if (hideMain && tab.main) return null;
          return (
            <Tab
              key={tab.id}
              tab={tab}
              index={index}
              mainTitle={mainTitle}
              pageActions={pageActions}
              labelOf={labelOf}
              pane={pane}
              position={i}
              split={split}
              topRow={topRow}
              pills={pills}
              active={tab.id === pane.activeId}
              dragging={drag?.tabId === tab.id}
              offset={drag?.tabId === tab.id ? drag.dx : shiftOf(i)}
              animated={!!drag && drag.tabId !== tab.id}
              onActivate={() => onActivate(tab.id)}
              onKeep={() => onKeep?.(tab.id)}
              frozenWidth={frozenWidth}
              onClose={() => onClose(tab.id)}
              onCloseByButton={width => { setFrozenWidth(width); onClose(tab.id); }}
              onCloseOthers={() => onCloseOthers(tab.id)}
              onCloseRight={() => onCloseRight(tab.id)}
              onTogglePin={() => onTogglePin(tab.id)}
              onSplit={() => onSplit(tab.id)}
              onOpenPage={() => onOpenPage(tab.rel)}
              onDragStart={e => onDragStart(e, tab, pane.id)}
            />
          );
        })}
      </div>
      <span aria-hidden className="flex-1" />
      {trailing && <div className="h-9 shrink-0 flex items-center">{trailing}</div>}
      {onClosePane && (
        <NavButton label={t('tabs.closePane')} onClick={onClosePane}>
          <X className="size-3" />
        </NavButton>
      )}
    </div>
  );
}

/** 松手后这么久之内的增删都当拖拽收尾，不演（派发若晚一拍也兜得住） */
const DROP_SETTLE_MS = 250;

/**
 * 标签开关动效。每次（非拖动中的）提交后记下各标签的布局位置；下一次标签集合变化时拿它当「旧位置」：
 * - 只少不多、剩下的先后没变：挪了位置的 FLIP 横滑过去
 * - 只多不少：新标签淡入
 * - 其余（预览换内容、重排、拖拽收尾、换栏）：只更新记录
 * 窗口 / 侧栏变宽窄不触发重渲，靠 ResizeObserver 在标签条尺寸变化时补记一次，免得拿陈旧位置算位移。
 */
function useTabStripMotion(listRef: RefObject<HTMLDivElement | null>, paneId: string, idsKey: string, dragging: boolean, frozenWidth: number | null) {
  const last = useRef<{ paneId: string; ids: string[]; rects: Map<string, number> } | null>(null);
  const wasDragging = useRef(false);
  const dragEndedAt = useRef(0);
  const running = useRef(new Map<string, Animation>());

  const tabEls = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-id]') ?? [])];
  /** 布局位置：在飞的 FLIP 先当没有（getBoundingClientRect 会把 transform 算进去） */
  const measure = () => {
    const rects = new Map<string, number>();
    for (const el of tabEls()) rects.set(el.dataset.tabId!, el.getBoundingClientRect().left - inflight(el));
    return rects;
  };
  /** 正在播的 FLIP 此刻把元素推开了多少（只有自己起的动画会带 transform：拖动中不量，让位的 transform 已归零） */
  const inflight = (el: HTMLElement) => {
    const anim = running.current.get(el.dataset.tabId!);
    if (!anim || anim.playState !== 'running') return 0;
    const transform = getComputedStyle(el).transform;
    return transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m41 : 0;
  };

  useLayoutEffect(() => {
    if (dragging) {
      // 拖起来时还在滑的停掉：动画的 transform 会盖住跟手 / 让位用的行内 transform
      wasDragging.current = true;
      for (const anim of running.current.values()) anim.cancel();
      running.current.clear();
      return;
    }
    const ids = idsKey ? idsKey.split('\n') : [];
    const prev = last.current;
    const settling = wasDragging.current || performance.now() - dragEndedAt.current < DROP_SETTLE_MS;
    if (wasDragging.current) dragEndedAt.current = performance.now();
    wasDragging.current = false;
    const els = tabEls();
    // 先量完再动：新动画的首帧位移不能混进记录
    const offsets = new Map(els.map(el => [el.dataset.tabId!, inflight(el)]));
    const rects = measure();
    last.current = { paneId, ids, rects };
    if (!prev || prev.paneId !== paneId || settling) return;
    const kept = new Set(ids);
    const before = new Set(prev.ids);
    const removed = prev.ids.filter(id => !kept.has(id));
    const added = ids.filter(id => !before.has(id));
    if (removed.length && !added.length && prev.ids.filter(id => kept.has(id)).join('\n') === idsKey) {
      for (const el of els) {
        const id = el.dataset.tabId!;
        const from = prev.rects.get(id);
        if (from === undefined) continue;
        // 从眼睛此刻看到的位置（旧布局 + 还在飞的位移）滑到新布局
        const dx = from + offsets.get(id)! - rects.get(id)!;
        running.current.get(id)?.cancel();
        running.current.delete(id);
        if (Math.abs(dx) < 1) continue;
        const anim = flipFrom(el, dx, 0, MOTION.micro, EASE_OUT);
        if (anim) running.current.set(id, anim);
      }
    } else if (added.length && !removed.length) {
      for (const el of els) {
        if (!added.includes(el.dataset.tabId!) || typeof el.animate !== 'function') continue;
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motionMs(MOTION.micro), easing: EASE_OUT });
      }
    }
  }, [paneId, idsKey, dragging]);

  // ✕ 连点时宽度先钉住、鼠标离开才放开：放开那一下各标签位置变了，补记
  useLayoutEffect(() => {
    if (last.current && !dragging) last.current.rects = measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frozenWidth]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => {
      if (last.current && !wasDragging.current) last.current.rects = measure();
    });
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

function Tab({
  tab, index, mainTitle, pageActions, labelOf, pane, position, active, split, topRow, pills, dragging, offset, animated, frozenWidth,
  onActivate, onKeep, onClose, onCloseByButton, onCloseOthers, onCloseRight, onTogglePin, onSplit, onOpenPage, onDragStart,
}: {
  tab: PageTab;
  index: WikiIndex;
  mainTitle: string;
  pageActions: boolean;
  labelOf?: (tab: PageTab) => TabLabel | null;
  pane: Pane;
  position: number;
  active: boolean;
  split: boolean;
  topRow: boolean;
  pills: boolean;
  /** 正被拖的就是这一个：跟手平移并提到最上层 */
  dragging: boolean;
  offset: number;
  /** 让位要带过渡，跟手的那个不带（否则追不上指针） */
  animated: boolean;
  /** 刚点 ✕ 关过标签、鼠标还没离开标签条：宽度钉在这个值上 */
  frozenWidth: number | null;
  onActivate: () => void;
  onKeep: () => void;
  onClose: () => void;
  /** 点标签上的 ✕：带上这个标签当时的宽度，好让剩下的先保持原宽 */
  onCloseByButton: (width: number) => void;
  onCloseOthers: () => void;
  onCloseRight: () => void;
  onTogglePin: () => void;
  onSplit: () => void;
  onOpenPage: () => void;
  onDragStart: (e: React.PointerEvent) => void;
}) {
  const { t } = useTranslation('page');
  const page = index.byRel.get(tab.rel);
  const label = labelOf?.(tab) ?? null;
  const title = label?.title ?? (tab.main ? mainTitle : page?.title ?? tab.rel);
  const hasRight = pane.tabs.slice(position + 1).some(item => !item.pinned);
  const reviewRel = label?.reviewRel ?? tab.rel;
  const pending = useWikiIndexStore(s => s.reviewStates.get(reviewRel) === 'dirty');

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(`[[${page?.title ?? pageTitleFromRel(tab.rel)}]]`);
      toast.success(t('tabs.copied'));
    } catch {
      toast.error(t('tabs.copyFailed'));
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger
        role="tab"
        aria-selected={active}
        title={label?.tooltip ?? tab.rel}
        data-tab-id={tab.id}
        // 切标签走 mousedown（与浏览器一致，按下就切）；拖动只从 pointerdown 起手，两者不打架
        onMouseDown={onActivate}
        onDoubleClick={onKeep}
        onPointerDown={tab.main ? undefined : onDragStart}
        style={{
          // 小块样式的「首页」按内容宽、永远不变：关标签后钉宽度只钉其余标签
          ...(frozenWidth && !(pills && tab.main) ? { width: frozenWidth, flexBasis: 'auto', flexShrink: 0 } : null),
          transform: offset ? `translateX(${offset}px)` : undefined,
          transition: animated ? 'transform 150ms ease' : undefined,
          zIndex: dragging ? 20 : undefined,
        }}
        className={cn(
          // 等宽：同一个基准宽、同样可缩，flex 按比例缩下来就一样宽；宿主标签、钉住的也一样（小块样式的「首页」按内容宽、不缩）
          pills && tab.main ? 'group relative shrink-0 grow-0' : 'group relative shrink grow-0 basis-[200px] min-w-[100px]',
          'flex items-center cursor-default select-none text-xs',
          // 顶行（主题工作区）照 Chrome：36 高、圆角 8、带类型图标，标签宽当容器量（✕ 窄了才藏）；小块样式 28 高、四角圆
          pills
            ? cn('h-7 gap-1.5 rounded-md', tab.main ? 'px-2.5' : '@container pl-2.5 pr-1.5')
            : topRow ? '@container h-9 gap-1.5 pl-2.5 pr-1.5 rounded-t-lg' : 'h-[30px] gap-1 pl-3 pr-1.5 rounded-t-md',
          !dragging && 'transition-colors',
          active
            ? (pills ? 'bg-foreground/[0.06] text-foreground' : 'bg-background text-foreground')
            : cn('text-muted-foreground hover:text-foreground', pills ? 'hover:bg-foreground/[0.04]' : 'hover:bg-foreground/[0.05]'),
          // 标签之间的细竖线（画在每个标签左缘，落在 2px 间隙正中）：第一个、选中的、悬停的、被拎起的不画，
          // 紧跟在选中 / 悬停标签后面的那个也不画——选中白底、悬停浅底已经自成一块。最后一个与「+」之间本就没有。小块样式不画
          !pills && "before:pointer-events-none before:absolute before:-left-[1.5px] before:h-4 before:w-px before:bg-foreground/15 before:content-['']",
          !pills && (topRow ? 'before:top-[10px]' : 'before:top-[7px]'),
          !pills && 'first:before:hidden aria-selected:before:hidden hover:before:hidden',
          !pills && '[[aria-selected=true]+&]:before:hidden [:hover+&]:before:hidden',
          dragging && 'before:hidden',
          // 跟手的那个浮在最上层，带一层投影表示它被拎起来了
          dragging && 'bg-background text-foreground shadow-[0_8px_22px_rgba(30,41,80,0.16)]',
        )}
      >
        {topRow && !pills && active && !dragging && (
          <>
            {/* design-token-exception: 脚的弧半径 = 脚的边长 8 */}
            <span aria-hidden className={cn(FOOT, '-left-2 bg-[radial-gradient(circle_at_0_0,transparent_7.5px,var(--background)_8px)]')} />
            <span aria-hidden className={cn(FOOT, '-right-2 bg-[radial-gradient(circle_at_100%_0,transparent_7.5px,var(--background)_8px)]')} />
          </>
        )}
        {topRow && label?.mark && <TabMarkIcon mark={label.mark} />}
        <span className={cn('flex-1 min-w-0 truncate', active && !topRow && 'font-semibold', tab.preview && !tab.pinned && 'italic')}>{title}</span>
        {!tab.main && pending && (
          <span aria-label={t('review.pending')} title={t('review.pending')} className={cn('size-1.5 shrink-0 rounded-full', REVIEW_DOT.dirty)} />
        )}
        {!tab.main && !tab.pinned && (
          <button
            aria-label={t('tabs.closeNamed', { title })}
            title={t('tabs.close')}
            onMouseDown={e => e.stopPropagation()}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              e.stopPropagation();
              const tabEl = e.currentTarget.closest<HTMLElement>('[role="tab"]');
              onCloseByButton(tabEl?.getBoundingClientRect().width ?? 0);
            }}
            className={cn(
              'size-4 shrink-0 flex items-center justify-center text-muted-foreground',
              // 用 visibility 而不是 display：出不出 ✕ 标签宽度都不变。顶行常驻，窄到 120 以下只留当前标签的
              pills
                ? cn('rounded-full', !active && 'invisible group-hover:visible focus-visible:visible')
                : topRow
                ? cn('rounded-full', !active && '@max-[120px]:invisible @max-[120px]:group-hover:visible')
                : 'rounded-xs invisible group-hover:visible focus-visible:visible',
              'hover:bg-border hover:text-foreground',
            )}
          >
            <X className="size-2.5" />
          </button>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={!!tab.main} onClick={onClose}>{t('tabs.close')}</ContextMenuItem>
        <ContextMenuItem disabled={pane.tabs.length < 2} onClick={onCloseOthers}>{t('tabs.closeOthers')}</ContextMenuItem>
        <ContextMenuItem disabled={!hasRight} onClick={onCloseRight}>{t('tabs.closeRight')}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!!tab.main} onClick={onTogglePin}>{tab.pinned ? t('tabs.unpin') : t('tabs.pin')}</ContextMenuItem>
        <ContextMenuItem disabled={!!tab.main} onClick={onSplit}>{split ? t('tabs.moveToOtherPane') : t('tabs.openSplit')}</ContextMenuItem>
        {pageActions && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={!!tab.main} onClick={onOpenPage}>{t('tabs.openHere')}</ContextMenuItem>
            <ContextMenuItem onClick={() => void copyLink()}>{t('tabs.copyLink')}</ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function NavButton({ label, disabled, onClick, children }: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="self-center size-6 shrink-0 flex items-center justify-center rounded-sm text-fg-2 transition-colors hover:bg-background hover:text-foreground disabled:text-fg-5 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}
