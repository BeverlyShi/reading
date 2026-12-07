/**
 * 客户端与实现方的接口，加一个进程内适配器。
 *
 * 过渡期（任务 6/9/13–15 之前）：界面里现有的服务代码实现 ServiceHandlers，用 createInProcessApi 包成 ApiClient，
 * 各任务先把调用方改成调 ApiClient；等服务进程就绪，只把 ApiClient 换成 MessagePort 实现，调用方不动。
 */
import { Value } from 'typebox/value';

import type { ChangeMessage } from './changes.js';
import type { OpSpec } from './op.js';
import { ApiError, type Origin } from './protocol.js';
import { SERVICE_OPS, isStreamOp, type ArgsOf, type ResultOf, type ServiceOpName, type ServiceOps } from './registry.js';
import { settingSchema } from './settings.js';

export interface CallOptions {
  signal?: AbortSignal;
  /** 流式操作（OpSpec.chunk）每到一片调一次；最终结果仍是 call 的返回值。非流式操作不会调 */
  onChunk?: (chunk: unknown) => void;
}

/** 调用方看到的接口（界面、助手、MCP 都用它） */
export interface ApiClient {
  call<K extends ServiceOpName>(op: K, args: ArgsOf<ServiceOps, K>, opts?: CallOptions): Promise<ResultOf<ServiceOps, K>>;
  /** 订阅变更；返回取消订阅 */
  onChange(handler: (msg: ChangeMessage) => void): () => void;
}

export interface HandlerContext {
  origin: Origin;
  /** 同一连接内的请求 id，变更批次的 requestId 回填它 */
  requestId: number | null;
  signal?: AbortSignal;
  /** 流式操作给处理函数的推送口：每调一次给客户端推一片 chunk。非流式操作没有 */
  emit?: (chunk: unknown) => void;
}

/** 实现方要提供的全部处理函数（过渡期可以只实现一部分，见 PartialHandlers） */
export type ServiceHandlers = {
  [K in ServiceOpName]: (args: ArgsOf<ServiceOps, K>, ctx: HandlerContext) => Promise<ResultOf<ServiceOps, K>>;
};
export type PartialHandlers = Partial<ServiceHandlers>;

/** 校验参数；不合格抛 invalid_args。设置类操作额外按登记表校验键与值 */
export function validateArgs(op: string, args: unknown): void {
  const spec = (SERVICE_OPS as Record<string, OpSpec>)[op];
  if (!spec) throw new ApiError('unknown_op', `未知操作：${op}`);
  if (!Value.Check(spec.args, args)) {
    const errors = [...Value.Errors(spec.args, args)].slice(0, 10).map((e) => `${e.instancePath || '/'} ${e.message}`);
    throw new ApiError('invalid_args', `${op} 参数不合格：${errors.join('；')}`, { errors });
  }
  // settings.legacy*（不进登记表的老行）的键白名单在服务实现里核
  if (op.startsWith('settings.') && !op.startsWith('settings.legacy')) {
    const a = args as { key?: string; keys?: string[]; value?: unknown };
    for (const key of a.keys ?? (a.key !== undefined ? [a.key] : [])) {
      const schema = settingSchema(key);
      if (!schema) throw new ApiError('invalid_args', `未登记的设置：${key}`);
      if (op === 'settings.set' && !Value.Check(schema, a.value)) {
        throw new ApiError('invalid_args', `设置 ${key} 的值不合格`);
      }
    }
  }
}

/** 调用方角色能否调这个操作 */
export function assertCaller(op: string, origin: Origin): void {
  const spec = (SERVICE_OPS as Record<string, OpSpec>)[op];
  if (!spec) throw new ApiError('unknown_op', `未知操作：${op}`);
  if (!spec.callers.includes(origin)) throw new ApiError('forbidden', `${origin} 不能调 ${op}`);
}

/** 统一把任意异常收成 ApiError（实现方抛的普通 Error 记为 internal） */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  if (e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError') return new ApiError('cancelled', '已取消');
  return new ApiError('internal', e instanceof Error ? e.message : String(e));
}

/**
 * 变更总线：给变更编号、分发给订阅者。服务进程与进程内适配器都用它，保证 seq 规则一致。
 */
export class ChangeBus {
  private seq = 0;
  private readonly handlers = new Set<(m: ChangeMessage) => void>();
  constructor(readonly instance: string) {}

  get currentSeq(): number {
    return this.seq;
  }

  subscribe(h: (m: ChangeMessage) => void): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }

  publish(origin: Origin, requestId: number | null, changes: import('./changes.js').Change[]): void {
    if (changes.length === 0) return;
    this.dispatch({ type: 'changes', seq: ++this.seq, instance: this.instance, origin, requestId, at: Date.now(), changes });
  }

  resync(scope: import('./changes.js').ResyncScope, reason: string): void {
    this.dispatch({ type: 'resync', seq: ++this.seq, instance: this.instance, scope, reason, at: Date.now() });
  }

  private dispatch(m: ChangeMessage): void {
    for (const h of [...this.handlers]) {
      try {
        h(m);
      } catch (e) {
        console.error('[api] change handler failed', e);
      }
    }
  }
}

/**
 * 进程内适配器：参数校验 + 角色校验 + 错误收口，和将来走 MessagePort 的客户端行为一致。
 * 没实现的操作回 unavailable（过渡期按任务逐步补齐）。
 */
export function createInProcessApi(handlers: PartialHandlers, bus: ChangeBus, origin: Origin): ApiClient {
  let nextId = 1;
  return {
    async call(op, args, opts) {
      assertCaller(op, origin);
      validateArgs(op, args);
      const handler = handlers[op] as ((a: unknown, c: HandlerContext) => Promise<unknown>) | undefined;
      if (!handler) throw new ApiError('unavailable', `${op} 还没有实现`);
      if (opts?.signal?.aborted) throw new ApiError('cancelled', '已取消');
      try {
        const onChunk = opts?.onChunk;
        const emit = isStreamOp(op) ? (chunk: unknown) => onChunk?.(chunk) : undefined;
        return (await handler(args, { origin, requestId: nextId++, signal: opts?.signal, ...(emit ? { emit } : {}) })) as never;
      } catch (e) {
        throw toApiError(e);
      }
    },
    onChange: (h) => bus.subscribe(h),
  };
}
