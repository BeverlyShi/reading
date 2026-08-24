/**
 * outline/serialize.ts — 快照与库行 / JSON 之间的来回。
 *
 * 这里只做形状转换，一句 SQL 都不出现：命令层拿 rows 进来、拿 rows 出去，纯函数侧永远只见快照。
 * 解析一律容错（attrs_json 坏了当空对象、kind 不认识按 issue 兜底），大纲是产出物，
 * 宁可显示得不完整也不能因为一行脏数据整份读不出来。
 */
import type {
  OutlineConfidence,
  OutlineKind,
  OutlineLink,
  OutlineLinkKind,
  OutlineNode,
  OutlineSnapshot,
  OutlineSourceKind,
} from './types.js';

/** outline_nodes 的一行。 */
export interface OutlineNodeRow {
  id: string;
  topic_id: string;
  parent_id: string | null;
  kind: string;
  position: number;
  text: string;
  body: string | null;
  confidence: string | null;
  attrs_json: string;
  source_kind: string | null;
  source_chunk_id: string | null;
  source_label: string;
  canvas_region_id: string | null;
  canvas_card_id: string | null;
}

/** outline_links 的一行。 */
export interface OutlineLinkRow {
  id: string;
  topic_id: string;
  a_node_id: string;
  b_node_id: string;
  kind: string;
  note: string;
}

const KINDS: OutlineKind[] = ['issue', 'claim', 'material'];
const CONFIDENCES: OutlineConfidence[] = ['confirmed', 'doubtful', 'pending'];

function parseAttrs(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function nodeFromRow(row: OutlineNodeRow): OutlineNode {
  const kind = (KINDS as string[]).includes(row.kind) ? (row.kind as OutlineKind) : 'issue';
  const confidence =
    row.confidence && (CONFIDENCES as string[]).includes(row.confidence)
      ? (row.confidence as OutlineConfidence)
      : null;
  return {
    id: row.id,
    topicId: row.topic_id,
    parentId: row.parent_id ?? null,
    kind,
    position: Number(row.position ?? 0),
    text: row.text ?? '',
    body: row.body ?? null,
    confidence,
    attrs: parseAttrs(row.attrs_json),
    sourceKind: row.source_kind === 'chunk' || row.source_kind === 'free'
      ? (row.source_kind as OutlineSourceKind)
      : null,
    sourceChunkId: row.source_chunk_id ?? null,
    sourceLabel: row.source_label ?? '',
    canvasRegionId: row.canvas_region_id ?? null,
    canvasCardId: row.canvas_card_id ?? null,
  };
}

export function nodeToRow(node: OutlineNode): OutlineNodeRow {
  return {
    id: node.id,
    topic_id: node.topicId,
    parent_id: node.parentId,
    kind: node.kind,
    position: node.position,
    text: node.text,
    body: node.body,
    confidence: node.confidence,
    attrs_json: JSON.stringify(node.attrs ?? {}),
    source_kind: node.sourceKind,
    source_chunk_id: node.sourceChunkId,
    source_label: node.sourceLabel,
    canvas_region_id: node.canvasRegionId,
    canvas_card_id: node.canvasCardId,
  };
}

export function linkFromRow(row: OutlineLinkRow): OutlineLink {
  return {
    id: row.id,
    topicId: row.topic_id,
    aNodeId: row.a_node_id,
    bNodeId: row.b_node_id,
    kind: row.kind === 'contrast' ? 'contrast' : ('conflict' as OutlineLinkKind),
    note: row.note ?? '',
  };
}

export function linkToRow(link: OutlineLink): OutlineLinkRow {
  return {
    id: link.id,
    topic_id: link.topicId,
    a_node_id: link.aNodeId,
    b_node_id: link.bNodeId,
    kind: link.kind,
    note: link.note,
  };
}

export function emptySnapshot(): OutlineSnapshot {
  return { nodes: [], links: [] };
}

/** 库行 → 快照（节点按同层 position 升序）。 */
export function snapshotFromRows(
  nodeRows: OutlineNodeRow[],
  linkRows: OutlineLinkRow[]
): OutlineSnapshot {
  return {
    nodes: nodeRows.map(nodeFromRow).sort((a, b) => a.position - b.position),
    links: linkRows.map(linkFromRow),
  };
}

/**
 * 快照 → 库行。节点按层级排序返回（issue → claim → material），
 * 插入时先父后子，parent_id 的自引用外键才不会当场报错。
 */
export function snapshotToRows(snapshot: OutlineSnapshot): {
  nodes: OutlineNodeRow[];
  links: OutlineLinkRow[];
} {
  const depth: Record<OutlineKind, number> = { issue: 0, claim: 1, material: 2 };
  const nodes = [...snapshot.nodes]
    .sort((a, b) => depth[a.kind] - depth[b.kind] || a.position - b.position)
    .map(nodeToRow);
  return { nodes, links: snapshot.links.map(linkToRow) };
}

/** snapshot_json → 快照（坏数据按空大纲兜底）。 */
export function parseSnapshotJson(json: string): OutlineSnapshot {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object') return emptySnapshot();
    const obj = parsed as { nodes?: unknown; links?: unknown };
    return {
      nodes: Array.isArray(obj.nodes) ? (obj.nodes as OutlineNode[]) : [],
      links: Array.isArray(obj.links) ? (obj.links as OutlineLink[]) : [],
    };
  } catch {
    return emptySnapshot();
  }
}

export function stringifySnapshot(snapshot: OutlineSnapshot): string {
  return JSON.stringify(snapshot);
}
