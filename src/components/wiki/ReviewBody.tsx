/**
 * ReviewBody — 审查态下的正文（问题导向知识库 · 批 4b；2026-10-18 改成正文标记 + 右栏批注）
 *
 * 单拎一个文件是为了断开模块环：主栏版面（WikiReadingView）与预览栏（PeekColumn）都要用它，
 * 而预览栏本身由 WikiPageShell 渲染、外壳又由版面用——三者互相 import 会绕成一圈。
 */

import { cloneElement, isValidElement, useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import type { JSONContent } from '@tiptap/react';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import { useElementWidth } from '@/hooks/useElementWidth';
import type { WikiNameIndex } from '@/services/wiki/pageView';
import type { ReviewChange } from '@/services/wiki/reviewDiff';
import { splitBlocks } from '@/services/wiki/reviewBlocks';
import { markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { parseNativeTopic } from '@/services/wiki/nativeTopic';
import { reviewNodes, serializeSnapshot } from '@/services/wiki/liveReviewDocs';
import type { LiveReviewProps } from './ReviewMargin';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import type { OpenBook } from './peekContext';
import { ReviewNoteCard, ReviewNotesHead } from './ReviewAnnotation';
import type { ReviewMark } from './reviewMarks';
import { WikiMarkdown } from './WikiMarkdown';
import { WikiEditor } from './WikiEditor';

/** 正文那一栏至少留这么宽，批注卡才放得到右边；再窄就退成每段右边一个蓝点，点开浮出批注卡 */
const BODY_MIN = 480;
const NOTE_COL = 212;
const NOTE_GAP = 24;
/** 批注列伸进卡片右侧内边距（DOC_CARD 的 px-9），把位置让给正文 */
const NOTE_OVERHANG = 32;

type Row = { key: string; content: ReactNode; change?: ReviewChange };

const MODULE_FENCE = /^\s*(`{3,}|~{3,})reading-(?:module|photos)\b/;

/**
 * 正文：没有待审查条目时就是常驻编辑器（批 3 之前是一整块 WikiMarkdown）；有条目时按
 * reviewBlocks 的切法逐块渲染——审查期间正文只读，改动标在正文里、批注卡放在右边一列（AnnotatedBody）。
 * 页头那一块不渲染（frontmatter 永远不进正文），
 * 页头改动也不出条目（只改页头不算待审查）。
 * 预览栏（PeekColumn）也用它出正文，两处正文因此同一套行为。
 */
export function ReviewBody({ content, body, editor, names, fromType, rel, changes, busy, onAccept, onRevert, onAcceptAll, onRevertAll, onCollapse, snapshot = null, onAcceptSnapshot, onOpenPage, onOpenBook, blockEditor = false }: {
  content: string;
  body: string;
  /** 常驻编辑器：没有待审查条目时正文就是它 */
  editor?: ReactNode;
  names: WikiNameIndex;
  fromType?: WikiPageType;
  rel: string;
  changes: ReviewChange[];
  busy: boolean;
  onAccept: (changeId: string) => void;
  onRevert: (changeId: string) => void;
  /** 批注列头的「全部保留 / 全部撤销 / 收起批注」；不给就不出那个按钮 */
  onAcceptAll?: () => void;
  onRevertAll?: () => void;
  onCollapse?: () => void;
  /**
   * 审查快照与「保留一条后落新快照」：两样都给、又有可写的常驻编辑器时，批注展开也照常能编辑
   * （改动标记画在编辑器里、批注卡在右边，见 ReviewMargin）；否则退回逐块只读渲染
   */
  snapshot?: string | null;
  onAcceptSnapshot?: (snapshot: string) => void;
  onOpenPage: (rel: string) => void;
  onOpenBook?: OpenBook;
  /**
   * Markdown 块也用只读编辑器画（默认用 WikiMarkdown）：速递正文里的订阅条目角标 `[[feed:…]]`
   * 只有编辑器那套节点会画，WikiMarkdown 会把它当成一条找不到的页面链接
   */
  blockEditor?: boolean;
}) {
  const { t } = useTranslation('editor');
  const annotated = changes.length > 0;
  const native = useMemo(() => parseNativeTopic(content), [content]);
  const blocks = useMemo(() => (annotated ? splitBlocks(content).blocks : []), [annotated, content]);

  // 「粘贴自动带出处」靠复制那一刻由 WikiEditor 往源段落写一个块 id（handleRefCopy）。
  // 审查态的正文是按 reviewBlocks 切碎了逐块渲染的，每一块自成一份文档，块 id 既对不上整页
  // 的位置也没法安全写回磁盘（用户还没决定要不要这些改动），所以这些块传 citable={false}，
  // 复制出去的只是纯文本。不能让用户在毫不知情的情况下丢引用——所以在复制那一刻直说一句。
  // 只提示，不拦截：普通复制照常。
  const warnNoRef = useCallback(() => {
    if (!window.getSelection()?.toString().trim()) return;
    toast(i18n.t('editor:review.citeBlocked'), { duration: 2500 });
  }, []);

  const live = annotated && snapshot !== null && !!onAcceptSnapshot && isValidElement(editor);
  const liveBase = useMemo(() => (live ? safeNodes(content, rel) : null), [live, content, rel]);
  const liveSnapshot = useMemo(() => (live && snapshot !== null ? safeNodes(snapshot, rel) : null), [live, snapshot, rel]);
  if (live && liveBase && liveSnapshot) {
    const liveReview: LiveReviewProps = {
      base: liveBase,
      snapshot: liveSnapshot,
      busy,
      // 已经没有待审条目：快照直接对齐到磁盘全文（逐字节一致，页面立刻转已审查）
      onAccept: (nodes, settled) => onAcceptSnapshot!(settled ? content : serializeSnapshot(nodes, content, rel)),
      onAcceptAll: onAcceptAll ?? (() => {}),
      onCollapse,
    };
    return cloneElement(editor as ReactElement<{ liveReview?: LiveReviewProps }>, { liveReview });
  }

  if (!annotated) {
    // 有编辑器就用编辑器：正文本身即可编辑，没有「进入编辑」这一步
    return editor ?? (native ? (
      <WikiEditor key={content} document={native.doc} readOnly names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
    ) : <WikiEditor key={body} body={body} readOnly names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />);
  }

  return (
    <AnnotatedBody
      blocks={blocks}
      changes={changes}
      busy={busy}
      onAccept={onAccept}
      onRevert={onRevert}
      onAcceptAll={onAcceptAll}
      onRevertAll={onRevertAll}
      onCollapse={onCollapse}
      onCopy={warnNoRef}
      renderBlock={(text, kind, mark, key) => {
        const shared = { readOnly: true, citable: false, fragment: true, names, fromType, rel, onOpenPage, onOpenBook, reviewMark: mark } as const;
        if (kind === 'tiptap') {
          return <WikiEditor key={key} document={{ type: 'doc', content: [JSON.parse(text)] }} {...shared} />;
        }
        if (kind === 'frontmatter') return null;
        // 自定义模块只有编辑器那套节点画得出来（WikiMarkdown 会画成空白）
        if (blockEditor || mark || MODULE_FENCE.test(text)) return <WikiEditor key={key} body={text} {...shared} />;
        return <WikiMarkdown key={key} body={text} names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />;
      }}
      showNoteLabel={t('review.showNote')}
    />
  );
}

/** 解析不了（极少见）就不走边看边编辑，退回只读批注 */
function safeNodes(text: string, rel: string) {
  try {
    return reviewNodes(text, rel);
  } catch {
    return null;
  }
}

/** 改写那一块的旧版本，交给 reviewMarks 逐词比 */
function oldDoc(change: ReviewChange): JSONContent {
  const text = change.oldText ?? '';
  return change.isTiptap ? { type: 'doc', content: [JSON.parse(text)] } : markdownToDoc(text);
}

/**
 * 批注展开时的正文：逐块一行，每行左边是正文、右边是这一块的批注卡（Google Docs 那样跟着段落走）。
 * 删掉的段按快照里的样子画在原位并划掉；新加的段整段标蓝；改写的段只标改了的那几个字。
 * 宽度不够放右栏时退成每段右边一个蓝点，点开浮出批注卡；列头挪到正文上方一条。
 */
function AnnotatedBody({ blocks, changes, busy, onAccept, onRevert, onAcceptAll, onRevertAll, onCollapse, onCopy, renderBlock, showNoteLabel }: {
  blocks: ReturnType<typeof splitBlocks>['blocks'];
  changes: ReviewChange[];
  busy: boolean;
  onAccept: (changeId: string) => void;
  onRevert: (changeId: string) => void;
  onAcceptAll?: () => void;
  onRevertAll?: () => void;
  onCollapse?: () => void;
  onCopy: () => void;
  renderBlock: (text: string, kind: string, mark: ReviewMark | undefined, key: string) => ReactNode;
  showNoteLabel: string;
}) {
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(rootEl);
  const side = width === 0 || width >= BODY_MIN + NOTE_GAP + NOTE_COL - NOTE_OVERHANG;
  const [activeId, setActiveId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const rows = useMemo(() => {
    const removedAt = new Map<number, ReviewChange[]>();
    const changedAt = new Map<number, ReviewChange>();
    for (const change of changes) {
      const at = Math.min(Math.max(change.anchorIndex, 0), blocks.length);
      if (change.kind === 'removed') removedAt.set(at, [...(removedAt.get(at) ?? []), change]);
      else changedAt.set(at, change);
    }
    const out: Row[] = [];
    const pushRemoved = (at: number) => {
      for (const change of removedAt.get(at) ?? []) {
        out.push({
          key: change.id,
          change,
          content: renderBlock(change.oldText ?? '', change.isTiptap ? 'tiptap' : 'paragraph', { mode: 'delete' }, change.id),
        });
      }
    };
    blocks.forEach((block, i) => {
      pushRemoved(i);
      if (block.kind === 'frontmatter') return;
      const change = changedAt.get(i);
      let mark: ReviewMark | undefined;
      if (change?.kind === 'added') mark = { mode: 'insert' };
      else if (change?.kind === 'rewritten') {
        try {
          mark = { mode: 'rewrite', old: oldDoc(change) };
        } catch {
          mark = { mode: 'insert' };
        }
      }
      out.push({ key: change?.id ?? `b${i}`, change, content: renderBlock(block.text, block.kind, mark, change ? change.id : block.text) });
    });
    pushRemoved(blocks.length);
    return out;
  }, [blocks, changes, renderBlock]);

  const card = (change: ReviewChange) => (
    <ReviewNoteCard
      change={change}
      busy={busy}
      active={activeId === change.id}
      onActivate={() => setActiveId(id => (id === change.id ? null : change.id))}
      onAccept={() => { setOpenId(null); onAccept(change.id); }}
      onRevert={() => { setOpenId(null); onRevert(change.id); }}
    />
  );
  const grid = side ? 'grid-cols-[minmax(0,1fr)_212px] gap-x-6' : 'grid-cols-[minmax(0,1fr)_28px] gap-x-3';
  const head = <ReviewNotesHead busy={busy} onAcceptAll={onAcceptAll} onRevertAll={onRevertAll} onCollapse={onCollapse} bar={!side} />;

  return (
    <div ref={setRootEl} onCopy={onCopy} data-review-body="" className={cn(side && '-mr-8')}>
      {side ? (
        <div className={cn('mb-3 grid', grid)}><div />{head}</div>
      ) : head}
      {rows.map(row => (
        <div
          key={row.key}
          data-review-row={row.change?.id}
          data-review-active={row.change && activeId === row.change.id ? '' : undefined}
          className={cn('grid items-start', grid)}
        >
          <div className="min-w-0">{row.content}</div>
          {row.change && (side ? (
            <div className="pt-1 pb-3">{card(row.change)}</div>
          ) : (
            <div className="relative pt-1">
              <button
                type="button"
                aria-label={showNoteLabel}
                aria-expanded={openId === row.change.id}
                onClick={() => { const id = row.change!.id; setOpenId(current => (current === id ? null : id)); setActiveId(id); }}
                className={cn('flex size-7 items-center justify-center rounded-full outline-hidden hover:bg-review-soft focus-visible:ring-2 focus-visible:ring-[var(--review-line)]', openId === row.change.id && 'bg-review-soft')}
              >
                <span aria-hidden="true" className="size-2 rounded-full bg-review" />
              </button>
              {openId === row.change.id && (
                <div className="absolute top-0 right-9 z-30 w-[264px] rounded-xl bg-popover p-2 shadow-lg ring-1 ring-foreground/5">
                  {card(row.change)}
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
