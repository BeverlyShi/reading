/**
 * TabStrip — 一栏顶部的标签条（浏览器式标签页）
 *
 * 它是栏卡片的顶盖：38px 高、浅底、压一条底线，左边 ← → 按当前标签自己的历史走，中间是标签，
 * 分屏时右端多一个「关闭此栏」。尺寸全部照设计原型（views.css `.tabs .tab`）：标签 28px 高、最大宽 210、圆角 8、字号 12、类型点 6、
 * 间距 3；当前标签是白底 + 1px border + 一层极浅投影的小卡片，非当前标签透明底、文字六成灰、
 * 悬停才浮出底色与 ✕。
 *
 * **标签条绝不横向滚**：标签一律 `flex:0 1 auto` + `min-w-0`，位置不够就一起压、标题 truncate，
 * 压到极限也还剩类型点 + ✕（这两个不参与收缩）。滚动条一出现就说明这条已经不是标签条了。
 * 非当前标签之间那道 1px 竖线画在标签自己的 ::before 上（挨着当前标签的不画、拖动中不画），
 * 不占 flex 位——占位的话间距会随「画不画」忽宽忽窄。
 *
 * 拖动排序（手势在 useTabDrag）：被拖的那个跟着指针平移并提到最上层，其余按落点用 transform
 * 滑开让位（150ms），松手才真正派 reorder / moveToPane —— 拖动中不动状态，React 只在收尾时重排，
 * 肉眼看不出跳变。让位的落点与 reducer 用同一只 insertIndex 算，钉住区与未钉住区不互相插队。
 *
 * 右键菜单走 ui/context-menu；「在本页打开」「钉住」从原先的卡片栏头挪进来了——栏头已经撤掉，
 * 那两件事只剩这一个入口。宿主页标签（main）只是不能关、不能钉、不能拖，右键照样能复制链接。
 *
 * 主题页给 `hideMain`：宿主标签（主题概览）不画出来，标签条只放用户开的文档与原文，没开标签时
 * 这条仍在（留着前进后退），只是一个标签都没有。状态机不动——main 照旧存在、钉住、关不掉，
 * 「关掉最后一个标签落回 main」全靠它；藏掉之后 DOM 少一格，拖拽落点按 domIndexToTabIndex 补回来。
 */

import { ChevronLeft, ChevronRight, Pin, X } from 'lucide-react';
import { toast } from 'sonner';
import { pageTitleFromRel } from '@/services/wiki/refClipboard';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { domIndexToTabIndex, insertIndex, type Pane, type PageTab } from './pageTabs';
import type { TabDragState } from './useTabDrag';
import { typeDotClass } from './wikiVisuals';

/** 调用方自定的标签文案与类型点：主题工作区按「原文 · 书名」「概念 · 名称」这套规则起名 */
export interface TabLabel {
  title: string;
  /** 类型点的完整类名；不给就不出点（研究笔记只有图钉） */
  dot?: string;
  /** 悬停提示；不给就是 rel（主标签显示主题名，被截断时靠它看全名） */
  tooltip?: string;
}

export function TabStrip({
  pane, index, mainTitle, labelOf, hideMain, drag, split, onActivate, onClose, onCloseOthers, onCloseRight,
  onTogglePin, onSplit, onOpenPage, onDragStart, onBack, onForward, onClosePane,
}: {
  pane: Pane;
  index: WikiIndex;
  /** 宿主页标签（main）的标题由外壳给：输出页这类标题不在索引里的，只有调用方说了算 */
  mainTitle: string;
  /** 给了就按它起标签名；返回 null 的标签退回页面标题 */
  labelOf?: (tab: PageTab) => TabLabel | null;
  /** 主题页：宿主标签不画出来（状态机里照旧在） */
  hideMain?: boolean;
  /** 正在拖的标签（任一栏）：本栏据此算让位 */
  drag: TabDragState | null;
  /** 已经分屏：右键菜单那一项从「在右侧分屏打开」变成「移到另一栏」 */
  split: boolean;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onCloseOthers: (tabId: string) => void;
  onCloseRight: (tabId: string) => void;
  onTogglePin: (tabId: string) => void;
  /** 单栏时在右侧分出一栏放它；已分屏时移到另一栏 */
  onSplit: (tabId: string) => void;
  /** 在本页打开：离开标签工作区，整页跳到那一页 */
  onOpenPage: (rel: string) => void;
  onDragStart: (e: React.PointerEvent, tab: PageTab, paneId: string) => void;
  onBack: () => void;
  onForward: () => void;
  /** 仅分屏时给：点了关掉这一栏全部标签 */
  onClosePane?: () => void;
}) {
  const active = pane.tabs.find(tab => tab.id === pane.activeId);
  const from = drag && drag.paneId === pane.id ? pane.tabs.findIndex(tab => tab.id === drag.tabId) : -1;
  // 落点：拖到本栏标签条上才有，且要按钉住区夹一次——让位得停在松手后真正落的那一格
  const rest = drag ? pane.tabs.filter(tab => tab.id !== drag.tabId) : pane.tabs;
  const to = drag?.target?.kind === 'strip' && drag.target.paneId === pane.id
    ? insertIndex(rest, drag.pinned, domIndexToTabIndex(pane, drag.target.index, hideMain))
    : -1;

  /** 让位：拖动方向上被跨过的标签整体平移一个标签宽 */
  function shiftOf(i: number): number {
    if (!drag || to === -1 || i === from) return 0;
    if (from === -1) return i >= to ? drag.width : 0; // 从另一栏拖进来：插入位起往右让
    if (from < to && i > from && i <= to) return -drag.width;
    if (from > to && i >= to && i < from) return drag.width;
    return 0;
  }

  return (
    <div className="h-[38px] shrink-0 flex items-center gap-1 px-1.5 border-b border-border bg-muted/50">
      <NavButton label="后退" disabled={!active || active.cursor === 0} onClick={onBack}>
        <ChevronLeft className="h-4 w-4" />
      </NavButton>
      <NavButton label="前进" disabled={!active || active.cursor >= active.history.length - 1} onClick={onForward}>
        <ChevronRight className="h-4 w-4" />
      </NavButton>
      <span aria-hidden className="shrink-0 w-px h-[18px] mx-1 bg-border" />
      <div
        role="tablist"
        aria-label="页面标签"
        data-tab-strip={pane.id}
        className="flex-1 min-w-0 flex items-center gap-[3px] overflow-hidden"
      >
        {pane.tabs.map((tab, i) => {
          // 藏起来的宿主标签连 data-tab-id 都不留：拖拽命中判定数的就是它
          if (hideMain && tab.main) return null;
          // 左边那个被藏掉时不算邻居：分隔线得画在两个看得见的标签之间
          const before = pane.tabs[i - 1];
          const previous = before && hideMain && before.main ? undefined : before;
          return (
            <Tab
              key={tab.id}
              tab={tab}
              index={index}
              mainTitle={mainTitle}
              labelOf={labelOf}
              pane={pane}
              position={i}
              split={split}
              active={tab.id === pane.activeId}
              // 竖分隔线：两边都不是当前标签才画；拖动中整块在平移，画了会跟着跑
              divider={!drag && !!previous && previous.id !== pane.activeId && tab.id !== pane.activeId}
              dragging={drag?.tabId === tab.id}
              offset={drag?.tabId === tab.id ? drag.dx : shiftOf(i)}
              animated={!!drag && drag.tabId !== tab.id}
              onActivate={() => onActivate(tab.id)}
              onClose={() => onClose(tab.id)}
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
      {onClosePane && (
        <NavButton label="关闭此栏" onClick={onClosePane}>
          <X className="h-4 w-4" />
        </NavButton>
      )}
    </div>
  );
}

function Tab({
  tab, index, mainTitle, labelOf, pane, position, active, split, divider, dragging, offset, animated,
  onActivate, onClose, onCloseOthers, onCloseRight, onTogglePin, onSplit, onOpenPage, onDragStart,
}: {
  tab: PageTab;
  index: WikiIndex;
  mainTitle: string;
  labelOf?: (tab: PageTab) => TabLabel | null;
  pane: Pane;
  position: number;
  active: boolean;
  split: boolean;
  /** 左边那道竖分隔线画不画 */
  divider: boolean;
  /** 正被拖的就是这一个：跟手平移并提到最上层 */
  dragging: boolean;
  offset: number;
  /** 让位要带过渡，跟手的那个不带（否则追不上指针） */
  animated: boolean;
  onActivate: () => void;
  onClose: () => void;
  onCloseOthers: () => void;
  onCloseRight: () => void;
  onTogglePin: () => void;
  onSplit: () => void;
  onOpenPage: () => void;
  onDragStart: (e: React.PointerEvent) => void;
}) {
  const page = index.byRel.get(tab.rel);
  const label = labelOf?.(tab) ?? null;
  const title = label?.title ?? (tab.main ? mainTitle : page?.title ?? tab.rel);
  const dot = label ? label.dot : page ? typeDotClass(page.type) : undefined;
  const hasRight = pane.tabs.slice(position + 1).some(item => !item.pinned);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(`[[${page?.title ?? pageTitleFromRel(tab.rel)}]]`);
      toast.success('已复制');
    } catch {
      toast.error('复制失败');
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
        onPointerDown={tab.main ? undefined : onDragStart}
        style={{
          transform: offset ? `translateX(${offset}px)` : undefined,
          transition: animated ? 'transform 150ms ease' : undefined,
          zIndex: dragging ? 20 : undefined,
        }}
        className={cn(
          'group relative shrink basis-auto grow-0 min-w-0 max-w-[210px] h-7',
          'flex items-center gap-1.5 pl-[9px] pr-[5px] rounded-md text-[12px] cursor-default select-none border',
          !dragging && 'transition-colors',
          active
            ? 'border-border bg-card text-foreground font-medium shadow-[0_1px_2px_rgba(30,41,80,0.08)]'
            : 'border-transparent text-foreground/60 hover:bg-muted hover:text-foreground',
          // 分隔线画在 3px 间距的正中间，不占位：画不画都不改标签的宽和距
          divider && 'before:absolute before:-left-[2px] before:top-1/2 before:h-3.5 before:w-px before:-translate-y-1/2 before:bg-border',
          // 跟手的那个浮在最上层，投影加重一档表示它被拎起来了
          dragging && 'border-border bg-card text-foreground shadow-[0_8px_22px_rgba(30,41,80,0.16)]',
          // main 只放得下点 + 钉子 + 短名，不用留 ✕ 的位
          tab.main && 'max-w-[160px]',
        )}
      >
        {dot && <span className={dot} />}
        {(tab.main || tab.pinned) && (
          <Pin
            className="h-[11px] w-[11px] shrink-0 text-muted-foreground"
            aria-label={tab.main ? `${title} 固定在这里` : `${title} 已钉住`}
          />
        )}
        <span className="flex-1 min-w-0 truncate">{title}</span>
        {!tab.main && !tab.pinned && (
          <button
            aria-label={`关闭 ${title}`}
            title="关闭"
            onMouseDown={e => e.stopPropagation()}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); onClose(); }}
            className={cn(
              'w-4 h-4 shrink-0 flex items-center justify-center rounded-[4px] text-muted-foreground',
              'opacity-0 transition-opacity duration-[120ms] group-hover:opacity-100 focus-visible:opacity-100',
              'hover:bg-border hover:text-foreground',
              active && 'opacity-100',
            )}
          >
            <X className="h-[11px] w-[11px]" />
          </button>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={!!tab.main} onClick={onClose}>关闭</ContextMenuItem>
        <ContextMenuItem disabled={pane.tabs.length < 2} onClick={onCloseOthers}>关闭其他</ContextMenuItem>
        <ContextMenuItem disabled={!hasRight} onClick={onCloseRight}>关闭右侧标签</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!!tab.main} onClick={onTogglePin}>{tab.pinned ? '取消钉住' : '钉住'}</ContextMenuItem>
        <ContextMenuItem disabled={!!tab.main} onClick={onSplit}>{split ? '移到另一栏' : '在右侧分屏打开'}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!!tab.main} onClick={onOpenPage}>在本页打开</ContextMenuItem>
        <ContextMenuItem onClick={() => void copyLink()}>复制页面链接</ContextMenuItem>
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
      className="w-6 h-6 shrink-0 flex items-center justify-center rounded-sm text-foreground/70 transition-colors hover:bg-background hover:text-foreground disabled:text-foreground/20 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}
