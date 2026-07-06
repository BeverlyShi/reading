/**
 * ReaderDrawer — 阅读抽屉及拖宽手柄（纯视图组件）
 *
 * 从 CanvasWorkspacePage 中拆离，接收所有必要的 state 和 handler 作 props。
 */

import { useRef } from 'react';
import { cn } from '@/lib/utils';
import { ResizeHandle } from '@/components/ResizeHandle';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage, type TranscriptReaderHandle } from '@/pages/TranscriptReaderPage';
import { toast } from 'sonner';
import type { CanvasScope } from '@/services/canvasService';
import type { Book } from '@/types/book';
import { extractBlockToCanvas } from '@/services/transcriptExtractService';
import { savePanelWidthByKey } from '@/services/bookService';

interface ReaderDrawerProps {
  readerVisible: boolean;
  readerWidth: number;
  readerWidthKey: string;
  defaultReaderWidth: number;
  openBookId: string | null;
  pendingSeekMs: number | null;
  canvasScope: CanvasScope;
  allBooks: Book[];
  resizing: boolean;
  transcriptReaderRef: React.RefObject<TranscriptReaderHandle | null>;
  onClose: () => void;
  onResize: (width: number) => void;
  onCommit: () => void;
  onReset: (width: number) => void;
  onActiveChange: (resizing: boolean) => void;
  clamp: (width: number) => number;
}

export function ReaderDrawer({
  readerVisible,
  readerWidth,
  readerWidthKey,
  defaultReaderWidth,
  openBookId,
  pendingSeekMs,
  canvasScope,
  allBooks,
  resizing,
  transcriptReaderRef,
  onClose,
  onResize,
  onCommit,
  onReset,
  onActiveChange,
  clamp,
}: ReaderDrawerProps) {
  const readerWidthRef = useRef(readerWidth);
  readerWidthRef.current = readerWidth;

  return (
    <>
      {/* 阅读抽屉（读时展开、推窄画布不遮挡；可拖宽、松手落库）。
          拖拽期禁用内容指针事件（含 epub iframe），让鼠标穿透回 window，否则拖不动。 */}
      <div
        className={cn(
          'shrink-0 overflow-hidden bg-background',
          !resizing && 'transition-[width] duration-300 ease-out',
        )}
        style={{ width: readerVisible ? clamp(readerWidth) : 0 }}
      >
        <div
          style={{ width: clamp(readerWidth) }}
          className={cn('h-full', resizing && 'pointer-events-none')}
        >
          {readerVisible && openBookId && (
            allBooks.find(b => b.id === openBookId)?.format === 'transcript' ? (
              <TranscriptReaderPage
                key={openBookId}
                ref={transcriptReaderRef}
                bookId={openBookId}
                embedded
                initialSeekMs={pendingSeekMs}
                onClose={onClose}
                onCloseSidebar={onClose}
                onExtractBlock={block => {
                  if (!openBookId) return;
                  const vb = allBooks.find(x => x.id === openBookId);
                  void extractBlockToCanvas(canvasScope, openBookId, vb?.title ?? '视频', block)
                    .then(() => toast.success('已提炼到画布'))
                    .catch(e => toast.error(e instanceof Error ? e.message : '提炼失败'));
                }}
              />
            ) : (
              <ReaderPage
                key={openBookId}
                bookId={openBookId}
                embedded
                canvasScope={canvasScope}
                onClose={onClose}
                onCloseSidebar={onClose}
              />
            )
          )}
        </div>
      </div>

      {/* 阅读抽屉拖宽手柄（仅读时；优先压画布、不挤 Agent，松手落库） */}
      {readerVisible && (
        <ResizeHandle
          panel="left"
          width={readerWidth}
          onResize={onResize}
          onCommit={() => {
            onCommit();
            savePanelWidthByKey(readerWidthKey, readerWidthRef.current);
          }}
          onReset={() => {
            const w = clamp(defaultReaderWidth);
            onReset(w);
            savePanelWidthByKey(readerWidthKey, w);
          }}
          onActiveChange={onActiveChange}
          clamp={clamp}
        />
      )}
    </>
  );
}
