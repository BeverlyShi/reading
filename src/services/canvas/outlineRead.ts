/**
 * canvas/outlineRead.ts — 大纲读取（大纲 2.0 · 阶段 3a）
 *
 * PRD 13.5 的三层供给里，除「环境线索一行」之外的两层原材料都从这里出：
 *   - **骨架档**（loadOutlineSkeleton）：章节、观点陈述 / 问题陈述、层级顺序、待整理区，
 *     外加每个节点的材料数 / 关系数 / 是否被用户改过——**不含任何材料正文**；
 *   - **详情档**（loadOutlineNodeDetails）：指定少量节点的完整材料与语义关系；
 *   - **轻量摘要**（loadOutlineDigest）：只有几个计数，供每轮 prompt 那一行存在性提示。
 *
 * 口径与执行器同源：章序走 order.islandOrder（order_index 事实源），章内走 clusterOrder，
 * 观点陈述取簇标题、未命名回退代表节点 label（同 canvasOutline 的 clusterTitle）。
 * 本层只读不写，返回领域对象；「给模型看的紧凑 JSON」是 agent 工具层的事，不在这里成文案。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { getOutlineVersion, topicScope } from './changeSetStore';
import { loadIslands } from './islands';
import { loadMaterialsByClusters } from './materials';
import { clusterOrder, islandOrder, isChapterIsland } from './order';
import { loadScope } from './read';
import { reprOf } from './repr';
import type {
  CanvasCluster, CanvasEdge, CanvasNode, ClusterNodeKind, MaterialRole, RelationshipType, Section,
} from './types';

// ── 对外形状 ───────────────────────────────────────────────────────────────────

/** 骨架档里的一个大纲节点：陈述句 + 便宜的元数据，没有正文。 */
export interface OutlineSkeletonNode {
  id: string;
  kind: ClusterNodeKind;
  /** 观点陈述 / 问题陈述（簇标题；未命名回退代表节点 label）。 */
  text: string;
  /** 材料条数（正文要靠详情档取）。 */
  materials: number;
  /** 语义关系条数（两端任一是本节点即计入）。 */
  relations: number;
  /** 用户改过陈述（风险重算的现成输入，也提示模型别轻易改写它）。 */
  userEdited?: boolean;
  children?: OutlineSkeletonNode[];
}

export interface OutlineSkeletonChapter {
  id: string;
  title: string;
  nodes: OutlineSkeletonNode[];
}

export interface OutlineSkeleton {
  topicId: string;
  /** 当前 projects.outline_version：提交计划时原样抄进 basedOnVersion。 */
  outlineVersion: number;
  chapters: OutlineSkeletonChapter[];
  /** 待整理区：inbox 哨兵岛下的节点 **∪** 未分到任何章节的顶层节点。 */
  inbox: OutlineSkeletonNode[];
}

/** 详情档里的一条材料。legacy=true 即取自旧卡的节点详情，不是 canvas_materials 行。 */
export interface OutlineMaterialView {
  id: string;
  /** 压平后的纯文本（文章生成等下游读它）。 */
  content: string;
  /** 材料的主题标题（积木的 title）；存量纯文本材料没有标题时缺省。 */
  title?: string;
  /**
   * 材料的积木结构：模型判断「新内容并入哪个主题、还是新开一条材料」时要看形态与内容，
   * 只给压平文本它就只能凭字面猜。存量 / 旧卡材料按文本积木返回。
   */
  block?: Section;
  role?: MaterialRole;
  legacy?: boolean;
}

export interface OutlineRelationView {
  /** out = 本节点指向对方；in = 对方指向本节点。 */
  direction: 'out' | 'in';
  type?: RelationshipType;
  label?: string;
  otherId: string;
  otherText: string;
}

export interface OutlineNodeDetail {
  id: string;
  kind: ClusterNodeKind;
  text: string;
  chapterId?: string;
  chapterTitle?: string;
  parentId?: string;
  userEdited?: boolean;
  materials: OutlineMaterialView[];
  relations: OutlineRelationView[];
}

/** 每轮 prompt 那一行存在性提示的原材料（只有计数，取数便宜）。 */
export interface OutlineDigest {
  topicId: string;
  outlineVersion: number;
  chapters: number;
  claims: number;
  questions: number;
  inbox: number;
  /** 最近一次已写入的变更时间（ms）；从未写过则缺省。 */
  updatedAt?: number;
}

// ── 内部：共用的装配 ───────────────────────────────────────────────────────────

/** 观点陈述：簇标题优先，未命名回退代表节点 label（同 canvasOutline.clusterTitle 口径）。 */
function statementOf(cluster: CanvasCluster, nodes: CanvasNode[]): string {
  const title = cluster.title?.trim();
  if (title) return title;
  const label = reprOf(cluster, nodes).nodeLabels[0]?.trim();
  return label || '（未命名）';
}

/**
 * 端点落在簇上的关系计数（节点级旧连线不算：大纲 2.0 的关系挂在观点上）。
 * 画布卡底「N 条关系」入口（PRD 12.4）与大纲骨架档共用此口径——两处数字必须一致。
 */
export function relationCountsOf(edges: CanvasEdge[]): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const edge of edges) {
    if (edge.sourceKind === 'cluster') bump(edge.sourceNodeId);
    if (edge.targetKind === 'cluster') bump(edge.targetNodeId);
  }
  return counts;
}

/**
 * 骨架档：一次读齐章 / 节点 / 计数。**不返回任何材料正文**——那是详情档的事，
 * 骨架每次提炼都要读，带上正文等于每次把整个大纲灌进上下文（PRD 13.5）。
 */
export async function loadOutlineSkeleton(topicId: string): Promise<OutlineSkeleton> {
  const scope = topicScope(topicId);
  const [outlineVersion, islands, canvas] = await Promise.all([
    getOutlineVersion(topicId),
    loadIslands(scope),
    loadScope(scope),
  ]);
  const clusters = canvas.clusters;
  const materials = await loadMaterialsByClusters(clusters.map(c => c.id));

  const materialCount = new Map<string, number>();
  for (const material of materials) {
    materialCount.set(material.clusterId, (materialCount.get(material.clusterId) ?? 0) + 1);
  }
  const relationCount = relationCountsOf(canvas.edges);

  const childrenOf = new Map<string, CanvasCluster[]>();
  const byId = new Map(clusters.map(c => [c.id, c]));
  for (const cluster of clusters) {
    const parentId = cluster.parentClusterId;
    // 指向已删簇视为悬空 → 按顶层处理（同建树链路的容错口径）
    if (!parentId || !byId.has(parentId)) continue;
    const arr = childrenOf.get(parentId) ?? [];
    arr.push(cluster);
    childrenOf.set(parentId, arr);
  }

  const nodeOf = (cluster: CanvasCluster): OutlineSkeletonNode => {
    const children = (childrenOf.get(cluster.id) ?? []).slice().sort(clusterOrder);
    return {
      id: cluster.id,
      kind: cluster.nodeKind ?? 'claim',
      text: statementOf(cluster, canvas.nodes),
      materials: materialCount.get(cluster.id) ?? 0,
      relations: relationCount.get(cluster.id) ?? 0,
      ...(cluster.userEdited ? { userEdited: true } : {}),
      // 深度不压平：大纲就是层级本身，压平会让「挂在谁下面」在模型眼里消失
      ...(children.length > 0 ? { children: children.map(nodeOf) } : {}),
    };
  };

  const islandById = new Map(islands.map(i => [i.id, i]));
  const tops = clusters.filter(c => !c.parentClusterId || !byId.has(c.parentClusterId));
  const topsByIsland = new Map<string, CanvasCluster[]>();
  const loose: CanvasCluster[] = [];
  for (const cluster of tops) {
    const island = cluster.islandId ? islandById.get(cluster.islandId) : undefined;
    // 未分组 / 悬空岛 / inbox 岛都归待整理区：模型只需要知道「它还没安家」
    if (!island || !isChapterIsland(island)) {
      loose.push(cluster);
      continue;
    }
    const arr = topsByIsland.get(island.id) ?? [];
    arr.push(cluster);
    topsByIsland.set(island.id, arr);
  }

  const chapters: OutlineSkeletonChapter[] = islands
    .filter(isChapterIsland)
    .slice()
    .sort(islandOrder)
    .map(island => ({
      id: island.id,
      title: island.title?.trim() || '（未命名章节）',
      nodes: (topsByIsland.get(island.id) ?? []).slice().sort(clusterOrder).map(nodeOf),
    }));

  return {
    topicId,
    outlineVersion,
    chapters,
    inbox: loose.sort(clusterOrder).map(nodeOf),
  };
}

/**
 * 旧卡兼容：没有 canvas_materials 行的簇，材料正文仍散在节点详情里（读取口径同渲染层）。
 * 导出供侧栏展开材料复用——两处各写一遍迟早漂移。
 */
export function legacyMaterialsOf(cluster: CanvasCluster, nodes: CanvasNode[]): OutlineMaterialView[] {
  return nodes
    .filter(node => node.clusterId === cluster.id && node.nodeType !== 'content')
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(node => {
      const parts = [node.label.trim()];
      const detail = node.detail;
      if (detail?.summary?.trim()) parts.push(detail.summary.trim());
      for (const section of detail?.sections ?? []) {
        const body = sectionText(section);
        if (body) parts.push(section.title ? `${section.title}：${body}` : body);
      }
      return { id: node.id, content: parts.filter(Boolean).join('\n'), legacy: true };
    })
    .filter(item => item.content);
}

/** 积木 → 一行可读文本（详情档只要正文，不要版式）。 */
function sectionText(section: Section): string {
  switch (section.type) {
    case 'text':
    case 'quote':
      return section.body.trim();
    case 'list':
      return section.items.filter(Boolean).join('；');
    case 'table':
      return section.rows.map(row => row.filter(Boolean).join(' | ')).join('；');
    case 'timeline':
      return section.items.map(item => (item.time ? `${item.time} ${item.label}` : item.label)).join(' → ');
    default:
      return '';
  }
}

/**
 * 详情档：指定节点的完整材料与语义关系。
 * 只在三种情况读（补材料前查重 / 融合前读原文 / 陈述比对拿不准），条数由调用方把关。
 * 查不到的 id 直接不出现在结果里——调用方据此告诉模型「这几个 id 没找到」。
 */
export async function loadOutlineNodeDetails(
  topicId: string,
  nodeIds: string[],
): Promise<OutlineNodeDetail[]> {
  if (nodeIds.length === 0) return [];
  const scope = topicScope(topicId);
  const [islands, canvas] = await Promise.all([loadIslands(scope), loadScope(scope)]);
  const byId = new Map(canvas.clusters.map(c => [c.id, c]));
  const wanted = nodeIds.filter(id => byId.has(id));
  if (wanted.length === 0) return [];
  const materials = await loadMaterialsByClusters(wanted);
  const islandById = new Map(islands.map(i => [i.id, i]));

  const materialsByCluster = new Map<string, OutlineMaterialView[]>();
  for (const material of materials) {
    const arr = materialsByCluster.get(material.clusterId) ?? [];
    arr.push({
      id: material.id,
      content: material.content,
      ...(material.block?.title ? { title: material.block.title } : {}),
      ...(material.block ? { block: material.block } : {}),
      ...(material.role ? { role: material.role } : {}),
    });
    materialsByCluster.set(material.clusterId, arr);
  }

  /** 章节归属：子簇随父簇，一路上溯到顶层。 */
  const chapterOf = (cluster: CanvasCluster): string | null => {
    let current: CanvasCluster | undefined = cluster;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.islandId) return current.islandId;
      current = current.parentClusterId ? byId.get(current.parentClusterId) : undefined;
    }
    return null;
  };

  return wanted.map(id => {
    const cluster = byId.get(id)!;
    const own = materialsByCluster.get(id) ?? [];
    const islandId = chapterOf(cluster);
    const island = islandId ? islandById.get(islandId) : undefined;
    const relations: OutlineRelationView[] = [];
    for (const edge of canvas.edges) {
      const outgoing = edge.sourceKind === 'cluster' && edge.sourceNodeId === id;
      const incoming = edge.targetKind === 'cluster' && edge.targetNodeId === id;
      if (!outgoing && !incoming) continue;
      const otherId = outgoing ? edge.targetNodeId : edge.sourceNodeId;
      const other = byId.get(otherId);
      relations.push({
        direction: outgoing ? 'out' : 'in',
        ...(edge.relationshipType ? { type: edge.relationshipType } : {}),
        ...(edge.relationshipLabel ? { label: edge.relationshipLabel } : {}),
        otherId,
        otherText: other ? statementOf(other, canvas.nodes) : '（已不在本主题）',
      });
    }
    return {
      id,
      kind: cluster.nodeKind ?? 'claim',
      text: statementOf(cluster, canvas.nodes),
      ...(island ? { chapterId: island.id, chapterTitle: island.title } : {}),
      ...(cluster.parentClusterId ? { parentId: cluster.parentClusterId } : {}),
      ...(cluster.userEdited ? { userEdited: true } : {}),
      // 旧卡没有 canvas_materials 行，正文散在节点详情里；两者不并列，有新表就以新表为准
      materials: own.length > 0 ? own : legacyMaterialsOf(cluster, canvas.nodes),
      relations,
    };
  });
}

/** 最近一次已写入大纲的变更时间（ms）；没写过 / 非 Tauri → undefined。 */
async function lastAppliedAt(topicId: string): Promise<number | undefined> {
  if (!isTauri()) return undefined;
  try {
    const db = await getDb();
    const rows = await db.select<Array<{ last_at: number | null }>>(
      `SELECT MAX(created_at) AS last_at FROM canvas_change_sets
        WHERE topic_id = ? AND status = 'applied'`,
      [topicId],
    );
    return rows[0]?.last_at ?? undefined;
  } catch (e) {
    console.warn('[canvas] 读取大纲最近变更时间失败:', e);
    return undefined;
  }
}

/**
 * 轻量摘要：每轮 prompt 只用得上这几个数（章数 / 观点数 / 问题数 / 待整理数 / 版本号）。
 * 不读材料、不读关系——那一行提示不需要它们，而这条路径每一轮提问都会走一次。
 */
export async function loadOutlineDigest(topicId: string): Promise<OutlineDigest> {
  const scope = topicScope(topicId);
  const [outlineVersion, islands, canvas, updatedAt] = await Promise.all([
    getOutlineVersion(topicId),
    loadIslands(scope),
    loadScope(scope),
    lastAppliedAt(topicId),
  ]);
  const islandById = new Map(islands.map(i => [i.id, i]));
  let claims = 0;
  let questions = 0;
  let inbox = 0;
  for (const cluster of canvas.clusters) {
    if ((cluster.nodeKind ?? 'claim') === 'question') questions += 1;
    else claims += 1;
    if (cluster.parentClusterId) continue;
    const island = cluster.islandId ? islandById.get(cluster.islandId) : undefined;
    if (!island || !isChapterIsland(island)) inbox += 1;
  }
  return {
    topicId,
    outlineVersion,
    chapters: islands.filter(isChapterIsland).length,
    claims,
    questions,
    inbox,
    ...(updatedAt ? { updatedAt } : {}),
  };
}
