import type { TocItem } from '@/types/book';
import { normalizeHref } from '@/utils/hrefUtils';

/**
 * 展平嵌套 TOC，建立 normalizeHref(href) → label 的查找表。
 * 同一 href 出现多次时保留首次出现的 label（父级优先于子级，深度优先遍历天然满足）。
 */
export function buildTocTitleMap(toc: TocItem[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  const walk = (items: TocItem[]) => {
    for (const item of items) {
      const key = normalizeHref(item.href);
      const label = item.label?.trim();
      if (key && label && !map.has(key)) map.set(key, label);
      if (item.subitems?.length) walk(item.subitems);
    }
  };
  walk(toc ?? []);
  return map;
}

/** 查某个 spine href 对应的章节名；查不到返回 null（保持现状，不猜）。 */
export function lookupChapterTitle(
  map: Map<string, string>,
  chapterHref: string,
): string | null {
  return map.get(normalizeHref(chapterHref)) ?? null;
}
