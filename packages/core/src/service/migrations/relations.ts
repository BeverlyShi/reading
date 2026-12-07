/**
 * 内容版本 1：页头去掉「页面关系」（需求四）。原界面实现：src/services/topics/migratePageRelations.ts。
 *
 * 老页头带一块 `relations`（parent / children / related / depends_on / conflicts_with）。改成：
 *   · 总结：parent 里指向主题的那个写成页头 `topic: 主题名`（单一归属）；
 *   · 其余所有非空的关系值搬进正文末尾一行「相关：[[A]]、[[B]]」（英文界面 `Related: [[A]], [[B]]`），信息不丢；
 *   · 整块 relations 删掉。只动页头与正文末尾那一行，正文其余内容逐字节保留。
 * 原生主题文件改它 envelope 里的 head，「相关」那一行追加成文档末尾的一个段落。
 * 幂等：页头没有 relations 的页不动。
 */
import { linkLineParagraph, parseNativeTopic, serializeNativeTopic, type DocNode } from './nativeTopic.js';
import { dropFrontmatterKey, LEGACY_RELATION_KEYS, legacyRelations, setPageTopic, writtenTopic } from './pageText.js';
import { buildNameIndex, resolveName, type PageType } from './scan.js';
import type { ContentMigration, UiLanguage } from './types.js';

const TOPIC_OWNED: readonly PageType[] = ['output'];

const fold = (name: string) => name.trim().toLowerCase();

/** 老 relations 里的一个值：去掉 `[[ ]]` 与别名，只留名字 */
const plainName = (raw: string) =>
  raw
    .trim()
    .replace(/^\[\[(.*)\]\]$/, '$1')
    .split('|')[0]
    .trim();

const RELATED = {
  zh: { prefix: '相关：', separator: '、' }, // i18n-exception: 写进用户 wiki 正文的数据，按迁移时的界面语言落
  en: { prefix: 'Related: ', separator: ', ' },
} as const;

export function relatedLine(names: string[], lang: UiLanguage): string {
  const { prefix, separator } = RELATED[lang];
  return `${prefix}${names.map((name) => `[[${name}]]`).join(separator)}`;
}

function appendLine(text: string, line: string): string {
  const trimmed = text.replace(/\s+$/, '');
  return `${trimmed}${trimmed ? '\n\n' : ''}${line}\n`;
}

function isEmptyParagraph(node: DocNode): boolean {
  return node.type === 'paragraph' && !node.content?.length;
}

/** 正文末尾补一行「相关」（names 空就原样返回）；原生主题文件追加成文档末尾的一个段落 */
export function withRelatedLine(text: string, names: string[], lang: UiLanguage): string {
  const list = [...new Set(names.map(plainName).filter(Boolean))];
  if (!list.length) return text;
  const native = parseNativeTopic(text);
  if (!native) return appendLine(text, relatedLine(list, lang));
  const current = native.doc.content ?? [];
  const kept = current.length === 1 && isEmptyParagraph(current[0]) ? [] : current;
  const { prefix, separator } = RELATED[lang];
  const added = linkLineParagraph(
    prefix,
    list.map((name) => `[[${name}]]`),
    separator,
  );
  return serializeNativeTopic({ ...native, doc: { ...native.doc, content: [...kept, added] } });
}

/** 一页迁完之后的全文；页头没有 relations 原样返回。isTopic：这个名字是不是一个主题 */
export function migratedRelationsContent(text: string, type: PageType, isTopic: (name: string) => boolean, lang: UiLanguage): string {
  const legacy = legacyRelations(text);
  if (!legacy) return text;

  const parents = legacy.parent.map(plainName).filter(Boolean);
  let topic: string | null = null;
  if (TOPIC_OWNED.includes(type)) {
    const written = writtenTopic(text);
    topic =
      typeof written === 'string' && plainName(written) ? plainName(written) : (parents.find(isTopic) ?? parents[0] ?? null);
  }

  const seen = new Set<string>(topic ? [fold(topic)] : []);
  const related: string[] = [];
  for (const key of LEGACY_RELATION_KEYS) {
    for (const raw of legacy[key]) {
      const name = plainName(raw);
      if (!name || seen.has(fold(name))) continue;
      seen.add(fold(name));
      related.push(name);
    }
  }

  let next = dropFrontmatterKey(text, 'relations');
  if (topic) next = setPageTopic(next, topic);
  return withRelatedLine(next, related, lang);
}

export const relationsMigration: ContentMigration = {
  version: 1,
  id: 'page-relations',
  commitMessage: 'wiki: 页头去掉页面关系（迁移）', // i18n-exception: git 提交信息是数据不是界面
  async run(ctx) {
    const scan = await ctx.scan();
    const names = buildNameIndex(scan.pages.values());
    const pending = [...scan.pages.values()].filter((p) => p.legacyRelations).sort((a, b) => a.rel.localeCompare(b.rel));
    for (const page of pending) {
      const isTopic = (name: string) => resolveName(names, name, page.type)?.type === 'question';
      const transform = (text: string) => migratedRelationsContent(text, page.type, isTopic, ctx.uiLanguage);
      await ctx.rewrite(page.rel, transform);
    }
  },
};
