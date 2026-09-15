/**
 * researchNote — 主题正文的清空（研究笔记退役后只剩迁移在用，见 migrateTopicNote）。
 *
 * 研究笔记就是主题文件的正文。清空 = 主题保留、正文清空：原生信封打上 `noResearchNote: true`，`doc` 换成一个空段落，
 * `head` 与 `materials` 原样留着。清空之前先把正文里 `[[book:…]]` 引用到的资料并进页头 `book_ids`——主题资料
 * = book_ids 并上正文引用（口径同 buildBookTopicIndex），不并的话只靠正文引用挂进来的资料会跟着正文一起被带走。
 *
 * 读盘上最新的一版改写、写回、记人工编辑；作废欠着的保存、打开中文档换基线、刷新索引留给调用方。
 */

import { parsePage, setQuestionBookIds } from '@/services/wiki/frontmatter';
import { referencedBookIds } from '@/services/wiki/bookReference';
import { extractLinks } from '@/services/wiki/links';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { readFile, writeFile } from '@/services/wiki/wikiService';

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

async function rewriteTopic(root: string, rel: string, change: (text: string) => string): Promise<string> {
  const next = change(await readFile(root, rel));
  await writeFile(root, rel, next);
  await markUserEdit(root, rel, next).catch(() => { /* 归属记不上不影响写入 */ });
  return next;
}

/** 清空主题正文（迁移走研究笔记之后），返回写下去的全文 */
export function deleteResearchNote(root: string, rel: string): Promise<string> {
  return rewriteTopic(root, rel, withoutResearchNote);
}
