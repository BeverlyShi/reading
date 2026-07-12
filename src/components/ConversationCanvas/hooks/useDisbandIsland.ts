/**
 * useDisbandIsland — 解散簇 hook（BEV-335 S3）
 *
 * 行为：岛头按钮 → 解散（拆容器不删内容）→ 顶层簇各成新岛，原岛删除。
 * 新岛落位由 packIslands 负责（在 useIslandLayout handleRegroup）。
 * 撤销恢复：重建原岛，簇 island_id 复原。
 */

import { useCallback } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import { disbandIsland } from '@/services/canvasDeleteService';

export function useDisbandIsland() {
  const clusters = useCanvasStore(s => s.clusters);
  const islands = useCanvasStore(s => s.islands);
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const handleDisbandIsland = useCallback(
    async (islandId: string) => {
      if (!scope) return;

      try {
        // 1. 捕获原岛信息（用于撤销恢复和 toast）
        const origIsland = islands.find(i => i.id === islandId);
        if (!origIsland) {
          toast.error('簇不存在');
          return;
        }

        // 2. 执行解散（顶层簇各成新岛）
        const newIslandIds = await disbandIsland(scope, islandId, clusters);

        // 3. 重新加载画布（确保内存同步）
        await useCanvasStore.getState().loadScope(scope);

        // 4. 撤销栈
        const entry = createUndoEntry(
          `解散簇「${origIsland.title}」`,
          // undo: 重新加载（从 DB 恢复被分解的原岛 + 簇归属）
          async () => {
            await useCanvasStore.getState().loadScope(scope);
          },
          // redo: 再解散一次
          async () => {
            const updated = useCanvasStore.getState().clusters;
            await disbandIsland(scope, islandId, updated);
            await useCanvasStore.getState().loadScope(scope);
          },
        );

        pushUndo(entry);

        // 5. 通知用户
        const count = newIslandIds.length;
        toast.success(
          `已解散簇「${origIsland.title}」，${count} 个节点保留为独立小簇`,
        );
      } catch (err) {
        console.error('[canvas] 解散簇失败:', err);
        toast.error(err instanceof Error ? err.message : '解散失败，请重试');
      }
    },
    [clusters, islands, scope, pushUndo],
  );

  return { handleDisbandIsland };
}
