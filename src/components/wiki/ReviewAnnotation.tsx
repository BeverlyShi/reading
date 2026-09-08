/**
 * ReviewAnnotation — 审查态的几件零件（问题导向知识库 · 批 4b）
 *
 * 磁盘上的文件已经是新版本，应用手里只有上次审查的快照，两者的差异逐条贴在正文旁边：
 *   · ✓ 保留 = 认可这条改动，快照向当前内容靠拢，磁盘文件不动；
 *   · ✗ 撤销 = 拒绝这条改动，那一段回滚成快照里的版本并写盘。
 * 条目处理完页面自然转「已审查」，所以这里没有任何整页「标记已审查」按钮——唯一的整页动作
 * 是从未审查页那条 bar 上的「我看过了」（没有快照就没有可逐条的东西）。
 *
 * 这一组件只管画，数据与动作在 usePageReview。
 */

import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import type { ReviewChange, ReviewChangeKind } from '@/services/wiki/reviewDiff';
import type { PageReviewState } from '@/services/wiki/reviewEngine';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { docToMarkdown } from '@/services/wiki/markdownRoundtrip';
import { REVIEW_DOT, REVIEW_LABEL, typeDotClass } from './wikiVisuals';

/** 三种条目的左边框色：改写暖金 / 新增绿 / 删除红 */
const KIND_META: Record<ReviewChangeKind, { label: string; border: string }> = {
  rewritten: { label: '这段被改写了', border: 'border-l-warning' },
  added: { label: '新增', border: 'border-l-success' },
  removed: { label: '删除', border: 'border-l-danger' },
};

/** 改动原文原样展示：等宽小字号，不再当 markdown 渲染一遍（要看的是字面差异） */
function ChangeText({ label, text, struck }: { label: string; text: string; struck?: boolean }) {
  return (
    <div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div
        className={`whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed ${
          struck ? 'text-muted-foreground line-through' : 'text-foreground/85'
        }`}
      >
        {text}
      </div>
    </div>
  );
}

export function ReviewAnnotation({ change, busy, onAccept, onRevert }: {
  change: ReviewChange;
  busy: boolean;
  onAccept: () => void;
  onRevert: () => void;
}) {
  // 页头的改动多半是一整块 yaml，默认折起来不顶掉正文；正文条目一律展开
  const [open, setOpen] = useState(!change.isFrontmatter);
  const meta = KIND_META[change.kind];
  const readable = (text: string | undefined) => text === undefined || !change.isTiptap
    ? text
    : docToMarkdown({ type: 'doc', content: [JSON.parse(text)] });
  const oldText = readable(change.oldText);
  const newText = readable(change.newText);

  return (
    <div className={`not-prose my-3 rounded-r-lg border-l-2 ${meta.border} bg-muted/40 px-3.5 py-2.5`}>
      <div className="flex items-center gap-2">
        <span className="text-[12px] font-semibold text-foreground">
          {change.isFrontmatter ? '页面元信息已更新' : meta.label}
        </span>
        {change.isFrontmatter && (
          <button
            onClick={() => setOpen(v => !v)}
            className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
          >
            {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {open ? '收起' : '展开'}
          </button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          {oldText !== undefined && <ChangeText label="原来" text={oldText} struck />}
          {newText !== undefined && <ChangeText label="现在" text={newText} />}
          {change.isTiptap && oldText === newText && <div className="text-[12px] text-muted-foreground">格式或属性已更新</div>}
        </div>
      )}
      <div className="mt-2.5 flex items-center gap-2">
        <button
          onClick={onAccept}
          disabled={busy}
          className="h-6 px-2.5 rounded-md bg-success text-white text-[12px] font-semibold hover:bg-success/90 disabled:opacity-50 transition-colors"
        >
          ✓ 保留
        </button>
        <button
          onClick={onRevert}
          disabled={busy}
          className="h-6 px-2.5 rounded-md border border-border text-[12px] text-foreground/80 hover:bg-muted disabled:opacity-50 transition-colors"
        >
          ✗ 撤销
        </button>
      </div>
    </div>
  );
}

/** 从未审查页顶部那条：唯一的整页动作 */
export function ReviewNeverBar({ busy, onMarkSeen }: { busy: boolean; onMarkSeen: () => void }) {
  return (
    <div className="mb-4 flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3.5 py-2">
      <span className={`w-1.5 h-1.5 shrink-0 rounded-full ${REVIEW_DOT.never}`} />
      <span className="flex-1 text-[13px] text-foreground">此页从未审查</span>
      <button
        onClick={onMarkSeen}
        disabled={busy}
        className="h-6 px-2.5 shrink-0 rounded-md bg-primary text-primary-foreground text-[12px] font-semibold hover:bg-primary/90 disabled:opacity-50 transition-colors"
      >
        我看过了
      </button>
    </div>
  );
}

/**
 * 有未审查改动的页面顶部那条：报数 + 全部保留 + 收起/展开批注（打开页面默认展开）。
 *
 * 有待审查改动时正文是只读的（先审查再写），所以这里给一个「全部保留」一键清空——
 * 只想改个错别字的时候不必逐条点。
 */
export function ReviewDirtyBar({ count, open, onToggle, busy, onAcceptAll }: {
  count: number;
  open: boolean;
  onToggle: () => void;
  busy: boolean;
  onAcceptAll: () => void;
}) {
  return (
    <div className="mb-4 flex items-center gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2">
      <span className={`w-1.5 h-1.5 shrink-0 rounded-full ${REVIEW_DOT.dirty}`} />
      <span className="flex-1 text-[13px] text-foreground">有 {count} 条未审查改动 · 审查完才能编辑</span>
      <button
        onClick={onAcceptAll}
        disabled={busy}
        title="全部当作已审查，磁盘内容一个字不动"
        className="h-6 px-2 shrink-0 inline-flex items-center rounded-md text-[12px] text-foreground/80 hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
      >
        全部保留
      </button>
      <button
        onClick={onToggle}
        className="h-6 px-2 shrink-0 inline-flex items-center gap-0.5 rounded-md text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        {open ? '收起批注' : '展开批注'}
      </button>
    </div>
  );
}

/** 页面元信息区里的三态行：色点 + 文案，dirty 顺带报还剩几条 */
export function ReviewStateLine({ state, remaining }: { state: PageReviewState; remaining: number }) {
  const label = state === 'dirty' && remaining > 0
    ? `${REVIEW_LABEL.dirty} · 还剩 ${remaining} 条`
    : REVIEW_LABEL[state];

  return (
    <div className="flex items-center gap-2">
      <span title={REVIEW_LABEL[state]} className={`w-1.5 h-1.5 rounded-full ${REVIEW_DOT[state]}`} />
      <span className="text-[12px] text-muted-foreground">{label}</span>
    </div>
  );
}

/** 问题 tab 顶部的横幅：全库有未审查改动的页面（三类都算），没有就整条不占位 */
export function ReviewBanner({ pages, onOpenPage }: {
  pages: WikiPage[];
  onOpenPage: (rel: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (pages.length === 0) return null;

  return (
    <div className="mb-3 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2.5">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center gap-2 text-[13px] text-foreground"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" />
        <span className="flex-1 text-left">{pages.length} 个页面有未审查改动</span>
        {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
      </button>
      {open && (
        <div className="mt-2 flex flex-col items-start gap-1 pl-[22px]">
          {pages.map(p => (
            <button
              key={p.rel}
              onClick={() => onOpenPage(p.rel)}
              title={p.rel}
              className="flex items-center gap-2 text-[12px] text-primary hover:underline"
            >
              <span className={typeDotClass(p.type)} />
              {p.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
