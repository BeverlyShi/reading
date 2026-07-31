/**
 * canvas/nodes.ts — 节点（canvas_nodes）增删改 / 位置 / 范围化坐标 / 软合并 / 内容节点对账 / 来源出处。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry, assertExactlyOneAnchor, type DbLike } from './dbUtil';
import { serializeNodeDetail } from './detail';
import type { CanvasNode, NodeDetail, CanvasScope, EndpointKind } from './types';

/**
 * 把节点改挂到某簇并落定簇内相对坐标（BEV-153 框选成簇 reparent）。
 * TODO(BEV-171 G3)：项目视图 authoring 落地后，此处需校验「节点锚 == 目标簇锚」，拒绝跨锚挂载。
 * M1 为单书 authoring（节点与簇恒同 book 锚），该不变量天然成立，故暂不加运行时查询（避开热路径开销）。
 */
export async function updateNodeCluster(nodeId: string, clusterId: string, x: number, y: number, locked = true): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET cluster_id = ?, position_x = ?, position_y = ?, position_locked = ? WHERE id = ?`,
    [clusterId, x, y, locked ? 1 : 0, nodeId],
  );
}

/** 更新节点相对位置（拖单节点落库） */
export async function updateNodePosition(nodeId: string, x: number, y: number, locked = true): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET position_x = ?, position_y = ?, position_locked = ? WHERE id = ?`,
    [x, y, locked ? 1 : 0, nodeId],
  );
}

/**
 * 范围化坐标写入（R2 / G4 / 难点2 写侧）：project 镜头的节点/簇坐标存进 `canvas_layout`（绝对坐标），
 * 不动节点/簇自带的 position 列（book 镜头坐标源，保持原义、零污染）。主键 upsert。
 * book 镜头不走这里——继续用 updateNodePosition / updateClusterPosition 写列。
 */
export async function upsertLayout(
  scope: CanvasScope, targetKind: EndpointKind, targetId: string, x: number, y: number, locked = true,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y, locked)
       VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope_kind, scope_id, target_kind, target_id)
       DO UPDATE SET x = excluded.x, y = excluded.y, locked = excluded.locked`,
    [scope.kind, scope.id, targetKind, targetId, x, y, locked ? 1 : 0],
  );
}
/** 新建单个节点（工具栏「+节点」落游离节点 / 框选成簇前的用户节点） */
export async function insertNode(node: CanvasNode): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  assertExactlyOneAnchor(node.bookId, node.projectId, '节点');
  await execWithRetry(
    db,
    `INSERT INTO canvas_nodes
       (id, book_id, project_id, cluster_id, birth_batch_id, label, detail_json, node_source, slot, order_index, position_x, position_y, position_locked, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [node.id, node.bookId, node.projectId, node.clusterId, node.clusterId, node.label, serializeNodeDetail(node.detail),
     node.nodeSource, node.slot ?? null, node.orderIndex ?? null, node.positionX, node.positionY, node.positionLocked ? 1 : 0, node.createdAt],
  );
}

/** BEV-294 / PR6：批量改卡内板块的阅读顺序（编辑态插入同级后顺延）。 */
export async function updateNodeOrderIndexes(pairs: Array<{ id: string; orderIndex: number }>): Promise<void> {
  if (!isTauri() || pairs.length === 0) return;
  const db = await getDb();
  for (const p of pairs) {
    await execWithRetry(db, `UPDATE canvas_nodes SET order_index = ? WHERE id = ?`, [p.orderIndex, p.id]);
  }
}

/**
 * 内容节点 ensure（BEV-190 / 阶段一，验收修复后升级为「双向对账」）：
 * 进入主题画布时，让 live 内容节点与项目成员书严格一一对应——
 *  1. 成员书缺节点 → 补建；
 *  2. 节点指向的书不在成员名单（书被删除 / 删后重导致 id 更换 / 移出主题）→ 软删收走（幽灵节点）；
 *  3. 同一本书有多张卡（历史竞态产物）→ 只留最早一张，其余软删。
 * 摆位：新建的排成横排（y=-240，与概念簇区分开），positionLocked=1 不参与簇自动摆放；
 * 用户拖动后走现有 updateNodePosition 持久化。返回是否有变更（供调用方决定要不要重载画布）。
 */
export async function ensureContentNodes(
  projectId: string,
  books: Array<{ id: string; title: string }>,
): Promise<boolean> {
  if (!isTauri()) return false;
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; content_book_id: string }>>(
    `SELECT id, content_book_id FROM canvas_nodes
      WHERE project_id = ? AND node_type = 'content' AND is_deleted = 0 AND content_book_id IS NOT NULL
      ORDER BY created_at`,
    [projectId],
  );
  const memberIds = new Set(books.map(b => b.id));
  // 收走：幽灵（书不在成员名单）+ 重复（同书第二张起）
  const seen = new Set<string>();
  const staleIds: string[] = [];
  for (const r of rows) {
    if (!memberIds.has(r.content_book_id) || seen.has(r.content_book_id)) staleIds.push(r.id);
    else seen.add(r.content_book_id);
  }
  if (staleIds.length > 0) {
    const ph = staleIds.map(() => '?').join(',');
    await execWithRetry(db, `UPDATE canvas_nodes SET is_deleted = 1 WHERE id IN (${ph})`, staleIds);
  }
  // 补建缺的
  const missing = books.filter(b => !seen.has(b.id));
  const now = Date.now();
  let i = seen.size; // 接着保留下来的往右排，避免补建时叠在第一格
  for (const b of missing) {
    await execWithRetry(
      db,
      `INSERT INTO canvas_nodes
         (id, book_id, project_id, cluster_id, label, detail_json, node_source,
          node_type, content_book_id, position_x, position_y, position_locked, created_at)
       VALUES (?, NULL, ?, NULL, ?, NULL, 'user', 'content', ?, ?, ?, 1, ?)`,
      [crypto.randomUUID(), projectId, b.title, b.id, i * 210, -240, now],
    );
    i += 1;
  }
  return staleIds.length > 0 || missing.length > 0;
}

/**
 * 更新节点内容（属性面板改 标签 / 类型 / 摘要）。
 * 一旦用户改过，node_source 置 'user'——供「重新提炼覆盖前侦测用户节点」用（BEV-153）。
 */
export async function updateNode(nodeId: string, label: string, detail: NodeDetail | null): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET label = ?, detail_json = ?, node_source = 'user' WHERE id = ?`,
    [label, serializeNodeDetail(detail), nodeId],
  );
}

/**
 * AI 补全专用的 detail 写回：只写 detail_json，**不碰 label、不碰 node_source**。
 * 与 updateNode 的区别是刻意的——updateNode 把 node_source='user' 写死在 SQL 里，
 * 第二段补全若复用它会把卡标成「用户编辑过」，导致：
 *   (a) messageClusterHasUserEdits 误报 → 用户下次点提炼被弹假的「会覆盖你的修改」；
 *   (b) 补全自身的 nodeSource==='user' 守卫自毒，后续写入全被自己挡掉。
 * 命名对齐仓库已有的「AI 写、不算用户编辑」约定（updateClusterCardAuto）。
 */
export async function updateNodeDetailAuto(nodeId: string, detail: NodeDetail | null): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET detail_json = ? WHERE id = ?`,
    [serializeNodeDetail(detail), nodeId],
  );
}

/**
 * 删除单个节点：先删「以该节点为端点」的边（kind=node），再删节点本身。
 * 簇连线（kind=cluster）端点是簇 id，与节点删除无关、不受影响。
 */
export async function deleteNode(nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  // BEV-202：删前记下它所属的合并组，删后归一化（主被删 → 另立新主；剩 ≤1 张 → 整组解散）
  const grpRows = await db.select<Array<{ merge_group_id: string | null }>>(
    `SELECT merge_group_id FROM canvas_nodes WHERE id = ?`, [nodeId],
  );
  await execWithRetry(
    db,
    `DELETE FROM canvas_edges
       WHERE (source_kind = 'node' AND source_node_id = ?)
          OR (target_kind = 'node' AND target_node_id = ?)`,
    [nodeId, nodeId],
  );
  await execWithRetry(db, `DELETE FROM canvas_nodes WHERE id = ?`, [nodeId]);
  const groupId = grpRows[0]?.merge_group_id;
  if (groupId) await normalizeGroup(db, groupId);
}
// ── 软合并（BEV-200 / 去重①·数据层 BEV-202）──────────────────────────────────────
// 软合并 = 底层节点不销毁，同一 merge_group_id 的节点渲染为一张卡（折叠呈现在 BEV-204 渲染层做）。
// 本组函数只动「分组 / 主」两个字段，不删节点、不改连线、不动内容与位置 → 一切随时可拆。
// ×N 不单独存：读时 = 组内 live 成员数（删一个自动减一）。「该不该合」由 BEV-203 判定，本层只落库。

/** 组归一化（内部）：组内 live 成员 ≤1 → 整组清空（退回独立）；≥2 但无主 → 最早一张升主。 */
export async function normalizeGroup(db: DbLike, groupId: string): Promise<void> {
  const members = await db.select<Array<{ id: string; merge_is_primary: number }>>(
    `SELECT id, merge_is_primary FROM canvas_nodes
       WHERE merge_group_id = ? AND is_deleted = 0 ORDER BY created_at`,
    [groupId],
  );
  if (members.length <= 1) {
    // 清掉所有挂此组号的行（含已软删的），不留游离组号
    await execWithRetry(db, `UPDATE canvas_nodes SET merge_group_id = NULL, merge_is_primary = 0 WHERE merge_group_id = ?`, [groupId]);
    return;
  }
  if (!members.some(m => m.merge_is_primary === 1)) {
    await execWithRetry(db, `UPDATE canvas_nodes SET merge_is_primary = 1 WHERE id = ?`, [members[0].id]);
  }
}

/**
 * 合并：把 secondaryNodeIds 并入 primaryNodeId 所在的合并组（primary 无组则新建）。
 * primary 标主、其余清零；被并入节点若原属别组，离开后那些旧组自动归一化（可能解散）。
 * 只落库分组关系——连线 / 内容 / 位置一律不动，底层节点全部存活 → 随时可拆。返回组 id。
 */
export async function mergeNodes(primaryNodeId: string, secondaryNodeIds: string[]): Promise<string> {
  if (!isTauri()) return '';
  const db = await getDb();
  const ids = [...new Set([primaryNodeId, ...secondaryNodeIds])];
  if (ids.length < 2) throw new Error('合并至少需要两个不同的节点');

  const ph = ids.map(() => '?').join(',');
  const rows = await db.select<Array<{ id: string; book_id: string | null; project_id: string | null; merge_group_id: string | null }>>(
    `SELECT id, book_id, project_id, merge_group_id FROM canvas_nodes WHERE id IN (${ph}) AND is_deleted = 0`,
    ids,
  );
  if (rows.length !== ids.length) throw new Error('合并失败：部分节点不存在或已删除');
  const primary = rows.find(r => r.id === primaryNodeId);
  if (!primary) throw new Error('合并失败：主节点不存在');
  // 同锚校验：合并只在同一本书 / 同一项目内（与连线、簇同纪律）
  const anchorKey = (r: { book_id: string | null; project_id: string | null }) => `${r.book_id ?? ''}|${r.project_id ?? ''}`;
  const key0 = anchorKey(primary);
  if (rows.some(r => anchorKey(r) !== key0)) throw new Error('合并失败：节点锚点不一致（跨书 / 跨项目不可合并）');

  const groupId = primary.merge_group_id ?? crypto.randomUUID();
  const oldGroups = [...new Set(rows.map(r => r.merge_group_id).filter((g): g is string => !!g && g !== groupId))];

  await execWithRetry(db, `UPDATE canvas_nodes SET merge_group_id = ? WHERE id IN (${ph})`, [groupId, ...ids]);
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET merge_is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END
       WHERE merge_group_id = ? AND is_deleted = 0`,
    [primaryNodeId, groupId],
  );
  for (const g of oldGroups) await normalizeGroup(db, g);
  return groupId;
}

/** 改主：在节点所在合并组内把它设为代表（主），其余清零。不在任何组中则忽略。 */
export async function setMergePrimary(nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const rows = await db.select<Array<{ merge_group_id: string | null }>>(
    `SELECT merge_group_id FROM canvas_nodes WHERE id = ?`, [nodeId],
  );
  const groupId = rows[0]?.merge_group_id;
  if (!groupId) return;
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET merge_is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END
       WHERE merge_group_id = ? AND is_deleted = 0`,
    [nodeId, groupId],
  );
}

/** 解散整个合并组：组内所有成员退回独立卡。底层节点 / 连线 / 内容全不动（纯拆分组）。 */
export async function dissolveMergeGroup(groupId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_nodes SET merge_group_id = NULL, merge_is_primary = 0 WHERE merge_group_id = ?`, [groupId]);
}

/** 拆出单张：把一个节点移出其合并组；移出后剩 ≤1 张则整组自动解散，移走的若是主则组内另立新主。 */
export async function unmergeNode(nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const rows = await db.select<Array<{ merge_group_id: string | null }>>(
    `SELECT merge_group_id FROM canvas_nodes WHERE id = ?`, [nodeId],
  );
  const groupId = rows[0]?.merge_group_id;
  if (!groupId) return;
  await execWithRetry(db, `UPDATE canvas_nodes SET merge_group_id = NULL, merge_is_primary = 0 WHERE id = ?`, [nodeId]);
  await normalizeGroup(db, groupId);
}
// ── BEV-244：节点来源出处（深读召回 provenance）──────────────────────────────────
/** 画布节点 → 来源句的引文 + 定位。cfi=EPUB epubcfi（转写来源留 null，跳转走时间码）。 */
export interface NodeSource {
  bookId: string;
  quote: string;
  cfi: string | null;
}

/** 读一个节点的来源出处（按 seq 升序；无来源返回空数组）。供「看原文·引文卡」与 D 消费。 */
export async function getNodeSources(nodeId: string): Promise<NodeSource[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ book_id: string; quote: string; cfi: string | null }>>(
    'SELECT book_id, quote, cfi FROM canvas_node_sources WHERE node_id = ? ORDER BY seq',
    [nodeId],
  );
  return rows.map(r => ({ bookId: r.book_id, quote: r.quote, cfi: r.cfi }));
}

/** 写一个节点的来源出处（覆盖式：先清后写，按数组次序定 seq）。提炼到画布时调用。 */
export async function setNodeSources(nodeId: string, sources: NodeSource[]): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();
  await execWithRetry(db, 'DELETE FROM canvas_node_sources WHERE node_id = ?', [nodeId]);
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    await execWithRetry(
      db,
      'INSERT INTO canvas_node_sources (node_id, book_id, quote, cfi, seq, created_at) VALUES (?,?,?,?,?,?)',
      [nodeId, s.bookId, s.quote, s.cfi, i, now],
    );
  }
}
