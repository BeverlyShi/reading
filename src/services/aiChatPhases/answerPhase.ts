/**
 * answerPhase.ts — BEV-320 拆分：阶段⑦作答环
 *
 * 真流式、toolChoice none、注入研究笔记。
 * 流完三件套清理（伪引号删壳、空壳、截断泄漏）。
 * 返回最终内容并触发 onDone。
 */

import { chatStream } from '../llm/llmClient';
import { buildSystemPrompt, defineTools, CITATION_PROMPT_SUFFIX, CITATION_PROMPT_SUFFIX_NO_SOURCES, CONCEDE_PROMPT_SUFFIX } from '../prompts/chat';
import { detectGateSignals, stripUnverifiedQuotes, stripEmptySourceShells, stripTruncationLeak } from '../answerGate';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { LlmMessage } from '../llm/types';

export async function runAnswerPhase(tc: SendTurnContext): Promise<void> {
  // 组装作答环的 system prompt 块
  const notesBlock = tc.researchNotes
    ? `\n\n【你在研究阶段记下的要点，据此作答，不要推翻重来】\n${tc.researchNotes}`
    : '';
  // BEV-313 D2：连续弱命中时追加认怂模板指令
  const concedeBlock = tc.weakExit ? CONCEDE_PROMPT_SUFFIX : '';
  // BEV-313 D3：摘录块追加到 system prompt（作答环使用证据白名单）
  const evidenceBlock = tc.toolState.evidenceQuotes && tc.toolState.evidenceQuotes.length > 0
    ? `\n\n【证据摘录（逐字，引用时从中选取）】\n${tc.toolState.evidenceQuotes.map(eq => `[段落 ${eq.index}]｜${eq.quote}`).join('\n')}`
    : '';

  const answerMessages: LlmMessage[] = [
    {
      role: 'system',
      content: buildSystemPrompt(tc.ctx) + (tc.toolState.withCitation ? CITATION_PROMPT_SUFFIX : CITATION_PROMPT_SUFFIX_NO_SOURCES) + concedeBlock + evidenceBlock + notesBlock,
    },
    ...tc.convo,
  ];
  trace.traceContext('作答轮·上下文', answerMessages);

  const answer = await chatStream('chat', answerMessages, {
    onDelta: token => tc.cb.onToken(token),
  }, {
    maxTokens: 2000,
    temperature: 0.2, // BEV-313 件⑤：作答轮降温以降噪
    thinking: false,
    tools: defineTools(tc.ctx.title, tc.multiBook),
    toolChoice: 'none',
    apiKey: tc.apiKey,
  });

  trace.traceModelDecision(answer);
  trace.traceUsage('作答轮', answer.usage);
  // BEV-322：累计 token 用量
  tc.usedTokens += answer.usage?.totalTokens ?? 0;

  let finalContent = answer.content;
  if (!finalContent.trim()) {
    throw new Error('模型本次输出异常（已拦截乱码），请重试。');
  }

  // BEV-313 件③ 防御性剥离：作答环若也漏出检索判断标记，静默删除
  const judgmentRegex = /^\s*〔检索判断[:：][^〕]*〕\s*/;
  finalContent = finalContent.replace(judgmentRegex, '');

  // BEV-313 D4：流完轻量清理（作答环出口、含有检索路径时用 whitelist）
  let cleanedContent = finalContent;
  const cleanupEvents: string[] = [];

  // 构造 whitelist：证据摘录的 quote + 检索段落的文本 + 用户提问原文
  const whitelist: string[] = [tc.userMsg];
  if (tc.toolState.evidenceQuotes && tc.toolState.evidenceQuotes.length > 0) {
    whitelist.push(...tc.toolState.evidenceQuotes.map(eq => eq.quote));
  }
  if (tc.toolState.sources && tc.toolState.sources.length > 0) {
    whitelist.push(...tc.toolState.sources.map(s => s.text));
  }

  const q1 = stripUnverifiedQuotes(cleanedContent, whitelist);
  if (q1.removedCount > 0) {
    cleanedContent = q1.cleaned;
    cleanupEvents.push(`伪引号删壳 ${q1.removedCount} 处`);
  }

  const q2 = stripEmptySourceShells(cleanedContent);
  if (q2.removedCount > 0) {
    cleanedContent = q2.cleaned;
    cleanupEvents.push(`空壳 ${q2.removedCount} 处`);
  }

  const q3 = stripTruncationLeak(cleanedContent);
  if (q3.removedCount > 0) {
    cleanedContent = q3.cleaned;
    cleanupEvents.push(`截断泄漏 ${q3.removedCount} 处`);
  }

  if (cleanupEvents.length > 0) {
    trace.traceExit(`[流完清理] ${cleanupEvents.join(' / ')}`);
  }

  trace.traceFinalOutput(cleanedContent);

  // BEV-313 D2：守门观察（纯 trace，不拦截）— 作用在【剥离后】的内容上
  const gateSignals = detectGateSignals(cleanedContent, tc.toolState.didSearch, tc.researchRounds);
  trace.traceGate(gateSignals, 'answer');
  if (gateSignals.wouldIntercept) {
    trace.traceExit(`[守门观察] 检测到「声称书背书但无引用且未检索」的编造风险`);
  }

  trace.traceTiming('总耗时', performance.now() - tc.t0);
  tc.cb.onDone(cleanedContent);
}
