/**
 * researchNote — 研究笔记的删除与重建（工作台与订阅修复 · 批 A3）。
 *
 * 研究笔记就是主题文件的正文。删除 = 主题保留、正文清空：原生信封打上 `noResearchNote: true`，`doc` 换成一个空段落，
 * `head` 与 `materials` 原样留着。清空之前先把正文里 `[[book:…]]` 引用到的资料并进页头 `book_ids`——主题资料
 * = book_ids 并上正文引用（口径同 buildBookTopicIndex），不并的话只靠正文引用挂进来的资料会跟着正文一起被带走。
 * 新建 = 去掉标记，`doc` 换回新建主题时的初始正文（initialTopicDoc）。
 *
 * 两边都读盘上最新的一版改写、写回、记人工编辑；作废欠着的保存、打开中文档换基线、刷新索引留给调用方。
 */

import { parsePage, setQuestionBookIds } from '@/services/wiki/frontmatter';
import { referencedBookIds } from '@/services/wiki/bookReference';
import { extractLinks } from '@/services/wiki/links';
import { serializeNativeTopic, type NativeTopicDocument } from '@/services/wiki/nativeTopic';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { initialTopicDoc } from './createTopic';

/** 主题全文 → 删掉研究笔记之后的全文。正文引用的资料只有页头里还没有时才动页头，其余逐字节保留 */
export function withoutResearchNote(text: string): string {
  const { meta, body } = parsePage(text);
  const referenced = referencedBookIds(extractLinks(body)).filter(id => !meta.bookIds.includes(id));
  const merged = referenced.length > 0 ? setQuestionBookIds(text, [...meta.bookIds, ...referenced]) : text;
  return serializeNativeTopic({
    ...migrateTopicMarkdown(merged),
    doc: { type: 'doc', content: [{ type: 'paragraph' }] },
    noResearchNote: true,
  });
}

/** 主题全文 → 新建研究笔记之后的全文：去掉标记，正文换成初始正文，页头与资料文件夹不动 */
export function withResearchNote(text: string): string {
  const native: NativeTopicDocument = { ...migrateTopicMarkdown(text), doc: initialTopicDoc() };
  delete native.noResearchNote;
  return serializeNativeTopic(native);
}

async function rewriteTopic(root: string, rel: string, change: (text: string) => string): Promise<string> {
  const next = change(await readFile(root, rel));
  await writeFile(root, rel, next);
  await markUserEdit(root, rel, next).catch(() => { /* 归属记不上不影响写入 */ });
  return next;
}

/** 删掉研究笔记，返回写下去的全文 */
export function deleteResearchNote(root: string, rel: string): Promise<string> {
  return rewriteTopic(root, rel, withoutResearchNote);
}

/** 新建研究笔记，返回写下去的全文 */
export function createResearchNote(root: string, rel: string): Promise<string> {
  return rewriteTopic(root, rel, withResearchNote);
}
