/**
 * 过渡期桥：还没改成订阅变更的老消费者，在这里从变更批次转过去。各自的任务改完就删对应那条。
 *
 * - 速递写了 → wikiStore.noteExternalWrite(digests/<date>.md)：正开着这个文件的 wiki 编辑器据此重读
 *   （任务 7/9 的编辑器改订阅 page 变更后去掉）。
 */
import { digestRel } from '@reading/core/tools';
import type { ApiClient } from '@reading/core/api';
import { onEntityChanges } from './onChanges';

export function installLegacyBridges(api: ApiClient): void {
  onEntityChanges(api, ['digest'], changes => {
    if (!changes) return;
    void import('@/stores/wikiStore').then(({ useWikiStore }) => {
      for (const change of changes) {
        if (change.entity === 'digest' && change.op === 'upsert') useWikiStore.getState().noteExternalWrite(digestRel(change.key));
      }
    });
  });
}
