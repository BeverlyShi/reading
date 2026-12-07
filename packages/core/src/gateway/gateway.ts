/**
 * gateway/gateway.ts — 模型网关：业务调模型的唯一入口（界面、助手、服务进程共用一份实现）。
 *
 *   任务名 → models.ts 定服务商 + 模型 → 适配器拼请求 → fetchWithRetry（超时 + 重试）
 *   → 适配器解析响应 → DSML 兜底 → 记用量。
 *
 * 与进程无关：fetch、Key 怎么读、报错文字由宿主注入（createGateway 的 deps）。界面见
 * src/services/llm/llmClient.ts，Node 侧见 ./node.ts 的 createNodeGateway。
 *
 * 报错口径：HTTP 非 2xx 抛 `<服务商> <status>: <正文前 120 字>`；无 Key 抛 NoApiKeyError
 * （调用方自行决定静默跳过还是提示用户）。
 */

import { containsDsml, salvageDsmlToolCalls, stripDsml, DsmlStreamFilter } from './dsmlGuard.js';
import { DEFAULT_MESSAGES, isAbortError, NoApiKeyError, type GatewayMessages } from './errors.js';
import { fetchWithRetry, readSseStream, type FetchLike } from './http.js';
import { TASK_MODELS, type LlmTaskName, type TaskModel } from './models.js';
import { getProvider, type ProviderInfo } from './providers/index.js';
import { ToolCallAssembler } from './toolCallAssembly.js';
import type { ChatOptions, ChatResult, LlmMessage, LlmUsage, ProviderAdapter, StreamHandlers } from './types.js';
import { UsageMeter } from './usage.js';

export interface GatewayDeps {
  /** 发请求（界面传桌面壳的 appFetch，Node 侧传全局 fetch） */
  fetch: FetchLike;
  /** 读某服务商的 Key；没有返回空串或 undefined。可以抛错（hasKey 当作没有） */
  readKey(provider: ProviderInfo): Promise<string | undefined>;
  /** 报错文字，缺省中文 */
  messages?: Partial<GatewayMessages>;
  /** 用量计量器，缺省新建一个 */
  usage?: UsageMeter;
  /** 警告日志（DSML 泄漏等），缺省 console.warn */
  warn?: (message: string, detail?: unknown) => void;
}

export interface ModelGateway {
  chatComplete(task: LlmTaskName, messages: LlmMessage[], opts?: ChatOptions): Promise<ChatResult>;
  chatStream(task: LlmTaskName, messages: LlmMessage[], handlers: StreamHandlers, opts?: ChatOptions): Promise<ChatResult>;
  /** 某服务商的 Key 是否已配置（不抛异常；未知服务商 false） */
  hasKey(provider: string): Promise<boolean>;
  /** 任务落到哪家哪个模型 */
  resolve(task: LlmTaskName): TaskModel;
  readonly usage: UsageMeter;
}

export function createGateway(deps: GatewayDeps): ModelGateway {
  const messages: GatewayMessages = { ...DEFAULT_MESSAGES, ...deps.messages };
  const usage = deps.usage ?? new UsageMeter();
  const warn = deps.warn ?? ((m: string, d?: unknown) => console.warn(m, d));

  /**
   * DSML 泄漏兜底（总闸门，dsmlGuard）：content 里混进工具标记时——
   * ① 抢救出模型本想发起的调用并转正为 toolCalls（走正常 tool 路径，用户无感知）；
   * ② 无论能否抢救，剥离标记后的 content 才交给业务层，乱码永不透出。
   */
  function guardResult(result: ChatResult): ChatResult {
    if (!result.content || !containsDsml(result.content)) return result;
    warn('[llm] DSML tool markup leaked into content; blocked', result.content.slice(0, 200));
    const salvaged = salvageDsmlToolCalls(result.content);
    const content = stripDsml(result.content);
    if (salvaged.length > 0) {
      return {
        ...result,
        content,
        finishReason: 'tool_calls',
        toolCalls: [...(result.toolCalls ?? []), ...salvaged],
        salvaged: true,
      };
    }
    return { ...result, content };
  }

  async function prepare(task: LlmTaskName, opts: ChatOptions) {
    const { provider: providerId, model } = TASK_MODELS[task];
    const provider = getProvider(providerId)!;
    const adapter = provider.adapter;
    if (!adapter) throw new Error(`${provider.label} 没有对话适配器，不能经网关直接调`);
    const apiKey = opts.apiKey ?? (await deps.readKey(provider));
    if (!apiKey) throw new NoApiKeyError(adapter.errorLabel, messages.noKey(adapter.errorLabel));
    return { provider, adapter, model, apiKey };
  }

  async function post(adapter: ProviderAdapter, url: string, headers: Record<string, string>, body: string, opts: ChatOptions) {
    const res = await fetchWithRetry(
      deps.fetch,
      url,
      { method: 'POST', headers, body },
      { timeoutMs: opts.timeoutMs, signal: opts.signal, retryOnTimeout: opts.retryOnTimeout, messages },
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`${adapter.errorLabel} ${res.status}: ${errText.slice(0, 120)}`);
    }
    return res;
  }

  /** 包一层：计时、记用量（成功记 token，失败记一次失败；用户中止不记） */
  async function metered(
    task: LlmTaskName,
    run: () => Promise<ChatResult>,
  ): Promise<ChatResult> {
    const started = Date.now();
    const { provider, model } = TASK_MODELS[task];
    try {
      const result = await run();
      usage.record({ at: started, source: 'task', task, provider, model, usage: result.usage, ok: true, ms: Date.now() - started });
      return result;
    } catch (e) {
      if (!isAbortError(e) && !(e instanceof NoApiKeyError)) {
        usage.record({
          at: started, source: 'task', task, provider, model, ok: false, ms: Date.now() - started,
          error: String((e as Error)?.message ?? e).slice(0, 200),
        });
      }
      throw e;
    }
  }

  return {
    usage,

    resolve(task) {
      return TASK_MODELS[task];
    },

    async hasKey(providerId: string) {
      const provider = getProvider(providerId);
      if (!provider) return false;
      try {
        return !!(await deps.readKey(provider));
      } catch {
        return false;
      }
    },

    chatComplete(task, msgs, opts = {}) {
      return metered(task, async () => {
        const { adapter, model, apiKey } = await prepare(task, opts);
        const req = adapter.buildRequest(model, msgs, opts, false, apiKey);
        // 非流式响应头在服务端生成完毕后才到达，timeoutMs 须覆盖整段生成时间
        const res = await post(adapter, req.url, req.headers, req.body, opts);
        return { ...guardResult(adapter.parseResponse(await res.json())), model };
      });
    },

    chatStream(task, msgs, handlers, opts = {}) {
      return metered(task, async () => {
        const { adapter, model, apiKey } = await prepare(task, opts);
        const req = adapter.buildRequest(model, msgs, opts, true, apiKey);
        // 流式响应头先到，正文挂起由 readSseStream 的空闲超时兜底
        const res = await post(adapter, req.url, req.headers, req.body, opts);

        // BEV-343：body 阶段的 abort 检查
        if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

        if (!res.body) {
          // 降级：环境拿不到 ReadableStream 时退回一次性整包
          const result = { ...guardResult(adapter.parseResponse(await res.json())), model };
          handlers.onDelta?.(result.content, result.content);
          handlers.onBatch?.(result.content);
          return result;
        }

        // DSML 泄漏兜底（流式）：token 先过滤再吐给 onDelta——暂扣可疑片段、确认标记即截留，
        // 乱码绝不上屏；流结束后从截留区抢救 toolCalls。
        const dsmlFilter = new DsmlStreamFilter();
        // 标准 tool_calls 通道（OpenAI 兼容分片）：与 DSML 抢救兜底并存，后者只在正路空手时才顶上
        const assembler = new ToolCallAssembler();
        let full = '';
        let reasoning = '';
        let finishReason = '';
        let streamUsage: LlmUsage | undefined;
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
            if (delta.usage) streamUsage = delta.usage;
            if (delta.reasoningDelta) reasoning += delta.reasoningDelta;
            if (delta.toolCallDeltas?.length) {
              assembler.push(delta.toolCallDeltas);
              handlers.onToolCallDelta?.(delta.toolCallDeltas);
            }
            if (delta.contentDelta) emit(dsmlFilter.push(delta.contentDelta));
          },
          { onBatchEnd: handlers.onBatch ? () => handlers.onBatch?.(full) : undefined, signal: opts.signal, messages },
        );

        // BEV-343：完流后再检查 abort（防伪装成正常完流返回半截）
        if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const { safeTail, suppressed } = dsmlFilter.finalize();
        emit(safeTail);
        const reasoningContent = reasoning || undefined;
        const toolCalls = assembler.finalize();
        const usageOut = streamUsage;
        if (toolCalls.length > 0) {
          return { content: full, finishReason: finishReason || 'tool_calls', toolCalls, reasoningContent, usage: usageOut, model };
        }
        if (!suppressed) return { content: full, finishReason, reasoningContent, usage: usageOut, model };

        warn('[llm] DSML tool markup leaked into streamed response; held back', suppressed.slice(0, 200));
        const salvaged = salvageDsmlToolCalls(suppressed);
        return salvaged.length > 0
          ? { content: full, finishReason: 'tool_calls', toolCalls: salvaged, salvaged: true, reasoningContent, usage: usageOut, model }
          : { content: full, finishReason, reasoningContent, usage: usageOut, model };
      });
    },
  };
}
