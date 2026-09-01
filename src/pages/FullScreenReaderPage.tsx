/**
 * FullScreenReaderPage — 整屏阅读（知识库改造 · 批 0a）
 *
 * 点书不再进画布工作台的阅读栏，而是直接进这一屏：主舞台整块交给阅读器，本页不另加顶栏——
 * 面包屑「书库 / 主题名 / 书名」由 App 的统一顶栏按导航状态算（见 AppTopBar），
 * 本页只把「返回来时那一屏」交给阅读器（ReaderShell）。
 */

import { useEffect, useMemo } from 'react';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import { useBookStore } from '@/stores/bookStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import type { ReaderShell } from '@/types/reader';

export function FullScreenReaderPage({ bookId, onBack }: {
  bookId: string;
  onBack: () => void;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));

  // 整屏阅读的外壳能力：返回钮（顶栏那枚归 App）与 Esc 共用同一个动作
  const shell = useMemo<ReaderShell>(() => ({ onClose: onBack }), [onBack]);

  // 全局 Agent 环境：整屏阅读把「正在读哪本」交给浮层面板。没有画布镜头（canvasScope 缺席），
  // 提炼类动作整体隐藏——本屏没有画布可落。
  const publishEnv = useAgentShellStore(s => s.publishEnv);
  const clearEnv = useAgentShellStore(s => s.clearEnv);
  useEffect(() => {
    publishEnv({ kind: 'reader', book, currentChapter: '' });
  }, [publishEnv, book]);
  useEffect(() => () => clearEnv(), [clearEnv]);

  return (
    <div className="h-full bg-background">
      {book?.format === 'transcript' ? (
        <TranscriptReaderPage key={bookId} bookId={bookId} />
      ) : (
        <ReaderPage key={bookId} bookId={bookId} shell={shell} />
      )}
    </div>
  );
}
