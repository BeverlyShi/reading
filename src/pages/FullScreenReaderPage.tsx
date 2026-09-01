/**
 * FullScreenReaderPage — 整屏阅读（知识库改造 · 批 0a）
 *
 * 点书不再进画布工作台的阅读栏，而是直接进这一屏：主舞台整块交给阅读器，本页不另加顶栏——
 * 返回走阅读器自带顶栏的「← 返回」（接 onBack，弹栈回来时那一屏）。
 * 按格式分流两种阅读器，与画布阅读栏（ReaderDrawer）同一套分流规则。
 *
 * 阅读器自己不持有摆放状态，只认 ReaderShell 契约；整屏场景没有画布可贴、可浮、可盖，
 * 故这里给一份「恒定放大态」的最小实现：形态类能力全是安全 no-op，关闭 = 返回。
 */

import { useEffect, useMemo } from 'react';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import { useBookStore } from '@/stores/bookStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import type { ReaderShell } from '@/types/reader';

export function FullScreenReaderPage({ bookId, sidebarCollapsed, onBack }: {
  bookId: string;
  /** 内容库侧栏收起：阅读器顶栏最左要让开 macOS overlay 标题栏的红绿灯 */
  sidebarCollapsed: boolean;
  onBack: () => void;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));

  // 整屏阅读的外壳能力：
  // - maximized 恒 true：本来就铺满，顺带让顶栏别装出「可拖」的光标
  // - floating 恒 false：没有画布可浮，「贴回左栏」按钮随之不出现
  // - onToggleMaximize / onDockBack / onHeaderMouseDown：整屏无处可摆，空实现
  // - onClose：整屏没有「收起阅读栏」的语义，等同返回来时那一屏；顶栏据 closeLabel 说成「← 返回」
  const shell = useMemo<ReaderShell>(() => ({
    // 本页没有自己的顶栏，红绿灯让位就落在阅读器顶栏上（与画布阅读栏同规矩）：
    // 侧栏展开时主舞台被侧栏推开，红绿灯压不到阅读器，不用让
    trafficLightInset: sidebarCollapsed,
    maximized: true,
    floating: false,
    onToggleMaximize: () => {},
    onDockBack: () => {},
    onHeaderMouseDown: () => {},
    onClose: onBack,
    closeLabel: 'back',
  }), [sidebarCollapsed, onBack]);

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
        <TranscriptReaderPage key={bookId} bookId={bookId} shell={shell} />
      ) : (
        <ReaderPage key={bookId} bookId={bookId} shell={shell} />
      )}
    </div>
  );
}
