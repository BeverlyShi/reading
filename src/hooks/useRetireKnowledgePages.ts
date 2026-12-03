/**
 * useRetireKnowledgePages — 概念页 / 实体页取消后，存量页去掉退役 type 的 App 级挂载点，App 里挂一次。
 *
 * 口径见 services/topics/retireKnowledgePages。这里管时机与收尾（照 useSourcePageMigration）：
 *   · wiki 根就绪、这个根的索引建好（不在重建）、且没有待迁的内容总结之后，有页头还写着 `type: concept` / `entity`
 *     的页就改——每次打开 app 都扫一遍；外部 agent 又按老规范写出概念页的，文件树 / 索引一刷新同样触发。
 *   · 新布局的根每次会话顺手改一次 wiki 根的 CLAUDE.md，去掉概念 / 实体的规则。
 *   · 同一时刻只跑一轮；跑的期间又被触发，跑完再扫一遍。
 *   · 打开中的页面：动一页前作废它欠着的保存，改写完恢复并通知编辑器重读。
 *   · 这是后台整理，成功不提示（界面上本来就已经按普通页面显示）；失败只记日志、本次会话不再重试，下次打开 app 再改。
 */

import { useEffect } from 'react';
import { discardWikiWrites, resumeWikiWrites } from '@/components/wiki/useWikiAutoSave';
import { pendingRetiredRels, retireKnowledgePages, retireKnowledgeRules } from '@/services/topics/retireKnowledgePages';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import type { WikiEntry } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { pendingSourceRels } from './useSourcePageMigration';

let running = false;
let again = false;
/** 本次会话改失败过的（root + rel）：不再重试，下次打开 app 再改 */
const failed = new Set<string>();
/** 本次会话已经改过 CLAUDE.md 的根 */
const rulesDone = new Set<string>();

const failKey = (root: string, rel: string) => `${root}\0${rel}`;

function pendingRels(root: string, index: WikiIndex, tree: WikiEntry[]): string[] {
  if (pendingSourceRels(root, tree).length > 0) return [];
  return pendingRetiredRels(index).filter(rel => !failed.has(failKey(root, rel)));
}

/** 跑一轮（已在跑就记一笔，跑完再扫） */
export async function runRetireKnowledgePages(): Promise<void> {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      const { root, tree } = useWikiStore.getState();
      const { index, indexedRoot, loading } = useWikiIndexStore.getState();
      if (!root || indexedRoot !== root || loading) break;

      // 老布局的根不动 CLAUDE.md：迁新布局时要拿它和老版规范逐字比对，一字未改的才整份换新
      if (!rulesDone.has(root) && isWikiLayoutV2(root)) {
        rulesDone.add(root);
        await retireKnowledgeRules(root).catch(e => console.warn('[retireKnowledgePages] failed to update CLAUDE.md:', e));
      }
      if (pendingRels(root, index, tree).length === 0) break;

      const result = await retireKnowledgePages(root, {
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
        console.warn('[retireKnowledgePages] failed to retire concept/entity page, skipped:', rel, error);
      }
      if (result.changed.length > 0 && useWikiStore.getState().root === root) {
        await useWikiStore.getState().refreshTree();
        await useWikiIndexStore.getState().refresh();
      }
    } while (again);
  } finally {
    running = false;
  }
}

export function useRetireKnowledgePages() {
  const root = useWikiStore(s => s.root);
  const tree = useWikiStore(s => s.tree);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);

  useEffect(() => {
    if (!root || indexedRoot !== root || loading) return;
    if ((rulesDone.has(root) || !isWikiLayoutV2(root)) && pendingRels(root, index, tree).length === 0) return;
    void runRetireKnowledgePages();
  }, [root, tree, index, indexedRoot, loading]);
}
