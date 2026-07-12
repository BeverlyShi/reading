/**
 * marqueeLogic — 框选纯逻辑（BEV-338 拆分）
 *
 * 职责：几何判定 + 落库序列构造 + 撤销快照。纯函数，无 React/useReactFlow 依赖。
 */

import { toast } from 'sonner';
import { createUndoEntry } from '@/services/canvasUndo';
import * as svc from '@/services/canvasService';
import type { CanvasCluster, CanvasNode, CanvasIsland } from '@/services/canvasService';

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

/** 判定两个矩形是否相交（选框与节点） */
export function rectsIntersect(box1: DOMRect, box2: MarqueeBox): boolean {
  return !(
    box1.right < box2.x
    || box1.left > box2.x + box2.width
    || box1.bottom < box2.y
    || box1.top > box2.y + box2.height
  );
}

/** 判定矩形是否完全包含（多节点簇判定） */
export function rectContains(box1: MarqueeBox, box2: DOMRect): boolean {
  return (
    box1.x <= box2.left
    && box1.x + box1.width >= box2.right
    && box1.y <= box2.top
    && box1.y + box1.height >= box2.bottom
  );
}

/** 成簇：返回 { entry, newIslandId } 或 null */
export async function performFormCluster(
  selectedClusters: CanvasCluster[],
  selectedNodes: CanvasNode[],
  scope: { kind: string; id: string },
  state: any,
): Promise<{ entry: ReturnType<typeof createUndoEntry>; newIslandId: string } | null> {
  if (selectedClusters.length === 0 && selectedNodes.length === 0) return null;

  try {
    const snapshotClusters = selectedClusters.map(c => ({ ...c }));
    const snapshotNodes = selectedNodes.map(n => ({ ...n }));
    const snapshotIslands = selectedClusters
      .map(c => state.islands.find((i: any) => i.id === c.islandId))
      .filter((i: any): i is CanvasIsland => i != null)
      .map((i: any) => ({ ...i }));

    const newIslandId = crypto.randomUUID();
    const newClusterId = crypto.randomUUID();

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

    await svc.insertIsland(newIsland);
    await svc.insertCluster(newCluster, migratedNodes, []);

    for (const cluster of selectedClusters) {
      await svc.deleteCluster(cluster.id);
    }

    for (const island of snapshotIslands) {
      const remaining = state.clusters.filter(
        (c: CanvasCluster) => c.islandId === island.id && !selectedClusters.some(sc => sc.id === c.id),
      );
      if (remaining.length === 0) {
        await svc.deleteIsland(island.id);
      }
    }

    await state.loadScope(scope);

    const entry = createUndoEntry(
      '成簇',
      async () => {
        const s = state;
        for (const island of snapshotIslands) {
          await svc.insertIsland(island);
        }
        for (const cluster of snapshotClusters) {
          const clusterNodes = snapshotNodes.filter(n => n.clusterId === cluster.id);
          await svc.insertCluster(cluster, clusterNodes, []);
        }
        await svc.deleteIsland(newIslandId);
        await s.loadScope(scope);
      },
      async () => {
        const s = state;
        await svc.insertIsland(newIsland);
        await svc.insertCluster(newCluster, migratedNodes, []);
        for (const island of snapshotIslands) {
          await svc.deleteIsland(island.id);
        }
        await s.loadScope(scope);
      },
    );

    return { entry, newIslandId };
  } catch (err) {
    console.error('[marquee] 成簇失败:', err);
    toast.error(`成簇失败：${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** 批量删除：返回撤销栈条目 */
export async function performBatchDelete(
  selectedClusterIds: Set<string>,
  selectedNodeIds: Set<string>,
  clusters: CanvasCluster[],
  nodes: CanvasNode[],
  islands: any[],
  scope: { kind: string; id: string },
  state: any,
): Promise<ReturnType<typeof createUndoEntry> | null> {
  if (selectedClusterIds.size === 0 && selectedNodeIds.size === 0) return null;

  try {
    const snapshotClusters = Array.from(selectedClusterIds)
      .map(id => clusters.find(c => c.id === id))
      .filter((c): c is CanvasCluster => c != null)
      .map(c => ({ ...c }));

    const snapshotNodes = snapshotClusters
      .flatMap(c => nodes.filter(n => n.clusterId === c.id))
      .map(n => ({ ...n }));

    const snapshotIslands = snapshotClusters
      .map(c => islands.find(i => i.id === c.islandId))
      .filter((i): i is any => i != null)
      .map(i => ({ ...i }));

    const deletedIslands = new Set<string>();

    for (const clusterId of selectedClusterIds) {
      await svc.deleteCluster(clusterId);
    }

    for (const island of snapshotIslands) {
      const remaining = clusters.filter(
        c => c.islandId === island.id && !selectedClusterIds.has(c.id),
      );
      if (remaining.length === 0) {
        await svc.deleteIsland(island.id);
        deletedIslands.add(island.id);
      }
    }

    await state.loadScope(scope);

    const clusterCount = selectedClusterIds.size;
    const nodeCount = selectedNodeIds.size;

    const entry = createUndoEntry(
      `删除 ${clusterCount} 个簇（${nodeCount} 个节点）`,
      async () => {
        const s = state;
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
        const s = state;
        for (const clusterId of selectedClusterIds) {
          await svc.deleteCluster(clusterId);
        }
        for (const islandId of deletedIslands) {
          await svc.deleteIsland(islandId);
        }
        await s.loadScope(scope);
      },
    );

    return entry;
  } catch (err) {
    console.error('[marquee] 批量删除失败:', err);
    toast.error(`批量删除失败：${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
