/**
 * llm/types.ts — 界面这一侧沿用的类型入口，实体都在模型网关（@reading/core/gateway）。
 */

export type {
  LlmRole, LlmToolCall, LlmMessage, ChatOptions, LlmUsage, ChatResult, ToolCallDelta, StreamDelta, StreamHandlers,
  BuiltRequest, ProviderAdapter, LlmTaskName,
} from '@reading/core/gateway';
export { NoApiKeyError, isAbortError, rethrowIfAborted } from '@reading/core/gateway';
