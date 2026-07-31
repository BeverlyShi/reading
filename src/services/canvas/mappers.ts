/**
 * canvas/mappers.ts — DB 行形状（*Row）与「行 → 领域对象」映射。
 */
import type {
  CanvasCluster, CanvasIsland, CanvasNode, CanvasEdge,
  EntitySource, EndpointKind, CanvasArchetype, RelationshipType, EdgeSource,
} from './types';
import { parseNodeDetail } from './detail';

export interface ClusterRow {
  id: string; book_id: string | null; project_id: string | null;
  source_book_id: string | null;
  source_message_id: string | null; source_quote: string | null;
  title: string | null; cluster_source: string | null;
  headline: string | null; archetype: string | null;
  parent_cluster_id: string | null;
  island_id: string | null;
  card_expanded: number | null;
  user_edited: number | null;
  sort_key: number | null;
  loop_note: string | null;
  collapsed: number | null;
  outline_json: string | null;
  position_x: number; position_y: number; position_locked: number; created_at: number;
}
export interface NodeRow {
  id: string; book_id: string | null; project_id: string | null; cluster_id: string | null; label: string;
  detail_json: string | null; node_source: string | null; derived_from_node_id: string | null;
  slot: string | null; order_index: number | null;
  node_type: string | null; content_book_id: string | null;
  birth_batch_id: string | null; merge_group_id: string | null; merge_is_primary: number;
  position_x: number; position_y: number; position_locked: number; created_at: number;
}
export interface EdgeRow {
  id: string; book_id: string | null; project_id: string | null;
  source_node_id: string; target_node_id: string;
  source_kind: string | null; target_kind: string | null;
  source_handle: string | null; target_handle: string | null;
  relationship_label: string | null; relationship_type: string | null;
  evidence_quote: string | null; edge_source: string; created_at: number;
}

export interface IslandRow {
  id: string; book_id: string | null; project_id: string | null;
  title: string | null; title_locked: number;
  position_x: number; position_y: number; position_locked: number; created_at: number;
}

// 来源/端点 kind 的容错收敛：旧值或脏值一律回落到安全默认（'ai' / 'node'）
const toEntitySource = (v: string | null): EntitySource => (v === 'user' ? 'user' : 'ai');
const toEndpointKind = (v: string | null): EndpointKind => (v === 'cluster' ? 'cluster' : 'node');
// 维度提纲容错解析：JSON 解析失败 / 不是数组 / 含非字符串项 / 空数组 → 一律回落 null，永不抛错
//（与本文件其它容错收敛同纪律）。
const parseOutline = (raw: string | null): string[] | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) return null;
    return parsed.length ? parsed : null;
  } catch {
    return null;
  }
};

export const toCluster = (r: ClusterRow): CanvasCluster => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id,
  sourceBookId: r.source_book_id,
  sourceMessageId: r.source_message_id, sourceQuote: r.source_quote,
  title: r.title, clusterSource: toEntitySource(r.cluster_source),
  headline: r.headline ?? null, archetype: (r.archetype as CanvasArchetype | null) ?? null,
  parentClusterId: r.parent_cluster_id,
  islandId: r.island_id,
  cardExpanded: !!r.card_expanded,
  loopNote: r.loop_note ?? null,
  userEdited: !!r.user_edited,
  sortKey: r.sort_key ?? null,
  collapsed: !!r.collapsed,
  outline: parseOutline(r.outline_json),
  positionX: r.position_x, positionY: r.position_y, positionLocked: !!r.position_locked, createdAt: r.created_at,
});
export const toIsland = (r: IslandRow): CanvasIsland => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id,
  title: r.title ?? '', titleLocked: !!r.title_locked,
  positionX: r.position_x, positionY: r.position_y, positionLocked: !!r.position_locked, createdAt: r.created_at,
});
export const toNode = (r: NodeRow): CanvasNode => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id, clusterId: r.cluster_id, label: r.label,
  detail: parseNodeDetail(r.detail_json), nodeSource: toEntitySource(r.node_source),
  derivedFromNodeId: r.derived_from_node_id,
  // BEV-190：脏值/旧行回落 'concept'，content 节点必须带 content_book_id 才算数
  nodeType: r.node_type === 'content' && r.content_book_id ? 'content' : 'concept',
  contentBookId: r.content_book_id,
  birthBatchId: r.birth_batch_id, mergeGroupId: r.merge_group_id, mergeIsPrimary: !!r.merge_is_primary,
  slot: r.slot ?? null, orderIndex: r.order_index ?? null,
  positionX: r.position_x, positionY: r.position_y, positionLocked: !!r.position_locked, createdAt: r.created_at,
});
export const toEdge = (r: EdgeRow): CanvasEdge => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id, sourceNodeId: r.source_node_id, targetNodeId: r.target_node_id,
  sourceKind: toEndpointKind(r.source_kind), targetKind: toEndpointKind(r.target_kind),
  sourceHandle: r.source_handle, targetHandle: r.target_handle,
  relationshipLabel: r.relationship_label, relationshipType: (r.relationship_type as RelationshipType | null),
  evidenceQuote: r.evidence_quote, edgeSource: (r.edge_source as EdgeSource), createdAt: r.created_at,
});
