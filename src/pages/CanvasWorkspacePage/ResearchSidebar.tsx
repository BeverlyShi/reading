/**
 * ResearchSidebar — 阅读栏外壳（贴边 / 浮窗 / 放大 三态）
 *
 * 左栏只承载阅读：没开书时宽度 0、完全不占位；开书时用用户拖定的阅读宽度（默认 460px），
 * 壳层接管开合与尺寸，ReaderDrawer 只当内容（内部逻辑不变）。
 *  - 阅读区宽度锁在拖定值上，不随壳层宽度过渡变化，epub 分栏排版不会被重排。
 *  - 大纲已从左栏下线（「生成文章」入口搬到画布右上角工具行）。
 *
 * 三态一律是同一个 DOM 节点换 class/style，绝不换父节点：
 *  - docked：贴在内容库侧栏右边的一条，真实挤窄画布（图 2 那个位置，也是默认）
 *  - float：浮在画布上的一扇窗，位置尺寸都由用户拖定（几何见 readerPlacement.ts）
 *  - maximized：铺满整个画布主体，画布被盖在下面
 * 节点身份不变，React 就不会重挂：EPUB 只经历一次 resize（和拖宽同类），不会重新渲染丢位置；
 * 画布自身的尺寸也全程没变过，React Flow 不会因为被压成 0 宽而乱掉视口。
 * 后两态要让阅读区溢出到侧栏之外，所以此时外层不裁剪、内层不做定位基准——定位基准上交给
 * 画布主体容器（CanvasWorkspacePage 的 bodyRef，它是 relative）。
 */

import { cn } from '@/lib/utils';
import { ResizeHandle } from '@/components/ResizeHandle';
import type { ReaderFloat } from './readerPlacement';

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
  /** 放大态：阅读栏铺满主体、盖住画布 */
  maximized: boolean;
  /** 浮窗态：阅读栏浮在画布上，不占流内宽度 */
  floating: boolean;
  /** 浮窗几何（容器局部坐标） */
  float: ReaderFloat;
  /** 拖窗中：关掉过渡动画，并禁掉阅读区指针事件（EPUB 是 iframe，会吞掉 mousemove） */
  dragging: boolean;
  /** 拖窗已进左边缘带：渲染吸附幽灵栏，预告「松手贴回左栏」 */
  snapping: boolean;
  /** 阅读面板内容（ReaderDrawer） */
  reader: React.ReactNode;
  readerWidth: number;
  resizing: boolean;
  onResize: (width: number) => void;
  onCommit: () => void;
  onReset: () => void;
  onActiveChange: (resizing: boolean) => void;
  clamp: (width: number) => number;
  /** 浮窗尺寸拖拽（过程中只改内存，松手 onFloatCommit 落库；双击 onFloatReset 复位） */
  onFloatResize: (patch: { w?: number; h?: number }) => void;
  onFloatCommit: () => void;
  onFloatReset: () => void;
}

export function ResearchSidebar({
  readerOpen, maximized, floating, float, dragging, snapping,
  reader, readerWidth, resizing,
  onResize, onCommit, onReset, onActiveChange, clamp,
  onFloatResize, onFloatCommit, onFloatReset,
}: ResearchSidebarProps) {
  const readerPaneWidth = clamp(readerWidth);
  const readerActive = isReaderTabActive(readerOpen);
  // 只有贴边态占流内宽度；浮窗 / 放大都是盖在画布上的一层
  const docked = !maximized && !floating;
  const sidebarWidth = docked ? researchSidebarWidth(readerActive, readerPaneWidth) : 0;
  const inert = resizing || dragging;

  return (
    <>
      <div
        className={cn(
          'flex shrink-0 flex-col bg-background',
          // 浮窗 / 放大要让阅读区那一层溢出到侧栏之外，故此时不能裁
          docked && 'overflow-hidden',
          !inert && 'transition-[width] duration-300 ease-out',
        )}
        style={{ width: sidebarWidth }}
      >
        {/* 只有贴边态以自身为定位基准；另两态的基准上交给画布主体容器，才能盖到画布上去 */}
        <div className={cn('min-h-0 flex-1', docked && 'relative', inert && 'pointer-events-none')}>
          {readerOpen && (
            <div
              className={cn(
                'absolute',
                // z-40 压过画布右上角那行工具（z-30）：读书时它们不该浮在正文上
                maximized && 'inset-0 z-40 bg-background',
                floating && 'z-40 overflow-hidden rounded-2xl border border-border/60 bg-background',
                docked && 'inset-y-0 left-0',
                !inert && floating && 'transition-shadow duration-200',
              )}
              style={
                maximized ? undefined
                  : floating
                    ? {
                      left: float.x, top: float.y, width: float.w, height: float.h,
                      boxShadow: 'var(--agent-panel-shadow)',
                    }
                    : { width: readerPaneWidth }
              }
            >
              {reader}

              {/* 浮窗尺寸手柄：钉死的是左上角（拖标题栏才动它），自由边是右沿与下沿，
                  故手柄挂右 / 下 / 右下角。零占位，命中区靠手柄自带的 ±8px 隐形区。
                  夹取交给 useReaderPlacement.setFloatSize 统一做，这里给恒等 clamp，
                  免得撞上 ResizeHandle 默认那把 280~560 的尺子把浮窗按死在 560。 */}
              {floating && !maximized && (
                <>
                  <ResizeHandle
                    panel="left"
                    className="absolute inset-y-0 right-0 w-0"
                    width={float.w}
                    onResize={w => onFloatResize({ w })}
                    onCommit={onFloatCommit}
                    onReset={onFloatReset}
                    onActiveChange={onActiveChange}
                    clamp={w => w}
                  />
                  <ResizeHandle
                    axis="y"
                    edge="bottom"
                    panel="left"
                    className="absolute inset-x-0 bottom-0 h-0"
                    width={float.w}
                    height={float.h}
                    onResize={w => onFloatResize({ w })}
                    onResizeHeight={h => onFloatResize({ h })}
                    onCommit={onFloatCommit}
                    onReset={onFloatReset}
                    onActiveChange={onActiveChange}
                    clampHeight={h => h}
                  />
                  <ResizeHandle
                    axis="both"
                    edge="bottom"
                    panel="left"
                    className="absolute bottom-0 right-0"
                    width={float.w}
                    height={float.h}
                    onResize={w => onFloatResize({ w })}
                    onResizeHeight={h => onFloatResize({ h })}
                    onCommit={onFloatCommit}
                    onReset={onFloatReset}
                    onActiveChange={onActiveChange}
                    clamp={w => w}
                    clampHeight={h => h}
                  />
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 拖宽手柄：只有贴边态给（浮窗有自己的三个手柄，放大态没得拖） */}
      {readerActive && docked && (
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

      {/* 吸附幽灵栏：与贴回去之后的那条同宽，预览才不骗人 */}
      {snapping && (
        <div
          aria-hidden
          className={cn(
            'absolute inset-y-0 left-0 z-50 grid place-items-center pointer-events-none select-none',
            'rounded-2xl border-2 border-dashed border-[var(--canvas-accent)] bg-[var(--canvas-accent-tint)]/90',
            'text-[12px] font-semibold text-[var(--canvas-accent)]',
          )}
          style={{ width: readerPaneWidth }}
        >
          松手贴回左栏
        </div>
      )}
    </>
  );
}
