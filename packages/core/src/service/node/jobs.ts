/**
 * 后台任务登记（架构 v2 任务 B3）：jobs.list / jobs.cancel 的实现，服务里所有长活的进度与结局都经它发。
 *
 * 一个任务 = 一条 JobState（契约 api/schema.ts）。登记处负责：
 *  - 发 job 变更（entity = job，origin = service），界面据此画进度条、出完成提示；
 *  - 进行中与最近结束的留在内存给 jobs.list，结束的按条数与时长裁掉；
 *  - 开始、结束时把清单落到数据目录的 jobs.json（原子写）。下次启动读回来，上次没跑完的一律记成失败
 *    「服务重启，没跑完」——重启后要么由各自的调度续跑（每日备份下一轮自然补上），要么明确失败（转写要用户重点一次）；
 *  - jobs.cancel：中止任务的 AbortSignal。不可取消的（VACUUM INTO 这种一条语句跑完的）回 precondition_failed。
 *
 * 任务函数只拿 (signal, report) 与纯数据，不碰登记处本身：以后挪进计算线程（B1b）时，线程里跑函数、
 * 进度用消息报回来调同一个 report，登记处与契约都不用改。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChangeBus } from '../../api/client.js';
import { ApiError } from '../../api/protocol.js';
import type { JobState } from '../../api/schema.js';
import { atomicWriteFile } from '../../wiki/index.js';

export type JobKind = JobState['kind'];

/** 结束的任务最多留几条、留多久（jobs.list 给「最近结束的」） */
export const FINISHED_KEEP = 50;
export const FINISHED_KEEP_MS = 24 * 60 * 60_000;

/** 上次没跑完、这次启动读回来时写进 error 的话 */
export const INTERRUPTED_ERROR = '服务重启，任务没跑完';

export interface JobProgress {
  /** 0–1，算不出给 null */
  progress?: number | null;
  /** 给人看的这一步在干什么 */
  label?: string | null;
}

export interface StartJobOptions extends JobProgress {
  /** 能不能取消（默认能）。不能的 jobs.cancel 回 precondition_failed */
  cancellable?: boolean;
}

/** 正在跑的一个任务：跑任务的一方拿着它报进度、报结局 */
export interface JobHandle {
  readonly jobId: string;
  readonly signal: AbortSignal;
  /** 当前状态（只读快照） */
  readonly state: JobState;
  update(p: JobProgress): void;
  done(label?: string | null): void;
  fail(error: string): void;
  /** 标成已取消（任务自己发现 signal 中止后调；jobs.cancel 不直接改状态，等任务停下） */
  cancelled(): void;
}

export interface JobRegistryOptions {
  bus: ChangeBus;
  /** 落盘位置（数据目录下 jobs.json）；null = 不落盘（内存库、测试） */
  file: string | null;
  note?(r: { kind: string } & Record<string, unknown>): void;
  now?(): number;
}

interface Entry {
  state: JobState;
  ctrl: AbortController;
  cancellable: boolean;
}

const ACTIVE = new Set<JobState['phase']>(['queued', 'running']);

export class JobRegistry {
  private readonly entries = new Map<string, Entry>();
  private persistChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly opts: JobRegistryOptions) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /**
   * 读回上次的清单：没跑完的记成失败（不发变更：启动时还没有客户端连着，界面连上后 jobs.list 能看到）。
   * 文件坏了、不存在都当空的。
   */
  async load(): Promise<JobState[]> {
    if (!this.opts.file) return [];
    let saved: JobState[] = [];
    try {
      const parsed = JSON.parse(await fs.readFile(this.opts.file, 'utf8')) as { jobs?: unknown };
      if (Array.isArray(parsed.jobs)) saved = parsed.jobs.filter(isJobState);
    } catch {
      return [];
    }
    const interrupted: JobState[] = [];
    const t = this.now();
    for (const s of saved) {
      if (this.entries.has(s.jobId)) continue;
      const state = ACTIVE.has(s.phase) ? { ...s, phase: 'failed' as const, error: INTERRUPTED_ERROR, updatedAt: t } : s;
      if (ACTIVE.has(s.phase)) interrupted.push(state);
      this.entries.set(s.jobId, { state, ctrl: new AbortController(), cancellable: false });
    }
    this.prune();
    if (interrupted.length > 0) {
      this.opts.note?.({ kind: 'jobs-interrupted', jobs: interrupted.map((s) => `${s.kind}:${s.subject ?? ''}`) });
      this.persist();
    }
    return interrupted;
  }

  /** 登记一个开始跑的任务 */
  start(kind: JobKind, subject: string | null, opts: StartJobOptions = {}): JobHandle {
    const t = this.now();
    const entry: Entry = {
      state: {
        jobId: randomUUID(),
        kind,
        phase: 'running',
        subject,
        progress: clampProgress(opts.progress ?? null),
        label: opts.label ?? null,
        error: null,
        startedAt: t,
        updatedAt: t,
      },
      ctrl: new AbortController(),
      cancellable: opts.cancellable ?? true,
    };
    this.entries.set(entry.state.jobId, entry);
    this.emit(entry);
    this.persist();
    return this.handle(entry);
  }

  /**
   * 包一段异步活：开始登记、正常返回记 done、抛错记 failed（signal 已中止则记 cancelled），错误原样抛给调用方。
   * label 给 done 时那句话（可按结果算）。
   */
  async run<T>(
    kind: JobKind,
    subject: string | null,
    fn: (signal: AbortSignal, report: (p: JobProgress) => void) => Promise<T>,
    opts: StartJobOptions & { doneLabel?: (result: T) => string | null } = {},
  ): Promise<T> {
    const h = this.start(kind, subject, opts);
    try {
      const result = await fn(h.signal, (p) => h.update(p));
      h.done(opts.doneLabel ? opts.doneLabel(result) : undefined);
      return result;
    } catch (e) {
      if (h.signal.aborted) h.cancelled();
      else h.fail(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  /** jobs.list：进行中的在前，再按开始时间新的在前 */
  list(): JobState[] {
    this.prune();
    return [...this.entries.values()]
      .map((e) => ({ ...e.state }))
      .sort((a, b) => Number(ACTIVE.has(b.phase)) - Number(ACTIVE.has(a.phase)) || b.startedAt - a.startedAt);
  }

  get(jobId: string): JobState | null {
    const e = this.entries.get(jobId);
    return e ? { ...e.state } : null;
  }

  /** jobs.cancel：尽力而为。已结束的什么都不做；状态由任务停下后自己报 cancelled */
  cancel(jobId: string): void {
    const e = this.entries.get(jobId);
    if (!e) throw new ApiError('not_found', `没有这个后台任务：${jobId}`);
    if (!ACTIVE.has(e.state.phase)) return;
    if (!e.cancellable) throw new ApiError('precondition_failed', '这个任务跑起来就停不下，等它跑完', { reason: 'not_cancellable' });
    this.opts.note?.({ kind: 'job-cancel', job: e.state.kind, subject: e.state.subject });
    e.ctrl.abort();
  }

  /** 服务关闭：中止所有在跑的（各自停下后报 cancelled），等最后一次落盘 */
  async close(): Promise<void> {
    for (const e of this.entries.values()) if (ACTIVE.has(e.state.phase)) e.ctrl.abort();
    this.closed = true;
    await this.persistChain;
  }

  private handle(entry: Entry): JobHandle {
    const finish = (patch: Partial<JobState>) => {
      if (!ACTIVE.has(entry.state.phase)) return;
      entry.state = { ...entry.state, ...patch, updatedAt: this.now() };
      this.emit(entry);
      this.persist();
      this.prune();
    };
    return {
      jobId: entry.state.jobId,
      signal: entry.ctrl.signal,
      get state() {
        return { ...entry.state };
      },
      update: (p) => {
        if (!ACTIVE.has(entry.state.phase)) return;
        const progress = p.progress === undefined ? entry.state.progress : clampProgress(p.progress);
        const label = p.label === undefined ? entry.state.label : p.label;
        if (progress === entry.state.progress && label === entry.state.label) return;
        entry.state = { ...entry.state, progress, label, updatedAt: this.now() };
        // 进度只发变更、不落盘（重启后进度没意义，只看结局）
        this.emit(entry);
      },
      done: (label) => finish({ phase: 'done', progress: 1, ...(label !== undefined ? { label } : {}) }),
      fail: (error) => finish({ phase: 'failed', error }),
      cancelled: () => finish({ phase: 'cancelled' }),
    };
  }

  private emit(entry: Entry): void {
    this.opts.bus.publish('service', null, [{ entity: 'job', op: 'upsert', key: entry.state.jobId, data: { ...entry.state } }]);
  }

  /** 结束的超过条数或时长就丢（进行中的不动） */
  private prune(): void {
    const t = this.now();
    const finished = [...this.entries.values()]
      .filter((e) => !ACTIVE.has(e.state.phase))
      .sort((a, b) => b.state.updatedAt - a.state.updatedAt);
    finished.forEach((e, i) => {
      if (i >= FINISHED_KEEP || t - e.state.updatedAt > FINISHED_KEEP_MS) this.entries.delete(e.state.jobId);
    });
  }

  /** 排队落盘：一次写一份完整清单，前一次写完再写下一次 */
  private persist(): void {
    const file = this.opts.file;
    if (!file || this.closed) return;
    this.persistChain = this.persistChain.then(async () => {
      try {
        const jobs = [...this.entries.values()].map((e) => e.state);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await atomicWriteFile(file, JSON.stringify({ version: 1, jobs }), '.jobs-write');
      } catch (e) {
        this.opts.note?.({ kind: 'jobs-save-failed', error: e instanceof Error ? e.message : String(e) });
      }
    });
  }
}

function clampProgress(p: number | null): number | null {
  if (p === null || !Number.isFinite(p)) return null;
  return Math.min(1, Math.max(0, p));
}

function isJobState(v: unknown): v is JobState {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  return typeof s.jobId === 'string' && typeof s.kind === 'string' && typeof s.phase === 'string' && typeof s.startedAt === 'number';
}

/** jobs.* 的契约处理函数 */
export function createJobHandlers(jobs: JobRegistry) {
  return {
    'jobs.list': async () => jobs.list(),
    'jobs.cancel': async ({ jobId }: { jobId: string }) => {
      jobs.cancel(jobId);
      return null;
    },
  };
}
