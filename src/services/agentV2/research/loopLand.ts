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
 * 非 forced 的搜索调用只负责追加研究结果；即使旧 transcript 或绕过 tool schema 的模型输出在
 * 旧 transcript 的搜索 assessment 里携带 sufficient_*，也不会由落地层推导强制收口。最终充分性只由
 * submit_answer 表达；预算、no-progress 等机械 guard 的强制收口语义不变。
 *
 * 阶段 3（方案 §3.5）：canonical progress 的唯一写入者是受校验的 Gate 判定——它由 loopDriver
 * 交给 landTurn，随本轮 assistant 记录一起落库（LandTurnInput.gateAssessment）。
 * landProgressUpdates 保留原样但**新运行不再有调用方**（工具面已删 update_research_progress，
 * 见 toolDefinitions.ts）：旧 transcript 的恢复重放仍要走它，删掉就等于让老会话恢复时报
 * unknown_tool（§3.12 第 5 条）。
 */

import {
  assertSubmitAnswerArgs,
  isSufficientVerdict,
  ProtocolValidationError,
  type GateAssessmentRecord,
  type PackageTrigger,
  type ResearchProgress,
  type ResearchSessionV2,
  type ResearcherLoopOutcome,
  type ResolvedScope,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../protocol';
import { buildResearchOutcome } from './researchOutcome';
import {
  deriveEntranceAssessment,
  parseEvidenceAssessment,
} from './evidenceAssessment';
import {
  allRequiredProgressSupported,
  applyResearchProgressUpdate,
  applyProgressProposal,
  deriveResearchProgress,
  parseResearchProgressUpdate,
} from './researchProgress';
import { emitRuntimeEvent } from '../runtimeEvents';
import { traceV2Transcript } from '../traceAdapter';
import { renderSearchToolResult, renderStructuredRejection } from './loopMessages';
import { buildBeginResearchToolResult } from './toolDefinitions';
import { executeSearchTurn } from './toolExecutor';
import { GENERIC_REJECTION_MESSAGES } from './tools/toolGate';
import { submissionOriginForToolUseId, type LoopCtx, type ResearcherLoopDeps } from './loopTypes';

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

const KNOWN_RESEARCH_TOOLS = new Set([
  'search_books', 'search_web', 'read_page', 'submit_answer', 'begin_research', 'update_research_progress',
]);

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
  /**
   * 阶段 3（§3.5）：本轮 Gate 对当前 Evidence Revision 的受校验判定，随 assistant 记录一起落库，
   * 之后 canonical progress 只从这批记录重算。三个写入场景（见 loopDriver.mainLoop）：代码
   * 合成的取证轮、Gate 判足后的提交轮、以及意图无法映射时的换向轮——都是
   * 「本轮判过一次」的同一件事，不按轮型分叉。resume 补执行时由调用方从已落库的 assistant
   * 记录原样带回，避免 upsert 覆盖时把它抹掉。
   */
  gateAssessment?: GateAssessmentRecord;
  /**
   * 阶段 4 WP-12（§3.8 退出矩阵）：本次收口属于矩阵的哪一行。由调用方按它自己掌握的事实给出
   * （loopDriver：PACKAGE_COMPLETE→gate_sufficient、PACKAGE_PARTIAL→guard_limit、
   * systemForcedSubmit→协议失败 protocol_fallback / 收口失败升级 guard_limit）；缺省时
   * landSubmitAnswer 按本轮 forced 推断（resume 补执行只剩这一条事实）。
   */
  packageTrigger?: PackageTrigger;
}

export type LandResult =
  | {
      kind: 'continue';
      newCandidates: number;
    }
  | ResearcherLoopOutcome;

type OrdinalCall = TranscriptToolCall & { ordinal: number };

function withOrdinals(calls: TranscriptToolCall[]): OrdinalCall[] {
  return calls.map((call, i) => ({ ...call, ordinal: i + 1 }));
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
  code: 'unknown_tool' | 'research_ended' | 'research_closure_only' | 'invalid_progress_update'
    | 'multiple_progress_updates' | 'progress_search_required' | 'progress_submit_required',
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

async function landProgressUpdates(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  turnIndex: number,
  calls: OrdinalCall[],
  workToolUseIds: Set<string>,
): Promise<void> {
  const pending = calls.filter(call => call.tool === 'update_research_progress'
    && workToolUseIds.has(call.toolUseId));
  if (pending.length === 0) return;
  if (calls.filter(call => call.tool === 'update_research_progress').length > 1) {
    for (const call of pending) {
      await writeRejection(ctx.deps, session.researchSessionId, turnIndex, call, 'multiple_progress_updates');
    }
    return;
  }

  const call = pending[0];
  const transcript = await ctx.deps.transcript.loadTranscript(session.researchSessionId);
  const knownAliases = await ctx.deps.registry.knownAliasOrdinals?.(session.researchSessionId) ?? new Set<number>();
  const prior = deriveResearchProgress(transcript, knownAliases);
  const update = parseResearchProgressUpdate(call.input);
  const transition = prior && update
    ? applyResearchProgressUpdate(prior, update, knownAliases, turnIndex)
    : undefined;
  if (!transition?.ok) {
    await writeRejection(ctx.deps, session.researchSessionId, turnIndex, call, 'invalid_progress_update');
    return;
  }
  if (calls.some(item => item.tool === 'submit_answer') || allRequiredProgressSupported(transition.progress)) {
    await writeRejection(ctx.deps, session.researchSessionId, turnIndex, call, 'progress_submit_required');
    return;
  }
  const openGapIds = new Set(transition.progress.answerDimensions
    .filter(dimension => dimension.necessity === 'required' && dimension.status === 'missing')
    .map(dimension => dimension.id));
  const hasOpenGapSearch = calls.some(item => (item.tool === 'search_books' || item.tool === 'search_web')
    && workToolUseIds.has(item.toolUseId)
    && typeof item.input.gapId === 'string'
    && openGapIds.has(item.input.gapId.trim()));
  if (!hasOpenGapSearch) {
    await writeRejection(ctx.deps, session.researchSessionId, turnIndex, call, 'progress_search_required');
    return;
  }
  await upsertAndTrace(ctx.deps, session.researchSessionId, {
    kind: 'tool_result',
    turnIndex,
    ordinal: call.ordinal,
    toolUseId: call.toolUseId,
    content: 'status: ok\nresearch progress updated',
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
  forced: boolean,
  gateAssessment?: GateAssessmentRecord,
  packageTrigger?: PackageTrigger,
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
  // setSessionStatusV2(sessionId, 'answer_pending')。
  // WP-13：三条出口按 toolUseId 的确定性常量区分（submissionOriginForToolUseId）——系统代提交
  // 是 system_fallback，Runtime 判足/收口直出是 evidence_agent，模型自己调 submit_answer 是
  // legacy_researcher（落库字面量仍是 'researcher'，映射在 persistence/registrySessionStore.ts）。
  // 阶段 6 之后 legacy_researcher 只可能来自**历史 transcript 的恢复重放**：新运行不产生，
  // 落地层必须继续认得（§3.12 第 5 条）。
  const submissionOrigin = submissionOriginForToolUseId(submitCall.toolUseId);
  // P0-3（BEV-368 §8.5 落库路径之一）：模型随 submit_answer 提交的 Evidence Assessment 若判
  // sufficient_*，随本次 answer_pending 落 closureReason=semantic_sufficient——系统代提交
  // 从不携带 assessment，args.assessment 恒解析失败，closureReason 恒 undefined，不受影响。
  const assessment = parseEvidenceAssessment(args.assessment);
  const transcript = await deps.transcript.loadTranscript(sessionId);
  // WP-12：canonical progress 同时是 ResearchOutcome 的 supporting aliases 来源，故在分支外声明；
  // 系统代提交不重建它（那条路径本就不受 canonical 校验约束），outcome 退化用引文依据别名。
  let progress: ResearchProgress | undefined;
  if (submissionOrigin !== 'system_fallback') {
    const knownAliases = await deps.registry.knownAliasOrdinals?.(sessionId) ?? new Set<number>();
    progress = deriveResearchProgress(transcript, knownAliases);
    if (!progress) {
      throw new ProtocolValidationError('SubmitAnswerArgs', '无法从 begin_research 重建 canonical ResearchProgress');
    }
    if (assessment) {
      const transition = applyProgressProposal(progress, assessment, knownAliases, turnIndex);
      if (!transition.ok) {
        throw new ProtocolValidationError(
          'SubmitAnswerArgs',
          `assessment transition 违反 canonical ResearchProgress：${transition.issue.kind}`,
        );
      }
      progress = transition.progress;
    }
    if (forced) {
      const allSupported = allRequiredProgressSupported(progress);
      if (allSupported && args.coverage !== 'complete') {
        throw new ProtocolValidationError(
          'SubmitAnswerArgs',
          '强制收口时 canonical ResearchProgress 已完整支持，coverage 必须为 complete',
        );
      }
      if (!allSupported && args.coverage !== 'partial') {
        throw new ProtocolValidationError(
          'SubmitAnswerArgs',
          '强制收口时仍有开放缺口，coverage 必须为 partial',
        );
      }
      if (!allSupported) {
        const limitations = args.limitations ?? [];
        const uncovered = progress.answerDimensions.filter(dimension => dimension.necessity === 'required'
          && dimension.status !== 'supported'
          && !limitations.some(item => item.includes(dimension.id) || item.includes(dimension.label)));
        if (uncovered.length > 0) {
          throw new ProtocolValidationError(
            'SubmitAnswerArgs',
            `强制收口的 limitations 必须覆盖开放缺口：${uncovered.map(item => item.id).join(', ')}`,
          );
        }
      }
    }
    if (args.coverage === 'complete' && !allRequiredProgressSupported(progress)) {
      throw new ProtocolValidationError(
        'SubmitAnswerArgs',
        'coverage=complete 需要 canonical ResearchProgress 的全部 required 维度均为 supported',
      );
    }
  }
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
    // WP-12（§3.8）：结构化研究结果随 outcome 落 research operation，答案链据此附加
    // coverage/limitations 并路由 Risk Gate——Compose 不再自己判定这些事实。
    researchOutcome: buildResearchOutcome({
      args,
      submissionOrigin,
      ...(packageTrigger ? { packageTrigger } : {}),
      forced,
      ...(gateAssessment ? { assessment: gateAssessment } : {}),
      ...(progress ? { progress } : {}),
    }),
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
): Promise<{ newCandidates: number }> {
  const { deps, task, signal } = ctx;
  const sessionId = session.researchSessionId;
  let newCandidates = 0;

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
    const transcript = await deps.transcript.loadTranscript(sessionId);
    const entranceAssessment = deriveEntranceAssessment(transcript);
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
          // 阶段 5：动作出身随调用一起进执行层——门禁要按它区分「模型/Gate 发起的 gap 检索」
          // 与「Coverage Policy 合成的遍历检索」（后者不带 gap，不受 gap 闸约束）。
          ...(c.acquisition ? { acquisitionOrigin: c.acquisition.origin } : {}),
          ordinal: c.ordinal,
        })),
        ...(entranceAssessment ? { entranceAssessment } : {}),
        transcript,
        requireCanonicalProgress: true,
        signal,
      },
      deps.toolExecutor,
    );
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

  return { newCandidates };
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
    ...(input.gateAssessment ? { gateAssessment: input.gateAssessment } : {}),
  });

  const withOrdinal = withOrdinals(fullToolCalls);
  await landProgressUpdates(ctx, session, turnIndex, withOrdinal, workToolUseIds);
  const submitCall = withOrdinal.find(c => c.tool === 'submit_answer');

  if (submitCall) {
    const siblings = withOrdinal.filter(c => c.toolUseId !== submitCall.toolUseId
      && c.tool !== 'update_research_progress');
    const outcome = await landSubmitAnswer(
      ctx, session, turnIndex, submitCall, siblings, workToolUseIds, forced,
      input.gateAssessment, input.packageTrigger,
    );
    return outcome;
  }

  if (forced) {
    const newCandidates = await landForcedClosureOnly(ctx, session, turnIndex, withOrdinal, workToolUseIds);
    return { kind: 'continue', newCandidates };
  }

  const result = await landResearchCalls(ctx, session, turnIndex, withOrdinal, workToolUseIds);
  return { kind: 'continue', ...result };
}
