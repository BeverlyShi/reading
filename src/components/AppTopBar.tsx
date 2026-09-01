/**
 * AppTopBar — 书库/阅读这条流程的常驻统一顶栏
 *
 * 书库根、主题页、阅读页共用这一个顶栏 DOM（挂在 App 上，切页不重建），所以「‹ 书库 / 主题名」
 * 几段在切页时原地不动——位置稳定是结构保证，不靠两处样式对齐。
 *
 * 左边面包屑由导航状态（scene + topicId + bookId）直接算；右边动作区是一块空槽，
 * 由当前页面 portal 进来（书库注入排序/导入，EPUB 注入目录与设置，见 appTopBarStore）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Breadcrumb, type BreadcrumbItem } from '@/components/Breadcrumb';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useBookStore } from '@/stores/bookStore';
import { getAllTopics } from '@/services/bookService';
import { cn } from '@/lib/utils';
import type { Topic } from '@/types/book';

export function AppTopBar({
  scene,
  topicId,
  bookId,
  trafficLightInset,
  onBack,
  onOpenLibraryRoot,
  onOpenLibraryTopic,
}: {
  /** 停在哪一屏：书库（一级还是二级由 topicId 定）或阅读 */
  scene: 'library' | 'reader';
  /** undefined = 书库一级 / 阅读时没有主题上下文；string = 某主题；null = 未整理 */
  topicId?: string | null;
  /** scene = reader 时的当前这本书 */
  bookId?: string;
  /** 主舞台顶到了窗口左上角（导航栏收起），面包屑要排到 macOS 红绿灯右侧 */
  trafficLightInset: boolean;
  /** 返回钮：书库二级回一级、阅读弹栈回来时那一屏；书库一级没有上一层，不给 */
  onBack?: () => void;
  onOpenLibraryRoot: () => void;
  onOpenLibraryTopic: (topicId: string | null) => void;
}) {
  const books = useBookStore(s => s.books);
  const book = useBookStore(s => (bookId ? s.books.find(b => b.id === bookId) : undefined));
  const immersive = useAppTopBarStore(s => s.immersive);
  const setActionsSlot = useAppTopBarStore(s => s.setActionsSlot);

  // 主题不入 store，现查一次；导入后 AI 聚类可能长出新主题，跟着书变化重查（与书库页同一档）
  const [topics, setTopics] = useState<Topic[]>([]);
  useEffect(() => { getAllTopics().then(setTopics).catch(() => {}); }, [books]);

  // 主题名：null = 未整理那一格；真主题查不到（已删 / 无上下文入口进来）就是 null，由各 scene 兜底
  const topicName = topicId === undefined ? null
    : topicId === null ? '未整理'
    : topics.find(t => t.id === topicId)?.name ?? null;

  const items = useMemo<BreadcrumbItem[]>(() => {
    if (scene === 'reader') {
      return [
        { label: '书库', onClick: onOpenLibraryRoot },
        // 主题名查不到就少一层，退化成「书库 / 书名」
        ...(topicName !== null
          ? [{ label: topicName, onClick: () => onOpenLibraryTopic(topicId ?? null) }]
          : []),
        { label: book?.title ?? '阅读' },
      ];
    }
    if (topicId === undefined) return [{ label: '书库' }];
    return [
      { label: '书库', onClick: onOpenLibraryRoot },
      { label: topicName ?? '主题' },
    ];
  }, [scene, topicId, topicName, book?.title, onOpenLibraryRoot, onOpenLibraryTopic]);

  // 书库二级的「N 项」：与书库页里那一屏的书目数同源
  const shelfCount = useMemo(
    () => (scene === 'library' && topicId !== undefined
      ? books.filter(b => (b.topicId ?? null) === (topicId ?? null)).length
      : null),
    [scene, topicId, books],
  );

  const slotRef = useCallback((el: HTMLDivElement | null) => { setActionsSlot(el); }, [setActionsSlot]);

  return (
    <div
      data-tauri-drag-region
      className={cn(
        'h-11 flex items-center shrink-0 gap-2 pr-3 select-none border-b border-border/50',
        'transition-all duration-300 ease-in-out overflow-hidden',
        trafficLightInset ? 'pl-12' : 'pl-6',
        // 沉浸阅读：整条收起
        immersive && 'h-0 opacity-0 pointer-events-none',
      )}
    >
      <Breadcrumb
        items={items}
        onBack={onBack}
        suffix={shelfCount !== null && (
          <span className="shrink-0 text-xs text-muted-foreground/60 tabular-nums">{shelfCount} 项</span>
        )}
        className="flex-1"
      />
      {/* 动作区：当前页面 portal 进来的按钮落在这儿 */}
      <div ref={slotRef} className="flex items-center gap-2 shrink-0" />
    </div>
  );
}
