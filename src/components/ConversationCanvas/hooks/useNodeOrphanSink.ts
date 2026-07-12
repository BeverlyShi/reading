/**
 * useNodeOrphanSink — 删节点 hook（BEV-335 S2）
 *
 * 行为：点击即删 + toast 撤销，子级沉底到岛顶层待归位，脉冲高亮孤儿。
 *
 * 接入点：从 useDeleteCluster 解耦出来，用于节点（cluster）级删除。
 * 删除后孤儿 cluster 会被短暂高亮，由 CanvasInner 定时清除。
 */

import { useCallback } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import { deleteNodeOrphanSink } from '@/services/canvasDeleteService';

export function useNodeOrphanSink(setVisiblePulseClusterId: (id: string | null) => void) {
  const clusters = useCanvasStore(s => s.clusters);
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const handleDeleteNodeOrphanSink = useCallback(
    async (clusterId: string) => {
      if (!scope) return;

      try {
        // 1. 删前捕获被删 cluster 信息
        const deletedCluster = clusters.find(c => c.id === clusterId);
        if (!deletedCluster) {
          toast.error('节点不存在');
          return;
        }

        // 2. 执行删除（子级沉底）
        const orphanIds = await deleteNodeOrphanSink(clusterId, clusters);

        // 3. 重新加载画布（确保内存同步）
        await useCanvasStore.getState().loadScope(scope);

        // 4. 高亮孤儿（脉冲 1.2s）
        orphanIds.forEach((id, idx) => {
          setTimeout(() => {
            setVisiblePulseClusterId(id);
            setTimeout(() => setVisiblePulseClusterId(null), 1200);
          }, idx * 100); // 逐个错开高亮，避免同时都亮
        });

        // 5. 撤销栈
        const entry = createUndoEntry(
          `删除节点「${deletedCluster.title}」`,
          // undo: 重新加载（从 DB 恢复被删数据）
          async () => {
            await useCanvasStore.getState().loadScope(scope);
          },
          // redo: 再删一次
          async () => {
            const updated = useCanvasStore.getState().clusters;
            await deleteNodeOrphanSink(clusterId, updated);
            await useCanvasStore.getState().loadScope(scope);
          },
        );

        pushUndo(entry);

        // 6. 通知用户
        const msg = orphanIds.length > 0
          ? `已删除节点「${deletedCluster.title}」，${orphanIds.length} 个子级已移到簇底部待归位`
          : `已删除节点「${deletedCluster.title}」`;
        toast.success(msg);
      } catch (err) {
        console.error('[canvas] 删除节点失败:', err);
        toast.error(err instanceof Error ? err.message : '删除失败，请重试');
      }
    },
    [clusters, scope, setVisiblePulseClusterId, pushUndo],
  );

  return { handleDeleteNodeOrphanSink };
}
