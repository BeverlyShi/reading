/**
 * ReviewBody — 审查态下的正文（问题导向知识库 · 批 4b）
 *
 * 单拎一个文件是为了断开模块环：主栏版面（WikiReadingView）与预览栏（PeekColumn）都要用它，
 * 而预览栏本身由 WikiPageShell 渲染、外壳又由版面用——三者互相 import 会绕成一圈。
 */

import { Fragment, useCallback, useMemo, type ReactNode } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import type { WikiNameIndex } from '@/services/wiki/pageView';
import type { ReviewChange } from '@/services/wiki/reviewDiff';
import { splitBlocks } from '@/services/wiki/reviewBlocks';
import { parseNativeTopic } from '@/services/wiki/nativeTopic';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import type { OpenBook } from './peekContext';
import { ReviewAnnotation } from './ReviewAnnotation';
import { WikiMarkdown } from './WikiMarkdown';
import { WikiEditor } from './WikiEditor';

/**
 * 正文：没有待审查条目时就是常驻编辑器（批 3 之前是一整块 WikiMarkdown）；有条目时按
 * reviewBlocks 的切法逐块渲染——审查期间正文只读，
 * 在每条改动的 anchorIndex 前插一枚批注块。页头那一块不渲染（frontmatter 永远不进正文），
 * 页头改动也不出条目（只改页头不算待审查）。
 * 预览栏（PeekColumn）也用它出正文，两处正文因此同一套行为。
 */
export function ReviewBody({ content, body, editor, names, fromType, rel, changes, busy, onAccept, onRevert, onOpenPage, onOpenBook, blockEditor = false }: {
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
  onOpenPage: (rel: string) => void;
  onOpenBook?: OpenBook;
  /**
   * Markdown 块也用只读编辑器画（默认用 WikiMarkdown）：速递正文里的订阅条目角标 `[[feed:…]]`
   * 只有编辑器那套节点会画，WikiMarkdown 会把它当成一条找不到的页面链接
   */
  blockEditor?: boolean;
}) {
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

  if (!annotated) {
    // 有编辑器就用编辑器：正文本身即可编辑，没有「进入编辑」这一步
    return editor ?? (native ? (
      <WikiEditor key={content} document={native.doc} readOnly names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
    ) : <WikiEditor key={body} body={body} readOnly names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />);
  }

  const byAnchor = new Map<number, ReviewChange[]>();
  for (const change of changes) {
    const at = Math.min(Math.max(change.anchorIndex, 0), blocks.length);
    byAnchor.set(at, [...(byAnchor.get(at) ?? []), change]);
  }

  const annotation = (change: ReviewChange) => (
    <ReviewAnnotation
      key={change.id}
      change={change}
      busy={busy}
      onAccept={() => onAccept(change.id)}
      onRevert={() => onRevert(change.id)}
    />
  );

  return (
    <div onCopy={warnNoRef}>
      {blocks.map((block, i) => (
        <Fragment key={i}>
          {(byAnchor.get(i) ?? []).map(annotation)}
          {block.kind === 'tiptap' ? (
            <WikiEditor
              key={block.text}
              document={{ type: 'doc', content: [JSON.parse(block.text)] }}
              readOnly
              citable={false}
              fragment
              names={names}
              fromType={fromType}
              rel={rel}
              onOpenPage={onOpenPage} onOpenBook={onOpenBook}
            />
          ) : block.kind !== 'frontmatter' && (blockEditor ? (
            <WikiEditor
              key={block.text}
              body={block.text}
              readOnly
              citable={false}
              fragment
              names={names}
              fromType={fromType}
              rel={rel}
              onOpenPage={onOpenPage} onOpenBook={onOpenBook}
            />
          ) : (
            <WikiMarkdown body={block.text} names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
          ))}
        </Fragment>
      ))}
      {/* 锚在文末之后的（末尾被删掉的那些段）挂在最后 */}
      {(byAnchor.get(blocks.length) ?? []).map(annotation)}
    </div>
  );
}
