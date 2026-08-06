/**
 * research/loopTurn.ts — 单轮模型调用：归一 + 一次修复重试（BEV-372）
 *
 * 职责边界同 probe/probeService.ts 的 attempt/repairMessage 手法：只做
 * 「messages → 调模型 → 归一 → 校验」，失败一次修复重试，再失败上抛 ProtocolValidationError，
 * 由 loopDriver 收敛为 blocked（reasonCode='invalid_researcher_output'）。
 *
 * 归一容忍度（BEV-372 §4 决策）：
 *  - 零工具调用 / submit_answer 参数非法 → 视为协议违规，触发本文件内的修复重试；
 *  - 已知工具名但 JSON 参数解析失败 → 保留参数错误标记，交给下游（landTurn/toolGate）以
 *    invalid_arguments 结构化拒绝，不在这里打回整轮；
 *  - 未注册的工具名 → 原样放行给 loopDriver，由它写成 unknown_tool 结构化拒绝，
 *    这里不拦——「未知工具」不是「输出格式错」，不该消耗修复重试次数。
 */

import { parseJsonLoose } from '../../jsonParse';
import { rethrowIfAborted, type ChatOptions, type LlmMessage, type LlmToolCall } from '../../llm/types';
import { ProtocolValidationError, assertResearcherAssistantTurn, assertSubmitAnswerArgs, type ResearcherAssistantTurn } from '../protocol';
import type { ResearcherCallService } from '../services';

const PROTOCOL = 'ResearcherTurn';

function parseArguments(raw: string): { input: Record<string, unknown>; argumentError?: 'invalid_json' } {
  try {
    const parsed = parseJsonLoose<Record<string, unknown>>(raw);
    return typeof parsed === 'object' && parsed !== null
      ? { input: parsed }
      : { input: {}, argumentError: 'invalid_json' };
  } catch {
    return { input: {}, argumentError: 'invalid_json' };
  }
}

function normalize(toolCalls: LlmToolCall[]): ResearcherAssistantTurn['toolCalls'] {
  return toolCalls.map(call => {
    const parsed = parseArguments(call.function.arguments);
    return {
      toolUseId: call.id,
      tool: call.function.name,
      input: parsed.input,
      ...(parsed.argumentError ? { argumentError: parsed.argumentError } : {}),
    };
  });
}

/**
 * submit_answer 参数的唯一归一化折叠（BEV-368 事故 B）：coverage 大小写/首尾空白不一致
 * （如 'Complete '）本应是合法值却因严格相等被判非法，模型据此重试仍可能不改，白烧一轮。
 * 只做这一种折叠，不做中文/同义词映射——那超出"归一容忍度"的边界（见文件头注释）。
 */
function normalizeSubmitAnswerInput(input: Record<string, unknown>): Record<string, unknown> {
  if (typeof input.coverage !== 'string') return input;
  return { ...input, coverage: input.coverage.trim().toLowerCase() };
}

function normalizeResearcherTurn(result: { content: string; toolCalls?: LlmToolCall[] }): ResearcherAssistantTurn {
  const rawToolCalls = result.toolCalls ?? [];
  if (rawToolCalls.length === 0) {
    throw new ProtocolValidationError(PROTOCOL, '本轮未调用任何工具，至少需要调用一个工具');
  }
  const toolCalls = normalize(rawToolCalls).map(call =>
    call.tool === 'submit_answer' ? { ...call, input: normalizeSubmitAnswerInput(call.input) } : call);
  for (const call of toolCalls) {
    if (call.tool === 'submit_answer') assertSubmitAnswerArgs(call.input);
  }
  const turn: ResearcherAssistantTurn = {
    ...(result.content ? { text: result.content } : {}),
    toolCalls,
  };
  assertResearcherAssistantTurn(turn);
  return turn;
}

/**
 * BEV-368 事故 B：coverage 校验失败的回喂文案原先只复述错误 message，没有说明合法取值，
 * 模型重试时无从得知该改成什么，第二次大概率仍败。SubmitAnswerArgs 相关违规额外补一段
 * 明确格式说明；通用违规（工具名/参数解析等）仍用原有措辞。
 */
function isSubmitAnswerRelated(error: unknown): boolean {
  return error instanceof ProtocolValidationError && error.protocol === 'SubmitAnswerArgs';
}

function repairMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  const guidance = isSubmitAnswerRelated(error)
    ? '（submit_answer 参数格式：coverage 只能取 \'complete\' 或 \'partial\'；'
      + 'coverage=\'partial\' 时 limitations 必须是非空的字符串数组。）'
    : '';
  return {
    role: 'user',
    content: `上一次输出违反研究环协议：${detail}。${guidance}请重新给出这一轮的工具调用。`,
  };
}

/**
 * 单轮模型调用 + 一次修复重试。messages 由调用方（loopDriver 的幂等 operation execute 内）
 * 组装好传入；本函数不修改 messages 数组本身（修复重试用局部副本追加，不污染调用方持有的引用）。
 */
export async function callResearcherTurn(
  call: ResearcherCallService,
  messages: LlmMessage[],
  tools: object[],
  toolChoice: ChatOptions['toolChoice'] | undefined,
  signal: AbortSignal,
  researchSessionId?: string,
  /** 延迟优化第三轮：forced 轮由 loopDriver 传入更小的值（见 research/researcherCall.ts FORCED_CLOSURE_MAX_TOKENS），修复重试沿用同一个值。 */
  maxTokens?: number,
): Promise<ResearcherAssistantTurn> {
  const attempt = async (msgs: LlmMessage[]): Promise<ResearcherAssistantTurn> => {
    const result = await call.call({ messages: msgs, tools, toolChoice, signal, researchSessionId, maxTokens });
    return normalizeResearcherTurn(result);
  };

  try {
    return await attempt(messages);
  } catch (error) {
    rethrowIfAborted(error, signal);
    console.warn('[agentV2] 研究环工具调用违规，触发一次修复重试:', error);
    const repaired = [...messages, repairMessage(error)];
    try {
      return await attempt(repaired);
    } catch (retryError) {
      rethrowIfAborted(retryError, signal);
      if (retryError instanceof ProtocolValidationError) throw retryError;
      throw new ProtocolValidationError(
        PROTOCOL,
        retryError instanceof Error ? retryError.message : String(retryError),
      );
    }
  }
}
