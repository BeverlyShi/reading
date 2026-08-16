/**
 * projectService.ts — 学习项目（projects）落库层（BEV-176 / B-2）
 *
 * 负责 projects / project_books 的读写与「项目层产出」统计。
 * 沿用项目惯例：前端通过 @tauri-apps/plugin-sql 直接读写，isTauri() 守卫。
 *
 * 数据模型来自 A（BEV-157，v20）：projects / project_books / canvas_* 锚点 book XOR project；
 * 软删列 is_deleted（projects 的 is_deleted 由本期 v21 追加）。
 *
 * BEV-194：「主题即研究」概念合并后，「项目」对用户不可见、projects 仅作画布幕后载体；
 * 项目级解散/撤销（dissolve/restore）下线，主题删除时由 Rust delete_topic_with_degrade 一并清理。
 */

import { getDb } from './db';
import { isTauri } from './env';

type DbLike = Awaited<ReturnType<typeof getDb>>;

// ── 类型 ──────────────────────────────────────────────────────────────────────

/** 研究型（挂主题，有来源书）/ 空项目（自顶向下，无主题） */
export type ProjectKind = 'research' | 'empty';

/** 项目层产出统计（卡片副标题 + 影响预览共用） */
export interface ProjectStats {
  /** N 来源：成员书数 */
  sourceCount: number;
  /** M 节点：项目全景里的 live 节点总数（成员书 live ∪ project 锚，减 override），与 loadProjectScope 口径一致 */
  nodeCount: number;
  /** K 归纳：project 锚 AI 节点（住综合区） */
  synthCount: number;
  /** 手建/派生：project 锚 user 节点（含双击改过断 live 的派生副本） */
  userNodeCount: number;
  /** 跨书连线：project 锚边 */
  crossEdgeCount: number;
  /** 领地/综合区：project 锚簇 */
  territoryCount: number;
  /** 空项目「未接地」：project 锚、无书溯源的发散节点（MVP 口径，G 后续校准） */
  ungrounded: number;
  /** 空项目「已接地」：MVP 暂记 0，待 G（BEV-163）接地流程落地后校准 */
  grounded: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  kind: ProjectKind;
  sourceTopicId: string | null;
  sourceBookIds: string[];
  stats: ProjectStats;
  /** 大纲乐观并发版本号（大纲 2.0 / v78）：Agent 按它提交计划，对不上整批驳回。 */
  outlineVersion: number;
}

interface ProjectRow {
  id: string;
  name: string;
  source_topic_id: string | null;
  outline_version: number | null;
  created_at: number;
  updated_at: number;
}

// ── 写入小工具（遇 SQLITE_BUSY 重试，复刻 canvasService.execWithRetry）─────────────

async function execWithRetry(db: DbLike, sql: string, params: unknown[], retries = 4): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await db.execute(sql, params);
      return;
    } catch (e) {
      const msg = String(e);
      if (attempt < retries && /database is locked|code:\s*5/i.test(msg)) {
        await new Promise(r => setTimeout(r, 150 * (attempt + 1)));
        continue;
      }
      throw e;
    }
  }
}

async function count(db: DbLike, sql: string, params: unknown[]): Promise<number> {
  const rows = await db.select<Array<{ n: number }>>(sql, params);
  return rows[0]?.n ?? 0;
}

// M 节点纳入判定（BEV-160 决策2）：project 锚 OR（成员书 且 被策展纳入）的节点。
// 与 loadProjectScope 的 node 过滤完全一致（成员关系 AND 纳入），避免「卡片计数」与「全景实际可见」漂移。
const INCLUDED_NODE_FILTER =
  `(project_id = ? OR (book_id IN (SELECT book_id FROM project_books WHERE project_id = ?)
      AND id IN (SELECT target_id FROM project_node_inclusions WHERE project_id = ? AND target_kind = 'node')))`;

// ── 统计 ──────────────────────────────────────────────────────────────────────

/** 项目层产出统计。全部 is_deleted=0 过滤。 */
export async function getProjectStats(projectId: string): Promise<ProjectStats> {
  const empty: ProjectStats = {
    sourceCount: 0, nodeCount: 0, synthCount: 0, userNodeCount: 0,
    crossEdgeCount: 0, territoryCount: 0, ungrounded: 0, grounded: 0,
  };
  if (!isTauri()) return empty;
  const db = await getDb();
  const [sourceCount, nodeCount, synthCount, userNodeCount, crossEdgeCount, territoryCount, ungrounded] =
    await Promise.all([
      count(db, 'SELECT COUNT(*) AS n FROM project_books WHERE project_id = ?', [projectId]),
      // M 节点：与 loadProjectScope 的 node 过滤同口径（project 锚 ∪（成员 且 纳入），减 override）
      count(db,
        `SELECT COUNT(*) AS n FROM canvas_nodes WHERE is_deleted = 0 AND node_type != 'content' AND ${INCLUDED_NODE_FILTER}
           AND id NOT IN (SELECT original_node_id FROM project_node_overrides WHERE project_id = ?)`,
        [projectId, projectId, projectId, projectId]),
      count(db, `SELECT COUNT(*) AS n FROM canvas_nodes WHERE is_deleted = 0 AND project_id = ? AND node_source = 'ai'`, [projectId]),
      count(db, `SELECT COUNT(*) AS n FROM canvas_nodes WHERE is_deleted = 0 AND node_type != 'content' AND project_id = ? AND node_source = 'user'`, [projectId]),
      count(db, 'SELECT COUNT(*) AS n FROM canvas_edges WHERE is_deleted = 0 AND project_id = ?', [projectId]),
      count(db, 'SELECT COUNT(*) AS n FROM canvas_clusters WHERE is_deleted = 0 AND project_id = ?', [projectId]),
      // 未接地（空项目卡）：project 锚、无书溯源的节点（MVP 口径）
      count(db, `SELECT COUNT(*) AS n FROM canvas_nodes WHERE is_deleted = 0 AND node_type != 'content' AND project_id = ? AND derived_from_node_id IS NULL AND node_source = 'user'`, [projectId]),
    ]);
  return { sourceCount, nodeCount, synthCount, userNodeCount, crossEdgeCount, territoryCount, ungrounded, grounded: 0 };
}

// ── 列表 ──────────────────────────────────────────────────────────────────────

/** 活项目列表（is_deleted=0）+ 每项统计。kind 由 source_topic_id 推导：挂主题=研究型。 */
export async function listProjects(): Promise<ProjectSummary[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<ProjectRow[]>(
    'SELECT id, name, source_topic_id, outline_version, created_at, updated_at FROM projects WHERE is_deleted = 0 ORDER BY updated_at DESC',
  );
  return Promise.all(rows.map(async row => {
    const sourceBookIds = await getProjectBookIds(row.id);
    const stats = await getProjectStats(row.id);
    return {
      id: row.id,
      name: row.name,
      // 有来源书=研究型卡，无书=空项目卡（与 source_topic_id 解耦：「加入项目」可建无主题的书项目）
      kind: (sourceBookIds.length > 0 ? 'research' : 'empty') as ProjectKind,
      sourceTopicId: row.source_topic_id,
      sourceBookIds,
      stats,
      outlineVersion: row.outline_version ?? 0,
    };
  }));
}

/**
 * 活项目的 id + 名，一条 SELECT（agentV2 范围解析的取值域用）。
 * 不走 listProjects：那份每个项目还要跑七条 COUNT 凑统计，而这里只需要认出「有哪些主题、
 * 它们叫什么」，统计一个字都用不上——那是提问热路径上纯白烧的扇出。
 */
export async function listProjectRefs(): Promise<Array<{ id: string; name: string }>> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; name: string }>>(
    'SELECT id, name FROM projects WHERE is_deleted = 0 ORDER BY updated_at DESC',
  );
  return rows.map(row => ({ id: row.id, name: row.name }));
}

/**
 * 全部项目的成员书（project_id → book_id[]，各自按 added_at 升序），一条 SELECT 后内存分组。
 * 「每个项目查一次 getProjectBookIds」在项目多起来之后就是 N+1，而 project_books 整张表
 * 本就只有几十上百行，一次拉回来比逐项目往返便宜得多。已解散项目的行照样在结果里，
 * 调用方按活项目清单取用即可。
 */
export async function listProjectMemberBooks(): Promise<Record<string, string[]>> {
  if (!isTauri()) return {};
  const db = await getDb();
  const rows = await db.select<Array<{ project_id: string; book_id: string }>>(
    'SELECT project_id, book_id FROM project_books ORDER BY added_at',
  );
  const byProject: Record<string, string[]> = {};
  for (const row of rows) {
    (byProject[row.project_id] ??= []).push(row.book_id);
  }
  return byProject;
}

/** 单个活项目的元信息（工作区面包屑/切换器用）。不存在/已解散返回 null。 */
export async function getProject(projectId: string): Promise<ProjectSummary | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<ProjectRow[]>(
    'SELECT id, name, source_topic_id, outline_version, created_at, updated_at FROM projects WHERE id = ? AND is_deleted = 0',
    [projectId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  const sourceBookIds = await getProjectBookIds(row.id);
  const stats = await getProjectStats(row.id);
  return {
    id: row.id,
    name: row.name,
    kind: sourceBookIds.length > 0 ? 'research' : 'empty',
    sourceTopicId: row.source_topic_id,
    sourceBookIds,
    stats,
    outlineVersion: row.outline_version ?? 0,
  };
}

/** 项目成员书 id（切换器「项目来源」用）。 */
export async function getProjectBookIds(projectId: string): Promise<string[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ book_id: string }>>(
    'SELECT book_id FROM project_books WHERE project_id = ? ORDER BY added_at',
    [projectId],
  );
  return rows.map(r => r.book_id);
}

// ── 创建 / 升级 ─────────────────────────────────────────────────────────────────

export interface PromoteResult {
  id: string;
  name: string;
  /** true=本次新建；false=该主题已有活项目，直接复用（一主题一项目幂等） */
  created: boolean;
}

/**
 * 用单本书新建研究项目（AC2「加入项目」：书无主题时走此路）。项目名=书名，source_topic_id=NULL，
 * 把本书加入成员层。不涉及「一主题一项目」（无主题约束）。
 */
export async function createProjectFromBook(bookId: string, bookTitle: string): Promise<PromoteResult> {
  const id = crypto.randomUUID();
  const name = bookTitle.trim() || '未命名研究';
  if (!isTauri()) return { id, name, created: true };
  const db = await getDb();
  const now = Date.now();
  await execWithRetry(
    db,
    'INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES (?, ?, NULL, 0, ?, ?)',
    [id, name, now, now],
  );
  await execWithRetry(
    db,
    'INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)',
    [id, bookId, now],
  );
  // 注：节点不在此自动导入。进项目默认空画布、手动「导入书籍节点」（BEV-160 评审 2026-06-10 改）。
  // 自底向上「展开研究」要把当前这本带进来，由调用方（ReaderPage.handleJoinProject）显式 includeAllOfBook。
  return { id, name, created: true };
}

/**
 * BEV-246（散书 = 单成员主题）：打开未归类书时，找或建这本书「自己的」单成员研究项目
 * （source_topic_id=NULL、成员仅此一本）。其已有的 book 锚节点经 loadProjectScope 按成员关系
 * 实时显示（BEV-242 去并入后「成员即可见」，无需再写并入闸门）。**幂等、零迁移、零数据复制**：
 * 已存在该书的单成员项目则复用；老的 book 锚节点原地不动。只匹配「单成员 + 无主题」项目，
 * 避免与用户手建的多书研究项目混淆。返回该项目 id（非 Tauri 环境返回合成 id，供 UI 路由占位）。
 */
export async function ensureBookProject(bookId: string, bookTitle: string): Promise<string> {
  if (!isTauri()) return crypto.randomUUID();
  const db = await getDb();
  const existing = await db.select<Array<{ id: string }>>(
    `SELECT p.id FROM projects p
       JOIN project_books pb ON pb.project_id = p.id AND pb.book_id = ?
      WHERE p.is_deleted = 0 AND p.source_topic_id IS NULL
        AND (SELECT COUNT(*) FROM project_books x WHERE x.project_id = p.id) = 1
      ORDER BY p.created_at LIMIT 1`,
    [bookId],
  );
  return existing.length > 0
    ? existing[0].id
    : (await createProjectFromBook(bookId, bookTitle)).id;
}

/**
 * 主题升级为研究型项目（AC2）。一主题一项目：已有活项目则直接返回其 id/name（不报错、不重复建）；
 * 否则新建项目（名=主题名）并把该主题所有书灌入成员层。
 */
export async function promoteTopicToProject(topicId: string): Promise<PromoteResult> {
  if (!isTauri()) return { id: crypto.randomUUID(), name: '', created: false };
  const db = await getDb();

  // 1. 查该主题的活项目（部分唯一索引保证至多一个）
  const existing = await db.select<ProjectRow[]>(
    'SELECT id, name, source_topic_id, outline_version, created_at, updated_at FROM projects WHERE source_topic_id = ? AND is_deleted = 0 LIMIT 1',
    [topicId],
  );
  if (existing.length > 0) {
    return { id: existing[0].id, name: existing[0].name, created: false };
  }

  // 2. 主题名 → 项目名
  const topicRows = await db.select<Array<{ name: string }>>('SELECT name FROM topics WHERE id = ?', [topicId]);
  const name = topicRows[0]?.name ?? '未命名主题';

  // 3. 建项目 + 灌成员书（该主题所有书）
  const id = crypto.randomUUID();
  const now = Date.now();
  await execWithRetry(
    db,
    'INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)',
    [id, name, topicId, now, now],
  );
  const books = await db.select<Array<{ id: string }>>('SELECT id FROM books WHERE topic_id = ?', [topicId]);
  for (const b of books) {
    await execWithRetry(
      db,
      'INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)',
      [id, b.id, now],
    );
    // 不自动导入节点：主题升级后画布默认空白，由用户在画布「导入书籍节点」逐本整本导入
    // （BEV-160 评审 2026-06-10：进项目空画布起步）。成员关系仍灌入（决定可导入候选 + 接地）。
  }
  return { id, name, created: true };
}

// ── 成员书 / 策展纳入（BEV-160 / D · 决策2）─────────────────────────────────────────

/** 把一本书加入项目成员层（加书弹窗选定后）。幂等。 */
export async function addSourceBook(projectId: string, bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    'INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)',
    [projectId, bookId, Date.now()],
  );
}

/** 已导入（有纳入记录）的书 id 列表——「导入书籍节点」按钮的候选过滤 + 全导入置灰判定用。 */
export async function listImportedBookIds(projectId: string): Promise<string[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ book_id: string }>>(
    'SELECT DISTINCT book_id FROM project_node_inclusions WHERE project_id = ?',
    [projectId],
  );
  return rows.map(r => r.book_id);
}

/** 整张纳入一本书的所有 live 节点 + 簇（导入书籍节点 / 展开研究带入当前书用）。 */
export async function includeAllOfBook(projectId: string, bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();
  await execWithRetry(
    db,
    `INSERT OR IGNORE INTO project_node_inclusions (project_id, book_id, target_kind, target_id, added_at)
       SELECT ?, book_id, 'node', id, ? FROM canvas_nodes WHERE book_id = ? AND is_deleted = 0`,
    [projectId, now, bookId],
  );
  await execWithRetry(
    db,
    `INSERT OR IGNORE INTO project_node_inclusions (project_id, book_id, target_kind, target_id, added_at)
       SELECT ?, book_id, 'cluster', id, ? FROM canvas_clusters WHERE book_id = ? AND is_deleted = 0`,
    [projectId, now, bookId],
  );
}

/**
 * 框选加入（AC1）：把用户在某书画布框选的节点/簇纳入项目全景，并保持簇完整性——
 *   选了簇 → 连带其 live 子节点；选了带簇的节点 → 连带其簇（保证全景里有父容器渲染）。
 */
export async function includeNodes(
  projectId: string,
  bookId: string,
  picks: { nodeIds: string[]; clusterIds: string[] },
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();
  const nodeIds = new Set(picks.nodeIds);
  const clusterIds = new Set(picks.clusterIds);

  if (clusterIds.size) {
    const ph = [...clusterIds].map(() => '?').join(',');
    const children = await db.select<Array<{ id: string }>>(
      `SELECT id FROM canvas_nodes WHERE is_deleted = 0 AND cluster_id IN (${ph})`, [...clusterIds],
    );
    children.forEach(r => nodeIds.add(r.id));
  }
  if (nodeIds.size) {
    const ph = [...nodeIds].map(() => '?').join(',');
    const parents = await db.select<Array<{ cluster_id: string | null }>>(
      `SELECT DISTINCT cluster_id FROM canvas_nodes WHERE id IN (${ph}) AND cluster_id IS NOT NULL`, [...nodeIds],
    );
    parents.forEach(r => { if (r.cluster_id) clusterIds.add(r.cluster_id); });
  }

  for (const id of nodeIds) {
    await execWithRetry(
      db,
      `INSERT OR IGNORE INTO project_node_inclusions (project_id, book_id, target_kind, target_id, added_at)
         VALUES (?, ?, 'node', ?, ?)`,
      [projectId, bookId, id, now],
    );
  }
  for (const id of clusterIds) {
    await execWithRetry(
      db,
      `INSERT OR IGNORE INTO project_node_inclusions (project_id, book_id, target_kind, target_id, added_at)
         VALUES (?, ?, 'cluster', ?, ?)`,
      [projectId, bookId, id, now],
    );
  }
}
