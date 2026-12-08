import type { CSSProperties } from 'react';
import { EpubCFI } from 'epubjs';
import { MOTION, usePresence } from '@/lib/motion';
import { TocPanel } from '@/components/TocPanel';
import type { Highlight } from '@/services/wiki/highlights';
import { EpubSettingsSheet } from './EpubSettingsSheet';
import { EpubReaderArea } from './EpubReaderArea';
import { ReaderCornerTools } from './ReaderDocHead';
import { NotesPanel } from './highlights/NotesPanel';
import type { ReaderViewProps } from '../viewTypes';

const cfi = new EpubCFI();
/** 笔记浮层按原文顺序排：比 CFI */
const byCfi = (a: Highlight, b: Highlight) => cfi.compare(a.position, b.position);

/**
 * EPUB 外壳：没有文档头，阅读区右上角浮着笔记 / 目录 / 阅读设置（ReaderCornerTools）；
 * 笔记与目录面板落在阅读区里、同一时间只开一个，设置抽屉受控渲染。
 */
export function EpubReaderView({ vm }: ReaderViewProps) {
  const { book, themeBg, themeFg, highlights: hl } = vm;
  // 目录 / 笔记面板收起时多挂 100ms 播退场
  const toc = usePresence(vm.tocOpen, MOTION.exitMicro);
  const notes = usePresence(hl.panelOpen, MOTION.exitMicro);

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
          notes={hl.supported ? {
            open: hl.panelOpen,
            count: hl.highlights.length,
            onToggle: () => { hl.setPanelOpen(open => !open); vm.setTocOpen(false); vm.setSettingsOpen(false); },
          } : undefined}
          toc={{ open: vm.tocOpen, onToggle: () => { vm.setTocOpen(open => !open); vm.setSettingsOpen(false); hl.setPanelOpen(false); } }}
          onOpenSettings={() => { vm.setSettingsOpen(true); vm.setTocOpen(false); hl.setPanelOpen(false); }}
        />
        {toc.mounted && (
          <TocPanel
            state={toc.state}
            toc={book.toc ?? []}
            activeHref={vm.activeHref}
            onSelect={vm.displayToAnchor}
            onClose={() => vm.setTocOpen(false)}
            contained
          />
        )}
        {notes.mounted && (
          <NotesPanel state={notes.state} highlights={hl.highlights} compare={byCfi} onSelect={hl.reveal} onClose={() => hl.setPanelOpen(false)} />
        )}
        <EpubReaderArea vm={vm} />
      </div>
    </div>
  );
}
