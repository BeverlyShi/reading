/**
 * useClusterCreation —— 右键「新建簇」（BEV-333）
 *
 * 与「新建节点」同口径：右键即落库（空簇行 + 专属单簇岛，岛钉在用户落点），
 * 标题随后自动进入编辑态（autoEditClusterId，复用框选成簇的命名机制）；
 * 不命名也不消失——空簇/未命名簇合法存在，回收只在删除动作后发生。
 */
import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { useReactFlow } from '@xyflow/react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import type { CanvasCluster } from '@/services/canvasService';

export function useClusterCreation(opts: {
  anchor: { bookId: string | null; projectId: string | null };
  paneMenu: { x: number; y: number } | null;
  setPaneMenu: Dispatch<SetStateAction<{ x: number; y: number } | null>>;
  setSelectedClusterId: Dispatch<SetStateAction<string | null>>;
  /** 新建后岛名自动进入编辑（空簇的可视本体=岛底板，命名落在岛头） */
  setAutoEditIslandId: Dispatch<SetStateAction<string | null>>;
}) {
  const { anchor, paneMenu, setPaneMenu, setSelectedClusterId, setAutoEditIslandId } = opts;
  const { screenToFlowPosition } = useReactFlow();
  const createEmptyCluster = useCanvasStore(s => s.createEmptyCluster);

  // 右键菜单「新建簇」：屏幕坐标 → 画布坐标，建簇即落库、标题进入命名（与 handleCreateFromMenu 同口径）
  const handleCreateClusterFromMenu = useCallback(() => {
    if (!paneMenu) return;
    const pos = screenToFlowPosition({ x: paneMenu.x, y: paneMenu.y });
    setPaneMenu(null);
    const cluster: CanvasCluster = {
      id: crypto.randomUUID(), ...anchor,
      sourceBookId: null, // 用户手建簇无单一来源书
      sourceMessageId: null, sourceQuote: null,
      title: null, headline: null, archetype: 'card', clusterSource: 'user',
      parentClusterId: null, islandId: null, // islandId 由 createEmptyCluster 建岛后回填
      positionX: 0, positionY: 0, positionLocked: false,
      createdAt: Date.now(),
    };
    createEmptyCluster(cluster, pos)
      .then(island => { setSelectedClusterId(cluster.id); setAutoEditIslandId(island.id); })
      .catch(err => { console.error('[canvas] 新建簇失败:', err); toast('新建簇失败，请重试'); });
  }, [paneMenu, screenToFlowPosition, setPaneMenu, anchor, createEmptyCluster, setSelectedClusterId, setAutoEditIslandId]);

  return { handleCreateClusterFromMenu };
}
