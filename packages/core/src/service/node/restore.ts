/**
 * 从备份恢复数据库（架构 v2 任务 B6）。
 *
 * 分两步，中间隔一次服务重启——库只有服务这一个连接，换库文件必须在连接关着的时候做：
 *   1. prepareRestore（服务在跑时，x.backup.restore 调）：检查选中的备份能打开、完整、版本不比本份代码新；
 *      把当前库 VACUUM INTO 到 backups/pre-restore/（「反悔」就是再从这份恢复）；落一个待办文件
 *      service/restore-pending.json。然后服务退出，主进程马上把它拉起来。
 *   2. applyPendingRestore（服务启动、拿到实例锁之后、开库之前）：有待办就把备份拷成库文件——先拷到临时名、
 *      fsync，删掉旧库的 -wal / -shm（留着会被 SQLite 当成新库的日志回放），再改名顶替。结局写进
 *      service/restore-last.json（设置页读），待办删掉。出错则库原样不动、结局记失败。
 *
 * 只恢复数据库（书库、设置、阅读进度、模型用量……），wiki 页面文件不动（它们有自己的 git 历史）。
 * 恢复的备份版本比当前旧时，开库后照常走 schema 迁移（迁移前还会再备份一次）。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import path from 'node:path';

import { latestSchemaVersion } from '../../db/node.js';
import type { SqlExecutor } from '../../db/types.js';
import { backupsDir, dailyBackupsDir, preMigrationBackupsDir, preRestoreBackupsDir } from '../../paths.js';
import { parseBackupStamp, vacuumBackup } from './backups.js';

/** 恢复前备份留几份 */
export const PRE_RESTORE_KEEP = 5;

export type BackupKind = 'manual' | 'daily' | 'pre-migration' | 'pre-restore';

export interface BackupEntry {
  kind: BackupKind;
  /** 文件名（不含目录）；恢复时与 kind 一起传回来 */
  name: string;
  /** 备份时间（毫秒，按文件名里的本地时间） */
  at: number;
  bytes: number;
}

export interface RestoreOutcome {
  ok: boolean;
  /** 完成（或失败）的时间 */
  at: number;
  kind: BackupKind;
  name: string;
  /** 恢复前那份备份的文件名（在 pre-restore 里） */
  preRestore: string;
  error?: string;
}

interface PendingRestore {
  kind: BackupKind;
  name: string;
  source: string;
  preRestore: string;
  requestedAt: number;
}

/** 恢复不了的原因（给界面看的话） */
export class RestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoreError';
  }
}

function dirFor(dataDir: string, kind: BackupKind): string {
  switch (kind) {
    case 'manual':
      return backupsDir(dataDir);
    case 'daily':
      return dailyBackupsDir(dataDir);
    case 'pre-migration':
      return preMigrationBackupsDir(dataDir);
    case 'pre-restore':
      return preRestoreBackupsDir(dataDir);
  }
}

const KINDS: readonly BackupKind[] = ['manual', 'daily', 'pre-migration', 'pre-restore'];

export function isBackupKind(v: unknown): v is BackupKind {
  return typeof v === 'string' && (KINDS as readonly string[]).includes(v);
}

const pendingFile = (dataDir: string) => path.join(dataDir, 'service', 'restore-pending.json');
const lastFile = (dataDir: string) => path.join(dataDir, 'service', 'restore-last.json');

/** 四个备份目录里认得出的备份，新的在前 */
export async function listAllBackups(dataDir: string): Promise<BackupEntry[]> {
  const out: BackupEntry[] = [];
  for (const kind of KINDS) {
    const dir = dirFor(dataDir, kind);
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const at = parseBackupStamp(name);
      if (!at) continue;
      const st = await fs.stat(path.join(dir, name)).catch(() => null);
      if (!st?.isFile()) continue;
      out.push({ kind, name, at: at.getTime(), bytes: st.size });
    }
  }
  return out.sort((a, b) => b.at - a.at || b.name.localeCompare(a.name));
}

/** kind + 文件名 → 绝对路径；名字只能是那个目录里的一个备份文件（挡住 ../ 之类） */
export function resolveBackup(dataDir: string, kind: unknown, name: unknown): string {
  if (!isBackupKind(kind)) throw new RestoreError(`未知的备份种类：${String(kind)}`);
  if (typeof name !== 'string' || name !== path.basename(name) || name.startsWith('.') || !parseBackupStamp(name)) {
    throw new RestoreError(`不是备份文件：${String(name)}`);
  }
  return path.join(dirFor(dataDir, kind), name);
}

/** 打开备份看一眼：能开、quick_check 通过、schema 版本不比本份代码新。返回它的 schema 版本 */
export function inspectBackup(file: string): number {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch (e) {
    throw new RestoreError(`备份打不开：${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    let check: string;
    try {
      const rows = db.prepare('PRAGMA quick_check').all() as Array<Record<string, unknown>>;
      check = rows.map((r) => String(Object.values(r)[0])).join('; ');
    } catch (e) {
      throw new RestoreError(`备份不是有效的数据库：${e instanceof Error ? e.message : String(e)}`);
    }
    if (check !== 'ok') throw new RestoreError(`备份已损坏（${check.slice(0, 200)}）`);
    let version = 0;
    try {
      const row = db.prepare('SELECT version FROM schema_version LIMIT 1').get() as { version?: number } | undefined;
      version = Number(row?.version ?? 0);
    } catch {
      version = 0;
    }
    if (version <= 0) throw new RestoreError('备份里没有数据库版本信息，不像是本 app 的库');
    const latest = latestSchemaVersion();
    if (version > latest) throw new RestoreError(`备份来自更新版本的 app（库版本 v${version}，当前认识到 v${latest}），请先升级 app`);
    return version;
  } finally {
    db.close();
  }
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
  const fh = await fs.open(temp, 'w');
  try {
    await fh.writeFile(JSON.stringify(data, null, 2));
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fs.rename(temp, file);
}

async function pruneOld(dir: string, keep: number): Promise<void> {
  const names = (await fs.readdir(dir).catch(() => [] as string[]))
    .filter((n) => !n.startsWith('.') && parseBackupStamp(n))
    .sort((a, b) => parseBackupStamp(b)!.getTime() - parseBackupStamp(a)!.getTime() || b.localeCompare(a));
  for (const n of names.slice(keep)) await fs.rm(path.join(dir, n), { force: true });
}

export interface PrepareRestoreOptions {
  dataDir: string;
  /** 在仓储队列里独占跑（备份当前库那一下） */
  exclusive<T>(fn: (ex: SqlExecutor) => Promise<T>): Promise<T>;
  kind: unknown;
  name: unknown;
  now?: Date;
}

/** 第一步：检查备份、备份当前库、落待办。返回恢复前那份备份的文件名 */
export async function prepareRestore(opts: PrepareRestoreOptions): Promise<{ preRestore: string; schemaVersion: number }> {
  const source = resolveBackup(opts.dataDir, opts.kind, opts.name);
  const st = await fs.stat(source).catch(() => null);
  if (!st?.isFile()) throw new RestoreError('这份备份已经不在了');
  const schemaVersion = inspectBackup(source);
  const dir = preRestoreBackupsDir(opts.dataDir);
  const preRestore = await opts.exclusive((ex) => vacuumBackup(ex, dir, 'reading-sby-', opts.now));
  // 刚备的那份是最新的，不会被清掉；源文件若在 pre-restore 里且排在 5 份之外，先拷走它再清
  const pending: PendingRestore = {
    kind: opts.kind as BackupKind,
    name: opts.name as string,
    source,
    preRestore: path.basename(preRestore),
    requestedAt: Date.now(),
  };
  if (opts.kind === 'pre-restore') {
    const keepCopy = path.join(dir, `.restore-source.db`);
    await fs.copyFile(source, keepCopy);
    pending.source = keepCopy;
  }
  await pruneOld(dir, PRE_RESTORE_KEEP);
  await writeJsonAtomic(pendingFile(opts.dataDir), pending);
  return { preRestore: pending.preRestore, schemaVersion };
}

/** 有没有待办的恢复 */
export async function hasPendingRestore(dataDir: string): Promise<boolean> {
  return fs.stat(pendingFile(dataDir)).then(() => true, () => false);
}

/**
 * 第二步（开库之前调）：有待办就换库文件。没有待办返回 null。不抛错：失败记进结局，库原样不动。
 */
export async function applyPendingRestore(dataDir: string, dbFile: string): Promise<RestoreOutcome | null> {
  let pending: PendingRestore;
  try {
    pending = JSON.parse(await fs.readFile(pendingFile(dataDir), 'utf8')) as PendingRestore;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    await fs.rm(pendingFile(dataDir), { force: true });
    const outcome: RestoreOutcome = { ok: false, at: Date.now(), kind: 'manual', name: '', preRestore: '', error: '恢复待办文件损坏' };
    await writeJsonAtomic(lastFile(dataDir), outcome).catch(() => {});
    return outcome;
  }
  const base = { at: Date.now(), kind: pending.kind, name: pending.name, preRestore: pending.preRestore };
  let outcome: RestoreOutcome;
  const temp = `${dbFile}.restore-tmp`;
  try {
    inspectBackup(pending.source);
    await fs.rm(temp, { force: true });
    await fs.copyFile(pending.source, temp);
    const fh = await fs.open(temp, 'r+');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
    // 旧库的日志文件不能留：新库文件配旧 WAL 会被 SQLite 回放进去
    await fs.rm(`${dbFile}-wal`, { force: true });
    await fs.rm(`${dbFile}-shm`, { force: true });
    await fs.rename(temp, dbFile);
    outcome = { ok: true, ...base };
  } catch (e) {
    await fs.rm(temp, { force: true }).catch(() => {});
    outcome = { ok: false, ...base, error: e instanceof Error ? e.message : String(e) };
  }
  await fs.rm(pendingFile(dataDir), { force: true });
  await fs.rm(path.join(preRestoreBackupsDir(dataDir), '.restore-source.db'), { force: true }).catch(() => {});
  await writeJsonAtomic(lastFile(dataDir), outcome).catch(() => {});
  return outcome;
}

/** 上一次恢复的结局（设置页显示「已恢复到 … 的备份」或失败原因） */
export async function lastRestore(dataDir: string): Promise<RestoreOutcome | null> {
  try {
    return JSON.parse(await fs.readFile(lastFile(dataDir), 'utf8')) as RestoreOutcome;
  } catch {
    return null;
  }
}
