/**
 * evidencePhase.ts — BEV-320 拆分：阶段⑥证据摘录
 *
 * BEV-313 D3：研究路径专属、非流式的证据摘录步。
 * 需要候选段落时，发起摘录 chatComplete 并逐字校验。
 * 更新 context.toolState.evidenceQuotes。
 */

import { chatComplete } from '../llm/llmClient';
import { EVIDENCE_EXTRACT_PROMPT } from '../prompts/chat';
import { parseEvidenceExtracts } from '../answerGate';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { LlmMessage } from '../llm/types';

export async function runEvidencePhase(tc: SendTurnContext): Promise<void> {
  // 仅在研究轮数 > 0 且有候选段落时执行
  if (tc.researchRounds > 0 && tc.toolState.withCitation && tc.toolState.sources.length > 0) {
    try {
      tc.cb.onToolCall?.(); // 若有回调，触发「正在核查」标签（onVerifying）
      // 不改 onToolCall，而是加新回调让前端显示不同标签，这里先用 onToolCall 兼容
      const tExtract = performance.now();

      // 构造摘录文本：用户原问题 + 本轮全部检索段落
      const sourcesText = tc.toolState.sources
        .map(s => `[段落 ${s.index}]\n${s.text}`)
        .join('\n\n');
      const extractionUserMsg = `用户问题：${tc.userMsg}\n\n本轮检索到的原文段落：\n${sourcesText}`;

      const extractMessages: LlmMessage[] = [
        { role: 'system', content: EVIDENCE_EXTRACT_PROMPT },
        { role: 'user', content: extractionUserMsg },
      ];
      trace.traceContext('证据摘录轮·上下文', extractMessages);

      const extractionResult = await chatComplete('chat', extractMessages, {
        thinking: false,
        temperature: 0.2,
        maxTokens: 800,
        timeoutMs: 30_000,
        apiKey: tc.apiKey,
      });
      trace.traceModelDecision(extractionResult);
      trace.traceUsage('证据摘录轮', extractionResult.usage);
      // BEV-322：累计 token 用量
      tc.usedTokens += extractionResult.usage?.totalTokens ?? 0;

      // 解析摘录结果并逐字校验
      const evidenceQuotes = parseEvidenceExtracts(
        extractionResult.content,
        tc.toolState.sources.map(s => ({ index: s.index, text: s.text })),
      );
      tc.toolState.evidenceQuotes = evidenceQuotes;

      if (evidenceQuotes.length === 0) {
        trace.traceExit(`证据摘录为空（已检索路径）`);
      } else {
        trace.traceExit(`证据摘录完成：${evidenceQuotes.length} 条通过逐字校验`);
      }
      trace.traceTiming('证据摘录轮', performance.now() - tExtract);
    } catch (extractErr) {
      // 摘录失败不阻断作答
      trace.traceExit(`证据摘录调用失败 → 继续作答（${extractErr instanceof Error ? extractErr.message : '未知错误'}）`);
    }
  }
}
