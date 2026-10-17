/**
 * phoenixTrace.ts — app 里用助手时，每问一句就把这一轮推一条 trace 到本机 Phoenix，方便验收。
 *
 * 复用评测台的那套：事件收集（@reading/mcp/eval/trace）→ span 树（@reading/mcp/eval/phoenix）。
 * 一轮 = 一条 trace：根 span 是用户这句话，下面每个模型轮次一个 CHAIN（模型说话的 LLM + 每次工具调用的 TOOL）。
 * 同一段对话的几轮用 session.id 串起来（Phoenix 的 Sessions 页能按对话看）。
 * 只在给了 Phoenix 地址时开（开发版默认开，见 desktop/agentHost.ts）；Phoenix 没开就跳过，只警告一次。
 */

import type { AgentSession } from '@earendil-works/pi-coding-agent';

// span 属性名照 OpenInference 约定（session.id / metadata），本包不直接依赖那个常量包

/** 推到 Phoenix 的哪个项目（和评测台的 reading-tool-eval 分开） */
export const APP_PHOENIX_PROJECT = 'reading-app-agent';

interface Round {
  prompt: string;
  startedAt: number;
  firstMessage: number;
  collector: import('@reading/mcp/eval/trace').TraceCollector;
}

export interface RoundTracer {
  /** 用户发了一句（生成中补充的那句不另起一轮） */
  begin(prompt: string): void;
  dispose(): void;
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
  let disabled = false;

  const finish = async (r: Round, aborted: boolean) => {
    const messages = session.messages.slice(r.firstMessage);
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
    const ok = await exportSpanTreeToPhoenix(root, { url: opts.url, project });
    // 推不上多半是 Phoenix 没开：这次 app 运行期间不再试，免得每句都刷警告
    if (!ok) disabled = true;
  };

  const unsubscribe = session.subscribe(event => {
    if (!round) return;
    round.collector.onEvent(event as never);
    if (event.type === 'agent_settled') {
      const r = round;
      round = null;
      if (!disabled) void finish(r, event.aborted).catch(() => {});
    }
  });

  return {
    begin(prompt) {
      if (round || disabled) return;
      roundNo += 1;
      round = { prompt, startedAt: Date.now(), firstMessage: session.messages.length, collector: createTraceCollector() };
    },
    dispose() {
      unsubscribe();
      round = null;
    },
  };
}
