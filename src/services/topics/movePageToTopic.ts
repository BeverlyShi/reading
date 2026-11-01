/**
 * movePageToTopic — 把一篇总结 / 概念 / 实体换到另一个主题（主题即文件夹 · 批 2）。
 *
 * 老布局：归属是页头 `topic`，定点改那一行（setPageTopic），文件不动。
 * 新布局：归属由所在文件夹决定，换主题 = 经 relocate 把文件挪进目标主题文件夹（概念 / 实体进 `概念与实体/`），
 * 按 rel 记的状态与写死路径的引用一并改；目标已有同名文件就依次试「名字 2」。返回页面现在的 rel。
 */

import { setPageTopic } from '@/services/wiki/frontmatter';
import { relocate } from '@/services/wiki/relocate';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { fileBaseOfRel, INBOX_DIR, isFolderTopicRel, KNOWLEDGE_SUBDIR, TOPIC_FILE } from '@/services/wiki/wikiLayout';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';

/** 新布局下这一页挪进主题 targetTitle（空串 = 待整理）后的目标 rel：避开 taken（不分大小写）与主题文件名 */
export function topicPageTargetRel(
  type: string,
  rel: string,
  targetTitle: string,
  taken: Iterable<string>,
): string {
  const knowledge = type === 'concept' || type === 'entity';
  const top = targetTitle.trim() || INBOX_DIR;
  const dir = knowledge ? `${top}/${KNOWLEDGE_SUBDIR}` : top;
  const used = new Set([...taken].map(item => item.toLowerCase()));
  const base = fileBaseOfRel(rel);
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    const next = `${dir}/${name}.md`;
    if (!knowledge && `${name}.md` === TOPIC_FILE) continue;
    if (next === rel || !used.has(next.toLowerCase())) return next;
  }
}

export async function movePageToTopic(root: string, index: WikiIndex, rel: string, targetTitle: string): Promise<string> {
  const page = index.byRel.get(rel);
  if (!isWikiLayoutV2(root) || isFolderTopicRel(rel) || !page) {
    const before = await readFile(root, rel);
    await writeFile(root, rel, setPageTopic(before, targetTitle));
    return rel;
  }
  const taken = [...index.byRel.keys(), ...useWikiStore.getState().tree.map(entry => entry.relPath)];
  const to = topicPageTargetRel(page.type, rel, targetTitle, taken);
  if (to === rel) return rel;
  // i18n-exception: git 提交信息是数据
  await relocate(root, [{ from: rel, to }], { index, message: `wiki: 换主题 ${rel} → ${to}` });
  return to;
}
