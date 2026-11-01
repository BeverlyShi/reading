/**
 * migrateSourcePages — 存量内容总结迁成总结（内容总结退役 · 批 ②A）。
 *
 * 全库只剩 总结 / 概念 / 实体（+ 摘录）。每篇 `sources/<X>.md`（页头 book_id = B）按下面的口径挪到 `输出/` 下：
 *   · 挂哪个主题：buildBookTopicIndex 查书 B 所在的主题，取第一个——索引的主题列表按标题 zh 排序
 *     （localeCompare 'zh'），所以就是「标题排第一的那个主题」，与 App 打开原文时的兜底主题同一口径。
 *     只挂这一个，写进页头 relations.parent；书不在任何主题里就不挂（parent 为空），只靠正文的书链接连着书。
 *     原 parent 里指向主题的值一并去掉（只挂一个），指向别的页面的值保留在后面；其余四项 relations 原样不动。
 *   · 标题不变：落到 `输出/X.md`。路径被占、或别的页面（内容总结自己除外）已用了这个标题（不分大小写，标题全库唯一），
 *     依次试「X 2」「X 3」……同 createOutput；改了名的，全库按旧标题指向它的链接也跟着改。
 *   · 内容：created_at 保留；`book_id` 那一行去掉——总结类型的索引与地图不认它（ownedBookIds 只给来源 / 摘录），
 *     和书的关系改由正文开头一行书链接 `[[book:B]]` 承担（地图连「正文链接 → 书」、反查按 referencedBookIds）；
 *     正文（含引用块）里已经引到这本书就不加。正文其余原样。
 *   · 引用不断：链到旧页的页面（索引反链）逐页改写——`[[…]]`、markdown 链接、页头 relations、原生主题的 wikiLink 节点、
 *     引用块 `:::excerpt{src=sources/X.md …}` 的出处（整套复用 renameTopic 的 rewriteTopicLinksInText，跨目录时地址里的
 *     `sources/` 段换成 `输出/`）；根目录待办同样改一遍。改写不算用户编辑：编辑者标位不动，只把指纹推到改写后那一版，审查快照用同一改写过一遍。
 *   · 按 rel 存的状态改键：wiki_page_state 整行搬到新 rel（标位、审查快照，见 moveRelState）；localStorage 里
 *     全部工作台的标签布局（含以旧页为宿主的那一套）、「最近」（改成输出文档那一类）、固定主题。
 *     运行时 UPDATE 改键，没有 schema 迁移。开着的标签与导航栈由调用方据返回的 moves 换 rel。
 *   · 新文件写成、引用全部改完、状态改完键，最后才删旧文件。
 *
 * 幂等与中途失败（每次打开 app、以及运行中又冒出 `sources/*.md` 时都会再跑）：
 *   · 新文件已经在了不重建：候选路径上已有文件、且它的正文（去掉页头）与这次要落的正文一致，就认定是上一轮建好的，
 *     直接接着做改写与删旧。正文里有 `[[book:B]]`（插进去的或原本就有的），正文一致也就是同一本书；页头不比——
 *     上一轮之后主题归属可能变了、用户也可能改过页头，不能因此再建一篇「X 2」。正文不一致的才算别人占着，往后试下一个名字。
 *   · 链接改写是幂等的（只改仍解析到旧页的链接）；状态搬家旧行没了就什么都不做；旧文件只在全部做完后删。
 *     所以任何一步失败都只是抛错、留着旧文件，下一轮从头再走一遍，不会多出重复的总结，也不丢内容。
 *
 * 索引：界面索引已不收 `sources/`（内容总结退役 · 批 ②B）。这里把文件树里全部待迁的旧页读进来，经 withLegacySourcePages
 * 并成一份迁移用索引，主题归属、反链、名字解析都按它，与内容总结还在索引里时同一口径；读不出来的旧页不进（链着它的不改）。
 *
 * 作废 / 恢复打开中编辑器的保存、通知重读由调用方经 hooks 接入（服务层不碰组件）；刷新树、索引与 toast 也留给调用方。
 *
 * 主题即文件夹布局（folderLayout）：不落 `输出/`，落进书 B 所在的主题文件夹根上（书在待整理、没落盘就进 `待整理/`）；
 * 归属由所在文件夹推出，页头不写 topic（relations.parent 里指向主题的值同样去掉）；同名只和同一个主题里的页比
 * （不同主题允许同名），主题文件夹根上不能叫「主题」。
 */

import { renameRelInAllSavedTabs } from '@/components/wiki/pageTabsStorage';
import { renameRecentRel } from '@/services/recent/recentStore';
import { bookCitationRaw, referencedBookIds } from '@/services/wiki/bookReference';
import { dropFrontmatterKey, legacyRelations, parsePage, setPageTopic } from '@/services/wiki/frontmatter';
import { withRelatedLine } from './migratePageRelations';
import { extractLinks } from '@/services/wiki/links';
import { moveRelState, noteAppRewrite, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { buildNameIndex, resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import {
  isLegacySourceRel, OUTPUT_DIR, withLegacySourcePages, type LegacyAwarePageType, type WikiIndex,
} from '@/services/wiki/wikiIndex';
import { fileBaseOfRel, INBOX_DIR, TOPIC_FILE, topicDirOf } from '@/services/wiki/wikiLayout';
import { createFile, deleteFile, ensureDir, readFile, writeFile } from '@/services/wiki/wikiService';
import { useTodoStore } from '@/stores/todoStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { rewriteTopicLinksInText } from './renameTopic';
import i18n from '@/i18n';

/** 起名最多往后试几个序号：再多就是盘上出了怪事，抛错留着旧文件 */
const NAME_TRIES = 50;

const fold = (s: string) => s.toLowerCase();

function titleOf(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

// ── 内容 ─────────────────────────────────────────────────────────────────────

/** 按行拆，奇数位是行尾符：改写时行尾原样接回 */
function splitKeepEol(text: string): string[] {
  return text.split(/(\r?\n)/);
}

/** 页头里去掉一个顶层键：实现挪到 frontmatter，这里转出去给老调用方 */
export { dropFrontmatterKey };

/** 页头（含收尾 `---` 那一行与它的行尾）与正文；没有闭合的页头就全是正文 */
export function splitHead(text: string): { head: string; body: string } {
  const parts = splitKeepEol(text);
  if (parts[0]?.replace(/^\uFEFF/, '').trim() !== '---') return { head: '', body: text };
  for (let i = 2; i < parts.length; i += 2) {
    if (!/^(---|\.\.\.)[ \t]*$/.test(parts[i])) continue;
    const head = parts.slice(0, i + 1).join('') + (parts[i + 1] ?? '\n');
    return { head, body: parts.slice(i + 2).join('') };
  }
  return { head: '', body: text };
}

/** 正文开头插一行书链接，原正文开头的空行收掉、与书链接之间空一行 */
function withBookLink(text: string, bookId: string): string {
  const { head, body } = splitHead(text);
  const rest = body.replace(/^(?:[ \t]*\r?\n)+/, '');
  return `${head}${head ? '\n' : ''}${bookCitationRaw(bookId)}\n${rest ? `\n${rest}` : ''}`;
}

/** 新页头的 parent：选中的主题排第一，原 parent 里指向主题的去掉（只挂一个），其余保留 */
export function migratedParents(original: string[], topicTitle: string | null, names: WikiNameIndex<LegacyAwarePageType>): string[] {
  const kept = original.filter(name => resolveName(names, name, 'source')?.type !== 'question');
  return [...new Set([...(topicTitle ? [topicTitle] : []), ...kept].map(name => name.trim()).filter(Boolean))];
}

/**
 * 一篇内容总结迁成总结之后的全文：去掉 book_id，parents 的第一个写成页头 topic，正文没引到这本书就在开头加书链接。
 * parents 里其余的（不是主题的名字）写成正文末尾的「相关」一行；页头其余字段（created_at、老 relations 的另外四种、
 * 不认识的键）与正文逐字节保留，老 relations 留给 migratePageRelations。
 */
export function migratedContent(
  sourceText: string,
  { bookId, parents, noTopic = false }: { bookId: string | null; parents: string[]; noTopic?: boolean },
): string {
  let text = dropFrontmatterKey(sourceText, 'book_id');
  // noTopic（主题即文件夹）：归属由所在文件夹推出，页头不写 topic，parents 全进「相关」一行
  if (noTopic) text = parents.length > 0 ? withRelatedLine(dropFrontmatterKey(text, 'topic'), parents) : dropFrontmatterKey(text, 'topic');
  else if (parents[0]) text = withRelatedLine(setPageTopic(text, parents[0]), parents.slice(1));
  if (bookId && !referencedBookIds(extractLinks(parsePage(text).body)).includes(bookId)) text = withBookLink(text, bookId);
  return text;
}

/** 已落盘的那份是不是这一轮要落的：只比正文（去掉页头、统一换行、去首尾空白），理由见文件头 */
export function sameMigratedBody(existing: string, expected: string): boolean {
  const body = (text: string) => parsePage(text).body.replace(/\r\n/g, '\n').trim();
  return body(existing) === body(expected);
}

// ── 落盘 ─────────────────────────────────────────────────────────────────────

export interface SourceMigrationHooks {
  /** 动一页之前：作废打开中编辑器欠着的保存，等在路上的写完（见 discardWikiWrites） */
  holdWrites?: (rel: string) => Promise<void>;
  /** 动完一页（旧文件除外，它被删掉）：恢复保存；rewritten = 真的改写了盘，打开中的编辑器该重读 */
  releaseWrites?: (rel: string, rewritten: boolean) => void;
  /** wiki_page_state 的读写口（测试喂内存库） */
  statePorts?: PageAttributionPorts;
}

export interface SourceMigrationResult {
  /** 迁成功的：旧 rel → 新 rel，按处理顺序 */
  moves: Array<{ from: string; to: string }>;
  /** 迁失败的（旧文件保留）：调用方报错、下次再试 */
  failures: Array<{ rel: string; error: unknown }>;
}

/**
 * 把 sourceRels 这几篇内容总结迁成总结。index = 迁移前的界面索引，tree = 文件树（索引之外的文件也算占用；
 * 其中 `sources/` 下的旧页都读进来并成迁移用索引，见文件头）。一篇失败不影响其余几篇。
 */
export async function migrateSourcePages(
  root: string,
  { index: liveIndex, tree, sourceRels, folderLayout = false }: {
    index: WikiIndex;
    tree: Iterable<{ relPath: string; isDir: boolean }>;
    sourceRels: string[];
    /** 主题即文件夹布局：落进书所在的主题文件夹（见文件头） */
    folderLayout?: boolean;
  },
  hooks: SourceMigrationHooks = {},
): Promise<SourceMigrationResult> {
  if (sourceRels.length === 0) return { moves: [], failures: [] };
  const entries = [...tree];
  const legacy: Array<{ rel: string; text: string }> = [];
  for (const entry of entries) {
    if (entry.isDir || !isLegacySourceRel(entry.relPath)) continue;
    try {
      legacy.push({ rel: entry.relPath, text: await readFile(root, entry.relPath) });
    } catch {
      // 读不出来的旧页不进迁移用索引；它在 sourceRels 里的话，下面 migrateOne 读盘同样失败、记为失败
    }
  }
  const index = withLegacySourcePages(liveIndex, legacy);
  const names = buildNameIndex(index);
  const bookTopics = buildBookTopicIndex(index);
  /** 盘上已有的文件：不分大小写的 rel → 实际 rel（macOS 默认不分大小写，`X.md` 与 `x.md` 是同一个文件） */
  const onDisk = new Map<string, string>();
  for (const entry of entries) if (!entry.isDir) onDisk.set(fold(entry.relPath), entry.relPath);
  for (const rel of index.byRel.keys()) if (!onDisk.has(fold(rel))) onDisk.set(fold(rel), rel);
  /** 这一轮已经迁走的：后面几篇的反链里还写着它们的旧 rel，读写要落到新 rel 上 */
  const moved = new Map<string, string>();
  const result: SourceMigrationResult = { moves: [], failures: [] };

  /** 别的页面（内容总结除外——它们都要搬走）是不是已经用了这个标题；新布局只和落点 dir 同一个主题里的页比 */
  const sameTopic = (rel: string, dir: string) => {
    const topic = topicDirOf(`${dir}/x.md`);
    return topic ? topicDirOf(rel) === topic : rel.startsWith(`${dir}/`);
  };
  const titleTaken = (name: string, dir: string) => [...index.byRel.values()]
    .some(page => page.type !== 'source' && fold(page.title) === fold(name) && (!folderLayout || sameTopic(page.rel, dir)));

  const readSame = async (rel: string, expected: string): Promise<string | null> => {
    try {
      const text = await readFile(root, rel);
      return sameMigratedBody(text, expected) ? text : null;
    } catch {
      return null;
    }
  };

  /** 新文件落在哪：上一轮建好的直接认，被别人占着的往后试；返回落定的 rel 与盘上那份全文 */
  const place = async (oldRel: string, base: string, dir: string): Promise<{ rel: string; content: string }> => {
    const title = titleOf(oldRel);
    if (folderLayout) await ensureDir(root, dir);
    for (let n = 1; n <= NAME_TRIES; n++) {
      const name = n === 1 ? title : `${title} ${n}`;
      // 主题文件夹根上的「主题.md」是主题本身
      if (folderLayout && dir !== INBOX_DIR && fold(name) === fold(fileBaseOfRel(TOPIC_FILE))) continue;
      const rel = `${dir}/${name}.md`;
      // 正文里链到自己的（按旧名）也跟着换名
      const expected = rewriteTopicLinksInText(base, names, 'source', oldRel, rel);
      const existing = onDisk.get(fold(rel));
      if (existing !== undefined) {
        const content = await readSame(existing, expected);
        if (content !== null) return { rel: existing, content };
        continue;
      }
      if (titleTaken(name, dir)) continue;
      try {
        await createFile(root, rel, expected);
        return { rel, content: expected };
      } catch {
        // 文件树之外还有同名文件（外部刚建的）：是上一轮建好的就认，否则换下一个名字
        const content = await readSame(rel, expected);
        if (content !== null) return { rel, content };
      }
    }
    throw new Error(i18n.t('topics:errors.noFreeFileName', { title }));
  };

  const migrateOne = async (oldRel: string): Promise<string> => {
    const text = await readFile(root, oldRel);
    const { meta } = parsePage(text);
    const topicRel = meta.bookId ? bookTopics.get(meta.bookId)?.[0] : undefined;
    const topicTitle = topicRel ? index.byRel.get(topicRel)?.title ?? null : null;
    // 新布局：落进书所在的主题文件夹（不在主题里就进待整理），归属由文件夹推出、页头不写主题
    const bookDir = meta.bookId ? topicDirOf(index.bookLocations?.get(meta.bookId) ?? '') : null;
    const dir = folderLayout ? bookDir ?? INBOX_DIR : OUTPUT_DIR;
    const parents = migratedParents(legacyRelations(text)?.parent ?? (meta.topic ? [meta.topic] : []), folderLayout ? null : topicTitle, names);
    const base = migratedContent(text, { bookId: meta.bookId, parents, noTopic: folderLayout });
    const target = await place(oldRel, base, dir);
    const newRel = target.rel;
    onDisk.set(fold(newRel), newRel);

    // 引用不断：链到旧页的每一页都改；某一页失败整篇算失败（旧文件留着，下一轮再改）
    for (const rel of new Set(index.backlinks.get(oldRel) ?? [])) {
      const from = index.byRel.get(rel);
      if (!from || rel === oldRel) continue;
      const actual = moved.get(rel) ?? rel;
      await hooks.holdWrites?.(actual);
      let rewritten = false;
      try {
        const before = await readFile(root, actual);
        const after = rewriteTopicLinksInText(before, names, from.type, oldRel, newRel);
        if (after !== before) {
          await writeFile(root, actual, after);
          rewritten = true;
          await noteAppRewrite(
            root, actual, { before, after },
            snapshot => rewriteTopicLinksInText(snapshot, names, from.type, oldRel, newRel),
            hooks.statePorts,
          ).catch(e => console.warn('[migrateSourcePages] failed to sync fingerprint, skipped:', actual, e));
        }
      } finally {
        hooks.releaseWrites?.(actual, rewritten);
      }
    }
    // 根目录的待办不进索引，反链里没有它，单独改一遍（同 renameTopic，按主题优先解析）；待办改不了不拦迁移
    try {
      await useTodoStore.getState().rewriteText(root, todo => rewriteTopicLinksInText(todo, names, 'question', oldRel, newRel));
    } catch (e) {
      console.warn('[migrateSourcePages] failed to rewrite to-do links, skipped:', e);
    }

    // 按 rel 存的状态改键
    await moveRelState(root, oldRel, newRel, { from: text, to: target.content }, hooks.statePorts);
    renameRelInAllSavedTabs(oldRel, newRel);
    renameRecentRel(root, oldRel, { kind: 'outputDoc', key: newRel });
    // 只在真固定过它时才动：对没有记录的根调 renameRel 会落下一份空列表，挡掉首次种子
    if (useTopicPinsStore.getState().pins[root]?.includes(oldRel)) useTopicPinsStore.getState().renameRel(root, oldRel, newRel);

    // 都做完了才删旧文件；删之前作废打开中编辑器欠着的保存，免得卸载时的 flush 把它写回来
    await hooks.holdWrites?.(oldRel);
    await deleteFile(root, oldRel);
    onDisk.delete(fold(oldRel));
    return newRel;
  };

  try {
    if (!folderLayout) await ensureDir(root, OUTPUT_DIR);
  } catch (error) {
    return { moves: [], failures: sourceRels.map(rel => ({ rel, error })) };
  }
  for (const oldRel of sourceRels) {
    try {
      const newRel = await migrateOne(oldRel);
      moved.set(oldRel, newRel);
      result.moves.push({ from: oldRel, to: newRel });
    } catch (error) {
      result.failures.push({ rel: oldRel, error });
    }
  }
  return result;
}
