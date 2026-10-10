import type { CSSProperties } from 'react';
import { TocPanel } from '@/components/TocPanel';
import { EpubSettingsSheet } from './EpubSettingsSheet';
import { EpubReaderArea } from './EpubReaderArea';
import { ReaderDocHead } from './ReaderDocHead';
import type { ReaderViewProps } from '../viewTypes';

/**
 * EPUB 外壳：一行文档头（作者 · 格式 · 所在主题 + 目录 / 设置 / 专注）固定在阅读区上方——EPUB 分页、
 * 正文在 iframe 里，没有外层滚动容器可随；下面是阅读区，目录浮层落在阅读区右上角，设置抽屉受控渲染。
 */
export function EpubReaderView({ vm }: ReaderViewProps) {
  const { book, themeBg, themeFg, embedded } = vm;

  return (
    <div
      className="flex flex-col h-full"
      style={{
        '--background': themeBg,
        '--foreground': themeFg,
        color: themeFg,
      } as CSSProperties}
      onMouseDown={() => { if (vm.bubble.visible || vm.bubble.showActionBar) vm.closeBubble(); }}
    >
      <ReaderDocHead
        book={book}
        embedded={embedded}
        toc={{ open: vm.tocOpen, onToggle: () => { vm.setTocOpen(open => !open); vm.setSettingsOpen(false); } }}
        onOpenSettings={() => { vm.setSettingsOpen(true); vm.setTocOpen(false); }}
      />
      <EpubSettingsSheet vm={vm} />

      {/* ── Content area（对话已升级为全局浮层，阅读区独占）───────────── */}
      <div ref={vm.contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">
        {vm.tocOpen && (
          <TocPanel
            toc={book.toc ?? []}
            activeHref={vm.activeHref}
            onSelect={vm.displayToAnchor}
            onClose={() => vm.setTocOpen(false)}
            contained
          />
        )}
        <EpubReaderArea vm={vm} />
      </div>
    </div>
  );
}
