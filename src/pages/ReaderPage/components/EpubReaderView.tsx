import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { TocPanel } from '@/components/TocPanel';
import { ChatSidebar } from './ChatSidebar';
import { EpubTopBar } from './EpubTopBar';
import { EpubReaderArea } from './EpubReaderArea';
import type { ReaderViewProps } from '../viewTypes';

/** EPUB 外壳：装配顶栏 / 目录浮层 / 左栏对话 / 阅读区。 */
export function EpubReaderView({ vm }: ReaderViewProps) {
  const { book, embedded, theme, themeBg, themeFg } = vm;

  return (
    <div
      className={cn('flex flex-col', embedded ? 'h-full' : 'h-screen', theme === 'dark' && 'dark')}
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

      {/* ── Content area (chat panel + reader) ─────────────────────────── */}
      <div ref={vm.contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* ── Left AI Chat panel（嵌入模式不渲染，BEV-190）── */}
        <ChatSidebar vm={vm} />

        {/* ── Reader area ── */}
        <EpubReaderArea vm={vm} />
      </div>
    </div>
  );
}
