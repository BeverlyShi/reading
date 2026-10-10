import { bookIdFromTarget } from './bookReference';
import { resolveName, type WikiNameIndex } from './pageView';
import type { WikiIndex } from './wikiIndex';
import { wikiLinkText } from '@reading/core/wikiMarkup';

/** 正文里的出处角标：`[[页面#^块id]]`，抽出引用的来源段落。 */
const CITED_BLOCK_RE = new RegExp(String.raw`\[\[(${wikiLinkText('#|')})#\^([a-z0-9]{4,12})`, 'g');

/** 本篇输出已经引用的页面：正文链接解析后的目标，去重、去自身、只留库里还在的 */
export function citedRels(index: WikiIndex, outputRel: string): string[] {
  const page = index.byRel.get(outputRel);
  if (!page) return [];
  const out: string[] = [];
  for (const rel of page.outLinks) {
    if (rel === outputRel || out.includes(rel) || !index.byRel.has(rel)) continue;
    out.push(rel);
  }
  return out;
}

/**
 * 本篇正文里的出处角标：rel → 块 id[]（按出现顺序去重）。
 * 索引只记「引用了哪一页」，引的是哪一段只有原文里有，所以现读本篇 markdown 抽一遍。
 */
export function parseCitedBlocks(markdown: string, names: WikiNameIndex): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of markdown.matchAll(CITED_BLOCK_RE)) {
    // 摘录条目段尾那种书角标指的是原书，不是页面里的某一段：线索面板不收，也不报悬空
    if (bookIdFromTarget(m[1].trim())) continue;
    const page = resolveName(names, m[1], 'output');
    if (!page) continue;
    const bucket = out.get(page.rel);
    if (!bucket) out.set(page.rel, [m[2]]);
    else if (!bucket.includes(m[2])) bucket.push(m[2]);
  }
  return out;
}
