/**
 * FullScreenReaderPage — 整屏阅读（知识库改造 · 批 0a）
 *
 * 点书不再进画布工作台的阅读栏，而是直接进这一屏：主舞台整块交给阅读器，本页不另加顶栏——
 * 面包屑与返回都落在阅读器自带的顶栏上（见 ReaderShell）。
 *
 * 面包屑「书库 / 主题名 / 书名」：主题上下文由打开这本书的那一屏带过来（见 App 的 AppView），
 * 主题名现查（主题不入 store），查不到（主题已删）就退化成「书库 / 书名」。
 */

import { useEffect, useMemo, useState } from 'react';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import { useBookStore } from '@/stores/bookStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { getAllTopics } from '@/services/bookService';
import type { BreadcrumbItem } from '@/components/Breadcrumb';
import type { ReaderShell } from '@/types/reader';

export function FullScreenReaderPage({
  bookId,
  topicId,
  sidebarCollapsed,
  onBack,
  onOpenLibraryRoot,
  onOpenLibraryTopic,
}: {
  bookId: string;
  /** 打开这本书时所在的主题：string = 某主题，null = 未整理，缺省 = 没有主题上下文 */
  topicId?: string | null;
  /** 内容库侧栏收起：阅读器顶栏最左要让开 macOS overlay 标题栏的红绿灯 */
  sidebarCollapsed: boolean;
  onBack: () => void;
  onOpenLibraryRoot: () => void;
  onOpenLibraryTopic: (topicId: string | null) => void;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));

  // 主题名：null = 未整理那一格，字面就叫「未整理」；真主题现查一次库
  const [topicName, setTopicName] = useState<string | null>(null);
  useEffect(() => {
    if (topicId === undefined) { setTopicName(null); return; }
    if (topicId === null) { setTopicName('未整理'); return; }
    let cancelled = false;
    getAllTopics()
      .then(ts => { if (!cancelled) setTopicName(ts.find(t => t.id === topicId)?.name ?? null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [topicId]);

  const breadcrumb = useMemo<BreadcrumbItem[]>(() => [
    { label: '书库', onClick: onOpenLibraryRoot },
    // 主题名查不到（主题已删 / 从侧栏等无上下文入口进来）就少一层，退化成「书库 / 书名」
    ...(topicName !== null ? [{ label: topicName, onClick: () => onOpenLibraryTopic(topicId ?? null) }] : []),
    { label: book?.title ?? '阅读' },
  ], [topicName, topicId, book?.title, onOpenLibraryRoot, onOpenLibraryTopic]);

  // 整屏阅读的外壳能力：顶栏摆面包屑，返回钮 = 弹栈回来时那一屏
  const shell = useMemo<ReaderShell>(() => ({
    // 本页没有自己的顶栏，红绿灯让位就落在阅读器顶栏上：
    // 侧栏展开时主舞台被侧栏推开，红绿灯压不到阅读器，不用让
    trafficLightInset: sidebarCollapsed,
    breadcrumb,
    onClose: onBack,
  }), [sidebarCollapsed, breadcrumb, onBack]);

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
