/**
 * TabStrip — 一栏顶部的标签条（浏览器式标签页）
 *
 * 左边 ← → 按当前标签自己的历史走，中间是标签，分屏时右端多一个「关闭此栏」。
 * 视觉照浏览器：当前标签是一张有底色有边框、底边缺一道口子与下方内容卡片连成一体的卡片；
 * 非当前标签之间插一道竖分隔线（挨着当前标签的那两道不画，免得跟卡片边框撞在一起），悬停浅底色。
 * 标签宽度在 120–220 之间摊，摊不下就压到下限并让标签条横向滚，不换行。
 *
 * 拖动排序（手势在 useTabDrag）：被拖的那个跟着指针平移并提到最上层，其余按落点用 transform
 * 滑开让位（150ms），松手才真正派 reorder / moveToPane —— 拖动中不动状态，React 只在收尾时重排，
 * 肉眼看不出跳变。让位的落点与 reducer 用同一只 insertIndex 算，钉住区与未钉住区不互相插队。
 * 拖动中把竖分隔线收起来：让位是整块平移，分隔线跟着跑会露馅。
 *
 * 右键菜单六项走 ui/context-menu；主题标签只是不能关、不能钉、不能拖，右键照样能复制链接。
 */

import { ChevronLeft, ChevronRight, Pin, X } from 'lucide-react';
import { toast } from 'sonner';
import { pageTitleFromRel } from '@/services/wiki/refClipboard';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { insertIndex, type Pane, type PageTab } from './pageTabs';
import type { TabDragState } from './useTabDrag';
import { typeDotClass } from './wikiVisuals';

export function TabStrip({
  pane, index, drag, split, onActivate, onClose, onCloseOthers, onCloseRight, onTogglePin,
  onSplit, onDragStart, onBack, onForward, onClosePane,
}: {
  pane: Pane;
  index: WikiIndex;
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
    ? insertIndex(rest, drag.pinned, drag.target.index)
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
    <div className="h-9 shrink-0 flex items-stretch gap-1 border-b border-border">
      <div className="shrink-0 flex items-center gap-0.5 pb-1">
        <NavButton label="后退" disabled={!active || active.cursor === 0} onClick={onBack}>
          <ChevronLeft className="h-4 w-4" />
        </NavButton>
        <NavButton label="前进" disabled={!active || active.cursor >= active.history.length - 1} onClick={onForward}>
          <ChevronRight className="h-4 w-4" />
        </NavButton>
      </div>
      <div
        role="tablist"
        aria-label="页面标签"
        data-tab-strip={pane.id}
        className="flex-1 min-w-0 flex items-stretch overflow-x-auto"
      >
        {pane.tabs.map((tab, i) => {
          const previous = pane.tabs[i - 1];
          return (
            <div key={tab.id} className="contents">
              {!drag && previous && previous.id !== pane.activeId && tab.id !== pane.activeId && (
                <span className="shrink-0 self-center w-px h-3.5 bg-border" />
              )}
              <Tab
                tab={tab}
                index={index}
                pane={pane}
                position={i}
                split={split}
                active={tab.id === pane.activeId}
                dragging={drag?.tabId === tab.id}
                offset={drag?.tabId === tab.id ? drag.dx : shiftOf(i)}
                animated={!!drag && drag.tabId !== tab.id}
                onActivate={() => onActivate(tab.id)}
                onClose={() => onClose(tab.id)}
                onCloseOthers={() => onCloseOthers(tab.id)}
                onCloseRight={() => onCloseRight(tab.id)}
                onTogglePin={() => onTogglePin(tab.id)}
                onSplit={() => onSplit(tab.id)}
                onDragStart={e => onDragStart(e, tab, pane.id)}
              />
            </div>
          );
        })}
      </div>
      {onClosePane && (
        <div className="shrink-0 flex items-center pb-1">
          <NavButton label="关闭此栏" onClick={onClosePane}>
            <X className="h-4 w-4" />
          </NavButton>
        </div>
      )}
    </div>
  );
}

function Tab({
  tab, index, pane, position, active, split, dragging, offset, animated,
  onActivate, onClose, onCloseOthers, onCloseRight, onTogglePin, onSplit, onDragStart,
}: {
  tab: PageTab;
  index: WikiIndex;
  pane: Pane;
  position: number;
  active: boolean;
  split: boolean;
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
  onDragStart: (e: React.PointerEvent) => void;
}) {
  const page = index.byRel.get(tab.rel);
  const title = page?.title ?? tab.rel;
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
        title={tab.rel}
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
          'group relative shrink-0 grow basis-[180px] min-w-[120px] max-w-[220px]',
          'flex items-center gap-1.5 pl-2.5 pr-1.5 rounded-t-md text-[12px] cursor-default select-none',
          !dragging && 'transition-colors',
          // 当前标签比标签条多探出 1px：那道边框正好盖掉底线，与下方卡片连成一体
          active
            ? '-mb-px border border-border border-b-transparent bg-card text-foreground'
            : 'mb-px text-muted-foreground hover:bg-muted',
          // 跟手的那个浮在最上层，带一点阴影表示它被拎起来了
          dragging && 'shadow-md bg-card text-foreground',
          // 主题标签只放得下点 + 短名 + 钉子，不用留 ✕ 的位
          tab.main && 'basis-[140px] min-w-[96px] max-w-[160px]',
        )}
      >
        {page && <span className={cn(typeDotClass(page.type), 'shrink-0')} />}
        <span className="flex-1 min-w-0 truncate">{title}</span>
        {tab.main || tab.pinned ? (
          <Pin
            className="h-3 w-3 shrink-0 text-muted-foreground"
            aria-label={tab.main ? '主题页固定在这里' : `${title} 已钉住`}
          />
        ) : (
          <button
            aria-label={`关闭 ${title}`}
            title="关闭"
            onMouseDown={e => e.stopPropagation()}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); onClose(); }}
            className={cn(
              'w-[18px] h-[18px] shrink-0 flex items-center justify-center rounded-sm transition-opacity',
              'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-border/70',
              active && 'opacity-100',
            )}
          >
            <X className="h-3 w-3" />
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
      className="w-[26px] h-[26px] shrink-0 flex items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
    >
      {children}
    </button>
  );
}
