/**
 * refs — 正文里几种「不是页面的链接目标」与块 id 的认法（2026-12 从界面 bookReference / feedReference / blockIds 搬来，
 * 索引与界面共用；界面原位置再导出）。
 */

import type { DocNode } from './nativeDoc.js';

/**
 * 原书链接使用稳定 ID；页面链接仍使用完整 wiki 路径。
 * 目标后面可以挂位置参数（`book:<id>?pos=<原文位置>`，摘录页的「原文位置」行就是这么写的），
 * 取 id 时一律先把 `?` 之后的部分摘掉——带参数的链接照样认得出是哪本书。
 */
export function bookIdFromTarget(target: string): string | null {
  if (!target.startsWith('book:')) return null;
  const id = target.slice(5).split('?')[0];
  return id ? id : null;
}

/** 选取共享知识时的书籍上下文随原生节点保存、撤销；同一目标取首次引用。 */
export function collectReferenceBooks(doc: DocNode): Record<string, string> {
  const books: Record<string, string> = {};
  const visit = (node: DocNode) => {
    const { target, bookId } = node.attrs ?? {};
    if (node.type === 'wikiLink' && typeof target === 'string' && typeof bookId === 'string' && bookId
      && !Object.prototype.hasOwnProperty.call(books, target)) {
      books[target] = bookId;
    }
    node.content?.forEach(visit);
  };
  visit(doc);
  return books;
}

const FEED_PREFIX = 'feed:';

/** `feed:<id>` → id；不是订阅条目目标返回 null */
export function feedItemIdFromTarget(target: string): string | null {
  const text = target.trim();
  if (!text.startsWith(FEED_PREFIX)) return null;
  const id = text.slice(FEED_PREFIX.length).trim();
  return id && !/[\s[\]|#?]/.test(id) ? id : null;
}

/** 合法的块 id：6 位小写字母数字（认的时候放宽到 4-12 位，手写的短 id 也认） */
export const BLOCK_ID_RE = /^[a-z0-9]{4,12}$/;

/** 行尾的块 id：空格 + `^` + id，后面只许有空白 */
export const BLOCK_ID_TAIL = /[ \t]\^([a-z0-9]{4,12})[ \t]*$/;

/** 剥掉行尾的 ` ^id`；没有就原样返回 */
export function stripBlockId(text: string): string {
  const m = BLOCK_ID_TAIL.exec(text);
  return m ? text.slice(0, m.index) : text;
}
