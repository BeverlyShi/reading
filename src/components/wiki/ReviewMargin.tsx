/**
 * ReviewMargin — 常驻编辑器右边那一列批注卡（AI 改动批注改版 · 第二步）
 *
 * 条目从 reviewLive 的插件状态里读，每张卡对齐到正文里它那一处（带 data-review-id 的节点 / 被删段的占位），
 * 卡片挨得太近就往下顺延，不叠在一起。宽度不够时（side = false）退成每处右边一个蓝点，点开浮出卡片。
 * ✓ 保留只动快照（onAccept 交给调用方落库），✗ 撤销是一次普通编辑。
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { acceptLive, diffNodes, type LiveChange, type ReviewNodes } from '@/services/wiki/liveReview';
import type { ReviewChange } from '@/services/wiki/reviewDiff';
import { ReviewNoteCard, ReviewNotesHead } from './ReviewAnnotation';
import {
  liveReviewState,
  revertAllLive,
  revertLiveChange,
  setLiveReviewActive,
  type LiveReviewConfig,
  type LiveReviewState,
} from './reviewLive';

/** 调用方（ReviewBody）交给编辑器的批注态 */
export interface LiveReviewProps {
  /** 磁盘上已知的那一版（顶层节点） */
  base: ReviewNodes;
  /** 审查快照（顶层节点） */
  snapshot: ReviewNodes;
  busy: boolean;
  /** ✓ 保留之后的新快照；settled = 已经没有待审条目了（调用方直接把快照对齐到磁盘全文） */
  onAccept: (snapshot: ReviewNodes, settled: boolean) => void;
  onAcceptAll: () => void;
  onCollapse?: () => void;
}

/** 批注列宽、与正文的间距、伸进卡片右内边距的那一截（同 ReviewBody 的只读版） */
export const MARGIN_COL = 212;
export const MARGIN_GAP = 24;
export const MARGIN_OVERHANG = 32;
const CARD_GAP = 8;

/** 编辑器里的批注态（插件状态随每个事务刷新） */
function useLiveState(editor: Editor): LiveReviewState | undefined {
  const [state, setState] = useState(() => liveReviewState(editor.state));
  useEffect(() => {
    const update = () => setState(liveReviewState(editor.state));
    update();
    editor.on('transaction', update);
    return () => { editor.off('transaction', update); };
  }, [editor]);
  return state;
}

/** 批注卡要的 ReviewChange 形状：节点按原生 JSON 交过去 */
function asReviewChange(change: LiveChange): ReviewChange {
  return {
    id: change.id,
    kind: change.kind,
    ...(change.oldNode ? { oldText: JSON.stringify(change.oldNode) } : {}),
    ...(change.newNode ? { newText: JSON.stringify(change.newNode) } : {}),
    anchorIndex: change.curIndex,
    snapshotIndex: change.snapIndex,
    isFrontmatter: false,
    isTiptap: true,
  };
}

function useActions(editor: Editor, state: LiveReviewState | undefined, live: LiveReviewProps) {
  return {
    accept: (change: LiveChange) => {
      if (!state) return;
      const next = acceptLive(state.merged, change);
      live.onAccept(next, diffNodes(next, state.current).length === 0);
    },
    revert: (change: LiveChange) => revertLiveChange(editor, change),
    revertAll: () => {
      const current = liveReviewState(editor.state);
      if (current) revertAllLive(editor, current.merged);
    },
    activate: (id: string) => setLiveReviewActive(editor, state?.active === id ? null : id),
  };
}

/** 窄屏时横在正文上方的那一条（宽屏时列头在批注列顶上，见 ReviewMargin） */
export function LiveReviewBar({ editor, live }: { editor: Editor; live: LiveReviewProps }) {
  const state = useLiveState(editor);
  const actions = useActions(editor, state, live);
  if (!state?.changes.length) return null;
  return <ReviewNotesHead bar busy={live.busy} onAcceptAll={live.onAcceptAll} onRevertAll={actions.revertAll} onCollapse={live.onCollapse} />;
}

export function ReviewMargin({ editor, column, side, live }: {
  editor: Editor;
  /** 正文那一栏（定位参照） */
  column: HTMLElement;
  side: boolean;
  live: LiveReviewProps;
}) {
  const { t } = useTranslation('editor');
  const state = useLiveState(editor);
  const actions = useActions(editor, state, live);
  const changes = useMemo(() => state?.changes ?? [], [state]);
  const [openId, setOpenId] = useState<string | null>(null);

  // 比出来已经一条都没有了（用户在 AI 改过的段里动了手、或比对口径的细微差别）：快照对齐到磁盘全文，页面转已审查
  const settledFor = useRef<LiveReviewConfig | null>(null);
  useEffect(() => {
    if (!state?.config || state.changes.length > 0 || settledFor.current === state.config) return;
    settledFor.current = state.config;
    live.onAccept(state.merged, true);
  }, [state, live]);

  // 每张卡对齐到它那一处；挨得太近就往下顺延
  const headRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const [tops, setTops] = useState<Record<string, number>>({});
  const [, setTick] = useState(0);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setTick(n => n + 1));
    observer.observe(column);
    return () => observer.disconnect();
  }, [column]);
  useLayoutEffect(() => {
    const origin = column.getBoundingClientRect().top;
    let floor = side ? (headRef.current?.offsetHeight ?? 0) + 12 : 0;
    const next: Record<string, number> = {};
    for (const change of changes) {
      const anchor = editor.view.dom.querySelector<HTMLElement>(`[data-review-id="${change.id}"]`);
      const want = anchor ? anchor.getBoundingClientRect().top - origin : floor;
      const top = side ? Math.max(want, floor) : want;
      next[change.id] = Math.round(top);
      floor = top + (cardRefs.current.get(change.id)?.offsetHeight ?? 64) + CARD_GAP;
    }
    setTops(current => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  });

  if (!state?.config || changes.length === 0) return null;

  const card = (change: LiveChange) => (
    <ReviewNoteCard
      change={asReviewChange(change)}
      busy={live.busy}
      active={state.active === change.id}
      onActivate={() => actions.activate(change.id)}
      onAccept={() => { setOpenId(null); actions.accept(change); }}
      onRevert={() => { setOpenId(null); actions.revert(change); }}
    />
  );

  if (!side) {
    return (
      <div className="absolute inset-y-0 right-0 w-7">
        {changes.map(change => (
          <div key={change.id} className="absolute right-0" style={{ top: tops[change.id] ?? 0 }}>
            <button
              type="button"
              aria-label={t('review.showNote')}
              aria-expanded={openId === change.id}
              onClick={() => { setOpenId(id => (id === change.id ? null : change.id)); actions.activate(change.id); }}
              className={cn('flex size-7 items-center justify-center rounded-full outline-hidden hover:bg-review-soft focus-visible:ring-2 focus-visible:ring-[var(--review-line)]', openId === change.id && 'bg-review-soft')}
            >
              <span aria-hidden="true" className="size-2 rounded-full bg-review" />
            </button>
            {openId === change.id && (
              <div className="absolute top-0 right-9 z-30 w-[264px] rounded-xl bg-popover p-2 shadow-lg ring-1 ring-foreground/5">
                {card(change)}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-y-0 right-0" style={{ width: MARGIN_COL }}>
      <div ref={headRef} className="pointer-events-auto absolute inset-x-0 top-0">
        <ReviewNotesHead busy={live.busy} onAcceptAll={live.onAcceptAll} onRevertAll={actions.revertAll} onCollapse={live.onCollapse} />
      </div>
      {changes.map(change => (
        <div
          key={change.id}
          ref={el => { if (el) cardRefs.current.set(change.id, el); else cardRefs.current.delete(change.id); }}
          // 跟随锚点用 translateY 挪（合成层），不逐帧改 top
          className="pointer-events-auto absolute inset-x-0 top-0 transition-transform duration-(--motion-micro) ease-(--ease-out) motion-reduce:transition-none"
          style={{ transform: `translateY(${tops[change.id] ?? 0}px)` }}
        >
          {card(change)}
        </div>
      ))}
    </div>
  );
}
