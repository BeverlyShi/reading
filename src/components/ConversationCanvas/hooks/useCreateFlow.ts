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

      // 落库
      await svc.insertIsland(island);
      await svc.insertCluster(cluster, [node], []);

      // 同步内存
      useCanvasStore.getState().addIsland(island);
      const state = useCanvasStore.getState();
      state.clusters.push(cluster);
      state.nodes.push(node);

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

      const entry = createUndoEntry(
        `新建簇「${title}」`,
        async () => {
          // undo：删除岛
          await svc.deleteIsland(islandId);
          useCanvasStore.getState().deleteIsland(islandId);
          // 重载画布以对齐内存
          await useCanvasStore.getState().loadScope(scope);
        },
        async () => {
          // redo：重建岛+改名
          const state = useCanvasStore.getState();
          const island = state.islands.find(i => i.id === islandId);
          if (island) {
            await svc.insertIsland(island);
            await svc.renameIslandByUser(islandId, title);
          }
          await useCanvasStore.getState().loadScope(scope);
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

      const entry = createUndoEntry(
        `新建节点「${title}」`,
        async () => {
          // undo：删簇（级联删岛）
          await svc.deleteCluster(clusterId);
          // 手动清岛（deleteCluster 后岛可能仍空）
          const island = useCanvasStore.getState().islands.find(i => i.id === islandId);
          if (island && !island.title) await svc.deleteIsland(islandId);
          await useCanvasStore.getState().loadScope(scope);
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
          await useCanvasStore.getState().loadScope(scope);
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

        // 落库（无节点）
        await svc.insertCluster(cluster, [], []);

        // 同步内存
        state.clusters.push(cluster);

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
