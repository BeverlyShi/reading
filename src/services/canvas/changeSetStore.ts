/**
 * canvas/changeSetStore.ts — ChangeSet 两表（v77）与大纲现状的读写（大纲 2.0 · 阶段 2b）
 *
 * 分工：本层只搬运行，不懂协议语义；协议在 changePlan.ts，判断在 changePlanValidate /
 * changePlanRisk，编排在 changeSetExecutor。
 *
 * 大纲现状（OutlineSnapshot）是校验、风险重算与序号预分配的唯一输入——三者都必须看**同一份**
 * 快照，否则「校验时对象还在、算风险时已经没了」这类缝隙会让整批语义失真。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';
import { loadIslands } from './islands';
import { loadMaterialsByClusters } from './materials';
import {
  toChangeSet, toChangeOp, type ChangeSetRow, type ChangeOpRow,
} from './mappers';
import { loadScope } from './read';
import type {
  CanvasChangeOp, CanvasChangeOpStatus, CanvasChangeRisk, CanvasChangeSet, CanvasChangeSetStatus,
  CanvasCluster, CanvasIsland, CanvasMaterial, CanvasNode, CanvasScope,
} from './types';

/** 研究主题 → 画布镜头：一个研究主题对应一个画布和一个大纲（PRD 5.1 / 5.6）。 */
export const topicScope = (topicId: string): CanvasScope => ({ kind: 'project', id: topicId });

/** 大纲现状的一次性快照（校验 / 风险 / 预分配共用同一份）。 */
export interface OutlineSnapshot {
  topicId: string;
  outlineVersion: number;
  islands: CanvasIsland[];
  clusters: CanvasCluster[];
  nodes: CanvasNode[];
  materials: CanvasMaterial[];
}

/** 读大纲乐观并发版本号（projects.outline_version，v78）；主题不存在回落 0。 */
export async function getOutlineVersion(topicId: string): Promise<number> {
  if (!isTauri()) return 0;
  const db = await getDb();
  const rows = await db.select<Array<{ outline_version: number | null }>>(
    'SELECT outline_version FROM projects WHERE id = ?', [topicId],
  );
  return rows[0]?.outline_version ?? 0;
}

/** 大纲结构写入后自增一格（应用 / 撤销各一次，见 PRD 13.10）。 */
export async function bumpOutlineVersion(topicId: string): Promise<number> {
  if (!isTauri()) return 0;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE projects SET outline_version = outline_version + 1 WHERE id = ?', [topicId],
  );
  return getOutlineVersion(topicId);
}

/** 读一份大纲现状（岛 / 簇 / 节点 / 材料 / 版本号）。 */
export async function loadOutlineSnapshot(topicId: string): Promise<OutlineSnapshot> {
  const scope = topicScope(topicId);
  const [outlineVersion, islands, canvas] = await Promise.all([
    getOutlineVersion(topicId),
    loadIslands(scope),
    loadScope(scope),
  ]);
  const materials = await loadMaterialsByClusters(canvas.clusters.map(c => c.id));
  return { topicId, outlineVersion, islands, clusters: canvas.clusters, nodes: canvas.nodes, materials };
}

// ── ChangeSet 两表 ─────────────────────────────────────────────────────────────

/** 落一行 ChangeSet（id = planId 指纹；重复提交由执行器先查再落，本层不判重）。 */
export async function insertChangeSet(set: CanvasChangeSet): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT INTO canvas_change_sets
       (id, task_id, topic_id, status, based_on_version, source_message_ids, summary_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [set.id, set.taskId, set.topicId, set.status, set.basedOnVersion,
     JSON.stringify(set.sourceMessageIds), set.summaryJson, set.createdAt],
  );
}

/** 落一条操作（seq 序即执行序；(change_set_id, seq) 主键天然幂等）。 */
export async function insertChangeOp(op: CanvasChangeOp): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT OR REPLACE INTO canvas_change_ops
       (change_set_id, seq, op_type, target_id, payload_json, risk, reason, status, applied_result_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [op.changeSetId, op.seq, op.opType, op.targetId, op.payloadJson,
     op.risk, op.reason, op.status, op.appliedResultJson],
  );
}

export async function loadChangeSet(changeSetId: string): Promise<CanvasChangeSet | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<ChangeSetRow[]>(
    'SELECT * FROM canvas_change_sets WHERE id = ?', [changeSetId],
  );
  return rows[0] ? toChangeSet(rows[0]) : null;
}

/** 取一份 ChangeSet 的全部操作（seq 升序 = 执行序）。 */
export async function loadChangeOps(changeSetId: string): Promise<CanvasChangeOp[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<ChangeOpRow[]>(
    'SELECT * FROM canvas_change_ops WHERE change_set_id = ? ORDER BY seq', [changeSetId],
  );
  return rows.map(toChangeOp);
}

/** 取某主题下处于某状态的 ChangeSet（待确认方案的展示与恢复走这条，不依赖任务恢复链）。 */
export async function loadChangeSetsByStatus(
  topicId: string, status: CanvasChangeSetStatus,
): Promise<CanvasChangeSet[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<ChangeSetRow[]>(
    'SELECT * FROM canvas_change_sets WHERE topic_id = ? AND status = ? ORDER BY created_at DESC',
    [topicId, status],
  );
  return rows.map(toChangeSet);
}

export async function updateChangeSetStatus(
  changeSetId: string, status: CanvasChangeSetStatus, summaryJson?: string | null,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  if (summaryJson === undefined) {
    await execWithRetry(db, 'UPDATE canvas_change_sets SET status = ? WHERE id = ?', [status, changeSetId]);
    return;
  }
  await execWithRetry(
    db, 'UPDATE canvas_change_sets SET status = ?, summary_json = ? WHERE id = ?',
    [status, summaryJson, changeSetId],
  );
}

/** 应用前把「被改对象的原样」写进 payload——先落快照再动手，崩在中间也还原得回来。 */
export async function updateChangeOpPayload(
  changeSetId: string, seq: number, payloadJson: string,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE canvas_change_ops SET payload_json = ? WHERE change_set_id = ? AND seq = ?',
    [payloadJson, changeSetId, seq],
  );
}

/** 单条操作的终态落库：status + 执行产物（崩溃续跑据此认「这条已经做过了」）。 */
export async function updateChangeOpStatus(
  changeSetId: string, seq: number, status: CanvasChangeOpStatus, appliedResultJson?: string | null,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  if (appliedResultJson === undefined) {
    await execWithRetry(
      db, 'UPDATE canvas_change_ops SET status = ? WHERE change_set_id = ? AND seq = ?',
      [status, changeSetId, seq],
    );
    return;
  }
  await execWithRetry(
    db,
    'UPDATE canvas_change_ops SET status = ?, applied_result_json = ? WHERE change_set_id = ? AND seq = ?',
    [status, appliedResultJson, changeSetId, seq],
  );
}

/** 单条操作的风险落库（风险由系统重算，随 pending 落盘一并写下，供预览展示）。 */
export async function updateChangeOpRisk(
  changeSetId: string, seq: number, risk: CanvasChangeRisk,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE canvas_change_ops SET risk = ? WHERE change_set_id = ? AND seq = ?',
    [risk, changeSetId, seq],
  );
}
