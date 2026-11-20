/**
 * externalTopicChanges — 外部改动（内置助手的文件工具 / bash、访达）之后主题与链接的收尾，给文件监听用
 * （口径见 services/wiki/wikiExternalChanges 文件头；这里是那几步写盘的实现）。
 *
 * 文件已经被挪 / 删 / 建好了，这里只补 app 内同名操作的其余几步，每一步都复用 app 内那条链路：
 *   · 改名：正文里写死路径的引用（relocate.rewritePathRefs）+ 名字变了的页的 `[[旧名]]`（renameTopic.rewriteRenamedReferrers）；
 *     主题改名另改待办与「主题介绍.md」（renameTopic.rewriteRootTopicLinks）和 DB topics 的名字；
 *   · 主题文件夹没了：deleteTopic 除删文件以外的收尾（主题介绍那一行、DB 行、固定顺序）；
 *   · 新主题文件夹：createTopicFile 建主题页（状态取主题介绍那一行），主题介绍补一行，补 DB 行。
 * 写盘不逐页提交（监听收尾统一提交一次），改写只推指纹、不记人工编辑（不出审查批注）。DB 那一侧改不动只记日志。
 */

import { parsePage, type QuestionStatus } from '@/services/wiki/frontmatter';
import { buildNameIndex } from '@/services/wiki/pageView';
import { rewritePathRefs, type RelMove } from '@/services/wiki/relocate';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { pageTitleOfRel, topicRelOf } from '@/services/wiki/wikiLayout';
import { readFile } from '@/services/wiki/wikiService';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { createTopicFile } from './createTopic';
import { rewriteRenamedReferrers, rewriteRootTopicLinks } from './renameTopic';
import { addTopicIntro, dropTopicIntros, introEntries, readTopicIntro } from './topicIntro';

// i18n-exception: 页头 status 的落盘值
const DEFAULT_STATUS: QuestionStatus = '未解答';

/** 书库服务按需加载：它带着各格式解析器（pdf.js），文件监听这条路不该一启动就拉进来 */
const bookService = () => import('@/services/bookService');

/** DB topics 里这个名字的行（不分大小写，同 bookService.createTopic 的查重口径） */
async function topicRowNamed(name: string): Promise<{ id: string; name: string } | null> {
  const low = name.toLowerCase();
  return (await (await bookService()).getAllTopics()).find(topic => topic.name.toLowerCase() === low) ?? null;
}

/**
 * 挪动之后改正文里的引用：写死路径的照 relocate 的规矩改；名字变了的页，指着它的 `[[旧名]]` 改成新名。
 * index 是挪动之前的索引（名字按它解析）。返回改写了的页（落盘的 rel）
 */
export async function rewriteExternalMoveRefs(
  root: string,
  index: WikiIndex,
  moves: readonly RelMove[],
  renames: readonly RelMove[],
): Promise<string[]> {
  const rels = new Set<string>();
  for (const page of await rewritePathRefs(root, index, moves)) rels.add(page.rel);
  if (renames.length > 0) {
    const names = buildNameIndex(index);
    for (const rename of renames) {
      const pages = await rewriteRenamedReferrers(root, index, rename.from, rename.to, { names, moves, attribution: 'app' });
      for (const page of pages) rels.add(page.rel);
    }
  }
  return [...rels];
}

/** 主题文件夹在外面被改了名（`旧/主题.md` → `新/主题.md`，文件已挪好）：待办、主题介绍那一行、DB 名 */
export async function finishExternalTopicRename(root: string, index: WikiIndex, rename: RelMove): Promise<void> {
  await rewriteRootTopicLinks(root, buildNameIndex(index), rename.from, rename.to);
  const oldTitle = pageTitleOfRel(rename.from);
  const newTitle = pageTitleOfRel(rename.to);
  try {
    const row = await topicRowNamed(oldTitle);
    if (row) await (await bookService()).renameTopic(row.id, newTitle);
  } catch (e) {
    console.warn('[externalTopicChanges] failed to rename topic row, skipped:', oldTitle, e);
  }
}

/** 主题文件夹在外面整个被删了：主题介绍那一行、DB 行（资料回未归类）、固定顺序 */
export async function finishExternalTopicRemoval(root: string, dir: string): Promise<void> {
  await dropTopicIntros(root, [dir]).catch(e => {
    console.warn('[externalTopicChanges] failed to remove topic intro line, skipped:', dir, e);
  });
  try {
    const row = await topicRowNamed(dir);
    if (row) await (await bookService()).deleteTopic(row.id);
  } catch (e) {
    console.warn('[externalTopicChanges] failed to delete topic row, skipped:', dir, e);
  }
  useTopicPinsStore.getState().removeRel(root, topicRelOf(dir));
}

/**
 * 根下新冒出来的文件夹当成新主题：没有主题页就建一个（状态取「主题介绍.md」那一行写的，没有就待研究）；
 * 主题介绍没有这一行就补一行（简介空着，状态是主题页的）；DB topics 没有这个名字就补一行。
 */
export async function adoptExternalTopic(root: string, dir: string, hasPage: boolean): Promise<void> {
  const intro = await readTopicIntro(root).catch(() => null);
  const written = intro === null ? null : introEntries(intro).get(dir)?.status ?? null;
  let status: QuestionStatus;
  if (!hasPage) {
    status = written ?? DEFAULT_STATUS;
    await createTopicFile(root, dir, status, [], { seed: false });
  } else {
    status = await readFile(root, topicRelOf(dir))
      .then(text => parsePage(text).meta.status)
      .catch(() => written ?? DEFAULT_STATUS);
  }
  // 已有这个主题的行就不动
  await addTopicIntro(root, dir, '', status).catch(e => {
    console.warn('[externalTopicChanges] failed to add topic intro line, skipped:', dir, e);
  });
  try {
    if (!(await topicRowNamed(dir))) await (await bookService()).createTopic(dir);
  } catch (e) {
    console.warn('[externalTopicChanges] failed to add topic row, skipped:', dir, e);
  }
}
