/**
 * canvasStore.ts — 对话驱动画布（BEV-113 / C1 BEV-118）内存层
 *
 * 持有当前书的 clusters / nodes / edges，落库委托给 canvasService。
 * C1 实现：loadCanvas + addCluster；C2/C3 的位置更新、删簇、加边后续接入。
 */

import { create } from 'zustand';
import * as svc from '@/services/canvasService';
import type { CanvasCluster, CanvasNode, CanvasEdge } from '@/services/canvasService';

interface CanvasStore {
  bookId: string | null;
  clusters: CanvasCluster[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  loading: boolean;

  /** 载入某本书的画布数据 */
  loadCanvas: (bookId: string) => Promise<void>;
  /** 原子写入一个簇及其节点、簇内边，并更新内存 */
  addCluster: (cluster: CanvasCluster, nodes: CanvasNode[], edges: CanvasEdge[]) => Promise<void>;
  /** 清空内存（切书时用） */
  reset: () => void;
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
  bookId: null,
  clusters: [],
  nodes: [],
  edges: [],
  loading: false,

  loadCanvas: async (bookId) => {
    set({ loading: true, bookId });
    const data = await svc.loadCanvas(bookId);
    // 防止并发切书时旧数据覆盖：只有仍是当前 bookId 才写入
    if (get().bookId === bookId) {
      set({ clusters: data.clusters, nodes: data.nodes, edges: data.edges, loading: false });
    }
  },

  addCluster: async (cluster, nodes, edges) => {
    await svc.insertCluster(cluster, nodes, edges);
    set(state => ({
      clusters: [...state.clusters, cluster],
      nodes: [...state.nodes, ...nodes],
      edges: [...state.edges, ...edges],
    }));
  },

  reset: () => set({ bookId: null, clusters: [], nodes: [], edges: [] }),
}));
