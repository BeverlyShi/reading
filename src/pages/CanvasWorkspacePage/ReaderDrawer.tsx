/**
 * ReaderDrawer — 研究侧栏「阅读」Tab 的内容（纯视图组件）
 *
 * 从 CanvasWorkspacePage 中拆离，接收所有必要的 state 和 handler 作 props。
 * 大纲 2.0 阶段 3b：开合、宽度与拖宽手柄由 ResearchSidebar 壳层接管，这里只负责
 * 「读的是哪本、用哪个阅读器、提炼怎么落」——内部逻辑不变。
 */

import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage, type TranscriptReaderHandle } from '@/pages/TranscriptReaderPage';
import { toast } from 'sonner';
import type { CanvasScope } from '@/services/canvasService';
import type { Book } from '@/types/book';
import { extractBlockToCanvas } from '@/services/transcriptExtractService';

interface ReaderDrawerProps {
  openBookId: string | null;
  pendingSeekMs: number | null;
  canvasScope: CanvasScope;
  allBooks: Book[];
  transcriptReaderRef: React.RefObject<TranscriptReaderHandle | null>;
  onClose: () => void;
}

export function ReaderDrawer({
  openBookId,
  pendingSeekMs,
  canvasScope,
  allBooks,
  transcriptReaderRef,
  onClose,
}: ReaderDrawerProps) {
  if (!openBookId) return null;

  return (
    <div className="h-full">
      {allBooks.find(b => b.id === openBookId)?.format === 'transcript' ? (
        <TranscriptReaderPage
          key={openBookId}
          ref={transcriptReaderRef}
          bookId={openBookId}
          embedded
          initialSeekMs={pendingSeekMs}
          onClose={onClose}
          onCloseSidebar={onClose}
          onExtractBlock={block => {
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
      )}
    </div>
  );
}
