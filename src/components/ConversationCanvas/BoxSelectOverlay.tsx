/**
 * BoxSelectOverlay —— 框选的浮层 chrome（BEV-333 · 框选定稿 PR1）
 *
 * ① 武装态顶部提示条；
 * ② 拖框中的选框矩形（accent 描边 + 淡底）；
 * ③ 方案 A 贴边工具条（选区上沿居中）：已选计数 + 「成簇 / 删除 / 取消」。
 * 「框选」按钮本身拆成 BoxSelectButton（无定位、纯视觉），由 CanvasInner 的右上工具行摆位。
 * 纯展示组件：状态与回调全部来自 useBoxSelect，经 CanvasInner 注入。
 */
import { BoxSelect, FolderPlus, Trash2, X } from 'lucide-react';
import type { BoxSelectResult } from './hooks/useBoxSelect';

/** 右上工具行里的「框选」按钮（一次性模式开关）；定位交给容器，这里只管视觉。 */
export function BoxSelectButton({ armed, setArmed }: {
  armed: boolean;
  setArmed: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      title={armed ? '框选中：拖拽圈选，Esc 退出' : '框选（或按住 Shift 拖拽）'}
      onClick={() => setArmed(!armed)}
      className={
        'flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium shadow-sm backdrop-blur transition-colors ' +
        (armed
          ? 'border-[var(--canvas-accent)] bg-[var(--canvas-accent)] text-white'
          : 'border-[var(--canvas-node-bd)] bg-background/90 text-foreground hover:bg-accent')
      }
    >
      <BoxSelect className="h-3.5 w-3.5" strokeWidth={1.75} /> 框选
    </button>
  );
}

export function BoxSelectOverlay(props: {
  enabled: boolean;
  armed: boolean;
  marquee: { x: number; y: number; w: number; h: number } | null;
  result: BoxSelectResult | null;
  clearResult: () => void;
  confirmFormCluster: () => void;
  confirmBatchDelete: () => void;
}) {
  const { enabled, armed, marquee, result, clearResult, confirmFormCluster, confirmBatchDelete } = props;
  if (!enabled) return null;
  const noteCount = result?.noteClusterIds.length ?? 0;

  return (
    <>
      {/* 武装态提示条 */}
      {armed && !marquee && (
        <div className="pointer-events-none absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3.5 py-1.5 text-[13px] font-medium text-[var(--canvas-accent-title)] shadow-sm backdrop-blur">
          拖拽圈选（节点碰到即选、簇要整块圈进）· Esc 退出
        </div>
      )}

      {/* 拖框中的选框 */}
      {marquee && (
        <div
          className="pointer-events-none absolute z-30 rounded-sm border border-[var(--canvas-accent)]"
          style={{
            left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h,
            background: 'color-mix(in srgb, var(--canvas-accent) 8%, transparent)',
          }}
        />
      )}

      {/* 方案 A：工具条贴住选中项包围盒上沿，点外 / Esc 关闭并清选中。 */}
      {result && (
        <>
          <div className="absolute inset-0 z-30" onPointerDown={clearResult} />
          <div
            role="toolbar"
            aria-label="选中项操作"
            className="absolute z-40 flex min-h-10 w-max -translate-x-1/2 -translate-y-full flex-nowrap items-center gap-1 whitespace-nowrap rounded-xl border border-border bg-popover p-1.5 shadow-lg"
            style={{ left: result.menuX, top: result.menuY }}
          >
            <span className="whitespace-nowrap px-2 text-xs font-medium text-foreground">
              已选 {result.islandIds.size} 项
            </span>
            <span className="mx-0.5 h-5 w-px shrink-0 bg-border" />
            {!result.hasClusterIsland ? (
              <button
                type="button"
                disabled={noteCount < 2}
                onClick={confirmFormCluster}
                className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--canvas-accent)] px-2.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
              >
                <FolderPlus className="h-3.5 w-3.5" /> 成簇
              </button>
            ) : null}
            <button
              type="button"
              onClick={confirmBatchDelete}
              className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium text-destructive hover:bg-destructive/10"
            >
              <Trash2 className="h-3.5 w-3.5" /> 删除
            </button>
            <button
              type="button"
              onClick={clearResult}
              className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" /> 取消
            </button>
          </div>
        </>
      )}
    </>
  );
}
