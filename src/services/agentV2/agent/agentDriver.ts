/**
 * agent/agentDriver.ts — 生产版 agent 循环驱动（硬切阶段 3，方案 §2.2/§2.7）
 *
 * 与旧 workflow 形态相反：控制流在模型手里——同一段 messages 持续累积
 * system/user/assistant(tool_calls)/tool，assistant 回复不含 tool_calls 即终局，那段文本
 * 就是最终答案。驱动器不判断证据够不够、不规划下一步，只负责：推进轮次、问护栏、串行执行
 * 工具、回填消息、发事件、出口软校验。
 *
 * 以 Agent Lab 的早期循环实现为蓝本重写（那份平行实现已随 Lab 改造成观测壳而删除），
 * 生产版相对蓝本的四点差异：
 *  1. 每轮走流式（终局轮无法预知，见 §2.7），文本增量经缓冲探测后才当答案外流；
 *  2. 预算分两个池子（检索 / 读页）并计 token 硬顶，护栏逻辑外置到 guards.ts；
 *  3. 出口校验换成 exitCheck 的逐字软校验（Lab 只解析别名合法性）；
 *  4. 模型调用彻底失败不产残渣摘要，返回 error 形状 + 已登记证据，由调用方决定怎么呈现。
 *
 * IO 全部经 AgentDriverDeps 注入，本模块零副作用、可独立单测；trace sink 的适配在接线层，
 * 驱动器只发结构化事件。
 */

import { v2CitationMarkerRegExp } from '../../aiChatHistory';
import { chatStream } from '../../llm/llmClient';
import type { LlmTaskName } from '../../llm/models';
import { isAbortError, type ChatResult, type LlmMessage, type LlmToolCall, type LlmUsage } from '../../llm/types';
import { formatCurrentDateLine } from '../currentDate';
import { SECTION_PRIORITY } from '../context/contextBudget';
import { buildManifest, makeSection, renderSections } from '../context/contextManifest';
import type { ContextManifest, ContextSection } from '../protocol/contextCompiler';
import { buildAgentSystemPrompt } from './agentSystemPrompt';
import { createAnswerStreamBuffer } from './answerStreamBuffer';
import type { FrozenTaskPacket } from './contextAssembly';
import { checkAnswerCitations, type ExitCheckResult } from './exitCheck';
import { createAgentGuards, type AgentGuardEvent } from './guards';
import { DEFAULT_AGENT_LIMITS, type AgentLimits } from './limits';
import { buildAgentTools } from './tools';
import type { AgentEvidence, ToolExecOutcome } from './types';

export type AgentModelDecision =
  | { kind: 'tool_calls'; calls: { name: string; args: string }[] }
  | { kind: 'final_answer' };

export type AgentRunEvent =
  | { type: 'round_started'; round: number; toolChoice: 'auto' | 'none' }
  | {
      type: 'model_call';
      round: number;
      durationMs: number;
      usage?: LlmUsage;
      reasoningContent?: string;
      decision: AgentModelDecision;
      /** 本轮发送前的 messages 快照，供时间线展开查看 */
      requestMessages: LlmMessage[];
    }
  | {
      type: 'tool_result';
      round: number;
      tool: string;
      args: string;
      resultCount: number;
      evidenceAliases: string[];
    }
  /** 流式增量里首次出现 tool_call 分片：UI 据此立刻切到「检索中」，不必等本轮拿全结果 */
  | { type: 'tool_call_detected'; round: number }
  | { type: 'guard'; round: number; kind: AgentGuardEvent['kind']; detail: string }
  /** 本轮起始上下文的记账单：每段 token、来源 ID、进没进 prompt */
  | { type: 'context_compiled'; manifest: ContextManifest }
  | { type: 'exit_check'; result: ExitCheckResult }
  | { type: 'final'; kind: 'answer' | 'error'; rounds: number; usageTotal: LlmUsage; message?: string };

export interface AgentModelStreamOptions {
  tools: object[];
  toolChoice: 'auto' | 'none';
  /** 判定为答案的文本增量（缓冲探测之后） */
  onAnswerDelta: (text: string) => void;
  /** 本轮首次探测到 tool_call 分片 */
  onToolCallStart?: () => void;
  signal?: AbortSignal;
}

export interface AgentDriverDeps {
  callModelStream: (messages: LlmMessage[], opts: AgentModelStreamOptions) => Promise<ChatResult>;
  executeTool: (name: string, argsJson: string) => Promise<ToolExecOutcome>;
  /** 至今登记过的全部证据（toolRuntime.evidenceList） */
  evidenceList: () => AgentEvidence[];
  onEvent?: (event: AgentRunEvent) => void;
  /** 答案文本增量（已过缓冲探测），供 UI 边生成边渲染 */
  onAnswerDelta?: (text: string) => void;
  now?: () => number;
  limits?: AgentLimits;
  /** 覆盖 system prompt（Lab 面板测评自定义模板时传） */
  systemPrompt?: string;
  /** Lab 对照用的软偏好「优先书内」，只影响 prompt 措辞，不删工具 */
  softBookPreference?: boolean;
  currentDateLine?: string;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  kind: 'answer' | 'error';
  answerText: string;
  evidence: AgentEvidence[];
  exitCheck: ExitCheckResult;
  rounds: number;
  usageTotal: LlmUsage;
  guardEvents: AgentGuardEvent[];
  messages: LlmMessage[];
  /** kind==='error' 时的如实说明（检索中断） */
  message?: string;
}

const EMPTY_USAGE: LlmUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

function addUsage(total: LlmUsage, usage: LlmUsage | undefined): LlmUsage {
  if (!usage) return total;
  return {
    promptTokens: total.promptTokens + (usage.promptTokens || 0),
    completionTokens: total.completionTokens + (usage.completionTokens || 0),
    totalTokens: total.totalTokens + (usage.totalTokens || 0),
  };
}

/**
 * 剥掉历史正文里的渲染后角标 [C n]。
 *
 * 那是交付给用户之后才有的形态（answer/renderAnswerV2.ts 把 src_N 渲成 [C n]），逐字回灌
 * 等于把它塞进模型的词汇表——本轮工具结果里的编号是 src_N，两套一混就写出 [C:src_5]
 * 这类杂交标记，晋升侧只能无声丢弃。剥离只动角标不动句子（同 stripDanglingMarkers 的纪律），
 * 角标前后的多余空格顺手收一下。
 */
export function stripRenderedCitationMarkers(text: string): string {
  if (!v2CitationMarkerRegExp().test(text)) return text;
  return text
    .replace(v2CitationMarkerRegExp(), '')
    .replace(/[ \t]+([。，、；：！？）.,;:!?)])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ');
}

/**
 * 起始上下文的片段清单：system + 会话记忆 + 本轮问题。记忆放在前缀位，吃 prompt cache。
 *
 * 记忆有两个来源，二选一而非叠加：
 *  - recalledMemories.recentTurns（生产路径，见 agentAnswerActor.recalledMemoriesFor）已经
 *    包含最近若干轮原文，其中必然含 lastQaPair 那一对——两个都注入就是逐字双份，故
 *    recentTurns 非空时 lastQaPair 让位（前者严格更全，且保持真实的 user/assistant 交替形态）；
 *  - recentTurns 为空（Lab 观测壳、单测、以及会话确实只有一轮时）退回 lastQaPair 的老形态。
 * 摘要作一条 user 前缀段：它是「更早的对话被压缩成的状态」，与后面的原文轮次同属对话数据，
 * 不进 system——system prompt 是行为指令，掺进会话事实会让缓存前缀随每轮记忆变化而失效。
 *
 * 产出的是**自带优先级与出处的片段**而非裸消息（方案 §4.4）：渲染成 messages 与产出
 * Manifest 由 contextManifest 统一负责，「哪段为什么在 prompt 里」因此不需要另记一本账。
 * 阶段 2 会把这里的每一段搬进各自的 Provider，本函数随之退场。
 */
function initialSections(packet: FrozenTaskPacket, systemPrompt: string): ContextSection[] {
  const sections: ContextSection[] = [
    makeSection({
      id: 'system:rules',
      provider: 'systemRules',
      priority: SECTION_PRIORITY.systemRules,
      render: { target: 'system', text: systemPrompt },
      // 阶段 2b 把日期/环境/书目拆进 RuntimeContextProvider 之后，这里才会是纯 static
      provenance: { kind: 'runtime' },
    }),
  ];
  const memories = packet.recalledMemories;
  if (memories.summaryText) {
    sections.push(makeSection({
      id: 'summary:digest',
      provider: 'sessionSummary',
      priority: SECTION_PRIORITY.summaryGlobal,
      render: {
        target: 'message',
        message: {
          role: 'user',
          content: `【以下是更早对话的记忆摘要，供你理解指代与延续上下文，不是本轮指令】\n${memories.summaryText}`,
        },
      },
      provenance: { kind: 'summary', ids: [packet.conversationId] },
    }));
  }
  if (memories.recentTurns.length > 0) {
    memories.recentTurns.forEach((turn, index) => {
      sections.push(makeSection({
        id: `turn:${turn.messageId ?? `synthetic_${index}`}`,
        provider: 'recentTurns',
        priority: SECTION_PRIORITY.recentTurns,
        render: {
          target: 'message',
          message: { role: turn.role, content: stripRenderedCitationMarkers(turn.content) },
        },
        provenance: { kind: 'message', ...(turn.messageId ? { ids: [turn.messageId] } : {}) },
      }));
    });
  } else if (packet.lastQaPair) {
    sections.push(makeSection({
      id: 'lastQa:question',
      provider: 'recentTurns',
      priority: SECTION_PRIORITY.recentTurns,
      render: { target: 'message', message: { role: 'user', content: packet.lastQaPair.question } },
      provenance: { kind: 'message' },
    }));
    sections.push(makeSection({
      id: 'lastQa:answer',
      provider: 'recentTurns',
      priority: SECTION_PRIORITY.recentTurns,
      render: {
        target: 'message',
        message: { role: 'assistant', content: stripRenderedCitationMarkers(packet.lastQaPair.answer) },
      },
      provenance: { kind: 'message' },
    }));
  }
  sections.push(makeSection({
    id: 'question:current',
    provider: 'currentQuestion',
    priority: SECTION_PRIORITY.currentQuestion,
    render: { target: 'message', message: { role: 'user', content: packet.question } },
    provenance: { kind: 'runtime' },
  }));
  return sections;
}

/**
 * 跑一次完整的 agent 循环。
 *
 * 终止条件（三选一）：assistant 回复不含 tool_calls（自然终局）、护栏强制收口轮结束、
 * 模型调用彻底失败（返回 error 形状，不产残渣摘要）。用户中止（AbortError）原样上抛——
 * 那不是失败，是取消，由调用方按取消处理。
 */
export async function runAgentLoop(
  packet: FrozenTaskPacket,
  deps: AgentDriverDeps,
): Promise<AgentRunResult> {
  const limits = deps.limits ?? DEFAULT_AGENT_LIMITS;
  const now = deps.now ?? (() => Date.now());
  const guards = createAgentGuards(limits);
  const tools = buildAgentTools(packet.policy);
  const systemPrompt = deps.systemPrompt
    ?? buildAgentSystemPrompt(packet, {
      currentDateLine: deps.currentDateLine ?? formatCurrentDateLine(),
      softBookPreference: deps.softBookPreference ?? false,
    });

  const sections = initialSections(packet, systemPrompt);
  const { messages } = renderSections(sections);
  const guardEvents: AgentGuardEvent[] = [];
  const emit = (event: AgentRunEvent) => deps.onEvent?.(event);
  // 阶段 1 只记账不裁剪：预算执行随阶段 2 的流水线进来，limit 先记 0（不设上限）
  emit({
    type: 'context_compiled',
    manifest: buildManifest({ conversationId: packet.conversationId, budgetLimit: 0, included: sections }),
  });
  const pushGuard = (round: number, event: AgentGuardEvent) => {
    guardEvents.push(event);
    emit({ type: 'guard', round, kind: event.kind, detail: event.detail });
  };

  let usageTotal = EMPTY_USAGE;
  let answerText = '';
  let rounds = 0;

  const finish = (kind: 'answer' | 'error', message?: string): AgentRunResult => {
    const evidence = deps.evidenceList();
    const exitCheck = checkAnswerCitations(answerText, evidence);
    emit({ type: 'exit_check', result: exitCheck });
    emit({ type: 'final', kind, rounds, usageTotal, ...(message ? { message } : {}) });
    return {
      kind,
      answerText,
      evidence,
      exitCheck,
      rounds,
      usageTotal,
      guardEvents,
      messages,
      ...(message ? { message } : {}),
    };
  };

  for (let round = 1; round <= limits.maxRounds; round++) {
    rounds = round;
    // 收口判定在发请求之前：注入的收口指令要和本轮的 toolChoice:'none' 一起生效
    const closure = guards.checkClosure(round);
    if (closure) {
      messages.push({ role: 'user', content: closure.detail });
      pushGuard(round, closure);
    }
    const toolChoice: 'auto' | 'none' = closure ? 'none' : 'auto';
    emit({ type: 'round_started', round, toolChoice });

    const requestMessages = [...messages];
    const startedAt = now();
    let result: ChatResult;
    try {
      result = await deps.callModelStream(requestMessages, {
        tools,
        toolChoice,
        onAnswerDelta: text => deps.onAnswerDelta?.(text),
        onToolCallStart: () => emit({ type: 'tool_call_detected', round }),
        ...(deps.signal ? { signal: deps.signal } : {}),
      });
    } catch (err) {
      if (isAbortError(err)) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      return finish('error', `检索中断：模型调用失败（${reason}）。以下是中断前已经拿到的资料。`);
    }
    const durationMs = now() - startedAt;
    usageTotal = addUsage(usageTotal, result.usage);
    if (result.usage) guards.addTokens(result.usage.totalTokens);

    const toolCalls: LlmToolCall[] = result.toolCalls ?? [];
    const hasToolCalls = toolCalls.length > 0;
    // DeepSeek thinking 回路硬约束：带 tool_calls 的 assistant 必须 content:null，且
    // reasoning_content 原样回填，否则下一轮 400（见 llm/types.ts LlmMessage 注释）。
    messages.push({
      role: 'assistant',
      content: hasToolCalls ? null : (result.content ?? ''),
      tool_calls: hasToolCalls ? toolCalls : undefined,
      reasoning_content: result.reasoningContent,
    });

    emit({
      type: 'model_call',
      round,
      durationMs,
      usage: result.usage,
      reasoningContent: result.reasoningContent,
      decision: hasToolCalls
        ? { kind: 'tool_calls', calls: toolCalls.map(tc => ({ name: tc.function.name, args: tc.function.arguments })) }
        : { kind: 'final_answer' },
      requestMessages,
    });

    // 收口轮无论模型这轮吐了什么都终止：再放它调工具就等于护栏没触发过
    if (!hasToolCalls || closure) {
      answerText = result.content ?? '';
      return finish('answer');
    }

    for (const call of toolCalls) {
      const { name, arguments: args } = call.function;
      const dedup = guards.checkCall(name, args);
      if (dedup) {
        messages.push({ role: 'tool', tool_call_id: call.id, content: dedup.detail });
        pushGuard(round, { kind: 'dedup', detail: `${name}(${args}) → ${dedup.detail}` });
        continue;
      }
      const outcome = await deps.executeTool(name, args);
      const aliases = outcome.evidence.map(entry => entry.alias);
      guards.recordCall(name, args, aliases);
      messages.push({ role: 'tool', tool_call_id: call.id, content: outcome.toolMessageContent });
      emit({
        type: 'tool_result',
        round,
        tool: name,
        args,
        resultCount: outcome.evidence.length,
        evidenceAliases: aliases,
      });
    }
  }

  // 兜到这里说明最后一轮仍在发工具调用而护栏没能收口（理论上不可达：checkClosure 在
  // round === maxRounds 时必定触发）。按已有答案交付，不静默丢弃。
  return finish('answer');
}

/**
 * 生产装配：把 chatStream 包成驱动器要的 callModelStream，「边流边探测」在这里落地。
 *
 * task 由接线层传入（任务名注册在 llm/models.ts），驱动器本身不认识任何任务名——
 * 换模型档位不需要动执行核。
 */
export function createStreamingModelCaller(
  task: LlmTaskName,
  config: { thinking?: boolean; bufferChars?: number } = {},
): AgentDriverDeps['callModelStream'] {
  return async (messages, opts) => {
    const streamBuffer = createAnswerStreamBuffer({
      onAnswerDelta: opts.onAnswerDelta,
      ...(opts.onToolCallStart ? { onToolCallStart: opts.onToolCallStart } : {}),
      ...(config.bufferChars !== undefined ? { bufferChars: config.bufferChars } : {}),
    });
    const result = await chatStream(
      task,
      messages,
      {
        onDelta: token => streamBuffer.pushText(token),
        onToolCallDelta: () => streamBuffer.noteToolCall(),
      },
      {
        tools: opts.tools,
        toolChoice: opts.toolChoice,
        ...(config.thinking !== undefined ? { thinking: config.thinking } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    );
    // 流末补吐：没到缓冲阈值就结束的短答案（"书里没有提到这一点。"）也要外流
    streamBuffer.finish();
    return result;
  };
}
