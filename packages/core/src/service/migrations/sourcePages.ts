/**
 * 内容版本 3：存量内容总结（`sources/<X>.md`）迁成总结。原界面实现：src/services/topics/migrateSourcePages.ts
 * （useSourcePageMigration 挂在 App 上），口径逐条照搬：
 *
 *   · 落哪：主题即文件夹布局落进书 B 所在的主题文件夹根上（书在待整理、没落盘就进 `待整理/`），归属由文件夹推出、
 *     页头不写 topic；老布局落 `输出/`，页头 topic 写书 B 所在主题里标题排第一的那个。原 parent 里指向主题的值去掉，
 *     其余进正文末尾的「相关」一行。
 *   · 标题不变，路径被占或别的页已用了这个标题（新布局只和同一个主题里的比）就试「X 2」「X 3」……主题文件夹根上不能叫「主题」。
 *   · 内容：去掉 `book_id`；正文没引到这本书就在开头加一行 `[[book:B]]`；其余逐字节保留。
 *   · 引用不断：链到旧页的页面（迁移用索引的反链，含路径写法、页头老 relations、原生主题节点、引用块出处）逐页改写，
 *     根目录待办与主题介绍同样改一遍。改写不算用户编辑：标位不动，只推指纹与审查快照（app 改写，soft：期间被人改了就跳过那页）。
 *   · 状态改键：wiki_page_state 整行搬到新 rel，迁移顺手改的内容让指纹 / 快照跟着推（同 moveRelState）；左栏顺序、地图坐标跟着挪。
 *
 * 和界面版的差别：每篇一条写入事务（任务 14a 的规划器 + 意图日志），挪文件、改反链、状态改键要么全成要么全回滚，
 * 不再有「新文件建了、旧文件还在」的中间态；界面那版留下的中间态（新位置上已有正文一致的那份）照认，只删旧文件。
 * 界面里按 rel 记的标签、最近、固定主题由界面跟随变更批次里的 move 换键（任务 14b）。
 *
 * 迁完之后仍盯着：外部 AI 照老规矩又在 `sources/` 下写出内容总结，文件监听一报就再迁（同界面 hook 每次刷新树都扫）。
 */
import { parsePage, legacyRelations } from '../../wikiIndex/frontmatter.js';
import { isLegacySourceRel, OUTPUT_DIR, withLegacySourcePages } from '../../wikiIndex/build.js';
import { fileBaseOfRel, INBOX_DIR, TOPIC_FILE, topicDirOf } from '../../wikiIndex/layout.js';
import { extractLinks } from '../../wikiIndex/links.js';
import { buildNameIndex, resolveName, type WikiNameIndex } from '../../wikiIndex/names.js';
import { TOPIC_INTRO_REL } from '../../wikiIndex/topicIntro.js';
import { referencedBookIds } from '../../wikiIndex/relationMap.js';
import { TODO_FILE_REL } from '../../wikiWrite/commands.js';
import { rewriteTopicLinksInText } from '../../wikiWrite/linkRewrite.js';
import { bookCitationRaw } from '../../wikiWrite/naming.js';
import type { Planner } from '../../wikiWrite/planner.js';
import type { LegacyAwarePageType } from '../../wikiIndex/build.js';
import { dropFrontmatterKey, setPageTopic, splitHead } from './pageText.js';
import { withRelatedLine } from './relations.js';
import type { ContentMigration, UiLanguage } from './types.js';

/** 起名最多往后试几个序号：再多就是盘上出了怪事，抛错留着旧文件 */
const NAME_TRIES = 50;

const fold = (s: string) => s.toLowerCase();
const titleOf = (rel: string) => (rel.split('/').pop() ?? '').replace(/\.md$/i, '');

// ── 内容（纯函数） ─────────────────────────────────────────────────────────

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
 * 一篇内容总结迁成总结之后的全文：去掉 book_id，parents 的第一个写成页头 topic（noTopic 时全进「相关」一行），
 * 正文没引到这本书就在开头加书链接。页头其余字段与正文逐字节保留。
 */
export function migratedContent(
  sourceText: string,
  { bookId, parents, noTopic = false, lang }: { bookId: string | null; parents: string[]; noTopic?: boolean; lang: UiLanguage },
): string {
  let text = dropFrontmatterKey(sourceText, 'book_id');
  if (noTopic) text = parents.length > 0 ? withRelatedLine(dropFrontmatterKey(text, 'topic'), parents, lang) : dropFrontmatterKey(text, 'topic');
  else if (parents[0]) text = withRelatedLine(setPageTopic(text, parents[0]), parents.slice(1), lang);
  if (bookId && !referencedBookIds(extractLinks(parsePage(text).body)).includes(bookId)) text = withBookLink(text, bookId);
  return text;
}

/** 已落盘的那份是不是这一轮要落的：只比正文（去掉页头、统一换行、去首尾空白） */
export function sameMigratedBody(existing: string, expected: string): boolean {
  const body = (text: string) => parsePage(text).body.replace(/\r\n/g, '\n').trim();
  return body(existing) === body(expected);
}

/** 书 id → 收下它的学习主题 rel（主题页头 book_ids；索引的主题列表已按标题排好，第一个就是标题排第一的） */
function bookTopicIndex(index: { byType: { question: ReadonlyArray<{ rel: string; bookIds?: string[] }> } }): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const page of index.byType.question) {
    for (const bookId of new Set(page.bookIds ?? [])) {
      const rels = out.get(bookId);
      if (!rels) out.set(bookId, [page.rel]);
      else if (!rels.includes(page.rel)) rels.push(page.rel);
    }
  }
  return out;
}

// ── 规划一篇 ───────────────────────────────────────────────────────────────

export class SourceNameError extends Error {}

/**
 * 在一条写入事务里规划一篇内容总结的迁移，返回新 rel。p 是新开的规划器（每篇一条事务）。
 * layoutV2 = 主题即文件夹布局；lang = 「相关」一行的写法。
 */
export async function planSourceMigration(p: Planner, oldRel: string, lang: UiLanguage): Promise<string> {
  const folderLayout = p.ctx.layoutV2;
  // 迁移用索引：服务索引并上盘上全部待迁的旧页（名字解析、反链、主题归属都按它）
  const legacy: Array<{ rel: string; text: string }> = [];
  for (const entry of p.ctx.tree) {
    if (entry.isDir || !isLegacySourceRel(entry.relPath)) continue;
    const text = await p.read(entry.relPath);
    if (text !== null) legacy.push({ rel: entry.relPath, text });
  }
  const index = withLegacySourcePages(p.ctx.index, legacy);
  const names = buildNameIndex(index);
  const text = await p.read(oldRel);
  if (text === null) throw new Error(`${oldRel} 读不出来`);

  const { meta } = parsePage(text);
  const topicRel = meta.bookId ? bookTopicIndex(index).get(meta.bookId)?.[0] : undefined;
  const topicTitle = topicRel ? index.byRel.get(topicRel)?.title ?? null : null;
  const bookDir = meta.bookId ? topicDirOf(index.bookLocations?.get(meta.bookId) ?? '') : null;
  const dir = folderLayout ? bookDir ?? INBOX_DIR : OUTPUT_DIR;
  const parents = migratedParents(legacyRelations(text)?.parent ?? (meta.topic ? [meta.topic] : []), folderLayout ? null : topicTitle, names);
  const base = migratedContent(text, { bookId: meta.bookId, parents, noTopic: folderLayout, lang });

  /** 盘上已有的文件：不分大小写 → 实际 rel */
  const onDisk = new Map<string, string>();
  for (const entry of p.ctx.tree) if (!entry.isDir) onDisk.set(fold(entry.relPath), entry.relPath);
  const sameTopic = (rel: string) => {
    const topic = topicDirOf(`${dir}/x.md`);
    return topic ? topicDirOf(rel) === topic : rel.startsWith(`${dir}/`);
  };
  const titleTaken = (name: string) => [...index.byRel.values()]
    .some(page => page.type !== 'source' && fold(page.title) === fold(name) && (!folderLayout || sameTopic(page.rel)));

  if (!p.exists(dir)) p.mkdir(dir);

  // 落点：上一轮（界面版）建好的直接认，被别人占着的往后试
  let newRel: string | null = null;
  let adopted = false;
  let expected = base;
  for (let n = 1; n <= NAME_TRIES && newRel === null; n++) {
    const name = n === 1 ? titleOf(oldRel) : `${titleOf(oldRel)} ${n}`;
    if (folderLayout && dir !== INBOX_DIR && fold(name) === fold(fileBaseOfRel(TOPIC_FILE))) continue;
    const rel = `${dir}/${name}.md`;
    // 正文里链到自己的（按旧名）也跟着换名
    const want = rewriteTopicLinksInText(base, names, 'source', oldRel, rel);
    const existing = onDisk.get(fold(rel)) ?? (p.exists(rel) ? rel : undefined);
    if (existing !== undefined) {
      const current = await p.read(existing);
      if (current !== null && sameMigratedBody(current, want)) {
        newRel = existing;
        adopted = true;
        expected = current;
      }
      continue;
    }
    if (titleTaken(name)) continue;
    newRel = rel;
    expected = want;
  }
  if (newRel === null) throw new SourceNameError(`${titleOf(oldRel)}：找不到空着的文件名`);

  if (adopted) {
    // 界面版迁到一半留下的：新文件已在，只删旧文件（旧 rel 的状态行跟着摘掉）
    const row = p.ctx.stateRows.find(r => r.rel === oldRel);
    await p.delete(oldRel);
    p.removed([oldRel]);
    if (row) {
      p.addSql(
        [{ sql: 'DELETE FROM wiki_page_state WHERE root = ? AND rel = ?', params: [p.root, oldRel] }],
        [{
          sql: `INSERT OR REPLACE INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [p.root, row.rel, row.last_seen_hash, row.edited_by_user, row.edited_by_ai, row.review_snapshot, row.reviewed_at, Date.now()],
        }],
      );
    }
  } else {
    // 挪过去（状态行改键、左栏顺序、地图坐标跟着走），再写成迁移后的内容：指纹 / 快照正是旧内容的就推到新内容（同 moveRelState）
    await p.relocate([{ from: oldRel, to: newRel }]);
    const target = newRel;
    const to = expected;
    await p.write(target, to, 'app', { transform: snapshot => (snapshot === text ? to : snapshot) });
  }

  // 引用不断：链到旧页的每一页都改（soft：期间被人改过的那页跳过，下次对账照旧）
  for (const rel of new Set(index.backlinks.get(oldRel) ?? [])) {
    const from = index.byRel.get(rel);
    if (!from || rel === oldRel) continue;
    const actual = p.current(rel);
    const before = await p.read(actual);
    if (before === null) continue;
    const rewrite = (input: string) => rewriteTopicLinksInText(input, names, from.type, oldRel, newRel, rel);
    const after = rewrite(before);
    if (after !== before) await p.write(actual, after, 'app', { transform: rewrite, soft: true });
  }
  // 根目录的待办与主题介绍不进索引，单独改一遍（按主题优先解析）
  for (const rel of [TODO_FILE_REL, TOPIC_INTRO_REL]) {
    const before = await p.read(rel);
    if (before === null) continue;
    const rewrite = (input: string) => rewriteTopicLinksInText(input, names, 'question', oldRel, newRel);
    const after = rewrite(before);
    if (after !== before) await p.write(rel, after, 'app', { transform: rewrite, soft: true });
  }
  return newRel;
}

export const SOURCE_MIGRATION_COMMIT = 'wiki: 内容总结迁成总结（迁移）'; // i18n-exception: git 提交信息是数据

export const sourcePagesMigration: ContentMigration = {
  version: 3,
  id: 'legacy-source-pages',
  commitMessage: SOURCE_MIGRATION_COMMIT,
  watch: { matches: isLegacySourceRel },
  async run(ctx) {
    const rels = (await ctx.tree())
      .filter(entry => !entry.isDir && isLegacySourceRel(entry.relPath))
      .map(entry => entry.relPath)
      .sort((a, b) => a.localeCompare(b));
    // 每篇一条事务：一篇失败不影响其余几篇（旧文件留着，下次再迁）
    for (const rel of rels) {
      if (ctx.skip(rel)) continue;
      try {
        await ctx.plan(SOURCE_MIGRATION_COMMIT, p => planSourceMigration(p, rel, ctx.uiLanguage));
      } catch (e) {
        ctx.fail(rel, e);
      }
    }
  },
};
