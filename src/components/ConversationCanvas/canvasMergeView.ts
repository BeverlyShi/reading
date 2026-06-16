/**
 * canvasMergeView.ts — 合并组「折叠 + 积木融合」纯逻辑（BEV-200 / 去重④呈现 BEV-204-A）
 *
 * 渲染前的一道折叠：一个合并组只渲染**主卡**一张（落主卡位），副卡不再单独画；主卡带 ×N、
 * 来源列表，正文是融合后的积木（主骨架 + 副独有挂载带来源标签 + 重复收起）。
 * 纯函数、不碰 DB、不改底层节点（软合并随时可拆）——便于单测，UI 只管照着渲染。
 */

import type { CanvasNode, CanvasCluster, Section, CanvasEdge } from '@/services/canvasService';

/** 合并组成员（来源列表用） */
export interface MergeMember {
  id: string;
  label: string;
  /** 出生批次序号（同书第几次提炼，1 起）；0 = 非提炼/未知批次 */
  batchOrdinal: number;
  isPrimary: boolean;
  /** 该成员所在簇的来源书（BEV-221，来自 cluster.sourceBookId）；追不到为 null */
  sourceBookId: string | null;
  /** 来源书名（BEV-221，已解析）；追不到为 null（来源列表紧凑显示用） */
  sourceBookTitle: string | null;
  /** 预格式化的来源标签（BEV-221）：「来自《书名》」(+ 同书多段「·第k次」)；来源缺失回落「来自第N次」/「另一处」 */
  sourceTag: string;
}

/** 融合后的一条积木：sourceTag 非空 = 副卡挂载来的（带来源标签）；null = 主骨架 */
export interface FusedSection {
  section: Section;
  sourceTag: string | null;
}

/** 合并卡的渲染元数据（挂在主卡上） */
export interface MergeMeta {
  /** ×N = 组内存活成员数 */
  count: number;
  /** 全部存活成员（主在前，其余按出生批次升序） */
  members: MergeMember[];
  /** 融合后的正文积木 */
  fused: FusedSection[];
}

export interface FoldResult {
  /** 折叠后要渲染的节点：独立节点 + 各组的主卡（副卡已隐去） */
  renderNodes: CanvasNode[];
  /** 主卡 id → 合并元数据（仅 ×N≥2 的组才有） */
  metaByPrimary: Map<string, MergeMeta>;
  /** 被折叠成员 id → 其合并组主卡 id（仅 ×N≥2 的组；主卡自身也映射到自身）。供连线重定向（BEV-224）。 */
  primaryByMember: Map<string, string>;
}

/** 簇（=出生批次）按 createdAt 升序编号：clusterId → 第几次（1 起）。 */
export function buildBatchOrdinals(clusters: CanvasCluster[]): Map<string, number> {
  const ord = new Map<string, number>();
  [...clusters]
    .sort((a, b) => a.createdAt - b.createdAt)
    .forEach((c, i) => ord.set(c.id, i + 1));
  return ord;
}

/**
 * 积木融合（BEV-200 §积木如何融合）：主积木为骨架原样保留；副积木逐个判——
 * 与主重复（下标在 dupByNode 里）→ 收起；独有 → 挂载 + 来源标签（取 member.sourceTag，
 * BEV-221 已预格式化成「来自《书名》」/ 兜底「来自第N次」）。绝不 AI 合成。
 * 本版按「块级」融合（list 的逐项并入等更细的归并留作后续细化）。
 */
export function fuseSections(
  primary: CanvasNode,
  secondaries: MergeMember[],
  nodeById: Map<string, CanvasNode>,
  dupByNode: Map<string, number[]>,
): FusedSection[] {
  const fused: FusedSection[] = (primary.detail?.sections ?? []).map(section => ({ section, sourceTag: null }));
  for (const m of secondaries) {
    const node = nodeById.get(m.id);
    const secs = node?.detail?.sections ?? [];
    if (secs.length === 0) continue;
    const dup = new Set(dupByNode.get(m.id) ?? []);
    secs.forEach((section, i) => {
      if (dup.has(i)) return; // 与主重复 → 收起
      fused.push({ section, sourceTag: m.sourceTag });
    });
  }
  return fused;
}

/**
 * 副卡来源标签（BEV-221）：有书名 → 「来自《书名》」；同一本书在本卡内贡献多段（ambiguous）时
 * 加「·第k次」消歧（k=组内该书第几段）。无书名（来源固化前的旧簇 / 来源书已删）→ 回落旧文案
 * 「来自第N次」/「另一处」，绝不崩。
 */
function formatSourceTag(title: string | null, perBookSeq: number, ambiguous: boolean, batchOrdinal: number): string {
  if (title) return ambiguous ? `来自《${title}》·第${perBookSeq}次` : `来自《${title}》`;
  return batchOrdinal > 0 ? `来自第${batchOrdinal}次` : '另一处';
}

/**
 * 折叠合并组：把同 merge_group_id（且组内 ≥2 张存活）的节点折成一张主卡，副卡隐去。
 * 主 = merge_is_primary 的那张（缺失则取组内最早出生的兜底）。独立节点 / 内容节点原样透传。
 * bookTitleById（BEV-221）：bookId→书名，用于副卡来源标签显「来自《书名》」；缺省空 Map → 回落旧文案。
 */
export function foldMergeGroups(
  nodes: CanvasNode[],
  clusters: CanvasCluster[],
  dupByNode: Map<string, number[]>,
  bookTitleById: Map<string, string> = new Map(),
): FoldResult {
  const ordinals = buildBatchOrdinals(clusters);
  const nodeById = new Map(nodes.map(n => [n.id, n]));
  // 簇 → 来源书（BEV-221：cluster.sourceBookId 由 ① 固化）
  const sourceBookByCluster = new Map(clusters.map(c => [c.id, c.sourceBookId]));

  // 按组聚拢（仅概念节点参与合并；content / 无组 节点直接透传）
  const groups = new Map<string, CanvasNode[]>();
  for (const n of nodes) {
    if (n.mergeGroupId && n.nodeType !== 'content') {
      const arr = groups.get(n.mergeGroupId) ?? [];
      arr.push(n);
      groups.set(n.mergeGroupId, arr);
    }
  }

  const foldedIds = new Set<string>();      // 被折叠（隐去或当主）的节点 id
  const primaryByGroup = new Map<string, CanvasNode>();
  const metaByPrimary = new Map<string, MergeMeta>();
  const primaryByMember = new Map<string, string>(); // 成员 id → 主卡 id（BEV-224 连线重定向）

  for (const [gid, members] of groups) {
    if (members.length < 2) continue; // 单成员组不算合并，按独立渲染
    const ordOf = (n: CanvasNode) => ordinals.get(n.birthBatchId ?? '') ?? 0;
    const sorted = [...members].sort((a, b) => ordOf(a) - ordOf(b) || a.createdAt - b.createdAt);
    const primary = members.find(n => n.mergeIsPrimary) ?? sorted[0];
    primaryByGroup.set(gid, primary);
    members.forEach(n => { foldedIds.add(n.id); primaryByMember.set(n.id, primary.id); });

    // 来源书解析 + 同书消歧（BEV-221）：先数每本书贡献几段，再按出生序给同书成员排「·第k次」
    const srcBookOf = (n: CanvasNode) => sourceBookByCluster.get(n.birthBatchId ?? '') ?? null;
    const bookCount = new Map<string, number>();
    for (const n of sorted) { const b = srcBookOf(n); if (b) bookCount.set(b, (bookCount.get(b) ?? 0) + 1); }
    const bookSeq = new Map<string, number>();

    const memberInfos: MergeMember[] = sorted.map(n => {
      const sourceBookId = srcBookOf(n);
      const title = sourceBookId ? (bookTitleById.get(sourceBookId) ?? null) : null;
      const ambiguous = !!sourceBookId && (bookCount.get(sourceBookId) ?? 0) >= 2;
      let seq = 0;
      if (sourceBookId) { seq = (bookSeq.get(sourceBookId) ?? 0) + 1; bookSeq.set(sourceBookId, seq); }
      return {
        id: n.id, label: n.label, batchOrdinal: ordOf(n), isPrimary: n.id === primary.id,
        sourceBookId, sourceBookTitle: title, sourceTag: formatSourceTag(title, seq, ambiguous, ordOf(n)),
      };
    });
    const secondaries = memberInfos.filter(m => !m.isPrimary);
    metaByPrimary.set(primary.id, {
      count: members.length,
      members: [memberInfos.find(m => m.isPrimary)!, ...secondaries],
      fused: fuseSections(primary, secondaries, nodeById, dupByNode),
    });
  }

  // 渲染列表：独立节点照旧；合并组只放主卡（保持其 clusterId / 位置）
  const renderNodes = nodes.filter(n => !foldedIds.has(n.id));
  for (const primary of primaryByGroup.values()) renderNodes.push(primary);

  return { renderNodes, metaByPrimary, primaryByMember };
}

/** 连线随合并走（BEV-224）后的一条边：保留原 edge（供样式/箭头/类型判定），附重定向后的端点与是否显示标签。 */
export interface RedirectedEdge {
  edge: CanvasEdge;
  /** 重定向后的起点 id（指向已折叠副卡的端点会被改写到其合并组主卡） */
  source: string;
  /** 重定向后的终点 id */
  target: string;
  /** 同终点 + 同关系的多条边里，仅一条显示标签（合并标签，避免叠成一坨） */
  showLabel: boolean;
}

/**
 * 连线随合并走（BEV-224）：把指向「已折叠副卡」的边两端重定向到其合并组主卡，并清理因此产生的噪音。
 * 纯函数，不碰 DB / React Flow：
 *  · 重定向：source/target 经 primaryByMember 映射（簇端点不在 map 里，天然不动）；
 *  · 去自环：两端落到同一主卡 → 丢弃；
 *  · 去重复线：同 起点|终点|关系类型 只留第一条；
 *  · 合并标签：仅对「两端皆 node 且有关系类型」的边，按 终点|关系类型 只让第一条 showLabel=true，
 *    其余 false；anchor 边（type=null）/ 簇朴素线一律 showLabel=true，绝不抑制用户手填标签。
 */
export function redirectEdgesToPrimary(
  edges: CanvasEdge[],
  primaryByMember: Map<string, string>,
): RedirectedEdge[] {
  const out: RedirectedEdge[] = [];
  const seenEdge = new Set<string>();   // 起点|终点|关系类型 → 去重复线
  const seenLabel = new Set<string>();  // 终点|关系类型 → 合并标签
  for (const e of edges) {
    const source = primaryByMember.get(e.sourceNodeId) ?? e.sourceNodeId;
    const target = primaryByMember.get(e.targetNodeId) ?? e.targetNodeId;
    if (source === target) continue; // 自环（两端被合进同一主卡）
    const rel = e.relationshipType ?? '';
    const edgeKey = `${source}|${target}|${rel}`;
    if (seenEdge.has(edgeKey)) continue; // 重复线
    seenEdge.add(edgeKey);

    const typed = e.sourceKind === 'node' && e.targetKind === 'node' && e.relationshipType != null;
    let showLabel = true;
    if (typed) {
      const labelKey = `${target}|${rel}`;
      showLabel = !seenLabel.has(labelKey);
      seenLabel.add(labelKey);
    }
    out.push({ edge: e, source, target, showLabel });
  }
  return out;
}
