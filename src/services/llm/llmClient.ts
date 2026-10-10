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
import { containsDsml, salvageDsmlToolCalls, stripDsml, DsmlStreamFilter } from './dsmlGuard';
import { TASK_MODELS, type LlmTaskName } from './models';
import { deepseekAdapter } from './providers/deepseek';
import { readSseStream } from './sse';
import { ToolCallAssembler } from './toolCallAssembly';
import {
  NoApiKeyError,
  type ChatOptions, type ChatResult, type LlmMessage, type LlmUsage, type ProviderAdapter, type StreamHandlers,
} from './types';

/**
 * DSML 泄漏兜底（总闸门，dsmlGuard）：content 里混进工具标记时——
 * ① 抢救出模型本想发起的调用并转正为 toolCalls（走正常 tool 路径，用户无感知）；
 * ② 无论能否抢救，剥离标记后的 content 才交给业务层，乱码永不透出。
 */
function guardResult(result: ChatResult): ChatResult {
  if (!result.content || !containsDsml(result.content)) return result;
  console.warn('[llm] DSML tool markup leaked into content; blocked', result.content.slice(0, 200));
  const salvaged = salvageDsmlToolCalls(result.content);
  const content = stripDsml(result.content);
  if (salvaged.length > 0) {
    return {
      ...result,
      content,
      finishReason: 'tool_calls',
      toolCalls: [...(result.toolCalls ?? []), ...salvaged],
      salvaged: true, // P0/T3：标记本结果的 toolCalls 系抢救而来（usage 经 ...result 透传）
    };
  }
  return { ...result, content };
}

const ADAPTERS: Record<string, ProviderAdapter> = {
  deepseek: deepseekAdapter,
};

/** 各服务商在 Keychain 的 provider 名与历史 settings 键（懒迁移用，见 apiKeyStore） */
const KEY_SOURCES: Record<string, { keychainProvider: string; legacySettingsKey?: string }> = {
  deepseek: { keychainProvider: 'deepseek', legacySettingsKey: 'deepseek_api_key' },
};

/**
 * 探测某服务商的 Key 是否已配置（不抛异常，供调用方做分支决策）。
 * 与 prepare 共用同一份 KEY_SOURCES 口径，避免"探测说有、实际调用抛 NoApiKeyError"的分叉。
 * 未知 provider 一律返回 false。
 */
export async function hasProviderKey(provider: string): Promise<boolean> {
  const src = KEY_SOURCES[provider];
  if (!src) return false;
  try {
    return !!(await getKeychainKey(src.keychainProvider, src.legacySettingsKey));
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
    { timeoutMs: opts.timeoutMs, signal: opts.signal, retryOnTimeout: opts.retryOnTimeout },
  );
  if (!res.ok) await throwHttpError(adapter, res);
  return { ...guardResult(adapter.parseResponse(await res.json())), model };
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
    { timeoutMs: opts.timeoutMs, signal: opts.signal, retryOnTimeout: opts.retryOnTimeout },
  );
  if (!res.ok) await throwHttpError(adapter, res);

  // BEV-343：body 阶段的 abort 检查
  if (opts.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  if (!res.body) {
    // 降级：环境拿不到 ReadableStream 时退回一次性整包（沿自流式调用方的原行为）
    const result = { ...guardResult(adapter.parseResponse(await res.json())), model };
    handlers.onDelta?.(result.content, result.content);
    handlers.onBatch?.(result.content);
    return result;
  }

  // DSML 泄漏兜底（流式）：token 先过滤再吐给 onDelta——暂扣可疑片段、确认标记即截留，
  // 乱码绝不上屏；流结束后从截留区抢救 toolCalls（调用方可据此补执行）。
  const dsmlFilter = new DsmlStreamFilter();
  // 标准 tool_calls 通道（OpenAI 兼容分片）：与下面的 DSML 抢救兜底并存——
  // 前者是模型走正路时的正常产出，后者只在正路空手时才顶上（见流末分支）。
  const assembler = new ToolCallAssembler();
  let full = '';
  let reasoning = '';
  let finishReason = '';
  let usage: LlmUsage | undefined; // P0/T2：流式最后一帧的 usage（需 stream_options.include_usage）
  const emit = (text: string) => {
    if (!text) return;
    full += text;
    handlers.onDelta?.(text, full);
  };
  await readSseStream(
    res.body,
    data => {
      const delta = adapter.parseStreamData(data);
      if (!delta) return;
      if (delta.finishReason) finishReason = delta.finishReason;
      if (delta.usage) usage = delta.usage;
      if (delta.reasoningDelta) reasoning += delta.reasoningDelta;
      if (delta.toolCallDeltas?.length) {
        assembler.push(delta.toolCallDeltas);
        handlers.onToolCallDelta?.(delta.toolCallDeltas);
      }
      if (delta.contentDelta) emit(dsmlFilter.push(delta.contentDelta));
    },
    { onBatchEnd: handlers.onBatch ? () => handlers.onBatch?.(full) : undefined, signal: opts.signal },
  );

  // BEV-343：完流后再检查 abort（防伪装成正常完流返回半截）
  if (opts.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const { safeTail, suppressed } = dsmlFilter.finalize();
  emit(safeTail);
  const reasoningContent = reasoning || undefined;
  const toolCalls = assembler.finalize();
  if (toolCalls.length > 0) {
    // 标准通道有货，DSML 抢救不再介入（模型本轮没走样，无需兜底）
    return { content: full, finishReason: finishReason || 'tool_calls', toolCalls, reasoningContent, usage, model };
  }
  if (!suppressed) return { content: full, finishReason, reasoningContent, usage, model };

  console.warn('[llm] DSML tool markup leaked into streamed response; held back', suppressed.slice(0, 200));
  const salvaged = salvageDsmlToolCalls(suppressed);
  return salvaged.length > 0
    ? { content: full, finishReason: 'tool_calls', toolCalls: salvaged, salvaged: true, reasoningContent, usage, model }
    : { content: full, finishReason, reasoningContent, usage, model };
}
