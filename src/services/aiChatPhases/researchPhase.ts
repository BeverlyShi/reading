/**
 * researchPhase.ts — BEV-320 拆分：阶段⑤研究环
 *
 * 多轮自主检索循环（for(;;)）。
 * 执行工具调用、追加 convo、发起下一轮 chatComplete，
 * 直至模型判定信息充分或撞上限。
 * 更新 context 的 researchRounds / researchNotes / weakExit。
 */

import { chatComplete } from '../llm/llmClient';
import { buildSystemPrompt, defineTools, RESEARCH_PROMPT_SUFFIX } from '../prompts/chat';
import { executeToolCalls } from '../aiChatTools';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { LlmMessage } from '../llm/types';

const MAX_RESEARCH_ROUNDS = 4; // 研究轮封顶

export async function runResearchPhase(tc: SendTurnContext): Promise<void> {
  for (;;) {
    const hasToolCalls = tc.round.finishReason === 'tool_calls' && !!tc.round.toolCalls?.length;
    if (!hasToolCalls) {
      // 模型判定信息充分，不再请求工具 → 其正文当作研究笔记（BEV-310 交接）
      tc.researchNotes = tc.round.content.trim();
      trace.traceExit('模型判定研究充分 → 进作答环');
      break;
    }
    if (tc.researchRounds >= MAX_RESEARCH_ROUNDS) {
      // BEV-309 D2：撞上限不再抛错，用已有材料强制进作答环
      trace.traceExit(`撞 MAX_RESEARCH_ROUNDS=${MAX_RESEARCH_ROUNDS} → 用已有材料强制作答`);
      break;
    }
    tc.researchRounds++;
    trace.traceRoundSep(tc.researchRounds);
    tc.cb.onToolCall(); // D3：ChatPanel 据此显示「正在查阅…」步骤标签
    const tRound = performance.now();
    const toolCalls = tc.round.toolCalls!;
    const toolMsgs = await executeToolCalls(toolCalls, tc.ctx, tc.userMsg, tc.cb, tc.toolState);
    tc.convo.push(
      {
        role: 'assistant',
        content: tc.round.content || null,
        tool_calls: toolCalls,
        ...(tc.round.reasoningContent ? { reasoning_content: tc.round.reasoningContent } : {}),
      },
      ...toolMsgs,
    );
    // BEV-313 D2：检查连续弱命中，≥2 轮触发认怂出口
    if (tc.toolState.consecutiveWeakRounds >= 2) {
      tc.weakExit = true;
      trace.traceExit(`连续 2 轮弱命中 → 认怂出口`);
      break;
    }
    // 下一轮研究决策：继续用 chatComplete（非流式），toolChoice auto
    // BEV-308 D1：研究轮≥1 用 research 任务（v4-pro）
    const researchMessages: LlmMessage[] = [
      { role: 'system', content: buildSystemPrompt(tc.ctx) + RESEARCH_PROMPT_SUFFIX },
      ...tc.convo,
    ];
    trace.traceContext(`研究轮·上下文（第 ${tc.researchRounds} 圈）`, researchMessages);
    tc.round = await chatComplete('research', researchMessages, {
      tools: defineTools(tc.ctx.title, tc.multiBook),
      toolChoice: 'auto',
      parallelToolCalls: true,
      thinking: false,
      maxTokens: 2000,
      temperature: 0.7, // BEV-313 件⑤：研究环保持 0.7（多跳探索需要多样性）
      timeoutMs: 90_000,
      apiKey: tc.apiKey,
    });
    trace.traceModelDecision(tc.round);
    trace.traceUsage(`研究第 ${tc.researchRounds} 圈`, tc.round.usage);
    // BEV-322：累计 token 用量
    tc.usedTokens += tc.round.usage?.totalTokens ?? 0;
    trace.traceTiming(`研究第 ${tc.researchRounds} 圈`, performance.now() - tRound);
  }
}
