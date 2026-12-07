/**
 * 服务进程里「这段活是谁的」：每个请求（ServerConnection.dispatch）和每段后台活各开一个上下文，
 * 仓储队列据此分两级排队，并把排队等待、数据库执行时间记到这次调用名下（任务 B1）。
 *
 * 口径：客户端连接发来的请求一律算交互；服务自己发起的（每日备份、体检、内容迁移、索引冷启动与监听重建、转写）
 * 算后台。没有任何上下文的仓储访问也算后台——服务里只有请求处理函数会带上交互上下文。
 *
 * 只在 Node 里用（AsyncLocalStorage）；server.ts 不依赖它，经 ServiceServerOptions.callScope 接进来。
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export type Lane = 'interactive' | 'background';

export interface CallStats {
  /** 操作名（请求）或后台活的名字 */
  readonly op: string;
  readonly lane: Lane;
  /** 在仓储队列里等了多久（多条语句累加） */
  queueMs: number;
  /** 仓储里真正执行的时间（多条语句累加） */
  dbMs: number;
}

const als = new AsyncLocalStorage<CallStats>();

/** 当前这段代码属于哪次调用；没有上下文为 undefined（按后台算） */
export function currentCall(): CallStats | undefined {
  return als.getStore();
}

/** 在一个新的调用上下文里跑 fn */
export function runInCall<T>(stats: CallStats, fn: () => T): T {
  return als.run(stats, fn);
}

/** 标成后台活跑 fn（服务自己发起、用户不在等的） */
export function runBackground<T>(op: string, fn: () => T): T {
  return als.run({ op, lane: 'background', queueMs: 0, dbMs: 0 }, fn);
}

/** 新开一个交互调用的统计 */
export function interactiveCall(op: string): CallStats {
  return { op, lane: 'interactive', queueMs: 0, dbMs: 0 };
}

/** 捕获当前上下文，之后在这个上下文里执行（仓储队列按任务各自的上下文跑） */
export function captureContext(): <R>(fn: () => R) => R {
  return AsyncLocalStorage.snapshot();
}
