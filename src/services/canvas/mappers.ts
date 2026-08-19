/**
 * canvas/mappers.ts — DB 行形状（*Row）与「行 → 领域对象」映射。
 */
import type {
  CanvasCluster, CanvasIsland, CanvasNode, CanvasEdge,
  CanvasMaterial, CanvasArticle, CanvasArticleStatus, CanvasChangeSet, CanvasChangeOp,
  EntitySource, EndpointKind, CanvasArchetype, RelationshipType, EdgeSource,
  ClusterNodeKind, IslandKind, MaterialRole, NodeOrigin,
  CanvasChangeSetStatus, CanvasChangeOpStatus, CanvasChangeRisk,
} from './types';
import { parseNodeDetail } from './detail';
import { materialBlockOf } from './materialBlock';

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
  node_kind: string | null;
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
  order_index: number | null; kind: string | null;
  position_x: number; position_y: number; position_locked: number; created_at: number;
}

export interface MaterialRow {
  id: string; cluster_id: string; content: string;
  role: string | null; source_message_id: string | null; origin: string | null;
  order_index: number | null; created_at: number;
  /** v81 积木 JSON；存量行为空（语义上就是一块文本积木）。 */
  block_json?: string | null;
}

export interface ArticleRow {
  id: string; topic_id: string; island_id: string;
  title: string; content: string; status: string | null; instruction: string;
  created_at: number; updated_at: number;
}

export interface ChangeSetRow {
  id: string; task_id: string | null; topic_id: string;
  status: string | null; based_on_version: number | null;
  source_message_ids: string | null; summary_json: string | null; created_at: number;
}

export interface ChangeOpRow {
  change_set_id: string; seq: number; op_type: string;
  target_id: string | null; payload_json: string | null;
  risk: string | null; reason: string | null;
  status: string | null; applied_result_json: string | null;
}

// 来源/端点 kind 的容错收敛：旧值或脏值一律回落到安全默认（'ai' / 'node'）
const toEntitySource = (v: string | null): EntitySource => (v === 'user' ? 'user' : 'ai');
const toEndpointKind = (v: string | null): EndpointKind => (v === 'cluster' ? 'cluster' : 'node');
// 维度提纲容错解析：JSON 解析失败 / 不是数组 / 含非字符串项 / 空数组 → 一律回落 null，永不抛错
//（与本文件其它容错收敛同纪律）。
// 大纲 2.0 各枚举列的容错收敛（同上纪律：旧值/脏值一律回落安全默认，读取永不抛错）
const MATERIAL_ROLES: MaterialRole[] = ['evidence', 'example', 'definition', 'mechanism', 'step'];
const ARTICLE_STATUSES: CanvasArticleStatus[] = ['generating', 'done', 'aborted', 'error'];
const CHANGE_SET_STATUSES: CanvasChangeSetStatus[] = ['pending', 'applied', 'awaiting_confirm', 'rolled_back'];
const CHANGE_OP_STATUSES: CanvasChangeOpStatus[] = ['pending', 'applied', 'rejected', 'rolled_back'];
const toClusterNodeKind = (v: string | null): ClusterNodeKind => (v === 'question' ? 'question' : 'claim');
const toIslandKind = (v: string | null): IslandKind => (v === 'inbox' ? 'inbox' : 'chapter');
const toMaterialRole = (v: string | null): MaterialRole | null =>
  MATERIAL_ROLES.includes(v as MaterialRole) ? (v as MaterialRole) : null;
const toNodeOrigin = (v: string | null): NodeOrigin =>
  v === 'user' || v === 'user-edited' ? v : 'ai';
const toArticleStatus = (v: string | null): CanvasArticleStatus =>
  ARTICLE_STATUSES.includes(v as CanvasArticleStatus) ? (v as CanvasArticleStatus) : 'done';
const toChangeSetStatus = (v: string | null): CanvasChangeSetStatus =>
  CHANGE_SET_STATUSES.includes(v as CanvasChangeSetStatus) ? (v as CanvasChangeSetStatus) : 'pending';
const toChangeOpStatus = (v: string | null): CanvasChangeOpStatus =>
  CHANGE_OP_STATUSES.includes(v as CanvasChangeOpStatus) ? (v as CanvasChangeOpStatus) : 'pending';
const toChangeRisk = (v: string | null): CanvasChangeRisk | null =>
  v === 'low' || v === 'high' ? v : null;
// 消息 id 清单容错解析：坏值/非字符串数组一律回落空数组（同 parseOutline 纪律）
const parseMessageIds = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) return [];
    return parsed;
  } catch {
    return [];
  }
};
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
  nodeKind: toClusterNodeKind(r.node_kind),
  positionX: r.position_x, positionY: r.position_y, positionLocked: !!r.position_locked, createdAt: r.created_at,
});
export const toIsland = (r: IslandRow): CanvasIsland => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id,
  title: r.title ?? '', titleLocked: !!r.title_locked,
  orderIndex: r.order_index ?? null, kind: toIslandKind(r.kind),
  positionX: r.position_x, positionY: r.position_y, positionLocked: !!r.position_locked, createdAt: r.created_at,
});
export const toMaterial = (r: MaterialRow): CanvasMaterial => ({
  id: r.id, clusterId: r.cluster_id, content: r.content,
  // 积木是事实源；空列 / 坏 JSON 降级为文本积木（存量材料本来就是纯文本，读取永不抛错）
  block: materialBlockOf(r.block_json, r.content),
  role: toMaterialRole(r.role), sourceMessageId: r.source_message_id,
  origin: toNodeOrigin(r.origin), orderIndex: r.order_index ?? null, createdAt: r.created_at,
});
// 脏值回落 'done' 而非 'generating'：认不出的状态若当成写作中，画布节点会永远转圈
export const toArticle = (r: ArticleRow): CanvasArticle => ({
  id: r.id, topicId: r.topic_id, islandId: r.island_id,
  title: r.title, content: r.content, status: toArticleStatus(r.status),
  instruction: r.instruction, createdAt: r.created_at, updatedAt: r.updated_at,
});
export const toChangeSet = (r: ChangeSetRow): CanvasChangeSet => ({
  id: r.id, taskId: r.task_id, topicId: r.topic_id,
  status: toChangeSetStatus(r.status), basedOnVersion: r.based_on_version ?? 0,
  sourceMessageIds: parseMessageIds(r.source_message_ids),
  summaryJson: r.summary_json, createdAt: r.created_at,
});
export const toChangeOp = (r: ChangeOpRow): CanvasChangeOp => ({
  changeSetId: r.change_set_id, seq: r.seq, opType: r.op_type,
  targetId: r.target_id, payloadJson: r.payload_json,
  risk: toChangeRisk(r.risk), reason: r.reason,
  status: toChangeOpStatus(r.status), appliedResultJson: r.applied_result_json,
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
