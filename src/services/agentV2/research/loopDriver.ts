/**
 * research/loopDriver.ts — Researcher Loop 驱动器（BEV-372）
 *
 * 工具协议、轮次幂等、终止语义的编排层。真正的单轮落地在 loopLand.ts（landTurn），
 * 模型调用+归一在 loopTurn.ts（callResearcherTurn），消息组装/结果渲染在 loopMessages.ts，
 * 依赖形状在 loopTypes.ts——本文件只剩 run()/resume()/cancel() 与主循环编排本身。
 *
 * 幂等锚点：每轮模型调用套 runIdempotentOperation，operationId 用 `researcher:<sessionId>:
 * <turnIndex>` 前缀区分（自身已保证跨轮唯一，不依赖 phase 字段做区分），phase 复用既有的
 * 'research'（AgentPhase 是关闭的四元 union，新增字面量会牵连 protocol/shared.ts 等清单外
 * 文件；phase 只是 agent_operations 表的展示性列，不参与 claim/complete 的唯一性判定，
 * 复用是零风险的等价选择——见 BEV-372 实现报告的偏离说明）。
 *
 * 崩溃恢复：run() 与 resume() 对同一会话收敛到同一状态——run() 内部创建会话/落种子轮都走
 * 幂等写入（ON CONFLICT DO NOTHING / upsert），故 run() 本身天然可重放；resume() 面向「只有
 * researchSessionId、没有原始 investigate 决策」的重启场景，靠 registryRecovery.locateResumePoint
 * 定位续跑点。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  assertResearcherAssistantTurn,
  assertSubmitAnswerArgs,
  type ResearchSessionV2,
  type ResearcherLoopOutcome,
  type TaskContract,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../protocol';
import { isAbortError } from '../../llm/types';
import { emitRuntimeEvent } from '../runtimeEvents';
import { runIdempotentOperation } from '../operation';
import { DEFAULT_RESEARCH_BUDGET } from './limits';
import { forcedClosureTools, researchPhaseTools } from './toolDefinitions';
import { assembleMessages } from './loopMessages';
import { callResearcherTurn } from './loopTurn';
import { landTurn, scopeLabelsOf } from './loopLand';
import { locateResumePoint } from './registryRecovery';
import type {
  LoopCtx,
  LoopGuard,
  ResearcherLoopDeps,
  ResumeLoopInput,
  RunLoopInput,
} from './loopTypes';

export type {
  LoopGuard,
  LoopGuardVerdict,
  ResearcherLoopDeps,
  ResearcherLoopRegistryDeps,
  ResumeLoopInput,
  RunLoopInput,
} from './loopTypes';

export interface ResearcherLoopService {
  /** 新研究：从首轮 investigate 决策起步，种子化 turn 0（begin_research + 首批检索）后进主循环 */
  run(input: RunLoopInput): Promise<ResearcherLoopOutcome>;
  /** 恢复：只凭 researchSessionId + 持久化事实续跑，不需要原始 investigate 决策 */
  resume(input: ResumeLoopInput): Promise<ResearcherLoopOutcome>;
  /** 幂等：active/answer_pending → cancelled；已终态不动 */
  cancel(researchSessionId: string): Promise<void>;
  /**
   * BEV-376：该任务是否已存在 v2 研究会话（任意状态，含终态）。供 workflowActors.ts 的
   * research actor 决定 run（首次）还是 resume（续跑）——run() 内部虽然"天然可重放"
   * （见头注释），但它不检查会话当前状态就直接从 turn 0 语义继续，遇到已终态/已进入
   * answer_pending 的会话会误判；resume() 靠 locateResumePoint 正确处理这些分支，
   * 存在会话时必须走 resume，不能无脑复用 run。
   */
  findSession(taskId: string): Promise<{ researchSessionId: string } | null>;
}

/** 默认永续实现——guard 恒放行，收口只能靠模型自己 submit_answer。生产装配用 research/loopGuard.ts 的 createLoopGuard */
export const neverStopGuard: LoopGuard = { check: () => 'continue' };

/** blocked 落库的 termination_reason 编码：JSON，供 resume() 还原完整 reasonCode/message（BEV-375） */
function encodeBlockedReason(reasonCode: string, message: string): string {
  return JSON.stringify({ reasonCode, message });
}

function decodeBlockedReason(reason: string | undefined): { reasonCode: string; message: string } | null {
  if (!reason) return null;
  try {
    const parsed = JSON.parse(reason) as { reasonCode?: unknown; message?: unknown };
    if (typeof parsed.reasonCode === 'string' && typeof parsed.message === 'string') {
      return { reasonCode: parsed.reasonCode, message: parsed.message };
    }
  } catch {
    // 非 JSON（如从未真正走过 setSessionTermination 的旧数据）——调用方回退通用文案
  }
  return null;
}

const BEGIN_RESEARCH_TOOL_USE_ID = 'tu-begin-research';
const SUBMIT_ANSWER_TOOL_CHOICE = { type: 'function' as const, function: { name: 'submit_answer' } };

/** BEV-376：导出供 workflowActors.ts 的 research actor 在没有会话时按同一规则拼出会话 id */
export function researchSessionIdFor(taskId: string): string {
  return `research:${taskId}`;
}

function contractFromDecision(decision: RunLoopInput['decision']): TaskContract {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: decision.resolvedQuestion,
    resolvedScope: decision.resolvedScope,
    sourceConstraint: decision.sourceConstraint,
    answerRequirements: [],
  };
}

/** begin_research 首轮工具调用的「原始 input 重构」：从归一后的决策字段反推出工具参数形状 */
function reconstructBeginResearchInput(decision: RunLoopInput['decision']): Record<string, unknown> {
  const refs = decision.resolvedScope.status === 'resolved'
    ? decision.resolvedScope.targets.map(t => t.ref)
    : [];
  return {
    resolvedQuestion: decision.resolvedQuestion,
    resolvedScope: { refs },
    sourceConstraint: { mode: decision.sourceConstraint.mode },
  };
}

function summarizeScope(contract: TaskContract): string {
  const labels = scopeLabelsOf(contract.resolvedScope);
  return labels.length > 0 ? labels.join('、') : '不限定';
}

async function cancelDueToAbort(
  deps: ResearcherLoopDeps,
  researchSessionId: string,
): Promise<ResearcherLoopOutcome> {
  await deps.registry.setSessionStatusV2(researchSessionId, 'cancelled');
  return { kind: 'cancelled', researchSessionId };
}

// ── 主循环：guard → 组装 messages → 幂等模型调用 → landTurn ─────────────────

async function mainLoop(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  initialNewCandidates: number,
): Promise<ResearcherLoopOutcome> {
  const { deps, signal, task } = ctx;
  const researchSessionId = session.researchSessionId;
  let lastTurnNewCandidates = initialNewCandidates;

  for (;;) {
    if (signal.aborted) return cancelDueToAbort(deps, researchSessionId);

    const budget = await deps.registry.deriveBudgetState(researchSessionId);
    const verdict = await deps.guard.check({
      researchSessionId,
      turnCount: budget.turnCount,
      budget,
      lastTurnNewCandidates,
    });
    if (typeof verdict === 'object' && 'blocked' in verdict) {
      await deps.registry.setSessionTermination(
        researchSessionId,
        'blocked',
        encodeBlockedReason(verdict.blocked.reasonCode, verdict.blocked.message),
      );
      return {
        kind: 'blocked',
        reasonCode: verdict.blocked.reasonCode,
        message: verdict.blocked.message,
        retryable: false,
        researchSessionId,
      };
    }
    const forced = typeof verdict === 'object' && 'forceClosure' in verdict;
    if (forced) {
      await deps.registry.markForcedClosure(researchSessionId, verdict.forceClosure.dimension);
      emitRuntimeEvent(deps.eventSink, task, { type: 'research_forced_closure' }, deps.now);
    }

    const turnIndex = budget.turnCount;
    emitRuntimeEvent(deps.eventSink, task, { type: 'research_turn_started', turnIndex }, deps.now);
    const turnStartedAt = Date.now();

    let assistantTurn;
    try {
      assistantTurn = await runIdempotentOperation({
        repository: deps.repository,
        task,
        phase: 'research',
        operationId: `researcher:${researchSessionId}:${turnIndex}`,
        attempt: 0,
        recover: true,
        now: deps.now,
        execute: async () => {
          const transcript = await deps.transcript.loadTranscript(researchSessionId);
          const messages = assembleMessages(session, transcript);
          const tools = forced ? forcedClosureTools() : researchPhaseTools();
          const toolChoice = forced ? SUBMIT_ANSWER_TOOL_CHOICE : undefined;
          return callResearcherTurn(deps.call, messages, tools, toolChoice, signal);
        },
        validate: assertResearcherAssistantTurn,
      });
    } catch (error) {
      if (signal.aborted || isAbortError(error)) return cancelDueToAbort(deps, researchSessionId);
      if (error instanceof ProtocolValidationError) {
        await deps.registry.setSessionTermination(
          researchSessionId,
          'blocked',
          encodeBlockedReason('invalid_researcher_output', error.message),
        );
        return {
          kind: 'blocked',
          reasonCode: 'invalid_researcher_output',
          message: error.message,
          retryable: false,
          researchSessionId,
        };
      }
      throw error;
    }

    const land = await landTurn({
      ctx,
      session,
      turnIndex,
      text: assistantTurn.text,
      fullToolCalls: assistantTurn.toolCalls,
      workToolUseIds: new Set(assistantTurn.toolCalls.map(c => c.toolUseId)),
    });
    await deps.registry.addElapsedMs(researchSessionId, Date.now() - turnStartedAt);
    if (land.kind !== 'continue') return land;
    lastTurnNewCandidates = land.newCandidates;
  }
}

// ── run：种子化 turn 0 ───────────────────────────────────────────────────

async function run(input: RunLoopInput, deps: ResearcherLoopDeps): Promise<ResearcherLoopOutcome> {
  const task = await deps.repository.loadTask(input.taskId);
  if (!task) throw new Error(`researcher loop run: 找不到任务 ${input.taskId}`);

  const researchSessionId = researchSessionIdFor(input.taskId);
  await deps.registry.createResearchSessionV2({
    researchSessionId,
    taskId: input.taskId,
    conversationId: input.conversationId,
    contract: contractFromDecision(input.decision),
    budgetLimits: {
      searchCalls: DEFAULT_RESEARCH_BUDGET.searchCalls,
      pageReads: DEFAULT_RESEARCH_BUDGET.readCalls,
    },
  });
  const session = await deps.registry.loadResearchSessionV2(researchSessionId);
  if (!session) throw new Error(`researcher loop run: 创建后仍读不到会话 ${researchSessionId}`);

  const ctx: LoopCtx = { deps, signal: input.signal, task };
  emitRuntimeEvent(deps.eventSink, task, {
    type: 'research_loop_started',
    scopeSummary: summarizeScope(session.contract),
  }, deps.now);

  if (input.signal.aborted) return cancelDueToAbort(deps, researchSessionId);

  const beginCall: TranscriptToolCall = {
    toolUseId: BEGIN_RESEARCH_TOOL_USE_ID,
    tool: 'begin_research',
    input: reconstructBeginResearchInput(input.decision),
  };
  const initialSearchCalls: TranscriptToolCall[] = (input.decision.initialSearchCalls ?? []).map(c => ({
    toolUseId: c.toolUseId,
    tool: c.tool,
    input: c.input,
  }));
  const fullToolCalls = [beginCall, ...initialSearchCalls];

  const seedLand = await landTurn({
    ctx,
    session,
    turnIndex: 0,
    fullToolCalls,
    workToolUseIds: new Set(fullToolCalls.map(c => c.toolUseId)),
  });
  if (seedLand.kind !== 'continue') return seedLand;

  return mainLoop(ctx, session, seedLand.newCandidates);
}

// ── resume：定位续跑点 ──────────────────────────────────────────────────

function latestAssistantEntry(
  transcript: TranscriptEntry[],
): Extract<TranscriptEntry, { kind: 'assistant' }> | undefined {
  let latest: Extract<TranscriptEntry, { kind: 'assistant' }> | undefined;
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    if (!latest || entry.turnIndex > latest.turnIndex) latest = entry;
  }
  return latest;
}

function outcomeForTerminal(session: ResearchSessionV2): ResearcherLoopOutcome {
  if (session.status === 'cancelled') {
    return { kind: 'cancelled', researchSessionId: session.researchSessionId };
  }
  if (session.status === 'blocked') {
    // BEV-375：termination_reason 还原真实 reasonCode/message（loopDriver 写入的 blocked
    // 分支恒是 JSON 编码，见 encodeBlockedReason）；解不出时（理论上不该发生，防御性兜底）
    // 才退回通用文案。
    const decoded = decodeBlockedReason(session.terminationReason);
    return {
      kind: 'blocked',
      reasonCode: decoded?.reasonCode ?? 'research_failed',
      message: decoded?.message ?? '本次研究此前已被判定为阻塞，详情见首次发生时的运行事件。',
      retryable: false,
      researchSessionId: session.researchSessionId,
    };
  }
  throw new Error(
    `researcher loop resume: 会话 ${session.researchSessionId} 处于研究环之外的终态 ${session.status}`,
  );
}

function outcomeForAnswerPending(
  session: ResearchSessionV2,
  transcript: TranscriptEntry[],
): ResearcherLoopOutcome {
  const assistantEntry = latestAssistantEntry(transcript);
  const submitCall = assistantEntry?.toolCalls.find(c => c.tool === 'submit_answer');
  if (!assistantEntry || !submitCall) {
    throw new Error(
      `researcher loop resume: 会话 ${session.researchSessionId} 处于 answer_pending 但读不到 submit_answer`,
    );
  }
  assertSubmitAnswerArgs(submitCall.input);
  const args = submitCall.input;
  return {
    kind: 'answer_submitted',
    coverage: args.coverage,
    answerDraft: args.answerDraft,
    ...(args.limitations ? { limitations: args.limitations } : {}),
    researchSessionId: session.researchSessionId,
  };
}

async function resume(input: ResumeLoopInput, deps: ResearcherLoopDeps): Promise<ResearcherLoopOutcome> {
  const session = await deps.registry.loadResearchSessionV2(input.researchSessionId);
  if (!session) throw new Error(`researcher loop resume: 找不到会话 ${input.researchSessionId}`);
  const task = await deps.repository.loadTask(session.taskId);
  if (!task) throw new Error(`researcher loop resume: 找不到任务 ${session.taskId}`);
  const ctx: LoopCtx = { deps, signal: input.signal, task };

  if (input.signal.aborted) return cancelDueToAbort(deps, session.researchSessionId);

  const transcript = await deps.transcript.loadTranscript(session.researchSessionId);
  // attempts 传空数组：resumeAction（retry/finalize_only）只是 registryRecovery 给的
  // 参考标签，本驱动器一律把 pending 的 search_books/search_web 调用交给 executeSearchTurn
  // 自身的幂等机制处理（同 actionId 命中 running→retry、命中终态→重放，见 toolExecutor.ts
  // 头注释），不需要在这一层预先区分，故不必为此另外查询 attempts。
  const point = locateResumePoint(session, transcript, []);

  switch (point.kind) {
    case 'terminal':
      return outcomeForTerminal(session);
    case 'answer_pending':
      return outcomeForAnswerPending(session, transcript);
    case 'pending_tool_executions': {
      const assistantEntry = transcript.find(
        (e): e is Extract<TranscriptEntry, { kind: 'assistant' }> =>
          e.kind === 'assistant' && e.turnIndex === point.turnIndex,
      );
      if (!assistantEntry) {
        throw new Error(`researcher loop resume: 轮次 ${point.turnIndex} 缺 assistant 记录`);
      }
      const land = await landTurn({
        ctx,
        session,
        turnIndex: point.turnIndex,
        text: assistantEntry.text,
        fullToolCalls: assistantEntry.toolCalls,
        workToolUseIds: new Set(point.pending.map(p => p.toolUseId)),
      });
      if (land.kind !== 'continue') return land;
      return mainLoop(ctx, session, land.newCandidates);
    }
    case 'next_model_call':
      return mainLoop(ctx, session, 0);
  }
}

export function createResearcherLoopService(deps: ResearcherLoopDeps): ResearcherLoopService {
  return {
    run: input => run(input, deps),
    resume: input => resume(input, deps),
    cancel: async researchSessionId => {
      await deps.registry.setSessionStatusV2(researchSessionId, 'cancelled');
    },
    findSession: async taskId => {
      const researchSessionId = researchSessionIdFor(taskId);
      const session = await deps.registry.loadResearchSessionV2(researchSessionId);
      return session ? { researchSessionId } : null;
    },
  };
}
