import { useEffect, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { TocPanel } from '@/components/TocPanel';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { EpubTopBarActions } from './EpubTopBarActions';
import { EpubReaderArea } from './EpubReaderArea';
import type { ReaderViewProps } from '../viewTypes';

/** EPUB 外壳：装配目录浮层与阅读区；顶栏是 App 那条常驻的，本视图只往它右侧投放动作。 */
export function EpubReaderView({ vm }: ReaderViewProps) {
  const { book, themeBg, themeFg } = vm;
  const topBarSlot = useAppTopBarStore(s => s.actionsSlot);
  const setImmersive = useAppTopBarStore(s => s.setImmersive);

  // 沉浸阅读：统一顶栏跟着收起，离开本视图恢复
  useEffect(() => {
    setImmersive(vm.immersive);
    return () => setImmersive(false);
  }, [vm.immersive, setImmersive]);

  return (
    <div
      // 界面重构 · 批1：全屏态也渲染在侧栏右侧的主舞台里，尺寸一律撑满父容器
      className="flex flex-col h-full"
      style={{
        '--background': themeBg,
        '--foreground': themeFg,
        color: themeFg,
      } as CSSProperties}
      onMouseDown={() => { if (vm.bubble.visible || vm.bubble.showActionBar) vm.closeBubble(); }}
    >
      {/* 顶栏动作：目录 + 设置，投进 App 统一顶栏的动作区 */}
      {topBarSlot && createPortal(<EpubTopBarActions vm={vm} />, topBarSlot)}

      {/* TOC 悬浮面板：贴顶 popover，跟着 ≡ 按钮落在右上角 */}
      {vm.tocOpen && (
        <TocPanel
          toc={book.toc ?? []}
          activeHref={vm.activeHref}
          onSelect={vm.displayToAnchor}
          onClose={() => vm.setTocOpen(false)}
        />
      )}

      {/* ── Content area（对话已升级为全局浮层，阅读区独占）───────────── */}
      <div ref={vm.contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* ── Reader area ── */}
        <EpubReaderArea vm={vm} />
      </div>
    </div>
  );
}
