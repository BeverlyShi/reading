/**
 * ReviewAnnotation — 审查态的几件零件（AI 改动批注改版，2026-10-18 起照 Word / Google Docs 的批注）
 *
 * 磁盘上的文件已经是新版本，应用手里只有上次审查的快照。改了什么直接标在正文里（reviewMarks：
 * 新加的字淡蓝底、删掉的字划掉），正文右边一列放批注卡，一条改动一张：
 *   · ✓ 保留 = 认可这条改动，快照向当前内容靠拢，磁盘文件不动；
 *   · ✗ 撤销 = 拒绝这条改动，那一段回滚成快照里的版本并写盘。
 * 批注卡只说「AI 做了什么」加一句摘要，不再把整段新旧文字重抄一遍。条目全部处理完页面转「已审查」，右栏随之收起。
 *
 * 这一组件只管画，数据与动作在 usePageReview，摆放在 ReviewBody。
 */

import { useMemo } from 'react';
import { Check, ChevronRight, Sparkle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { ReviewChange } from '@/services/wiki/reviewDiff';
import { markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { blockGist, plainTextOfJson, rewriteGist } from '@/services/wiki/reviewInlineDiff';

/** 一块改动的纯文本（tiptap 块是 JSON 节点，其余是 markdown） */
export function changePlainText(text: string | undefined, isTiptap?: boolean): string {
  if (!text) return '';
  try {
    return plainTextOfJson(isTiptap ? { type: 'doc', content: [JSON.parse(text)] } : markdownToDoc(text));
  } catch {
    return text;
  }
}

const ICON_BTN = 'inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--review-line)] disabled:opacity-40';

/** 正文右边的一张批注卡：「AI 改写」+ ✓ ✗ + 一句摘要（点摘要把正文里那一处加深） */
export function ReviewNoteCard({ change, busy, active, onActivate, onAccept, onRevert }: {
  change: ReviewChange;
  busy: boolean;
  active: boolean;
  onActivate: () => void;
  onAccept: () => void;
  onRevert: () => void;
}) {
  const { t } = useTranslation('editor');
  const gist = useMemo(() => {
    const oldText = changePlainText(change.oldText, change.isTiptap);
    const newText = changePlainText(change.newText, change.isTiptap);
    if (change.kind === 'added') return { added: blockGist(newText) };
    if (change.kind === 'removed') return { removed: blockGist(oldText) };
    return rewriteGist(oldText, newText);
  }, [change]);

  return (
    <div
      data-review-card={change.id}
      className={cn(
        'rounded-[10px] border bg-background px-3 pt-1.5 pb-2.5 shadow-xs transition-[border-color,box-shadow]',
        active ? 'border-[var(--review-line)] shadow-[0_2px_12px_rgba(127,163,236,0.22)]' : 'border-border',
      )}
    >
      <div className="-mr-1.5 flex items-center gap-2">
        <span className="flex flex-1 items-center gap-1.5 text-[11px] font-semibold text-foreground/80">
          <Sparkle aria-hidden="true" className="size-3 text-review" />
          {t(`review.note.${change.kind}`)}
        </span>
        <button
          type="button"
          onClick={onAccept}
          disabled={busy}
          aria-label={t('review.keep')}
          title={t('review.keep')}
          className={cn(ICON_BTN, 'text-foreground/70 hover:bg-review-soft hover:text-foreground')}
        >
          <Check className="size-3.5" strokeWidth={2.25} />
        </button>
        <button
          type="button"
          onClick={onRevert}
          disabled={busy}
          aria-label={t('review.undo')}
          title={t('review.undo')}
          className={cn(ICON_BTN, 'hover:bg-muted hover:text-foreground')}
        >
          <X className="size-3.5" strokeWidth={2.25} />
        </button>
      </div>
      <button
        type="button"
        onClick={onActivate}
        aria-pressed={active}
        className="mt-0.5 line-clamp-2 block w-full text-left text-[11px] leading-relaxed break-words text-muted-foreground outline-hidden"
      >
        {gist === null ? t('review.formatUpdated') : (
          <>
            {gist.removed !== undefined && gist.added !== undefined ? (
              <>
                <span className="review-del">{gist.removed}</span>{' → '}<span className="review-ins text-foreground">{gist.added}</span>
              </>
            ) : gist.removed !== undefined ? (
              t('review.gist.removed', { text: gist.removed })
            ) : (
              t('review.gist.added', { text: gist.added })
            )}
          </>
        )}
      </button>
    </div>
  );
}

/** 批注一列的列头（宽屏在右栏顶上；窄屏在正文上方一条）：提示 + 全部保留 + 全部撤销 + 收起批注 */
export function ReviewNotesHead({ busy, onAcceptAll, onRevertAll, onCollapse, bar = false }: {
  busy: boolean;
  onAcceptAll?: () => void;
  onRevertAll?: () => void;
  onCollapse?: () => void;
  /** 窄屏：横在正文上方的一条淡蓝底 */
  bar?: boolean;
}) {
  const { t } = useTranslation('editor');
  const link = 'shrink-0 text-[11px] transition-colors hover:underline disabled:opacity-50';
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', bar && 'mb-5 rounded-lg bg-review-soft/70 px-3 py-2')}>
      <span className={cn('flex items-center gap-1.5 text-[11px] font-semibold text-foreground', bar ? 'mr-auto' : 'basis-full')}>
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-review" />
        {t('review.dirty')}
      </span>
      {onAcceptAll && (
        <button type="button" onClick={onAcceptAll} disabled={busy} title={t('review.acceptAllTitle')} className={cn(link, 'font-semibold text-foreground')}>
          {t('review.acceptAll')}
        </button>
      )}
      {onRevertAll && (
        <button type="button" onClick={onRevertAll} disabled={busy} title={t('review.revertAllTitle')} className={cn(link, 'text-muted-foreground hover:text-foreground')}>
          {t('review.revertAll')}
        </button>
      )}
      {onCollapse && (
        <button type="button" onClick={onCollapse} className={cn(link, 'text-muted-foreground hover:text-foreground')}>
          {t('review.collapseNotes')}
        </button>
      )}
    </div>
  );
}

/**
 * 批注收起时正文上方那一行：提示 + 全部保留 + 展开批注（收起后正文就是常驻编辑器，照常可写）。
 * 批注展开时什么都不出——提示与按钮挪到批注那一列的列头（ReviewNotesHead）。
 */
export function ReviewDirtyBar({ open, onToggle, busy, onAcceptAll }: {
  open: boolean;
  onToggle: () => void;
  busy: boolean;
  onAcceptAll: () => void;
}) {
  const { t } = useTranslation('editor');
  if (open) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
      <span className="flex items-center gap-1.5 text-foreground">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-review" />
        {t('review.dirty')}
      </span>
      <button type="button" onClick={onAcceptAll} disabled={busy} title={t('review.acceptAllTitle')} className="font-semibold text-foreground hover:underline disabled:opacity-50">
        {t('review.acceptAll')}
      </button>
      <button type="button" onClick={onToggle} className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3" />
        {t('review.expandNotes')}
      </button>
    </div>
  );
}
