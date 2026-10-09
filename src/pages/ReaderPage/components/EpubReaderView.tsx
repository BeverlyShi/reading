import { useEffect, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { TocPanel } from '@/components/TocPanel';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { EpubSettingsSheet, EpubTopBarActions } from './EpubTopBarActions';
import { EpubReaderArea } from './EpubReaderArea';
import { EmbeddedToolbar } from './EmbeddedToolbar';
import { ReaderDocHead } from './ReaderDocHead';
import type { ReaderViewProps } from '../viewTypes';

/**
 * EPUB 外壳：装配目录浮层与阅读区。
 * 整屏时顶栏是 App 那条常驻的，本视图只往它右侧投放目录按钮，设置面板在本视图里受控渲染
 * （入口在承载页的「···」→ 阅读设置）；嵌入时动作在自己的顶部工具行里，文档头固定在阅读区上方
 * （EPUB 分页、正文在 iframe 里，没有外层滚动容器可随）。
 */
export function EpubReaderView({ vm }: ReaderViewProps) {
  const { book, themeBg, themeFg, embedded } = vm;
  const topBarSlot = useAppTopBarStore(s => s.actionsSlot);
  const setImmersive = useAppTopBarStore(s => s.setImmersive);

  // 沉浸阅读：统一顶栏跟着收起，离开本视图恢复。嵌入不沉浸，全局顶栏状态一概不碰（卸载也不复位）
  useEffect(() => {
    if (embedded) return;
    setImmersive(vm.immersive);
    return () => setImmersive(false);
  }, [embedded, vm.immersive, setImmersive]);

  const toc = vm.tocOpen && (
    <TocPanel
      toc={book.toc ?? []}
      activeHref={vm.activeHref}
      onSelect={vm.displayToAnchor}
      onClose={() => vm.setTocOpen(false)}
      contained={!!embedded}
    />
  );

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
      {embedded ? (
        <EmbeddedToolbar
          actions={<EpubTopBarActions vm={vm} />}
          onOpenFullScreen={vm.openFullScreen}
        />
      ) : (
        <>
          {/* 顶栏动作：只投目录，投进 App 统一顶栏的动作区 */}
          {topBarSlot && createPortal(<EpubTopBarActions vm={vm} />, topBarSlot)}
          {/* 设置面板本体：没有触发器，由承载页的「···」经 shell.settingsRef 打开 */}
          <EpubSettingsSheet vm={vm} />
        </>
      )}

      {/* TOC 悬浮面板：贴顶 popover，跟着 ≡ 按钮落在右上角（嵌入时落在下面正文区的右上角） */}
      {!embedded && toc}

      {embedded && <ReaderDocHead book={book} embedded={embedded} className="shrink-0 bg-background px-10 pt-5 [&>div]:mb-3" />}

      {/* ── Content area（对话已升级为全局浮层，阅读区独占）───────────── */}
      <div ref={vm.contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">
        {embedded && toc}
        {/* ── Reader area ── */}
        <EpubReaderArea vm={vm} />
      </div>
    </div>
  );
}
