/**
 * 按实体订阅变更：只关心某几种实体的客户端（订阅页、速递页）用它，不必自己拆批次、认 resync。
 */
import type { ApiClient, Change, ChangeEntity, ChangeMessage, ResyncScope } from '@reading/core/api';

/** 哪些 resync 范围会牵动这种实体 */
const RESYNC_SCOPES: Partial<Record<ChangeEntity, ResyncScope[]>> = {
  feed: ['all', 'feeds'],
  feedFolder: ['all', 'feeds'],
  feedItems: ['all', 'feeds'],
  // 速递是 wiki 根下的文件：换根、文件监听丢事件都要重读
  digest: ['all', 'wiki', 'feeds'],
};

/**
 * 一个批次里属于 entities 的变更交给 handler（同一批只调一次）；
 * 相关范围的 resync 以 null 调用 = 「整体重读」。第二个参数是整条消息（要看发起方 origin 的用）。返回取消订阅。
 */
export function onEntityChanges(
  api: ApiClient,
  entities: readonly ChangeEntity[],
  handler: (changes: Change[] | null, msg: ChangeMessage) => void,
): () => void {
  const wanted = new Set<string>(entities);
  const scopes = new Set(entities.flatMap(e => RESYNC_SCOPES[e] ?? ['all']));
  return api.onChange(msg => {
    if (msg.type === 'resync') {
      if (scopes.has(msg.scope)) handler(null, msg);
      return;
    }
    const hits = msg.changes.filter(c => wanted.has(c.entity));
    if (hits.length) handler(hits, msg);
  });
}
