/**
 * 模型：经服务里的模型网关（@reading/core/gateway）调大模型。
 *
 * Key 只在服务里（主进程从钥匙串读好交给服务），客户端只说「任务名 + messages + 选项」，拿回结果；
 * 服务商、模型、重试与超时、DSML 兜底、用量统计都在服务里。唯一的例外是内置助手：它的对话由 Pi 自己发请求，
 * 所以经 models.agentModel 向服务取「哪家、哪个模型、哪把 Key」，每轮用量经 models.recordUsage 记回服务。
 *
 * 任务名（translate、category、transcriptClean…）不在契约里枚举：加任务只改网关的 models.ts，不升契约版本；
 * 服务不认识的任务回 invalid_args。
 */
import { Type } from 'typebox';

import { command, query } from '../op.js';
import { Millis, Nullable } from '../schema.js';

const MODEL_CALLERS = ['ui', 'agent', 'service'] as const;

export const LlmToolCallShape = Type.Object({
  id: Type.String(),
  type: Type.Optional(Type.String()),
  function: Type.Object({ name: Type.String(), arguments: Type.String() }),
});

export const LlmMessageShape = Type.Object({
  role: Type.Union([Type.Literal('system'), Type.Literal('user'), Type.Literal('assistant'), Type.Literal('tool')]),
  content: Nullable(Type.String()),
  tool_call_id: Type.Optional(Type.String()),
  tool_calls: Type.Optional(Type.Array(LlmToolCallShape)),
  /** DeepSeek 思考模式：工具回路里上一轮的思考过程须原样传回 */
  reasoning_content: Type.Optional(Type.String()),
});

/** 网关 ChatOptions 里能过边界的部分：Key 不过边界（多给字段一律 invalid_args），中止走协议的 cancel */
export const ChatOptionsShape = Type.Object({
  temperature: Type.Optional(Type.Number()),
  maxTokens: Type.Optional(Type.Integer({ minimum: 1 })),
  thinking: Type.Optional(Type.Boolean()),
  responseFormat: Type.Optional(Type.Literal('json')),
  /** OpenAI 风格的工具声明，原样转给服务商 */
  tools: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()))),
  toolChoice: Type.Optional(
    Type.Union([
      Type.Literal('auto'),
      Type.Literal('none'),
      Type.Literal('required'),
      Type.Object({ type: Type.Literal('function'), function: Type.Object({ name: Type.String() }) }),
    ]),
  ),
  parallelToolCalls: Type.Optional(Type.Boolean()),
  /** 单次尝试超时（毫秒） */
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1 })),
  /** 超时是否计入重试（缺省 true） */
  retryOnTimeout: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });

export const LlmUsageShape = Type.Object({
  promptTokens: Type.Integer({ minimum: 0 }),
  completionTokens: Type.Integer({ minimum: 0 }),
  totalTokens: Type.Integer({ minimum: 0 }),
});

export const ChatResultShape = Type.Object({
  content: Type.String(),
  finishReason: Type.String(),
  toolCalls: Type.Optional(Type.Array(LlmToolCallShape)),
  reasoningContent: Type.Optional(Type.String()),
  usage: Type.Optional(LlmUsageShape),
  /** toolCalls 是否从正文里泄漏的工具标记抢救而来 */
  salvaged: Type.Optional(Type.Boolean()),
  /** 实际用的模型名 */
  model: Type.Optional(Type.String()),
});

/** 流式的一片：一个网络批次里新到的正文 / 思考 / 工具调用分片（服务按批次合并，不是每个 token 一片） */
export const ChatChunkShape = Type.Object({
  delta: Type.Optional(Type.String()),
  reasoningDelta: Type.Optional(Type.String()),
  toolCallDeltas: Type.Optional(
    Type.Array(
      Type.Object({
        index: Type.Integer({ minimum: 0 }),
        id: Type.Optional(Type.String()),
        name: Type.Optional(Type.String()),
        argumentsDelta: Type.Optional(Type.String()),
      }),
    ),
  ),
});

const ChatArgs = Type.Object({
  /** 网关的任务名（LlmTaskName） */
  task: Type.String({ minLength: 1 }),
  messages: Type.Array(LlmMessageShape, { minItems: 1 }),
  options: Type.Optional(ChatOptionsShape),
});

export const UsageTotalsShape = Type.Object({
  calls: Type.Integer({ minimum: 0 }),
  failures: Type.Integer({ minimum: 0 }),
  promptTokens: Type.Integer({ minimum: 0 }),
  completionTokens: Type.Integer({ minimum: 0 }),
  totalTokens: Type.Integer({ minimum: 0 }),
  costUsd: Type.Number({ minimum: 0 }),
});

export const UsageRecordShape = Type.Object({
  at: Millis,
  source: Type.Union([Type.Literal('task'), Type.Literal('agent')]),
  /** 任务名；助手对话是 agent */
  task: Type.String(),
  provider: Type.String(),
  model: Type.String(),
  promptTokens: Type.Integer({ minimum: 0 }),
  completionTokens: Type.Integer({ minimum: 0 }),
  totalTokens: Type.Integer({ minimum: 0 }),
  costUsd: Type.Optional(Type.Number({ minimum: 0 })),
  ok: Type.Boolean(),
  ms: Type.Number({ minimum: 0 }),
  error: Type.Optional(Type.String()),
});

export const MODELS = {
  'models.complete': command(
    '按任务调一次模型，整段返回。没填 Key 回 precondition_failed（details.reason = no_api_key、details.provider）',
    ChatArgs,
    ChatResultShape,
    { callers: MODEL_CALLERS },
  ),
  'models.stream': command(
    '按任务流式调模型：边生成边推 chunk（ChatChunkShape），最后回整段结果；取消即中止请求。报错口径同 models.complete',
    ChatArgs,
    ChatResultShape,
    { callers: MODEL_CALLERS, chunk: ChatChunkShape },
  ),
  'models.hasKey': query(
    '某服务商的 Key 是否已配置（不返回 Key 本身）',
    Type.Object({ provider: Type.String({ minLength: 1 }) }),
    Type.Boolean(),
    { callers: MODEL_CALLERS },
  ),
  'models.agentModel': query(
    '内置助手开会话 / 换模型时取：下拉模型（AgentModelId）落到哪家服务商、Pi 模型 id、显示名，以及那家的 Key（没填为 null）',
    Type.Object({ model: Type.String({ minLength: 1 }) }),
    Type.Object({
      provider: Type.String(),
      model: Type.String(),
      label: Type.String(),
      apiKey: Nullable(Type.String()),
    }),
    { callers: ['agent'] },
  ),
  'models.recordUsage': command(
    '记一条模型用量（内置助手每轮对话后报一次；经 models.complete / stream 的调用服务自己记）',
    Type.Object({ record: UsageRecordShape }),
    Type.Null(),
    { callers: ['agent'] },
  ),
  'models.usage': query(
    '模型用量：总计、按任务、按模型为全部历史（服务里按天落库，重启不清零），明细为本次启动以来最近的几条（旧的在前）',
    Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 0, maximum: 200 })) }),
    Type.Object({
      all: UsageTotalsShape,
      byTask: Type.Record(Type.String(), UsageTotalsShape),
      byModel: Type.Record(Type.String(), UsageTotalsShape),
      recent: Type.Array(UsageRecordShape),
    }),
    { callers: ['ui', 'agent', 'service'] },
  ),
} as const;
