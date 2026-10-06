/**
 * WorkbenchHomePage — 工作台首页（照原型 .design/workbench-home 的 Main 画板）。
 *
 * 标题行「工作台 + N 件待办 · M 个主题在研究中」，下面是审查提示条（全库有未审查改动的页面才出现），
 * 再下面左「待办」右「最近」两栏，窄了上下堆叠（flex-wrap，左 3 : 右 2）。内容区最宽 1040 居中。
 * 主题文件夹 / 地图在主题首页（QuestionsPage）。
 *
 * 启动默认停在这一屏，所以 wiki 根要在这里读（useWikiTree：挂载时 loadRoot，聚焦时重列树），
 * 否则审查条、研究中计数、待办、随主题自动完成都要等进一次主题首页才有数据；索引跟着根由 useWikiIndex 重建。
 */

import { useTodoStore } from '@/stores/todoStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { useDirtyPages } from '@/hooks/useDirtyPages';
import type { RecentEntry } from '@/services/recent/recentStore';
import { cn } from '@/lib/utils';
import { ReviewBanner } from '@/components/wiki/ReviewAnnotation';
import { useWikiTree } from '@/components/wiki/WikiTabShared';
import { RecentSection } from '@/components/workbench/RecentSection';
import { TodoSection } from '@/components/workbench/TodoSection';

export function WorkbenchHomePage({ onOpenPage, onOpenBook, onOpenTopic }: {
  /** 打开一页 wiki（输出文档也给 rel，App 按 rel 分发） */
  onOpenPage: (rel: string) => void;
  /** 进整屏阅读 */
  onOpenBook: (bookId: string) => void;
  /** 待办上的主题标签：进主题页，返回回到这一屏 */
  onOpenTopic: (rel: string) => void;
}) {
  const { root } = useWikiTree();
  const { index, reviewStates } = useWikiIndex();
  const todoReady = useTodoStore(s => s.status === 'ready');
  const openTodos = useTodoStore(s => s.items.filter(item => !item.done).length);
  const dirtyPages = useDirtyPages(index, reviewStates);
  const researching = index.byType.question.filter(page => page.status === '部分回答').length;
  const showReview = !!root && dirtyPages.length > 0;

  const openRecent = (entry: RecentEntry) => {
    if (entry.kind === 'reader') onOpenBook(entry.key);
    else onOpenPage(entry.key);
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div data-tauri-drag-region className="h-7 shrink-0" />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto w-full max-w-[1040px] px-8 pt-2 pb-10">
          <header className="flex items-baseline gap-3">
            <h1 className="text-xl leading-[1.3] font-bold">工作台</h1>
            {root && (
              <span className="text-xs text-muted-foreground">
                {todoReady && `${openTodos} 件待办 · `}{researching} 个主题在研究中
              </span>
            )}
          </header>

          {showReview && (
            <div className="mt-4">
              <ReviewBanner pages={dirtyPages} onOpenPage={onOpenPage} />
            </div>
          )}

          {/* 审查条自带 12px 下边距，有它时两栏往上收，间距与没有时一致 */}
          <div className={cn('flex flex-wrap items-start gap-8', showReview ? 'mt-3' : 'mt-6')}>
            <TodoSection onOpenTopic={onOpenTopic} />
            <RecentSection onOpen={openRecent} />
          </div>
        </div>
      </div>
    </div>
  );
}
