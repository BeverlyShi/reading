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
 *   · 引用不断：链到旧页的页面（索引反链）逐页改写——`[[…]]`、markdown 链接、页头 relations、原生主题的 wikiLink 节点
 *     （整套复用 renameTopic，跨目录时地址里的 `sources/` 段换成 `输出/`），外加引用块 `:::excerpt{src=sources/X.md …}`
 *     的出处；根目录待办同样改一遍。改写不算用户编辑：编辑者标位不动，只把指纹推到改写后那一版，审查快照用同一改写过一遍。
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
 * 作废 / 恢复打开中编辑器的保存、通知重读由调用方经 hooks 接入（服务层不碰组件）；刷新树、索引与 toast 也留给调用方。
 */

import type { JSONContent } from '@tiptap/react';
import { renameRelInAllSavedTabs } from '@/components/wiki/pageTabsStorage';
import { renameRecentRel } from '@/services/recent/recentStore';
import { bookCitationRaw, referencedBookIds } from '@/services/wiki/bookReference';
import { parsePage, setOutputParent } from '@/services/wiki/frontmatter';
import { extractLinks } from '@/services/wiki/links';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { moveRelState, noteAppRewrite, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { buildNameIndex, resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { OUTPUT_DIR, type WikiIndex, type WikiPageType } from '@/services/wiki/wikiIndex';
import { createFile, deleteFile, ensureDir, readFile, writeFile } from '@/services/wiki/wikiService';
import { useTodoStore } from '@/stores/todoStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { rewriteTopicLinksInText } from './renameTopic';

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

/** 页头里去掉一个顶层键（连同它的续行：缩进行与列表项）；没有页头或没有这个键原样返回 */
export function dropFrontmatterKey(text: string, key: string): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const parts = splitKeepEol(bom ? text.slice(1) : text);
  if (parts[0]?.trim() !== '---') return text;
  const head = new RegExp(`^${key}[ \\t]*:`);
  for (let i = 2; i < parts.length; i += 2) {
    const line = parts[i];
    if (/^(---|\.\.\.)[ \t]*$/.test(line)) break;
    if (!head.test(line)) continue;
    let j = i + 2;
    while (j < parts.length && (/^[ \t]+\S/.test(parts[j]) || /^-([ \t]|$)/.test(parts[j]))) j += 2;
    parts.splice(i, j - i);
    return bom + parts.join('');
  }
  return text;
}

/** 页头（含收尾 `---` 那一行与它的行尾）与正文；没有闭合的页头就全是正文 */
function splitHead(text: string): { head: string; body: string } {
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
export function migratedParents(original: string[], topicTitle: string | null, names: WikiNameIndex): string[] {
  const kept = original.filter(name => resolveName(names, name, 'source')?.type !== 'question');
  return [...new Set([...(topicTitle ? [topicTitle] : []), ...kept].map(name => name.trim()).filter(Boolean))];
}

/**
 * 一篇内容总结迁成总结之后的全文：去掉 book_id，parent 换成 parents，正文没引到这本书就在开头加书链接。
 * 页头其余字段（created_at、另外四项 relations、不认识的键）与正文逐字节保留。
 */
export function migratedContent(sourceText: string, { bookId, parents }: { bookId: string | null; parents: string[] }): string {
  let text = setOutputParent(dropFrontmatterKey(sourceText, 'book_id'), parents);
  if (bookId && !referencedBookIds(extractLinks(parsePage(text).body)).includes(bookId)) text = withBookLink(text, bookId);
  return text;
}

/** 已落盘的那份是不是这一轮要落的：只比正文（去掉页头、统一换行、去首尾空白），理由见文件头 */
export function sameMigratedBody(existing: string, expected: string): boolean {
  const body = (text: string) => parsePage(text).body.replace(/\r\n/g, '\n').trim();
  return body(existing) === body(expected);
}

// ── 链接改写 ─────────────────────────────────────────────────────────────────

/** 引用块围栏：`:::excerpt{…}`，取花括号里的属性 */
const EXCERPT_LINE = /^([ \t]*:{3,}excerpt[ \t]*)(\{[^}\n]*\})/;
/** 围栏属性里的 src（与 links.ts 的 EXCERPT_SRC 同一写法） */
const EXCERPT_SRC = /(^|[\s{])src=(?:"([^"]*)"|'([^']*)'|([^\s}]+))/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

/** 引用块属性里 src 指向目标就换成新 rel（有空白等字符时加引号，同 formatBlockAttrs），其余属性原样 */
export function rewriteExcerptAttrs(attrsRaw: string, matches: (target: string) => boolean, newRel: string): string {
  const m = EXCERPT_SRC.exec(attrsRaw);
  if (!m) return attrsRaw;
  const value = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  if (!value || value.startsWith('book:') || !matches(value)) return attrsRaw;
  const next = /[\s"'{}]/.test(newRel) ? `"${newRel.replace(/"/g, '')}"` : newRel;
  return `${attrsRaw.slice(0, m.index)}${m[1]}src=${next}${attrsRaw.slice(m.index + m[0].length)}`;
}

function rewriteNativeExcerpts(doc: JSONContent, matches: (target: string) => boolean, newRel: string): JSONContent {
  const visit = (node: JSONContent): JSONContent => {
    let next = node;
    if (node.type === 'wikiContainer' && node.attrs?.name === 'excerpt' && typeof node.attrs.attrsRaw === 'string') {
      const attrsRaw = rewriteExcerptAttrs(node.attrs.attrsRaw, matches, newRel);
      if (attrsRaw !== node.attrs.attrsRaw) next = { ...node, attrs: { ...node.attrs, attrsRaw } };
    }
    if (!node.content) return next;
    const content = node.content.map(visit);
    return content.some((child, i) => child !== node.content![i]) ? { ...next, content } : next;
  };
  return visit(doc);
}

/** 全文里出处指向目标的引用块换成新 rel：markdown 页逐行改围栏（代码块里的不动），原生主题改节点属性 */
export function rewriteExcerptSources(text: string, matches: (target: string) => boolean, newRel: string): string {
  const native = parseNativeTopic(text);
  if (native) {
    const doc = rewriteNativeExcerpts(native.doc, matches, newRel);
    return doc === native.doc ? text : serializeNativeTopic({ ...native, doc });
  }
  const parts = splitKeepEol(text);
  let fence: string | null = null;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    const code = FENCE.exec(line);
    if (fence) {
      if (code && code[1][0] === fence[0] && code[1].length >= fence.length) fence = null;
      continue;
    }
    if (code) { fence = code[1]; continue; }
    const m = EXCERPT_LINE.exec(line);
    if (!m) continue;
    const attrs = rewriteExcerptAttrs(m[2], matches, newRel);
    if (attrs !== m[2]) parts[i] = m[1] + attrs + line.slice(m[0].length);
  }
  return parts.join('');
}

/** 一页全文里指向旧页的链接与引用块出处都换到新页；是否指向旧页按索引同一套名字解析 */
export function rewriteMovedPageRefs(
  text: string,
  names: WikiNameIndex,
  fromType: WikiPageType,
  oldRel: string,
  newRel: string,
): string {
  const matches = (target: string) => resolveName(names, target, fromType)?.rel === oldRel;
  return rewriteExcerptSources(rewriteTopicLinksInText(text, names, fromType, oldRel, newRel), matches, newRel);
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
 * 把 sourceRels 这几篇内容总结迁成总结。index = 迁移前的全库索引（主题归属、反链、名字解析都按它）；
 * tree = 文件树（索引之外的文件也算占用）。一篇失败不影响其余几篇。
 */
export async function migrateSourcePages(
  root: string,
  { index, tree, sourceRels }: {
    index: WikiIndex;
    tree: Iterable<{ relPath: string; isDir: boolean }>;
    sourceRels: string[];
  },
  hooks: SourceMigrationHooks = {},
): Promise<SourceMigrationResult> {
  const names = buildNameIndex(index);
  const bookTopics = buildBookTopicIndex(index);
  /** 盘上已有的文件：不分大小写的 rel → 实际 rel（macOS 默认不分大小写，`X.md` 与 `x.md` 是同一个文件） */
  const onDisk = new Map<string, string>();
  for (const entry of tree) if (!entry.isDir) onDisk.set(fold(entry.relPath), entry.relPath);
  for (const rel of index.byRel.keys()) if (!onDisk.has(fold(rel))) onDisk.set(fold(rel), rel);
  /** 这一轮已经迁走的：后面几篇的反链里还写着它们的旧 rel，读写要落到新 rel 上 */
  const moved = new Map<string, string>();
  const result: SourceMigrationResult = { moves: [], failures: [] };

  /** 别的页面（内容总结除外——它们都要搬走）是不是已经用了这个标题 */
  const titleTaken = (name: string) => [...index.byRel.values()]
    .some(page => page.type !== 'source' && fold(page.title) === fold(name));

  const readSame = async (rel: string, expected: string): Promise<string | null> => {
    try {
      const text = await readFile(root, rel);
      return sameMigratedBody(text, expected) ? text : null;
    } catch {
      return null;
    }
  };

  /** 新文件落在哪：上一轮建好的直接认，被别人占着的往后试；返回落定的 rel 与盘上那份全文 */
  const place = async (oldRel: string, base: string): Promise<{ rel: string; content: string }> => {
    const title = titleOf(oldRel);
    for (let n = 1; n <= NAME_TRIES; n++) {
      const name = n === 1 ? title : `${title} ${n}`;
      const rel = `${OUTPUT_DIR}/${name}.md`;
      // 正文里链到自己的（按旧名）也跟着换名
      const expected = rewriteMovedPageRefs(base, names, 'source', oldRel, rel);
      const existing = onDisk.get(fold(rel));
      if (existing !== undefined) {
        const content = await readSame(existing, expected);
        if (content !== null) return { rel: existing, content };
        continue;
      }
      if (titleTaken(name)) continue;
      try {
        await createFile(root, rel, expected);
        return { rel, content: expected };
      } catch {
        // 文件树之外还有同名文件（外部刚建的）：是上一轮建好的就认，否则换下一个名字
        const content = await readSame(rel, expected);
        if (content !== null) return { rel, content };
      }
    }
    throw new Error(`「${title}」找不到能落脚的文件名`);
  };

  const migrateOne = async (oldRel: string): Promise<string> => {
    const text = await readFile(root, oldRel);
    const { meta } = parsePage(text);
    const topicRel = meta.bookId ? bookTopics.get(meta.bookId)?.[0] : undefined;
    const topicTitle = topicRel ? index.byRel.get(topicRel)?.title ?? null : null;
    const base = migratedContent(text, { bookId: meta.bookId, parents: migratedParents(meta.relations.parent, topicTitle, names) });
    const target = await place(oldRel, base);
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
        const after = rewriteMovedPageRefs(before, names, from.type, oldRel, newRel);
        if (after !== before) {
          await writeFile(root, actual, after);
          rewritten = true;
          await noteAppRewrite(
            root, actual, { before, after },
            snapshot => rewriteMovedPageRefs(snapshot, names, from.type, oldRel, newRel),
            hooks.statePorts,
          ).catch(e => console.warn('[migrateSourcePages] 同步指纹失败，已跳过：', actual, e));
        }
      } finally {
        hooks.releaseWrites?.(actual, rewritten);
      }
    }
    // 根目录的待办不进索引，反链里没有它，单独改一遍（同 renameTopic，按主题优先解析）；待办改不了不拦迁移
    try {
      await useTodoStore.getState().rewriteText(root, todo => rewriteMovedPageRefs(todo, names, 'question', oldRel, newRel));
    } catch (e) {
      console.warn('[migrateSourcePages] 改写待办链接失败，已跳过：', e);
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

  if (sourceRels.length === 0) return result;
  try {
    await ensureDir(root, OUTPUT_DIR);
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
