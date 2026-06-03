import { getDb } from '../db';
import type { BookKgNodeType, BookKgEdgeType } from '../../types/bookKnowledgeGraph';

// ── 内部类型（snake_case，与 DB 查询结果对齐）─────────────────────────────────

interface DbNodeRow {
  id: string;
  name: string;
  type: BookKgNodeType;
  description: string | null;
  occurrence_count: number;
  confidence: number;
  argument_strength: number;
  cross_para_potential: 'high' | 'low';
}

interface DbEdgeRow {
  id: string;
  source_node_id: string;
  target_node_id: string;
  rel_type: BookKgEdgeType;
  confidence: number;
}

// ── 对外导出类型（camelCase）─────────────────────────────────────────────────

export interface ScoredNode {
  id: string;
  name: string;
  type: BookKgNodeType;
  description: string;
  confidence: number;
  argumentStrength: number;
  occurrenceCount: number;
  score: number;
}

export interface GraphData {
  nodes: ScoredNode[];
  centripetalEdges: DbEdgeRow[];
  lateralEdges: DbEdgeRow[];
}

// ── 常量 ──────────────────────────────────────────────────────────────────────

const CENTRIPETAL_TYPES: BookKgEdgeType[] = ['属于', '支撑', '论述'];

// ── Step 0：数据归一化 ────────────────────────────────────────────────────────

async function fetchAndNormalize(
  db: any,
  bookId: string,
): Promise<{ nodes: DbNodeRow[]; edges: DbEdgeRow[] }> {
  const rawNodes = (await db.select(
    `SELECT id, name, type, description, occurrence_count, confidence,
            argument_strength, cross_para_potential
     FROM book_kg_nodes
     WHERE book_id = ? AND is_deleted = 0`,
    [bookId],
  )) as DbNodeRow[];

  const rawEdges = (await db.select(
    `SELECT id, source_node_id, target_node_id, rel_type, confidence
     FROM book_kg_edges
     WHERE book_id = ?`,
    [bookId],
  )) as DbEdgeRow[];

  const nodeIds = new Set(rawNodes.map(n => n.id));
  const edges = rawEdges.filter(
    e => nodeIds.has(e.source_node_id) && nodeIds.has(e.target_node_id),
  );
  const nodes = rawNodes.map(n => ({ ...n, description: n.description ?? '' }));

  return { nodes, edges };
}

// ── Step 1：建图 ──────────────────────────────────────────────────────────────

function buildGraph(edges: DbEdgeRow[]): {
  centripetalEdges: DbEdgeRow[];
  lateralEdges: DbEdgeRow[];
} {
  return {
    centripetalEdges: edges.filter(e => CENTRIPETAL_TYPES.includes(e.rel_type)),
    lateralEdges: edges.filter(e => !CENTRIPETAL_TYPES.includes(e.rel_type)),
  };
}

// ── Step 2：节点评分 ──────────────────────────────────────────────────────────

function scoreNodes(nodes: DbNodeRow[], centripetalEdges: DbEdgeRow[]): ScoredNode[] {
  const inDegree: Record<string, number> = {};
  const totalDegree: Record<string, number> = {};
  for (const n of nodes) {
    inDegree[n.id] = 0;
    totalDegree[n.id] = 0;
  }
  for (const e of centripetalEdges) {
    inDegree[e.target_node_id] = (inDegree[e.target_node_id] ?? 0) + 1;
    totalDegree[e.source_node_id] = (totalDegree[e.source_node_id] ?? 0) + 1;
    totalDegree[e.target_node_id] = (totalDegree[e.target_node_id] ?? 0) + 1;
  }

  const rawScores = nodes.map(n => ({
    ...n,
    raw:
      (inDegree[n.id] ?? 0) * 0.30 +
      n.occurrence_count * 0.25 +
      (totalDegree[n.id] ?? 0) * 0.20 +
      n.confidence * 0.15 +
      n.argument_strength * 0.10,
  }));

  const max = rawScores.length > 0 ? Math.max(...rawScores.map(r => r.raw)) : 0;
  const safeMax = max > 0 ? max : 1;

  return rawScores.map(r => ({
    id: r.id,
    name: r.name,
    type: r.type,
    description: r.description ?? '',
    confidence: r.confidence,
    argumentStrength: r.argument_strength,
    occurrenceCount: r.occurrence_count,
    score: r.raw / safeMax,
  }));
}

// ── 主入口 ────────────────────────────────────────────────────────────────────

export async function buildGraphData(bookId: string): Promise<GraphData> {
  const db = await getDb();
  const { nodes, edges } = await fetchAndNormalize(db, bookId);
  const { centripetalEdges, lateralEdges } = buildGraph(edges);
  const scoredNodes = scoreNodes(nodes, centripetalEdges);
  return { nodes: scoredNodes, centripetalEdges, lateralEdges };
}

// ── 测试导出（仅供单元测试）──────────────────────────────────────────────────

export const _testOnly = { fetchAndNormalize, buildGraph, scoreNodes };
