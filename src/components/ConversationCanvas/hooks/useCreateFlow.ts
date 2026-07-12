/**
 * useCreateFlow — 新建流程（岛+簇/节点+命名+撤销）
 *
 * BEV-337：右键「新建簇」→ 空岛+编辑态 / 零后悔删除
 * BEV-153：右键「新建节点」→ 岛+单卡簇+编辑态 / 命名失败删除
 */

import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { useReactFlow } from '@xyflow/react';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import type { CanvasIsland, CanvasCluster, CanvasNode, CanvasScope } from '@/services/canvasService';
import * as svc from '@/services/canvasService';

interface CreateFlowOpts {
  paneMenu: { x: number; y: number } | null;
  setPaneMenu: Dispatch<SetStateAction<{ x: number; y: number } | null>>;
  anchor: { bookId: string | null; projectId: string | null };
  scope: CanvasScope | null;
}

export function useCreateFlow(opts: CreateFlowOpts) {
  const { paneMenu, setPaneMenu, anchor, scope } = opts;
  const { screenToFlowPosition } = useReactFlow();
  const [pendingRenameIslandId, setPendingRenameIslandId] = useState<string | null>(null);

  // 新建簇（右键菜单）
  const handleCreateCluster = useCallback(async () => {
    if (!paneMenu || !scope) return;

    try {
      const flowPos = screenToFlowPosition({ x: paneMenu.x, y: paneMenu.y });
      const islandId = crypto.randomUUID();
      const island: CanvasIsland = {
        id: islandId,
        bookId: anchor.bookId,
        projectId: anchor.projectId,
        title: null,
        titleLocked: false,
        positionX: flowPos.x,
        positionY: flowPos.y,
        positionLocked: false,
        createdAt: Date.now(),
      };

      // 插入岛
      await svc.insertIsland(island);
      useCanvasStore.getState().addIsland(island);

      // 进编辑态
      setPendingRenameIslandId(islandId);
      setPaneMenu(null);
    } catch (err) {
      console.error('[canvas] 新建簇失败:', err);
      toast.error('新建簇失败，请重试');
    }
  }, [paneMenu, setPaneMenu, anchor, screenToFlowPosition, scope]);

  // 新建节点（右键菜单「新建节点」）—— 岛+单卡簇
  const handleCreateNode = useCallback(async () => {
    if (!paneMenu || !scope) return;

    try {
      const flowPos = screenToFlowPosition({ x: paneMenu.x, y: paneMenu.y });
      const islandId = crypto.randomUUID();
      const clusterId = crypto.randomUUID();
      const nodeId = crypto.randomUUID();

      // 岛
      const island: CanvasIsland = {
        id: islandId,
        bookId: anchor.bookId,
        projectId: anchor.projectId,
        title: null,
        titleLocked: false,
        positionX: flowPos.x,
        positionY: flowPos.y,
        positionLocked: false,
        createdAt: Date.now(),
      };

      // 簇（空题目，待编辑）
      const cluster: CanvasCluster = {
        id: clusterId,
        bookId: anchor.bookId,
        projectId: anchor.projectId,
        islandId,
        parentClusterId: null,
        title: null,
        headline: null,
        archetype: 'card',
        sourceMessageId: null,
        loopNote: null,
        sourceBookId: null,
        sourceQuote: null,
        clusterSource: 'user',
        cardExpanded: true,
        collapsed: false,
        positionX: 0,
        positionY: 0,
        positionLocked: true,
        sortKey: 0,
        createdAt: Date.now(),
      };

      // 节点（卡头）
      const node: CanvasNode = {
        id: nodeId,
        bookId: anchor.bookId,
        projectId: anchor.projectId,
        clusterId,
        label: '',
        detail: {
          role: 'concept',
          summary: '',
          sections: [],
        },
        nodeType: 'concept',
        nodeSource: 'user',
        derivedFromNodeId: null,
        orderIndex: 0,
        positionX: 0,
        positionY: 0,
        positionLocked: true,
        createdAt: Date.now(),
      };

      // 落库 + 同步内存（单一路径：store action 穿过 service）
      useCanvasStore.getState().addIsland(island);
      await useCanvasStore.getState().addCluster(cluster, [node], []);

      // 进编辑态（待命名簇）
      setPendingRenameIslandId(islandId);
      setPaneMenu(null);
    } catch (err) {
      console.error('[canvas] 新建节点失败:', err);
      toast.error('新建节点失败，请重试');
    }
  }, [paneMenu, setPaneMenu, anchor, screenToFlowPosition, scope]);

  // 命名完成后推撤销栈（新建簇）
  const pushUndoAfterRenameCluster = useCallback(
    async (islandId: string, title: string) => {
      if (!scope) return;

      // V4：快照岛内簇集合（用于 undo 时的级联保护检查）
      const clustersAtCreateTime = useCanvasStore.getState().clusters.filter(c => c.islandId === islandId);

      const entry = createUndoEntry(
        `新建簇「${title}」`,
        async () => {
          // undo：检查岛内簇集合是否变化 → 若用户已加内容，安全降级
          const state = useCanvasStore.getState();
          const currentClusters = state.clusters.filter(c => c.islandId === islandId);
          if (currentClusters.length === clustersAtCreateTime.length) {
            // 簇数不变，可以安全删岛
            await svc.deleteIsland(islandId);
            state.deleteIsland(islandId);
            // 重载画布以对齐内存
            await state.loadScope(scope);
          } else {
            // 簇内已有新内容，跳过撤销
            toast('簇内已有新内容，已跳过撤销');
          }
        },
        async () => {
          // redo：重建岛+改名
          const state = useCanvasStore.getState();
          const island = state.islands.find(i => i.id === islandId);
          if (island) {
            await svc.insertIsland(island);
            await svc.renameIslandByUser(islandId, title);
          }
          await state.loadScope(scope);
        },
      );

      useCanvasStore.getState().pushUndo(entry);
    },
    [scope],
  );

  // 命名完成后推撤销栈（新建节点）
  const pushUndoAfterRenameNode = useCallback(
    async (islandId: string, clusterId: string, title: string) => {
      if (!scope) return;

      // V4：快照簇内节点（用于 undo 时的级联保护检查）
      const nodesAtCreateTime = useCanvasStore.getState().nodes.filter(n => n.clusterId === clusterId);

      const entry = createUndoEntry(
        `新建节点「${title}」`,
        async () => {
          // undo：检查簇内节点集合是否变化 → 若用户已加内容，安全降级
          const state = useCanvasStore.getState();
          const currentNodes = state.nodes.filter(n => n.clusterId === clusterId);
          if (currentNodes.length === nodesAtCreateTime.length) {
            // 节点数不变，可以安全删簇
            await svc.deleteCluster(clusterId);
            // 手动清岛（deleteCluster 后岛可能仍空）
            const island = state.islands.find(i => i.id === islandId);
            if (island && !island.title) await svc.deleteIsland(islandId);
            await state.loadScope(scope);
          } else {
            // 簇内已有新内容，跳过撤销
            toast('簇内已有新内容，已跳过撤销');
          }
        },
        async () => {
          // redo：重建岛+簇+节点+改名
          const state = useCanvasStore.getState();
          const island = state.islands.find(i => i.id === islandId);
          const cluster = state.clusters.find(c => c.id === clusterId);
          const nodes = state.nodes.filter(n => n.clusterId === clusterId);

          if (island) {
            await svc.insertIsland(island);
            if (cluster && nodes.length > 0) {
              await svc.insertCluster(cluster, nodes, []);
              await svc.renameIslandByUser(islandId, title);
            }
          }
          await state.loadScope(scope);
        },
      );

      useCanvasStore.getState().pushUndo(entry);
    },
    [scope],
  );

  // 在指定岛内创建单簇（空岛按钮）
  const handleCreateClusterInIsland = useCallback(
    async (islandId: string) => {
      if (!scope) return;

      try {
        const state = useCanvasStore.getState();
        const island = state.islands.find(i => i.id === islandId);
        if (!island) {
          console.error('[canvas] 岛不存在:', islandId);
          return;
        }

        // 在岛内创建单簇（初始标题为 null，待命名）
        const clusterId = crypto.randomUUID();
        const cluster: CanvasCluster = {
          id: clusterId,
          bookId: anchor.bookId,
          projectId: anchor.projectId,
          islandId,
          parentClusterId: null,
          title: null,
          headline: null,
          archetype: null,
          sourceMessageId: null,
          loopNote: null,
          sourceBookId: null,
          sourceQuote: null,
          clusterSource: 'user',
          cardExpanded: false,
          collapsed: false,
          positionX: 0,
          positionY: 0,
          positionLocked: true,
          sortKey: 0,
          createdAt: Date.now(),
        };

        // 落库 + 同步内存（单一路径：store action 穿过 service）
        await state.addCluster(cluster, [], []);

        // 进编辑态
        setPendingRenameIslandId(islandId);
      } catch (err) {
        console.error('[canvas] 在岛内新建簇失败:', err);
        toast.error('新建簇失败，请重试');
      }
    },
    [anchor, scope],
  );

  return {
    pendingRenameIslandId,
    setPendingRenameIslandId,
    handleCreateCluster,
    handleCreateNode,
    handleCreateClusterInIsland,
    pushUndoAfterRenameCluster,
    pushUndoAfterRenameNode,
  };
}
