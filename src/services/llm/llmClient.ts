/**
 * llm/llmClient.ts — 界面调模型的入口：经知识库服务里的模型网关（契约 models.*，getApi()）。
 *
 * 服务商适配、任务 → 模型、Key、重试与超时、DSML 兜底、用量统计都在服务里；界面只声明任务名 + messages + 选项，
 * Key 不进界面内存。这里只做两件事：把契约的错误还原成界面各链路认的形状（没填 Key → NoApiKeyError，
 * 取消 → AbortError），把流式的片还原成 StreamHandlers 回调。业务服务照旧只调 chatComplete / chatStream。
 */

import type { ApiError } from '@reading/core/api';
import {
  NoApiKeyError,
  type ChatOptions,
  type ChatResult,
  type LlmMessage,
  type LlmTaskName,
  type StreamHandlers,
  type ToolCallDelta,
} from '@reading/core/gateway';
import { getApi } from '../api';

type ContractOptions = Omit<ChatOptions, 'apiKey' | 'signal'>;

/** 契约选项：Key 不过边界（调用方以前传的 apiKey 一律丢掉），中止走 CallOptions.signal */
function contractOptions(opts: ChatOptions | undefined): ContractOptions | undefined {
  if (!opts) return undefined;
  const { apiKey: _apiKey, signal: _signal, ...rest } = opts;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

function callArgs(task: LlmTaskName, messages: LlmMessage[], opts?: ChatOptions) {
  const options = contractOptions(opts);
  return {
    task,
    messages: messages.map(m => ({ ...m, content: m.content ?? null })),
    ...(options ? { options: options as never } : {}),
  };
}

/** 契约错误 → 界面认的错误（其余保持 message，如 `DeepSeek 429: …`、超时文字） */
function fromApiError(e: unknown): unknown {
  const err = e as Partial<ApiError> | null;
  if (err?.code === 'precondition_failed' && err.details?.reason === 'no_api_key') {
    return new NoApiKeyError(String(err.details.provider ?? 'DeepSeek'), err.message);
  }
  if (err?.code === 'cancelled') return new DOMException('Aborted', 'AbortError');
  return e;
}

export async function chatComplete(task: LlmTaskName, messages: LlmMessage[], opts?: ChatOptions): Promise<ChatResult> {
  try {
    return await getApi().call('models.complete', callArgs(task, messages, opts), { signal: opts?.signal });
  } catch (e) {
    throw fromApiError(e);
  }
}

export async function chatStream(
  task: LlmTaskName,
  messages: LlmMessage[],
  handlers: StreamHandlers,
  opts?: ChatOptions,
): Promise<ChatResult> {
  let full = '';
  const onChunk = (raw: unknown) => {
    const chunk = raw as { delta?: string; toolCallDeltas?: ToolCallDelta[] };
    if (chunk.toolCallDeltas?.length) handlers.onToolCallDelta?.(chunk.toolCallDeltas);
    if (chunk.delta) {
      full += chunk.delta;
      handlers.onDelta?.(chunk.delta, full);
      handlers.onBatch?.(full);
    }
  };
  try {
    return await getApi().call('models.stream', callArgs(task, messages, opts), { signal: opts?.signal, onChunk });
  } catch (e) {
    throw fromApiError(e);
  }
}

/** 探测某服务商的 Key 是否已配置（不抛异常；未知服务商 false）。只问有没有，Key 本身不进界面 */
export async function hasProviderKey(provider: string): Promise<boolean> {
  try {
    return await getApi().call('models.hasKey', { provider });
  } catch {
    return false;
  }
}

/**
 * DeepSeek Key 是否已配置。indexingService 据此决定是否跳过裸嵌入
 * （有 key → 上下文注释会跑，其章级重嵌入承担唯一一次向量化）。
 */
export function hasDeepseekKey(): Promise<boolean> {
  return hasProviderKey('deepseek');
}
