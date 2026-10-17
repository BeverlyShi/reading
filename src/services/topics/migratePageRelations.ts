/**
 * migratePageRelations — 页头去掉「页面关系」（需求四）的存量迁移。
 *
 * 老页头带一块 `relations`（parent / children / related / depends_on / conflicts_with）。改成：
 *   · 总结 / 概念 / 实体：parent 里指向主题的那个写成页头 `topic: 主题名`（单一归属）；
 *   · 其余所有非空的关系值（parent 里多出来的、另外四种）搬进正文末尾一行「相关：[[A]]、[[B]]」，信息不丢；
 *   · 整块 relations 删掉。只动页头与正文末尾那一行，正文其余内容逐字节保留。
 * 原生主题文件改它 envelope 里的 head，「相关」那一行追加成文档末尾的一个段落。
 *
 * 写盘不逐页提交：全部写完由调用方提交一次（一条记录，出问题能整批回退）。
 * 每页写完把指纹与审查快照一起往前挪（noteAppRewrite），不算用户编辑，也不出批注。
 * 可以重复跑：页头没有 relations 的页不动。
 */

import i18n from '@/i18n';
import { markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import {
  LEGACY_RELATION_KEYS,
  dropFrontmatterKey,
  legacyRelations,
  parseYamlSubset,
  setPageTopic,
  splitFrontmatter,
} from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { noteAppRewrite, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { buildNameIndex, resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';
import { readFile, writeFile } from '@/services/wiki/wikiService';

/** 只属于一个主题、页头写 topic 的三类 */
const TOPIC_OWNED: readonly WikiPageType[] = ['output', 'concept', 'entity'];

const fold = (name: string) => name.trim().toLowerCase();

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

/**
 * 一页迁完之后的全文；页头没有 relations 原样返回。
 * isTopic：这个名字是不是一个主题（按迁移前的索引解析）——parent 里第一个指向主题的才当归属。
 */
export function migratedRelationsContent(
  text: string,
  type: WikiPageType,
  isTopic: (name: string) => boolean,
): string {
  const legacy = legacyRelations(text);
  if (!legacy) return text;

  const parents = legacy.parent.map(plainName).filter(Boolean);
  let topic: string | null = null;
  if (TOPIC_OWNED.includes(type)) {
    // 页头已经写了 topic 的以它为准；否则 parent 里第一个是主题的，都不是就留第一个（悬空的归属也不丢）
    const block = splitFrontmatter(text).block;
    const written = block ? parseYamlSubset(block).data.topic : undefined;
    topic = typeof written === 'string' && plainName(written)
      ? plainName(written)
      : parents.find(isTopic) ?? parents[0] ?? null;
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

  // 原生主题文件改 envelope 里的 head（dropFrontmatterKey / setPageTopic 都认它），「相关」那一段追加进 doc
  let next = dropFrontmatterKey(text, 'relations');
  if (topic) next = setPageTopic(next, topic);
  return withRelatedLine(next, related);
}

function isEmptyParagraph(node: { type?: string; content?: unknown[] }): boolean {
  return node.type === 'paragraph' && !(node.content?.length);
}

/** 待迁的页：索引里页头还带 relations 的 */
export function pendingRelationRels(index: WikiIndex): string[] {
  return [...index.byRel.values()]
    .filter(page => page.legacyRelations)
    .map(page => page.rel)
    .sort((a, b) => a.localeCompare(b));
}

export interface RelationsMigrationHooks {
  /** 动一页之前：作废它欠着的保存（编辑器开着这一页时） */
  holdWrites?: (rel: string) => Promise<void>;
  /** 动完一页：恢复保存；rewritten = 真的改写了盘，打开中的编辑器该重读 */
  releaseWrites?: (rel: string, rewritten: boolean) => void;
  /** wiki_page_state 的读写口（测试喂内存库） */
  statePorts?: PageAttributionPorts;
}

export interface RelationsMigrationResult {
  /** 真改写了的页（调用方据此决定要不要提交、刷新） */
  changed: string[];
  failures: Array<{ rel: string; error: unknown }>;
}

/**
 * 迁这个根下所有页头还带 relations 的页。index = 迁移前的界面索引（主题名按它解析）；
 * skip = 调用方本次会话不再重试的页。逐页 writeFile(commit:false)，提交留给调用方。
 */
export async function migratePageRelations(
  root: string,
  { index, skip }: { index: WikiIndex; skip?: { has: (rel: string) => boolean } },
  hooks: RelationsMigrationHooks = {},
): Promise<RelationsMigrationResult> {
  const names: WikiNameIndex = buildNameIndex(index);
  const result: RelationsMigrationResult = { changed: [], failures: [] };

  const migrateOne = async (page: WikiPage) => {
    const isTopic = (name: string) => resolveName(names, name, page.type)?.type === 'question';
    await hooks.holdWrites?.(page.rel);
    let rewritten = false;
    try {
      const before = await readFile(root, page.rel);
      const after = migratedRelationsContent(before, page.type, isTopic);
      if (after === before) return;
      await writeFile(root, page.rel, after, { commit: false });
      rewritten = true;
      result.changed.push(page.rel);
      await noteAppRewrite(
        root, page.rel, { before, after },
        snapshot => migratedRelationsContent(snapshot, page.type, isTopic),
        hooks.statePorts,
      ).catch(e => console.warn('[migratePageRelations] failed to sync fingerprint, skipped:', page.rel, e));
    } finally {
      hooks.releaseWrites?.(page.rel, rewritten);
    }
  };

  for (const rel of pendingRelationRels(index)) {
    if (skip?.has(rel)) continue;
    const page = index.byRel.get(rel);
    if (!page) continue;
    try {
      await migrateOne(page);
    } catch (error) {
      result.failures.push({ rel, error });
    }
  }
  return result;
}
