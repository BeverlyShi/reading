/**
 * gatePhase.ts — BEV-320 拆分：阶段④守门打回 + 直接作答
 *
 * 无工具调用时的直接作答路径 + 守门打回逻辑。
 * 返回 boolean：true = 已直接作答完毕（sendMessage 直接 return）；
 *         false = 拿到 tool_calls，继续进研究环。
 *
 * 注：两处重复的流完清理逻辑（直接作答、打回放行）照原样搬，不许合并。
 */

import { chatComplete } from '../llm/llmClient';
import { rethrowIfAborted } from '../llm/types';
import { defineTools, buildProbeSystem } from '../prompts/chat';
import { detectGateSignals, buildGateBounceFeedback } from '../answerGate';
import { stripDanglingMarkers } from '../stripDanglingMarkers';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { ChatResult, LlmMessage } from '../llm/types';

/**
 * 直接作答出口的共同尾逻辑：模拟流式、调用回调、记 trace。
 * BEV-325 S7-②：旧防线（三正则清理）已退役，改由分段 NLI 校验承担。
 */
async function emitDirectAnswer(tc: SendTurnContext, content: string): Promise<void> {
  trace.traceFinalOutput(content);

  // 模拟流式：每 20 字符一个 token，间隔 16ms
  const chunkSize = 20;
  for (let i = 0; i < content.length; i += chunkSize) {
    tc.cb.onToken(content.slice(i, i + chunkSize));
    await new Promise(r => setTimeout(r, 16));
  }
  tc.cb.onDone(content);
  trace.traceTiming('总耗时（直接作答）', performance.now() - tc.t0);
}

export async function runGatePhase(tc: SendTurnContext): Promise<boolean> {
  // 若工具调用存在，即刻返回 false，交由研究环处理
  if (tc.round.finishReason === 'tool_calls' && tc.round.toolCalls?.length) {
    return false;
  }

  // 无工具调用的路径
  let content = tc.round.content;
  if (!content.trim()) {
    throw new Error('模型返回了空内容，请重试。');
  }

  // BEV-313 件③：剥离〔检索判断：...〕标记，落 trace
  const judgmentRegex = /〔检索判断[:：][^〕]*〕/;
  let judgment = '';
  const match = judgmentRegex.exec(content);
  if (match) {
    judgment = match[0].replace(/^[\s〔]*检索判断[:：]\s*/, '').replace(/\s*〕\s*$/, '');
    content = content.replace(judgmentRegex, '');
  }

  // BEV-324 S6-③ / BEV-326 S8：结构守门——从 ledger 提 E IDs
  // BEV-329：E/W 独立编号——按 source 拆两个集合，W 混进 E 集合会让编造的 [E n] 借 W 同号蒙混
  const ledgerEIds = new Set(tc.ledger.evidence.filter(e => e.source !== 'web').map(e => e.id));
  const ledgerWIds = new Set(tc.ledger.evidence.filter(e => e.source === 'web').map(e => e.id));
  const gateSignals = detectGateSignals(content, ledgerEIds, judgment !== '', tc.toolState.didSearch, ledgerWIds);
  trace.traceGate(gateSignals, 'direct', tc.turnType);

  if (gateSignals.wouldIntercept && !tc.toolState.bounced) {
    trace.traceExit(`[守门打回] 检测到「声称书背书但无引用且未检索」→ 强制重新检索`);
    tc.cb.onToolCall(); // UI 显示「正在查阅」标签

    // 追加原 assistant 消息到 convo
    tc.convo.push({
      role: 'assistant',
      content: content || null,
    });
    // 追加用户系统反馈
    tc.convo.push({
      role: 'user',
      content: buildGateBounceFeedback(tc.userMsg),
    });
    tc.toolState.bounced = true;

    // 用 toolChoice: 'required' 重发探测调用
    let bounceRound: ChatResult | null = null;
    try {
      const bounceMessages: LlmMessage[] = [
        { role: 'system', content: buildProbeSystem(tc.ctx, tc.ledger) },
        ...tc.convo,
      ];
      trace.traceContext('打回轮·上下文（toolChoice:required）', bounceMessages);
      bounceRound = await chatComplete('chat', bounceMessages, {
        tools: defineTools(tc.ctx.title, tc.multiBook),
        toolChoice: 'required', // 强制调用工具
        parallelToolCalls: true,
        thinking: false,
        maxTokens: 2000,
        temperature: 0.2,
        timeoutMs: 90_000,
        apiKey: tc.apiKey,
        signal: tc.signal,  // BEV-343：中止信号透传
      });
      trace.traceModelDecision(bounceRound);
      trace.traceUsage('打回轮', bounceRound.usage);
      // BEV-322：累计 token 用量
      tc.usedTokens += bounceRound.usage?.totalTokens ?? 0;
    } catch (bounceErr) {
      // BEV-343：中止异常必须穿透
      rethrowIfAborted(bounceErr, tc.signal);
      // 回退：toolChoice:'required' 失败，改用 'auto'
      if (bounceErr instanceof Error && bounceErr.message.includes('tool_choice')) {
        trace.traceExit(`[守门打回] toolChoice:required 失败（400/tool_choice） → 回退用 auto`);
        try {
          const fallbackMessages: LlmMessage[] = [
            {
              role: 'system',
              content: buildProbeSystem(tc.ctx, tc.ledger),
            },
            ...tc.convo,
          ];
          trace.traceContext('打回轮·回退（toolChoice:auto）', fallbackMessages);
          bounceRound = await chatComplete('chat', fallbackMessages, {
            tools: defineTools(tc.ctx.title, tc.multiBook),
            toolChoice: 'auto',
            parallelToolCalls: true,
            thinking: false,
            maxTokens: 2000,
            temperature: 0.2,
            timeoutMs: 90_000,
            apiKey: tc.apiKey,
            signal: tc.signal,  // BEV-343：中止信号透传
          });
          trace.traceModelDecision(bounceRound);
          trace.traceUsage('打回轮·回退', bounceRound.usage);
          // BEV-322：累计 token 用量
          tc.usedTokens += bounceRound.usage?.totalTokens ?? 0;
        } catch (fallbackErr) {
          // BEV-343：中止异常必须穿透
          rethrowIfAborted(fallbackErr, tc.signal);
          trace.traceExit(`[守门打回] 回退失败 → 放行原答案`);
          bounceRound = null;
        }
      } else {
        trace.traceExit(`[守门打回] 调用失败 → 放行原答案`);
        bounceRound = null;
      }
    }

    // 判断打回结果
    if (bounceRound && bounceRound.finishReason === 'tool_calls' && bounceRound.toolCalls?.length) {
      // 打回成功，进研究环
      trace.traceExit(`[守门打回] 成功拿到工具调用 → 进研究环`);
      tc.round = bounceRound;
      return false; // 继续到研究环
    } else {
      // 打回失败或模型不调工具，放行原始内容
      trace.traceExit(`[守门打回] 放行原答案（未拿到工具调用）`);
      // BEV-342：兜底剥离悬空角标（防御性，理论应无编造）
      const cleanedContent = stripDanglingMarkers(content, tc.ledger);
      await emitDirectAnswer(tc, cleanedContent);
      return true; // 直接作答完毕
    }
  } else if (!gateSignals.wouldIntercept) {
    // 合法直答，无需打回
    const exitMsg = judgment
      ? `无工具调用 → 直接作答（检索判断：${judgment}）`
      : '无工具调用 → 直接作答（⚠ 模型未输出检索判断标记）';
    trace.traceExit(exitMsg);
    // BEV-342：兜底剥离悬空角标（防御性，理论应无编造）
    const cleanedContent = stripDanglingMarkers(content, tc.ledger);
    await emitDirectAnswer(tc, cleanedContent);
    return true; // 直接作答完毕
  }

  return false; // 本不该走到这，但为保险返回 false
}
