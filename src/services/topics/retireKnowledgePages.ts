/**
 * retireKnowledgePages — 概念页 / 实体页取消（2026-12），存量页在运行时改成普通页面（总结），无 schema 迁移。
 *
 * 索引已经把页头 `type: concept` / `type: entity` 的页当总结（WikiPage.retiredType 标着它），界面上看不出区别；
 * 这里把盘上那行退役的 type 删掉，页头还留着 `book_ids` 的，顺手把正文还没引到的书写成正文开头一行书引用
 * （`[[book:A]] [[book:B]]`，同 bookReferencesLine）、删掉 `book_ids` 行——与总结同一副写法。
 * 每次开 app / 文件树刷新都扫：兜底外部 agent 还按老规范写概念页。
 *
 * 改写不算用户编辑、不产生待审查：`noteAppRewrite` 把指纹推到改写后（指纹仍是改写前那版时），
 * 审查快照用同一改写过一遍（改了正文开头，快照不跟着改就会冒出一条「新增」）。
 * 幂等：改写后再跑一遍什么都不变。单页失败只记下、跳过，其余照迁。
 * 作废 / 恢复打开中编辑器的保存、刷新索引由调用方经 hooks 接入（hooks/useRetireKnowledgePages）。
 *
 * wiki 根的 CLAUDE.md 也在这里一并去掉概念 / 实体的规则（withoutKnowledgeRules，用户改过的只换还在的句子）。
 */

import { withoutKnowledgeRules } from '@reading/core/wiki/seed';
import { referencedBookIds } from '@/services/wiki/bookReference';
import { dropFrontmatterKey, parsePage } from '@/services/wiki/frontmatter';
import { extractLinks } from '@/services/wiki/links';
import { noteAppRewrite, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { isRetiredPageType, type WikiIndex, type WikiPage } from '@/services/wiki/wikiIndex';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { splitHead } from './migrateSourcePages';
import { bookReferencesLine } from './pageFiles';

/** 待改的页：索引里页头还写着退役 type 的 */
export function pendingRetiredRels(index: WikiIndex): string[] {
  return index.byType.output
    .filter(page => page.retiredType)
    .map(page => page.rel)
    .sort((a, b) => a.localeCompare(b));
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
 * 一页改写后的全文：页头 type 是 concept / entity 才删掉；有 book_ids 的删掉那行、正文没引到的书写成开头的书引用行。
 * 页头其余字段与正文逐字节保留。审查快照用同一个 bookIds 过一遍（取自盘上那版，不取自快照）。
 */
export function retiredPageContent(text: string, bookIds: string[]): string {
  let next = isRetiredPageType(parsePage(text).meta.type) ? dropFrontmatterKey(text, 'type') : text;
  if (bookIds.length > 0) next = withBookReferences(dropFrontmatterKey(next, 'book_ids'), bookIds);
  return next;
}

export interface RetireKnowledgeHooks {
  /** 动一页之前：作废打开中编辑器欠着的保存，等在路上的写完（见 discardWikiWrites） */
  holdWrites?: (rel: string) => Promise<void>;
  /** 动完一页：恢复保存；rewritten = 真的改写了盘，打开中的编辑器该重读 */
  releaseWrites?: (rel: string, rewritten: boolean) => void;
  /** wiki_page_state 的读写口（测试喂内存库） */
  statePorts?: PageAttributionPorts;
}

export interface RetireKnowledgeResult {
  /** 真改写了的页 */
  changed: string[];
  failures: Array<{ rel: string; error: unknown }>;
}

/** 改这个根下页头还写着概念 / 实体的页；skip = 调用方本次会话不再重试的页（改失败过的） */
export async function retireKnowledgePages(
  root: string,
  { index, skip }: { index: WikiIndex; skip?: { has: (rel: string) => boolean } },
  hooks: RetireKnowledgeHooks = {},
): Promise<RetireKnowledgeResult> {
  const result: RetireKnowledgeResult = { changed: [], failures: [] };

  const retireOne = async (page: WikiPage) => {
    await hooks.holdWrites?.(page.rel);
    let rewritten = false;
    try {
      const before = await readFile(root, page.rel);
      const { bookIds } = parsePage(before).meta;
      const after = retiredPageContent(before, bookIds);
      if (after === before) return;
      await writeFile(root, page.rel, after);
      rewritten = true;
      result.changed.push(page.rel);
      await noteAppRewrite(
        root, page.rel, { before, after },
        snapshot => retiredPageContent(snapshot, bookIds),
        hooks.statePorts,
      ).catch(e => console.warn('[retireKnowledgePages] failed to sync fingerprint, skipped:', page.rel, e));
    } finally {
      hooks.releaseWrites?.(page.rel, rewritten);
    }
  };

  for (const rel of pendingRetiredRels(index)) {
    if (skip?.has(rel)) continue;
    const page = index.byRel.get(rel);
    if (!page) continue;
    try {
      await retireOne(page);
    } catch (error) {
      result.failures.push({ rel, error });
    }
  }
  return result;
}

/** wiki 根的 CLAUDE.md 去掉概念 / 实体的规则；返回改没改（文件不在就不动） */
export async function retireKnowledgeRules(root: string): Promise<boolean> {
  const text = await readFile(root, 'CLAUDE.md').catch(() => null);
  const next = text === null ? null : withoutKnowledgeRules(text);
  if (next === null) return false;
  await writeFile(root, 'CLAUDE.md', next);
  return true;
}
