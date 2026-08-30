/**
 * QuestionColumns — 问题视图的三列分栏（问题导向知识库 · 批 2b）
 *
 * 未解答 / 部分回答 / 已回答三列，**不可拖**：状态由问题页 frontmatter 说了算，
 * 这里只是同一批问题的三种归堆，拖动会让人误以为能改状态。
 * 卡片标题完整折行不截断——问题本身就是一句话，截断了等于没写。
 *
 * 卡片底部两个槽位是给后面几批留的：编辑者头像组（批 2d）、审查三态点（批 4）。
 * 数据没到之前不渲染，接口先留着。
 */

import { groupQuestionsByStatus, formatMonthDay } from '@/services/wiki/pageView';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { STATUS_DOT } from './wikiVisuals';

/** 编辑者（批 2d 接数据；这一批一律不传） */
export interface QuestionEditor {
  id: string;
  name: string;
}

export function QuestionCard({ page, onOpen }: {
  page: WikiPage;
  /** 批 2d 才有数据，这一批只留接口不渲染 */
  editors?: QuestionEditor[];
  onOpen: (rel: string) => void;
}) {
  const created = formatMonthDay(page.createdAt);

  return (
    <div
      onClick={() => onOpen(page.rel)}
      title={page.rel}
      className="cursor-pointer rounded-xl border border-border bg-card px-3.5 py-3 hover:border-primary/30 hover:bg-muted/40 transition-colors"
    >
      <div className="text-[13px] font-semibold leading-snug break-words">{page.title}</div>
      <div className="mt-2 flex items-center gap-2 min-h-[16px]">
        {/* 左：编辑者头像组（批 2d）；右：创建时间 */}
        <div className="flex-1 min-w-0" />
        {created && (
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{created}创建</span>
        )}
      </div>
    </div>
  );
}

export function QuestionColumns({ questions, onOpen }: {
  questions: WikiPage[];
  onOpen: (rel: string) => void;
}) {
  const columns = groupQuestionsByStatus(questions);

  return (
    <div className="h-full flex gap-3">
      {columns.map(col => (
        <div key={col.status} className="flex-1 min-w-0 flex flex-col rounded-2xl bg-muted/40 border border-border/60">
          <div className="shrink-0 flex items-center gap-2 px-3.5 pt-3 pb-2">
            <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[col.status]}`} />
            <span className="text-[13px] font-semibold">{col.status}</span>
            <span className="text-[11px] text-muted-foreground tabular-nums">{col.pages.length}</span>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-3 space-y-2">
            {col.pages.length === 0 ? (
              <div className="px-1 py-2 text-[12px] text-muted-foreground/70">还没有{col.status}的问题</div>
            ) : (
              col.pages.map(page => (
                <QuestionCard key={page.rel} page={page} onOpen={onOpen} />
              ))
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
