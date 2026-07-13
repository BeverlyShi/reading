/**
 * BoxSelectOverlay —— 框选的全部浮层 chrome（BEV-333 · 框选定稿 PR1）
 *
 * ① 右上「框选」按钮（一次性模式开关，武装态高亮 + 顶部提示条）；
 * ② 拖框中的选框矩形（虚线 accent 描边 + 淡底）；
 * ③ 收尾跟手菜单（松手位置）：纯节点 → 「成簇」；删除类操作二期上线（置灰占位）。
 * 纯展示组件：状态与回调全部来自 useBoxSelect，经 CanvasInner 注入。
 */
import { BoxSelect } from 'lucide-react';
import type { BoxSelectResult } from './hooks/useBoxSelect';

export function BoxSelectOverlay(props: {
  enabled: boolean;
  armed: boolean;
  setArmed: (v: boolean) => void;
  marquee: { x: number; y: number; w: number; h: number } | null;
  result: BoxSelectResult | null;
  clearResult: () => void;
  confirmFormCluster: () => void;
  confirmBatchDelete: () => void;
}) {
  const { enabled, armed, setArmed, marquee, result, clearResult, confirmFormCluster, confirmBatchDelete } = props;
  if (!enabled) return null;
  const noteCount = result?.noteClusterIds.length ?? 0;

  return (
    <>
      {/* 右上「框选」按钮：一次性模式（大纲药丸在 right-3，本按钮居其左） */}
      <button
        type="button"
        title={armed ? '框选中：拖拽圈选，Esc 退出' : '框选（或按住 Shift 拖拽）'}
        onClick={() => setArmed(!armed)}
        className={
          'absolute right-24 top-3 z-30 flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium shadow-sm backdrop-blur transition-colors ' +
          (armed
            ? 'border-[var(--canvas-accent)] bg-[var(--canvas-accent)] text-white'
            : 'border-[var(--canvas-node-bd)] bg-background/90 text-foreground hover:bg-accent')
        }
      >
        <BoxSelect className="h-3.5 w-3.5" strokeWidth={1.75} /> 框选
      </button>

      {/* 武装态提示条 */}
      {armed && !marquee && (
        <div className="pointer-events-none absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3.5 py-1.5 text-[13px] font-medium text-[var(--canvas-accent-title)] shadow-sm backdrop-blur">
          拖拽圈选（节点碰到即选、簇要整块圈进）· Esc 退出
        </div>
      )}

      {/* 拖框中的选框 */}
      {marquee && (
        <div
          className="pointer-events-none absolute z-30 rounded-sm border border-dashed border-[var(--canvas-accent)]"
          style={{
            left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h,
            background: 'color-mix(in srgb, var(--canvas-accent) 8%, transparent)',
          }}
        />
      )}

      {/* 收尾跟手菜单（松手位置）。点外/Esc 关闭并清选中 */}
      {result && (
        <>
          <div className="absolute inset-0 z-30" onPointerDown={clearResult} />
          <div
            className="absolute z-40 min-w-[180px] rounded-xl border border-border bg-popover p-1.5 shadow-lg"
            style={{ left: result.menuX, top: result.menuY }}
          >
            {!result.hasClusterIsland ? (
              <>
                <button
                  type="button"
                  disabled={noteCount < 2}
                  onClick={confirmFormCluster}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent disabled:opacity-40"
                >
                  成簇（{noteCount} 张卡 · 同级排列）
                </button>
                <button
                  type="button"
                  onClick={confirmBatchDelete}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-destructive hover:bg-destructive/10"
                >
                  删除 {noteCount} 个节点
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={confirmBatchDelete}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-destructive hover:bg-destructive/10"
              >
                批量删除
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}
