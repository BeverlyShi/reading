/**
 * migrateKnowledgeTopics — 概念 / 实体改成属于主题（与总结同口径），存量页在运行时改写，无 schema 迁移。
 *
 * 每篇概念 / 实体页（读盘上最新一版）：
 *   a. 页头有 `book_ids`：其中正文还没引用到的书写成正文开头的一行书引用（`[[book:A]] [[book:B]]`，
 *      见 createKnowledge.bookReferencesLine，与总结开头那行 `[[book:B]]` 同一副写法），再删掉 `book_ids` 行。
 *      不受下面「推过主题」标记限制：每次开 app / 文件树刷新都扫，兜底 MCP 还按旧口径写 book_ids 的页。
 *   b. 页头 parent 里已有主题：只留第一个主题，排在最前；指向非主题的 parent 值保留在后。
 *   c. 没有主题、且这个 wiki 根还没推过主题：按旧口径给每个主题打分——主题页正文链接它 +1、
 *      属于该主题的每篇总结正文链接它 +1、它（改写前）页头 book_ids 里属于该主题的书各 +1（buildBookTopicIndex）；
 *      取最高分，平分按主题标题 zh 排序取第一；都是 0 就留 `parent: []`（地图上落进「未归类」）。
 *      推过主题记在 localStorage `wenji.knowledgeTopicMigrated:<root>`；这一轮有页失败就先不记，下次再推。
 *
 * 改写不算用户编辑、不产生待审查：标位不动，`noteAppRewrite` 把指纹推到改写后（指纹仍是改写前那版时），
 * 审查快照用同一改写过一遍（a 步骤改了正文，快照不跟着改就会冒出一条「新增」）。
 * 幂等：改写后再跑一遍什么都不变。单页失败只记下、跳过，其余照迁。
 * 作废 / 恢复打开中编辑器的保存、刷新索引与 toast 由调用方经 hooks 接入（hooks/useKnowledgeTopicMigration）。
 */

import { referencedBookIds } from '@/services/wiki/bookReference';
import { legacyRelations, parsePage, setPageTopic } from '@/services/wiki/frontmatter';
import { withRelatedLine } from './migratePageRelations';
import { extractLinks } from '@/services/wiki/links';
import { noteAppRewrite, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { buildNameIndex, resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { bookReferencesLine } from './createKnowledge';
import { dropFrontmatterKey, splitHead } from './migrateSourcePages';
import { pageTopicRels } from './topicStats';

const MARK_PREFIX = 'wenji.knowledgeTopicMigrated:';

/** 这个 wiki 根是不是已经推过主题（c 步骤只做一次） */
export function knowledgeTopicsInferred(root: string): boolean {
  try {
    return localStorage.getItem(MARK_PREFIX + root) !== null;
  } catch {
    return false;
  }
}

function markKnowledgeTopicsInferred(root: string): void {
  try {
    localStorage.setItem(MARK_PREFIX + root, String(Date.now()));
  } catch {
    // 记不上就下次再推一遍：推主题是确定的，已有主题的页不会再动
  }
}

const isKnowledge = (page: WikiPage) => page.type === 'concept' || page.type === 'entity';

/** parent 里每个值是不是主题：解析口径同 pageTopicRels */
function splitParents(parents: string[], fromType: WikiPage['type'], names: WikiNameIndex): { topics: string[]; others: string[] } {
  const topics: string[] = [];
  const others: string[] = [];
  for (const raw of parents) {
    const name = raw.trim();
    if (!name) continue;
    (resolveName(names, name, fromType)?.type === 'question' ? topics : others).push(name);
  }
  return { topics, others };
}

/** 正文开头插一行书引用（只放正文还没引到的书），原正文开头的空行收掉、与书引用行之间空一行；书都引到了原样返回 */
function withBookReferences(text: string, bookIds: string[]): string {
  const referenced = new Set(referencedBookIds(extractLinks(parsePage(text).body)));
  const line = bookReferencesLine(bookIds.filter(id => !referenced.has(id)));
  if (!line) return text;
  const { head, body } = splitHead(text);
  const rest = body.replace(/^(?:[ \t]*\r?\n)+/, '');
  return `${head}${head ? '\n' : ''}${line}\n${rest ? `\n${rest}` : ''}`;
}

/**
 * 一页改写后的全文：去掉 book_ids 行，bookIds 里正文没引到的写成开头的书引用行；parents 给了就把第一个写成页头 topic，
 * 其余的（parent 里不是主题的名字）写成正文末尾的「相关」一行。
 * 页头其余字段与正文逐字节保留。审查快照用同一组参数过一遍（参数取自盘上那版，不取自快照）。
 */
export function migratedKnowledgeContent(text: string, { bookIds, parents }: { bookIds: string[]; parents: string[] | null }): string {
  let next = dropFrontmatterKey(text, 'book_ids');
  if (parents?.[0]) next = withRelatedLine(setPageTopic(next, parents[0]), parents.slice(1));
  return withBookReferences(next, bookIds);
}

/** 打分推主题（c 步骤）：返回主题标题，推不出来是 null */
function inferTopicTitle(index: WikiIndex, rel: string, bookIds: string[]): string | null {
  const scores = new Map<string, number>();
  const bump = (topicRel: string) => scores.set(topicRel, (scores.get(topicRel) ?? 0) + 1);
  for (const topic of index.byType.question) if (topic.outLinks.includes(rel)) bump(topic.rel);
  for (const output of index.byType.output) {
    if (!output.outLinks.includes(rel)) continue;
    for (const topicRel of pageTopicRels(output, index)) bump(topicRel);
  }
  const bookTopics = buildBookTopicIndex(index);
  for (const bookId of new Set(bookIds)) for (const topicRel of bookTopics.get(bookId) ?? []) bump(topicRel);

  let best: WikiPage | null = null;
  let bestScore = 0;
  for (const [topicRel, score] of scores) {
    const topic = index.byRel.get(topicRel);
    if (!topic || topic.type !== 'question') continue;
    if (score > bestScore || (score === bestScore && best && topic.title.localeCompare(best.title, 'zh') < 0)) {
      best = topic;
      bestScore = score;
    }
  }
  return best ? best.title : null;
}

/** 这一页要不要动：按索引里的页头判断（索引可能落后于盘，真正怎么改以读盘那版为准） */
function needsWork(page: WikiPage, names: WikiNameIndex, infer: boolean): boolean {
  if ((page.bookIds ?? []).length > 0) return true;
  const { topics } = splitParents(page.topic ? [page.topic] : [], page.type, names);
  return topics.length === 0 && infer;
}

/** 待迁的概念 / 实体 rel：这个根没推过主题就是全部，否则只有还带 book_ids、或主题不止一个 / 不在最前的 */
export function pendingKnowledgeRels(root: string, index: WikiIndex): string[] {
  const infer = !knowledgeTopicsInferred(root);
  const names = buildNameIndex(index);
  return [...index.byType.concept, ...index.byType.entity]
    .filter(page => needsWork(page, names, infer))
    .map(page => page.rel)
    .sort((a, b) => a.localeCompare(b));
}

export interface KnowledgeMigrationHooks {
  /** 动一页之前：作废打开中编辑器欠着的保存，等在路上的写完（见 discardWikiWrites） */
  holdWrites?: (rel: string) => Promise<void>;
  /** 动完一页：恢复保存；rewritten = 真的改写了盘，打开中的编辑器该重读 */
  releaseWrites?: (rel: string, rewritten: boolean) => void;
  /** wiki_page_state 的读写口（测试喂内存库） */
  statePorts?: PageAttributionPorts;
}

export interface KnowledgeMigrationResult {
  /** 真改写了的页 */
  changed: string[];
  /** 其中主题归属变了的（b / c 步骤），调用方据此决定要不要 toast */
  topicsChanged: string[];
  failures: Array<{ rel: string; error: unknown }>;
}

/**
 * 迁这个根下的概念 / 实体。index = 迁移前的界面索引（主题归属、名字解析、打分都按它）；
 * skip = 调用方本次会话不再重试的页（迁失败过的）：跳过，也不记「推过主题」。
 */
export async function migrateKnowledgeTopics(
  root: string,
  { index, skip }: { index: WikiIndex; skip?: { has: (rel: string) => boolean } },
  hooks: KnowledgeMigrationHooks = {},
): Promise<KnowledgeMigrationResult> {
  const infer = !knowledgeTopicsInferred(root);
  const names = buildNameIndex(index);
  const result: KnowledgeMigrationResult = { changed: [], topicsChanged: [], failures: [] };
  let skipped = false;

  const migrateOne = async (page: WikiPage) => {
    await hooks.holdWrites?.(page.rel);
    let rewritten = false;
    try {
      const before = await readFile(root, page.rel);
      const { meta } = parsePage(before);
      const current = (legacyRelations(before)?.parent ?? (meta.topic ? [meta.topic] : []))
        .map(name => name.trim()).filter(Boolean);
      const { topics, others } = splitParents(current, page.type, names);
      let parents: string[] | null = null;
      if (topics.length > 0) {
        const wanted = [topics[0], ...others];
        if (wanted.length !== current.length || wanted.some((name, i) => name !== current[i])) parents = wanted;
      } else if (infer) {
        const title = inferTopicTitle(index, page.rel, meta.bookIds);
        if (title) parents = [title, ...others];
      }
      const args = { bookIds: meta.bookIds, parents };
      const after = migratedKnowledgeContent(before, args);
      if (after === before) return;
      await writeFile(root, page.rel, after);
      rewritten = true;
      result.changed.push(page.rel);
      if (parents) result.topicsChanged.push(page.rel);
      await noteAppRewrite(
        root, page.rel, { before, after },
        snapshot => migratedKnowledgeContent(snapshot, args),
        hooks.statePorts,
      ).catch(e => console.warn('[migrateKnowledgeTopics] failed to sync fingerprint, skipped:', page.rel, e));
    } finally {
      hooks.releaseWrites?.(page.rel, rewritten);
    }
  };

  for (const page of [...index.byType.concept, ...index.byType.entity].sort((a, b) => a.rel.localeCompare(b.rel))) {
    if (!isKnowledge(page) || !needsWork(page, names, infer)) continue;
    if (skip?.has(page.rel)) { skipped = true; continue; }
    try {
      await migrateOne(page);
    } catch (error) {
      result.failures.push({ rel: page.rel, error });
    }
  }
  if (infer && !skipped && result.failures.length === 0) markKnowledgeTopicsInferred(root);
  return result;
}
