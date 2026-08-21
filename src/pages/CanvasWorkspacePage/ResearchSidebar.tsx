/**
 * ResearchSidebar — 研究侧栏（阅读栏）
 *
 * 左栏只承载阅读：没开书时宽度 0、完全不占位；开书时用用户拖定的阅读宽度（默认 460px），
 * 壳层接管开合与宽度，ReaderDrawer 只当内容（内部逻辑不变）。
 *  - 阅读区宽度锁在拖定值上，不随壳层宽度过渡变化，epub 分栏排版不会被重排。
 *  - 大纲已从左栏下线（「生成文章」入口搬到画布右上角工具行）。
 *
 * 放大态（maximized）：阅读栏铺满整个画布主体，画布被盖在下面——注意是「盖」不是「挤」。
 * 阅读区那个 DOM 节点原地从「侧栏内的一条」变成「相对主体容器 inset-0 的一层」，
 * 节点身份不变，React 不会重挂：EPUB 只经历一次 resize（和拖宽同类），不会重新渲染丢位置；
 * 画布自身的尺寸也全程没变过，React Flow 不会因为被压成 0 宽而乱掉视口。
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
  /** 放大态：阅读栏铺满主体、盖住画布；此时不占流内宽度，也不给拖宽手柄 */
  maximized: boolean;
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
  readerOpen, maximized, reader, readerWidth, resizing,
  onResize, onCommit, onReset, onActiveChange, clamp,
}: ResearchSidebarProps) {
  const readerPaneWidth = clamp(readerWidth);
  const readerActive = isReaderTabActive(readerOpen);
  // 放大态不占流内宽度：整条侧栏收成 0，阅读区改由 inset-0 那一层铺满主体
  const sidebarWidth = maximized ? 0 : researchSidebarWidth(readerActive, readerPaneWidth);

  return (
    <>
      <div
        className={cn(
          'flex shrink-0 flex-col bg-background',
          // 放大态要让阅读区那一层溢出到侧栏之外（盖住画布），故此时不能裁
          !maximized && 'overflow-hidden',
          !resizing && 'transition-[width] duration-300 ease-out',
        )}
        style={{ width: sidebarWidth }}
      >
        {/* 放大态去掉 relative：阅读区那一层的定位基准上交给主体容器（bodyRef），才能铺满两栏 */}
        <div className={cn('min-h-0 flex-1', !maximized && 'relative', resizing && 'pointer-events-none')}>
          {readerOpen && (
            <div
              className={cn(
                maximized
                  // z-40 压过画布右上角那行工具（z-30）：放大读书时它们不该浮在正文上
                  ? 'absolute inset-0 z-40 bg-background'
                  : 'absolute inset-y-0 left-0',
              )}
              style={maximized ? undefined : { width: readerPaneWidth }}
            >
              {reader}
            </div>
          )}
        </div>
      </div>

      {/* 拖宽手柄：只在阅读开着、且没放大时给 */}
      {readerActive && !maximized && (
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
