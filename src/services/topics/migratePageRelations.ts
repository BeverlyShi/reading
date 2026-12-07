/**
 * 正文末尾「相关：[[A]]、[[B]]」那一行（需求四：页头去掉页面关系后，关系值搬进正文）。
 *
 * 存量的「页头去掉页面关系」迁移已搬进知识库服务（packages/core/src/service/migrations/relations.ts，按内容版本号跑）；
 * 这里只留内容总结迁移（migrateSourcePages）还要用的这一行写法。任务 14 把内容总结迁移搬进服务后整个文件删掉。
 */

import i18n from '@/i18n';
import { markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';

/** 老 relations 里的一个值：去掉 `[[ ]]` 与别名，只留名字 */
const plainName = (raw: string) => raw.trim().replace(/^\[\[(.*)\]\]$/, '$1').split('|')[0].trim();

/** 正文末尾那一行：中文「相关：[[A]]、[[B]]」，英文界面「Related: [[A]], [[B]]」 */
export function relatedLine(names: string[]): string {
  const links = names.map(name => `[[${name}]]`);
  return i18n.language?.startsWith('en')
    ? `Related: ${links.join(', ')}`
    : `相关：${links.join('、')}`; // i18n-exception: 写进用户 wiki 正文的数据，按迁移当时的界面语言落
}

/** 正文末尾补一行：和原正文之间空一行，原文件结尾的换行习惯保留 */
function appendLine(text: string, line: string): string {
  const trimmed = text.replace(/\s+$/, '');
  return `${trimmed}${trimmed ? '\n\n' : ''}${line}\n`;
}

/**
 * 正文末尾补一行「相关：[[A]]、[[B]]」（names 空就原样返回）。老迁移把 parent 里不是主题的名字交给它，
 * 换成 topic 时不丢；原生主题文件追加成文档末尾的一个段落。
 */
export function withRelatedLine(text: string, names: string[]): string {
  const list = [...new Set(names.map(plainName).filter(Boolean))];
  if (!list.length) return text;
  const native = parseNativeTopic(text);
  if (!native) return appendLine(text, relatedLine(list));
  const current = native.doc.content ?? [];
  const kept = current.length === 1 && isEmptyParagraph(current[0]) ? [] : current;
  const added = markdownToDoc(relatedLine(list)).content ?? [];
  return serializeNativeTopic({ ...native, doc: { ...native.doc, content: [...kept, ...added] } });
}

function isEmptyParagraph(node: { type?: string; content?: unknown[] }): boolean {
  return node.type === 'paragraph' && !(node.content?.length);
}
