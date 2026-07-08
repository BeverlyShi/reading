/**
 * DetailOutlineRail.tsx — 话题详情页大纲停靠 rail（三档响应式）
 *
 * 停靠态（full/tight）：正文右侧 rail 直接排在灰底上，无白底、无边框、无面板 chrome。
 * 降级态（none）：转为详情页内右上临时浮层（absolute in page）+ 中央小提示药丸。
 * 交互：「大纲」药丸按档位处理——full/tight 控制 tocOpen（rail 收合），none 控制 overlayOpen（浮层开关）。
 */

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { OutlineSidebar } from './OutlineSidebar';
import type { DockState } from './hooks/useDetailDockState';

interface DetailOutlineRailProps {
  dockState: DockState;
  tocOpen: boolean;
  overlayOpen: boolean;
  onOverlayToggle: () => void;
  collapsedIds?: Set<string>;
  onToggleCollapse?: (id: string) => void;
}

// 注意：本组件是纯受控视图，不得自带任何「自动开/关浮层」的 effect——
// 「点选即关」由 SubtopicDetailPanel 的 setOverlayOpen(false) on currentId 承担（只关不开）。
// 历史上两次在此处写 toggle 型 effect 都导致回归（自动弹开盖卡 / 点开即被关），勿再引入。
export function DetailOutlineRail({
  dockState, tocOpen, overlayOpen, onOverlayToggle, collapsedIds, onToggleCollapse,
}: DetailOutlineRailProps) {
  // Esc 关浮层（降级态）：capture + preventDefault 让上层 Esc 处理经 defaultPrevented 让行
  useEffect(() => {
    if (dockState !== 'none' || !overlayOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onOverlayToggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dockState, overlayOpen, onOverlayToggle]);

  if (dockState === 'none') {
    // 降级态：临时浮层（absolute in page） + 中央提示药丸
    return (
      <>
        {overlayOpen && (
          <>
            {/* 点外关闭层（portal 到 body，避免被 transform 祖先改写包含块） */}
            {createPortal(
              <div className="fixed inset-0 z-20" onClick={onOverlayToggle} />,
              document.body,
            )}
            {/* 浮层：absolute in page，右上角、白底、限高滚动 */}
            <div className="pointer-events-auto absolute right-4 top-16 z-40 flex w-[288px] flex-col overflow-hidden rounded-xl border border-[var(--canvas-rule)] bg-[var(--canvas-node)] shadow-lg">
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--canvas-rule)] pl-3 pr-1.5">
                <span className="text-[11.5px] font-bold tracking-wide text-[var(--canvas-sum)]">
                  研究大纲 · 画布结论投影
                </span>
                <button
                  type="button"
                  onClick={onOverlayToggle}
                  title="收起大纲"
                  className="grid h-6 w-6 place-items-center rounded-md text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-th)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="overflow-y-auto" style={{ maxHeight: 'min(60vh, 520px)' }}>
                <OutlineSidebar variant="float" collapsedIds={collapsedIds} onToggleCollapse={onToggleCollapse} />
              </div>
            </div>
          </>
        )}
        {/* 中央提示药丸：详情页底部中央 */}
        <div className="pointer-events-none absolute bottom-5 left-1/2 z-10 -translate-x-1/2 transform">
          <div className="rounded-full bg-[var(--canvas-accent-soft)] px-3 py-1.5 text-[11px] font-medium text-[var(--canvas-accent-title)]">
            中列过窄 · 目录已转为临时浮层
          </div>
        </div>
      </>
    );
  }

  // 停靠态（full/tight）：rail 直接排在灰底上，sticky 跟随外层滚动
  const railWidth = dockState === 'full' ? 288 : 204;

  return (
    <div
      className="shrink-0 sticky top-0 self-start"
      style={{
        width: tocOpen ? railWidth : 0,
        transition: `width 280ms cubic-bezier(0.22, 1, 0.36, 1)`,
      }}
    >
      {tocOpen && (
        <div className="h-full bg-[var(--canvas-bg)] p-2.5 pb-8">
          {/* 标头：「研究大纲 · 画布结论投影」灰字（顶部让位由外层两列组 pt-14 提供） */}
          <div className="mb-2 px-1 text-[11.5px] font-bold tracking-wide text-[var(--canvas-sum)]">
            研究大纲 · 画布结论投影
          </div>
          <OutlineSidebar variant="rail" collapsedIds={collapsedIds} onToggleCollapse={onToggleCollapse} />
        </div>
      )}
    </div>
  );
}
