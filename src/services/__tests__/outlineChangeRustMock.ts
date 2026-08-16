/**
 * 大纲 2.0 阶段 2b 的跨表原子写走 Rust 单事务命令 apply_outline_change_op。
 * 执行器的行为测试要驱动真实数据变化，这里在测试内存库上原样执行 Rust
 * apply_outline_change_op_in_pool 的 SQL 序列（语义镜像，供 invoke mock 路由调用；
 * 原子性本身由 src-tauri 的 outline_change_op_tests 集成测试覆盖）。
 * 与 moveBookRustMock 同一套办法。
 */
import { getDb } from '../db';

export type OutlineChangeOpMockInput =
  | {
    kind: 'create_node';
    topicId: string; clusterId: string; nodeId: string; text: string; nodeKind: string;
    islandId: string | null; parentClusterId: string | null; sortKey: number | null;
    sourceMessageId: string | null; extraSourceMessageIds: string[]; createdAt: number;
  }
  | { kind: 'rewrite_node'; clusterId: string; title: string | null; label: string | null }
  | { kind: 'delete_node'; clusterId: string };

/** 测试专用：让下一次跨表写抛错，模拟「写到一半进程没了」。命中一次后自动解除。 */
let crashArmed = false;
export function armCrashOnce(): void {
  crashArmed = true;
}

export async function simulateOutlineChangeOp(input: OutlineChangeOpMockInput): Promise<void> {
  if (crashArmed) {
    crashArmed = false;
    throw new Error('模拟崩溃：跨表写没写完');
  }
  const db = await getDb();
  if (input.kind === 'create_node') {
    await db.execute(
      `INSERT OR REPLACE INTO canvas_clusters
         (id, book_id, project_id, source_message_id, title, cluster_source, archetype,
          parent_cluster_id, island_id, sort_key, node_kind,
          position_x, position_y, position_locked, is_deleted, created_at)
       VALUES (?, NULL, ?, ?, ?, 'ai', 'card', ?, ?, ?, ?, 0, 0, 0, 0, ?)`,
      [input.clusterId, input.topicId, input.sourceMessageId, input.text,
       input.parentClusterId, input.islandId, input.sortKey, input.nodeKind, input.createdAt],
    );
    await db.execute(
      `INSERT OR REPLACE INTO canvas_nodes
         (id, book_id, project_id, cluster_id, birth_batch_id, label, detail_json,
          node_source, position_x, position_y, position_locked, is_deleted, created_at)
       VALUES (?, NULL, ?, ?, ?, ?, NULL, 'ai', 0, 0, 0, 0, ?)`,
      [input.nodeId, input.topicId, input.clusterId, input.clusterId, input.text, input.createdAt],
    );
    for (const messageId of input.extraSourceMessageIds) {
      await db.execute(
        'INSERT OR IGNORE INTO cluster_merged_sources (cluster_id, message_id, created_at) VALUES (?, ?, ?)',
        [input.clusterId, messageId, input.createdAt],
      );
    }
    return;
  }
  if (input.kind === 'rewrite_node') {
    await db.execute('UPDATE canvas_clusters SET title = ? WHERE id = ?', [input.title, input.clusterId]);
    await db.execute(
      `UPDATE canvas_nodes SET label = ? WHERE cluster_id = ? AND is_deleted = 0
         AND (SELECT COUNT(*) FROM canvas_nodes WHERE cluster_id = ? AND is_deleted = 0) = 1`,
      [input.label, input.clusterId, input.clusterId],
    );
    return;
  }
  await db.execute(
    `DELETE FROM canvas_edges
       WHERE (source_kind = 'node' AND source_node_id IN (SELECT id FROM canvas_nodes WHERE cluster_id = ?))
          OR (target_kind = 'node' AND target_node_id IN (SELECT id FROM canvas_nodes WHERE cluster_id = ?))`,
    [input.clusterId, input.clusterId],
  );
  await db.execute(
    `DELETE FROM canvas_edges
       WHERE (source_kind = 'cluster' AND source_node_id = ?)
          OR (target_kind = 'cluster' AND target_node_id = ?)`,
    [input.clusterId, input.clusterId],
  );
  for (const sql of [
    'DELETE FROM canvas_materials WHERE cluster_id = ?',
    'DELETE FROM canvas_nodes WHERE cluster_id = ?',
    'DELETE FROM cluster_embeddings WHERE cluster_id = ?',
    'DELETE FROM cluster_merged_sources WHERE cluster_id = ?',
    'DELETE FROM canvas_clusters WHERE id = ?',
  ]) {
    await db.execute(sql, [input.clusterId]);
  }
}
