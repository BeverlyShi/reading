/**
 * WorkbenchHomePage — 工作台首页（照原型 .design/workbench-home 的 Main 画板）。
 *
 * 标题行「工作台 + N 个主题在研究中」，下面是审查提示条（全库有未审查改动的页面才出现），
 * 再下面左「待办」右「最近」两栏，窄了上下堆叠（flex-wrap，左 3 : 右 2）。内容区最宽 1040 居中。
 * 待办栏先放空态说明，输入与列表在后续批次接上；主题文件夹 / 地图在主题首页（QuestionsPage）。
 */

import type { ReactNode } from 'react';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { useDirtyPages } from '@/hooks/useDirtyPages';
import type { RecentEntry } from '@/services/recent/recentStore';
import { cn } from '@/lib/utils';
import { ReviewBanner } from '@/components/wiki/ReviewAnnotation';
import { RecentSection } from '@/components/workbench/RecentSection';

function TodoSection({ children }: { children: ReactNode }) {
  return (
    <section aria-labelledby="workbench-todo-heading" className="flex min-w-0 flex-[3_1_460px] flex-col gap-2.5">
      <div className="flex h-6 items-center gap-2">
        <h2 id="workbench-todo-heading" className="text-base font-semibold">待办</h2>
      </div>
      <div className="overflow-hidden rounded-[14px] border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,.04)]">
        {children}
      </div>
    </section>
  );
}

export function WorkbenchHomePage({ onOpenPage, onOpenBook }: {
  /** 打开一页 wiki（输出文档也给 rel，App 按 rel 分发） */
  onOpenPage: (rel: string) => void;
  /** 进整屏阅读 */
  onOpenBook: (bookId: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  const { index, reviewStates } = useWikiIndex();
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
            {root && <span className="text-xs text-muted-foreground">{researching} 个主题在研究中</span>}
          </header>

          {showReview && (
            <div className="mt-4">
              <ReviewBanner pages={dirtyPages} onOpenPage={onOpenPage} />
            </div>
          )}

          {/* 审查条自带 12px 下边距，有它时两栏往上收，间距与没有时一致 */}
          <div className={cn('flex flex-wrap items-start gap-8', showReview ? 'mt-3' : 'mt-6')}>
            <TodoSection>
              <div className="flex flex-col gap-1.5 px-4 pt-5 pb-[22px]">
                <p className="text-[13px] leading-relaxed">写下接下来想做的事，回车添加。</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  想研究的事点「开始研究」，会建成一个主题；主题阶段完成时，这条待办自动打勾。
                </p>
              </div>
            </TodoSection>
            <RecentSection onOpen={openRecent} />
          </div>
        </div>
      </div>
    </div>
  );
}
