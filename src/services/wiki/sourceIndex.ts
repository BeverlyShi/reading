/**
 * sourceIndex — 书 → 来源页 的简版索引（问题导向知识库 · 批 1a）
 *
 * 书库的「看摘要」要知道一本书在 wiki 里有没有对应的来源页：这里把 sources/ 下每个 .md
 * 读一遍，用正则从文件头的 `---` frontmatter 块里抠出 `book_id`，建 bookId → rel 的 Map。
 * 这是批 2 完整 frontmatter 解析器落地前的简版——sources 数量级几十，逐个读可接受。
 */

import { readFile, type WikiEntry } from './wikiService';

const SOURCES_PREFIX = 'sources/';

/** 从文件头的 frontmatter 块抠 book_id；没有 frontmatter / 没有这个键都返回 null */
export function extractBookId(markdown: string): string | null {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!block) return null;
  const line = /^book_id:[ \t]*(.*)$/m.exec(block[1]);
  if (!line) return null;
  return line[1].trim().replace(/^["']|["']$/g, '').trim() || null;
}

/**
 * 建索引：只认 sources/ 下的 .md（子目录也算），读失败的文件跳过；
 * 同一本书被多个来源页认领时以树序第一个为准。
 */
export async function buildSourceIndex(root: string, tree: WikiEntry[]): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  const files = tree.filter(e =>
    !e.isDir && e.relPath.startsWith(SOURCES_PREFIX) && e.relPath.toLowerCase().endsWith('.md'));
  for (const file of files) {
    const text = await readFile(root, file.relPath).catch(() => null);
    if (!text) continue;
    const bookId = extractBookId(text);
    if (bookId && !index.has(bookId)) index.set(bookId, file.relPath);
  }
  return index;
}
