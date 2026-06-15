/**
 * canvasMergeView.ts — 合并组「折叠 + 积木融合」纯逻辑（BEV-200 / 去重④呈现 BEV-204-A）
 *
 * 渲染前的一道折叠：一个合并组只渲染**主卡**一张（落主卡位），副卡不再单独画；主卡带 ×N、
 * 来源列表，正文是融合后的积木（主骨架 + 副独有挂载带来源标签 + 重复收起）。
 * 纯函数、不碰 DB、不改底层节点（软合并随时可拆）——便于单测，UI 只管照着渲染。
 */

import type { CanvasNode, CanvasCluster, Section } from '@/services/canvasService';

/** 合并组成员（来源列表用） */
export interface MergeMember {
  id: string;
  label: string;
  /** 出生批次序号（同书第几次提炼，1 起）；0 = 非提炼/未知批次 */
  batchOrdinal: number;
  isPrimary: boolean;
}

/** 融合后的一条积木：sourceTag 非空 = 副卡挂载来的（带「来自第N次」标签）；null = 主骨架 */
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
 * 与主重复（下标在 dupByNode 里）→ 收起；独有 → 挂载 + 来源标签「来自第N次」。
 * 绝不 AI 合成。本版按「块级」融合（list 的逐项并入等更细的归并留作后续细化）。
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
    const tag = m.batchOrdinal > 0 ? `来自第${m.batchOrdinal}次` : '另一处';
    secs.forEach((section, i) => {
      if (dup.has(i)) return; // 与主重复 → 收起
      fused.push({ section, sourceTag: tag });
    });
  }
  return fused;
}

/**
 * 折叠合并组：把同 merge_group_id（且组内 ≥2 张存活）的节点折成一张主卡，副卡隐去。
 * 主 = merge_is_primary 的那张（缺失则取组内最早出生的兜底）。独立节点 / 内容节点原样透传。
 */
export function foldMergeGroups(
  nodes: CanvasNode[],
  clusters: CanvasCluster[],
  dupByNode: Map<string, number[]>,
): FoldResult {
  const ordinals = buildBatchOrdinals(clusters);
  const nodeById = new Map(nodes.map(n => [n.id, n]));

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

  for (const [gid, members] of groups) {
    if (members.length < 2) continue; // 单成员组不算合并，按独立渲染
    const ordOf = (n: CanvasNode) => ordinals.get(n.birthBatchId ?? '') ?? 0;
    const sorted = [...members].sort((a, b) => ordOf(a) - ordOf(b) || a.createdAt - b.createdAt);
    const primary = members.find(n => n.mergeIsPrimary) ?? sorted[0];
    primaryByGroup.set(gid, primary);
    members.forEach(n => foldedIds.add(n.id));

    const memberInfos: MergeMember[] = sorted.map(n => ({
      id: n.id, label: n.label, batchOrdinal: ordOf(n), isPrimary: n.id === primary.id,
    }));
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

  return { renderNodes, metaByPrimary };
}
