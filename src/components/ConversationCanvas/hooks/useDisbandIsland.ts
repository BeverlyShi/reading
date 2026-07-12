/**
 * useDisbandIsland — 解散簇 hook（BEV-335 S3）
 *
 * 行为：岛头按钮 → 解散（拆容器不删内容）→ 顶层簇各成新岛，原岛删除。
 * 撤销恢复：硬删前捕获原岛/簇 islandId，undo 重建原岛 + 复原归属。
 */

import { useCallback } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import { disbandIsland, undoDisbandIsland } from '@/services/canvasDeleteService';

export function useDisbandIsland() {
  const clusters = useCanvasStore(s => s.clusters);
  const islands = useCanvasStore(s => s.islands);
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const handleDisbandIsland = useCallback(
    async (islandId: string) => {
      if (!scope) return;

      try {
        const origIsland = islands.find(i => i.id === islandId);
        if (!origIsland) {
          toast.error('簇不存在');
          return;
        }

        // 执行解散（顶层簇各成新岛 + 删原岛 + 捕获备份用于撤销）
        const { newIslands, origSnapshot, clusterIslandIdBackup } = await disbandIsland(
          scope,
          islandId,
          origIsland,
          clusters,
        );

        // 重新加载画布
        await useCanvasStore.getState().loadScope(scope);

        // 撤销栈：undo 恢复原岛 + 复原簇归属，redo 再解散一次
        const entry = createUndoEntry(
          `解散簇「${origIsland.title}」`,
          async () => {
            await undoDisbandIsland(origSnapshot, clusterIslandIdBackup);
            await useCanvasStore.getState().loadScope(scope);
          },
          async () => {
            const updated = useCanvasStore.getState();
            await disbandIsland(scope, islandId, origIsland, updated.clusters);
            await useCanvasStore.getState().loadScope(scope);
          },
        );

        pushUndo(entry);

        // 通知用户
        toast.success(
          `已解散簇「${origIsland.title}」，${newIslands.length} 个节点保留为独立小簇`,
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
