/**
 * llm/providers/deepseek.ts — DeepSeek 适配器（唯一知道 DeepSeek 请求/响应格式的地方）
 */

import type {
  ChatOptions, ChatResult, LlmMessage, LlmToolCall, ProviderAdapter, StreamDelta,
} from '../types';

const API_URL = 'https://api.deepseek.com/chat/completions';

interface DeepSeekChoice {
  finish_reason?: string;
  message?: { content?: string | null; reasoning_content?: string | null; tool_calls?: LlmToolCall[] };
  delta?: { content?: string | null };
}
interface DeepSeekResponse { choices?: DeepSeekChoice[] }

export const deepseekAdapter: ProviderAdapter = {
  id: 'deepseek',
  errorLabel: 'DeepSeek',

  buildRequest(model, messages: LlmMessage[], opts: ChatOptions, stream, apiKey) {
    const body: Record<string, unknown> = { model, messages };
    if (opts.thinking !== undefined) {
      body.thinking = { type: opts.thinking ? 'enabled' : 'disabled' };
    }
    // DeepSeek 约束：思考模式开启后不可再传 temperature（沿自原 lightweightAiService 特判）
    if (opts.temperature !== undefined && opts.thinking !== true) {
      body.temperature = opts.temperature;
    }
    if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
    if (opts.responseFormat === 'json') body.response_format = { type: 'json_object' };
    if (opts.tools !== undefined) body.tools = opts.tools;
    if (opts.toolChoice !== undefined) body.tool_choice = opts.toolChoice;
    if (opts.parallelToolCalls !== undefined) body.parallel_tool_calls = opts.parallelToolCalls;
    if (stream) body.stream = true;

    return {
      url: API_URL,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
  },

  parseResponse(json): ChatResult {
    const choice = (json as DeepSeekResponse)?.choices?.[0];
    return {
      content: choice?.message?.content ?? '',
      finishReason: choice?.finish_reason ?? '',
      toolCalls: choice?.message?.tool_calls,
      reasoningContent: choice?.message?.reasoning_content ?? undefined,
    };
  },

  parseStreamData(data): StreamDelta | null {
    try {
      const choice = (JSON.parse(data) as DeepSeekResponse)?.choices?.[0];
      return {
        contentDelta: choice?.delta?.content ?? undefined,
        finishReason: choice?.finish_reason ?? undefined,
      };
    } catch {
      return null; // 格式异常行忽略（沿自各服务原行为）
    }
  },
};
