import type { CSSProperties } from 'react';
import { TocPanel } from '@/components/TocPanel';
import { EpubSettingsSheet } from './EpubSettingsSheet';
import { EpubReaderArea } from './EpubReaderArea';
import { ReaderCornerTools } from './ReaderDocHead';
import type { ReaderViewProps } from '../viewTypes';

/**
 * EPUB 外壳：没有文档头，阅读区右上角浮着目录 / 阅读设置两枚图标（ReaderCornerTools）；
 * 目录面板落在阅读区里，设置抽屉受控渲染。
 */
export function EpubReaderView({ vm }: ReaderViewProps) {
  const { book, themeBg, themeFg } = vm;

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
      <EpubSettingsSheet vm={vm} />

      {/* ── Content area（对话已升级为全局浮层，阅读区独占）───────────── */}
      <div ref={vm.contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">
        <ReaderCornerTools
          extra={vm.embedded.cornerTools}
          toc={{ open: vm.tocOpen, onToggle: () => { vm.setTocOpen(open => !open); vm.setSettingsOpen(false); } }}
          onOpenSettings={() => { vm.setSettingsOpen(true); vm.setTocOpen(false); }}
        />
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
