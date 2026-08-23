/**
 * ReaderDrawer — 研究侧栏「阅读」Tab 的内容（纯视图组件）
 *
 * 从 CanvasWorkspacePage 中拆离，接收所有必要的 state 和 handler 作 props。
 * 大纲 2.0 阶段 3b：开合、宽度与拖宽手柄由 ResearchSidebar 壳层接管，这里只负责
 * 「读的是哪本、用哪个阅读器」——内部逻辑不变。
 */

import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage, type TranscriptReaderHandle } from '@/pages/TranscriptReaderPage';
import type { CanvasScope } from '@/services/canvasService';
import type { Book } from '@/types/book';
import type { ReaderShell } from '@/types/reader';

interface ReaderDrawerProps {
  openBookId: string | null;
  pendingSeekMs: number | null;
  canvasScope: CanvasScope;
  allBooks: Book[];
  transcriptReaderRef: React.RefObject<TranscriptReaderHandle | null>;
  /** 阅读栏外壳能力（形态 / 放大 / 拖窗把手 / 关闭），两种阅读器同款 */
  shell: ReaderShell;
}

export function ReaderDrawer({
  openBookId,
  pendingSeekMs,
  canvasScope,
  allBooks,
  transcriptReaderRef,
  shell,
}: ReaderDrawerProps) {
  if (!openBookId) return null;

  return (
    <div className="h-full">
      {allBooks.find(b => b.id === openBookId)?.format === 'transcript' ? (
        <TranscriptReaderPage
          key={openBookId}
          ref={transcriptReaderRef}
          bookId={openBookId}
          initialSeekMs={pendingSeekMs}
          shell={shell}
        />
      ) : (
        <ReaderPage
          key={openBookId}
          bookId={openBookId}
          canvasScope={canvasScope}
          shell={shell}
        />
      )}
    </div>
  );
}
