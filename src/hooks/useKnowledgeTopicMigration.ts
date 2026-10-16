/**
 * useKnowledgeTopicMigration — 概念 / 实体改成属于主题的 App 级挂载点，App 里挂一次。
 *
 * 迁移口径见 services/topics/migrateKnowledgeTopics。这里管时机与收尾（照 useSourcePageMigration）：
 *   · wiki 根就绪、这个根的索引建好（不在重建）、且没有待迁的内容总结（那一轮会改写链到旧页的概念 / 实体，
 *     等它迁完、树与索引刷新过再来）之后，有待迁的页就迁——每次打开 app 都扫一遍；app 开着时 MCP 又按旧口径
 *     写出 book_ids，文件树 / 索引一刷新同样触发。
 *   · 同一时刻只跑一轮；跑的期间又被触发，跑完再扫一遍。
 *   · 打开中的页面：动一页前作废它欠着的保存，改写完恢复并通知编辑器重读。
 *   · 主题归属变了 toast 一次（只把 book_ids 改成书引用行的不提示：那是 MCP 写页时的后台整理）；
 *     失败的页 toast.error、本次会话不再重试，下次打开 app 再迁。
 */

import { useEffect } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { discardWikiWrites, resumeWikiWrites } from '@/components/wiki/useWikiAutoSave';
import { migrateKnowledgeTopics, pendingKnowledgeRels } from '@/services/topics/migrateKnowledgeTopics';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { pendingSourceRels } from './useSourcePageMigration';

let running = false;
let again = false;
/** 本次会话迁失败过的（root + rel）：不再重试，下次打开 app 再迁 */
const failed = new Set<string>();

const failKey = (root: string, rel: string) => `${root}\0${rel}`;

function pendingRels(root: string, index: WikiIndex, tree: WikiEntry[]): string[] {
  if (pendingSourceRels(root, tree).length > 0) return [];
  return pendingKnowledgeRels(root, index).filter(rel => !failed.has(failKey(root, rel)));
}

/** 跑一轮（已在跑就记一笔，跑完再扫） */
export async function runKnowledgeTopicMigration(): Promise<void> {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      const { root, tree } = useWikiStore.getState();
      const { index, indexedRoot, loading } = useWikiIndexStore.getState();
      if (!root || indexedRoot !== root || loading) break;
      if (pendingRels(root, index, tree).length === 0) break;

      const result = await migrateKnowledgeTopics(root, {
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
        console.warn('[knowledgeTopicMigration] failed to migrate concept/entity page, skipped:', rel, error);
      }
      if (result.changed.length > 0 && useWikiStore.getState().root === root) {
        await useWikiStore.getState().refreshTree();
        await useWikiIndexStore.getState().refresh();
      }
      if (result.topicsChanged.length > 0) toast(i18n.t('topics:knowledgeMigration.done'));
      if (result.failures.length > 0) toast.error(i18n.t('topics:knowledgeMigration.failed'));
    } while (again);
  } finally {
    running = false;
  }
}

export function useKnowledgeTopicMigration() {
  const root = useWikiStore(s => s.root);
  const tree = useWikiStore(s => s.tree);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);

  useEffect(() => {
    if (!root || indexedRoot !== root || loading) return;
    if (pendingRels(root, index, tree).length === 0) return;
    void runKnowledgeTopicMigration();
  }, [root, tree, index, indexedRoot, loading]);
}
