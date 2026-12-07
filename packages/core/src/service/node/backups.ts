/**
 * 数据库自动备份（架构 v2 任务 A2）：schema 迁移前备份、每日备份，以及两类备份的保留规则。
 *
 * 备份目录（都在数据目录的 backups/ 下，见 core/paths.ts）：
 *   · backups/                 手动备份（system.backup、「开始整理」前那一份）——用户发起的，这里不清理；
 *   · backups/daily/           每天第一次启动、空闲之后一份；保留最近 7 天每天一份 + 最近 4 周每周一份；
 *   · backups/pre-migration/   schema 迁移前一份，文件名带迁移前的版本号；保留最近 3 份。
 *
 * 一律用 VACUUM INTO 拷：连同还在 WAL 里没落进主文件的写，得到一份自洽的库（直接拷文件会漏 WAL）。
 * 先写到同目录的隐藏临时名，成功再改名，目录里看得见的备份一定是完整的。
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import type { SqlExecutor } from '../../db/types.js';

export const DAILY_KEEP_DAYS = 7;
export const WEEKLY_KEEP_WEEKS = 4;
export const PRE_MIGRATION_KEEP = 3;

/** 备份文件名里的时间：本地时间 `YYYYMMDD-HHmmss`，按名字排就是按时间排 */
export function backupStamp(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const STAMP_RE = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-\d+)?\.db$/;

/** 从备份文件名里认回时间（本地时间）；认不出返回 null（不是本模块写的文件，清理时不碰） */
export function parseBackupStamp(name: string): Date | null {
  const m = STAMP_RE.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const date = new Date(y, mo - 1, d, h, mi, s);
  return Number.isNaN(date.getTime()) ? null : date;
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

/**
 * 把库 VACUUM INTO 到 dir/<prefix><时间>.db，返回绝对路径。ex 必须是不排队的执行器（调用方已在仓储队列里），
 * 失败时不留半截文件。
 */
export async function vacuumBackup(ex: SqlExecutor, dir: string, prefix: string, now: Date = new Date()): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  let file = path.join(dir, `${prefix}${backupStamp(now)}.db`);
  for (let n = 2; await exists(file); n++) file = path.join(dir, `${prefix}${backupStamp(now)}-${n}.db`);
  const temp = path.join(dir, `.${path.basename(file)}.partial`);
  await fs.rm(temp, { force: true });
  try {
    await ex.execute(`VACUUM INTO '${temp.replace(/'/g, "''")}'`);
    await fs.rename(temp, file);
  } catch (e) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw e;
  }
  return file;
}

interface BackupFile {
  file: string;
  at: Date;
}

async function listBackups(dir: string): Promise<BackupFile[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const out: BackupFile[] = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const at = parseBackupStamp(name);
    if (at) out.push({ file: path.join(dir, name), at });
  }
  // 新的在前
  return out.sort((a, b) => b.at.getTime() - a.at.getTime() || b.file.localeCompare(a.file));
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** 本地时间的那一周（周一开始）：取那周周一的日期当键 */
function weekKey(d: Date): string {
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  return dayKey(monday);
}

/**
 * 每日备份的去留：最近 7 个有备份的日子各留当天最新一份；再往前，最近 4 个有备份的周各留那周最新一份。
 * 份数上限 7 + 4。返回要删的文件（新的在前）。
 */
export function dailyToPrune(files: readonly BackupFile[]): string[] {
  const sorted = [...files].sort((a, b) => b.at.getTime() - a.at.getTime());
  const keep = new Set<string>();
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const f of sorted) {
    const day = dayKey(f.at);
    if (days.size < DAILY_KEEP_DAYS && !days.has(day)) {
      days.add(day);
      weeks.add(weekKey(f.at));
      keep.add(f.file);
    }
  }
  // 按周补：已被「按天」留下的那些周不再多留一份，往前数 4 个别的周
  let extraWeeks = 0;
  for (const f of sorted) {
    if (keep.has(f.file)) continue;
    const week = weekKey(f.at);
    if (weeks.has(week)) continue;
    if (extraWeeks >= WEEKLY_KEEP_WEEKS) break;
    weeks.add(week);
    keep.add(f.file);
    extraWeeks++;
  }
  return sorted.filter((f) => !keep.has(f.file)).map((f) => f.file);
}

export async function pruneDailyBackups(dir: string): Promise<string[]> {
  const doomed = dailyToPrune(await listBackups(dir));
  for (const f of doomed) await fs.rm(f, { force: true });
  return doomed;
}

export async function prunePreMigrationBackups(dir: string, keep = PRE_MIGRATION_KEEP): Promise<string[]> {
  const doomed = (await listBackups(dir)).slice(keep).map((f) => f.file);
  for (const f of doomed) await fs.rm(f, { force: true });
  return doomed;
}

/** 今天（本地时间）有没有每日备份 */
export async function hasDailyBackupFor(dir: string, now: Date = new Date()): Promise<boolean> {
  const today = dayKey(now);
  return (await listBackups(dir)).some((f) => dayKey(f.at) === today);
}

export interface DailyBackupOptions {
  dir: string;
  /** 在仓储队列里独占跑一段（备份期间别的库请求排在后面） */
  exclusive<T>(fn: (ex: SqlExecutor) => Promise<T>): Promise<T>;
  /** 最近一次有客户端请求的时间（ms）；空闲 = 这之后 idleMs 内没有新请求 */
  lastActivity(): number;
  /** 启动后先等这么久再看（默认 2 分钟：开窗口那一阵请求最密） */
  firstDelayMs?: number;
  /** 要求的空闲时长（默认 30 秒） */
  idleMs?: number;
  /** 多久再看一次（app 开着跨过午夜也能补上当天那份；默认 1 小时） */
  intervalMs?: number;
  note?(r: { kind: string } & Record<string, unknown>): void;
  now?(): Date;
  /** 把真正备份的那一段登记成后台任务（任务 B3，jobs.list 看得到）；不给就直接跑 */
  asJob?<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * 每日备份：启动后等一会儿，空闲时（idleMs 内没有请求）看今天有没有备份，没有就备一份并清理；
 * 之后每 intervalMs 再看一次。计时器不挡进程退出。
 */
export class DailyBackup {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private running: Promise<void> | null = null;

  constructor(private readonly opts: DailyBackupOptions) {}

  start(): void {
    this.arm(this.opts.firstDelayMs ?? 2 * 60_000);
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** 等手上那次备份跑完（测试用） */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private arm(ms: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async tick(): Promise<void> {
    this.timer = null;
    if (this.closed) return;
    const idleMs = this.opts.idleMs ?? 30_000;
    const quietFor = Date.now() - this.opts.lastActivity();
    if (quietFor < idleMs) {
      // 还在忙：等到够安静了再看
      this.arm(idleMs - quietFor + 50);
      return;
    }
    this.running = this.runOnce().then(() => {}).finally(() => {
      this.running = null;
    });
    await this.running;
    this.arm(this.opts.intervalMs ?? 60 * 60_000);
  }

  /** 今天没有就备一份并清理；返回新备份的路径（今天已有返回 null） */
  async runOnce(): Promise<string | null> {
    const now = this.opts.now?.() ?? new Date();
    try {
      if (await hasDailyBackupFor(this.opts.dir, now)) return null;
      const t0 = performance.now();
      const work = async () => {
        const file = await this.opts.exclusive((ex) => vacuumBackup(ex, this.opts.dir, 'reading-sby-', now));
        return { file, pruned: await pruneDailyBackups(this.opts.dir) };
      };
      const { file, pruned } = await (this.opts.asJob ? this.opts.asJob(work) : work());
      this.opts.note?.({ kind: 'backup', reason: 'daily', ms: Math.round(performance.now() - t0), pruned: pruned.length });
      return file;
    } catch (e) {
      this.opts.note?.({ kind: 'backup-failed', reason: 'daily', error: e instanceof Error ? e.message : String(e) });
      return null;
    }
  }
}
