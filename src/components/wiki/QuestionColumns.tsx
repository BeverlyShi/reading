/**
 * QuestionColumns — 学习主题视图的三列分栏（学习主题知识库 · 批 2b）
 *
 * 待学习 / 正在学习 / 阶段完成三列，**可拖**：把卡片拖到另一列 = 人工改这一页 frontmatter 的
 * status。磁盘中的旧状态值保留兼容，界面只展示学习主题语义。
 * 卡片标题完整折行不截断——主题标题常是一句话，截断了等于没写。
 *
 * 卡片右上角 hover 出 ⋯ 菜单（删除，二次确认在页面层）。
 * 卡片底部左边是编辑者头像组（批 2d），右边是创建时间，时间左侧一枚审查三态点（批 4b）。
 * 没有归属记录 / 审查状态还没算出来的页面，对应那一处什么都不出。
 */

import { useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { useCardDrag } from '@/hooks/useCardDrag';
import { groupQuestionsByStatus, formatMonthDay } from '@/services/wiki/pageView';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { PageEditors, WikiAttribution } from '@/services/wiki/pageAttribution';
import type { PageReviewState } from '@/services/wiki/reviewEngine';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { EditorAvatars } from './EditorAvatars';
import { REVIEW_DOT, REVIEW_LABEL, STATUS_DOT, STATUS_LABEL } from './wikiVisuals';

export function QuestionCard({ page, editors, reviewState, onOpen, onDelete, onPointerDown, onClickCapture }: {
  page: WikiPage;
  /** 这一页被谁编辑过；没有记录就不传 */
  editors?: PageEditors;
  /** 审查三态；还没算出来就不传，卡片上不出那枚点 */
  reviewState?: PageReviewState;
  onOpen: (rel: string) => void;
  onDelete: (page: WikiPage) => void;
  /** 拖拽手势入口；单卡片单独用时可以不传 */
  onPointerDown?: (e: React.PointerEvent) => void;
  /** 拖起后吞掉紧随的 click，别把拖动当点击打开页面 */
  onClickCapture?: (e: React.MouseEvent) => void;
}) {
  const created = formatMonthDay(page.createdAt);
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div
      onPointerDown={onPointerDown}
      onClickCapture={onClickCapture}
      onClick={() => onOpen(page.rel)}
      title={page.rel}
      className="group relative cursor-pointer rounded-xl border border-border bg-card px-3.5 py-3 hover:border-primary/30 hover:bg-muted/40 transition-colors"
    >
      {/* 标题右边让开 ⋯ 的位置，别让按钮挤了折行宽度 */}
      <div className="text-[13px] font-semibold leading-snug break-words pr-6">{page.title}</div>
      <div className="mt-2 flex items-center gap-2 min-h-[20px]">
        {/* 左：编辑者头像组；右：审查三态点 + 创建时间 */}
        <div className="flex-1 min-w-0">
          <EditorAvatars editors={editors} />
        </div>
        {reviewState && (
          <span
            title={REVIEW_LABEL[reviewState]}
            className={`shrink-0 w-1.5 h-1.5 rounded-full ${REVIEW_DOT[reviewState]}`}
          />
        )}
        {created && (
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{created}创建</span>
        )}
      </div>

      {/* ⋯ 菜单：删除 */}
      <div
        onPointerDown={e => e.stopPropagation()}
        onClick={e => e.stopPropagation()}
        className={cn(
          'absolute top-1.5 right-1.5 transition-opacity',
          menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
        )}
      >
        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
          <PopoverTrigger
            title="更多"
            className="w-6 h-6 flex items-center justify-center rounded-md bg-background/85 text-muted-foreground hover:text-foreground transition-colors"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-36 p-1.5">
            <button
              onClick={() => { setMenuOpen(false); onDelete(page); }}
              className="w-full text-left px-2 py-1.5 rounded-md text-[13px] text-destructive hover:bg-destructive/10 transition-colors"
            >
              删除
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

export function QuestionColumns({ questions, attribution, reviewStates, onOpen, onDelete, onMoveStatus }: {
  questions: WikiPage[];
  /** rel → 编辑者；对账没跑完就是空 Map，卡片上不出头像 */
  attribution?: WikiAttribution;
  /** rel → 审查三态；没算完就是空 Map，卡片上不出三态点 */
  reviewStates?: Map<string, PageReviewState>;
  onOpen: (rel: string) => void;
  onDelete: (page: WikiPage) => void;
  /** 拖到别的列：改这一页 frontmatter 的 status */
  onMoveStatus: (rel: string, status: QuestionStatus) => void;
}) {
  const columns = groupQuestionsByStatus(questions);
  const byRel = new Map(questions.map(p => [p.rel, p]));

  const { dragging, hoverDropId, startDrag, wasDragged } = useCardDrag({
    onDrop: (dropId, rel) => {
      const page = byRel.get(rel);
      if (!page || page.status === dropId) return;
      onMoveStatus(rel, dropId as QuestionStatus);
    },
  });
  const draggingPage = dragging ? byRel.get(dragging.key) : undefined;

  return (
    <div className="h-full flex gap-3">
      {columns.map(col => {
        // 拖到本列且不是卡片原来那列才高亮，免得原地拖也在闪
        const active = hoverDropId === col.status && draggingPage !== undefined && draggingPage.status !== col.status;
        return (
          <div
            key={col.status}
            data-drop-id={col.status}
            className={cn(
              'flex-1 min-w-0 flex flex-col rounded-2xl border transition-colors',
              active ? 'border-primary/50 bg-primary/5' : 'border-border/60 bg-muted/40',
            )}
          >
            <div className="shrink-0 flex items-center gap-2 px-3.5 pt-3 pb-2">
              <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[col.status]}`} />
              <span className="text-[13px] font-semibold">{STATUS_LABEL[col.status]}</span>
              <span className="text-[11px] text-muted-foreground tabular-nums">{col.pages.length}</span>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-3 space-y-2">
              {col.pages.length === 0 ? (
                <div className="px-1 py-2 text-[12px] text-muted-foreground/70">还没有{STATUS_LABEL[col.status]}的学习主题</div>
              ) : (
                col.pages.map(page => (
                  <QuestionCard
                    key={page.rel}
                    page={page}
                    editors={attribution?.get(page.rel)}
                    reviewState={reviewStates?.get(page.rel)}
                    onOpen={onOpen}
                    onDelete={onDelete}
                    onPointerDown={e => startDrag(e, page.rel)}
                    onClickCapture={e => { if (wasDragged()) { e.preventDefault(); e.stopPropagation(); } }}
                  />
                ))
              )}
            </div>
          </div>
        );
      })}

      {/* 跟手的 ghost：光标右下一点，斜一点点表示「拿起来了」 */}
      {dragging && draggingPage && (
        <div
          className="fixed z-50 pointer-events-none w-[240px] rounded-xl border border-border bg-white px-3.5 py-3 rotate-2 shadow-xl"
          style={{ left: dragging.x + 12, top: dragging.y + 12 }}
        >
          <div className="text-[13px] font-semibold leading-snug break-words">{draggingPage.title}</div>
        </div>
      )}
    </div>
  );
}
