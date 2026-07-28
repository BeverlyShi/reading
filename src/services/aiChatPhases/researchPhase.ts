/**
 * researchPhase.ts — BEV-320 拆分 → BEV-322 S5-④ 重写：研究环双调用节奏
 *
 * 新机制：
 * ① 研究调用（search_books + read_section）—— 模型决策是否需检索
 * ② 登记调用（update_research_state）—— 模型提交证据与问题清单
 *
 * 循环直至软终止（全 Q supported/no_coverage）、弱终止（连续弱命中）、
 * 硬终止（轮数/token 上限）。
 *
 * 更新 context 的 ledger / sufficiency。
 */

import { chatComplete } from '../llm/llmClient';
import { rethrowIfAborted } from '../llm/types';
import { buildSystemPrompt, defineTools, RESEARCH_PROMPT_SUFFIX } from '../prompts/chat';
import {
  applyRegisterSubmission,
  deriveSufficiency,
  parseRegisterSubmission,
  defineRegisterTool,
} from '../aiChatLedger';
import type { ApplyResult } from '../aiChatLedger';
import { REGISTER_PROMPT } from '../aiChatRegisterToolDef';
import { renderLedgerForResearch, renderRegisterDigest } from '../aiChatLedgerRender';
import { executeToolCalls } from '../aiChatTools';
import { appendEvidence, appendConflicts } from '../aiChatLedgerStore';
import { conversationKeyFor } from '../conversationKey';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { LlmMessage } from '../llm/types';

const MAX_RESEARCH_ROUNDS = 5;          // BEV-322：研究轮上限（原 4）
const RESEARCH_TOKEN_BUDGET = 80_000;   // 研究链路 token 硬预算（标定中）

export async function runResearchPhase(tc: SendTurnContext): Promise<void> {
  for (;;) {
    // BEV-343：轮间中止检查
    if (tc.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const hasToolCalls = tc.round.finishReason === 'tool_calls' && !!tc.round.toolCalls?.length;
    if (!hasToolCalls) {
      // 模型判定信息充分，不再请求工具 → 收尾登记（最后一段思考可能包含终局对账）
      await registerRound(tc, '收尾', null);

      // BEV-324 S6-③ / BEV-326 S8：研究环退出闸门——检查未闭合子问题
      const openQuestions = tc.ledger.questions.filter(q => q.status === 'open' || q.status === 'partial');
      if (openQuestions.length > 0 && !tc.toolState.exitBounced) {
        // 未闭合且尚未打回过 → 打回重新研究
        const qList = openQuestions.map(q => `${q.id}. ${q.text} (${q.status}${q.missing ? '：' + q.missing : ''})`).join('\n');
        const openQIds = openQuestions.map(q => q.id);
        trace.traceExit(`[研究退出闸门] 清单未闭合 → 打回继续研究（${openQIds.join(',')}）`);
        // BEV-326 S8：退出闸门打回事件
        void trace.traceExitBounce(tc.turnType, openQIds);

        tc.cb.onToolCall(); // UI 显示「正在查阅」标签
        tc.convo.push({
          role: 'assistant',
          content: tc.round.content || null,
        });
        tc.convo.push({
          role: 'user',
          content: `子问题清单未闭合，不得结束研究。缺口清单：\n${qList}\n现在必须继续检索这些缺口；确认书中确实没有的，把该子问题标记为 no_coverage 后再结束。`,
        });
        tc.toolState.exitBounced = true;

        // 发起一次新的研究调用
        tc.researchRounds++;
        trace.traceRoundSep(tc.researchRounds);
        const researchMessages: LlmMessage[] = [
          { role: 'system', content: buildSystemPrompt(tc.ctx) + RESEARCH_PROMPT_SUFFIX },
          ...tc.convo,
          {
            role: 'user',
            content:
              renderLedgerForResearch(tc.ledger) +
              '\n（以上为当前研究状态。有子问题未闭合，继续检索这些缺口；确认书中无覆盖的标记为 no_coverage 再结束。）',
          },
        ];
        trace.traceContext(`研究轮·上下文（第 ${tc.researchRounds} 圈·退出打回）`, researchMessages);

        const allTools = defineTools(tc.ctx.title, tc.multiBook);
        const researchTools = allTools.filter(
          (t: any) => t.function?.name === 'search_books' || t.function?.name === 'read_section',
        );

        tc.round = await chatComplete('research', researchMessages, {
          tools: researchTools,
          toolChoice: 'auto',
          parallelToolCalls: true,
          thinking: true,
          maxTokens: 2000,
          timeoutMs: 120_000,
          apiKey: tc.apiKey,
          signal: tc.signal,  // BEV-343：中止信号透传
        });
        trace.traceModelDecision(tc.round);
        trace.traceUsage(`研究第 ${tc.researchRounds} 圈（退出打回）`, tc.round.usage);
        tc.usedTokens += tc.round.usage?.totalTokens ?? 0;
        continue; // 继续循环判定（可能有工具调用，或再次收尾）
      }

      tc.sufficiency = deriveSufficiency(tc.ledger, { hardExit: false, weakNoContent: false });
      trace.traceExit('模型判定研究充分 → 进作答环');
      trace.traceLedgerExit('模型判定充分', tc.researchRounds, tc.usedTokens, tc.ledger.evidence.length, tc.sufficiency.level);
      break;
    }

    // 硬终止判定（轮数、token 预算）
    if (tc.researchRounds >= MAX_RESEARCH_ROUNDS || tc.usedTokens >= RESEARCH_TOKEN_BUDGET) {
      const reason =
        tc.researchRounds >= MAX_RESEARCH_ROUNDS
          ? `轮数达上限 ${MAX_RESEARCH_ROUNDS}`
          : `token 预算达上限 ${RESEARCH_TOKEN_BUDGET}`;
      tc.sufficiency = deriveSufficiency(tc.ledger, { hardExit: true, weakNoContent: tc.weakExit });
      trace.traceExit(`硬终止：${reason} → 强制进作答环`);
      trace.traceLedgerExit(reason, tc.researchRounds, tc.usedTokens, tc.ledger.evidence.length, tc.sufficiency.level);
      break;
    }

    // 弱终止判定（连续弱命中）——BEV-329：book 弱 2 圈先给升级窗口（升级提示已随工具结果注入），
    // 只有 web 也试过且同样枯竭（连续弱 / 链路不可用）才认怂退出；模型不响应升级时由 5 圈硬终止兜底。
    if (tc.toolState.consecutiveWeakRounds >= 2) {
      const webTried = (tc.toolState.webSearchCalls ?? 0) > 0 || tc.toolState.webUnavailable === true;
      const webExhausted =
        (tc.toolState.consecutiveWeakWebRounds ?? 0) >= 2 || tc.toolState.webUnavailable === true;
      if (webTried && webExhausted) {
        tc.weakExit = true;
        tc.sufficiency = deriveSufficiency(tc.ledger, { hardExit: false, weakNoContent: true });
        const reason = tc.toolState.webUnavailable
          ? '连续 2 轮弱命中且联网不可用 → 认怂出口'
          : '书内与联网均连续弱命中 → 认怂出口（内外均无覆盖）';
        trace.traceExit(reason);
        trace.traceEscalation({
          trigger: tc.toolState.webUnavailable ? 'web_unavailable' : 'web_weak_exhausted',
          qIds: [...(tc.toolState.webAttemptedQIds ?? [])],
          round: tc.researchRounds,
        });
        trace.traceLedgerExit('内外均无覆盖', tc.researchRounds, tc.usedTokens, tc.ledger.evidence.length, tc.sufficiency.level);
        break;
      }
      // 未试 web（升级窗口）或 web 尚有强命中：不认怂，继续研究
    }

    // 软终止判定（全部 Q supported 或 no_coverage）
    const allQsResolved =
      tc.ledger.questions.length > 0 &&
      tc.ledger.questions.every(q => q.status === 'supported' || q.status === 'no_coverage');
    if (allQsResolved) {
      tc.sufficiency = deriveSufficiency(tc.ledger, { hardExit: false, weakNoContent: false });
      trace.traceExit(`全部子问题已解决 → 进作答环`);
      trace.traceLedgerExit('软终止（Q 已满）', tc.researchRounds, tc.usedTokens, tc.ledger.evidence.length, tc.sufficiency.level);
      break;
    }

    // 执行本轮工具调用
    tc.researchRounds++;
    trace.traceRoundSep(tc.researchRounds);
    tc.cb.onToolCall();
    const tRound = performance.now();
    const toolCalls = tc.round.toolCalls!;
    // BEV-324 S6-②：传递 ledger 供 read_section E 锚点精读
    // BEV-317 D2-②：传递 researchRounds 供 trace action
    const toolMsgs = await executeToolCalls(toolCalls, tc.ctx, tc.userMsg, tc.cb, tc.toolState, tc.ledger, tc.researchRounds);

    // 记录该轮 assistant 消息的 convo 位置（用于后续上下文裁剪）
    const assistantMsgIndex = tc.convo.length;
    tc.convo.push(
      {
        role: 'assistant',
        content: tc.round.content || null,
        tool_calls: toolCalls,
        ...(tc.round.reasoningContent ? { reasoning_content: tc.round.reasoningContent } : {}),
      },
      ...toolMsgs,
    );

    // ② 登记调用（仅对检索工具发起；summarize_to_canvas 无可登记证据）
    // BEV-329：web_search/read_webpage 同为检索工具——web 轮也走登记调用，W 证据才有登记机会
    const isSearchCall = toolCalls.some((c) =>
      ['search_books', 'read_section', 'web_search', 'read_webpage'].includes(c.function?.name ?? ''),
    );
    if (isSearchCall) {
      const toolResultsText = toolMsgs
        .map(m => (typeof m.content === 'string' ? m.content : ''))
        .filter(Boolean)
        .join('\n\n---\n\n');
      const reg = await registerRound(tc, `第 ${tc.researchRounds} 圈`, toolResultsText);

      // BEV-324 S6-①：登记成功后追加持久化本轮新证据与冲突关系
      // BEV-368：账本 session 边界随会话键统一（book: 单书 / project: 项目研究会话）
      if (reg) {
        const conversationKey = conversationKeyFor(tc.ctx);
        if (tc.persistLedger && reg.accepted.length > 0) {
          await appendEvidence(conversationKey, reg.accepted);
        }
        if (tc.persistLedger && tc.ledger.conflicts.length > 0) {
          await appendConflicts(conversationKey, tc.ledger.conflicts);
        }
      }

      // 上下文裁剪：登记成功（有新证据或复用）→ 本轮工具消息 content 替换为账本摘要，
      // 原始检索结果不再进后续轮上下文；登记失败保留原文（模型下轮还能看到）
      if (reg && (reg.accepted.length > 0 || reg.duplicates.length > 0)) {
        const digest = renderRegisterDigest(reg.accepted, reg.duplicates, tc.ledger);
        for (let i = assistantMsgIndex + 1; i < tc.convo.length; i++) {
          if (tc.convo[i].role === 'tool') {
            tc.convo[i].content = digest;
          }
        }
      }
    }

    // 下一轮研究决策：toolChoice auto, thinking true（S5-④ 要求）
    const researchMessages: LlmMessage[] = [
      { role: 'system', content: buildSystemPrompt(tc.ctx) + RESEARCH_PROMPT_SUFFIX },
      ...tc.convo,
      {
        role: 'user',
        content:
          renderLedgerForResearch(tc.ledger) +
          '\n（以上为当前研究状态。按 Thought 三问继续：还缺什么？下一步查什么？若全部子问题已支撑或书中无覆盖，直接说明结论、不要再调用工具。）',
      },
    ];
    trace.traceContext(`研究轮·上下文（第 ${tc.researchRounds} 圈）`, researchMessages);

    // 构建研究工具列表（仅保留检索工具）
    const allTools = defineTools(tc.ctx.title, tc.multiBook);
    // BEV-329：研究轮放出 web 工具，升级链才可能发生（纪律靠 prompt + 升级提示约束）
    const researchTools = allTools.filter((t: any) =>
      ['search_books', 'read_section', 'web_search', 'read_webpage'].includes(t.function?.name),
    );

    tc.round = await chatComplete('research', researchMessages, {
      tools: researchTools,
      toolChoice: 'auto',
      parallelToolCalls: true,
      thinking: true,  // BEV-322 S5-④：打开 thinking
      maxTokens: 2000,
      // ⚠️ thinking:true 时不传 temperature（DeepSeek 限制）
      timeoutMs: 120_000,
      apiKey: tc.apiKey,
      signal: tc.signal,  // BEV-343：中止信号透传
    });
    trace.traceModelDecision(tc.round);
    trace.traceUsage(`研究第 ${tc.researchRounds} 圈`, tc.round.usage);
    tc.usedTokens += tc.round.usage?.totalTokens ?? 0;
    trace.traceTiming(`研究第 ${tc.researchRounds} 圈`, performance.now() - tRound);
  }

  // 出口：调用回调、记录充分性
  tc.cb.onLedger?.(tc.ledger.evidence);
}

/**
 * ② 登记调用 —— 每个研究轮后由编排代码必然发起的独立 LLM 调用。
 * S2 spike（BEV-319）定案：判断归模型、结构归代码——哪些片段值得登记、支撑哪个
 * 子问题由模型判断（named toolChoice 强制只挂 update_research_state、关 thinking、
 * 便宜模型 'chat'→flash）；E 编号分配、逐字校验、去重、状态一致性由
 * applyRegisterSubmission 代码接管。拖延登记被机制消灭（调用由代码必然发起）。
 *
 * 容错：调用失败 / 无提交 / 解析失败均不阻断研究环，返回 null（工具消息保留原文）。
 */
async function registerRound(
  tc: SendTurnContext,
  label: string,
  toolResultsText: string | null,
): Promise<ApplyResult | null> {
  try {
    const registerMessages: LlmMessage[] = [
      { role: 'system', content: REGISTER_PROMPT + '\n\n' + renderLedgerForResearch(tc.ledger) },
      {
        role: 'user',
        content:
          `用户问题：${tc.userMsg}\n\n本轮研究模型的思考：\n${tc.round.content?.trim() || '（无正文）'}` +
          (toolResultsText ? `\n\n本轮工具返回原文：\n${toolResultsText}` : ''),
      },
    ];
    trace.traceContext(`登记·${label}·上下文`, registerMessages);
    const regRound = await chatComplete('chat', registerMessages, {
      tools: [defineRegisterTool()],
      toolChoice: { type: 'function', function: { name: 'update_research_state' } },
      thinking: false, // thinking 与强制 toolChoice 互斥（S2 spike 实锤）
      maxTokens: 2000,
      temperature: 0.2,
      timeoutMs: 60_000,
      apiKey: tc.apiKey,
      signal: tc.signal,  // BEV-343：中止信号透传
    });
    trace.traceUsage(`登记·${label}`, regRound.usage);
    tc.usedTokens += regRound.usage?.totalTokens ?? 0;

    const args = regRound.toolCalls?.[0]?.function?.arguments;
    const submission = args ? parseRegisterSubmission(args) : null;
    if (!submission) {
      trace.traceExit(`[登记] ${label}：模型未提交可解析的状态，本轮无登记`);
      return null;
    }
    const result = applyRegisterSubmission(tc.ledger, submission, tc.toolState.sources, tc.toolState.webCache, tc.toolState.webAttemptedQIds, tc.toolState.webUnavailable);
    trace.traceRegister(tc.researchRounds, result.accepted.length, result.duplicates.length, result.rejected.length, result.demoted, tc.ledger.questions);
    return result;
  } catch (err) {
    // BEV-343：中止异常必须穿透，不能被容错吞掉
    rethrowIfAborted(err, tc.signal);
    // 登记失败不阻断主研究环（容错哲学：降级继续）
    trace.traceExit(`[登记] ${label} 调用异常：${err instanceof Error ? err.message : '未知错误'}，继续研究`);
    return null;
  }
}
