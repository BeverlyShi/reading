/**
 * useHardDeleteIsland — 彻底删除岛 hook（BEV-335 S4）
 *
 * 行为：右键岛 → 二次确认 → 删岛+全内容。
 * 撤销恢复：硬删前捕获岛+簇+节点+边，undo 重建全部。
 */

import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import { hardDeleteIsland } from '@/services/canvasDeleteService';
import { undoHardDeleteIsland } from '@/services/canvasDeleteUndo';
import type { CanvasIsland } from '@/services/canvasService';

export interface HardDeleteIslandState {
  pendingIslandId: string | null;
  pendingIsland: CanvasIsland | null;
  setPendingIslandId: (id: string | null) => void;
}

export function useHardDeleteIsland(): HardDeleteIslandState & { handleConfirmHardDelete: () => Promise<void> } {
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const [pendingIslandId, setPendingIslandId] = useState<string | null>(null);

  const pendingIsland = pendingIslandId ? (islands.find(i => i.id === pendingIslandId) ?? null) : null;

  const handleConfirmHardDelete = useCallback(async () => {
    if (!pendingIslandId || !scope || !pendingIsland) return;

    try {
      // 执行彻底删除（硬删前捕获全部数据用于撤销）
      const { island, clusterSnapshots } = await hardDeleteIsland(
        pendingIslandId,
        clusters,
        nodes,
        edges,
        pendingIsland,
      );

      // 重新加载画布
      await useCanvasStore.getState().loadScope(scope);

      // 撤销栈：undo 重建岛+簇+节点+边，redo 再删一次
      const islandTitle = pendingIsland.title || '未命名簇';
      const entry = createUndoEntry(
        `删除簇「${islandTitle}」及其全部内容`,
        async () => {
          await undoHardDeleteIsland(island, clusterSnapshots);
          await useCanvasStore.getState().loadScope(scope);
        },
        async () => {
          const updated = useCanvasStore.getState();
          await hardDeleteIsland(
            pendingIslandId,
            updated.clusters,
            updated.nodes,
            updated.edges,
            island,
          );
          await useCanvasStore.getState().loadScope(scope);
        },
      );

      pushUndo(entry);

      // 关闭二次确认弹窗
      setPendingIslandId(null);

      // 通知用户
      toast.success(`已删除簇「${islandTitle}」及其 ${clusterSnapshots.length} 个成员簇`);
    } catch (err) {
      console.error('[canvas] 彻底删除簇失败:', err);
      toast.error(err instanceof Error ? err.message : '删除失败，请重试');
    }
  }, [pendingIslandId, scope, pendingIsland, clusters, nodes, edges, pushUndo]);

  return {
    pendingIslandId,
    pendingIsland,
    setPendingIslandId,
    handleConfirmHardDelete,
  };
}
