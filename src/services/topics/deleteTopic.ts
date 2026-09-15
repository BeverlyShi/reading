/**
 * deleteTopic — 在主题工作区里删除主题（口径同首页卡片菜单）。
 *
 * 删主题文件 + 只链到它的文档（exclusiveTopicOutputs）。删之前把原文读下来，读全了才给撤销；
 * 读不全照样删，只是不给撤销。固定列表、刷新树与索引留给调用方。
 */

import { markUserEdit } from '@/services/wiki/pageAttribution';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { createFile, deleteFile, readFile } from '@/services/wiki/wikiService';
import { exclusiveTopicOutputs } from './topicStats';

export interface TopicFileBackup {
  rel: string;
  text: string;
}

/** 删掉主题与只属于它的文档；返回可用于撤销的原文，读不全时为 null */
export async function deleteTopicFiles(root: string, index: WikiIndex, topicRel: string): Promise<TopicFileBackup[] | null> {
  const rels = [topicRel, ...exclusiveTopicOutputs(index, topicRel).map(output => output.rel)];
  let backups: TopicFileBackup[] | null = [];
  try {
    for (const rel of rels) backups.push({ rel, text: await readFile(root, rel) });
  } catch {
    backups = null;
  }
  for (const rel of rels) await deleteFile(root, rel);
  return backups;
}

/** 撤销删除：把原文逐个建回去并记人工编辑 */
export async function restoreTopicFiles(root: string, backups: TopicFileBackup[]): Promise<void> {
  for (const { rel, text } of backups) {
    await createFile(root, rel, text);
    await markUserEdit(root, rel, text).catch(() => { /* 归属记不上不影响恢复 */ });
  }
}
