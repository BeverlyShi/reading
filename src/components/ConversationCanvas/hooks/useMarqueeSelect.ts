/**
 * useMarqueeSelect — 框选系统（BEV-338 框选体系）
 *
 * 流程：
 * 1. 点击框选按钮进入一次性框选模式（panOnDrag=false, nodesDraggable=false）
 * 2. 从任意位置拖框（光标 crosshair）
 * 3. 框完自动退出 → 松手弹菜单（成簇/删除）
 * 4. Esc 退出；Shift+拖拽同流程快捷方式
 *
 * 选中判定：
 * - 单卡小簇/游离节点：与选框相交即选中
 * - 多节点簇：整块圈进才选中
 *
 * 松手菜单：
 * - 仅节点/单卡小簇 → 「成簇 N 个节点」+ danger「删除 N 个节点」
 * - 含多节点簇 → danger「删除 N 个簇（+M 个节点）」
 *
 * 成簇：选中各单卡小簇合并为新簇，所有 cluster 迁入新岛为顶层同级，sort_key 按原位置排序，
 *      新簇名即时编辑，空名以「新分组」兜底，推撤销栈。
 *
 * 批量删除：选中集合整体删除，单条撤销还原。
 */

import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useReactFlow } from '@xyflow/react';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import * as svc from '@/services/canvasService';
import type { CanvasCluster, CanvasNode } from '@/services/canvasService';

export interface MarqueeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SelectedItems {
  nodeIds: Set<string>;
  clusterIds: Set<string>;
}

export function useMarqueeSelect() {
  const { getNodes } = useReactFlow();
  const [marqueeMode, setMarqueeMode] = useState(false);
  const [marqueeBox, setMarqueeBox] = useState<MarqueeBox | null>(null);
  const [selectedItems, setSelectedItems] = useState<SelectedItems>({ nodeIds: new Set(), clusterIds: new Set() });
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [newClusteredIslandId, setNewClusteredIslandId] = useState<string | null>(null);

  // 标记框选是否由 Shift+拖拽触发（用于 onNodeDragStop 识别）
  const isShiftMarquee = useRef(false);

  // 进入框选模式
  const enterMarqueeMode = useCallback(() => {
    setMarqueeMode(true);
    isShiftMarquee.current = false;
    setMarqueeBox(null);
    setSelectedItems({ nodeIds: new Set(), clusterIds: new Set() });
    setMenuPos(null);
  }, []);

  // 退出框选模式（不保留选中）
  const exitMarqueeMode = useCallback(() => {
    setMarqueeMode(false);
    setMarqueeBox(null);
    setMenuPos(null);
  }, []);

  // 判定两个矩形是否相交（选框与节点）
  const rectsIntersect = useCallback((box1: DOMRect, box2: MarqueeBox): boolean => {
    return !(
      box1.right < box2.x
      || box1.left > box2.x + box2.width
      || box1.bottom < box2.y
      || box1.top > box2.y + box2.height
    );
  }, []);

  // 判定矩形是否完全包含（多节点簇判定）
  const rectContains = useCallback((box1: MarqueeBox, box2: DOMRect): boolean => {
    return (
      box1.x <= box2.left
      && box1.x + box1.width >= box2.right
      && box1.y <= box2.top
      && box1.y + box1.height >= box2.bottom
    );
  }, []);

  // 计算选中：遍历所有 RF 节点，按类型判定
  const computeSelection = useCallback((box: MarqueeBox) => {
    const nodes = useCanvasStore.getState().nodes;
    const rfNodes = getNodes();

    const nodeIds = new Set<string>();
    const clusterIds = new Set<string>();
    const clusterNodeMap = new Map<string, CanvasNode[]>();

    // 建簇→节点映射
    for (const node of nodes) {
      const cid = node.clusterId!;
      if (!clusterNodeMap.has(cid)) {
        clusterNodeMap.set(cid, []);
      }
      clusterNodeMap.get(cid)!.push(node);
    }

    // 遍历 RF 节点，判定相交/包含
    for (const rfNode of rfNodes) {
      if (!rfNode.data || rfNode.data.type === 'clusterGroup' || rfNode.data.type === 'treeStation') {
        continue; // 跳过簇包围盒、树枝站点
      }

      const dom = document.querySelector(`[data-id="${rfNode.id}"]`) as HTMLElement;
      if (!dom) continue;

      const rect = dom.getBoundingClientRect();

      // 判定该节点是否在选框内
      const intersects = rectsIntersect(rect, box);
      if (!intersects) continue;

      // 该节点选中
      const node = nodes.find(n => n.id === rfNode.id);
      if (!node) continue;
      nodeIds.add(rfNode.id);

      // 检查该簇是否应该整体选中（多节点簇完全包含判定）
      const clusterId = node.clusterId!;
      if (!clusterIds.has(clusterId)) {
        const clusterMembers = clusterNodeMap.get(clusterId) ?? [];

        // 判定：是单节点簇 OR 多节点簇全部包含
        if (clusterMembers.length === 1) {
          // 单卡小簇：只要成员相交即选
          clusterIds.add(clusterId);
        } else {
          // 多节点簇：需要全部成员都包含
          let allIncluded = true;
          for (const member of clusterMembers) {
            const memberDom = document.querySelector(`[data-id="${member.id}"]`) as HTMLElement;
            if (!memberDom) {
              allIncluded = false;
              break;
            }
            const memberRect = memberDom.getBoundingClientRect();
            if (!rectContains(box, memberRect)) {
              allIncluded = false;
              break;
            }
          }
          if (allIncluded) {
            clusterIds.add(clusterId);
          }
        }
      }
    }

    setSelectedItems({ nodeIds, clusterIds });
  }, [rectsIntersect, rectContains, getNodes]);

  // 框选矩形更新（拖拽过程中）
  const updateMarqueeBox = useCallback((box: MarqueeBox) => {
    setMarqueeBox(box);
    computeSelection(box);
  }, [computeSelection]);

  // 框选结束，弹菜单
  const finishMarquee = useCallback((x: number, y: number) => {
    if (selectedItems.nodeIds.size === 0 && selectedItems.clusterIds.size === 0) {
      // 空选择，退出模式
      exitMarqueeMode();
      return;
    }

    setMarqueeBox(null);
    setMenuPos({ x, y });
  }, [selectedItems, exitMarqueeMode]);

  // 成簇：将选中的各单卡小簇合并为一个新簇
  const handleFormCluster = useCallback(async () => {
    if (selectedItems.clusterIds.size === 0 && selectedItems.nodeIds.size === 0) return;

    try {
      const state = useCanvasStore.getState();
      const scope = state.scope;
      if (!scope) {
        toast.error('画布未加载');
        return;
      }

      const clusters = state.clusters;
      const nodes = state.nodes;

      // 收集选中的簇及其节点
      const selectedClusters = Array.from(selectedItems.clusterIds)
        .map(id => clusters.find(c => c.id === id))
        .filter((c): c is CanvasCluster => c != null);

      const selectedNodes = Array.from(selectedItems.nodeIds)
        .map(id => nodes.find(n => n.id === id))
        .filter((n): n is CanvasNode => n != null);

      // 快照原始状态（用于撤销）
      const snapshotClusters = selectedClusters.map(c => ({ ...c }));
      const snapshotNodes = selectedNodes.map(n => ({ ...n }));
      const snapshotIslands = selectedClusters
        .map(c => state.islands.find(i => i.id === c.islandId))
        .filter((i): i is any => i != null)
        .map(i => ({ ...i }));

      // 创建新岛和新簇
      const newIslandId = crypto.randomUUID();
      const newClusterId = crypto.randomUUID();

      // 取选中簇的平均位置作为新岛位置
      const avgX = selectedClusters.reduce((sum, c) => sum + c.positionX, 0) / Math.max(selectedClusters.length, 1);
      const avgY = selectedClusters.reduce((sum, c) => sum + c.positionY, 0) / Math.max(selectedClusters.length, 1);

      const firstCluster = selectedClusters[0];
      const bookId = firstCluster?.bookId ?? null;
      const projectId = firstCluster?.projectId ?? null;

      const newIsland: any = {
        id: newIslandId,
        bookId,
        projectId,
        title: null,
        titleLocked: false,
        positionX: avgX,
        positionY: avgY,
        positionLocked: false,
        createdAt: Date.now(),
      };

      // 迁移所有选中节点到新岛下的新簇（按原顺序排序）
      const migratedNodes = selectedNodes.map((node, idx) => ({
        ...node,
        clusterId: newClusterId,
        orderIndex: idx,
      }));

      const newCluster: CanvasCluster = {
        id: newClusterId,
        bookId: bookId as string | null,
        projectId: projectId as string | null,
        islandId: newIslandId,
        parentClusterId: null,
        title: null, // 待编辑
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

      // 落库
      await svc.insertIsland(newIsland);
      await svc.insertCluster(newCluster, migratedNodes, []);

      // 删除原簇与岛
      for (const cluster of selectedClusters) {
        await svc.deleteCluster(cluster.id);
      }

      // 删除原岛（已无成员）
      for (const island of snapshotIslands) {
        const remaining = clusters.filter(c => c.islandId === island.id && !selectedItems.clusterIds.has(c.id));
        if (remaining.length === 0) {
          await svc.deleteIsland(island.id);
        }
      }

      // 同步内存
      await state.loadScope(scope);

      // 推撤销栈
      const entry = createUndoEntry(
        '成簇',
        async () => {
          // undo：恢复原簇和原岛
          const s = useCanvasStore.getState();
          for (const island of snapshotIslands) {
            await svc.insertIsland(island);
          }
          for (const cluster of snapshotClusters) {
            const clusterNodes = snapshotNodes.filter(n => n.clusterId === cluster.id);
            await svc.insertCluster(cluster, clusterNodes, []);
          }
          // 删除新岛新簇
          await svc.deleteIsland(newIslandId);
          await s.loadScope(scope);
        },
        async () => {
          // redo：重建新岛新簇
          const s = useCanvasStore.getState();
          await svc.insertIsland(newIsland);
          await svc.insertCluster(newCluster, migratedNodes, []);
          for (const island of snapshotIslands) {
            await svc.deleteIsland(island.id);
          }
          await s.loadScope(scope);
        },
      );
      state.pushUndo(entry);

      // 设置新岛 ID 用于进编辑态
      setNewClusteredIslandId(newIslandId);

      setMenuPos(null);
      exitMarqueeMode();
      toast.success(`成簇成功（${selectedNodes.length} 个节点）`);
    } catch (err) {
      console.error('[canvas] 成簇失败:', err);
      toast.error(`成簇失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [selectedItems, exitMarqueeMode]);

  // 批量删除
  const handleBatchDelete = useCallback(async () => {
    if (selectedItems.nodeIds.size === 0 && selectedItems.clusterIds.size === 0) return;

    try {
      const state = useCanvasStore.getState();
      const scope = state.scope;
      if (!scope) {
        toast.error('画布未加载');
        return;
      }

      const clusters = state.clusters;
      const nodes = state.nodes;

      // 快照全部数据（用于撤销）
      const snapshotClusters = Array.from(selectedItems.clusterIds)
        .map(id => clusters.find(c => c.id === id))
        .filter((c): c is CanvasCluster => c != null)
        .map(c => ({ ...c }));

      const snapshotNodes = snapshotClusters
        .flatMap(c => nodes.filter(n => n.clusterId === c.id))
        .map(n => ({ ...n }));

      const snapshotIslands = snapshotClusters
        .map(c => state.islands.find(i => i.id === c.islandId))
        .filter((i): i is any => i != null)
        .map(i => ({ ...i }));

      const clusterCount = selectedItems.clusterIds.size;
      const nodeCount = selectedItems.nodeIds.size;

      // 删除簇
      for (const clusterId of selectedItems.clusterIds) {
        await svc.deleteCluster(clusterId);
      }

      // 删除孤立岛
      const deletedIslands = new Set<string>();
      for (const island of snapshotIslands) {
        const remaining = clusters.filter(
          c => c.islandId === island.id && !selectedItems.clusterIds.has(c.id),
        );
        if (remaining.length === 0) {
          await svc.deleteIsland(island.id);
          deletedIslands.add(island.id);
        }
      }

      // 同步内存
      await state.loadScope(scope);

      // 推撤销栈
      const entry = createUndoEntry(
        `删除 ${clusterCount} 个簇（${nodeCount} 个节点）`,
        async () => {
          // undo：恢复
          const s = useCanvasStore.getState();
          for (const island of snapshotIslands) {
            await svc.insertIsland(island);
          }
          for (const cluster of snapshotClusters) {
            const clusterNodes = snapshotNodes.filter(n => n.clusterId === cluster.id);
            await svc.insertCluster(cluster, clusterNodes, []);
          }
          await s.loadScope(scope);
        },
        async () => {
          // redo：删除
          const s = useCanvasStore.getState();
          for (const clusterId of selectedItems.clusterIds) {
            await svc.deleteCluster(clusterId);
          }
          for (const islandId of deletedIslands) {
            await svc.deleteIsland(islandId);
          }
          await s.loadScope(scope);
        },
      );
      state.pushUndo(entry);

      setMenuPos(null);
      exitMarqueeMode();
      toast.success(`删除成功（${clusterCount} 个簇，${nodeCount} 个节点）`);
    } catch (err) {
      console.error('[canvas] 批量删除失败:', err);
      toast.error(`批量删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [selectedItems, exitMarqueeMode]);

  return {
    marqueeMode,
    enterMarqueeMode,
    exitMarqueeMode,
    marqueeBox,
    updateMarqueeBox,
    finishMarquee,
    selectedItems,
    menuPos,
    setMenuPos,
    handleFormCluster,
    handleBatchDelete,
    newClusteredIslandId,
    isShiftMarquee,
  };
}
