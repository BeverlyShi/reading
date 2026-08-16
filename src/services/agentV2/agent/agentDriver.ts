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

import { chatStream } from '../../llm/llmClient';
import type { LlmTaskName } from '../../llm/models';
import { isAbortError, type ChatResult, type LlmMessage, type LlmToolCall, type LlmUsage } from '../../llm/types';
import { compileAgentContext } from '../context/contextCompiler';
import { formatCurrentDateLine } from '../currentDate';
import type { ContextManifest } from '../protocol/contextCompiler';
import type { ImportedBookCard, OutlineChangeCard } from '../protocol/runtime';
import { createAnswerStreamBuffer } from './answerStreamBuffer';
import type { FrozenTaskPacket } from './contextAssembly';
import { checkAnswerCitations, type ExitCheckResult } from './exitCheck';
import { createAgentGuards, type AgentGuardEvent } from './guards';
import {
  DEFAULT_AGENT_LIMITS,
  KEEP_RECENT_TOOL_GROUPS,
  TOOL_CONTEXT_COMPACT_THRESHOLD_TOKENS,
  type AgentLimits,
} from './limits';
import { compactToolContext, type EvidenceReceipt } from './toolContextCompactor';
import { buildAgentTools, READ_EVIDENCE } from './tools';
import type { AgentEvidence, ToolExecOutcome } from './types';

export type AgentModelDecision =
  | { kind: 'tool_calls'; calls: { name: string; args: string }[] }
  | { kind: 'final_answer' };

/**
 * 工具回执落 trace 的截断长度。够看清拒绝码与前因后果，又不至于把整段检索原文抄进
 * NDJSON——原文自有 Tool Trace 缓存管，这里只要「模型看到的开头是什么」。
 */
const TOOL_RESULT_PREVIEW_MAX = 400;

function previewToolResult(content: string): string {
  const text = (content ?? '').replace(/\s+/g, ' ').trim();
  return text.length <= TOOL_RESULT_PREVIEW_MAX
    ? text
    : `${text.slice(0, TOOL_RESULT_PREVIEW_MAX)}…（共 ${text.length} 字）`;
}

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
      /**
       * 模型这一轮真正读到的回执（截断预览）。没有它时，凡是不产证据的返回在 trace 里就是
       * 一片空白——`scope_denied`（越过检索沙箱）、`import_denied`（越过导入来源沙箱）、
       * 参数缺失、零命中、导入失败全都长得一模一样，而那正是最需要看清的那几种回执。
       */
      resultPreview: string;
      /** import_to_bookshelf 落地的书（其余工具恒缺省），接线层据此发 books_imported */
      importedBooks?: ImportedBookCard[];
      /** import_to_bookshelf 本次处理过的条目总数（含失败/转后台/重复） */
      importProcessed?: number;
      /** submit_canvas_change_plan 的结果卡载荷，接线层据此发 outline_changed */
      outlineChange?: OutlineChangeCard;
    }
  /** 流式增量里首次出现 tool_call 分片：UI 据此立刻切到「检索中」，不必等本轮拿全结果 */
  | { type: 'tool_call_detected'; round: number }
  | { type: 'guard'; round: number; kind: AgentGuardEvent['kind']; detail: string }
  /** 本轮起始上下文的记账单：每段 token、来源 ID、进没进 prompt */
  | { type: 'context_compiled'; manifest: ContextManifest }
  /** 旧工具原文被压成回执（方案 §4.5）；带内部 toolCallId，只落 trace 不发 runtime 事件 */
  | {
      type: 'tool_context_compacted';
      round: number;
      receipts: EvidenceReceipt[];
      beforeTokens: number;
      afterTokens: number;
    }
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
  /**
   * 工具原文落 Tool Trace 缓存；不给即不落（Lab / 单测路径），此时该轮不可压缩。
   * 在驱动器而不是执行器落盘：只有这里同时握着 toolCallId、工具名、参数、结果原文与别名。
   */
  saveToolTrace?: (entry: {
    toolCallId: string;
    toolName: string;
    args: string;
    result: string;
    evidenceAliases: string[];
  }) => Promise<void>;
  onEvent?: (event: AgentRunEvent) => void;
  /** 答案文本增量（已过缓冲探测），供 UI 边生成边渲染 */
  onAnswerDelta?: (text: string) => void;
  now?: () => number;
  limits?: AgentLimits;
  /** 覆盖 system prompt（Lab 面板测评自定义模板时传） */
  systemPrompt?: string;
  /** 覆盖生产模板（生效预设走这条口子）；有 systemPrompt 时不生效 */
  systemPromptTemplate?: string;
  /** 覆盖提炼纪律段；同上 */
  systemPromptOutlineSection?: string;
  /** 本轮真正发出去的 system prompt（编译完成即回调，供接线层留痕；驱动器自己不落盘） */
  onSystemPrompt?: (text: string) => void;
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
  // 点击「提炼到画布」入口冻结了提炼载荷：护栏据此在预算见底时给提交计划留最后一次机会
  const guards = createAgentGuards(limits, { extractionTask: !!packet.outline?.extraction });

  // 起始上下文与工具清单一次编译成型，驱动器自己不拼任何一段（方案 §4.4）
  const compiled = await compileAgentContext({
    packet,
    // 范围与主题清单都取自冻结包：本轮的解析结果在提问那一刻就定死了，循环内不再变
    taskScope: packet.taskScope,
    knownTopicIds: packet.knownTopicIds,
    currentDateLine: deps.currentDateLine ?? formatCurrentDateLine(),
    softBookPreference: deps.softBookPreference ?? false,
    ...(deps.systemPrompt ? { systemPromptOverride: deps.systemPrompt } : {}),
    ...(deps.systemPromptTemplate ? { systemPromptTemplate: deps.systemPromptTemplate } : {}),
    ...(deps.systemPromptOutlineSection
      ? { systemPromptOutlineSection: deps.systemPromptOutlineSection }
      : {}),
  });
  deps.onSystemPrompt?.(compiled.systemPrompt);
  let tools = compiled.tools;
  let messages = [...compiled.messages];
  // 确实落进 Tool Trace 缓存的 toolCallId：写成功才进来，压缩只认这个集合（方案 §4.5）
  const cached = new Set<string>();
  const guardEvents: AgentGuardEvent[] = [];
  const emit = (event: AgentRunEvent) => deps.onEvent?.(event);
  emit({ type: 'context_compiled', manifest: compiled.manifest });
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
    // 收口轮默认掐掉工具（toolChoice:'none'）；护栏给提交计划留活路的那一轮例外，
    // 它自己把 toolChoice 标成 'auto'（见 guards.checkClosure 的最后一次提交机会）
    const toolChoice: 'auto' | 'none' = closure ? (closure.toolChoice ?? 'none') : 'auto';
    emit({ type: 'round_started', round, toolChoice });

    // 发请求之前压一次：触发依据是「这一轮预计要发多大一坨」，不是累计 usage
    const compaction = compactToolContext(messages, {
      keepRecentGroups: KEEP_RECENT_TOOL_GROUPS,
      thresholdTokens: TOOL_CONTEXT_COMPACT_THRESHOLD_TOKENS,
      cached,
    });
    if (compaction.compacted.length > 0) {
      messages = compaction.messages;
      // 压过之后才把 read_evidence 摆上来：没有回执可指时给这个工具只会诱导模型空调一轮
      tools = buildAgentTools(packet.policy, { readEvidence: true });
      emit({
        type: 'tool_context_compacted',
        round,
        receipts: compaction.compacted,
        beforeTokens: compaction.before,
        afterTokens: compaction.after,
      });
    }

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

    // 收口轮无论模型这轮吐了什么都终止：再放它调工具就等于护栏没触发过。
    // 留活路的那一轮（toolChoice 仍是 'auto'）不在此列——它本来就是为了让最后一次工具调用
    // 真的执行掉；护栏保证下一轮必定是硬收口，所以不会因此多跑
    if (!hasToolCalls || toolChoice === 'none') {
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
      // 落缓存失败只是「这一轮不能被压」，绝不中断任务：回执承诺可回读，捞不回来的回执是骗人。
      // read_evidence 的结果排除在外：它本来就是从缓存里捞出来的同一段原文，再落一份是几 KB 的
      // 重复拷贝；更要命的是它会因此进 cached，下一轮被压成一条「调 read_evidence 取回原文」的
      // 回执——模型读它、再拿回同一段文字，可以来回空转把轮次烧光。
      if (deps.saveToolTrace && name !== READ_EVIDENCE) {
        try {
          await deps.saveToolTrace({
            toolCallId: call.id,
            toolName: name,
            args,
            result: outcome.toolMessageContent,
            evidenceAliases: aliases,
          });
          cached.add(call.id);
        } catch (e) {
          console.warn('[agentV2] 工具原文落缓存失败（该轮不参与压缩）:', e);
        }
      }
      emit({
        type: 'tool_result',
        round,
        tool: name,
        args,
        resultCount: outcome.evidence.length,
        evidenceAliases: aliases,
        resultPreview: previewToolResult(outcome.toolMessageContent),
        ...(outcome.importedBooks?.length ? { importedBooks: outcome.importedBooks } : {}),
        ...(outcome.importProcessed !== undefined ? { importProcessed: outcome.importProcessed } : {}),
        ...(outcome.outlineChange ? { outlineChange: outcome.outlineChange } : {}),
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
