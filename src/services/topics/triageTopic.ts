/**
 * triageTopic — 固定主题「待整理」：没有主题的资料都收在这里，app 里不存在「未归类」的资料。
 *
 * 它是一个普通的主题文件（questions/待整理.md），首页、地图、资料表都和别的主题一样；只是不能删、不能改名，
 * 主题列表里排在最前。名字是落盘身份，不跟界面语言变（换语言不会另起一个）。
 *
 * 各条「资料没了主题」的路径（主题外导入、订阅收进来、浏览器插件、移出主题、删主题、MCP / 助手）不各自处理，
 * 统一由 reconcileTriage 兜底：书库与索引就绪后，把不在任何主题里的资料放进「待整理」；
 * 同时在「待整理」又在别的主题里的（比如导入后才挂到当前主题、索引一时没跟上）从「待整理」摘掉，单一归属自愈。
 * 「待整理」文件不在（新用户、被外部删了）且有要收的资料时现建一个。
 */

import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { createTopicFile, topicRelOf } from './createTopic';
import { setBooksTopics } from './setBooksTopics';

// i18n-exception: 落盘的主题文件名，是数据身份不是界面文案
export const TRIAGE_TOPIC_TITLE = '待整理';
export const TRIAGE_TOPIC_REL = topicRelOf(TRIAGE_TOPIC_TITLE);

export function isTriageTopic(rel: string | null | undefined): boolean {
  return rel === TRIAGE_TOPIC_REL;
}

/** 这次要放进 / 摘出「待整理」的资料 */
export function triagePlan(index: WikiIndex, bookIds: readonly string[]): { add: string[]; remove: string[] } {
  const owned = buildBookTopicIndex(index);
  const add: string[] = [];
  const remove: string[] = [];
  for (const id of bookIds) {
    const rels = owned.get(id) ?? [];
    if (rels.length === 0) add.push(id);
    else if (rels.length > 1 && rels.includes(TRIAGE_TOPIC_REL)) remove.push(id);
  }
  return { add, remove };
}

let running: Promise<void> | null = null;

/** 按当前索引对一次账；同一时间只跑一次，跑着时再来的直接跳过（下一次书库 / 索引变化会再触发） */
export function reconcileTriage(root: string, bookIds: readonly string[]): Promise<void> {
  if (running) return running;
  running = (async () => {
    const { index } = useWikiIndexStore.getState();
    const { add, remove } = triagePlan(index, bookIds);
    if (add.length > 0) {
      if (!index.byRel.has(TRIAGE_TOPIC_REL)) {
        await createTopicFile(root, TRIAGE_TOPIC_TITLE, '未解答', [], { seed: true }).catch(error => {
          // 文件已在（索引还没刷到）就照常往里放
          console.warn('[triage] create topic skipped:', error);
        });
      }
      await setBooksTopics(root, add, [TRIAGE_TOPIC_REL], []);
    }
    if (remove.length > 0) await setBooksTopics(root, remove, [], [TRIAGE_TOPIC_REL]);
  })().catch(error => {
    console.warn('[triage] reconcile failed:', error);
  }).finally(() => {
    running = null;
  });
  return running;
}
