/**
 * 数据体检（架构方案 v2 任务 A3）：服务在后台对账真源之间的一致性。8 项检查见 checks.ts。
 *
 * 什么时候跑（runtime.ts 挂载）：意图日志恢复了东西之后、schema 迁移之后、内容迁移改了页面之后、每周一次空闲时；
 * 也是杀进程测试的断言工具（一份代码两个用途）。也可以经内部操作 `x.doctor.report` 要上一份报告或现跑一次。
 *
 * 结果去哪：每次一条 `doctor` 诊断日志（各项发现 / 修复数），有发现的项另记一条带样例；最近一份报告落在
 * `<数据目录>/service/doctor-last.json`（重启后设置页也能读到；界面那一行由任务 B6 做，这里不弹窗、不打扰）。
 *
 * 只读为主：自动修复只限派生物与垃圾，见 checks.ts 文件头。
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import type { SqlExecutor } from '../../../db/types.js';
import type { DiagRecord } from '../diagLog.js';
import { CHECKS, type CheckContext, type CheckId, type CheckResult } from './checks.js';

export { CHECKS, isWriteTempName, type CheckId, type CheckResult } from './checks.js';

export type DoctorReason = 'recovery' | 'schema-migration' | 'content-migration' | 'weekly' | 'restore' | 'manual' | 'test';

export interface DoctorReport {
  at: number;
  reason: DoctorReason;
  ms: number;
  /** 发现的不一致总数 */
  found: number;
  /** 其中自动处理了的 */
  fixed: number;
  /** 还没处理的（设置页「发现 N 处数据不一致」的 N） */
  issues: number;
  checks: CheckResult[];
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export interface DoctorRunOptions {
  /** 自动修复（默认 true） */
  fix?: boolean;
  /** 刚写下的东西多久内不算（默认 10 分钟） */
  graceMs?: number;
  /** 临时文件、意图文件多老才自动删（默认一天） */
  staleMs?: number;
  /** git 未提交多久才自动提交（默认一小时） */
  gitMaxAgeMs?: number;
  /** 只报告的项有发现时，隔多久复查（默认 3 秒；测试给 0） */
  confirmDelayMs?: number;
  /** 完整的 integrity_check（默认只有每周那次用，其余 quick_check） */
  fullIntegrity?: boolean;
  /** 只跑这几项（测试用） */
  only?: readonly CheckId[];
  now?: () => number;
}

export interface DoctorDeps {
  db: SqlExecutor;
  exclusive<T>(fn: (ex: SqlExecutor) => Promise<T>): Promise<T>;
  /** 数据目录（意图文件在 service/intents，报告落在 service/doctor-last.json） */
  dataDir: string;
  /** 服务的 wiki 索引：等它建好再查替身与主题 */
  wiki: {
    ready: Promise<unknown>;
    readonly canonicalRoot: string | null;
    aliases(): Promise<Array<{ rel: string; bookId: string }>>;
    topicList(): Promise<Array<{ rel: string; name: string; topicId: string | null }>>;
  };
  note?: (r: DiagRecord) => void;
}

export interface WeeklyOptions {
  /** 两次体检至少隔多久（默认 7 天） */
  intervalMs?: number;
  /** 多久没有请求算空闲（默认 2 分钟） */
  idleMs?: number;
  /** 多久看一次（默认 10 分钟） */
  pollMs?: number;
  /** 过期再这么久还等不到空闲就照跑（默认 1 天） */
  maxDelayMs?: number;
}

async function readSetting(db: SqlExecutor, key: string): Promise<string | null> {
  const rows = await db.select<Array<{ value: string | null }>>('SELECT value FROM settings WHERE key = ?', [key]);
  return rows[0]?.value ?? null;
}

async function realRoot(root: string | null): Promise<string | null> {
  if (!root?.trim()) return null;
  try {
    return await fs.realpath(root);
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class DataDoctor {
  private running: Promise<DoctorReport> | null = null;
  private queued: Promise<DoctorReport> | null = null;
  private last: DoctorReport | null = null;
  private lastActivity = Date.now();
  private weeklyTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private readonly reportFile: string;

  constructor(private readonly deps: DoctorDeps) {
    this.reportFile = path.join(deps.dataDir, 'service', 'doctor-last.json');
  }

  /** 有请求进来（判断空闲用） */
  noteActivity(): void {
    this.lastActivity = Date.now();
  }

  /** 最近一份报告：内存里没有就读上次落盘的 */
  async lastReport(): Promise<DoctorReport | null> {
    if (this.last) return this.last;
    try {
      return JSON.parse(await fs.readFile(this.reportFile, 'utf8')) as DoctorReport;
    } catch {
      return null;
    }
  }

  /**
   * 跑一次。正在跑就排在它后面（只排一次：排着的那次没开始前，再来的请求共用它）。
   */
  run(reason: DoctorReason, opts: DoctorRunOptions = {}): Promise<DoctorReport> {
    if (!this.running) {
      // 排着的那次挂在 running 后面，running 一结束它就调回这里、从头开始
      this.running = this.runNow(reason, opts).finally(() => {
        this.running = null;
        this.queued = null;
      });
      return this.running;
    }
    if (this.queued) return this.queued;
    const current = this.running;
    this.queued = current.catch(() => null).then(() => this.run(reason, opts));
    return this.queued;
  }

  /** 每周一次，挑空闲时跑。上次时间看落盘的报告 */
  startWeekly(opts: WeeklyOptions = {}): void {
    if (this.weeklyTimer || this.closed) return;
    const interval = opts.intervalMs ?? 7 * DAY;
    const idle = opts.idleMs ?? 2 * 60 * 1000;
    const maxDelay = opts.maxDelayMs ?? DAY;
    const tick = async () => {
      if (this.running || this.closed) return;
      const last = await this.lastReport();
      const due = (last?.at ?? 0) + interval;
      const now = Date.now();
      if (now < due) return;
      if (now - this.lastActivity < idle && now - due < maxDelay) return;
      await this.run('weekly', { fullIntegrity: true }).catch(() => {});
    };
    this.weeklyTimer = setInterval(() => void tick(), opts.pollMs ?? 10 * 60 * 1000);
    this.weeklyTimer.unref?.();
  }

  /** 等手上这次（和排着的那次）体检跑完 */
  async idle(): Promise<void> {
    while (this.running || this.queued) await (this.queued ?? this.running)!.catch(() => null);
  }

  close(): void {
    this.closed = true;
    if (this.weeklyTimer) clearInterval(this.weeklyTimer);
    this.weeklyTimer = null;
  }

  private async runNow(reason: DoctorReason, opts: DoctorRunOptions): Promise<DoctorReport> {
    const { deps } = this;
    const now = opts.now ?? Date.now;
    const t0 = performance.now();
    await deps.wiki.ready;
    const root = await readSetting(deps.db, 'wiki_root').catch(() => null);
    const rootAbs = deps.wiki.canonicalRoot ?? (await realRoot(root));
    const ctxFor = (): CheckContext => ({
      db: deps.db,
      exclusive: deps.exclusive,
      root: root?.trim() ? root : null,
      rootAbs,
      intentsDir: path.join(deps.dataDir, 'service', 'intents'),
      aliases: () => deps.wiki.aliases(),
      topics: async () => (await deps.wiki.topicList()).map((t) => ({ rel: t.rel, name: t.name, topicId: t.topicId })),
      now: now(),
      fix: opts.fix ?? true,
      graceMs: opts.graceMs ?? 10 * 60 * 1000,
      staleMs: opts.staleMs ?? DAY,
      gitMaxAgeMs: opts.gitMaxAgeMs ?? HOUR,
      fullIntegrity: opts.fullIntegrity ?? false,
      noteDroppedIntent: (info) => deps.note?.({ kind: 'doctor-dropped-intent', ...info }),
    });
    const runOne = async (check: (typeof CHECKS)[number]): Promise<CheckResult> => {
      const c0 = performance.now();
      try {
        const r = await check.run(ctxFor());
        return { ...r, ms: Math.round(performance.now() - c0) };
      } catch (e) {
        return { id: check.id, status: 'error', found: 0, fixed: 0, samples: [], note: errText(e).slice(0, 300), ms: Math.round(performance.now() - c0) };
      }
    };

    const selected = CHECKS.filter((c) => !opts.only || opts.only.includes(c.id));
    const results: CheckResult[] = [];
    for (const check of selected) results.push(await runOne(check));
    // 只报告的项有发现：可能撞上了命令做到一半（挪了文件还没改库），隔一会儿再看一次
    const suspicious = selected.filter((c, i) => c.reportOnly && results[i].status === 'issue');
    if (suspicious.length > 0) {
      await sleep(opts.confirmDelayMs ?? 3000);
      for (const check of suspicious) results[selected.indexOf(check)] = await runOne(check);
    }

    const found = results.reduce((n, r) => n + r.found, 0);
    const fixed = results.reduce((n, r) => n + r.fixed, 0);
    const report: DoctorReport = { at: now(), reason, ms: Math.round(performance.now() - t0), found, fixed, issues: found - fixed, checks: results };
    this.record(report);
    // 先落盘再挂到内存：lastReport() 看得到这份时，doctor-last.json 也一定已经写好
    await this.persist(report).catch(() => {});
    this.last = report;
    return report;
  }

  private record(report: DoctorReport): void {
    const note = this.deps.note;
    if (!note) return;
    note({
      kind: 'doctor',
      reason: report.reason,
      ms: report.ms,
      found: report.found,
      fixed: report.fixed,
      issues: report.issues,
      checks: Object.fromEntries(report.checks.map((c) => [c.id, c.status === 'ok' ? 'ok' : `${c.status} ${c.found}/${c.fixed}`])),
    });
    for (const c of report.checks) {
      if (c.status === 'ok' || c.status === 'skipped') continue;
      note({ kind: 'doctor-finding', check: c.id, status: c.status, found: c.found, fixed: c.fixed, samples: c.samples, ...(c.note ? { note: c.note } : {}) });
    }
  }

  private async persist(report: DoctorReport): Promise<void> {
    await fs.mkdir(path.dirname(this.reportFile), { recursive: true });
    const tmp = `${this.reportFile}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(report), 'utf8');
    await fs.rename(tmp, this.reportFile);
  }
}
