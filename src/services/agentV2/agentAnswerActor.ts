/**
 * agentAnswerActor.ts — agent 循环的接线层（硬切阶段 4）
 *
 * investigate 分支的唯一 actor：把冻结任务包交给 agent 驱动器跑完一整轮「检索 → 作答」，
 * 再把驱动器的结构化事件翻成既有 runtime 事件（进度 UI / trace 消费方零改动），最后把答案
 * 正文里的 [[cite:src_N]] 晋升成 Evidence 并渲染成 FinalAnswer。
 *
 * 与旧 research + Gate + Compose + Repair + Finalize 五段链的关系：那五段全部塌缩进这里的
 * 一个幂等 operation（`taskId:agent:probeAttempt`）。中途没有第二个模型环节，因此也没有
 * 「Gate 判失败 → 修一次 → 再判」这类跨状态往返——护栏在驱动器内，出口校验只打标不拦截。
 */

import {
  assertFinalAnswer,
  assertProbeDecision,
  parseRef,
  type AgentBlocked,
  type EvidenceV2Record,
  type FinalAnswer,
  type FrozenTask,
  type ResourceDescriptor,
  type TranscriptEntry,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import { emitRuntimeEvent } from './runtimeEvents';
import { registryStore, conversationStore } from './persistence';
import { closeAgentSession, ensureAgentSession } from './agent/agentSession';
import { assembleTaskPacket, type AgentBookRef, type AgentQaPair } from './agent/contextAssembly';
import type { AgentGuardEvent } from './agent/guards';
import type { AgentRunEvent } from './agent/agentDriver';
import { resolveResources, searchableBookIds } from './research/resourceResolver';
import { validateAndPromoteCitations } from './research/citationPromotion';
import { normalizeCitationMarkers } from './answer/citations';
import { renderFinalAnswerV2 } from './answer/renderAnswerV2';
import { fetchChunkSentences } from '../citationLocator';
import { traceV2AgentLoop, traceV2AnswerFinalize, traceV2Transcript } from './traceAdapter';
import { normalizeBlockedReasonCode } from './recovery';
import type { AgentWorkflowServices } from './services';
import { taskFor, withPhaseEvents, type WorkflowActorInput } from './workflowActorShared';

/** 护栏收口（区别于 dedup 拦截）：命中即本次交付按 partial 计，并在正文末尾附一行说明 */
const CLOSURE_GUARD_KINDS: ReadonlySet<AgentGuardEvent['kind']> = new Set([
  'budget_exhausted',
  'round_exhausted',
  'page_reads_exhausted',
  'token_cap',
]);

/**
 * 触顶说明（方案 §2.6）：不区分是轮数、检索次数还是 token 触顶——那是内部实现细节；
 * 用户需要的只是「资料可能不完整」这个信号，所以统一一句轻量说明，不做醒目警告。
 */
const CLOSURE_NOTE = '（本次检索达到上限，以上基于已获取的资料作答。）';

/** 驱动器返回 error 形状（模型调用彻底失败）时抛它，由状态机路由到 blocking */
export class AgentRunBlockedError extends Error {
  readonly blocked: AgentBlocked;

  constructor(message: string, reasonCode: string) {
    super(message);
    this.name = 'AgentRunBlockedError';
    this.blocked = {
      reasonCode: normalizeBlockedReasonCode(reasonCode),
      message,
      // 模型调用失败是瞬时故障，重试有意义——「重新回答」按钮据此出现
      retryable: true,
    };
  }
}

export function isAgentRunBlocked(error: unknown): error is AgentRunBlockedError {
  return error instanceof AgentRunBlockedError;
}

/** 冻结契约的范围 → 本次可检索的书（已过滤索引态） */
async function booksFor(task: FrozenTask): Promise<AgentBookRef[]> {
  const scope = task.contract.resolvedScope;
  const resources: ResourceDescriptor[] = await resolveResources({
    targets: scope.status === 'resolved' ? scope.targets : [],
    ...(task.request.focus ? { focus: task.request.focus } : {}),
  });
  const searchable = new Set(searchableBookIds(resources));
  const books: AgentBookRef[] = [];
  for (const resource of resources) {
    const parsed = parseRef(resource.ref);
    // 章节 ref 归到所属书：语义检索的粒度是书，同 searchableBookIds 的口径
    if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) continue;
    if (!searchable.has(parsed.id) || books.some(book => book.bookId === parsed.id)) continue;
    books.push({ bookId: parsed.id, title: resource.label });
  }
  return books;
}

/**
 * 最近一轮问答对。本轮的 user 消息在 appEntry 里先于任务启动就已落库，按 id 剔除；
 * 老数据/评测路径可能没有 userMessageId，所以还要从尾部倒着找最后一条 assistant——
 * 只按「最后两条」取会把用户刚问的这句话当成「上一轮的问题」，或者干脆取不到对。
 */
async function lastQaPairFor(task: FrozenTask): Promise<AgentQaPair | undefined> {
  const turns = (await conversationStore.loadRecentTurns(task.request.conversationId, 6))
    .filter(turn => turn.messageId !== task.request.userMessageId);
  const answerIndex = turns.map(turn => turn.role).lastIndexOf('assistant');
  const question = answerIndex > 0 ? turns[answerIndex - 1] : undefined;
  if (!question || question.role !== 'user') return undefined;
  return { question: question.content, answer: turns[answerIndex].content };
}

export function createAgentAnswerActor(services: AgentWorkflowServices) {
  const now = services.now ?? (() => new Date().toISOString());

  return {
    agentRun: async (input: WorkflowActorInput, signal: AbortSignal): Promise<FinalAnswer> => {
      const task = await taskFor(services, input.taskId);
      const probeOp = await services.repository.loadOperation(
        operationId(task.taskId, 'probe', input.probeAttempt),
      );
      if (probeOp?.status !== 'completed') throw new Error('Agent run requires a completed probe decision');
      assertProbeDecision(probeOp.result);
      const decision = probeOp.result;
      if (decision.kind !== 'investigate') throw new Error('Agent run requires investigate decision');
      const driver = services.agentDriver;
      if (!driver) throw new Error('agentDriver service is not configured for investigate tasks');

      const session = await ensureAgentSession({
        taskId: task.taskId,
        conversationId: task.request.conversationId,
        contract: task.contract,
      });
      const books = await booksFor(task);
      const lastQaPair = await lastQaPairFor(task);
      // 显式 book_only 与 Probe 推断的软偏好在 SourceConstraint 里没有区分位（protocol/shared.ts
      // 只有四个 mode）。从简：约束存在即按硬政策处理（联网工具不进工具列表）；有书可搜、又没被
      // 要求必须联网时给一条软偏好措辞，让模型先翻书。协议加上显式位之后这里直接读那一位。
      const webAllowed = task.contract.sourceConstraint.mode !== 'book_only';
      const softBookPreference = webAllowed
        && books.length > 0
        && task.contract.sourceConstraint.mode !== 'web_required';
      const packet = assembleTaskPacket({
        resolvedQuestion: task.contract.resolvedQuestion ?? decision.resolvedQuestion,
        books,
        ...(lastQaPair ? { lastQaPair } : {}),
        policy: { webAllowed },
        researchSessionId: session.researchSessionId,
        conversationId: task.request.conversationId,
      });

      const emit = (event: Parameters<typeof emitRuntimeEvent>[2]) =>
        emitRuntimeEvent(services.eventSink, task, event, now);

      const id = operationId(task.taskId, 'agent', input.probeAttempt);
      return withPhaseEvents(services, task, 'research', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'research',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: async () => {
          emit({
            type: 'research_loop_started',
            scopeSummary: books.length > 0
              ? books.map(book => `《${book.title}》`).join('、')
              : '无可检索的书（仅联网）',
          });
          const result = await driver.run({
            packet,
            softBookPreference,
            onEvent: event => adaptDriverEvent(event, session.researchSessionId, emit),
            onAnswerDelta: chunk => emit({ type: 'answer_stream', chunk }),
            onToolStarted: (tool, argsJson) => emit({
              type: 'research_tool_started',
              tool,
              summary: summarizeToolArgs(argsJson),
            }),
            signal,
          });

          if (result.kind === 'error') {
            await closeAgentSession(session.researchSessionId, 'blocked');
            // 不落 completed operation：这次没有交付物，重放要重跑，不是回放一份空壳
            throw new AgentRunBlockedError(
              result.message ?? '检索中断，未能完成本次研究。',
              'research_failed',
            );
          }

          const forced = result.guardEvents.some(event => CLOSURE_GUARD_KINDS.has(event.kind));
          const coverage = forced ? 'partial' : 'complete';
          const answerDraft = normalizeCitationMarkers(result.answerText)
            + (forced ? `\n\n${CLOSURE_NOTE}` : '');
          const promotion = await validateAndPromoteCitations(
            {
              sessionId: session.researchSessionId,
              conversationId: task.request.conversationId,
              contract: session.contract,
              answerDraft,
            },
            {
              candidateByAlias: registryStore.candidateByAlias,
              evidenceByCandidateRef: registryStore.evidenceByCandidateRef,
              insertEvidenceV2: registryStore.insertEvidenceV2,
              chunkSentences: fetchChunkSentences,
            },
            // 出口软校验（方案 §2.5）：引用问题只打标不拦截，能晋升的照常晋升——
            // 引用对不上绝不该让用户拿不到答案。
            { soft: true },
          );
          // soft 下 issues 不阻断交付，但被剥掉的角标只有这里看得到（正文里那条引用会
          // 原样留着一个没有出处的标记，晋升侧无声丢弃）
          traceV2AgentLoop(session.researchSessionId, {
            stage: 'citation_promotion',
            promoted: promotion.citations.length,
            issues: promotion.issues.map(issue => ({
              alias: issue.alias,
              code: issue.code,
              message: issue.message,
            })),
          });
          const evidenceByCandidateRef = new Map<string, EvidenceV2Record>();
          for (const citation of promotion.citations) {
            const evidence = await registryStore.evidenceByCandidateRef(
              session.researchSessionId,
              citation.candidateRef,
            );
            if (evidence) evidenceByCandidateRef.set(citation.candidateRef, evidence);
          }
          const finalAnswer = renderFinalAnswerV2({
            answerDraft,
            coverage,
            citations: promotion.citations,
            evidenceByCandidateRef,
          });
          traceV2AnswerFinalize(session.researchSessionId, {
            destination: 'finalize',
            coverage: finalAnswer.coverage,
            answerBody: finalAnswer.body,
          });
          await closeAgentSession(session.researchSessionId, forced ? 'partial' : 'completed');
          return finalAnswer;
        },
      }));
    },
  };
}

/** 工具参数摘要：进度文案只展示 query / url，不外泄完整参数对象 */
function summarizeToolArgs(argsJson: string): string {
  try {
    const parsed: unknown = JSON.parse(argsJson || '{}');
    if (typeof parsed !== 'object' || parsed === null) return '';
    const args = parsed as Record<string, unknown>;
    const value = args.query ?? args.url;
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

/**
 * 驱动器事件 → runtime 事件 + trace。事件 schema 一律不动：进度 UI（appEntry
 * progressEventFrom）与评测采集器读的还是原来那几个 kind，只是发射点换了人。
 *
 * 轮次口径：驱动器的 round 从 1 起，runtime 的 turnIndex 从 0 起（progressEventFrom 会 +1
 * 展示），这里减一对齐，不改事件语义。
 */
function adaptDriverEvent(
  event: AgentRunEvent,
  researchSessionId: string,
  emit: (event: Parameters<typeof emitRuntimeEvent>[2]) => void,
): void {
  switch (event.type) {
    case 'round_started':
      emit({ type: 'research_turn_started', turnIndex: event.round - 1 });
      break;
    case 'model_call': {
      const entry: TranscriptEntry = {
        kind: 'assistant',
        turnIndex: event.round - 1,
        ordinal: 0,
        toolCalls: event.decision.kind === 'tool_calls'
          ? event.decision.calls.map((call, index) => ({
              toolUseId: `agent_${event.round}_${index}`,
              tool: call.name,
              input: { args: call.args },
            }))
          : [],
      };
      traceV2Transcript(researchSessionId, entry);
      break;
    }
    case 'tool_result':
      emit({
        type: 'research_tool_finished',
        tool: event.tool,
        status: event.resultCount > 0 ? 'ok' : 'empty',
        summary: summarizeToolArgs(event.args),
        hits: event.resultCount,
      });
      traceV2Transcript(researchSessionId, {
        kind: 'tool_result',
        turnIndex: event.round - 1,
        ordinal: 1,
        toolUseId: `agent_${event.round}_${event.tool}`,
        content: event.evidenceAliases.join('、'),
      });
      break;
    case 'guard':
      if (CLOSURE_GUARD_KINDS.has(event.kind)) {
        emit({ type: 'research_forced_closure', reason: event.kind, turnIndex: event.round - 1 });
      }
      // dedup 拦截没有对应的 runtime 事件（进度 UI 不该展示「这次调用被去重吞了」），
      // 但它是「模型原地打转」的唯一证据，落 trace
      traceV2AgentLoop(researchSessionId, {
        stage: 'guard',
        kind: event.kind,
        detail: event.detail,
        round: event.round,
      });
      break;
    case 'exit_check':
      traceV2AgentLoop(researchSessionId, { stage: 'exit_check', ...event.result });
      break;
    case 'final':
      traceV2AgentLoop(researchSessionId, {
        stage: 'final',
        status: event.kind,
        rounds: event.rounds,
        usageTotal: event.usageTotal,
        ...(event.message ? { message: event.message } : {}),
      });
      break;
    default:
      break;
  }
}
