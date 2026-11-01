/**
 * deleteTopic — 在主题工作区里删除主题（口径同首页卡片菜单）。
 *
 * 删主题文件 + 归属它的总结、概念、实体（exclusiveTopicOutputs），再删掉「主题介绍.md」里它那一行。
 * 删之前把原文读下来，读全了才给撤销；读不全照样删，只是不给撤销。固定列表、刷新树与索引留给调用方。
 */

import { markUserEdit } from '@/services/wiki/pageAttribution';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { pageTitleOfRel } from '@/services/wiki/wikiLayout';
import { createFile, deleteFile, readFile } from '@/services/wiki/wikiService';
import { exclusiveTopicOutputs } from './topicStats';
import { dropTopicIntros, restoreTopicIntros, type RemovedIntro } from './topicIntro';

export interface TopicFileBackup {
  rel: string;
  text: string;
}

/** 删掉主题与归属它的总结 / 概念 / 实体；backups 是可用于撤销的原文，读不全时为 null（不给撤销） */
export async function deleteTopicFiles(
  root: string,
  index: WikiIndex,
  topicRel: string,
): Promise<{ backups: TopicFileBackup[] | null; intros: RemovedIntro[] }> {
  const rels = [topicRel, ...exclusiveTopicOutputs(index, topicRel).map(output => output.rel)];
  let backups: TopicFileBackup[] | null = [];
  try {
    for (const rel of rels) backups.push({ rel, text: await readFile(root, rel) });
  } catch {
    backups = null;
  }
  for (const rel of rels) await deleteFile(root, rel);
  const title = pageTitleOfRel(topicRel);
  const intros = await dropTopicIntros(root, [title]).catch(e => {
    console.warn('[deleteTopic] failed to remove topic intro line, skipped:', title, e);
    return [];
  });
  return { backups, intros };
}

/** 撤销删除：把原文逐个建回去并记人工编辑，主题介绍里的那一行插回原位 */
export async function restoreTopicFiles(root: string, backups: TopicFileBackup[], intros: RemovedIntro[] = []): Promise<void> {
  for (const { rel, text } of backups) {
    await createFile(root, rel, text);
    await markUserEdit(root, rel, text).catch(() => { /* 归属记不上不影响恢复 */ });
  }
  await restoreTopicIntros(root, intros).catch(() => { /* 简介插不回不影响恢复主题 */ });
}
