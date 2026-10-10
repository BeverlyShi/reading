/**
 * llm/types.ts — LLM 统一适配层公共类型
 *
 * 分层约定：业务服务 → llmClient（唯一入口）→ ProviderAdapter（每家服务商一个）→ aiFetch。
 * 业务服务只声明「任务名 + messages + 选项」，不感知服务商、endpoint、请求体格式；
 * 接新服务商 = 新增一个 ProviderAdapter 实现 + 在 models.ts 里改任务映射，业务零改动。
 */

import i18n from '@/i18n';

export type LlmRole = 'system' | 'user' | 'assistant' | 'tool';

/** OpenAI 风格 tool call（对话 Agent 的 Tool Calling 回路：assistant→tool→assistant） */
export interface LlmToolCall {
  id: string;
  type?: string;
  function: { name: string; arguments: string };
}

export interface LlmMessage {
  role: LlmRole;
  /** assistant 携带 tool_calls 时 content 可为 null（OpenAI/DeepSeek 约定） */
  content: string | null;
  tool_call_id?: string;
  tool_calls?: LlmToolCall[];
  /**
   * DeepSeek thinking 模式约定：tool 回路中把上一轮 assistant 的思考过程原样传回，
   * 否则 400（"The reasoning_content in the thinking mode must be passed back"）。
   */
  reasoning_content?: string;
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  /** 思考模式开关；服务商侧约束由适配器兜住（如 DeepSeek 开思考时不可传 temperature） */
  thinking?: boolean;
  /** 'json' → 要求服务商强制返回 JSON（DeepSeek: response_format json_object） */
  responseFormat?: 'json';
  tools?: object[];
  /** 工具选择模式：'auto'=模型自主决策、'none'=禁用工具、'required'=强制调用任意工具、
   *  named={type:'function',function:{name}}=强制调用指定工具（S5 研究环登记调用）。
   *  DeepSeek API 支持 named 形式；thinking 模式与强制 toolChoice 互斥（会 throw） */
  toolChoice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
  parallelToolCalls?: boolean;
  /** 单次尝试超时，透传 aiFetch（缺省用 aiFetch 默认 60s） */
  timeoutMs?: number;
  /**
   * 超时是否计入重试，透传 aiFetch（缺省 true = 原行为）。
   * 批量后台链路（逐 chunk 上下文注释）传 false：这类请求 prompt 极大，超时重发只是
   * 把耗时和 token 成倍烧掉，失败的块留给下一轮触发重试即可。
   */
  retryOnTimeout?: boolean;
  /** 调用方已取好的 Key（如 translate 由上游传入）；缺省时 llmClient 自行从 Keychain 读 */
  apiKey?: string;
  /** 外部中止信号：user abort 时抛出 AbortError（不重试）。区别于超时错误。 */
  signal?: AbortSignal;
}

/** token 用量：provider 响应里的 usage，映射为统一字段（缺省 = provider 未返回）。 */
export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatResult {
  content: string;
  finishReason: string;
  toolCalls?: LlmToolCall[];
  /** thinking 模式下的思考过程；tool 回路回灌 assistant 消息时须原样传回（见 LlmMessage） */
  reasoningContent?: string;
  /** token 用量（P0/T2 可观测性）：非流式恒有；流式需 provider 支持 stream_options.include_usage */
  usage?: LlmUsage;
  /** 该结果的 toolCalls 是否由 DSML 泄漏抢救而来（P0/T3；见 dsmlGuard、llmClient.guardResult） */
  salvaged?: boolean;
  /** 实际调用所用模型（TASK_MODELS 解析出的模型名，如 "deepseek-v4-flash"）；供 trace 埋点标注版本对比 */
  model?: string;
}

/**
 * 流式 tool_call 分片（OpenAI 兼容 `delta.tool_calls[]` 的统一形状）：
 * 按 index 定位同一个调用，id / name 只在首片出现，arguments 逐片追加拼成完整 JSON 串。
 * 累积逻辑见 toolCallAssembly.ts。
 */
export interface ToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
}

/** 一行 SSE data 载荷解析出的增量 */
export interface StreamDelta {
  contentDelta?: string;
  /** thinking 模式的思考过程增量（DeepSeek `delta.reasoning_content`）；tool 回路须回传完整值 */
  reasoningDelta?: string;
  /** 本帧携带的 tool_call 分片（无工具调用时缺省） */
  toolCallDeltas?: ToolCallDelta[];
  finishReason?: string;
  /** usage 帧（流式最后一帧，choices 为空、仅顶层 usage；需 stream_options.include_usage） */
  usage?: LlmUsage;
}

export interface StreamHandlers {
  /** 每个 token 调一次；full 为当前累积正文 */
  onDelta?: (token: string, full: string) => void;
  /** 每处理完一个网络批次调一次（频率低于 onDelta），供增量扫描累积正文报进度 */
  onBatch?: (full: string) => void;
  /**
   * 收到 tool_call 分片时调一次（工具帧通常不带 content，走不到 onDelta）。
   * 供驱动层「边流边探测」：首片一到就能判定本轮是工具轮，及时切换 UI 形态。
   */
  onToolCallDelta?: (deltas: ToolCallDelta[]) => void;
}

export interface BuiltRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface ProviderAdapter {
  id: string;
  /** 报错文案里的服务商名，保持既有口径（如 `DeepSeek 429: ...`） */
  errorLabel: string;
  buildRequest(
    model: string,
    messages: LlmMessage[],
    opts: ChatOptions,
    stream: boolean,
    apiKey: string,
  ): BuiltRequest;
  parseResponse(json: unknown): ChatResult;
  /** 解析一行 SSE data 载荷；格式异常返回 null（该行被忽略，沿自各服务原行为） */
  parseStreamData(data: string): StreamDelta | null;
}

/** 未配置 Key。调用方可 instanceof 识别，保持各链路「静默跳过 / 明确报错」的既有口径 */
export class NoApiKeyError extends Error {
  constructor(providerLabel: string) {
    super(i18n.t('app:ai.noApiKey', { provider: providerLabel }));
    this.name = 'NoApiKeyError';
  }
}

/**
 * 识别 abort 错误：DOMException name==='AbortError'（用户主动中止）或普通 Error 的 name==='AbortError'。
 * 兼容不同运行时（浏览器 DOMException、Tauri fetch 可能返回普通 Error）。
 * 区别于超时错误（error message 含'超时'）。
 */
export function isAbortError(e: unknown): boolean {
  if (e instanceof DOMException && e.name === 'AbortError') return true;
  // 兼容普通 Error 的 abort 异常（Tauri fetch 等运行时）
  if (e instanceof Error && e.name === 'AbortError') return true;
  return false;
}

/**
 * 相位层容错 catch 守卫：检查是否用户中止，若为真立即上抛归一化后的 AbortError。
 * BEV-343：保证中止异常穿透所有容错逻辑，不被降级 catch 吞掉。
 *
 * @param err 捕获的异常（可能是任意形状：Error / DOMException / 字符串等）
 * @param signal 中止信号（以信号状态为准，优先于错误形状）
 * @throws 若 signal.aborted 或 isAbortError(err) 为真，抛 DOMException('Aborted', 'AbortError')
 */
export function rethrowIfAborted(err: unknown, signal: AbortSignal): void {
  if (signal.aborted || isAbortError(err)) {
    // 归一化为标准 AbortError 确保顶层能识别
    throw err instanceof Error ? err : new DOMException('Aborted', 'AbortError');
  }
}
