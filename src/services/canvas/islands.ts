/**
 * canvas/islands.ts — 岛（canvas_islands，群岛模型）读写：分组 / 命名 / 落位 / 顺序 / 空岛回收。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry, assertExactlyOneAnchor, SCOPE_COL, type DbLike } from './dbUtil';
import { toIsland, type IslandRow } from './mappers';
import { islandCoordOrder, isChapterIsland, ISLAND_ORDER_GAP } from './order';
import type { CanvasIsland, CanvasScope } from './types';

/** 取某镜头下的全部岛（按 created_at 稳定排序）。非 Tauri → 空。 */
export async function loadIslands(scope: CanvasScope): Promise<CanvasIsland[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  const rows = await db.select<IslandRow[]>(
    `SELECT * FROM canvas_islands WHERE ${col} = ? ORDER BY created_at`, [scope.id],
  );
  return rows.map(toIsland);
}

/** 本镜头当前最大 order_index 之后的下一个章节序号（新章节排最后）。 */
async function nextIslandOrderIndex(db: DbLike, island: CanvasIsland): Promise<number> {
  const col = island.bookId != null ? SCOPE_COL.book : SCOPE_COL.project;
  const anchorId = island.bookId ?? island.projectId;
  const rows = await db.select<Array<{ max_order: number | null }>>(
    `SELECT MAX(order_index) AS max_order FROM canvas_islands WHERE ${col} = ?`, [anchorId],
  );
  return (rows[0]?.max_order ?? 0) + ISLAND_ORDER_GAP;
}

/**
 * 写入一个岛（锚点恰一个非空，与簇同口径）。
 * order_index（大纲 2.0 章节顺序事实源）：传了就原样写（快照重建等要保原序），
 * 没传则追加到本镜头当前最大序号之后——所有建岛路径都经此funnel，故「新章节排最后」自动成立。
 * 例外：inbox 哨兵岛不进章节序，order_index 恒空。
 */
export async function insertIsland(island: CanvasIsland): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  assertExactlyOneAnchor(island.bookId, island.projectId, '岛');
  const orderIndex = isChapterIsland(island)
    ? island.orderIndex ?? await nextIslandOrderIndex(db, island)
    : null;
  await execWithRetry(
    db,
    `INSERT INTO canvas_islands
       (id, book_id, project_id, title, title_locked, position_x, position_y, position_locked,
        order_index, kind, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [island.id, island.bookId, island.projectId, island.title, island.titleLocked ? 1 : 0,
     island.positionX, island.positionY, island.positionLocked ? 1 : 0,
     orderIndex, island.kind ?? 'chapter', island.createdAt],
  );
}

/** 改章节顺序号（大纲 2.0）。只动 order_index，与岛坐标（布局）互不影响。 */
export async function updateIslandOrderIndex(islandId: string, orderIndex: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_islands SET order_index = ? WHERE id = ?`, [orderIndex, islandId]);
}

/**
 * 存量补写（大纲 2.0 阶段 2a，代码侧 ensure、不进迁移）：本镜头里 order_index 为空的岛，
 * 按**翻转前的岛坐标派生序**补写序号 —— 补写后用户看到的章节顺序与翻转前一模一样。
 * 已有序号的岛不动；全部已有值时零写入（幂等，每次装载都可安全重跑）。
 * inbox 哨兵岛不进章节序 → 跳过、order_index 恒空（本阶段还不创建 inbox 岛）。
 *
 * @param loaded 已在外层读到的岛（loadScope 装载链路传入，省一次往返）；不传则自行读库。
 * @returns 补写后的岛（内存镜像同步更新，调用方直接用它 set 进 store）。
 */
export async function ensureIslandOrder(scope: CanvasScope, loaded?: CanvasIsland[]): Promise<CanvasIsland[]> {
  const islands = loaded ?? await loadIslands(scope);
  if (!isTauri()) return islands;
  const missing = islands.filter(i => i.orderIndex == null && isChapterIsland(i));
  if (missing.length === 0) return islands;

  let cursor = islands.reduce((max, i) => Math.max(max, i.orderIndex ?? 0), 0);
  const filled = new Map<string, number>();
  for (const isl of [...missing].sort(islandCoordOrder)) {
    cursor += ISLAND_ORDER_GAP;
    await updateIslandOrderIndex(isl.id, cursor);
    filled.set(isl.id, cursor);
  }
  return islands.map(i => (filled.has(i.id) ? { ...i, orderIndex: filled.get(i.id)! } : i));
}

/** 待整理区哨兵岛的岛名（章节列表里不出现，只在大纲底部的待整理区段落里露出）。 */
export const INBOX_ISLAND_TITLE = '待整理区';

/**
 * 取（没有就建）本镜头的 inbox 哨兵岛（大纲 2.0 · PRD 5.7：每个研究主题一个待整理区）。
 * **懒创建**——只在第一次要往待整理区放东西时调，装载链路不建：空的哨兵岛既是噪音，
 * 也会被 deleteEmptyIslands 当空壳回收。
 * 哨兵岛不进章节序（order_index 恒空，isChapterIsland 一律过滤），坐标留 0（画布侧的
 * 特殊落点几何另行处理），titleLocked=true 避免自动命名把它改成普通章节名。
 * 非 Tauri 环境下 insertIsland 是空操作，这里仍返回同形状的内存对象供调用方走完流程。
 */
export async function ensureInboxIsland(scope: CanvasScope): Promise<CanvasIsland> {
  const existing = (await loadIslands(scope)).find(i => i.kind === 'inbox');
  if (existing) return existing;
  const island: CanvasIsland = {
    id: crypto.randomUUID(),
    bookId: scope.kind === 'book' ? scope.id : null,
    projectId: scope.kind === 'project' ? scope.id : null,
    title: INBOX_ISLAND_TITLE,
    titleLocked: true,
    positionX: 0,
    positionY: 0,
    positionLocked: false,
    orderIndex: null,
    kind: 'inbox',
    createdAt: Date.now(),
  };
  await insertIsland(island);
  return island;
}

/** 自动改岛名（兜底命名 / 并列升级为上位主题）：只改 title，不动 title_locked。 */
export async function setIslandTitleAuto(islandId: string, title: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_islands SET title = ? WHERE id = ?`, [title.trim(), islandId]);
}

/** 用户手改岛名：改 title 且置 title_locked=1，此后自动命名逻辑永不覆盖（BEV-277 / T4 接线）。 */
export async function renameIslandByUser(islandId: string, title: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, `UPDATE canvas_islands SET title = ?, title_locked = 1 WHERE id = ?`, [title.trim(), islandId],
  );
}


/** 更新岛整体位置（拖岛 / pin 落库）。locked=true → buildIslandLayout 视为固定、不参与装箱。
 *  大纲 2.0：坐标只管画布布局，**不碰 order_index** —— 拖岛不改章节顺序。 */
export async function updateIslandPosition(islandId: string, x: number, y: number, locked = true): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_islands SET position_x = ?, position_y = ?, position_locked = ? WHERE id = ?`,
    [x, y, locked ? 1 : 0, islandId],
  );
}

/** 把簇分配到某岛（拖簇换岛 / 自动分组落库）。null = 移出岛（未分组）。 */
export async function assignClusterToIsland(clusterId: string, islandId: string | null): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_clusters SET island_id = ? WHERE id = ?`, [islandId, clusterId]);
}

/**
 * 为一个簇新建一个岛并把它挂进去（BEV-277：independent 落位 = 开新岛）。
 * 岛名先用传入的 name（一般是簇标题兜底），titleLocked=false（自动名，可被后续并列升级）。
 * 锚点取**镜头**（与 regroupIslands 同口径）——簇恒锚来源书（BEV-229），项目镜头下若按簇锚会建出
 * 书锚的岛、被 loadIslands(project) 漏掉而掉「未分组」。簇与岛靠 island_id 关联，锚点可不同。
 * 顺序写入（建岛 → 挂簇），同 deleteIsland 风格、非单事务。返回新岛。
 *
 * @param opts 可选参数：x/y（坐标），positionLocked（是否锁定）。若坐标无效(NaN/Infinity) 回退为 0
 */
export async function createIslandForCluster(scope: CanvasScope, clusterId: string, name: string, opts?: { x?: number; y?: number; positionLocked?: boolean }): Promise<CanvasIsland> {
  const x = opts?.x ?? 0;
  const y = opts?.y ?? 0;
  const validX = Number.isFinite(x) ? x : 0;
  const validY = Number.isFinite(y) ? y : 0;

  const island: CanvasIsland = {
    id: crypto.randomUUID(),
    bookId: scope.kind === 'book' ? scope.id : null,
    projectId: scope.kind === 'project' ? scope.id : null,
    title: name.trim(),
    titleLocked: false,
    positionX: validX,
    positionY: validY,
    positionLocked: opts?.positionLocked ?? false,
    createdAt: Date.now(),
  };
  await insertIsland(island);
  await assignClusterToIsland(clusterId, island.id);
  return island;
}

/** 删除单个岛（BEV-276「整理」保留 pin 岛时用）：先解绑其簇 island_id，再删岛行。 */
export async function deleteIsland(islandId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_clusters SET island_id = NULL WHERE island_id = ?`, [islandId]);
  await execWithRetry(db, `DELETE FROM canvas_islands WHERE id = ?`, [islandId]);
}

/**
 * 清空某镜头的全部岛（重新分组 / 「整理」前的台面清理）。
 * 先解绑本镜头簇的 island_id，再删岛行（硬删——P1 岛不承载不可再生数据，岛名重跑即得）。
 */
export async function clearIslands(scope: CanvasScope): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET island_id = NULL WHERE ${col} = ? AND is_deleted = 0`, [scope.id],
  );
  await execWithRetry(db, `DELETE FROM canvas_islands WHERE ${col} = ?`, [scope.id]);
}

/**
 * 清掉本镜头下「无任何存活成员簇」的空岛（0 簇空壳）。
 * 空岛只可能是历史遗留孤儿——删簇路径已在 deleteCluster 就地回收，但存量老图 / 早期竞态
 * 留下的空壳靠这里在加载时自愈。硬删（岛不承载不可再生数据）。
 *
 * 单条原子 DELETE（不先 SELECT 再删）：既省一次往返，又消掉「SELECT 出空岛→DELETE 之间被落位链
 * 挂上簇→仍按旧 id 删掉」的 TOCTOU 窗口。
 *
 * 关键：岛按镜头列（book/project）锚，但「岛↔簇」的从属只由 `cluster.island_id` 定义，与簇锚点无关——
 * 项目镜头下簇恒锚来源书（BEV-229，project_id 为 NULL）。故外层按 `${col}` 圈定本镜头的岛，
 * 内层子查询**不得**再按镜头列过滤簇（否则项目镜头下子查询恒空 → NOT IN 命中全部岛 → 误删非空岛）。
 */
export async function deleteEmptyIslands(scope: CanvasScope): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  await execWithRetry(
    db,
    `DELETE FROM canvas_islands
      WHERE ${col} = ?
        AND id NOT IN (
          SELECT island_id FROM canvas_clusters
           WHERE island_id IS NOT NULL AND is_deleted = 0
        )`,
    [scope.id],
  );
}
