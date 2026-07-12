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
import { rectsIntersect, rectContains, performFormCluster, performBatchDelete } from '../marqueeLogic';
import type { MarqueeBox, SelectedItems } from '../marqueeLogic';
import type { CanvasCluster, CanvasNode } from '@/services/canvasService';

// 导出给外部组件（如 MarqueeOverlay）
export type { MarqueeBox, SelectedItems };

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


  // 计算选中：遍历所有 RF 节点，按类型判定（坐标已是 wrapper 相对系）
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
  }, [getNodes]);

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

    const state = useCanvasStore.getState();
    const scope = state.scope;
    if (!scope) {
      toast.error('画布未加载');
      return;
    }

    const clusters = state.clusters;
    const nodes = state.nodes;

    const selectedClusters = Array.from(selectedItems.clusterIds)
      .map(id => clusters.find(c => c.id === id))
      .filter((c): c is CanvasCluster => c != null);

    const selectedNodes = Array.from(selectedItems.nodeIds)
      .map(id => nodes.find(n => n.id === id))
      .filter((n): n is CanvasNode => n != null);

    const result = await performFormCluster(selectedClusters, selectedNodes, scope, state);
    if (!result) return;

    state.pushUndo(result.entry);
    setNewClusteredIslandId(result.newIslandId);
    setMenuPos(null);
    exitMarqueeMode();
    toast.success(`成簇成功（${selectedNodes.length} 个节点）`);
  }, [selectedItems, exitMarqueeMode]);

  // 批量删除
  const handleBatchDelete = useCallback(async () => {
    if (selectedItems.nodeIds.size === 0 && selectedItems.clusterIds.size === 0) return;

    const state = useCanvasStore.getState();
    const scope = state.scope;
    if (!scope) {
      toast.error('画布未加载');
      return;
    }

    const entry = await performBatchDelete(
      selectedItems.clusterIds,
      selectedItems.nodeIds,
      state.clusters,
      state.nodes,
      state.islands,
      scope,
      state,
    );
    if (!entry) return;

    state.pushUndo(entry);
    setMenuPos(null);
    exitMarqueeMode();
    toast.success(`删除成功（${selectedItems.clusterIds.size} 个簇，${selectedItems.nodeIds.size} 个节点）`);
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
