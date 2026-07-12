/**
 * useUndoShortcuts —— BEV-333 / F6：撤销/重做快捷键的容器 hook
 *
 * 从 CanvasInner 抽出 handleUndo/handleRedo 回调（含 toast 逻辑），
 * 消除 CanvasInner 超 400 行的现象。本 hook 仅返回回调对象传给 useCanvasKeyboard。
 */

import { useCallback } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';

export function useUndoShortcuts() {
  const undoLast = useCanvasStore(s => s.undoLast);
  const redoLast = useCanvasStore(s => s.redoLast);

  const handleUndo = useCallback(async () => {
    const result = await undoLast();
    if (result.error) {
      // 静默失败（无可撤销操作、或执行失败）
      return;
    }
    if (result.label) {
      toast.success(`已撤销：${result.label}`);
    }
  }, [undoLast]);

  const handleRedo = useCallback(async () => {
    const result = await redoLast();
    if (result.error) {
      // 静默失败（无可重做操作、或执行失败）
      return;
    }
    if (result.label) {
      toast.success(`已重做：${result.label}`);
    }
  }, [redoLast]);

  return { handleUndo, handleRedo };
}
