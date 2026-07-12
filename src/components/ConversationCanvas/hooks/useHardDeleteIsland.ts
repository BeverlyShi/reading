/**
 * useHardDeleteIsland — 彻底删除岛 hook（BEV-335 S4）
 *
 * 行为：右键岛 → 「删除簇及全部节点」→ 二次确认弹窗 → 删岛+全内容。
 * 交互：保留二次确认弹窗（重操作双保险）。
 * 撤销恢复：重建岛、簇、节点、边。
 */

import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import { hardDeleteIsland } from '@/services/canvasDeleteService';
import type { CanvasIsland } from '@/services/canvasService';

export interface HardDeleteIslandState {
  pendingIslandId: string | null;
  pendingIsland: CanvasIsland | null;
  setPendingIslandId: (id: string | null) => void;
}

export function useHardDeleteIsland(): HardDeleteIslandState & { handleConfirmHardDelete: () => Promise<void> } {
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const [pendingIslandId, setPendingIslandId] = useState<string | null>(null);

  const pendingIsland = pendingIslandId ? (islands.find(i => i.id === pendingIslandId) ?? null) : null;

  const handleConfirmHardDelete = useCallback(async () => {
    if (!pendingIslandId || !scope) return;

    try {
      // 1. 执行删除
      const deleteCount = await hardDeleteIsland(pendingIslandId, clusters);

      // 2. 重新加载画布
      await useCanvasStore.getState().loadScope(scope);

      // 3. 撤销栈
      const islandTitle = pendingIsland?.title || '未命名簇';
      const entry = createUndoEntry(
        `删除簇「${islandTitle}」及其全部内容`,
        // undo: 重新加载（从 DB 恢复被删岛 + 簇 + 节点 + 边）
        async () => {
          await useCanvasStore.getState().loadScope(scope);
        },
        // redo: 再删一次
        async () => {
          const updated = useCanvasStore.getState().clusters;
          await hardDeleteIsland(pendingIslandId, updated);
          await useCanvasStore.getState().loadScope(scope);
        },
      );

      pushUndo(entry);

      // 4. 关闭二次确认弹窗
      setPendingIslandId(null);

      // 5. 通知用户
      toast.success(`已删除簇「${islandTitle}」及其 ${deleteCount} 个节点`);
    } catch (err) {
      console.error('[canvas] 彻底删除簇失败:', err);
      toast.error(err instanceof Error ? err.message : '删除失败，请重试');
    }
  }, [pendingIslandId, scope, pendingIsland, clusters, pushUndo]);

  return {
    pendingIslandId,
    pendingIsland,
    setPendingIslandId,
    handleConfirmHardDelete,
  };
}
