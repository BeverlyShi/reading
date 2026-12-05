/**
 * 界面一侧的 ApiClient：包住预加载脚本暴露的 `window.wenji.api`。
 *
 * 端口和握手都在预加载脚本里（隔离世界，订阅文章里混进来的脚本摸不到端口）；它经 contextBridge 只给出
 * 几个函数。contextBridge 传异常只保留 message，所以桥上的调用回「信封」（ok + result / error 形状），
 * 由这里还原成带 code 的 ApiError；AbortSignal 过不了桥，取消按调用号走 cancel。
 */
import { validateArgs, type ApiClient } from '../api/client.js';
import type { ChangeMessage } from '../api/changes.js';
import { ApiError, type ApiErrorShape } from '../api/protocol.js';
import type { ResultOf, ServiceOpName, ServiceOps } from '../api/registry.js';

export type Envelope = { ok: true; result: unknown } | { ok: false; error: ApiErrorShape };

/** 预加载脚本经 contextBridge 暴露的形状 */
export interface ServiceBridge {
  call(op: string, args: unknown, callId: number): Promise<Envelope>;
  cancel(callId: number): void;
  onChange(handler: (msg: ChangeMessage) => void): () => void;
}

export function createBridgeApiClient(bridge: ServiceBridge): ApiClient {
  let nextCallId = 1;
  return {
    async call(op, args, opts) {
      validateArgs(op, args);
      const signal = opts?.signal;
      if (signal?.aborted) throw new ApiError('cancelled', '已取消');
      const callId = nextCallId++;
      const onAbort = () => bridge.cancel(callId);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const env = await bridge.call(op, args, callId);
        if (!env.ok) throw ApiError.from(env.error);
        return env.result as ResultOf<ServiceOps, typeof op & ServiceOpName>;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    },
    onChange: (h) => bridge.onChange(h),
  };
}

/** 预加载脚本那一侧：把 promise 包成信封 */
export async function toEnvelope(p: Promise<unknown>): Promise<Envelope> {
  try {
    return { ok: true, result: await p };
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError('internal', e instanceof Error ? e.message : String(e));
    return { ok: false, error: err.toShape() };
  }
}
