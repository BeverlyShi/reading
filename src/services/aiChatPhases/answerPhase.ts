/**
 * answerPhase.ts — BEV-320 拆分：阶段⑥作答环（BEV-322 S5-⑤ 账本契约）
 *
 * 真流式、toolChoice none、注入证据账本。
 * 流完三件套清理（伪引号删壳、空壳、截断泄漏）。
 * 返回最终内容并触发 onDone。
 *
 * BEV-322 S5-⑤ 新契约：
 * - 证据来源：tc.ledger.evidence（账本条目）而非摘录
 * - 引用格式：[E 编号] 而非 [段落 N]
 * - 口径联动：充分性 partial 时列出 gaps；none 或认怂时禁用引用格式
 */

import { chatStream } from '../llm/llmClient';
import { buildSystemPrompt, defineTools, E_CITATION_PROMPT_SUFFIX, CITATION_PROMPT_SUFFIX_NO_SOURCES, CONCEDE_PROMPT_SUFFIX } from '../prompts/chat';
import { renderLedgerForAnswer } from '../aiChatLedgerRender';
import { detectGateSignals, stripUnverifiedQuotes, stripEmptySourceShells, stripTruncationLeak } from '../answerGate';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { LlmMessage } from '../llm/types';

export async function runAnswerPhase(tc: SendTurnContext): Promise<void> {
  // BEV-322 S5-⑤ 新契约：构建作答环的 system prompt 块
  // 分支 1：有证据（检索路径）→ E 引用格式 + 账本完整块
  // 分支 2：无证据 + 弱认怂 → 禁用引用 + 认怂指令
  // 分支 3：无证据 + 正常 → 禁用引用格式

  // BEV-322 S5-⑤ 新契约：三分支 system prompt 组装
  const hasEvidence = tc.toolState.withCitation && tc.ledger.evidence.length > 0;

  // 分支 1：有证据 → E 引用格式 + 账本块
  const citationBlock = hasEvidence
    ? E_CITATION_PROMPT_SUFFIX
    : CITATION_PROMPT_SUFFIX_NO_SOURCES;

  const ledgerBlock = hasEvidence
    ? `\n\n${renderLedgerForAnswer(tc.ledger, tc.sufficiency ?? { level: 'partial', gaps: [] })}`
    : '';

  // 分支 2/3：无证据 + (weakExit OR sufficiency.level==='none') → 追加认怂指令
  const concedeBlock = !hasEvidence && (tc.weakExit || tc.sufficiency?.level === 'none')
    ? CONCEDE_PROMPT_SUFFIX
    : '';

  const answerMessages: LlmMessage[] = [
    {
      role: 'system',
      content: buildSystemPrompt(tc.ctx) + citationBlock + ledgerBlock + concedeBlock,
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

  // BEV-322 S5-⑤ 改造：流完轻量清理（作答环出口、含有检索路径时用 whitelist）
  let cleanedContent = finalContent;
  const cleanupEvents: string[] = [];

  // 构造 whitelist：账本证据的 quote + 检索段落的文本 + 用户提问原文
  // （账本 quote 是新的合法逐字来源，替代旧的 evidenceQuotes）
  const whitelist: string[] = [tc.userMsg];
  if (tc.ledger.evidence && tc.ledger.evidence.length > 0) {
    whitelist.push(...tc.ledger.evidence.map(e => e.quote));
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

  // BEV-324 S6-③：守门观察（纯 trace，不拦截）— 作用在【剥离后】的内容上
  const ledgerEIds = new Set(tc.ledger.evidence.map(e => e.id));
  const gateSignals = detectGateSignals(cleanedContent, ledgerEIds, false, tc.toolState.didSearch);
  trace.traceGate(gateSignals, 'answer');
  if (gateSignals.wouldIntercept) {
    trace.traceExit(`[守门观察] 检测到拦截条件：无有效背书 / 编造编号 / 裸答风险`);
  }

  trace.traceTiming('总耗时', performance.now() - tc.t0);
  tc.cb.onDone(cleanedContent);
}
