/**
 * useRelationsMigration — 页头去掉「页面关系」（需求四）的 App 级挂载点，App 里挂一次。
 *
 * 迁移口径见 services/topics/migratePageRelations。时机与收尾照 useKnowledgeTopicMigration：
 *   · wiki 根就绪、这个根的索引建好（不在重建），且前两个迁移（内容总结、概念 / 实体归主题）都没有待迁的页，
 *     有页头还带 relations 的页就迁——每次打开 app 都扫一遍，之后外部又写出老页头的，树 / 索引一刷新同样触发。
 *   · 同一时刻只跑一轮；跑的期间又被触发，跑完再扫一遍。
 *   · 打开中的页面：动一页前作废它欠着的保存，改写完恢复并通知编辑器重读。
 *   · 逐页落盘不提交，一轮跑完统一提交一次（一条记录，出问题能整批回退）。
 *   · 这是后台整理，成功不提示；失败的页 toast.error、本次会话不再重试，下次打开 app 再迁。
 */

import { useEffect } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { discardWikiWrites, resumeWikiWrites } from '@/components/wiki/useWikiAutoSave';
import { pendingKnowledgeRels } from '@/services/topics/migrateKnowledgeTopics';
import { migratePageRelations, pendingRelationRels } from '@/services/topics/migratePageRelations';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { commitWiki, type WikiEntry } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { pendingSourceRels } from './useSourcePageMigration';

/** 迁移那一次提交的说明：写进用户 wiki 的 git 历史 */
const COMMIT_MESSAGE = 'wiki: 页头去掉页面关系（迁移）'; // i18n-exception: git 提交信息是数据不是界面

let running = false;
let again = false;
/** 本次会话迁失败过的（root + rel）：不再重试，下次打开 app 再迁 */
const failed = new Set<string>();

const failKey = (root: string, rel: string) => `${root}\0${rel}`;

function pendingRels(root: string, index: WikiIndex, tree: WikiEntry[]): string[] {
  // 前两个迁移还有活就先等它们：它们也改页头，别两边同时写一页
  if (pendingSourceRels(root, tree).length > 0) return [];
  if (pendingKnowledgeRels(root, index).length > 0) return [];
  return pendingRelationRels(index).filter(rel => !failed.has(failKey(root, rel)));
}

/** 跑一轮（已在跑就记一笔，跑完再扫） */
export async function runRelationsMigration(): Promise<void> {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      const { root, tree } = useWikiStore.getState();
      const { index, indexedRoot, loading } = useWikiIndexStore.getState();
      if (!root || indexedRoot !== root || loading) break;
      if (pendingRels(root, index, tree).length === 0) break;

      const result = await migratePageRelations(root, {
        index,
        skip: { has: rel => failed.has(failKey(root, rel)) },
      }, {
        holdWrites: rel => discardWikiWrites(root, rel),
        releaseWrites: (rel, rewritten) => {
          resumeWikiWrites(root, rel);
          if (rewritten) useWikiStore.getState().noteExternalWrite(rel);
        },
      });
      for (const { rel, error } of result.failures) {
        failed.add(failKey(root, rel));
        console.warn('[relationsMigration] failed to migrate page, skipped:', rel, error);
      }
      if (result.changed.length > 0) {
        await commitWiki(root, undefined, COMMIT_MESSAGE).catch(e => console.warn('[relationsMigration] commit failed:', e));
        if (useWikiStore.getState().root === root) {
          await useWikiStore.getState().refreshTree();
          await useWikiIndexStore.getState().refresh();
        }
      }
      if (result.failures.length > 0) toast.error(i18n.t('topics:relationsMigration.failed'));
    } while (again);
  } finally {
    running = false;
  }
}

export function useRelationsMigration() {
  const root = useWikiStore(s => s.root);
  const tree = useWikiStore(s => s.tree);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);

  useEffect(() => {
    if (!root || indexedRoot !== root || loading) return;
    if (pendingRels(root, index, tree).length === 0) return;
    void runRelationsMigration();
  }, [root, tree, index, indexedRoot, loading]);
}
