/**
 * useSourcePageMigration — 内容总结迁成总结的 App 级挂载点（内容总结退役 · 批 ②A），App 里挂一次。
 *
 * 迁移口径见 services/topics/migrateSourcePages。这里管时机与收尾：
 *   · wiki 根就绪、这个根的索引建好（不在重建）之后，文件树里有 `sources/*.md` 就迁——每次打开 app 都扫一遍；
 *     app 开着时外部 AI 经 MCP 又写出新的内容总结，文件树一刷新（MCP 写盘、窗口聚焦都会刷）同样触发。
 *   · 同一时刻只跑一轮；跑的期间又被触发，跑完（树与索引刷新过）再扫一遍。
 *   · 打开中的页面：动一页前作废它欠着的保存，改写完恢复并通知编辑器重读（手上有没落盘的改动就挂撞写提示条，
 *     同 Claude 写盘的处理）；开着的标签与导航栈经 wikiStore 的 lastRelMoves 把旧 rel 换成新 rel。
 *   · 有迁移发生 toast 一次（不写数量）；失败的页 toast.error、旧文件留着，本次会话不再重试
 *     （免得每次刷新索引都报一遍），下次打开 app 再迁。
 */

import { useEffect } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { discardWikiWrites, resumeWikiWrites } from '@/components/wiki/useWikiAutoSave';
import { migrateSourcePages } from '@/services/topics/migrateSourcePages';
import { isLegacySourceRel } from '@/services/wiki/wikiIndex';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import type { WikiEntry } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

let running = false;
let again = false;
/** 本次会话迁失败过的（root + rel）：不再重试，下次打开 app 再迁 */
const failed = new Set<string>();

const failKey = (root: string, rel: string) => `${root}\0${rel}`;

/** 文件树里待迁的内容总结（以盘为准：索引可能还没跟上新写的，也可能还留着刚删掉的） */
export function pendingSourceRels(root: string, tree: WikiEntry[]): string[] {
  return tree
    .filter(entry => !entry.isDir && isLegacySourceRel(entry.relPath) && !failed.has(failKey(root, entry.relPath)))
    .map(entry => entry.relPath)
    .sort((a, b) => a.localeCompare(b));
}

/** 跑一轮（已在跑就记一笔，跑完再扫） */
export async function runSourceMigration(): Promise<void> {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      const { root, tree } = useWikiStore.getState();
      const { index, indexedRoot, loading } = useWikiIndexStore.getState();
      // 索引没建好就先不动：主题归属与反链都靠它（迁移再把旧页并进去），建好那一下 effect 会再叫一次
      if (!root || indexedRoot !== root || loading) break;
      const sourceRels = pendingSourceRels(root, tree);
      if (sourceRels.length === 0) break;

      // 主题即文件夹：迁成书所在主题文件夹里的总结（书没落盘就进待整理）
      const result = await migrateSourcePages(root, { index, tree, sourceRels, folderLayout: isWikiLayoutV2(root) }, {
        holdWrites: rel => discardWikiWrites(root, rel),
        releaseWrites: (rel, rewritten) => {
          resumeWikiWrites(root, rel);
          if (rewritten) useWikiStore.getState().noteExternalWrite(rel);
        },
      });
      for (const { rel, error } of result.failures) {
        failed.add(failKey(root, rel));
        console.warn('[sourceMigration] failed to convert legacy content summary, old file kept:', rel, error);
      }
      if (useWikiStore.getState().root === root) {
        useWikiStore.getState().noteRelMoves(root, result.moves);
        await useWikiStore.getState().refreshTree();
        await useWikiIndexStore.getState().refresh();
      }
      if (result.moves.length > 0) toast(i18n.t('reader:migration.done'));
      if (result.failures.length > 0) toast.error(i18n.t('reader:migration.failed'));
    } while (again);
  } finally {
    running = false;
  }
}

export function useSourcePageMigration() {
  const root = useWikiStore(s => s.root);
  const tree = useWikiStore(s => s.tree);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);

  useEffect(() => {
    if (!root || indexedRoot !== root || loading) return;
    if (pendingSourceRels(root, tree).length === 0) return;
    void runSourceMigration();
  }, [root, tree, indexedRoot, loading]);
}
