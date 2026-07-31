/**
 * canvas/clusters.ts — 簇（canvas_clusters）写入 / 卡面更新 / 位置 / 树与折叠态 / 删整簇。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry, assertExactlyOneAnchor } from './dbUtil';
import { serializeNodeDetail } from './detail';
import { insertEdge } from './edges';
import { normalizeGroup } from './nodes';
import type { CanvasCluster, CanvasNode, CanvasEdge, CanvasArchetype } from './types';

/**
 * 写入一个簇及其节点、簇内边。
 * 顺序 execute（先簇后节点再边，满足外键依赖）。
 * 注：tauri-plugin-sql 走连接池，跨多次 execute 的手动 BEGIN/COMMIT 不可靠，故不用手动事务。
 * 写入量极小（1 簇 + ≤6 节点 + ≤6 边），与项目其他 service 的单条 execute 写法保持一致。
 * nodes / edges 的 id 已由调用方生成（edge 的 source/target 指向 nodes 的 id）。
 */
export async function insertCluster(
  cluster: CanvasCluster,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();

  assertExactlyOneAnchor(cluster.bookId, cluster.projectId, '簇');
  await execWithRetry(
    db,
    `INSERT INTO canvas_clusters
       (id, book_id, project_id, source_book_id, source_message_id, source_quote, title, cluster_source, headline, archetype, loop_note, parent_cluster_id, island_id, outline_json, sort_key, position_x, position_y, position_locked, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [cluster.id, cluster.bookId, cluster.projectId, cluster.sourceBookId, cluster.sourceMessageId, cluster.sourceQuote,
     cluster.title, cluster.clusterSource, cluster.headline ?? null, cluster.archetype ?? null, cluster.loopNote ?? null, cluster.parentClusterId,
     // island_id：新簇恒 null（待分组/落位后再挂岛）；撤销还原快照簇时携带原岛 id，岛仍在即复链回原岛
     //（岛已被空岛回收则链悬空，useIslandLayout 对悬空 island_id 安全降级为未分组，待重新分组时收编）。
     cluster.islandId ?? null,
     cluster.outline?.length ? JSON.stringify(cluster.outline) : null,
     // sort_key：原先漏在 INSERT 之外（只有 updateClusterSortKey 这条 UPDATE 会写）。
     // 建簇时给不了序 → 同一批建的簇 created_at 全相同，canvasTree 的
     // orderKey = sortKey ?? createdAt 退化成平局，顺序不确定（框架维度必须锁序）。
     // 顺带修好一个存量隐患：撤销还原快照簇时 sortKey 也一直在丢，还原后岛内次序会变。
     // 存量调用方一律不传 sortKey → 写 null，与改前完全一致。
     cluster.sortKey ?? null,
     cluster.positionX, cluster.positionY, cluster.positionLocked ? 1 : 0, cluster.createdAt],
  );
  for (const n of nodes) {
    assertExactlyOneAnchor(n.bookId, n.projectId, '节点');
    await execWithRetry(
      db,
      `INSERT INTO canvas_nodes
         (id, book_id, project_id, cluster_id, birth_batch_id, label, detail_json, node_source, slot, order_index, position_x, position_y, position_locked, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [n.id, n.bookId, n.projectId, n.clusterId, cluster.id, n.label, serializeNodeDetail(n.detail), n.nodeSource,
       n.slot ?? null, n.orderIndex ?? null,
       n.positionX, n.positionY, n.positionLocked ? 1 : 0, n.createdAt],
    );
  }
  for (const e of edges) {
    await insertEdge(e, db);
  }
}
/** 更新簇主题标题（BEV-153：用户双击簇标题手改；空串存 null） */
export async function updateClusterTitle(clusterId: string, title: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const t = title.trim();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET title = ?, user_edited = 1 WHERE id = ?`,
    [t.length ? t : null, clusterId],
  );
}

/** BEV-294 / PR6：编辑结论卡一句话结论（headline）。空串置 null。 */
export async function updateClusterHeadline(clusterId: string, headline: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const h = headline.trim();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET headline = ?, user_edited = 1 WHERE id = ?`,
    [h.length ? h : null, clusterId],
  );
}
/**
 * BEV-295：same_as 合并时把被删候选簇的来源消息转记到目标簇名下，保住 since_last 总结边界。
 * 幂等（主键去重）；目标簇删除时由 deleteCluster 显式清理。
 */
export async function recordMergedSourceMessage(clusterId: string, messageId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT OR IGNORE INTO cluster_merged_sources (cluster_id, message_id, created_at) VALUES (?, ?, ?)`,
    [clusterId, messageId, Date.now()],
  );
}

/**
 * BEV-295：整合重写落库（AI 路径专用）——更新卡面字段但【不置 user_edited】。
 * title/headline 传 undefined = 保留原值（目标簇被用户编辑过时的保护路径）。
 */
export async function updateClusterCardAuto(
  clusterId: string,
  card: { title?: string; headline?: string; archetype: CanvasArchetype; loopNote: string | null },
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const sets: string[] = ['archetype = ?', 'loop_note = ?'];
  const args: unknown[] = [card.archetype, card.loopNote];
  if (card.title !== undefined) { sets.push('title = ?'); args.push(card.title.trim() || null); }
  if (card.headline !== undefined) { sets.push('headline = ?'); args.push(card.headline.trim() || null); }
  args.push(clusterId);
  await execWithRetry(db, `UPDATE canvas_clusters SET ${sets.join(', ')} WHERE id = ?`, args);
}

/** BEV-295：岛内显式排序键（parallel 插目标簇下方）。null 回退 createdAt 旧序。 */
export async function updateClusterSortKey(clusterId: string, sortKey: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_clusters SET sort_key = ? WHERE id = ?`, [sortKey, clusterId]);
}

/** 结论卡折叠态落库（岛模式原地展开/收起）：true=展开 / false=折叠。 */
export async function updateClusterExpanded(clusterId: string, expanded: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET card_expanded = ? WHERE id = ?`,
    [expanded ? 1 : 0, clusterId],
  );
}

/** 树折叠态落库（岛内多级簇干支脉络）：true=折叠 / false=展开。 */
export async function updateClusterCollapsed(clusterId: string, collapsed: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET collapsed = ? WHERE id = ?`,
    [collapsed ? 1 : 0, clusterId],
  );
}

/** 改簇父簇（BEV-261 child_of / reparent）：落库。null = 一级簇。 */
export async function updateClusterParent(clusterId: string, parentId: string | null): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET parent_cluster_id = ? WHERE id = ?`,
    [parentId, clusterId],
  );
}

/** 更新簇整体位置（拖整簇 / 自动摆放落库） */
export async function updateClusterPosition(clusterId: string, x: number, y: number, locked = true): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET position_x = ?, position_y = ?, position_locked = ? WHERE id = ?`,
    [x, y, locked ? 1 : 0, clusterId],
  );
}
/**
 * 删除整簇：连带删除簇内节点，以及以这些节点为端点的所有边（含跨簇边）。
 * 不依赖 FK 级联（tauri-plugin-sql 未必开启 PRAGMA foreign_keys），显式按
 * 边 → 节点 → 簇 顺序删除，保证无孤儿数据。
 */
export async function deleteCluster(clusterId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  // BEV-202：删前记下簇内节点牵涉的合并组（成员可能来自别的批次），删后归一化，保证别批次的
  // 存活成员不被孤立、组仍有主。跨批次「降级保留 + 提示」的完整体验是 BEV-205，建在此之上。
  const grpRows = await db.select<Array<{ merge_group_id: string }>>(
    `SELECT DISTINCT merge_group_id FROM canvas_nodes WHERE cluster_id = ? AND merge_group_id IS NOT NULL`,
    [clusterId],
  );
  // 空岛回收（尽力而为）：删前记下该簇所属岛（island_id 只落在顶层簇），删后若该岛再无存活成员则连岛一并删。
  // 否则删掉岛里最后一张卡会剩下永久「0 簇」空壳岛（重新提炼覆盖 / 手动删卡 / same_as 并入删候选皆走此处）。
  // 读失败 → islandId 留 null、跳过回收，绝不连累删簇本身（回收失败由 deleteEmptyIslands 加载时兜底）。
  let islandId: string | null = null;
  try {
    const islRows = await db.select<Array<{ island_id: string | null }>>(
      `SELECT island_id FROM canvas_clusters WHERE id = ?`, [clusterId],
    );
    islandId = islRows[0]?.island_id ?? null;
  } catch (e) {
    console.warn('[canvas] 读簇所属岛失败，跳过空岛回收:', e);
  }
  // 1) 清掉以簇内节点为端点的边（含跨簇节点边）
  await execWithRetry(
    db,
    `DELETE FROM canvas_edges
       WHERE (source_kind = 'node' AND source_node_id IN (SELECT id FROM canvas_nodes WHERE cluster_id = ?))
          OR (target_kind = 'node' AND target_node_id IN (SELECT id FROM canvas_nodes WHERE cluster_id = ?))`,
    [clusterId, clusterId],
  );
  // 2) BEV-154：清掉「以这个簇本身为端点」的簇连线
  await execWithRetry(
    db,
    `DELETE FROM canvas_edges
       WHERE (source_kind = 'cluster' AND source_node_id = ?)
          OR (target_kind = 'cluster' AND target_node_id = ?)`,
    [clusterId, clusterId],
  );
  await execWithRetry(db, `DELETE FROM canvas_nodes WHERE cluster_id = ?`, [clusterId]);
  // BEV-295：簇向量与合并来源转记不依赖 FK 级联，显式清理
  await execWithRetry(db, `DELETE FROM cluster_embeddings WHERE cluster_id = ?`, [clusterId]);
  await execWithRetry(db, `DELETE FROM cluster_merged_sources WHERE cluster_id = ?`, [clusterId]);
  await execWithRetry(db, `DELETE FROM canvas_clusters WHERE id = ?`, [clusterId]);
  for (const g of grpRows) await normalizeGroup(db, g.merge_group_id);
  // 该簇原属岛若再无存活成员 → 单条原子 DELETE 清空岛（NOT EXISTS 内联判空，省一次 SELECT + 天然原子）。
  // 尽力而为、失败不上抛：岛回收是二级操作，簇已删成功；不让它连累调用方（removeCluster）的内存更新，
  // 且残留空岛由 deleteEmptyIslands 加载时兜底。
  if (islandId) {
    try {
      await execWithRetry(
        db,
        `DELETE FROM canvas_islands
          WHERE id = ?
            AND NOT EXISTS (SELECT 1 FROM canvas_clusters WHERE island_id = ? AND is_deleted = 0)`,
        [islandId, islandId],
      );
    } catch (e) {
      console.warn('[canvas] 空岛回收失败（加载时会兜底）:', e);
    }
  }
}
