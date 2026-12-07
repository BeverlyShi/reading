/**
 * renameTopic — 主题改名（主题书架合并 · 批 2）。
 *
 * Rust 没有 rename 命令，照 renameOutputDoc 的口径「新建 + 删旧」。改名后链到旧主题的页面
 * 要跟着改，否则一改名全库的链接都悬空：
 *   · markdown 页：改正文里解析到旧主题的 `[[…]]`，保留原写法（标题 / 带目录 / 带 .md、别名、锚点）；
 *     `[文字](questions/旧.md)` 这种 markdown 链接换掉文件名那一段，保留目录、锚点、URL 编码与尖括号写法。
 *     代码块与行内反引号里的是字面量，不动；
 *   · 页头 relations 各字段里指向旧主题的值：写标题换新标题，写路径换新路径，引号与行尾注释原样；
 *   · 原生主题 JSON：页头同上；改 wikiLink 节点的 target 与 raw（alias、blockId 原样），以及 link 标记的 href。
 *   · 引用块出处 `:::excerpt{src=<旧 rel> block=…}`（markdown 围栏行 / 原生的 excerpt 容器节点）：src 换成新 rel，其余属性原样。
 * 链接是否指向旧主题，按索引同一套名字解析（同目录优先、跨目录按类型顺序），不是简单比字符串。
 * 每页写盘都记人工编辑，免得对账把这批改动当成 AI 写的。根目录的 `待办.md`、`主题介绍.md` 不在索引里，单独改一遍。
 *
 * 按 rel 记的状态（固定、标签布局、最近、地图坐标、编辑者标位…）收尾时统一经 relocate.rekeyRelState 改键；
 * 刷新树 / 索引留给调用方。
 */

import { markUserEdit, noteAppRewrite } from '@/services/wiki/pageAttribution';
import { rekeyRelState, relocate, type RelMove } from '@/services/wiki/relocate';
import { buildNameIndex, type WikiNameIndex } from '@/services/wiki/pageView';
import type { LegacyAwarePageType, WikiIndex } from '@/services/wiki/wikiIndex';
import { applyRelMoves, isFolderTopicRel, topicRelOf } from '@/services/wiki/wikiLayout';
import { commitWiki, createFile, deleteFile, readFile, writeFile } from '@/services/wiki/wikiService';
import { TODO_FILE_REL } from '@/services/todos/todoFile';
import { useTodoStore } from '@/stores/todoStore';
import { isValidTopicTitle, titleRuleMessage } from './createTopic';
import { rewriteTopicIntro, TOPIC_INTRO_REL } from './topicIntro';
import { pagesNamingTopic } from './topicStats';
import i18n from '@/i18n';
import { rewriteTopicLinksInText } from '@reading/core/wikiWrite/linkRewrite';

// 改链接的纯函数已搬进 core（知识库服务的写入命令同一份），这里再导出给原有调用方
export {
  rewriteExcerptAttrs,
  rewriteFrontmatterRefs,
  rewriteLinkInner,
  rewriteLinkTarget,
  rewriteMarkdownExcerpts,
  rewriteMarkdownHref,
  rewriteMarkdownLinks,
  rewriteNativeExcerpts,
  rewriteNativeLinks,
  rewriteTopicLinksInText,
} from '@reading/core/wikiWrite/linkRewrite';

/**
 * 一页（或一个主题）改了名字之后，把指着它的 `[[旧名]]` 改成新名：反链页，是主题的另加页头 topic 写着它的
 * （归属不是链接，反链里没有）。名字按改名之前的索引解析；引用方自己也被挪了的（moves），读写落在新位置、
 * 解析仍按它原来的位置（本主题优先）。写盘不逐页提交（调用方收尾统一提交），某一页失败跳过。
 * attribution：'user' = app 内改名（记人工编辑）；'app' = 跟上外部改名（只推指纹，不算谁编辑、不出审查批注）。
 * 返回实际改写了的页（落盘的 rel）和新正文。
 */
export async function rewriteRenamedReferrers(
  root: string,
  index: WikiIndex,
  oldRel: string,
  newRel: string,
  opts: { names?: WikiNameIndex<LegacyAwarePageType>; moves?: ReadonlyArray<RelMove>; attribution: 'user' | 'app' },
): Promise<Array<{ rel: string; text: string }>> {
  const names = opts.names ?? buildNameIndex(index);
  const moves = opts.moves ?? [];
  const old = index.byRel.get(oldRel);
  const targets = new Set([
    ...(index.backlinks.get(oldRel) ?? []),
    ...(old?.type === 'question' ? pagesNamingTopic(index, old.title).map(page => page.rel) : []),
  ]);
  const done: Array<{ rel: string; text: string }> = [];
  for (const rel of targets) {
    const from = index.byRel.get(rel);
    if (!from || rel === oldRel) continue;
    const actual = applyRelMoves(rel, moves) ?? rel;
    try {
      const text = await readFile(root, actual);
      const rewrite = (input: string) => rewriteTopicLinksInText(input, names, from.type, oldRel, newRel, rel);
      const next = rewrite(text);
      if (next === text) continue;
      await writeFile(root, actual, next, { commit: false });
      done.push({ rel: actual, text: next });
      if (opts.attribution === 'user') {
        await markUserEdit(root, actual, next).catch(() => { /* 归属记不上不影响改写 */ });
      } else {
        await noteAppRewrite(root, actual, { before: text, after: next }, rewrite)
          .catch(e => console.warn('[renameTopic] failed to sync fingerprint, skipped:', actual, e));
      }
    } catch (e) {
      console.warn('[renameTopic] failed to rewrite links, skipped:', actual, e);
    }
  }
  return done;
}

/**
 * 主题改名后根目录那两份不进索引的文件跟着改：`待办.md`（走待办自己的写盘队列，不和待办操作抢着读改写，
 * 改完待办列表顺手就是新链接；与待办解析同一口径：按主题优先解析）与「主题介绍.md」（那一行写的是 [[主题名]]，
 * 状态括号与简介原样）。失败只记日志。
 */
export async function rewriteRootTopicLinks(
  root: string,
  names: WikiNameIndex<LegacyAwarePageType>,
  oldRel: string,
  newRel: string,
): Promise<void> {
  try {
    await useTodoStore.getState().rewriteText(root, text => rewriteTopicLinksInText(text, names, 'question', oldRel, newRel));
  } catch (e) {
    console.warn('[renameTopic] failed to rewrite to-do links, skipped:', TODO_FILE_REL, e);
  }
  try {
    await rewriteTopicIntro(root, text => rewriteTopicLinksInText(text, names, 'question', oldRel, newRel));
  } catch (e) {
    console.warn('[renameTopic] failed to rewrite topic intro links, skipped:', TOPIC_INTRO_REL, e);
  }
}

/**
 * 改名并改写全库链接，返回新 rel。标题非法或与已有主题重名时抛错、不动盘。
 * 某一页的链接改写失败不回滚改名（主题本身已经换好），跳过那一页继续。
 */
export async function renameTopic(root: string, index: WikiIndex, oldRel: string, newTitle: string): Promise<string> {
  const title = newTitle.trim();
  if (!isValidTopicTitle(title)) throw new Error(titleRuleMessage());
  if (isFolderTopicRel(oldRel)) return renameFolderTopic(root, index, oldRel, title);
  const newRel = `${oldRel.slice(0, oldRel.lastIndexOf('/') + 1)}${title}.md`;
  if (newRel === oldRel) return oldRel;
  if (index.byRel.has(newRel) || index.byType.question.some(page => page.rel !== oldRel && page.title === title)) {
    throw new Error(i18n.t('topics:errors.topicNameTaken', { title }));
  }

  const content = await readFile(root, oldRel);
  await createFile(root, newRel, content);
  await markUserEdit(root, newRel, content).catch(() => { /* 归属记不上不影响改名 */ });
  await deleteFile(root, oldRel);

  const names = buildNameIndex(index);
  // 要改写的页：正文链到它的（反链），加上页头 topic 写着它的（归属不是链接，反链里没有）
  const oldTitle = index.byRel.get(oldRel)?.title;
  const targets = new Set([
    ...(index.backlinks.get(oldRel) ?? []),
    ...(oldTitle ? pagesNamingTopic(index, oldTitle).map(page => page.rel) : []),
  ]);
  for (const rel of targets) {
    const from = index.byRel.get(rel);
    if (!from || rel === oldRel) continue;
    try {
      const text = await readFile(root, rel);
      const next = rewriteTopicLinksInText(text, names, from.type, oldRel, newRel, rel);
      if (next === text) continue;
      await writeFile(root, rel, next);
      await markUserEdit(root, rel, next).catch(() => { /* 归属记不上不影响改写 */ });
    } catch (e) {
      console.warn('[renameTopic] failed to rewrite links, skipped:', rel, e);
    }
  }

  await rewriteRootTopicLinks(root, names, oldRel, newRel);

  // 按 rel 记的状态跟到新 rel（标签布局、固定、最近、地图、编辑者标位）；开着的界面由调用方自己跳到新页
  await rekeyRelState(root, [{ from: oldRel, to: newRel }], { notifyOpenViews: false });
  return newRel;
}

/**
 * 新布局（主题即文件夹）的改名：整个主题文件夹经 relocate 挪成新名字（里面的总结、原文、摘录一起走，
 * 按 rel 记的状态、正文里写死路径的引用、原文的 rel_path 都由 relocate 改），再把全库按名字指向旧主题的 `[[旧名]]` 改成新名
 * （与老布局同一套改写函数）。主题文件本身叫 `主题.md` 不变，变的是文件夹名。
 */
async function renameFolderTopic(root: string, index: WikiIndex, oldRel: string, title: string): Promise<string> {
  const oldDir = oldRel.split('/')[0];
  const newRel = topicRelOf(title);
  if (newRel === oldRel) return oldRel;
  if (!isFolderTopicRel(newRel)) throw new Error(i18n.t('topics:errors.topicNameTaken', { title }));
  const caseOnly = oldDir.toLowerCase() === title.toLowerCase();
  if (!caseOnly && (index.byRel.has(newRel) || index.byType.question.some(page => page.rel !== oldRel && page.title.toLowerCase() === title.toLowerCase()))) {
    throw new Error(i18n.t('topics:errors.topicNameTaken', { title }));
  }

  const moves = [{ from: oldDir, to: title }];
  // i18n-exception: git 提交信息是数据
  await relocate(root, moves, { index, notifyOpenViews: false, commit: false, message: `wiki: 主题改名 ${oldDir} → ${title}` });

  const names = buildNameIndex(index);
  await rewriteRenamedReferrers(root, index, oldRel, newRel, { names, moves, attribution: 'user' });
  await rewriteRootTopicLinks(root, names, oldRel, newRel);
  // i18n-exception: git 提交信息是数据
  await commitWiki(root, undefined, `wiki: 主题改名 ${oldDir} → ${title}`).catch(() => {});
  return newRel;
}
