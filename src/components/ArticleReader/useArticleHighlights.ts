/**
 * useArticleHighlights — 文章正文上的高亮：落回 Range（highlightAnchors）后用 CSS Custom Highlight API 上色。
 *
 * 不往正文里插 <mark>：正文是 dangerouslySetInnerHTML 的一整块，段落编号、KaTeX、复制带出处都按原样的 DOM 走，
 * 插节点会把它们一起打乱。画在 `::highlight()` 上，DOM 一个字不动。
 * 名字带上实例 id：主题工作区可能同时挂着好几篇文章（保活的标签、分屏），全局注册表不能互相顶掉。
 * 测试环境（jsdom）没有 CSS.highlights，只算 Range、不上色。
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { HIGHLIGHT_COLORS, type Highlight } from '@/services/wiki/highlights';
import { parsePosition, type HighlightAnchor } from '@/types/reader';
import { anchorHighlights, highlightAt } from './highlightAnchors';

/** 跳过去之后闪多久 */
const FLASH_MS = 1200;

function registry(): HighlightRegistry | null {
  return typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null;
}

export function useArticleHighlights(
  articleRef: RefObject<HTMLElement | null>,
  rootRef: RefObject<HTMLElement | null>,
  html: string,
  highlights: Highlight[] | undefined,
) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const names = useMemo(() => ({
    color: (c: string) => `reading-hl-${uid}-${c}`,
    note: `reading-hl-${uid}-note`,
    flash: `reading-hl-${uid}-flash`,
  }), [uid]);
  const rangesRef = useRef(new Map<string, Range>());
  /** 每落一次 Range 加一：页边标记跟着重算位置 */
  const [layoutVersion, setLayoutVersion] = useState(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const article = articleRef.current;
    const list = highlights ?? [];
    if (!article || !html) return;
    const ranges = anchorHighlights(article, list.map(h => {
      const pos = parsePosition(h.position);
      return { id: h.id, para: pos.type === 'para' ? pos.para : null, paragraphs: h.paragraphs };
    }));
    rangesRef.current = ranges;
    setLayoutVersion(v => v + 1);

    const reg = registry();
    if (!reg) return;
    for (const color of HIGHLIGHT_COLORS) {
      const own = list.filter(h => h.color === color).map(h => ranges.get(h.id)).filter((r): r is Range => !!r);
      reg.set(names.color(color), new window.Highlight(...own));
    }
    reg.set(names.note, new window.Highlight(...list.filter(h => h.note).map(h => ranges.get(h.id)).filter((r): r is Range => !!r)));
    return () => {
      for (const color of HIGHLIGHT_COLORS) reg.delete(names.color(color));
      reg.delete(names.note);
    };
  }, [articleRef, html, highlights, names]);

  useEffect(() => () => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    registry()?.delete(names.flash);
  }, [names]);

  /** 视口坐标上点中的是哪一处高亮 */
  const hitTest = useCallback((x: number, y: number) => highlightAt(rangesRef.current, x, y), []);

  const anchorOf = useCallback((id: string): HighlightAnchor | null => {
    const range = rangesRef.current.get(id);
    const root = rootRef.current;
    const article = articleRef.current;
    if (!range || !root || !article) return null;
    const rects = range.getClientRects();
    if (rects.length === 0) return null;
    const box = range.getBoundingClientRect();
    const rootBox = root.getBoundingClientRect();
    const column = article.getBoundingClientRect();
    return {
      x: box.left - rootBox.left + box.width / 2,
      y: box.top - rootBox.top,
      yBottom: box.bottom - rootBox.top,
      lastLineLeft: rects[rects.length - 1].left - rootBox.left,
      left: column.left - rootBox.left,
      right: column.right - rootBox.left,
    };
  }, [articleRef, rootRef]);

  const reveal = useCallback((id: string) => {
    const range = rangesRef.current.get(id);
    if (!range) return false;
    range.startContainer.parentElement?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const reg = registry();
    if (reg) {
      reg.set(names.flash, new window.Highlight(range));
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => reg.delete(names.flash), FLASH_MS);
    }
    return true;
  }, [names]);

  /** `::highlight()` 只能写在样式表里，名字又是运行时的，跟着组件出一段 <style> */
  const css = useMemo(() => [
    ...HIGHLIGHT_COLORS.map(c => `::highlight(${names.color(c)}) { background-color: var(--hl-${c}); }`),
    `::highlight(${names.note}) { text-decoration: underline dotted var(--fg-4); text-decoration-thickness: 1.5px; text-underline-offset: 4px; }`,
    `::highlight(${names.flash}) { background-color: color-mix(in oklab, var(--warning) 28%, transparent); }`,
  ].join('\n'), [names]);

  return { rangesRef, layoutVersion, hitTest, anchorOf, reveal, css };
}
