/**
 * phoenixTrace.ts — app 里用助手时，每问一句就把这一轮推一条 trace 到本机 Phoenix，方便验收。
 *
 * 复用评测台的那套：事件收集（@reading/mcp/eval/trace）→ span 树（@reading/mcp/eval/phoenix）。
 * 一轮 = 一条 trace：根 span 是用户这句话，下面每个模型轮次一个 CHAIN（模型说话的 LLM + 每次工具调用的 TOOL）。
 * 同一段对话的几轮用 session.id 串起来（Phoenix 的 Sessions 页能按对话看）。
 * 在评测台那棵树上再补 app 这边才有的东西（decorateRound）：每次模型调用的 token（含缓存命中）、停在哪、
 * 失败的那次标红，模型这次说了什么、要调哪些工具；根上记这一轮附给模型的「用户在哪」那一行和整句原文（含附件说明）。
 * 只在给了 Phoenix 地址时开（开发版默认开，见 desktop/agentHost.ts）。推不上（Phoenix 没开、一时忙不过来）
 * 先攒着，过一会儿和下一轮一起补推，不会因为一次失败整段运行都不推。
 */

import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { SpanNode } from '@reading/mcp/eval/phoenix';

// span 属性名照 OpenInference 约定（session.id / metadata / llm.*），本包不直接依赖那个常量包

/** 推到 Phoenix 的哪个项目（和评测台的 reading-tool-eval 分开） */
export const APP_PHOENIX_PROJECT = 'reading-app-agent';

/** 推不上的攒几条：再多就丢最早的（Phoenix 一直没开时不无限涨） */
const BACKLOG_MAX = 20;
/** 推不上时过多久补推一次 */
const RETRY_MS = 30_000;
/** 连着补推失败这么多次就不再定时补，等下一轮推的时候再一起试 */
const RETRY_GIVE_UP = 6;

/** 一次模型调用（Pi 的一条 assistant 消息） */
export interface CallInfo {
  input: number;
  cacheRead: number;
  output: number;
  stopReason?: string;
  error?: string;
  text?: string;
  toolCalls: { name: string; args: unknown }[];
}

interface Round {
  prompt: string;
  startedAt: number;
  /** 这一轮的消息，按 message_end 事件收（不按 session.messages 的下标切：轮中自动压缩会把前面的消息换成摘要，下标就错了） */
  messages: unknown[];
  calls: CallInfo[];
  collector: import('@reading/mcp/eval/trace').TraceCollector;
}

export interface RoundTracer {
  /** 用户发了一句（生成中补充的那句不另起一轮） */
  begin(prompt: string): void;
  dispose(): void;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Pi 的 assistant 消息 → 一次调用的记录 */
export function callInfoOf(message: unknown): CallInfo | null {
  const m = message as { role?: unknown; usage?: Record<string, unknown>; stopReason?: unknown; errorMessage?: unknown; content?: unknown };
  if (m?.role !== 'assistant') return null;
  const parts = Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : [];
  const text = parts.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text as string).join('\n\n').trim();
  return {
    input: num(m.usage?.input),
    cacheRead: num(m.usage?.cacheRead),
    output: num(m.usage?.output),
    ...(typeof m.stopReason === 'string' ? { stopReason: m.stopReason } : {}),
    ...(typeof m.errorMessage === 'string' && m.errorMessage ? { error: m.errorMessage } : {}),
    ...(text ? { text } : {}),
    toolCalls: parts.filter(p => p?.type === 'toolCall').map(p => ({ name: String(p.name ?? ''), args: p.arguments ?? null })),
  };
}

/** 这一轮附给模型的「用户在哪」那一行（userContext.ts 注入的 custom 消息） */
export function userContextOf(messages: readonly unknown[]): string | undefined {
  for (const message of messages) {
    const m = message as { role?: unknown; customType?: unknown; content?: unknown };
    if (m?.role === 'custom' && m.customType === 'wenji_user_context' && typeof m.content === 'string') return m.content;
  }
  return undefined;
}

/**
 * 给评测台那棵树补上 app 侧的细节（纯函数，原地改）：每个 turn 的 LLM 节点按顺序对上一次模型调用。
 * 停在 error / aborted 的那次标 ERROR（原来只在根上记一句）；根上的 token 改成按调用累加、算上缓存命中。
 */
export function decorateRound(root: SpanNode, calls: CallInfo[], extra: { fullPrompt?: string; userContext?: string }): void {
  const llms = root.children.map(turn => turn.children.find(child => child.name === 'llm')).filter((n): n is SpanNode => !!n);
  llms.forEach((node, i) => {
    const call = calls[i];
    if (!call) return;
    const a = node.attributes;
    a['llm.token_count.prompt'] = call.input + call.cacheRead;
    a['llm.token_count.prompt_details.cache_read'] = call.cacheRead;
    a['llm.token_count.completion'] = call.output;
    a['llm.token_count.total'] = call.input + call.cacheRead + call.output;
    const meta = typeof a.metadata === 'string' ? (JSON.parse(a.metadata) as Record<string, unknown>) : {};
    a.metadata = JSON.stringify({ ...meta, stop_reason: call.stopReason ?? null });
    a['llm.output_messages.0.message.role'] = 'assistant';
    if (call.text) a['llm.output_messages.0.message.content'] = call.text;
    call.toolCalls.forEach((tc, j) => {
      a[`llm.output_messages.0.message.tool_calls.${j}.tool_call.function.name`] = tc.name;
      a[`llm.output_messages.0.message.tool_calls.${j}.tool_call.function.arguments`] = JSON.stringify(tc.args);
    });
    if (call.stopReason === 'error' || call.stopReason === 'aborted') {
      node.error = call.error ?? (call.stopReason === 'aborted' ? '被中止' : '模型调用失败');
    }
  });
  // 第一次调用看到的这一轮新内容：用户那句（含附件说明）和「用户在哪」
  const first = llms[0];
  if (first) {
    let k = 0;
    if (extra.userContext) {
      first.attributes[`llm.input_messages.${k}.message.role`] = 'user';
      first.attributes[`llm.input_messages.${k++}.message.content`] = extra.userContext;
    }
    if (extra.fullPrompt) {
      first.attributes[`llm.input_messages.${k}.message.role`] = 'user';
      first.attributes[`llm.input_messages.${k}.message.content`] = extra.fullPrompt;
    }
  }
  if (calls.length) {
    const input = calls.reduce((s, c) => s + c.input + c.cacheRead, 0);
    const output = calls.reduce((s, c) => s + c.output, 0);
    root.attributes['llm.token_count.prompt'] = input;
    root.attributes['llm.token_count.prompt_details.cache_read'] = calls.reduce((s, c) => s + c.cacheRead, 0);
    root.attributes['llm.token_count.completion'] = output;
    root.attributes['llm.token_count.total'] = input + output;
  }
  if (extra.userContext) root.attributes['metadata.user_context'] = extra.userContext;
}

/** 这一轮用户那句的原文（含附件说明段）：本轮第一条 user 消息的文字 */
function promptTextOf(messages: readonly unknown[]): string | undefined {
  for (const message of messages) {
    const m = message as { role?: unknown; content?: unknown };
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return (m.content as Array<Record<string, unknown>>).filter(p => p?.type === 'text').map(p => String(p.text ?? '')).join('\n');
    }
  }
  return undefined;
}

// 推不上的攒在模块里（不跟着会话走）：换对话、开新对话时，没推上的那几轮照样补推
const backlog: Array<{ root: SpanNode; push: (root: SpanNode) => Promise<boolean> }> = [];
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let failures = 0;
let flushing = false;

/** 按顺序推攒着的；推不上就停下，过一会儿再试 */
async function flush(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    while (backlog.length) {
      const { root, push } = backlog[0];
      if (!(await push(root))) {
        failures += 1;
        if (failures < RETRY_GIVE_UP && !retryTimer) {
          retryTimer = setTimeout(() => { retryTimer = null; void flush(); }, RETRY_MS);
          retryTimer.unref?.();
        }
        return;
      }
      backlog.shift();
      failures = 0;
    }
  } finally {
    flushing = false;
  }
}

async function enqueue(root: SpanNode, push: (root: SpanNode) => Promise<boolean>): Promise<void> {
  backlog.push({ root, push });
  if (backlog.length > BACKLOG_MAX) backlog.shift();
  failures = 0;
  await flush();
}

export async function createRoundTracer(
  session: AgentSession,
  opts: { url: string; project?: string; model: () => string },
): Promise<RoundTracer> {
  const { createTraceCollector, sumUsage } = await import('@reading/mcp/eval/trace');
  const { buildSpanTree, exportSpanTreeToPhoenix } = await import('@reading/mcp/eval/phoenix');
  const project = opts.project ?? APP_PHOENIX_PROJECT;

  let round: Round | null = null;
  let roundNo = 0;

  const finish = async (r: Round, aborted: boolean) => {
    const messages = r.messages;
    if (aborted) r.collector.markAborted('error', '用户点了停止');
    const usage = sumUsage(messages);
    const model = opts.model();
    const root = buildSpanTree({
      runId: session.sessionId,
      caseId: r.prompt,
      attempt: roundNo,
      model: { provider: 'deepseek', id: model },
      lang: 'zh',
      writeMode: 'real',
      layout: 'mcp',
      systemPrompt: '',
      tools: [],
      prompt: r.prompt,
      startedAt: r.startedAt,
      endedAt: Date.now(),
      events: r.collector.events,
      messages: [],
      usage: { ...usage, turns: r.collector.turnsStarted, toolCalls: r.collector.events.filter(e => e.type === 'tool_call').length },
      verdict: { pass: true, reasons: [] },
    });
    const title = r.prompt.replace(/\s+/g, ' ').trim();
    root.name = title.length > 40 ? `${title.slice(0, 40)}…` : title || `round ${roundNo}`;
    delete root.attributes['eval.layout'];
    root.attributes['session.id'] = session.sessionId;
    root.attributes.metadata = JSON.stringify({
      session: session.sessionFile ?? null,
      round: roundNo,
      model,
      stopped: aborted,
    });
    decorateRound(root, r.calls, { fullPrompt: promptTextOf(messages), userContext: userContextOf(messages) });
    await enqueue(root, (node: SpanNode) => exportSpanTreeToPhoenix(node, { url: opts.url, project }));
  };

  const unsubscribe = session.subscribe(event => {
    if (!round) return;
    round.collector.onEvent(event as never);
    if (event.type === 'message_end') {
      const message = (event as { message?: unknown }).message;
      round.messages.push(message);
      const call = callInfoOf(message);
      if (call) round.calls.push(call);
    }
    if (event.type === 'agent_settled') {
      const r = round;
      round = null;
      void finish(r, event.aborted).catch(() => {});
    }
  });

  return {
    begin(prompt) {
      if (round) return;
      roundNo += 1;
      round = { prompt, startedAt: Date.now(), messages: [], calls: [], collector: createTraceCollector() };
    },
    dispose() {
      unsubscribe();
      round = null;
    },
  };
}
