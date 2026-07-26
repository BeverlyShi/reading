/**
 * canvas/read.ts — 画布数据读取：整图装配（book/project 镜头）、接地派生、杂项读与提炼状态判定。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import type { DbLike } from './dbUtil';
import type {
  CanvasData, CanvasScope, CanvasNode, CanvasCluster, Grounding, EndpointKind,
} from './types';
import {
  type ClusterRow, type NodeRow, type EdgeRow, toCluster, toNode, toEdge,
} from './mappers';

const EMPTY_CANVAS: CanvasData = { clusters: [], nodes: [], edges: [] };
/**
 * 行 → 领域对象装配 + 边端点降级（G2/难点4）。
 * 入参 row 已按范围 + `is_deleted=0` 过滤；这里做映射，并丢弃「端点已不可见」的边
 * （端点节点/簇被软删或不在本范围 → 该边渲染层隐藏、不返回；端点恢复后重查自动回显）。
 * 单一装配点，book / project 两个镜头共用，保证降级语义一致。
 */
function assembleCanvas(cRows: ClusterRow[], nRows: NodeRow[], eRows: EdgeRow[]): CanvasData {
  const clusters = cRows.map(toCluster);
  const nodes = nRows.map(toNode);
  const edges = eRows.map(toEdge);
  const liveNodeIds = new Set(nodes.map(n => n.id));
  const liveClusterIds = new Set(clusters.map(c => c.id));
  // 内容节点按设计「不连线」（无 Handle）；任何端点指向内容节点的边都是脏数据 → 丢弃，
  // 否则 React Flow 找不到连接点而反复报 #008（历史误连边止血 + 不变量守护）。
  const contentNodeIds = new Set(nodes.filter(n => n.nodeType === 'content').map(n => n.id));
  const visible = (kind: EndpointKind, id: string) =>
    kind === 'cluster' ? liveClusterIds.has(id) : liveNodeIds.has(id);
  const touchesContent = (kind: EndpointKind, id: string) => kind === 'node' && contentNodeIds.has(id);
  const keptEdges = edges.filter(
    e =>
      visible(e.sourceKind, e.sourceNodeId) &&
      visible(e.targetKind, e.targetNodeId) &&
      !touchesContent(e.sourceKind, e.sourceNodeId) &&
      !touchesContent(e.targetKind, e.targetNodeId),
  );
  return { clusters, nodes, edges: keptEdges };
}

/** book 镜头：单书画布（现状）。三表按 book_id + is_deleted=0 取，坐标用各自 position 列。 */
async function loadBookScope(db: DbLike, bookId: string): Promise<CanvasData> {
  const [clusters, nodes, edges] = await Promise.all([
    db.select<ClusterRow[]>('SELECT * FROM canvas_clusters WHERE book_id = ? AND is_deleted = 0 ORDER BY created_at', [bookId]),
    db.select<NodeRow[]>('SELECT * FROM canvas_nodes WHERE book_id = ? AND is_deleted = 0 ORDER BY created_at', [bookId]),
    db.select<EdgeRow[]>('SELECT * FROM canvas_edges WHERE book_id = ? AND is_deleted = 0 ORDER BY created_at', [bookId]),
  ]);
  return assembleCanvas(clusters, nodes, edges);
}

/**
 * 载入某个范围的画布。book 镜头 = 单书；project 镜头 = 项目全景（成员书 live ∪ 项目归纳）。
 * 失败统一吞掉返回空画布（与历史 loadCanvas 行为一致，不让读失败炸 UI）。
 */
export async function loadScope(scope: CanvasScope): Promise<CanvasData> {
  if (!isTauri()) return EMPTY_CANVAS;
  try {
    const db = await getDb();
    return scope.kind === 'book'
      ? await loadBookScope(db, scope.id)
      : await loadProjectScope(db, scope.id);
  } catch (e) {
    console.warn('[canvas] 读取画布失败:', e);
    return EMPTY_CANVAS;
  }
}

/** 单书入口薄封装（向后兼容）：现有消费方仍可传 bookId，内部走 book 镜头。 */
export async function loadCanvas(bookId: string): Promise<CanvasData> {
  return loadScope({ kind: 'book', id: bookId });
}

/**
 * 取镜头标题（BEV-251 主题根节点名）：
 * - project 镜头 → 项目名（projects.name）
 * - book 镜头 → 该书所属主题名（books.topic_id → topics.name）；未归类则回退书名（books.title）
 * 取不到一律回退空串（调用方再兜底）。
 */
export async function getScopeTitle(scope: CanvasScope): Promise<string> {
  if (!isTauri()) return '';
  try {
    const db = await getDb();
    if (scope.kind === 'project') {
      const rows = await db.select<Array<{ name: string }>>('SELECT name FROM projects WHERE id = ?', [scope.id]);
      return rows[0]?.name ?? '';
    }
    const rows = await db.select<Array<{ name: string | null; title: string }>>(
      'SELECT t.name AS name, b.title AS title FROM books b LEFT JOIN topics t ON t.id = b.topic_id WHERE b.id = ?',
      [scope.id],
    );
    return rows[0]?.name ?? rows[0]?.title ?? '';
  } catch (e) {
    console.warn('[canvas] 取镜头标题失败:', e);
    return '';
  }
}

/** 按 id 批量载入 live 节点（去重引擎 BEV-203 用）：含 detail / 出生批次 / 合并字段。 */
export async function loadNodesByIds(ids: string[]): Promise<CanvasNode[]> {
  if (!isTauri() || ids.length === 0) return [];
  const db = await getDb();
  const ph = ids.map(() => '?').join(',');
  const rows = await db.select<NodeRow[]>(
    `SELECT * FROM canvas_nodes WHERE id IN (${ph}) AND is_deleted = 0`, ids,
  );
  return rows.map(toNode);
}

/** 载入某个簇的全部 live 概念节点（BEV-261 簇级去重·局部去重池；排除内容节点）。 */
export async function loadClusterNodes(clusterId: string): Promise<CanvasNode[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<NodeRow[]>(
    `SELECT * FROM canvas_nodes WHERE cluster_id = ? AND is_deleted = 0 AND node_type != 'content'`, [clusterId],
  );
  return rows.map(toNode);
}
interface LayoutRow { target_kind: string; target_id: string; x: number; y: number; locked: number }

/**
 * project 镜头：项目全景 = 成员书 live 节点 ∪ project 锚节点（归纳），减去本项目 override 的原节点。
 * 坐标（难点2 读侧）：project 镜头取自 `canvas_layout`（绝对坐标）覆盖到内存对象；无 layout 行的
 * 留原列坐标（未来项目 UI 自动摆放，登记技术债）。边端点降级由 assembleCanvas 统一处理。
 * override 空安全：`original_node_id` 为主键非空，空表时 `NOT IN` 不会全落空（A-4 只填数据、不改本查询）。
 */
async function loadProjectScope(db: DbLike, projectId: string): Promise<CanvasData> {
  // BEV-242（统一画布模型 · 去并入）：全景 = project 锚产出 ∪ 所有成员书的 book 锚节点/簇（减本项目 override）。
  //   可见性闸门 = project_books（成员即可见）：去掉 BEV-230「并入」选择性闸门——成员书的概念节点/簇
  //   恒进主题画布（散书 = 单成员主题同此一套，节点天然同处一张画布）。
  //   project 锚（书卡 node_type='content'、跨书归纳、手建、派生副本）恒含，不受成员关系约束。
  //   旧 project_included_books / v23 project_node_inclusions 闸门作废（表暂留、不再读）；移除书靠 project_books。
  //   边：随可见节点（book 锚边按成员书取，跨书关系边 project 锚恒含），端点不在可见集的由 assembleCanvas 统一降级隐藏。
  const includedBooksSub = '(SELECT book_id FROM project_books WHERE project_id = ?)';
  const includedNodeFilter = `(project_id = ? OR book_id IN ${includedBooksSub})`;
  const includedClusterFilter = `(project_id = ? OR book_id IN ${includedBooksSub})`;
  const edgeMemberFilter = `(project_id = ? OR book_id IN ${includedBooksSub})`;
  const [cRows, nRows, eRows, layoutRows] = await Promise.all([
    db.select<ClusterRow[]>(
      `SELECT * FROM canvas_clusters WHERE is_deleted = 0 AND ${includedClusterFilter} ORDER BY created_at`,
      [projectId, projectId],
    ),
    db.select<NodeRow[]>(
      `SELECT * FROM canvas_nodes WHERE is_deleted = 0 AND ${includedNodeFilter}
         AND id NOT IN (SELECT original_node_id FROM project_node_overrides WHERE project_id = ?)
       ORDER BY created_at`,
      [projectId, projectId, projectId],
    ),
    db.select<EdgeRow[]>(
      `SELECT * FROM canvas_edges WHERE is_deleted = 0 AND ${edgeMemberFilter} ORDER BY created_at`,
      [projectId, projectId],
    ),
    db.select<LayoutRow[]>(
      `SELECT target_kind, target_id, x, y, locked FROM canvas_layout WHERE scope_kind = 'project' AND scope_id = ?`,
      [projectId],
    ),
  ]);
  const data = assembleCanvas(cRows, nRows, eRows);
  const layout = new Map(layoutRows.map(l => [`${l.target_kind}:${l.target_id}`, l]));
  const overlay = <T extends { id: string; positionX: number; positionY: number; positionLocked: boolean }>(
    items: T[], kind: 'node' | 'cluster',
  ): T[] => items.map(it => {
    const l = layout.get(`${kind}:${it.id}`);
    return l ? { ...it, positionX: l.x, positionY: l.y, positionLocked: !!l.locked } : it;
  });
  const grounding = await computeGrounding(db, projectId, data.nodes);
  const nodes = overlay(data.nodes, 'node').map(n => {
    const g = grounding.get(n.id);
    return g ? { ...n, grounding: g } : n;
  });
  return { clusters: overlay(data.clusters, 'cluster'), nodes, edges: data.edges };
}

/**
 * 接地判定（A-5，读时派生）：对 project 锚研究节点，按其来源书是否仍是项目 live 成员，
 * 标 grounded / partial / ungrounded。两类来源映射：
 *   - fork 派生副本 → `derived_from_node_id` 指向的原节点的 `book_id`（单源）。
 *   - 多源归纳 → `synthesis_sources` 行（现表空 → 暂不触发，等 D/E 写入后自动生效）。
 * 无来源映射的节点不返回（视为 grounded）。仅返回需标注的节点 id → 状态。
 */
async function computeGrounding(
  db: DbLike, projectId: string, nodes: CanvasNode[],
): Promise<Map<string, Grounding>> {
  const result = new Map<string, Grounding>();
  const projNodes = nodes.filter(n => n.projectId != null);
  if (projNodes.length === 0) return result;

  const memberRows = await db.select<Array<{ book_id: string }>>(
    'SELECT book_id FROM project_books WHERE project_id = ?', [projectId],
  );
  const memberBooks = new Set(memberRows.map(r => r.book_id));

  // fork 副本：查原节点的 book_id 与软删态
  const derivedIds = projNodes.map(n => n.derivedFromNodeId).filter((x): x is string => !!x);
  const origByDerived = new Map<string, { bookId: string | null; isDeleted: number }>();
  if (derivedIds.length) {
    const ph = derivedIds.map(() => '?').join(',');
    const rows = await db.select<Array<{ id: string; book_id: string | null; is_deleted: number }>>(
      `SELECT id, book_id, is_deleted FROM canvas_nodes WHERE id IN (${ph})`, derivedIds,
    );
    for (const r of rows) origByDerived.set(r.id, { bookId: r.book_id, isDeleted: r.is_deleted });
  }

  // 多源归纳：synthesis_sources 行（按 synth 节点聚合来源书）
  const projIds = projNodes.map(n => n.id);
  const sourcesByNode = new Map<string, string[]>();
  {
    const ph = projIds.map(() => '?').join(',');
    const rows = await db.select<Array<{ synth_node_id: string; book_id: string }>>(
      `SELECT synth_node_id, book_id FROM synthesis_sources WHERE synth_node_id IN (${ph})`, projIds,
    );
    for (const r of rows) {
      const a = sourcesByNode.get(r.synth_node_id) ?? [];
      a.push(r.book_id);
      sourcesByNode.set(r.synth_node_id, a);
    }
  }

  for (const n of projNodes) {
    const srcs = sourcesByNode.get(n.id);
    if (srcs && srcs.length) {
      const live = srcs.filter(b => memberBooks.has(b)).length;
      result.set(n.id, live === 0 ? 'ungrounded' : live === srcs.length ? 'grounded' : 'partial');
    } else if (n.derivedFromNodeId) {
      const orig = origByDerived.get(n.derivedFromNodeId);
      const ok = !!orig && orig.bookId != null && orig.isDeleted === 0 && memberBooks.has(orig.bookId);
      result.set(n.id, ok ? 'grounded' : 'ungrounded');
    }
  }
  return result;
}

/** 某条 AI 消息是否已被提炼过（按钮初始态用） */
export async function isMessageExtracted(messageId: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    const db = await getDb();
    const rows = await db.select<{ id: string }[]>(
      'SELECT id FROM canvas_clusters WHERE source_message_id = ? LIMIT 1',
      [messageId],
    );
    return rows.length > 0;
  } catch (e) {
    console.warn('[canvas] 查询提炼状态失败:', e);
    return false;
  }
}

/**
 * BEV-165 P0：某条来源消息对应的簇里，是否含「用户手动添加 / 修改」的节点（node_source=user）。
 * 用于「重新提炼覆盖前确认」——重新提炼应用时会先删旧簇再写新簇，这些手动改动会被覆盖，
 * 故仅当存在手动改动时才弹确认窗。纯函数，输入内存中的 clusters/nodes（由 canvasStore 提供）。
 */
export function messageClusterHasUserEdits(
  clusters: CanvasCluster[],
  nodes: CanvasNode[],
  messageId: string,
): boolean {
  const clusterIds = new Set(
    clusters.filter(c => c.sourceMessageId === messageId).map(c => c.id),
  );
  if (clusterIds.size === 0) return false;
  return nodes.some(n => n.clusterId !== null && clusterIds.has(n.clusterId) && n.nodeSource === 'user');
}
/**
 * since_last 总结边界：在给定消息 id 中，挑出「已作为某簇来源」（即已被总结/提炼过）的那些。
 * 直接查 DB —— 不依赖画布 store 是否已加载，规避「刚进画布 store 还空 → 误判全部未总结 → 又总结整段」。
 * 按消息 id 过滤而非按 scope，天然作用于当前对话、与锚点/镜头无关。
 */
export async function loadSummarizedMessageIds(messageIds: string[]): Promise<Set<string>> {
  if (!isTauri() || messageIds.length === 0) return new Set();
  const db = await getDb();
  const ph = messageIds.map(() => '?').join(',');
  const rows = await db.select<{ source_message_id: string }[]>(
    `SELECT DISTINCT source_message_id FROM canvas_clusters
      WHERE is_deleted = 0 AND source_message_id IS NOT NULL AND source_message_id IN (${ph})
     UNION
     SELECT DISTINCT m.message_id AS source_message_id
       FROM cluster_merged_sources m
       JOIN canvas_clusters c ON c.id = m.cluster_id AND c.is_deleted = 0
      WHERE m.message_id IN (${ph})`,
    [...messageIds, ...messageIds],
  );
  return new Set(rows.map(r => r.source_message_id));
}
