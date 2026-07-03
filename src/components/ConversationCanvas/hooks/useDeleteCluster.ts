/**
 * useDeleteCluster —— 删簇二次确认状态机 + 跳过偏好（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * - requestDeleteCluster：统一删除入口。勾选过「不再提示」→ 直接删（toast 兜底）；否则算好「降级保留」影响后弹确认框（BEV-205/144）
 * - handleConfirmDelete：弹窗确认删除，可持久化「以后不再提示」偏好
 * - pendingCluster / pendingNodeCount：确认弹窗文案用的派生
 *
 * clusters/nodes/removeCluster 内部自读 store；选中态 setSelectedClusterId 由 CanvasInner 传入（删完清掉对该簇的选中）。
 * 依赖数组在原实现基础上补入 setSelectedClusterId（原为直接 useState setter，现经参数传入，恒稳定 → 行为不变）。
 */
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { getClusterMergeImpact } from '@/services/canvasService';
import { getCanvasSkipDeleteConfirm, saveCanvasSkipDeleteConfirm } from '@/services/bookService';

export function useDeleteCluster(setSelectedClusterId: Dispatch<SetStateAction<string | null>>) {
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const removeCluster = useCanvasStore(s => s.removeCluster);

  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  // BEV-205：删本批次后会「降级保留」的跨批次合并卡标题（删前算好，供确认弹窗提示）
  const [pendingDeleteImpact, setPendingDeleteImpact] = useState<string[]>([]);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // BEV-144：删除簇「以后不再提示」——弹窗内勾选态 + 已持久化的全局跳过偏好
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [skipDeleteConfirm, setSkipDeleteConfirm] = useState(false);
  // 跳过偏好同步进 ref：让 requestDeleteCluster 身份稳定，不随偏好变动重建（否则 rfNodes 里的删除回调会变陈旧）
  const skipDeleteConfirmRef = useRef(false);
  skipDeleteConfirmRef.current = skipDeleteConfirm;

  // BEV-144：载入「以后不再提示」偏好——勾选过则后续删除簇直接执行
  useEffect(() => {
    getCanvasSkipDeleteConfirm().then(setSkipDeleteConfirm).catch(() => {});
  }, []);

  // 删除簇统一入口：勾选过「不再提示」→ 直接删（失败用 toast 兜底，无弹窗承载错误）；否则走二次确认弹窗
  const requestDeleteCluster = useCallback((id: string) => {
    if (skipDeleteConfirmRef.current) {
      // 直接删：先算「降级保留」影响，删完用 toast 告知（BEV-205）
      void (async () => {
        const impact = await getClusterMergeImpact(id).catch(() => ({ survivingLabels: [] as string[] }));
        try {
          await removeCluster(id);
          setSelectedClusterId(prev => (prev === id ? null : prev));
          const labels = impact.survivingLabels;
          if (labels.length > 0) {
            toast(`已保留 ${labels.length} 张跨批次合并卡（「${labels[0]}」${labels.length > 1 ? ' 等' : ''}只移除了本批这份）`);
          }
        } catch (err) {
          console.error('[canvas] 删除图块失败:', err);
          toast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    } else {
      // 走确认弹窗：删前算好影响，在弹窗里提示「会降级保留哪几张」（BEV-205）
      setPendingDeleteImpact([]);
      void getClusterMergeImpact(id).then(i => setPendingDeleteImpact(i.survivingLabels)).catch(() => {});
      setPendingDeleteId(id);
    }
  }, [removeCluster, setSelectedClusterId]);

  const pendingCluster = pendingDeleteId ? clusters.find(c => c.id === pendingDeleteId) : null;
  const pendingNodeCount = pendingDeleteId ? nodes.filter(n => n.clusterId === pendingDeleteId).length : 0;

  const handleConfirmDelete = useCallback(async () => {
    if (!pendingDeleteId) return;
    const id = pendingDeleteId;
    try {
      await removeCluster(id);
      // 勾选了「以后不再提示」→ 持久化偏好，后续删除簇直接执行、不再弹窗
      if (dontAskAgain) {
        setSkipDeleteConfirm(true);
        await saveCanvasSkipDeleteConfirm(true);
      }
      setPendingDeleteId(null);
      setDeleteError(null);
      setDontAskAgain(false);
      const survivors = pendingDeleteImpact;
      setPendingDeleteImpact([]);
      setSelectedClusterId(prev => (prev === id ? null : prev));
      if (survivors.length > 0) {
        toast(`已保留 ${survivors.length} 张跨批次合并卡（「${survivors[0]}」${survivors.length > 1 ? ' 等' : ''}只移除了本批这份）`);
      }
    } catch (err) {
      // 落库失败不静默：保留弹窗并提示
      console.error('[canvas] 删除图块失败:', err);
      setDeleteError(err instanceof Error ? err.message : String(err));
    }
  }, [pendingDeleteId, removeCluster, dontAskAgain, pendingDeleteImpact, setSelectedClusterId]);

  return {
    pendingDeleteId, setPendingDeleteId,
    pendingDeleteImpact, setPendingDeleteImpact,
    deleteError, setDeleteError,
    dontAskAgain, setDontAskAgain,
    requestDeleteCluster, handleConfirmDelete,
    pendingCluster, pendingNodeCount,
  };
}
