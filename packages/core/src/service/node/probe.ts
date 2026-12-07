/**
 * 服务探针（任务 B1）：服务的事件循环被谁占着、请求排了多久队，写进诊断日志。
 *
 * 三样记录（都只记操作名与毫秒数，不记参数）：
 *   - service-health：每分钟一条（这一分钟既没有请求、事件循环最长延迟也不到 50ms 就不写）。
 *     loopP99 / loopMax 是 Node 自带延迟直方图（monitorEventLoopDelay）的 p99 与最大值；
 *     interactive 是这一分钟里请求的仓储排队等待（p95 / 最大）与总耗时 p95，background 是后台任务的排队等待。
 *   - loop-stall：事件循环一次被占超过 stallMs（默认 100ms）时一条，带当时在跑的请求和刚跑完的最长仓储任务，
 *     用来认出是哪段同步活（整库备份、检索、索引冷启动）占的。请求在这段时间里进不了门，这段等待不在 queueMs 里。
 *   - queue-hold：一个仓储任务占着队列超过 stallMs 时一条（操作名、哪一级、等了多久、跑了多久）。
 *
 * 预算（方案「服务进程的并发模型」）：交互请求的排队等待 p95 ≤ 50ms。
 */
import { monitorEventLoopDelay, performance, type IntervalHistogram } from 'node:perf_hooks';

import type { DiagRecord } from './diagLog.js';
import type { RepoTaskRecord } from './repository.js';

export interface ServiceProbeOptions {
  note: (r: DiagRecord) => void;
  /** 汇总窗口，默认一分钟 */
  windowMs?: number;
  /** 认作「占着线程 / 占着队列」的门槛，默认 100ms */
  stallMs?: number;
  /** false：不起定时器（测试里手动 flush） */
  timers?: boolean;
}

export interface ProbeWindow {
  kind: 'service-health';
  windowMs: number;
  loopP99: number;
  loopMax: number;
  interactive: { n: number; waitP95: number; waitMax: number; msP95: number };
  background: { n: number; waitP95: number; waitMax: number };
  /** 这一分钟里最长的一个仓储任务（任务内含同步执行与其中的 await） */
  taskMax: number;
  taskMaxOp: string | null;
}

const TICK_MS = 50;
/** 延迟直方图的采样间隔；它报的是「定时器实际间隔」，要减掉这个才是被占的时间 */
const RESOLUTION_MS = 10;
/** 一个窗口里最多留多少个样本（防止高频请求时数组无限长；超出后只更新最大值） */
const MAX_SAMPLES = 5000;

const r1 = (n: number) => Math.round(n * 10) / 10;

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

class Samples {
  values: number[] = [];
  n = 0;
  max = 0;
  add(v: number): void {
    this.n++;
    if (v > this.max) this.max = v;
    if (this.values.length < MAX_SAMPLES) this.values.push(v);
  }
}

export class ServiceProbe {
  private readonly note: (r: DiagRecord) => void;
  private readonly windowMs: number;
  private readonly stallMs: number;
  private readonly hist: IntervalHistogram;
  private windowStart = performance.now();
  private callWait = new Samples();
  private callMs = new Samples();
  private bgWait = new Samples();
  private taskMax: RepoTaskRecord | null = null;
  private readonly inflight = new Map<number, string>();
  private nextToken = 1;
  /** 上次心跳以来跑完的最长仓储任务 */
  private recentTask: RepoTaskRecord | null = null;
  private lastTick = performance.now();
  private readonly timers: Array<ReturnType<typeof setInterval>> = [];

  constructor(opts: ServiceProbeOptions) {
    this.note = opts.note;
    this.windowMs = opts.windowMs ?? 60_000;
    this.stallMs = opts.stallMs ?? 100;
    this.hist = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
    this.hist.enable();
    if (opts.timers !== false) {
      const tick = setInterval(() => this.tick(), TICK_MS);
      const flush = setInterval(() => this.flush(), this.windowMs);
      tick.unref?.();
      flush.unref?.();
      this.timers.push(tick, flush);
    }
  }

  /** 请求开始（服务器 callScope 调）；返回的令牌交给 end */
  begin(op: string): number {
    const token = this.nextToken++;
    this.inflight.set(token, op);
    return token;
  }

  /** 请求结束：仓储排队等待与总耗时进统计（按后台排的大请求不进「交互」统计） */
  end(token: number, queueMs: number, ms: number, lane: 'interactive' | 'background' = 'interactive'): void {
    this.inflight.delete(token);
    if (lane !== 'interactive') return;
    this.callWait.add(queueMs);
    this.callMs.add(ms);
  }

  /** 仓储任务跑完（repository 的 onTask） */
  task(rec: RepoTaskRecord): void {
    if (rec.lane === 'background') this.bgWait.add(rec.waitMs);
    if (!this.taskMax || rec.execMs > this.taskMax.execMs) this.taskMax = rec;
    if (!this.recentTask || rec.execMs > this.recentTask.execMs) this.recentTask = rec;
    if (rec.execMs >= this.stallMs) {
      this.note({ kind: 'queue-hold', name: rec.op, lane: rec.lane, waitMs: Math.round(rec.waitMs), ms: Math.round(rec.execMs) });
    }
  }

  /** 心跳：两次心跳间隔比应有的长出 stallMs 以上，说明线程被一段同步活占着 */
  tick(now = performance.now()): void {
    const late = now - this.lastTick - TICK_MS;
    this.lastTick = now;
    const task = this.recentTask;
    this.recentTask = null;
    if (late < this.stallMs) return;
    this.note({
      kind: 'loop-stall',
      ms: Math.round(late),
      ops: [...new Set(this.inflight.values())].slice(0, 10),
      ...(task ? { task: task.op, taskLane: task.lane, taskMs: Math.round(task.execMs) } : {}),
    });
  }

  /** 收一个窗口：返回汇总，有活动才写日志；然后清零 */
  flush(): ProbeWindow {
    const now = performance.now();
    const w: ProbeWindow = {
      kind: 'service-health',
      windowMs: Math.round(now - this.windowStart),
      loopP99: r1(Math.max(0, this.hist.percentile(99) / 1e6 - RESOLUTION_MS)),
      loopMax: r1(Math.max(0, this.hist.max / 1e6 - RESOLUTION_MS)),
      interactive: {
        n: this.callWait.n,
        waitP95: r1(percentile(this.callWait.values, 95)),
        waitMax: r1(this.callWait.max),
        msP95: r1(percentile(this.callMs.values, 95)),
      },
      background: { n: this.bgWait.n, waitP95: r1(percentile(this.bgWait.values, 95)), waitMax: r1(this.bgWait.max) },
      taskMax: r1(this.taskMax?.execMs ?? 0),
      taskMaxOp: this.taskMax?.op ?? null,
    };
    // 直方图第一次采样前 max 可能是个很小的初值，min 是极大值：没样本时按 0 报
    if (this.hist.count === 0) {
      w.loopP99 = 0;
      w.loopMax = 0;
    }
    if (w.interactive.n > 0 || w.background.n > 0 || w.loopMax >= 50) this.note({ ...w });
    this.hist.reset();
    this.windowStart = now;
    this.callWait = new Samples();
    this.callMs = new Samples();
    this.bgWait = new Samples();
    this.taskMax = null;
    return w;
  }

  close(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
    this.hist.disable();
  }
}
