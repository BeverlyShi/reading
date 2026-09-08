/**
 * FullScreenReaderPage — 整屏阅读（知识库改造 · 批 0a）
 *
 * 主区承载阅读器，右侧展示当前资料关联的来源笔记、概念与实体。
 * 面包屑由 App 的统一顶栏按导航状态算；本页把返回动作交给 ReaderShell。
 */

import { useMemo } from 'react';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import { ReaderKnowledgePanel } from '@/components/wiki/ReaderKnowledgePanel';
import { useBookStore } from '@/stores/bookStore';
import type { ReaderShell } from '@/types/reader';

export function FullScreenReaderPage({ bookId, onBack, onOpenPage }: {
  bookId: string;
  onBack: () => void;
  onOpenPage: (rel: string) => void;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));

  // 整屏阅读的外壳能力：返回钮（顶栏那枚归 App）与 Esc 共用同一个动作
  const shell = useMemo<ReaderShell>(() => ({ onClose: onBack }), [onBack]);

  return (
    <div className="relative flex h-full min-w-0 bg-background">
      <div className="min-w-0 flex-1">
        {book?.format === 'transcript' ? (
          <TranscriptReaderPage key={bookId} bookId={bookId} />
        ) : (
          <ReaderPage key={bookId} bookId={bookId} shell={shell} />
        )}
      </div>
      <ReaderKnowledgePanel key={bookId} bookId={bookId} onOpenPage={onOpenPage} />
    </div>
  );
}
