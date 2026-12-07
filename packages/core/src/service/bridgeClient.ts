/**
 * 界面一侧的 ApiClient：包住预加载脚本暴露的 `window.wenji.api`。
 *
 * 端口和握手都在预加载脚本里（隔离世界，订阅文章里混进来的脚本摸不到端口）；它经 contextBridge 只给出
 * 几个函数。contextBridge 传异常只保留 message，所以桥上的调用回「信封」（ok + result / error 形状），
 * 由这里还原成带 code 的 ApiError；AbortSignal 过不了桥，取消按调用号走 cancel。
 */
import { validateArgs, type ApiClient } from '../api/client.js';
import type { ChangeMessage } from '../api/changes.js';
import { ApiError } from '../api/protocol.js';
import type { ResultOf, ServiceOpName, ServiceOps } from '../api/registry.js';
import type { Envelope } from './envelope.js';

/** 预加载脚本经 contextBridge 暴露的形状 */
export interface ServiceBridge {
  /** onChunk：流式操作的片（函数可以过 contextBridge，由预加载脚本那侧回调） */
  call(op: string, args: unknown, callId: number, onChunk?: (chunk: unknown) => void): Promise<Envelope>;
  cancel(callId: number): void;
  onChange(handler: (msg: ChangeMessage) => void): () => void;
}

export function createBridgeApiClient(bridge: ServiceBridge): ApiClient {
  // 同一个桥上可能有不止一个客户端：调用号从随机处起，免得撞号
  let nextCallId = Math.floor(Math.random() * 1e9);
  return {
    async call(op, args, opts) {
      validateArgs(op, args);
      const signal = opts?.signal;
      if (signal?.aborted) throw new ApiError('cancelled', '已取消');
      const callId = nextCallId++;
      const onAbort = () => bridge.cancel(callId);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const env = opts?.onChunk ? await bridge.call(op, args, callId, opts.onChunk) : await bridge.call(op, args, callId);
        if (!env.ok) throw ApiError.from(env.error);
        return env.result as ResultOf<ServiceOps, typeof op & ServiceOpName>;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    },
    onChange: (h) => bridge.onChange(h),
  };
}
