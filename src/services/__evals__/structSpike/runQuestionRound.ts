/**
 * runQuestionRound.ts — 单题单通道循环的执行逻辑（从 runStructSpike 拆出）
 *
 * 职责：给定一道题和通道，完成 ≤5 轮多轮研究，返回各轮的记录与统计。
 */

import { chatComplete } from '../../llm/llmClient';
import { executeToolCalls, newToolRunState, type ToolRunState } from '../../aiChatTools';
import { buildSystemPrompt } from '../../prompts/chat';
import type { BookContext } from '../../aiChatService';
import type { LlmMessage, LlmToolCall } from '../../llm/types';
import {
  SPIKE_PROMPT_TEXT,
  SPIKE_PROMPT_TOOL,
  type QuestionShape,
} from './structSpikeProtocol';
import { parseState, failedRoundMetrics, type RoundRecord } from './spikeUtils';
import { checkRound } from './structSpikeMetrics';
import { handleRound, buildToolDefs } from './roundHandlers';

const MAX_ROUNDS = 5;

/**
 * 单题单通道循环（≤5 轮）。
 */
export async function runSingleQuestion(
  channel: 'text' | 'tool',
  questionId: string,
  questionText: string,
  questionShape: QuestionShape,
  ctx: BookContext,
  thinkingOff?: boolean,
): Promise<{
  rounds: number;
  endReason: 'done' | 'abort' | 'max_rounds';
  successRate: number;
  records: RoundRecord[];
  toolChoiceUsed?: 'required' | 'auto';
  error?: string;
  requiredFallbackError?: string;
  stateRounds: number;
  searchRounds: number;
  invalidRounds: number;
  finalStateDone: boolean;
}> {
  const records: RoundRecord[] = [];
  const convo: LlmMessage[] = [];
  const toolState = newToolRunState();
  let seenIds = new Set<string>();
  let maxSeenIdNum = 0;
  let successCount = 0;
  let consecutiveParseFailures = 0;
  let actualToolChoice: 'required' | 'auto' = 'auto';
  let error: string | undefined;
  let requiredFallbackError: string | undefined;
  let stateRounds = 0;
  let searchRounds = 0;
  let invalidRounds = 0;
  let finalStateDone = false;

  const baseSystemPrompt = buildSystemPrompt(ctx);
  const systemSuffix = channel === 'text' ? SPIKE_PROMPT_TEXT : SPIKE_PROMPT_TOOL;
  const systemPrompt = baseSystemPrompt + '\n' + systemSuffix;

  let endReason: 'done' | 'abort' | 'max_rounds' = 'max_rounds';

  for (let roundNum = 1; roundNum <= MAX_ROUNDS; roundNum++) {
    // 第一轮：用户消息是题目；后续轮：继续研究
    if (roundNum === 1) {
      convo.push({ role: 'user', content: questionText });
    }

    // 组织消息
    const messages: LlmMessage[] = [
      { role: 'system', content: systemPrompt },
      ...convo,
    ];

    // 调用 LLM（通道 B 先用 required，失败则回退 auto）
    const t0 = performance.now();
    let result;
    let callError: Error | null = null;
    const initialToolChoice = channel === 'tool' ? 'required' : 'auto';
    const toolDefs = buildToolDefs(channel, ctx.title);

    try {
      result = await chatComplete('research', messages, {
        tools: toolDefs,
        toolChoice: initialToolChoice,
        parallelToolCalls: true,
        temperature: 0.3,
        maxTokens: 4000,
        ...(thinkingOff ? { thinking: false } : {}),
      });
      actualToolChoice = initialToolChoice;
    } catch (e) {
      callError = e instanceof Error ? e : new Error(String(e));
      const errMsg = callError.message;

      // 通道 B 的 toolChoice:required 失败时回退 auto（照 BEV-313 模式）
      if (channel === 'tool' && initialToolChoice === 'required' &&
          (errMsg.toLowerCase().includes('tool_choice') || errMsg.toLowerCase().includes('tool choice') ||
           errMsg.includes('400') || errMsg.includes('422'))) {
        console.error('[structSpike] chatComplete 通道B required 失败，回退 auto:', errMsg.slice(0, 300));
        if (!requiredFallbackError) requiredFallbackError = errMsg.slice(0, 300);
        try {
          result = await chatComplete('research', messages, {
            tools: toolDefs,
            toolChoice: 'auto',
            parallelToolCalls: true,
            temperature: 0.3,
            maxTokens: 4000,
            ...(thinkingOff ? { thinking: false } : {}),
          });
          actualToolChoice = 'auto';
          callError = null;
        } catch (fallbackErr) {
          callError = fallbackErr instanceof Error ? fallbackErr : new Error(String(fallbackErr));
          console.error('[structSpike] chatComplete 回退 auto 仍失败:', callError.message.slice(0, 300));
          error = `[${roundNum}轮] ${callError.message.slice(0, 300)}`;
          endReason = 'abort';
          break;
        }
      } else {
        // 非通道 B 的 required 失败，或其他错误
        console.error('[structSpike] chatComplete 失败:', errMsg.slice(0, 300));
        error = `[${roundNum}轮] ${errMsg.slice(0, 300)}`;
        endReason = 'abort';
        break;
      }
    }

    const timeMs = performance.now() - t0;

    // 解析状态与轮次分型
    const [state, stateJson] = parseState(channel, result.content, result.toolCalls);
    const hasSearch = result.toolCalls?.some(tc => tc.function?.name === 'search_book_content');
    let roundType: 'state' | 'search' | 'invalid';

    if (state) {
      // state 轮：有完整状态 JSON
      roundType = 'state';
      stateRounds++;
      consecutiveParseFailures = 0;
      successCount++;
      finalStateDone = state.done;
    } else if (hasSearch) {
      // search 轮：无状态但有 search 调用（合法检索轮）
      roundType = 'search';
      searchRounds++;
      consecutiveParseFailures = 0;
    } else {
      // invalid 轮：既无状态也无 search
      roundType = 'invalid';
      invalidRounds++;
      consecutiveParseFailures++;
    }

    // 记录本轮
    if (roundType === 'state') {
      // state 轮：计算指标
      const metrics = checkRound(state!, toolState.sources.map(s => s.text), seenIds, maxSeenIdNum);
      records.push({
        kind: 'round',
        channel,
        questionId,
        shape: questionShape,
        round: roundNum,
        metrics,
        stateJson,
        usage: result.usage,
        timeMs,
        roundType: 'state',
      });
    } else if (roundType === 'search') {
      // search 轮：metrics 用失败占位但标记为 search（不计 parseOk 率）
      records.push({
        kind: 'round',
        channel,
        questionId,
        shape: questionShape,
        round: roundNum,
        metrics: failedRoundMetrics(),
        stateJson,
        usage: result.usage,
        timeMs,
        roundType: 'search',
      });
    } else {
      // invalid 轮：metrics 用失败占位
      records.push({
        kind: 'round',
        channel,
        questionId,
        shape: questionShape,
        round: roundNum,
        metrics: failedRoundMetrics(),
        stateJson,
        usage: result.usage,
        timeMs,
        roundType: 'invalid',
      });
    }

    // 处理本轮对话（连败计数已在上方轮次分型处维护，勿被覆盖）
    const { endReason: roundEndReason, maxSeenIdNum: newMaxId } =
      await handleRound(roundType, state, result, convo, ctx, questionText, toolState, seenIds);

    if (newMaxId > maxSeenIdNum) maxSeenIdNum = newMaxId;

    if (roundEndReason === 'done') {
      endReason = 'done';
      break;
    } else if (roundEndReason === 'abort') {
      endReason = 'abort';
      break;
    }

    // 连续 3 次失败中止（invalid 轮每次计数）
    if (consecutiveParseFailures >= 3) {
      endReason = 'abort';
      break;
    }
  }

  // successRate 语义改为：parseOk state 轮数 / (state + invalid 轮数)
  const stateInvalidTotal = stateRounds + invalidRounds;
  const parseOkCount = records.filter(r => r.roundType === 'state' && r.metrics.parseOk).length;
  const successRate = stateInvalidTotal > 0 ? parseOkCount / stateInvalidTotal : 0;

  return {
    rounds: records.length,
    endReason,
    successRate,
    records,
    toolChoiceUsed: actualToolChoice,
    error,
    requiredFallbackError,
    stateRounds,
    searchRounds,
    invalidRounds,
    finalStateDone,
  };
}


/**
 * 执行工具调用并生成完整的 tool 角色回灌消息。
 * 确保每一个 tool_call 都有对应的 tool 角色消息（OpenAI 协议要求）。
 */
export async function executeSearch(
  toolCalls: LlmToolCall[] | undefined,
  ctx: BookContext,
  userMsg: string,
  toolState: ToolRunState,
): Promise<LlmMessage[]> {
  if (!toolCalls?.length) return [];

  const toolMessages: LlmMessage[] = [];

  // 处理 search_book_content 调用
  const searchCalls = toolCalls.filter(tc => tc.function?.name === 'search_book_content');
  if (searchCalls.length > 0) {
    const fakeCallbacks = {
      onSummarize: undefined,
    };

    const searchMessages = await executeToolCalls(
      searchCalls,
      ctx,
      userMsg,
      fakeCallbacks as any,
      toolState,
    );
    toolMessages.push(...searchMessages);
  }

  // 处理其他工具调用（确保每个都有确认消息）
  for (const tc of toolCalls) {
    if (tc.function?.name === 'search_book_content') {
      // 已由 executeToolCalls 处理
      continue;
    } else if (tc.function?.name === 'update_research_state') {
      // update_research_state 确认
      toolMessages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: '状态已登记',
      });
    } else {
      // 未知工具
      toolMessages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: '该工具不存在',
      });
    }
  }

  return toolMessages;
}
