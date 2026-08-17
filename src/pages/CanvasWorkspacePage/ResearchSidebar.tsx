/**
 * ResearchSidebar — 研究侧栏 Tab 壳（大纲 2.0 · 阶段 3b 第一批）
 *
 * 左栏统一为「研究侧栏」：固定「大纲」Tab + 单实例「阅读 · 文档名」Tab（PRD 12.2）。
 *  - 大纲固定、不可关；阅读可关，关掉自动回大纲，再次打开阅读只激活同一个 Tab、不累积标签。
 *  - 宽度：大纲激活 304px；阅读激活用用户拖定的阅读宽度（默认 460px），壳层接管开合与宽度，
 *    ReaderDrawer 只当 Tab 内容（内部逻辑不变）。
 *  - 两个 Tab 恒挂载、切 Tab 只切可见性（visibility），滚动位置 / 展开状态 / 阅读位置都不丢；
 *    阅读区宽度不随侧栏宽度变化，epub 分栏排版不会因为切 Tab 被重排。
 *  - 单书镜头没有大纲：不渲 Tab 栏，退化成今天的阅读抽屉。
 */

import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ResizeHandle } from '@/components/ResizeHandle';
import { OutlinePanel } from '@/components/ConversationCanvas/OutlinePanel';

/** 大纲激活时的侧栏宽度（PRD 12.2 / DESIGN_SPEC §3）。 */
export const OUTLINE_TAB_WIDTH = 304;
/** 阅读激活时的默认侧栏宽度（PRD 12.2；用户拖过就以拖定的为准）。 */
export const READER_TAB_WIDTH = 460;

export type ResearchSidebarTab = 'outline' | 'reader';

/** 阅读 Tab 是否当前占屏（单书镜头没有大纲 Tab，开着阅读就恒是它）。 */
export function isReaderTabActive(
  showOutline: boolean, activeTab: ResearchSidebarTab, readerOpen: boolean,
): boolean {
  return readerOpen && (activeTab === 'reader' || !showOutline);
}

/** 侧栏当前实际宽度。画布侧要跟着它做「面板改宽不晃」的补偿，故口径只此一处。 */
export function researchSidebarWidth(
  showOutline: boolean, readerActive: boolean, readerWidth: number,
): number {
  if (readerActive) return readerWidth;
  return showOutline ? OUTLINE_TAB_WIDTH : 0;
}

interface ResearchSidebarProps {
  /** 有没有大纲（主题镜头有；单书镜头无 → 不渲 Tab 栏） */
  showOutline: boolean;
  activeTab: ResearchSidebarTab;
  onTabChange: (tab: ResearchSidebarTab) => void;
  /** 阅读 Tab 是否存在（= 阅读面板打开中） */
  readerOpen: boolean;
  /** 阅读 Tab 标题里的文档名 */
  readerTitle: string;
  /** 阅读 Tab 的内容（ReaderDrawer） */
  reader: React.ReactNode;
  readerWidth: number;
  resizing: boolean;
  onCloseReader: () => void;
  onResize: (width: number) => void;
  onCommit: () => void;
  onReset: () => void;
  onActiveChange: (resizing: boolean) => void;
  clamp: (width: number) => number;
}

export function ResearchSidebar({
  showOutline, activeTab, onTabChange, readerOpen, readerTitle, reader,
  readerWidth, resizing, onCloseReader, onResize, onCommit, onReset, onActiveChange, clamp,
}: ResearchSidebarProps) {
  const readerPaneWidth = clamp(readerWidth);
  const readerActive = isReaderTabActive(showOutline, activeTab, readerOpen);
  // 侧栏宽度：阅读激活 → 阅读宽度；否则大纲宽度；单书镜头且没在读 → 收成 0（今天的抽屉行为）
  const sidebarWidth = researchSidebarWidth(showOutline, readerActive, readerPaneWidth);

  return (
    <>
      <div
        className={cn(
          'flex shrink-0 flex-col overflow-hidden bg-background',
          !resizing && 'transition-[width] duration-300 ease-out',
        )}
        style={{ width: sidebarWidth }}
      >
        {showOutline && (
          <div className="flex h-11 shrink-0 items-stretch gap-1 border-b border-border px-1.5">
            <SidebarTab
              active={!readerActive}
              onClick={() => onTabChange('outline')}
              label="大纲"
            />
            {readerOpen && (
              <SidebarTab
                active={readerActive}
                onClick={() => onTabChange('reader')}
                label={`阅读 · ${readerTitle}`}
                onClose={onCloseReader}
              />
            )}
          </div>
        )}

        {/* 两个 Tab 恒挂载：非激活的一侧收起但不卸载（保留布局与滚动位置，不触发重排）。
            ⚠️ 光靠 visibility:hidden 收不住 epub —— epubjs 的 IframeView.show() 会给它的
            view 元素和 iframe 直接打上内联 visibility:visible（epubjs/src/managers/views/
            iframe.js），而 CSS 的 visibility 本就允许后代自己显形、反盖祖先的 hidden，于是
            切到大纲后书的封面页还挂在大纲上。opacity-0 才是硬的：它把整棵子树当一组来合成，
            后代无论写什么内联样式都翻不了案，同时不改盒模型 → 阅读位置与 epub 分栏都不丢。
            三者各司其职：opacity-0 管看不见、pointer-events-none 管透明层不吃点击
            （两个面板绝对定位叠在一起）、invisible 管移出可聚焦与无障碍树。 */}
        <div className={cn('relative min-h-0 flex-1', resizing && 'pointer-events-none')}>
          {showOutline && (
            <div
              className={cn(
                'absolute inset-y-0 left-0',
                readerActive && 'invisible opacity-0 pointer-events-none',
              )}
              style={{ width: OUTLINE_TAB_WIDTH }}
            >
              <OutlinePanel />
            </div>
          )}
          {readerOpen && (
            <div
              className={cn(
                'absolute inset-y-0 left-0',
                !readerActive && 'invisible opacity-0 pointer-events-none',
              )}
              style={{ width: readerPaneWidth }}
            >
              {reader}
            </div>
          )}
        </div>
      </div>

      {/* 拖宽手柄：只在阅读激活时给（大纲宽度按 PRD 固定，不参与拖拽） */}
      {readerActive && (
        <ResizeHandle
          panel="left"
          width={readerWidth}
          onResize={onResize}
          onCommit={onCommit}
          onReset={onReset}
          onActiveChange={onActiveChange}
          clamp={clamp}
        />
      )}
    </>
  );
}

function SidebarTab({ active, label, onClick, onClose }: {
  active: boolean;
  label: string;
  onClick: () => void;
  onClose?: () => void;
}) {
  return (
    <div
      className={cn(
        'relative flex min-w-0 items-center self-center rounded-md',
        active ? 'bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent-title)]' : 'text-muted-foreground hover:bg-muted',
      )}
    >
      <button
        type="button"
        onClick={onClick}
        title={label}
        className={cn('max-w-[220px] truncate px-2.5 py-1 text-[13px] font-medium', onClose && 'pr-1')}
      >
        {label}
      </button>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          title="关闭阅读"
          className="mr-1 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}
