/**
 * gateway/providers/deepseek.ts — DeepSeek 适配器（唯一知道 DeepSeek 对话请求/响应格式的地方）
 * 与 DeepSeek 的地址（对话、工具接口 core/deepseek 共用）。
 */

import type {
  ChatOptions, ChatResult, LlmMessage, LlmToolCall, LlmUsage, ProviderAdapter, StreamDelta,
  ToolCallDelta,
} from '../types.js';

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const API_URL = `${DEEPSEEK_BASE_URL}/chat/completions`;
/** 联网搜索、读网页、识字三个工具接口的前缀（见 core/deepseek） */
export const DEEPSEEK_TOOLS_BASE_URL = `${DEEPSEEK_BASE_URL}/v1/tools`;

/** 流式 tool_call 分片原始形状（OpenAI 兼容）：id/function.name 只在首片出现 */
interface DeepSeekToolCallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}
interface DeepSeekChoice {
  finish_reason?: string;
  message?: { content?: string | null; reasoning_content?: string | null; tool_calls?: LlmToolCall[] };
  delta?: {
    content?: string | null;
    reasoning_content?: string | null;
    tool_calls?: DeepSeekToolCallDelta[];
  };
}
/** OpenAI 风格 usage；流式最后一帧（choices 为空）携带，需请求带 stream_options.include_usage */
interface DeepSeekUsage { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
interface DeepSeekResponse { choices?: DeepSeekChoice[]; usage?: DeepSeekUsage }

/** DeepSeek usage → 统一 LlmUsage；无 usage 返回 undefined（表示 provider 未给）。 */
function mapUsage(u: DeepSeekUsage | undefined): LlmUsage | undefined {
  if (!u) return undefined;
  return {
    promptTokens: u.prompt_tokens ?? 0,
    completionTokens: u.completion_tokens ?? 0,
    totalTokens: u.total_tokens ?? 0,
  };
}

/**
 * delta.tool_calls → 统一 ToolCallDelta[]；无分片返回 undefined。
 * index 缺省按 0 兜底（单调用场景个别实现不发 index），交由累积器按序拼接。
 */
function mapToolCallDeltas(raw: DeepSeekToolCallDelta[] | undefined): ToolCallDelta[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  return raw.map(tc => ({
    index: typeof tc.index === 'number' ? tc.index : 0,
    id: tc.id ?? undefined,
    name: tc.function?.name ?? undefined,
    argumentsDelta: tc.function?.arguments ?? undefined,
  }));
}

export const deepseekAdapter: ProviderAdapter = {
  id: 'deepseek',
  errorLabel: 'DeepSeek',

  buildRequest(model, messages: LlmMessage[], opts: ChatOptions, stream, apiKey) {
    // BEV-322 约束检查：thinking 模式与强制 toolChoice 互斥（DeepSeek API 限制）
    if (opts.thinking === true && opts.toolChoice !== undefined) {
      const isForced = opts.toolChoice === 'required'
        || (typeof opts.toolChoice === 'object' && opts.toolChoice.type === 'function');
      if (isForced) {
        throw new Error('DeepSeek 不支持 thinking + 强制 tool_choice 同时使用，请关闭 thinking'); // i18n-exception: 开发者日志 / 报错，现有测试断言了这段中文
      }
    }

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
    // BEV-322：toolChoice 可为字符串或 named 对象形式，原样透传
    if (opts.toolChoice !== undefined) body.tool_choice = opts.toolChoice;
    if (opts.parallelToolCalls !== undefined) body.parallel_tool_calls = opts.parallelToolCalls;
    if (stream) {
      body.stream = true;
      // 让流式最后一帧（choices 为空）携带 usage（P0/T2 token 可观测）。OpenAI 兼容标准字段；
      // 该帧对 delta 解析无害（无 contentDelta/finishReason），仅供 parseStreamData 读 usage。
      body.stream_options = { include_usage: true };
    }

    return {
      url: API_URL,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
  },

  parseResponse(json): ChatResult {
    const res = json as DeepSeekResponse;
    const choice = res?.choices?.[0];
    return {
      content: choice?.message?.content ?? '',
      finishReason: choice?.finish_reason ?? '',
      toolCalls: choice?.message?.tool_calls,
      reasoningContent: choice?.message?.reasoning_content ?? undefined,
      usage: mapUsage(res?.usage), // 非流式响应恒带 usage
    };
  },

  parseStreamData(data): StreamDelta | null {
    try {
      const res = JSON.parse(data) as DeepSeekResponse;
      const choice = res?.choices?.[0];
      return {
        contentDelta: choice?.delta?.content ?? undefined,
        reasoningDelta: choice?.delta?.reasoning_content ?? undefined,
        toolCallDeltas: mapToolCallDeltas(choice?.delta?.tool_calls),
        finishReason: choice?.finish_reason ?? undefined,
        usage: mapUsage(res?.usage), // usage 帧 choices 为空、仅顶层 usage
      };
    } catch {
      return null; // 格式异常行忽略（沿自各服务原行为）
    }
  },
};
