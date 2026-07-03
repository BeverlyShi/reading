import { cn } from '@/lib/utils';
import { ChatPanel } from '@/components/ChatPanel/ChatPanel';
import { ResizeHandle } from '@/components/ResizeHandle';
import type { ReaderViewProps } from '../viewTypes';

/**
 * 左栏 AI 对话面板（EPUB / 非 EPUB 两分支共用）。
 * 嵌入模式不渲染：对话职责归画布主壳的研究助手（BEV-190）。
 */
export function ChatSidebar({ vm }: ReaderViewProps) {
  if (vm.embedded) return null;
  return (
    <>
      <div
        className={cn(
          'shrink-0 border-r border-border/40 bg-background overflow-hidden flex flex-col',
          !vm.resizing && 'transition-[width] duration-200 ease-in-out',
        )}
        style={{ width: vm.leftPanelOpen ? vm.leftWidth : 0 }}
      >
        <div style={{ width: vm.leftWidth }} className="h-full flex flex-col">
          <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
            <ChatPanel
              initialContext={vm.inspiredText}
              book={vm.book}
              currentChapter={vm.chapterLabel}
              canvasScope={vm.chatCanvasScope}
              onJumpToCitation={vm.handleCitationJump}
            />
          </div>
        </div>
      </div>
      {vm.leftPanelOpen && (
        <ResizeHandle
          panel="left"
          width={vm.leftWidth}
          onResize={vm.setLeftWidth}
          onCommit={vm.persistPanelWidths}
          onReset={vm.resetLeftWidth}
          onActiveChange={vm.setResizing}
        />
      )}
    </>
  );
}
