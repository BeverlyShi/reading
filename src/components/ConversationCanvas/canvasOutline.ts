/**
 * canvasOutline.ts — 写作大纲投影（BEV-268 · 群岛结构的派生视图）
 *
 * 把群岛结构投影成线性写作大纲：岛 = 章(H1) / 顶层主题簇 = 节(H2) / 子簇 = 子论点(H3·压平)。
 * 纯函数、零 UI、零网络、可单测——大纲不是「被生成」的产物，而是群岛结构的「实时投影」。
 * UI 层（OutlineSidebar）只 useMemo(buildOutline(...))，store 一变即重算 → 打开即最新。
 *
 * 排序（大纲 2.0 阶段 2a 起，事实源在 services/canvas/order.ts）：
 *   - 章（岛）：按 `canvas_islands.order_index`；岛坐标只管画布布局 → 拖岛不再改章节顺序。
 *     inbox 哨兵岛不进章节序（本阶段还不创建，先容忍其存在）。
 *   - 节 / 子论点：按 `sort_key`，缺失回退 createdAt（与 buildClusterForest / 岛内布局同口径）。
 * 压平（方案 A）：子簇可任意深度嵌套，本期不忠实跟随——所有后代子簇统一压成 level 3。
 * 兜底：空岛跳过；未分组顶层簇（islandId = null，含「识别中」）不进正文、计入 unassignedCount；
 *       未命名簇用代表节点 label 兜底（复用 reprOf）。
 */

import { buildClusterForest, type ClusterTreeNode } from './canvasTree';
import { reprOf } from '../../services/canvas/repr';
import { islandOrder, isChapterIsland, clusterOrder } from '../../services/canvas/order';
import type {
  CanvasCluster, CanvasIsland, CanvasNode, ClusterNodeKind,
} from '../../services/canvasService';

/** 大纲条目：节（顶层簇）或子论点（子簇，已压平）。 */
export interface OutlineItem {
  id: string;
  title: string;
  /** 2 = 节（顶层主题簇）；3 = 子论点（子簇，不论真实深度统一压成 3） */
  level: 2 | 3;
}

/** 大纲一章 = 一个岛。 */
export interface OutlineChapter {
  islandId: string;
  title: string;
  items: OutlineItem[];
}

export interface Outline {
  chapters: OutlineChapter[];
  /** 未分到任何岛的顶层主题簇数（islandId = null / 悬空岛）→ 不进正文，仅供顶部提示。 */
  unassignedCount: number;
}

/** 簇标题：未命名 → 代表节点 label 兜底 → '未命名'。 */
function clusterTitle(c: CanvasCluster, nodes: CanvasNode[]): string {
  const t = c.title?.trim();
  if (t) return t;
  const label = reprOf(c, nodes).nodeLabels[0]?.trim();
  return label || '未命名';
}

/**
 * 群岛结构 → 写作大纲。纯函数、确定性、重跑稳定。
 * @param islands  本镜头的岛
 * @param clusters 本镜头的全部簇（顶层 + 多级子簇）
 * @param nodes    本镜头的节点（仅用于未命名簇的兜底命名）
 */
export function buildOutline(
  islands: CanvasIsland[],
  clusters: CanvasCluster[],
  nodes: CanvasNode[],
): Outline {
  const islandIds = new Set(islands.map(i => i.id));
  const byId = new Map(clusters.map(c => [c.id, c]));

  // 顶层主题簇按岛分组（子簇随父簇、不单独挂岛）；未分组的只计数
  const topByIsland = new Map<string, CanvasCluster[]>();
  let unassignedCount = 0;
  for (const c of clusters) {
    if (c.parentClusterId != null) continue; // 只看顶层簇
    if (c.islandId && islandIds.has(c.islandId)) {
      const arr = topByIsland.get(c.islandId);
      if (arr) arr.push(c); else topByIsland.set(c.islandId, [c]);
    } else {
      unassignedCount++; // 未分组 / 悬空岛
    }
  }

  // 全量森林（roots = 全部顶层簇，children 为多级子树，已按 createdAt 排序、切环）
  const rootById = new Map(buildClusterForest(clusters).map(r => [r.id, r]));

  const chapters: OutlineChapter[] = [];
  for (const island of islands.filter(isChapterIsland).sort(islandOrder)) {
    const tops = (topByIsland.get(island.id) ?? []).slice().sort(clusterOrder);
    if (tops.length === 0) continue; // 空岛跳过

    const items: OutlineItem[] = [];
    for (const top of tops) {
      items.push({ id: top.id, title: clusterTitle(top, nodes), level: 2 });
      const root = rootById.get(top.id);
      if (root) {
        // DFS 所有后代子簇，全部压平到 level 3（方案 A），顺序随森林（createdAt）
        const walk = (n: ClusterTreeNode): void => {
          for (const child of n.children) {
            const c = byId.get(child.id);
            if (c) items.push({ id: child.id, title: clusterTitle(c, nodes), level: 3 });
            walk(child);
          }
        };
        walk(root);
      }
    }
    chapters.push({ islandId: island.id, title: island.title?.trim() || '未命名岛', items });
  }

  return { chapters, unassignedCount };
}

// ── 研究侧栏大纲（大纲 2.0 · 阶段 3b）─────────────────────────────────────────
// 与上面的线性投影（buildOutline）并存但口径不同：侧栏要的是**不压平的层级** +
// 观点/问题形态 + 独立的待整理区，与 services/canvas/outlineRead 的骨架档同源
// （章序 islandOrder、章内 clusterOrder、陈述句取簇标题、待整理区 = inbox 岛 ∪ 无岛）。

/** 侧栏大纲的一行：观点或问题，层级忠实保留（不压平）。 */
export interface SidebarOutlineNode {
  id: string;
  kind: ClusterNodeKind;
  /** 观点陈述 / 问题陈述 */
  title: string;
  children: SidebarOutlineNode[];
}

/** 侧栏大纲一章 = 一个正式章节岛（inbox 哨兵岛不在此列）。 */
export interface SidebarOutlineChapter {
  islandId: string;
  title: string;
  nodes: SidebarOutlineNode[];
}

export interface SidebarOutline {
  chapters: SidebarOutlineChapter[];
  /** 待整理区：inbox 哨兵岛下的顶层簇 ∪ 未分到任何章节的顶层簇（含悬空岛）。 */
  inbox: SidebarOutlineNode[];
}

/**
 * 群岛结构 → 研究侧栏大纲。纯函数、零 IO，store 一变即重算。
 * @param islands  本镜头的岛（含 inbox 哨兵岛）
 * @param clusters 本镜头的全部簇（顶层 + 多级子簇）
 * @param nodes    本镜头的节点（仅用于未命名簇的兜底命名）
 */
export function buildSidebarOutline(
  islands: CanvasIsland[],
  clusters: CanvasCluster[],
  nodes: CanvasNode[],
): SidebarOutline {
  const byId = new Map(clusters.map(c => [c.id, c]));
  const islandById = new Map(islands.map(i => [i.id, i]));
  const rootById = new Map(buildClusterForest(clusters).map(r => [r.id, r]));

  const toNode = (tree: ClusterTreeNode): SidebarOutlineNode | null => {
    const c = byId.get(tree.id);
    if (!c) return null;
    return {
      id: c.id,
      kind: c.nodeKind ?? 'claim',
      title: clusterTitle(c, nodes),
      children: tree.children.map(toNode).filter((n): n is SidebarOutlineNode => n != null),
    };
  };

  // 顶层簇按岛分组；岛缺失 / 悬空 / 是 inbox 哨兵岛 → 一律归待整理区（同 outlineRead 骨架档口径）
  const topsByIsland = new Map<string, CanvasCluster[]>();
  const loose: CanvasCluster[] = [];
  for (const c of clusters) {
    const parentId = c.parentClusterId;
    if (parentId && byId.has(parentId)) continue; // 子簇随父簇，不单独归位
    const island = c.islandId ? islandById.get(c.islandId) : undefined;
    if (!island || !isChapterIsland(island)) { loose.push(c); continue; }
    const arr = topsByIsland.get(island.id);
    if (arr) arr.push(c); else topsByIsland.set(island.id, [c]);
  }

  const nodesOf = (tops: CanvasCluster[]): SidebarOutlineNode[] => tops
    .slice()
    .sort(clusterOrder)
    .map(c => rootById.get(c.id))
    .map(tree => (tree ? toNode(tree) : null))
    .filter((n): n is SidebarOutlineNode => n != null);

  const chapters = islands
    .filter(isChapterIsland)
    .slice()
    .sort(islandOrder)
    .map(island => ({
      islandId: island.id,
      title: island.title?.trim() || '未命名章节',
      nodes: nodesOf(topsByIsland.get(island.id) ?? []),
    }));

  return { chapters, inbox: nodesOf(loose) };
}

/** 大纲 → 标准 Markdown（# 章 / ## 节 / ### 子论点）。章间空行。 */
export function outlineToMarkdown(outline: Outline): string {
  const lines: string[] = [];
  for (const ch of outline.chapters) {
    lines.push(`# ${ch.title}`);
    for (const it of ch.items) lines.push(`${it.level === 2 ? '##' : '###'} ${it.title}`);
    lines.push('');
  }
  return lines.join('\n').replace(/\n+$/, '') + '\n';
}
