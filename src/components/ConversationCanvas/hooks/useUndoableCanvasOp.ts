/**
 * useUndoableCanvasOp — F8 可撤销操作执行器（<100行）
 *
 * 封装删除等操作的标准流程：try/catch + loadScope + createUndoEntry + pushUndo + toast
 * 三个删除 hook（useNodeOrphanSink/useDisbandIsland/useHardDeleteIsland）复用此编排。
 *
 * 用法：
 *   const { executeUndoableOp } = useUndoableCanvasOp();
 *   await executeUndoableOp({
 *     operation: async () => { ... 执行删除 ... return { snapshot, ... }; },
 *     onUndo: async (snapshot) => { ... 撤销 ... },
 *     onRedo: async (snapshot) => { ... 重做 ... },
 *     title: '删除节点「XX」',
 *     successMsg: '已删除',
 *   });
 */

import { useCallback } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';

interface UndoableOpConfig<T> {
  operation: () => Promise<T>;
  onUndo: (data: T) => Promise<void>;
  onRedo: (data: T) => Promise<void>;
  title: string;
  successMsg?: string;
}

export function useUndoableCanvasOp() {
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const executeUndoableOp = useCallback(
    async <T,>({
      operation, onUndo, onRedo, title, successMsg,
    }: UndoableOpConfig<T>) => {
      if (!scope) return;

      try {
        // 执行主操作
        const data = await operation();

        // 重新加载画布（确保内存同步）
        await useCanvasStore.getState().loadScope(scope);

        // 撤销栈条目
        const entry = createUndoEntry(
          title,
          async () => {
            await onUndo(data);
            await useCanvasStore.getState().loadScope(scope);
          },
          async () => {
            await onRedo(data);
            await useCanvasStore.getState().loadScope(scope);
          },
        );

        pushUndo(entry);

        // 反馈用户
        if (successMsg) toast.success(successMsg);

        return data;
      } catch (err) {
        console.error(`[canvas] ${title} 失败:`, err);
        toast.error(err instanceof Error ? err.message : `${title}失败，请重试`);
        throw err;
      }
    },
    [scope, pushUndo],
  );

  return { executeUndoableOp };
}
