import type { JSONContent } from '@tiptap/react';

// 认目标的纯函数在 core（索引与界面共用）
import { bookIdFromTarget } from '@reading/core/wikiIndex/refs';
export { bookIdFromTarget, collectReferenceBooks } from '@reading/core/wikiIndex/refs';

/** 原书链接上的位置参数（`?pos=…`，值是阅读器的 cfiRange 原样）；没有就是 null */
export function bookPositionFromTarget(target: string): string | null {
  if (!bookIdFromTarget(target)) return null;
  const query = target.slice(5).split('?')[1];
  if (!query) return null;
  const raw = new URLSearchParams(query).get('pos');
  return raw ? raw : null;
}

/**
 * 段尾那个回原文的书角标的磁盘写法：`[[book:<id>?pos=<位置>]]`（位置要编码，
 * cfiRange 里带 `:` 与 `/`）；没有位置就只写 `[[book:<id>]]`（转写稿）。
 * 摘录页（excerpts）与从阅读器复制过来的正文（refClipboard）用的是同一副写法。
 * 摘录页里的高亮还会带 `&color=<颜色>`（默认黄色不写）。
 */
export function bookCitationRaw(bookId: string, position?: string | null, opts?: { color?: string }): string {
  if (!position) return `[[book:${bookId}]]`;
  // 高亮颜色（见 services/wiki/highlights）跟在位置后面；默认色调用方不传
  const color = opts?.color ? `&color=${opts.color}` : '';
  return `[[book:${bookId}?pos=${encodeURIComponent(position)}${color}]]`;
}

/** 同一个角标的节点形状：与解析 `[[book:…]]` 得到的一致（见 markdownRoundtrip 的 WikiLink） */
export function bookCitationNode(bookId: string, position?: string | null): JSONContent {
  const raw = bookCitationRaw(bookId, position);
  return {
    type: 'wikiLink',
    attrs: { raw, target: raw.slice(2, -2), alias: null, blockId: null },
  };
}

export function referencedBookIds(linkNames: string[]): string[] {
  return [...new Set(linkNames.map(bookIdFromTarget).filter((id): id is string => id !== null))];
}
