/**
 * mindmapStore.ts（V2 重写）
 * 新脑图系统的 Zustand Store
 *
 * 核心职责：
 * - 持有内存中的节点树（NewMindmapNode[]）
 * - 管理流水线进度状态（phase1/phase2）
 * - 管理已读章节集合（readChapters）
 * - 暴露展示条件判断：canShowChapter()
 * - 暴露用户编辑操作（editNode / deleteNode / toggleLock）
 */

import { create } from 'zustand';
import {
  getNewNodes,
  getReadChapters,
  getMmBookStatus,
  getNodeIdsWithSentences,
  updateNodeLabel,
  softDeleteNode,
  toggleNodeLock as dbToggleNodeLock,
} from '@/services/mindmapServiceV2';
import { normalizeHref } from '@/utils/hrefUtils';
import type { NewMindmapNode, MmBookStatus, NodeSentenceRow } from '@/types/mindmap';

// ── Store Interface ───────────────────────────────────────────────────────────

interface MindmapStore {
  bookId: string | null;

  /** 内存中的全部未删除节点（来自 mm_nodes）*/
  nodes: NewMindmapNode[];

  /** 书籍处理状态（来自 mm_book_status）*/
  bookStatus: MmBookStatus | null;

  /** 已读章节 href 集合（normalizeHref 后的值）*/
  readChapters: Set<string>;

  /** 有原文引用的节点 ID 集合（用于大纲视觉区分）*/
  nodeIdsWithSentences: Set<string>;

  /** 脑图面板是否打开 */
  panelOpen: boolean;

  /** 阶段二 Worker 是否正在运行 */
  isAnalysisRunning: boolean;

  /** 阶段一进度 */
  phase1Progress: { done: number; total: number } | null;

  /** 阶段二进度 */
  phase2Progress: { done: number; total: number } | null;

  // ── Actions ────────────────────────────────────────────────────────────────

  /** 初始化：从 DB 加载节点 + 已读章节 + 处理状态 */
  loadMindmap: (bookId: string) => Promise<void>;

  togglePanel: () => void;
  setPanelOpen: (open: boolean) => void;

  /** Worker 完成一章后，将新节点合并到内存树 */
  mergeChapterNodes: (nodes: NewMindmapNode[], nodeSentences: NodeSentenceRow[]) => void;

  /** 阶段一进度更新（由 useBookImportPipeline 调用）*/
  setPhase1Progress: (p: { done: number; total: number }) => void;

  /** 阶段二进度更新（由 useBookImportPipeline 调用）*/
  setPhase2Progress: (p: { done: number; total: number }) => void;

  /** Worker 全部完成后调用 */
  setPhase2Done: () => void;

  /** 设置 Worker 运行状态 */
  setIsAnalysisRunning: (running: boolean) => void;

  /** 某章节被标记为已读时调用 */
  markChapterRead: (chapterHref: string) => void;

  /**
   * 判断某章节是否满足脑图展示条件：
   * 该章有节点（phase2 已处理）AND 该章已读（30秒停留）
   */
  canShowChapter: (chapterHref: string) => boolean;

  // ── 用户编辑 ──────────────────────────────────────────────────────────────

  userEditNode: (id: string, label: string) => Promise<void>;
  userDeleteNode: (id: string) => Promise<void>;
  toggleNodeLock: (id: string) => Promise<void>;
}

// ── Store ─────────────────────────────────────────────────────────────────────

export const useMindmapStore = create<MindmapStore>((set, get) => ({
  bookId: null,
  nodes: [],
  bookStatus: null,
  readChapters: new Set(),
  nodeIdsWithSentences: new Set(),
  panelOpen: false,
  isAnalysisRunning: false,
  phase1Progress: null,
  phase2Progress: null,

  // ── Panel ─────────────────────────────────────────────────────────────────

  togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),
  setPanelOpen: (open) => set({ panelOpen: open }),

  // ── Load ──────────────────────────────────────────────────────────────────

  loadMindmap: async (bookId) => {
    set({
      bookId,
      nodes: [],
      bookStatus: null,
      readChapters: new Set(),
      isAnalysisRunning: false,
      phase1Progress: null,
      phase2Progress: null,
    });

    try {
      // 核心数据：任何一个失败都要感知
      const [nodes, readChapters, bookStatus] = await Promise.all([
        getNewNodes(bookId),
        getReadChapters(bookId),
        getMmBookStatus(bookId),
      ]);

      const normalizedReadChapters = new Set(readChapters);
      readChapters.forEach((href) => normalizedReadChapters.add(normalizeHref(href)));

      set({ nodes, readChapters: normalizedReadChapters, bookStatus });

      // 视觉辅助数据：失败时降级为空 Set，不阻断节点渲染
      try {
        const nodeIdsWithSentences = await getNodeIdsWithSentences(bookId);
        set({ nodeIdsWithSentences });
      } catch (err) {
        console.error('[mindmapStore] getNodeIdsWithSentences 失败:', err);
      }

      // 恢复 phase2 进度显示（断点续跑时）
      if (bookStatus?.phase2Progress && !bookStatus.phase2Done) {
        set({ phase2Progress: bookStatus.phase2Progress });
      }
    } catch (err) {
      console.error('[mindmapStore] loadMindmap 失败:', err);
    }
  },

  // ── 流水线回调 ────────────────────────────────────────────────────────────

  mergeChapterNodes: (newNodes, _nodeSentences) => {
    // 将新节点合并到内存树（同 id 的节点以新的为准，新增的 append）
    set((s) => {
      const existingIds = new Set(s.nodes.map((n) => n.id));
      const toAdd = newNodes.filter((n) => !existingIds.has(n.id));
      const updated = s.nodes.map((existing) => {
        const replacement = newNodes.find((n) => n.id === existing.id);
        return replacement ?? existing;
      });
      return { nodes: [...updated, ...toAdd] };
    });
  },

  setPhase1Progress: (p) => set({ phase1Progress: p }),

  setPhase2Progress: (p) => set({ phase2Progress: p }),

  setPhase2Done: () =>
    set((s) => ({
      bookStatus: s.bookStatus
        ? { ...s.bookStatus, phase2Done: true }
        : null,
      isAnalysisRunning: false,
    })),

  setIsAnalysisRunning: (running) => set({ isAnalysisRunning: running }),

  markChapterRead: (chapterHref) => {
    const normalized = normalizeHref(chapterHref);
    set((s) => {
      const next = new Set(s.readChapters);
      next.add(normalized);
      next.add(chapterHref); // 同时存原始值，避免格式差异
      return { readChapters: next };
    });
  },

  // ── 展示条件判断 ──────────────────────────────────────────────────────────

  canShowChapter: (chapterHref) => {
    const { nodes, readChapters } = get();
    const normalized = normalizeHref(chapterHref);

    // 该章是否有节点（AI 已处理）
    const hasNodes = nodes.some(
      (n) =>
        n.nodeType === 'core_argument' &&
        (normalizeHref(n.chapterRef ?? '') === normalized ||
          n.chapterRef === chapterHref),
    );

    // 该章是否已读
    const isRead =
      readChapters.has(normalized) || readChapters.has(chapterHref);

    return hasNodes && isRead;
  },

  // ── 用户编辑 ──────────────────────────────────────────────────────────────

  userEditNode: async (id, label) => {
    await updateNodeLabel(id, label);
    set((s) => ({
      nodes: s.nodes.map((n) =>
        n.id === id
          ? { ...n, label, nodeSource: 'user' as const, updatedAt: Date.now() }
          : n,
      ),
    }));
  },

  userDeleteNode: async (id) => {
    const { bookId, nodes } = get();
    if (!bookId) return;
    await softDeleteNode(id, bookId);
    // 从内存中移除该节点及所有子孙节点
    const deletedIds = new Set<string>();
    const queue = [id];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      deletedIds.add(cur);
      nodes.filter((n) => n.parentId === cur).forEach((c) => queue.push(c.id));
    }
    set((s) => ({ nodes: s.nodes.filter((n) => !deletedIds.has(n.id)) }));
  },

  toggleNodeLock: async (id) => {
    const node = get().nodes.find((n) => n.id === id);
    if (!node) return;
    const newLocked = !node.isLocked;
    await dbToggleNodeLock(id, newLocked);
    set((s) => ({
      nodes: s.nodes.map((n) => (n.id === id ? { ...n, isLocked: newLocked } : n)),
    }));
  },
}));

// 开发调试
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as any).__mindmapStore = useMindmapStore;
}
