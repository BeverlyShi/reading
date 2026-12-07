/**
 * models.* 的处理函数：模型网关（@reading/core/gateway）托管在知识库服务里。
 *
 * - Key 只在服务里：readKey 由宿主给（服务进程里是主进程交来的那份，见 desktop/service/entry.ts），客户端的参数里没有 Key。
 * - 报错文字按界面语言出（每次调用现读 ui_language）；没填 Key 收成 precondition_failed + details.reason = no_api_key，
 *   客户端据此还原成 NoApiKeyError。
 * - 流式：网关按 token 回调，这里按网络批次合并成一片再推（一个批次一条消息，不是一个 token 一条）。
 * - 用量：经这里的调用由网关记；助手经 models.recordUsage 报。都进同一个计量器；给了 store（服务进程，任务 B6）
 *   时计量器的每条记录由宿主累加进 model_usage_daily，models.usage 的总计从表里算（重启不清零），明细仍取内存。
 *
 * 浏览器安全（不引 node:*）：界面在没有服务进程时（测试、浏览器预览）用同一份实现跑进程内。
 */
import type { HandlerContext, PartialHandlers } from '../api/client.js';
import { ApiError } from '../api/protocol.js';
import type { ArgsOf, ResultOf, ServiceOps } from '../api/registry.js';
import type { UsageStore } from './modelUsage.js';
import {
  AGENT_MODELS,
  createGateway,
  DEFAULT_MESSAGES,
  getProvider,
  isAgentModelId,
  NoApiKeyError,
  TASK_MODELS,
  UsageMeter,
  type ChatOptions,
  type ChatResult,
  type GatewayDeps,
  type GatewayMessages,
  type LlmMessage,
  type LlmTaskName,
  type ModelGateway,
  type ToolCallDelta,
} from '../gateway/index.js';

const EN_MESSAGES: GatewayMessages = {
  noKey: label => `${label} API key is not set. Please add it in Settings.`,
  timeout: seconds => `The AI request timed out (no response for ${seconds}s). Please try again.`,
  streamIdle: seconds => `The AI response stalled (no data for ${seconds}s). Please try again.`,
};

export interface ModelHandlersOptions {
  fetch: GatewayDeps['fetch'];
  readKey: GatewayDeps['readKey'];
  /** 报错文字的语言；缺省中文 */
  lang?: () => Promise<'zh' | 'en'>;
  usage?: UsageMeter;
  /** 落盘的用量（服务进程给）：models.usage 的总计读它；读失败退回本次启动的计量器 */
  store?: Pick<UsageStore, 'snapshot'>;
  warn?: GatewayDeps['warn'];
}

export interface ModelService {
  handlers: PartialHandlers;
  usage: UsageMeter;
  /** 按语言取网关（共用一个计量器） */
  gateway(lang?: 'zh' | 'en'): ModelGateway;
}

type ChatArgs = ArgsOf<ServiceOps, 'models.complete'>;
type Result = ResultOf<ServiceOps, 'models.complete'>;

function isTask(task: string): task is LlmTaskName {
  return Object.hasOwn(TASK_MODELS, task);
}

/** 契约里的选项 → 网关的 ChatOptions（schema 已挡住多余字段，这里只补上中止信号） */
function toOptions(args: ChatArgs, ctx: HandlerContext): ChatOptions {
  return { ...(args.options as ChatOptions | undefined), ...(ctx.signal ? { signal: ctx.signal } : {}) };
}

/** 网关结果 → 契约结果（只留能 JSON 往返的字段） */
function toResult(r: ChatResult): Result {
  const out: Result = { content: r.content, finishReason: r.finishReason };
  if (r.toolCalls?.length) out.toolCalls = r.toolCalls.map(c => ({ id: c.id, ...(c.type ? { type: c.type } : {}), function: c.function }));
  if (r.reasoningContent !== undefined) out.reasoningContent = r.reasoningContent;
  if (r.usage) out.usage = r.usage;
  if (r.salvaged) out.salvaged = true;
  if (r.model) out.model = r.model;
  return out;
}

function toApi(e: unknown): unknown {
  if (e instanceof NoApiKeyError) {
    return new ApiError('precondition_failed', e.message, { reason: 'no_api_key', provider: e.provider });
  }
  return e;
}

export function createModelService(opts: ModelHandlersOptions): ModelService {
  const usage = opts.usage ?? new UsageMeter();
  const make = (messages: GatewayMessages) =>
    createGateway({ fetch: opts.fetch, readKey: opts.readKey, messages, usage, ...(opts.warn ? { warn: opts.warn } : {}) });
  const gateways = { zh: make(DEFAULT_MESSAGES), en: make(EN_MESSAGES) };
  const pick = async () => gateways[(await opts.lang?.().catch(() => 'zh' as const)) ?? 'zh'];

  const checkTask = (task: string): LlmTaskName => {
    if (!isTask(task)) throw new ApiError('invalid_args', `未知的模型任务：${task}`);
    return task;
  };

  const handlers: PartialHandlers = {
    'models.complete': async (args, ctx) => {
      const task = checkTask(args.task);
      const gw = await pick();
      try {
        return toResult(await gw.chatComplete(task, args.messages as LlmMessage[], toOptions(args, ctx)));
      } catch (e) {
        throw toApi(e);
      }
    },

    'models.stream': async (args, ctx) => {
      const task = checkTask(args.task);
      const gw = await pick();
      const emit = ctx.emit;
      // 一个网络批次合成一片
      let delta = '';
      let toolDeltas: ToolCallDelta[] = [];
      const flush = () => {
        if (!emit || (!delta && toolDeltas.length === 0)) return;
        emit({ ...(delta ? { delta } : {}), ...(toolDeltas.length ? { toolCallDeltas: toolDeltas } : {}) });
        delta = '';
        toolDeltas = [];
      };
      try {
        const result = await gw.chatStream(
          task,
          args.messages as LlmMessage[],
          {
            onDelta: token => {
              delta += token;
            },
            onToolCallDelta: ds => {
              toolDeltas.push(...ds);
            },
            onBatch: flush,
          },
          toOptions(args, ctx),
        );
        // 流尾（DSML 过滤器放行的最后一段）在最后一个批次之后才吐出
        flush();
        return toResult(result);
      } catch (e) {
        throw toApi(e);
      }
    },

    'models.hasKey': async ({ provider }) => gateways.zh.hasKey(provider),

    'models.agentModel': async ({ model }) => {
      if (!isAgentModelId(model)) throw new ApiError('invalid_args', `未知的助手模型：${model}`);
      const ref = AGENT_MODELS[model];
      const info = getProvider(ref.provider)!;
      let apiKey: string | null = null;
      try {
        apiKey = (await opts.readKey(info)) || null;
      } catch {
        apiKey = null;
      }
      return { provider: ref.provider, model: ref.model, label: ref.label, apiKey };
    },

    'models.recordUsage': async ({ record }) => {
      const { promptTokens, completionTokens, totalTokens, ...rest } = record;
      usage.record({ ...rest, usage: { promptTokens, completionTokens, totalTokens } });
      return null;
    },

    'models.usage': async ({ limit }) => {
      const totals = opts.store ? await opts.store.snapshot().catch(() => usage.snapshot()) : usage.snapshot();
      return { ...totals, recent: usage.recent(limit ?? 50) };
    },
  };

  return { handlers, usage, gateway: (lang = 'zh') => gateways[lang] };
}
