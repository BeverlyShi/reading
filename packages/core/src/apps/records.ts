/**
 * apps/records.ts — 内置应用（便签等）的数据读写，桌面壳命令与测试共用。
 *
 * 应用的数据存在库里（app_projects / app_records，见迁移 v109），页面里的 `reading-app` 围栏块只是一个
 * 视窗：块删了数据不丢。记录的 data 是应用自定义的 JSON 对象，这里只校验「普通对象、不超 64KB」，
 * 结构归各应用自己管。库里存坏的 JSON（手改库、半截写入）读出来当 {}，不让整张列表读挂。
 */
import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../db/types.js';

/** data 序列化后的上限（字节） */
export const APP_RECORD_DATA_MAX_BYTES = 64 * 1024;

export interface AppRecord {
  id: string;
  appId: string;
  projectId: string | null;
  /** 记录属于哪一页（wiki 相对路径）；null = 不属于任何页 */
  page: string | null;
  data: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface AppProject {
  id: string;
  appId: string;
  name: string;
  /** 在哪一页建的（wiki 相对路径） */
  page: string | null;
  createdAt: number;
  updatedAt: number;
}

interface RecordRow {
  id: string;
  app_id: string;
  project_id: string | null;
  page: string | null;
  data: string;
  created_at: number;
  updated_at: number;
}

interface ProjectRow {
  id: string;
  app_id: string;
  name: string;
  page: string | null;
  created_at: number;
  updated_at: number;
}

function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireAppId(appId: unknown): string {
  if (typeof appId !== 'string' || !/^[a-z0-9-]{1,40}$/.test(appId)) {
    throw new Error(`应用标识不合法：${String(appId)}`);
  }
  return appId;
}

function requireId(id: unknown, what: string): string {
  if (typeof id !== 'string' || !id) throw new Error(`缺少${what} id`);
  return id;
}

/** page / projectId 入参：undefined、null、空串都当 null */
function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** data → 存库的 JSON 串；不是普通对象、存不成 JSON 或超 64KB 都拒绝 */
function encodeData(data: unknown): string {
  if (!isPlainObject(data)) throw new Error('应用数据必须是 JSON 对象');
  let text: string;
  try {
    text = JSON.stringify(data);
  } catch {
    throw new Error('应用数据无法存成 JSON');
  }
  if (Buffer.byteLength(text, 'utf8') > APP_RECORD_DATA_MAX_BYTES) {
    throw new Error(`应用数据超过 ${APP_RECORD_DATA_MAX_BYTES / 1024}KB 上限`);
  }
  return text;
}

function decodeData(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return isPlainObject(value) ? value : {};
  } catch {
    return {};
  }
}

function toRecord(row: RecordRow): AppRecord {
  return {
    id: row.id,
    appId: row.app_id,
    projectId: row.project_id,
    page: row.page,
    data: decodeData(row.data),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toProject(row: ProjectRow): AppProject {
  return {
    id: row.id,
    appId: row.app_id,
    name: row.name,
    page: row.page,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

async function getRecord(db: SqlExecutor, id: string): Promise<AppRecord | null> {
  const rows = await db.select<RecordRow[]>('SELECT * FROM app_records WHERE id = ?', [id]);
  return rows[0] ? toRecord(rows[0]) : null;
}

async function getProject(db: SqlExecutor, id: string): Promise<AppProject | null> {
  const rows = await db.select<ProjectRow[]>('SELECT * FROM app_projects WHERE id = ?', [id]);
  return rows[0] ? toProject(rows[0]) : null;
}

// ── 记录 ────────────────────────────────────────────────────────────────────

export interface ListAppRecordsInput {
  appId: string;
  /** undefined = 不按页筛；null = 只要不属于任何页的；字符串 = 只要这一页的 */
  page?: string | null;
  /** 同 page 的三种口径 */
  projectId?: string | null;
}

/** 新的在前 */
export async function listAppRecords(db: SqlExecutor, input: ListAppRecordsInput): Promise<AppRecord[]> {
  const where = ['app_id = ?'];
  const params: unknown[] = [requireAppId(input.appId)];
  for (const [column, value] of [['page', input.page], ['project_id', input.projectId]] as const) {
    if (value === undefined) continue;
    if (value === null) {
      where.push(`${column} IS NULL`);
    } else {
      where.push(`${column} = ?`);
      params.push(value);
    }
  }
  const rows = await db.select<RecordRow[]>(
    `SELECT * FROM app_records WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC`,
    params,
  );
  return rows.map(toRecord);
}

export interface CreateAppRecordInput {
  appId: string;
  page?: string | null;
  projectId?: string | null;
  data: unknown;
}

export async function createAppRecord(db: SqlExecutor, input: CreateAppRecordInput): Promise<AppRecord> {
  const appId = requireAppId(input.appId);
  const data = encodeData(input.data);
  const id = newId('r');
  const now = Date.now();
  await db.execute(
    'INSERT INTO app_records (id, app_id, project_id, page, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, appId, optionalText(input.projectId), optionalText(input.page), data, now, now],
  );
  return (await getRecord(db, id))!;
}

/** 整个替换 data，刷新 updated_at；记录不存在抛错 */
export async function updateAppRecord(db: SqlExecutor, input: { id: string; data: unknown }): Promise<AppRecord> {
  const id = requireId(input.id, '记录');
  const data = encodeData(input.data);
  const { rowsAffected } = await db.execute(
    'UPDATE app_records SET data = ?, updated_at = ? WHERE id = ?',
    [data, Date.now(), id],
  );
  if (rowsAffected === 0) throw new Error(`记录不存在：${id}`);
  return (await getRecord(db, id))!;
}

/** 不存在也不报错 */
export async function deleteAppRecord(db: SqlExecutor, id: string): Promise<void> {
  await db.execute('DELETE FROM app_records WHERE id = ?', [requireId(id, '记录')]);
}

/**
 * 页面改名 / 挪位置后，属于旧路径的记录与项目跟到新路径。所有应用一起挪；返回挪了几条记录。
 * 页面改名发生在界面与 MCP 的多处，谁改了名谁调它。
 */
export async function moveAppRecordsPage(db: SqlExecutor, input: { from: string; to: string }): Promise<number> {
  const from = requireId(input.from, '原页面');
  const to = requireId(input.to, '新页面');
  if (from === to) return 0;
  const now = Date.now();
  const { rowsAffected } = await db.execute(
    'UPDATE app_records SET page = ?, updated_at = ? WHERE page = ?',
    [to, now, from],
  );
  await db.execute('UPDATE app_projects SET page = ?, updated_at = ? WHERE page = ?', [to, now, from]);
  return rowsAffected;
}

// ── 项目 ────────────────────────────────────────────────────────────────────

/** 先建的在前 */
export async function listAppProjects(db: SqlExecutor, appId: string): Promise<AppProject[]> {
  const rows = await db.select<ProjectRow[]>(
    'SELECT * FROM app_projects WHERE app_id = ? ORDER BY created_at ASC, rowid ASC',
    [requireAppId(appId)],
  );
  return rows.map(toProject);
}

function requireName(name: unknown): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) throw new Error('项目名不能为空');
  return trimmed;
}

export async function createAppProject(
  db: SqlExecutor,
  input: { appId: string; name: string; page?: string | null },
): Promise<AppProject> {
  const appId = requireAppId(input.appId);
  const name = requireName(input.name);
  const id = newId('p');
  const now = Date.now();
  await db.execute(
    'INSERT INTO app_projects (id, app_id, name, page, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, appId, name, optionalText(input.page), now, now],
  );
  return (await getProject(db, id))!;
}

export async function renameAppProject(db: SqlExecutor, input: { id: string; name: string }): Promise<AppProject> {
  const id = requireId(input.id, '项目');
  const name = requireName(input.name);
  const { rowsAffected } = await db.execute(
    'UPDATE app_projects SET name = ?, updated_at = ? WHERE id = ?',
    [name, Date.now(), id],
  );
  if (rowsAffected === 0) throw new Error(`项目不存在：${id}`);
  return (await getProject(db, id))!;
}

/**
 * 删项目连带删它下面的记录。外键 CASCADE 依赖连接开着 foreign_keys，这里再显式删一遍记录，
 * 两句包一个事务，连接没开外键也不留孤儿记录。
 */
export async function deleteAppProject(db: SqlExecutor, id: string): Promise<void> {
  const projectId = requireId(id, '项目');
  await db.execute('BEGIN IMMEDIATE');
  try {
    await db.execute('DELETE FROM app_records WHERE project_id = ?', [projectId]);
    await db.execute('DELETE FROM app_projects WHERE id = ?', [projectId]);
    await db.execute('COMMIT');
  } catch (e) {
    await db.execute('ROLLBACK').catch(() => {});
    throw e;
  }
}
