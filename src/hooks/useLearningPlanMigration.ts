/**
 * useLearningPlanMigration — 学习计划装进计划文件夹的 App 级挂载点，App 里挂一次。
 *
 * 迁移口径见 services/topics/migrateLearningPlans。这里管时机：
 *   · wiki 根就绪、这个根的索引建好（不在重建），扫一遍各主题有没有老结构的 `.data/plan.json`，有就逐个主题迁；
 *     启动时扫一次，之后文件树一刷新再扫（助手又按老结构写出来的也会迁）。
 *   · 同一时刻只跑一轮；跑的期间又被触发，跑完再扫一遍。
 *   · 顺带对回登记表：登记的计划文件夹改了名、挪了地方的，改成现在的位置。
 *   · 后台整理，成功不提示；迁失败的主题只记日志、本次会话不再重试（页面照旧读老数据），下次打开 app 再迁。
 */

import { useEffect } from 'react';
import { LEGACY_PLAN_DATA, PLAN_REGISTRY_DATA, topicDataRel } from '@reading/core/wikiModuleSpec';
import { migrateLegacyPlan, reconcilePlanFolders } from '@/services/topics/migrateLearningPlans';
import { statPaths, type WikiEntry } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

let running = false;
let again = false;
/** 本次会话迁失败过的（root + 主题）：不再重试 */
const failed = new Set<string>();

const failKey = (root: string, topic: string) => `${root}\0${topic}`;

/** 主题目录：根下一级、不是隐藏的文件夹（topicDataRel 认得的才算） */
function topicsOf(tree: readonly WikiEntry[]): string[] {
  return tree.filter(entry => entry.isDir && !entry.relPath.includes('/') && topicDataRel(entry.relPath, PLAN_REGISTRY_DATA)).map(entry => entry.relPath);
}

/** 跑一轮（已在跑就记一笔，跑完再扫） */
export async function runLearningPlanMigration(): Promise<void> {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      const { root, tree } = useWikiStore.getState();
      const { indexedRoot, loading } = useWikiIndexStore.getState();
      if (!root || !tree || indexedRoot !== root || loading) break;
      const topics = topicsOf(tree);
      if (topics.length === 0) break;
      const rels = topics.flatMap(topic => [topicDataRel(topic, LEGACY_PLAN_DATA)!, topicDataRel(topic, PLAN_REGISTRY_DATA)!]);
      const stats = await statPaths(root, rels);
      const has = (i: number) => stats[i]?.kind === 'file';

      for (const [i, topic] of topics.entries()) {
        if (!has(i * 2) || failed.has(failKey(root, topic))) continue;
        if (useWikiStore.getState().root !== root) return;
        try {
          await migrateLegacyPlan(root, topic, { tree: useWikiStore.getState().tree ?? [], index: useWikiIndexStore.getState().index });
        } catch (e) {
          failed.add(failKey(root, topic));
          console.warn('[planMigration] failed to migrate topic, skipped this session:', topic, e);
        }
      }
      for (const [i, topic] of topics.entries()) {
        if (!has(i * 2 + 1) && !has(i * 2)) continue;
        if (useWikiStore.getState().root !== root) return;
        await reconcilePlanFolders(root, topic, useWikiStore.getState().tree ?? [])
          .catch(e => console.warn('[planMigration] failed to reconcile plan folders:', topic, e));
      }
    } while (again);
  } finally {
    running = false;
  }
}

export function useLearningPlanMigration() {
  const root = useWikiStore(s => s.root);
  const tree = useWikiStore(s => s.tree);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);

  useEffect(() => {
    if (!root || indexedRoot !== root || loading) return;
    void runLearningPlanMigration();
  }, [root, tree, indexedRoot, loading]);
}
