/**
 * TabStrip — 一栏顶部的标签条（浏览器式标签页）
 *
 * 左边 ← → 按当前标签自己的历史走，中间是标签，分屏时右端多一个「关闭此栏」。
 * 视觉照浏览器：当前标签是一张有底色有边框、底边缺一道口子与下方内容卡片连成一体的卡片；
 * 非当前标签之间插一道竖分隔线（挨着当前标签的那两道不画，免得跟卡片边框撞在一起），悬停浅底色。
 * 标签宽度在 120–220 之间摊，摊不下就压到下限并让标签条横向滚，不换行。
 *
 * 这一批只做单栏，拖拽排序 / 右键菜单 / 分屏交互在下一批往同一组动作上接。
 */

import { ChevronLeft, ChevronRight, Pin, X } from 'lucide-react';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import type { Pane, PageTab } from './pageTabs';
import { typeDotClass } from './wikiVisuals';

export function TabStrip({ pane, index, onActivate, onClose, onBack, onForward, onClosePane }: {
  pane: Pane;
  index: WikiIndex;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onBack: () => void;
  onForward: () => void;
  /** 仅分屏时给：点了关掉这一栏全部标签 */
  onClosePane?: () => void;
}) {
  const active = pane.tabs.find(tab => tab.id === pane.activeId);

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
      <div role="tablist" aria-label="页面标签" className="flex-1 min-w-0 flex items-stretch overflow-x-auto">
        {pane.tabs.map((tab, i) => {
          const previous = pane.tabs[i - 1];
          return (
            <div key={tab.id} className="contents">
              {previous && previous.id !== pane.activeId && tab.id !== pane.activeId && (
                <span className="shrink-0 self-center w-px h-3.5 bg-border" />
              )}
              <Tab
                tab={tab}
                index={index}
                active={tab.id === pane.activeId}
                onActivate={() => onActivate(tab.id)}
                onClose={() => onClose(tab.id)}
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

function Tab({ tab, index, active, onActivate, onClose }: {
  tab: PageTab;
  index: WikiIndex;
  active: boolean;
  onActivate: () => void;
  onClose: () => void;
}) {
  const page = index.byRel.get(tab.rel);
  const title = page?.title ?? tab.rel;

  return (
    <div
      role="tab"
      aria-selected={active}
      title={tab.rel}
      onMouseDown={onActivate}
      className={cn(
        'group relative shrink-0 grow basis-[180px] min-w-[120px] max-w-[220px]',
        'flex items-center gap-1.5 pl-2.5 pr-1.5 rounded-t-md text-[12px] cursor-default select-none transition-colors',
        // 当前标签比标签条多探出 1px：那道边框正好盖掉底线，与下方卡片连成一体
        active
          ? '-mb-px border border-border border-b-transparent bg-card text-foreground'
          : 'mb-px text-muted-foreground hover:bg-muted',
        // 主题标签只放得下点 + 短名 + 钉子，不用留 ✕ 的位
        tab.main && 'basis-[140px] min-w-[96px] max-w-[160px]',
      )}
    >
      {page && <span className={cn(typeDotClass(page.type), 'shrink-0')} />}
      <span className="flex-1 min-w-0 truncate">{title}</span>
      {tab.main ? (
        <Pin className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="主题页固定在这里" />
      ) : (
        <button
          aria-label={`关闭 ${title}`}
          title="关闭"
          onMouseDown={e => e.stopPropagation()}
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
    </div>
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
