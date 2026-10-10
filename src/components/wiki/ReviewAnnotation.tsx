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
import { useTranslation } from 'react-i18next';
import type { ReviewChange, ReviewChangeKind } from '@/services/wiki/reviewDiff';
import type { PageReviewState } from '@/services/wiki/reviewEngine';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { docToMarkdown } from '@/services/wiki/markdownRoundtrip';
import { REVIEW_DOT, REVIEW_LABEL, typeDotClass } from './wikiVisuals';

/** 三种条目的左边框色：改写暖金 / 新增绿 / 删除红 */
const KIND_BORDER: Record<ReviewChangeKind, string> = {
  rewritten: 'border-l-warning',
  added: 'border-l-success',
  removed: 'border-l-danger',
};

/** 改动原文原样展示：等宽小字号，不再当 markdown 渲染一遍（要看的是字面差异） */
function ChangeText({ label, text, struck }: { label: string; text: string; struck?: boolean }) {
  return (
    <div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div
        className={`whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed ${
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
  const { t } = useTranslation('editor');
  const [open, setOpen] = useState(!change.isFrontmatter);
  const readable = (text: string | undefined) => text === undefined || !change.isTiptap
    ? text
    : docToMarkdown({ type: 'doc', content: [JSON.parse(text)] });
  const oldText = readable(change.oldText);
  const newText = readable(change.newText);

  return (
    <div className={`not-prose my-3 rounded-r-lg border-l-2 ${KIND_BORDER[change.kind]} bg-muted/40 px-3.5 py-2.5`}>
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-semibold text-foreground">
          {change.isFrontmatter ? t('review.frontmatterUpdated') : t(`review.kind.${change.kind}`)}
        </span>
        {change.isFrontmatter && (
          <button
            onClick={() => setOpen(v => !v)}
            className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
          >
            {open ? <ChevronDown className="size-2.5" /> : <ChevronRight className="size-2.5" />}
            {open ? t('review.collapse') : t('review.expand')}
          </button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          {oldText !== undefined && <ChangeText label={t('review.before')} text={oldText} struck />}
          {newText !== undefined && <ChangeText label={t('review.after')} text={newText} />}
          {change.isTiptap && oldText === newText && <div className="text-[11px] text-muted-foreground">{t('review.formatUpdated')}</div>}
        </div>
      )}
      <div className="mt-2.5 flex items-center gap-2">
        <button
          onClick={onAccept}
          disabled={busy}
          className="h-6 px-2.5 rounded-md bg-success text-white text-xs hover:bg-success/90 disabled:opacity-50 transition-colors"
        >
          {t('review.accept')}
        </button>
        <button
          onClick={onRevert}
          disabled={busy}
          className="h-6 px-2.5 rounded-md border border-border text-xs text-foreground/80 hover:bg-muted disabled:opacity-50 transition-colors"
        >
          {t('review.revert')}
        </button>
      </div>
    </div>
  );
}

/** 从未审查页顶部那条：唯一的整页动作 */
export function ReviewNeverBar({ busy, onMarkSeen }: { busy: boolean; onMarkSeen: () => void }) {
  const { t } = useTranslation('editor');
  return (
    <div className="mb-4 flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3.5 py-2">
      <span className={`size-1.5 shrink-0 rounded-full ${REVIEW_DOT.never}`} />
      <span className="flex-1 text-xs text-foreground">{t('review.neverReviewed')}</span>
      <button
        onClick={onMarkSeen}
        disabled={busy}
        className="h-6 px-2.5 shrink-0 rounded-md bg-primary text-primary-foreground text-xs hover:bg-primary/90 disabled:opacity-50 transition-colors"
      >
        {t('review.markSeen')}
      </button>
    </div>
  );
}

/**
 * 有未审查改动的页面顶部那条：提示 + 全部保留 + 收起/展开批注（打开页面默认展开）。
 *
 * 有待审查改动时正文是只读的（先审查再写），所以这里给一个「全部保留」一键清空——
 * 只想改个错别字的时候不必逐条点。
 */
export function ReviewDirtyBar({ open, onToggle, busy, onAcceptAll }: {
  open: boolean;
  onToggle: () => void;
  busy: boolean;
  onAcceptAll: () => void;
}) {
  const { t } = useTranslation('editor');
  return (
    <div className="mb-4 flex items-center gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2">
      <span className={`size-1.5 shrink-0 rounded-full ${REVIEW_DOT.dirty}`} />
      <span className="flex-1 text-xs text-foreground">{t('review.dirty')}</span>
      <button
        onClick={onAcceptAll}
        disabled={busy}
        title={t('review.acceptAllTitle')}
        className="h-6 px-2 shrink-0 inline-flex items-center rounded-md text-xs text-foreground/80 hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
      >
        {t('review.acceptAll')}
      </button>
      <button
        onClick={onToggle}
        className="h-6 px-2 shrink-0 inline-flex items-center gap-0.5 rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        {open ? t('review.collapseNotes') : t('review.expandNotes')}
      </button>
    </div>
  );
}

/** 页面元信息区里的三态行：色点 + 文案（不报条数） */
export function ReviewStateLine({ state }: { state: PageReviewState }) {
  return (
    <div className="flex items-center gap-2">
      <span title={REVIEW_LABEL[state]} className={`size-1.5 rounded-full ${REVIEW_DOT[state]}`} />
      <span className="text-[11px] text-muted-foreground">{REVIEW_LABEL[state]}</span>
    </div>
  );
}

/** 问题 tab 顶部的横幅：全库有未审查改动的页面（三类都算），没有就整条不占位 */
export function ReviewBanner({ pages, onOpenPage }: {
  pages: WikiPage[];
  onOpenPage: (rel: string) => void;
}) {
  const { t } = useTranslation('editor');
  const [open, setOpen] = useState(false);
  if (pages.length === 0) return null;

  return (
    <div className="mb-3 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2.5">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center gap-2 text-xs text-foreground"
      >
        <AlertTriangle className="size-3 shrink-0 text-warning" />
        <span className="flex-1 text-left">{t('review.banner')}</span>
        {open ? <ChevronDown className="size-3 text-muted-foreground" /> : <ChevronRight className="size-3 text-muted-foreground" />}
      </button>
      {open && (
        <div className="mt-2 flex flex-col items-start gap-1 pl-[22px]">
          {pages.map(p => (
            <button
              key={p.rel}
              onClick={() => onOpenPage(p.rel)}
              title={p.rel}
              className="flex items-center gap-2 text-[11px] text-primary hover:underline"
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
