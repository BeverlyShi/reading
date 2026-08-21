import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { TocPanel } from '@/components/TocPanel';
import { EpubTopBar } from './EpubTopBar';
import { EpubReaderArea } from './EpubReaderArea';
import type { ReaderViewProps } from '../viewTypes';

/** EPUB 外壳：装配顶栏 / 目录浮层 / 阅读区。 */
export function EpubReaderView({ vm }: ReaderViewProps) {
  const { book, theme, themeBg, themeFg } = vm;

  return (
    <div
      // 界面重构 · 批1：全屏态也渲染在侧栏右侧的主舞台里，尺寸一律撑满父容器
      className={cn('flex flex-col h-full', theme === 'dark' && 'dark')}
      style={{
        '--background': themeBg,
        '--foreground': themeFg,
        color: themeFg,
      } as CSSProperties}
      onMouseDown={() => { if (vm.bubble.visible || vm.bubble.showActionBar) vm.closeBubble(); }}
    >
      {/* ── Title bar ──────────────────────────────────────────────────── */}
      <EpubTopBar vm={vm} />

      {/* TOC 悬浮面板：贴顶 popover，锚定左上角 ≡ 触发按钮下方 */}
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
