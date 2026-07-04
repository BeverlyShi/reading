/**
 * llm/llmClient.ts — 业务侧调 LLM 的唯一入口
 *
 * chatComplete（非流式）/ chatStream（流式）：
 *   任务名 → models.ts 定服务商+模型 → 适配器拼请求 → aiFetch（超时+重试，BEV-298 P1）
 *   → 适配器解析响应。Key 从 Keychain 统一读取（apiKeyStore，BEV-298 P0），
 *   也可由调用方经 opts.apiKey 传入（避免上游已取过 Key 时二次读 Keychain）。
 *
 * 报错口径与迁移前一致：HTTP 非 2xx 抛 `<服务商> <status>: <正文前 120 字>`；
 * 无 Key 抛 NoApiKeyError（调用方自行决定静默跳过还是提示用户）。
 */

import { aiFetch } from '../aiHttp';
import { getKeychainKey } from '../apiKeyStore';
import { TASK_MODELS, type LlmTaskName } from './models';
import { deepseekAdapter } from './providers/deepseek';
import { readSseStream } from './sse';
import {
  NoApiKeyError,
  type ChatOptions, type ChatResult, type LlmMessage, type ProviderAdapter, type StreamHandlers,
} from './types';

const ADAPTERS: Record<string, ProviderAdapter> = {
  deepseek: deepseekAdapter,
};

/** 各服务商在 Keychain 的 provider 名与历史 settings 键（懒迁移用，见 apiKeyStore） */
const KEY_SOURCES: Record<string, { keychainProvider: string; legacySettingsKey?: string }> = {
  deepseek: { keychainProvider: 'deepseek', legacySettingsKey: 'deepseek_api_key' },
};

interface Prepared { adapter: ProviderAdapter; model: string; apiKey: string }

async function prepare(task: LlmTaskName, opts: ChatOptions): Promise<Prepared> {
  const { provider, model } = TASK_MODELS[task];
  const adapter = ADAPTERS[provider];
  const src = KEY_SOURCES[provider];
  const apiKey = opts.apiKey ?? (await getKeychainKey(src.keychainProvider, src.legacySettingsKey));
  if (!apiKey) throw new NoApiKeyError(adapter.errorLabel);
  return { adapter, model, apiKey };
}

async function throwHttpError(adapter: ProviderAdapter, res: Response): Promise<never> {
  const errText = await res.text().catch(() => '');
  throw new Error(`${adapter.errorLabel} ${res.status}: ${errText.slice(0, 120)}`);
}

export async function chatComplete(
  task: LlmTaskName,
  messages: LlmMessage[],
  opts: ChatOptions = {},
): Promise<ChatResult> {
  const { adapter, model, apiKey } = await prepare(task, opts);
  const req = adapter.buildRequest(model, messages, opts, false, apiKey);
  // 非流式响应头在服务端生成完毕后才到达，timeoutMs 须覆盖整段生成时间
  const res = await aiFetch(
    req.url,
    { method: 'POST', headers: req.headers, body: req.body },
    { timeoutMs: opts.timeoutMs },
  );
  if (!res.ok) await throwHttpError(adapter, res);
  return adapter.parseResponse(await res.json());
}

export async function chatStream(
  task: LlmTaskName,
  messages: LlmMessage[],
  handlers: StreamHandlers,
  opts: ChatOptions = {},
): Promise<ChatResult> {
  const { adapter, model, apiKey } = await prepare(task, opts);
  const req = adapter.buildRequest(model, messages, opts, true, apiKey);
  // 流式响应头先到，正文挂起由 readSseStream 的空闲超时兜底
  const res = await aiFetch(
    req.url,
    { method: 'POST', headers: req.headers, body: req.body },
    { timeoutMs: opts.timeoutMs },
  );
  if (!res.ok) await throwHttpError(adapter, res);

  if (!res.body) {
    // 降级：环境拿不到 ReadableStream 时退回一次性整包（沿自 aiChat/canvasExtract 原行为）
    const result = adapter.parseResponse(await res.json());
    handlers.onDelta?.(result.content, result.content);
    handlers.onBatch?.(result.content);
    return result;
  }

  let full = '';
  let finishReason = '';
  await readSseStream(
    res.body,
    data => {
      const delta = adapter.parseStreamData(data);
      if (!delta) return;
      if (delta.finishReason) finishReason = delta.finishReason;
      if (delta.contentDelta) {
        full += delta.contentDelta;
        handlers.onDelta?.(delta.contentDelta, full);
      }
    },
    { onBatchEnd: handlers.onBatch ? () => handlers.onBatch?.(full) : undefined },
  );
  return { content: full, finishReason };
}
