/**
 * deleteTopic — 在主题工作区里删除主题（口径同首页卡片菜单）。
 *
 * 删主题文件 + 归属它的总结、概念、实体（exclusiveTopicOutputs），再删掉「主题介绍.md」里它那一行。
 * 删之前把原文读下来，读全了才给撤销；读不全照样删，只是不给撤销。固定列表、刷新树与索引留给调用方。
 *
 * 主题即文件夹布局：删 = 删整个主题文件夹。文件夹里的原文**先挪到 `待整理/`**（连同旁边的摘录页，经 relocate），
 * 书留在库里——书的删除撤销不了（数据库级联删掉十几张表），而删主题必须能撤销；撤销只把页面建回来，原文留在待整理里。
 * 其他主题还在引用的原文不进待整理，直接交给引用它的主题（见 bookRefs.handOverStoredBooks）。
 */

import { markUserEdit } from '@/services/wiki/pageAttribution';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { pageTitleOfRel } from '@/services/wiki/wikiLayout';
import { handOverStoredBooks } from '@/services/sources/bookRefs';
import { numberedName } from '@/services/sources/sourceFiles';
import { relocate, relocateRemoved } from '@/services/wiki/relocate';
import { INBOX_DIR, isFolderTopicRel, LEGACY_DIRS } from '@/services/wiki/wikiLayout';
import { commitWiki, createFile, deleteFile, ensureDir, readFile, removeDir } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';
import { exclusiveTopicOutputs } from './topicStats';
import { dropTopicIntros, restoreTopicIntros, type RemovedIntro } from './topicIntro';

export interface TopicFileBackup {
  rel: string;
  text: string;
}

/** 新布局主题文件夹里的全部页面（主题本身在最前），删除前读下来给撤销用 */
export function folderTopicPageRels(index: WikiIndex, topicRel: string): string[] {
  const dir = topicRel.split('/')[0];
  const inside = [...index.byRel.keys()].filter(rel => rel !== topicRel && rel.startsWith(`${dir}/`)).sort();
  return [topicRel, ...inside];
}

/** `待整理/` 里一个不撞名的位置：`名字.ext`，撞了试 `名字 2.ext` */
function inboxSlot(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 1; ; n++) {
    const rel = `${INBOX_DIR}/${numberedName(base, ext, n)}`;
    if (!taken.has(rel.toLowerCase())) {
      taken.add(rel.toLowerCase());
      return rel;
    }
  }
}

/**
 * 新布局删一个主题文件夹：里面的原文（书的 rel_path 落在里面的）挪到 `待整理/`，然后整个文件夹删掉、
 * 按 rel 记的状态摘掉（relocateRemoved），提交一次 git。不碰「主题介绍.md」（调用方处理）。
 */
export async function removeFolderTopic(root: string, index: WikiIndex, topicRel: string): Promise<void> {
  const dir = topicRel.split('/')[0];
  const taken = new Set([
    ...useWikiStore.getState().tree.map(entry => entry.relPath.toLowerCase()),
    ...[...(index.bookLocations?.values() ?? [])].map(rel => rel.toLowerCase()),
  ]);
  const handedOver = await handOverStoredBooks(root, index, dir);
  const moves = [...(index.bookLocations?.values() ?? [])]
    .filter(rel => rel.startsWith(`${dir}/`) && !handedOver.has(rel))
    .sort()
    .map(rel => ({ from: rel, to: inboxSlot(rel.split('/').pop()!, taken) }));
  if (moves.length > 0) {
    await ensureDir(root, INBOX_DIR);
    // i18n-exception: git 提交信息是数据
    await relocate(root, moves, { index, commit: false, message: `wiki: 删除主题 ${dir} 前移出原文` });
  }
  await removeDir(root, dir, { recursive: true });
  await relocateRemoved(root, [dir]);
  // i18n-exception: git 提交信息是数据
  await commitWiki(root, undefined, `wiki: 删除主题 ${dir}`).catch(() => {});
}

/** 撤销时把一页建回去：新布局的页可能在子文件夹里，先补父目录 */
export async function restorePageBackup(root: string, rel: string, text: string): Promise<void> {
  const at = rel.lastIndexOf('/');
  // 老布局的页落在骨架目录里（一直在），不必补
  if (at > 0 && !LEGACY_DIRS.includes(rel.split('/')[0])) await ensureDir(root, rel.slice(0, at));
  await createFile(root, rel, text);
  await markUserEdit(root, rel, text).catch(() => { /* 归属记不上不影响恢复 */ });
}

/** 删掉主题与归属它的总结 / 概念 / 实体；backups 是可用于撤销的原文，读不全时为 null（不给撤销） */
export async function deleteTopicFiles(
  root: string,
  index: WikiIndex,
  topicRel: string,
): Promise<{ backups: TopicFileBackup[] | null; intros: RemovedIntro[] }> {
  const folder = isFolderTopicRel(topicRel);
  const rels = folder ? folderTopicPageRels(index, topicRel) : [topicRel, ...exclusiveTopicOutputs(index, topicRel).map(output => output.rel)];
  let backups: TopicFileBackup[] | null = [];
  try {
    for (const rel of rels) backups.push({ rel, text: await readFile(root, rel) });
  } catch {
    backups = null;
  }
  if (folder) await removeFolderTopic(root, index, topicRel);
  else for (const rel of rels) await deleteFile(root, rel);
  const title = pageTitleOfRel(topicRel);
  const intros = await dropTopicIntros(root, [title]).catch(e => {
    console.warn('[deleteTopic] failed to remove topic intro line, skipped:', title, e);
    return [];
  });
  return { backups, intros };
}

/** 撤销删除：把原文逐个建回去并记人工编辑，主题介绍里的那一行插回原位 */
export async function restoreTopicFiles(root: string, backups: TopicFileBackup[], intros: RemovedIntro[] = []): Promise<void> {
  for (const { rel, text } of backups) await restorePageBackup(root, rel, text);
  await restoreTopicIntros(root, intros).catch(() => { /* 简介插不回不影响恢复主题 */ });
}
