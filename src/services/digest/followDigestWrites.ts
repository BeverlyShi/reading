/**
 * 速递文件被写了（服务的 digests.write：助手写速递、定时任务）→ 正开着这个文件的 wiki 编辑器重读。
 *
 * 速递是 wiki 根下不进索引的普通文件（digests/YYYY-MM-DD.md），没有 page 变更可订；服务自己写盘又会被它的
 * 文件监听当自写滤掉，不走外部改动那条路。所以认 digest 变更，转成 wikiStore.noteExternalWrite。
 * （原来在 api/legacyBridges.ts 里当过渡桥，架构 v2 任务 B2 删桥时挪到这里。）
 */
import { digestRel } from '@reading/core/tools';
import type { ApiClient } from '@reading/core/api';
import { onEntityChanges } from '@/services/api/onChanges';

export function followDigestWrites(api: ApiClient): void {
  onEntityChanges(api, ['digest'], changes => {
    if (!changes) return;
    void import('@/stores/wikiStore').then(({ useWikiStore }) => {
      for (const change of changes) {
        if (change.entity === 'digest' && change.op === 'upsert') useWikiStore.getState().noteExternalWrite(digestRel(change.key));
      }
    });
  });
}
