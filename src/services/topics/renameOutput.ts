/**
 * renameOutput — 文档改名（工作台与订阅修复 · 批 A2b）。
 *
 * 文档的标题就是文件名，改名 = 建新文件 + 改写反链 + 删旧文件。链接改写整套复用 renameTopic：
 * markdown 页的 `[[…]]` 与 `[文字](路径.md)`、页头 relations、原生主题 JSON 的 wikiLink 节点与 link 标记，
 * 是否指向旧文档按索引同一套名字解析。每页写盘记人工编辑；某一页改写失败跳过、不回滚。
 *
 * 起名规则（planOutputRename，纯函数）按顺序：清洗 → 没变 → 清空取「未命名页面」（本来就是自动起的名字则不动）→ 只改大小写 → 保留名 → 查重。
 * 只改大小写一律不支持：macOS 默认不分大小写，`稿.md` 与 `稿.MD` 是同一个文件，「先建后删」有删掉原文件的可能。
 *
 * 按 rel 记的状态（存下的标签布局、最近、地图坐标、编辑者标位）收尾时经 relocate.rekeyRelState 改键；
 * 作废欠着的保存、开着的标签换 rel（workspace.renameRel）、刷新树与索引留给调用方。
 *
 * 主题即文件夹布局（rel 不在 `输出/` 下）：改名 = 经 relocate 在同一个文件夹里改文件名（状态与写死路径的引用一并改），
 * 再按名字改写反链；查重只看同一个主题（不同主题允许同名）与同一个文件夹里的文件。
 */

import { markUserEdit } from '@/services/wiki/pageAttribution';
import { buildNameIndex } from '@/services/wiki/pageView';
import { rekeyRelState, relocate } from '@/services/wiki/relocate';
import { OUTPUT_DIR, type WikiIndex } from '@/services/wiki/wikiIndex';
import { topicDirOf } from '@/services/wiki/wikiLayout';
import { commitWiki, createFile, deleteFile, readFile, writeFile } from '@/services/wiki/wikiService';
import { settleRenamedPages } from '@/stores/wikiIndexStore';
import { cleanPageTitle, isReservedPageName, treeFileTitles } from './createKnowledge';
import { isUntitledOutputTitle, nextOutputRel } from './createOutput';
import { rewriteTopicLinksInText } from './renameTopic';
import i18n from '@/i18n';

/** 只改大小写时给界面的提示，跟随界面语言 */
export function caseOnlyMessage(): string {
  return i18n.t('topics:errors.caseOnly');
}

export type OutputRenamePlan =
  /** 清洗后与当前标题相同（或清空后仍取回当前名字）：什么都不做 */
  | { kind: 'same' }
  /** 只差大小写 */
  | { kind: 'case' }
  /** 保留名 */
  | { kind: 'invalid'; message: string }
  /** 库里已有同名页面（不分大小写，排除自己），或 `输出/` 下已有同名文件 */
  | { kind: 'taken'; title: string }
  | { kind: 'rename'; title: string; rel: string };

function fileTitleOf(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

function dirOf(rel: string): string {
  return rel.slice(0, rel.lastIndexOf('/') + 1);
}

/** 新布局的总结（不在老的 `输出/` 下）：改名走 relocate */
function isFolderOutputRel(rel: string): boolean {
  return !rel.startsWith(`${OUTPUT_DIR}/`);
}

/** 用户在标题框里写的 → 该怎么改。tree = 文件树（索引之外的同名文件也算占用） */
export function planOutputRename({ index, tree, rel, input }: {
  index: WikiIndex;
  tree: Iterable<{ relPath: string; name: string; isDir: boolean }>;
  rel: string;
  input: string;
}): OutputRenamePlan {
  const current = fileTitleOf(rel);
  let title = cleanPageTitle(input);
  if (title === current) return { kind: 'same' };
  const entries = [...tree];
  if (!title) {
    if (isUntitledOutputTitle(current)) return { kind: 'same' };
    const taken = [...index.byRel.keys(), ...entries.map(entry => entry.relPath)].filter(item => item !== rel);
    title = fileTitleOf(nextOutputRel(taken));
    if (title === current) return { kind: 'same' };
  }
  const low = title.toLowerCase();
  if (low === current.toLowerCase()) return { kind: 'case' };
  if (isReservedPageName(title)) return { kind: 'invalid', message: i18n.t('topics:knowledgeName.reserved') };

  const folder = isFolderOutputRel(rel);
  const topicDir = folder ? topicDirOf(rel) : null;
  for (const page of index.byRel.values()) {
    // 新布局不同主题允许同名：只和同一个主题（待整理里的只和待整理）里的页比
    if (folder && (topicDirOf(page.rel) !== topicDir || (!topicDir && dirOf(page.rel) !== dirOf(rel)))) continue;
    if (page.rel !== rel && page.title.toLowerCase() === low) return { kind: 'taken', title: page.title };
  }
  const sameDir = folder ? dirOf(rel) : `${OUTPUT_DIR}/`;
  const outputFiles = entries.filter(entry => entry.relPath !== rel && !entry.isDir && dirOf(entry.relPath) === sameDir);
  const hit = treeFileTitles(outputFiles).find(name => name.toLowerCase() === low);
  if (hit !== undefined) return { kind: 'taken', title: hit };

  return { kind: 'rename', title, rel: `${dirOf(rel)}${title}.md` };
}

/**
 * 改名并改写全库链接，返回新 rel。只差大小写、目标已在索引里时抛错、不动盘；
 * 新文件已存在由 Rust 侧报错（此时旧文件还没删）。
 */
export async function renameOutput(root: string, index: WikiIndex, oldRel: string, newTitle: string): Promise<string> {
  const newRel = `${dirOf(oldRel)}${newTitle}.md`;
  if (newRel === oldRel) return oldRel;
  if (newRel.toLowerCase() === oldRel.toLowerCase()) throw new Error(caseOnlyMessage());
  if (index.byRel.has(newRel)) throw new Error(i18n.t('topics:errors.pageNameTaken', { title: newTitle }));

  // i18n-exception: git 提交信息是数据
  const message = `wiki: 改名 ${oldRel} → ${newRel}`;
  let rewritten: Array<{ rel: string; text: string }>;
  if (isFolderOutputRel(oldRel)) {
    // 同一个文件夹里改文件名：按 rel 记的状态、写死路径的引用由 relocate 改，按名字的链接下面改
    const pathRefs: Array<{ rel: string; text: string }> = [];
    await relocate(root, [{ from: oldRel, to: newRel }], {
      index, notifyOpenViews: false, commit: false, refresh: false, onRewritten: pages => pathRefs.push(...pages),
    });
    // 同一页两种都改到时，按名字改写那一趟是后读的盘，排在后面盖过前面
    rewritten = [...pathRefs, ...await rewriteNameLinks(root, index, oldRel, newRel)];
  } else {
    const content = await readFile(root, oldRel);
    await createFile(root, newRel, content);
    await markUserEdit(root, newRel, content).catch(() => { /* 归属记不上不影响改名 */ });

    rewritten = await rewriteNameLinks(root, index, oldRel, newRel);

    await deleteFile(root, oldRel);
    await rekeyRelState(root, [{ from: oldRel, to: newRel }], { notifyOpenViews: false });
  }
  // 整次改名只提交一次、在后台排队；树和索引只对改到的这几页，不等整库重读
  void commitWiki(root, undefined, message).catch(e => console.warn('[renameOutput] git commit skipped:', e));
  await settleRenamedPages(root, [{ from: oldRel, to: newRel }], rewritten);
  return newRel;
}

/**
 * 反链页里指向旧文档的链接改成新名字（按索引同一套名字解析）；每页写盘记人工编辑，某一页失败跳过。
 * 写盘不逐页提交（调用方最后统一提交一次），返回实际改写了的页和新正文
 */
async function rewriteNameLinks(root: string, index: WikiIndex, oldRel: string, newRel: string): Promise<Array<{ rel: string; text: string }>> {
  const rewritten: Array<{ rel: string; text: string }> = [];
  const names = buildNameIndex(index);
  for (const rel of new Set(index.backlinks.get(oldRel) ?? [])) {
    const from = index.byRel.get(rel);
    if (!from || rel === oldRel) continue;
    try {
      const text = await readFile(root, rel);
      const next = rewriteTopicLinksInText(text, names, from.type, oldRel, newRel);
      if (next === text) continue;
      await writeFile(root, rel, next, { commit: false });
      rewritten.push({ rel, text: next });
      await markUserEdit(root, rel, next).catch(() => { /* 归属记不上不影响改写 */ });
    } catch (e) {
      console.warn('[renameOutput] failed to rewrite links, skipped:', rel, e);
    }
  }
  return rewritten;
}
