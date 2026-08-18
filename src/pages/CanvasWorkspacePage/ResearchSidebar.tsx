/**
 * ResearchSidebar — 研究侧栏（阅读抽屉）
 *
 * 左栏只承载阅读：没开书时宽度 0、完全不占位；开书时用用户拖定的阅读宽度（默认 460px），
 * 壳层接管开合与宽度，ReaderDrawer 只当内容（内部逻辑不变）。
 *  - 阅读区宽度锁在拖定值上，不随壳层宽度过渡变化，epub 分栏排版不会被重排。
 *  - 大纲已从左栏下线（「生成文章」入口搬到画布右上角工具行）。
 */

import { cn } from '@/lib/utils';
import { ResizeHandle } from '@/components/ResizeHandle';

/** 阅读打开时的默认侧栏宽度（PRD 12.2；用户拖过就以拖定的为准）。 */
export const READER_TAB_WIDTH = 460;

/** 阅读是否当前占屏（左栏只剩阅读，开着就是它）。 */
export function isReaderTabActive(readerOpen: boolean): boolean {
  return readerOpen;
}

/** 侧栏当前实际宽度。画布侧要跟着它做「面板改宽不晃」的补偿，故口径只此一处。 */
export function researchSidebarWidth(readerActive: boolean, readerWidth: number): number {
  return readerActive ? readerWidth : 0;
}

interface ResearchSidebarProps {
  /** 阅读面板是否打开中（关着 → 侧栏收成 0） */
  readerOpen: boolean;
  /** 阅读面板内容（ReaderDrawer） */
  reader: React.ReactNode;
  readerWidth: number;
  resizing: boolean;
  onResize: (width: number) => void;
  onCommit: () => void;
  onReset: () => void;
  onActiveChange: (resizing: boolean) => void;
  clamp: (width: number) => number;
}

export function ResearchSidebar({
  readerOpen, reader, readerWidth, resizing,
  onResize, onCommit, onReset, onActiveChange, clamp,
}: ResearchSidebarProps) {
  const readerPaneWidth = clamp(readerWidth);
  const readerActive = isReaderTabActive(readerOpen);
  const sidebarWidth = researchSidebarWidth(readerActive, readerPaneWidth);

  return (
    <>
      <div
        className={cn(
          'flex shrink-0 flex-col overflow-hidden bg-background',
          !resizing && 'transition-[width] duration-300 ease-out',
        )}
        style={{ width: sidebarWidth }}
      >
        <div className={cn('relative min-h-0 flex-1', resizing && 'pointer-events-none')}>
          {readerOpen && (
            <div className="absolute inset-y-0 left-0" style={{ width: readerPaneWidth }}>
              {reader}
            </div>
          )}
        </div>
      </div>

      {/* 拖宽手柄：只在阅读开着时给 */}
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
