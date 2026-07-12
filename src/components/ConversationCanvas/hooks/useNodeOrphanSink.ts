/**
 * useNodeOrphanSink — 删节点 hook（BEV-335 S2）
 *
 * 行为：点击即删 + 撤销栈（硬删前捕获数据恢复），子级沉底到岛顶层待归位，脉冲高亮孤儿。
 */

import { useCallback } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import { deleteNodeOrphanSink } from '@/services/canvasDeleteService';
import { undoDeleteNodeOrphanSink } from '@/services/canvasDeleteUndo';

export function useNodeOrphanSink(setVisiblePulseClusterId: (id: string | null) => void) {
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const islands = useCanvasStore(s => s.islands);
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const handleDeleteNodeOrphanSink = useCallback(
    async (clusterId: string) => {
      if (!scope) return;

      try {
        const deletedCluster = clusters.find(c => c.id === clusterId);
        if (!deletedCluster) {
          toast.error('节点不存在');
          return;
        }

        // 执行删除（子级沉底 + 硬删 + 捕获快照用于撤销），F3：传 islands 避免岛丢失
        const { snapshot, orphanIds } = await deleteNodeOrphanSink(clusterId, clusters, nodes, edges, islands);

        // 重新加载画布（确保内存同步）
        await useCanvasStore.getState().loadScope(scope);

        // 高亮孤儿（脉冲 1.2s）
        orphanIds.forEach((id, idx) => {
          setTimeout(() => {
            setVisiblePulseClusterId(id);
            setTimeout(() => setVisiblePulseClusterId(null), 1200);
          }, idx * 100);
        });

        // 撤销栈：undo 重建被删 cluster + 恢复孤儿，redo 再删一次
        const entry = createUndoEntry(
          `删除节点「${deletedCluster.title}」`,
          async () => {
            const updated = useCanvasStore.getState();
            await undoDeleteNodeOrphanSink(snapshot, updated.islands);
            await useCanvasStore.getState().loadScope(scope);
          },
          async () => {
            const updated = useCanvasStore.getState();
            await deleteNodeOrphanSink(clusterId, updated.clusters, updated.nodes, updated.edges, updated.islands);
            await useCanvasStore.getState().loadScope(scope);
          },
        );

        pushUndo(entry);

        // 通知用户
        const msg = orphanIds.length > 0
          ? `已删除节点「${deletedCluster.title}」，${orphanIds.length} 个子级已移到簇底部待归位`
          : `已删除节点「${deletedCluster.title}」`;
        toast.success(msg);
      } catch (err) {
        console.error('[canvas] 删除节点失败:', err);
        toast.error(err instanceof Error ? err.message : '删除失败，请重试');
      }
    },
    [clusters, nodes, edges, islands, scope, setVisiblePulseClusterId, pushUndo],
  );

  return { handleDeleteNodeOrphanSink };
}
