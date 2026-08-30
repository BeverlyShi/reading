/**
 * FullScreenReaderPage — 整屏阅读（知识库改造 · 批 0a）
 *
 * 点书不再进画布工作台的阅读栏，而是直接进这一屏：主舞台整块交给阅读器，
 * 顶上只留一条返回条（与 WikiPage 同款形态），返回弹栈回来时那一屏。
 * 按格式分流两种阅读器，与画布阅读栏（ReaderDrawer）同一套分流规则。
 *
 * 阅读器自己不持有摆放状态，只认 ReaderShell 契约；整屏场景没有画布可贴、可浮、可盖，
 * 故这里给一份「恒定放大态」的最小实现：形态类能力全是安全 no-op，关闭 = 返回。
 */

import { useEffect, useMemo } from 'react';
import { ChevronLeft } from 'lucide-react';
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

  // 整屏阅读的外壳能力：
  // - maximized 恒 true：本来就铺满，顺带让顶栏别装出「可拖」的光标
  // - floating 恒 false：没有画布可浮，「贴回左栏」按钮随之不出现
  // - onToggleMaximize / onDockBack / onHeaderMouseDown：整屏无处可摆，空实现
  // - onClose：整屏没有「收起阅读栏」的语义，等同返回来时那一屏
  const shell = useMemo<ReaderShell>(() => ({
    trafficLightInset: false,
    maximized: true,
    floating: false,
    onToggleMaximize: () => {},
    onDockBack: () => {},
    onHeaderMouseDown: () => {},
    onClose: onBack,
  }), [onBack]);

  // 全局 Agent 环境：整屏阅读把「正在读哪本」交给浮层面板。没有画布镜头（canvasScope 缺席），
  // 提炼类动作整体隐藏——本屏没有画布可落。
  const publishEnv = useAgentShellStore(s => s.publishEnv);
  const clearEnv = useAgentShellStore(s => s.clearEnv);
  useEffect(() => {
    publishEnv({ kind: 'reader', book, currentChapter: '' });
  }, [publishEnv, book]);
  useEffect(() => () => clearEnv(), [clearEnv]);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 返回条：pt-4 让开 macOS overlay 标题栏那条（与 WikiPage 同款） */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 h-12 shrink-0 px-3 pt-4 border-b border-border"
      >
        <button
          onClick={onBack}
          title="返回"
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex-1 min-w-0 text-sm font-semibold truncate" title={book?.title}>
          {book?.title ?? ''}
        </div>
      </div>

      <div className="flex-1 min-h-0">
        {book?.format === 'transcript' ? (
          <TranscriptReaderPage key={bookId} bookId={bookId} shell={shell} />
        ) : (
          <ReaderPage key={bookId} bookId={bookId} shell={shell} />
        )}
      </div>
    </div>
  );
}
