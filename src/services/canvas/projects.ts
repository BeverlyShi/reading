/**
 * canvas/projects.ts — 项目成员/并入闸门、删书影响面、派生(fork)/隐藏(exclude) override。
 */
import { invoke } from '@tauri-apps/api/core';
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';
import { serializeNodeDetail } from './detail';
import type { CanvasNode, NodeDetail } from './types';

// ── BEV-172 / A-4：引用(live) 成员 + 派生副本(fork) + 项目内隐藏(exclude) ─────────

/** project_node_overrides.kind 取值（DB 无 CHECK，由本层枚举校验，杜绝脏值） */
export const OVERRIDE_KINDS = ['exclude', 'derive'] as const;
export type OverrideKind = (typeof OVERRIDE_KINDS)[number];

/**
 * 加书入项目 = 建立 live 引用（成员层）。原书的内容节点经 loadProjectScope 实时纳入，不复制；
 * 原书新增节点自动出现在项目。移除书的「降级」归 A-5（BEV-173），本函数只硬删成员行。
 */
export async function addBookToProject(projectId: string, bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)`,
    [projectId, bookId, Date.now()],
  );
}

/** 从项目移除一本书（硬删成员行，可逆=重加恢复 live 引用）。降级处理见 A-5。 */
export async function removeBookFromProject(projectId: string, bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `DELETE FROM project_books WHERE project_id = ? AND book_id = ?`,
    [projectId, bookId],
  );
}

/**
 * 「并入」集（BEV-232 / BEV-228 子任务④）：返回本项目主题画布里被并入的书 id。
 * loadProjectScope 据此把这些书的 book 锚概念节点叠进主题画布（书粒度，默认干净）。
 */
export async function getIncludedBookIds(projectId: string): Promise<string[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ book_id: string }>>(
    `SELECT book_id FROM project_included_books WHERE project_id = ?`, [projectId],
  );
  return rows.map(r => r.book_id);
}

/**
 * 并入 / 收起一本书（BEV-232）：included=true 写一行、false 删一行。
 * 收起只删并入标记，**保留** canvas_layout 的 project 坐标——下次并入位置复现。
 * 节点显隐由 loadProjectScope 据本表渲染；新书的簇落位由画布自动摆放（index.tsx）兜底。
 */
export async function setBookIncluded(projectId: string, bookId: string, included: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  if (included) {
    await execWithRetry(
      db,
      `INSERT OR IGNORE INTO project_included_books (project_id, book_id, added_at) VALUES (?, ?, ?)`,
      [projectId, bookId, Date.now()],
    );
  } else {
    await execWithRetry(
      db,
      `DELETE FROM project_included_books WHERE project_id = ? AND book_id = ?`,
      [projectId, bookId],
    );
  }
}
/** 删书影响（BEV-173 / A-5，读，供 BEV-158 影响预览弹窗）：受影响项目 + 归纳节点 / 连线计数。 */
export interface BookDeletionImpact {
  projects: string[];
  affectedSynthNodes: number;
  affectedEdges: number;
}

/**
 * 删一本书前查影响面：哪些项目引用它、受影响的研究节点数（fork 副本 ∪ synthesis_sources 含本书）、
 * 受影响的跨范围连线数（project 锚边端点为本书 book 锚节点）。纯读，不改任何数据。
 */
export async function getBookDeletionImpact(bookId: string): Promise<BookDeletionImpact> {
  if (!isTauri()) return { projects: [], affectedSynthNodes: 0, affectedEdges: 0 };
  const db = await getDb();
  const projRows = await db.select<Array<{ project_id: string }>>(
    'SELECT project_id FROM project_books WHERE book_id = ?', [bookId],
  );
  const synthRows = await db.select<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM (
       SELECT id FROM canvas_nodes
         WHERE project_id IS NOT NULL AND is_deleted = 0
           AND derived_from_node_id IN (SELECT id FROM canvas_nodes WHERE book_id = ?)
       UNION
       SELECT synth_node_id AS id FROM synthesis_sources WHERE book_id = ?
     )`,
    [bookId, bookId],
  );
  const edgeRows = await db.select<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM canvas_edges
       WHERE project_id IS NOT NULL AND is_deleted = 0
         AND ( (source_kind = 'node' AND source_node_id IN (SELECT id FROM canvas_nodes WHERE book_id = ?))
            OR (target_kind = 'node' AND target_node_id IN (SELECT id FROM canvas_nodes WHERE book_id = ?)) )`,
    [bookId, bookId],
  );
  return {
    projects: projRows.map(r => r.project_id),
    affectedSynthNodes: synthRows[0]?.n ?? 0,
    affectedEdges: edgeRows[0]?.n ?? 0,
  };
}
/**
 * 议题1 派生（fork）：项目镜头下编辑一个引用节点的瞬间，把它复制为项目原生副本（带首次编辑内容），
 * 原引用节点在本项目隐藏并指向副本，本项目研究边改连到副本——整个过程经 Rust 命令单事务原子完成。
 * 返回构造好的副本 CanvasNode（供 store 即时替换内存）。
 */
export async function forkReferenceNode(
  projectId: string,
  originalNodeId: string,
  label: string,
  detail: NodeDetail | null,
): Promise<CanvasNode> {
  const copyId = crypto.randomUUID();
  const now = Date.now();
  const detailJson = serializeNodeDetail(detail);
  if (isTauri()) {
    await invoke('fork_canvas_node', {
      input: { projectId, originalNodeId, copyId, label, detailJson, createdAt: now, now },
    });
  }
  return {
    id: copyId,
    bookId: null,
    projectId,
    clusterId: null,
    label,
    detail,
    nodeSource: 'user',
    derivedFromNodeId: originalNodeId,
    positionX: 0,
    positionY: 0,
    positionLocked: false,
    createdAt: now,
  };
}

/** 撤销 fork：删副本 + 清 derive override + 还原研究边端点 → 恢复引用态。Rust 单事务原子。 */
export async function unforkReferenceNode(projectId: string, originalNodeId: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('unfork_canvas_node', { input: { projectId, originalNodeId } });
}

/**
 * 项目内隐藏一个引用节点（exclude）：写一条无副本的 override，项目视图隐藏该引用节点、原书不受影响。
 * 单语句写入，无需 Rust 事务。可撤销（restoreExcludedNode）。
 */
export async function excludeReferenceNode(projectId: string, nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const kind: OverrideKind = 'exclude';
  await execWithRetry(
    db,
    `INSERT OR IGNORE INTO project_node_overrides
       (project_id, original_node_id, kind, replacement_node_id, created_at)
     VALUES (?, ?, ?, NULL, ?)`,
    [projectId, nodeId, kind, Date.now()],
  );
}

/** 撤销项目内隐藏：删除该 exclude override 行 → 引用节点重新出现在项目视图。 */
export async function restoreExcludedNode(projectId: string, nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `DELETE FROM project_node_overrides WHERE project_id = ? AND original_node_id = ? AND kind = 'exclude'`,
    [projectId, nodeId],
  );
}
