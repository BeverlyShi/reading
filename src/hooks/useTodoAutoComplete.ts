/**
 * useTodoAutoComplete — 待办的 App 级挂载点（工作台首页 · 批 2），App 里挂一次。
 *
 * 管三件事：
 *   · 待办跟着 wiki 根加载（根变了重载，没根是不可用态）；窗口重新聚焦时重读一次（2 秒内不重复），
 *     外部编辑器刚改完的待办切回来就能看见。
 *   · 订阅全库索引，主题从非「已回答」跳到「已回答」（阶段完成）时，把关联它的未完成待办勾上、记 #随主题，
 *     弹可撤销的 toast。跳变判定见 services/todos/autoComplete。
 *   · 改状态的入口（主题首页卡片菜单写盘后全量刷新索引、主题页头改状态后自动保存再单页增量刷新）
 *     最终都落到索引上，这里统一接，不在各入口挂钩子。
 */

import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { truncateTitle } from '@/components/topics/topicVisuals';
import { detectStageDone, type StatusBaseline } from '@/services/todos/autoComplete';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { useTodoStore } from '@/stores/todoStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import i18n from '@/i18n';

async function completeFor(root: string, page: WikiPage) {
  const store = useTodoStore.getState();
  if (store.root !== root) return;
  try {
    const snapshot = await store.completeByTopic(page.rel);
    if (!snapshot) return;
    toast(i18n.t('workbench:todo.autoCompleted', { title: truncateTitle(page.title, 14) }), {
      action: {
        label: i18n.t('workbench:todo.undo'),
        onClick: () => {
          void useTodoStore.getState().restore(snapshot)
            .then(ok => { if (!ok) toast.error(i18n.t('workbench:todo.undoConflict')); })
            .catch(e => toast.error(e instanceof Error ? e.message : i18n.t('workbench:todo.undoFailed')));
        },
      },
    });
  } catch (e) {
    console.warn('[todos] failed to auto-complete to-dos for topic:', page.rel, e);
  }
}

export function useTodoAutoComplete() {
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const baseline = useRef<StatusBaseline | null>(null);
  const lastFocusAt = useRef(0);

  useEffect(() => { useTodoStore.getState().setRoot(root); }, [root]);

  useEffect(() => {
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusAt.current < 2000) return;
      lastFocusAt.current = now;
      void useTodoStore.getState().reload();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    // 索引还没建好 / 换根途中：基线作废，等新索引上来重新记
    if (!indexedRoot) { baseline.current = null; return; }
    const { baseline: next, jumped } = detectStageDone(baseline.current, indexedRoot, index);
    baseline.current = next;
    for (const page of jumped) void completeFor(indexedRoot, page);
  }, [index, indexedRoot]);
}
