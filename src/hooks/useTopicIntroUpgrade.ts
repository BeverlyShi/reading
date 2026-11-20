/**
 * useTopicIntroUpgrade — 「主题介绍.md」补上研究状态的一次性升级，App 里挂一次（口径见 services/topics/topicIntroSync）。
 *
 * wiki 根就绪、这个根的索引建好（不在重建）就跑：每个根一次，完成标记落 settings；本次会话试过的根不再试，
 * 失败只记日志，下次打开 app 再来。静默进行，成功不提示。
 */

import { useEffect } from 'react';
import { upgradeTopicIntro } from '@/services/topics/topicIntroSync';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

const tried = new Set<string>();

export function useTopicIntroUpgrade(): void {
  const root = useWikiStore(s => s.root);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);

  useEffect(() => {
    if (!root || indexedRoot !== root || loading || tried.has(root)) return;
    tried.add(root);
    void upgradeTopicIntro(root, useWikiIndexStore.getState().index)
      .catch(e => console.warn('[topicIntroUpgrade] failed:', e));
  }, [root, indexedRoot, loading]);
}
