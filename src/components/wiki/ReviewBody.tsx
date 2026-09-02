/**
 * ReviewBody — 审查态下的正文（问题导向知识库 · 批 4b）
 *
 * 单拎一个文件是为了断开模块环：主栏版面（WikiReadingView）与预览栏（PeekColumn）都要用它，
 * 而预览栏本身由 WikiPageShell 渲染、外壳又由版面用——三者互相 import 会绕成一圈。
 */

import { Fragment, useMemo, type ReactNode } from 'react';
import type { WikiNameIndex } from '@/services/wiki/pageView';
import type { ReviewChange } from '@/services/wiki/reviewDiff';
import { splitBlocks } from '@/services/wiki/reviewBlocks';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { ReviewAnnotation } from './ReviewAnnotation';
import { WikiMarkdown } from './WikiMarkdown';

/**
 * 正文：没有待审查条目时就是常驻编辑器（批 3 之前是一整块 WikiMarkdown）；有条目时按
 * reviewBlocks 的切法逐块渲染——审查期间正文只读，
 * 在每条改动的 anchorIndex 前插一枚批注块。页头那一块不渲染（frontmatter 永远不进正文），
 * 但它的改动作为「页面元信息已更新」贴在最顶上。
 * 预览栏（PeekColumn）也用它出正文，两处正文因此同一套行为。
 */
export function ReviewBody({ content, body, editor, names, fromType, rel, changes, busy, onAccept, onRevert, onOpenPage }: {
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
}) {
  const annotated = changes.length > 0;
  const blocks = useMemo(() => (annotated ? splitBlocks(content).blocks : []), [annotated, content]);

  if (!annotated) {
    // 有编辑器就用编辑器：正文本身即可编辑，没有「进入编辑」这一步
    return editor ?? <WikiMarkdown body={body} names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} />;
  }

  const byAnchor = new Map<number, ReviewChange[]>();
  const frontmatterChanges: ReviewChange[] = [];
  for (const change of changes) {
    if (change.isFrontmatter) { frontmatterChanges.push(change); continue; }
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
    <div>
      {frontmatterChanges.map(annotation)}
      {blocks.map((block, i) => (
        <Fragment key={i}>
          {(byAnchor.get(i) ?? []).map(annotation)}
          {block.kind !== 'frontmatter' && (
            <WikiMarkdown body={block.text} names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} />
          )}
        </Fragment>
      ))}
      {/* 锚在文末之后的（末尾被删掉的那些段）挂在最后 */}
      {(byAnchor.get(blocks.length) ?? []).map(annotation)}
    </div>
  );
}


