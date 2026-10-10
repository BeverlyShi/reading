/**
 * projectService.ts — 学习项目（projects）落库层（BEV-176 / B-2）
 *
 * 负责 projects / project_books 的读写。
 * 沿用项目惯例：前端通过 @tauri-apps/plugin-sql 直接读写，isTauri() 守卫。
 *
 * 数据模型来自 A（BEV-157，v20）：projects / project_books；软删列 is_deleted。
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

export interface ProjectSummary {
  id: string;
  name: string;
  kind: ProjectKind;
  sourceTopicId: string | null;
  sourceBookIds: string[];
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

// ── 列表 ──────────────────────────────────────────────────────────────────────

/** 活项目列表（is_deleted=0）。kind 由成员书推导：有来源书=研究型。 */
export async function listProjects(): Promise<ProjectSummary[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<ProjectRow[]>(
    'SELECT id, name, source_topic_id, outline_version, created_at, updated_at FROM projects WHERE is_deleted = 0 ORDER BY updated_at DESC',
  );
  return Promise.all(rows.map(async row => {
    const sourceBookIds = await getProjectBookIds(row.id);
    return {
      id: row.id,
      name: row.name,
      // 有来源书=研究型卡，无书=空项目卡（与 source_topic_id 解耦：「加入项目」可建无主题的书项目）
      kind: (sourceBookIds.length > 0 ? 'research' : 'empty') as ProjectKind,
      sourceTopicId: row.source_topic_id,
      sourceBookIds,
      outlineVersion: row.outline_version ?? 0,
    };
  }));
}

/**
 * 活项目的 id + 名，一条 SELECT。
 * 不走 listProjects：那份还要逐项目查成员书，而这里只需要认出「有哪些主题、它们叫什么」。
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
  return {
    id: row.id,
    name: row.name,
    kind: sourceBookIds.length > 0 ? 'research' : 'empty',
    sourceTopicId: row.source_topic_id,
    sourceBookIds,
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
  const name = bookTitle.trim() || '未命名研究'; // i18n-exception: 写进 projects 表的项目名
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
  const name = topicRows[0]?.name ?? '未命名主题'; // i18n-exception: 写进 projects 表的项目名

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
  }
  return { id, name, created: true };
}

// ── 成员书 ────────────────────────────────────────────────────────────────────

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

