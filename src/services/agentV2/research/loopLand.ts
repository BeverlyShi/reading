/**
 * research/loopLand.ts — 单轮工具调用「落地」（BEV-372）
 *
 * landTurn 是 loopDriver.ts 主循环与 resume() 共用的核心：把「这一轮完整决定了哪些工具调用」
 * 与「这些调用里哪些还没写 tool_result（workToolUseIds）」分开——fresh 落地传全量 toolUseId
 * 集合，resume 落地只传 registryRecovery.locateResumePoint 给出的缺失集合，函数体完全一致。
 * upsertTranscriptEntry 天然幂等（同 PK 覆盖为同值），workToolUseIds 只是避免对已落地的
 * 调用重复触发事件/重复调用检索，不是正确性所需——这也是「resume 不重发已完成部分事件」
 * 的实现手段。
 *
 * submit_answer 同轮出现即终止研究：其余调用（无论合法检索还是未知工具）一律以 research_ended
 * 结构化拒绝收场，不再区分类型——「已经收口」这个事实优先于其余调用本身是否合法。
 *
 * forced 轮的执行层设防（BEV-368 事故 A）：guard 判定强制收口后，loopDriver 只换了工具集
 * 与 named toolChoice，但模型（尤其不服从 named toolChoice 的模型）仍可能返回非 submit_answer
 * 的调用；不设防的话这些调用会照常走 landResearchCalls 被真正执行，收口失去意义。forced=true
 * 且本轮无 submit_answer 时，本文件一律不执行任何工具，直接把每个调用拒绝为
 * research_closure_only，不消耗预算、不触发检索。resume() 的补执行分支同样受这条设防保护——
 * 它按会话上持久化的 `forced_closure:` 标记还原 forced（见 loopDriver.ts 的 forcedClosureMarked）。
 *
 * 证据边界收口修复——研究员自评证据已充分提前收口：landResearchCalls 落地一个非 forced 的
 * work 轮后，若这一轮里被实际执行（非 rejected）的检索调用中有任意一条携带
 * assessment.verdict === 'sufficient_complete'，landTurn 会在 LandResult 里报告
 * selfAssessedSufficient=true。loopDriver.ts mainLoop 据此立即 markForcedClosure（dimension
 * 用 'self_assessed_sufficient'），让下一轮直接进收口轮——不必等预算耗尽被迫收口。这与「强制
 * 收口只负责停止检索，不预设答案充分性」的原则一致：提前进收口轮后模型仍是正常
 * submit_answer（submissionOrigin='researcher'），coverage 照旧由 compose 依据终稿与证据
 * 自判，不会被当成系统代提交。
 */

import {
  assertSubmitAnswerArgs,
  isSufficientVerdict,
  type ResearchSessionV2,
  type ResearcherLoopOutcome,
  type ResolvedScope,
  type SearchToolResult,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../protocol';
import { parseEvidenceAssessment } from './evidenceAssessment';
import { emitRuntimeEvent } from '../runtimeEvents';
import { traceV2Transcript } from '../traceAdapter';
import { renderSearchToolResult, renderStructuredRejection } from './loopMessages';
import { buildBeginResearchToolResult } from './toolDefinitions';
import { executeSearchTurn } from './toolExecutor';
import { GENERIC_REJECTION_MESSAGES } from './tools/toolGate';
import { SYSTEM_FORCED_SUBMIT_TOOL_USE_ID, type LoopCtx, type ResearcherLoopDeps } from './loopTypes';

/**
 * upsertTranscriptEntry + 同缝打点（BEV-368）：landTurn 写入的每条 transcript entry 都是
 * 「新写入」（即便 resume 重放同一轮，upsert 本身幂等覆盖为同值），只在这一个函数落点即可
 * 覆盖 assistant/tool_result 两类记录，不必在四个调用点分别插入。
 */
async function upsertAndTrace(
  deps: ResearcherLoopDeps,
  sessionId: string,
  entry: TranscriptEntry,
): Promise<void> {
  await deps.transcript.upsertTranscriptEntry(sessionId, entry);
  traceV2Transcript(sessionId, entry);
}

const KNOWN_RESEARCH_TOOLS = new Set(['search_books', 'search_web', 'read_page', 'submit_answer', 'begin_research']);

export interface LandTurnInput {
  ctx: LoopCtx;
  session: ResearchSessionV2;
  turnIndex: number;
  text?: string;
  /** 这一轮完整决定的工具调用集合（fresh：模型刚返回的；resume：assistant transcript 里已落的） */
  fullToolCalls: TranscriptToolCall[];
  /** 仍需要处理（写 tool_result / 触发事件）的 toolUseId 子集；fresh 落地传全量 */
  workToolUseIds: Set<string>;
  /**
   * 本轮是否处于强制收口状态（BEV-368）；缺省 false。mainLoop 直接传本轮 guard 的判定结果；
   * resume() 的补执行分支不重算 guard，而是读会话上 `forced_closure:` 持久化标记
   * （loopDriver.ts 的 forcedClosureMarked）——该标记在 forced 轮的模型调用前就已落库，是
   * 「这一轮是否 forced」的第一手事实；重算 guard 反而会失真：补执行时 assistant 行已落库、
   * turnCount 已 +1，与原判定时点的口径不一致。
   */
  forced?: boolean;
}

export type LandResult =
  | {
      kind: 'continue';
      newCandidates: number;
      /**
       * 这一轮被实际执行（非 rejected）的检索调用里是否有 assessment.verdict ===
       * 'sufficient_complete'——forced 轮（landForcedClosureOnly）恒 false（本就已经 forced，
       * 不需要再判一次）；见本文件头注释「研究员自评证据已充分提前收口」。
       */
      selfAssessedSufficient: boolean;
    }
  | ResearcherLoopOutcome;

type OrdinalCall = TranscriptToolCall & { ordinal: number };

function withOrdinals(calls: TranscriptToolCall[]): OrdinalCall[] {
  return calls.map((call, i) => ({ ...call, ordinal: i + 1 }));
}

/**
 * 研究员自评证据已充分：只信「非 rejected」调用自带的断言——gate 拒绝的调用（预算耗尽/
 * 重复查询/维度已全部 supported 等）即便携带 sufficient_complete 也未真正执行，不构成
 * 「证据确已充分」的可信信号。sufficient_partial/insufficient 不触发：只有「完整」这一档
 * 才值得提前收口，「部分充分」仍应留给模型自己继续检索或权衡是否提交。
 */
function selfAssessedSufficientAmong(calls: OrdinalCall[], results: SearchToolResult[]): boolean {
  return calls.some((call, i) => {
    if (results[i]?.status === 'rejected') return false;
    return parseEvidenceAssessment(call.input.assessment)?.verdict === 'sufficient_complete';
  });
}

export function scopeLabelsOf(scope: ResolvedScope): string[] {
  if (scope.status === 'none') return [];
  const targets = scope.status === 'resolved' ? scope.targets : scope.candidates;
  return targets.map(t => t.label);
}

function summaryOf(call: OrdinalCall): string {
  if (call.tool === 'read_page') {
    return typeof call.input.alias === 'string' ? call.input.alias : '';
  }
  return typeof call.input.query === 'string' ? call.input.query : '';
}

async function writeRejection(
  deps: ResearcherLoopDeps,
  sessionId: string,
  turnIndex: number,
  call: OrdinalCall,
  code: 'unknown_tool' | 'research_ended' | 'research_closure_only',
): Promise<void> {
  await upsertAndTrace(deps, sessionId, {
    kind: 'tool_result',
    turnIndex,
    ordinal: call.ordinal,
    toolUseId: call.toolUseId,
    content: renderStructuredRejection(code, GENERIC_REJECTION_MESSAGES[code]),
    isError: true,
    errorCode: code,
  });
}

/** submit_answer 同轮出现：其余调用全部 research_ended，随后收口研究（answer_pending） */
async function landSubmitAnswer(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  turnIndex: number,
  submitCall: OrdinalCall,
  siblings: OrdinalCall[],
  workToolUseIds: Set<string>,
): Promise<ResearcherLoopOutcome> {
  const { deps, task } = ctx;
  const sessionId = session.researchSessionId;

  const newlyRejected = siblings.filter(c => workToolUseIds.has(c.toolUseId));
  for (const sibling of newlyRejected) {
    await writeRejection(deps, sessionId, turnIndex, sibling, 'research_ended');
  }
  if (newlyRejected.length > 0) {
    emitRuntimeEvent(deps.eventSink, task, {
      type: 'research_turn_violation',
      violation: 'research_ended',
      dropped: newlyRejected.length,
    }, deps.now);
  }

  assertSubmitAnswerArgs(submitCall.input);
  const args = submitCall.input;
  // P0-4a（BEV-368 §8.5）：submissionOrigin 必须在进入 answer_pending 前原子落库——
  // markAnswerPending 同一 UPDATE 里写 status + submission_origin，取代原先的
  // setSessionStatusV2(sessionId, 'answer_pending')。toolUseId 命中系统代提交的确定性常量
  // （loopDriver.ts systemForcedSubmit）即 system_fallback，其余（模型正常 submit_answer）
  // 一律 researcher。
  const submissionOrigin = submitCall.toolUseId === SYSTEM_FORCED_SUBMIT_TOOL_USE_ID
    ? 'system_fallback' as const
    : 'researcher' as const;
  // P0-3（BEV-368 §8.5 落库路径之一）：模型随 submit_answer 提交的 Evidence Assessment 若判
  // sufficient_*，随本次 answer_pending 落 closureReason=semantic_sufficient——系统代提交
  // 从不携带 assessment，args.assessment 恒解析失败，closureReason 恒 undefined，不受影响。
  const assessment = parseEvidenceAssessment(args.assessment);
  const closureReason = assessment && isSufficientVerdict(assessment.verdict)
    ? 'semantic_sufficient' as const
    : undefined;
  await deps.registry.markAnswerPending(sessionId, submissionOrigin, closureReason);
  emitRuntimeEvent(deps.eventSink, task, {
    type: 'research_answer_pending',
    coverage: args.coverage,
  }, deps.now);

  return {
    kind: 'answer_submitted',
    coverage: args.coverage,
    answerDraft: args.answerDraft,
    ...(args.limitations ? { limitations: args.limitations } : {}),
    // BEV-378 P0：引文依据随草稿透传给作答闸门验真。缺省（旧 transcript 重放/模型漏给）
    // 时不在这里报错——闸门会判 quote_missing 并走 repair，收口路径保持单一。
    ...(args.citationQuotes ? { citationQuotes: args.citationQuotes } : {}),
    researchSessionId: sessionId,
  };
}

/**
 * forced 轮、无 submit_answer：一律不执行，全部拒绝为 research_closure_only（BEV-368 事故 A）。
 * 与 landSubmitAnswer 的兄弟拒绝同构，只是拒因不同、且没有"幸存的 submit_answer"。
 */
async function landForcedClosureOnly(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  turnIndex: number,
  withOrdinal: OrdinalCall[],
  workToolUseIds: Set<string>,
): Promise<number> {
  const { deps, task } = ctx;
  const sessionId = session.researchSessionId;

  const dropped = withOrdinal.filter(c => workToolUseIds.has(c.toolUseId));
  for (const call of dropped) {
    await writeRejection(deps, sessionId, turnIndex, call, 'research_closure_only');
  }
  if (dropped.length > 0) {
    emitRuntimeEvent(deps.eventSink, task, {
      type: 'research_turn_violation',
      violation: 'closure_only_tool_dropped',
      dropped: dropped.length,
    }, deps.now);
  }
  return 0;
}

/** 无 submit_answer：落地 begin_research 确认 / 执行检索 / 拒绝未知工具，循环继续 */
async function landResearchCalls(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  turnIndex: number,
  withOrdinal: OrdinalCall[],
  workToolUseIds: Set<string>,
): Promise<{ newCandidates: number; selfAssessedSufficient: boolean }> {
  const { deps, task, signal } = ctx;
  const sessionId = session.researchSessionId;
  let newCandidates = 0;
  let selfAssessedSufficient = false;

  const beginResearchCall = withOrdinal.find(c => c.tool === 'begin_research');
  if (beginResearchCall && workToolUseIds.has(beginResearchCall.toolUseId)) {
    const content = buildBeginResearchToolResult({
      scopeLabels: scopeLabelsOf(session.contract.resolvedScope),
      sourceConstraint: session.contract.sourceConstraint,
      budget: session.budgetLimits,
    });
    await upsertAndTrace(deps, sessionId, {
      kind: 'tool_result',
      turnIndex,
      ordinal: beginResearchCall.ordinal,
      toolUseId: beginResearchCall.toolUseId,
      content,
    });
  }

  // search_books/search_web/read_page 共用同一批 executeSearchTurn 调用：并发上限计数
  // 三者共享（见 toolExecutor.ts 文件头注释），read_page 走它自己的门禁（tools/readPage.ts），
  // 不经检索七道闸。
  const pendingSearchCalls = withOrdinal.filter(
    c => (c.tool === 'search_books' || c.tool === 'search_web' || c.tool === 'read_page')
      && workToolUseIds.has(c.toolUseId),
  );
  if (pendingSearchCalls.length > 0) {
    for (const call of pendingSearchCalls) {
      emitRuntimeEvent(deps.eventSink, task, {
        type: 'research_tool_started',
        tool: call.tool,
        summary: summaryOf(call),
      }, deps.now);
    }
    const results = await executeSearchTurn(
      {
        session,
        turnIndex,
        calls: pendingSearchCalls.map(c => ({
          toolUseId: c.toolUseId,
          tool: c.tool as 'search_books' | 'search_web' | 'read_page',
          input: c.input,
          ...(c.argumentError ? { argumentError: c.argumentError } : {}),
          ordinal: c.ordinal,
        })),
        signal,
      },
      deps.toolExecutor,
    );
    selfAssessedSufficient = selfAssessedSufficientAmong(pendingSearchCalls, results);
    for (let i = 0; i < pendingSearchCalls.length; i += 1) {
      const call = pendingSearchCalls[i];
      const result = results[i];
      newCandidates += result.candidates.length;
      await upsertAndTrace(deps, sessionId, {
        kind: 'tool_result',
        turnIndex,
        ordinal: call.ordinal,
        toolUseId: call.toolUseId,
        content: renderSearchToolResult(result),
        ...(result.status === 'failed' || result.status === 'rejected' ? { isError: true } : {}),
        ...(result.rejection ? { errorCode: result.rejection.code } : {}),
      });
      emitRuntimeEvent(deps.eventSink, task, {
        type: 'research_tool_finished',
        tool: call.tool,
        status: result.status,
        summary: summaryOf(call),
        hits: result.candidates.length,
      }, deps.now);
    }
  }

  const unknownCalls = withOrdinal.filter(
    c => !KNOWN_RESEARCH_TOOLS.has(c.tool) && workToolUseIds.has(c.toolUseId),
  );
  for (const call of unknownCalls) {
    await writeRejection(deps, sessionId, turnIndex, call, 'unknown_tool');
  }
  if (unknownCalls.length > 0) {
    emitRuntimeEvent(deps.eventSink, task, {
      type: 'research_turn_violation',
      violation: 'unknown_tool',
      dropped: unknownCalls.length,
    }, deps.now);
  }

  return { newCandidates, selfAssessedSufficient };
}

export async function landTurn(input: LandTurnInput): Promise<LandResult> {
  const { ctx, session, turnIndex, text, fullToolCalls, workToolUseIds, forced = false } = input;
  const sessionId = session.researchSessionId;

  await upsertAndTrace(ctx.deps, sessionId, {
    kind: 'assistant',
    turnIndex,
    ordinal: 0,
    ...(text ? { text } : {}),
    toolCalls: fullToolCalls,
  });

  const withOrdinal = withOrdinals(fullToolCalls);
  const submitCall = withOrdinal.find(c => c.tool === 'submit_answer');

  if (submitCall) {
    const siblings = withOrdinal.filter(c => c.toolUseId !== submitCall.toolUseId);
    const outcome = await landSubmitAnswer(ctx, session, turnIndex, submitCall, siblings, workToolUseIds);
    return outcome;
  }

  if (forced) {
    const newCandidates = await landForcedClosureOnly(ctx, session, turnIndex, withOrdinal, workToolUseIds);
    return { kind: 'continue', newCandidates, selfAssessedSufficient: false };
  }

  const result = await landResearchCalls(ctx, session, turnIndex, withOrdinal, workToolUseIds);
  return { kind: 'continue', ...result };
}
