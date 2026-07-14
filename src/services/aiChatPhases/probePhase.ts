/**
 * probePhase.ts — BEV-320 拆分：阶段③探测轮
 *
 * 首次 chatComplete（非流式、含工具定义、toolChoice auto）。
 * LLM 决定是否需要查书；结果写回 context.round。
 */

import { chatComplete } from '../llm/llmClient';
import { defineTools, buildProbeSystem } from '../prompts/chat';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { LlmMessage } from '../llm/types';

export async function runProbePhase(tc: SendTurnContext): Promise<void> {
  const probeMessages: LlmMessage[] = [
    { role: 'system', content: buildProbeSystem(tc.ctx, tc.ledger) },
    ...tc.convo,
  ];
  trace.traceContext('探测轮·上下文', probeMessages, tc.turnType);

  tc.round = await chatComplete('chat', probeMessages, {
    tools: defineTools(tc.ctx.title, tc.multiBook),
    toolChoice: 'auto',
    parallelToolCalls: true,
    thinking: false,
    maxTokens: 2000,
    temperature: 0.2, // BEV-313 件⑤：探测轮降温以降噪
    timeoutMs: 90_000,
    apiKey: tc.apiKey,
    signal: tc.signal,  // BEV-343：中止信号透传
  });

  trace.traceModelDecision(tc.round);
  trace.traceUsage('探测轮', tc.round.usage);
  // BEV-322：累计 token 用量
  tc.usedTokens += tc.round.usage?.totalTokens ?? 0;
  trace.traceTiming('探测轮', performance.now() - tc.t0);
}
