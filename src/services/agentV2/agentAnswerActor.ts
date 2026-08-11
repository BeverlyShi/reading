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
  isValidatedExplicitConversationConstraint,
  isValidatedPriorAnswer,
  parseRef,
  type AgentBlocked,
  type FinalAnswer,
  type FrozenTask,
  type ResourceDescriptor,
  type RollingSummary,
  type TranscriptEntry,
} from './protocol';
import { annotateEnvSwitches, environmentTagOf } from './conversationEnv';
import { operationId, runIdempotentOperation } from './operation';
import { emitRuntimeEvent } from './runtimeEvents';
import { registryStore, conversationStore, summaryStore } from './persistence';
import { closeAgentSession, ensureAgentSession } from './agent/agentSession';
import type { AgentBookRef, AgentQaPair, AgentRecalledMemories } from './agent/contextAssembly';
import { buildAgentRunPlan } from './agent/runPlan';
import { LIBRARY_LIST_LIMIT } from './agent/agentSystemPrompt';
import { isSummaryUsable, trimRecentTurns } from './context/probeContext';
import { TOKEN_BUDGET } from './tokens';
import { SEARCH_BOOK, SEARCH_WEB } from './agent/tools';
import type { AgentRunEvent } from './agent/agentDriver';
import type { FrozenTaskPacket } from './agent/contextAssembly';
import { listLibraryResources, resolveResources, searchableBookIds } from './research/resourceResolver';
import { CLOSURE_GUARD_KINDS, finalizeAgentAnswer } from './answer/finalizeAgentAnswer';
import { fetchChunkSentences } from '../citationLocator';
import { traceV2AgentLoop, traceV2AnswerFinalize, traceV2Transcript } from './traceAdapter';
import { normalizeBlockedReasonCode } from './recovery';
import type { AgentWorkflowServices } from './services';
import { taskFor, withPhaseEvents, type WorkflowActorInput } from './workflowActorShared';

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

/**
 * 本次可检索的书 = 环境相关书 ∪ 全库可检索书（C.1）。
 *
 * 两段式的理由：范围判断内化进 agent 之后，焦点派生的那几本只是「用户此刻在看什么」的
 * 线索，不再是检索的边界——书架上其余的书必须同样在取值域里，模型才可能在读 A 时去搜 B。
 * 焦点书排在前面（模型看清单时的第一眼），全库清单按最近阅读倒序补在后面，重复的由
 * assembleTaskPacket 按 bookId 去重。
 */
async function booksFor(task: FrozenTask): Promise<{ books: AgentBookRef[]; libraryOmitted: number }> {
  const scope = task.contract.resolvedScope;
  const resources: ResourceDescriptor[] = await resolveResources({
    targets: scope.status === 'resolved' ? scope.targets : [],
    ...(task.request.focus ? { focus: task.request.focus } : {}),
  });
  const searchable = new Set(searchableBookIds(resources));
  const books: AgentBookRef[] = [];
  const push = (book: AgentBookRef) => {
    const existing = books.find(known => known.bookId === book.bookId);
    // 焦点书先入列但没有作者（范围 ref 只带书名标签），全库清单补得上就补上
    if (existing) {
      if (!existing.author && book.author) existing.author = book.author;
      return;
    }
    books.push(book);
  };
  for (const resource of resources) {
    const parsed = parseRef(resource.ref);
    // 章节 ref 归到所属书：语义检索的粒度是书，同 searchableBookIds 的口径
    if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) continue;
    if (!searchable.has(parsed.id)) continue;
    push({ bookId: parsed.id, title: resource.label });
  }

  const library = await listLibraryResources(LIBRARY_LIST_LIMIT);
  for (const resource of library.resources) {
    const parsed = parseRef(resource.ref);
    if (!parsed || parsed.kind !== 'book') continue;
    push({
      bookId: parsed.id,
      title: resource.label,
      ...(resource.author ? { author: resource.author } : {}),
    });
  }
  return { books, libraryOmitted: library.omitted };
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

/**
 * 会话记忆 → 冻结包的召回槽（Probe 旁路后摘要断链的修复）。
 *
 * Probe 旁路（probe/probeBypass.ts）之后 loadProbeContext 不再被调用，滚动摘要与近期原文
 * 就没有了注入点，agent 只看得到 lastQaPairFor 取的那一对问答——「你刚才说的第二点」这类
 * 隔了几轮的追问必然落空。这里把两者按 probe 时代的同一套判据取回来：摘要只认 isSummaryUsable
 * （current + schema 匹配 + 结构完整），近期原文按 TOKEN_BUDGET.recentMax 用 trimRecentTurns 截断。
 *
 * 本轮的 user 消息在 appEntry 里先于任务启动就已落库，按 id 剔除——它已经作为
 * resolvedQuestion 单独注入，留在记忆里就是双份。
 *
 * 回灌前按 env 列插入环境切换标注（conversationEnv.annotateEnvSwitches）：会话键全局唯一
 * 之后，二十轮旧对话逐字回灌时模型看不出「用户已经换了主题」，「这个主题」只能落回旧书。
 */
async function recalledMemoriesFor(task: FrozenTask): Promise<AgentRecalledMemories> {
  const conversationId = task.request.conversationId;
  const [turnsRaw, summary] = await Promise.all([
    conversationStore.loadRecentTurns(conversationId, 20),
    summaryStore.loadRollingSummary(conversationId),
  ]);
  const turns = task.request.userMessageId
    ? turnsRaw.filter(turn => turn.messageId !== task.request.userMessageId)
    : turnsRaw;
  const currentEnv = environmentTagOf(task.request.focus);
  const usableSummary = isSummaryUsable(summary) ? summary : undefined;
  // 摘要生成时的环境从它覆盖到的那条消息回查：环境挂在消息上，摘要自身没有这一位
  const summaryEnv = usableSummary
    ? await conversationStore.loadMessageEnv(conversationId, usableSummary.coveredThroughMessageId)
    : undefined;
  const summaryText = usableSummary
    ? summaryDigest(usableSummary, { envChanged: Boolean(summaryEnv) && summaryEnv !== currentEnv })
    : undefined;
  return {
    ...(summaryText ? { summaryText } : {}),
    recentTurns: annotateEnvSwitches(
      trimRecentTurns(turns, TOKEN_BUDGET.recentMax)
        .map(turn => ({ role: turn.role, content: turn.content, ...(turn.env ? { env: turn.env } : {}) })),
      currentEnv,
    ),
  };
}

/**
 * 摘要的安全投影文本（口径同 probe/payload.ts summaryBlock）：版本 / 哈希 / 覆盖指针不外泄，
 * activeGoal 明确改名 historicalGoal（不能与本轮问题争夺「当前目标」），约束与旧回答只出
 * 已验证条目。指代索引 referents 一并带上——「第二点」「那本书」正是靠它落到具体对象。
 *
 * envChanged（本轮环境与摘要生成时的环境不同）时剥掉 historicalGoal 与 referents：这两项
 * 是把指代拉向旧对象的力量本身，用户已经换到新主题时它们只会让「这个主题」继续落回旧书；
 * 事实性的 priorAnswers 保留（换主题不会让「上次答过什么」变成假的）。
 */
function summaryDigest(summary: RollingSummary, opts?: { envChanged?: boolean }): string {
  const { activeGoal, constraints, priorAnswers, referents, ...rest } = summary.state;
  const envChanged = opts?.envChanged ?? false;
  const projection = {
    ...rest,
    ...(envChanged ? {} : { referents }),
    ...(activeGoal && !envChanged ? { historicalGoal: activeGoal } : {}),
    constraints: constraints.filter(isValidatedExplicitConversationConstraint),
    priorAnswers: priorAnswers.filter(isValidatedPriorAnswer).map(answer => ({
      messageRef: answer.messageRef,
      summary: answer.summary,
      evidenceIds: answer.evidenceIds,
      limitations: answer.limitations,
    })),
  };
  return JSON.stringify(projection);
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
      const { books, libraryOmitted } = await booksFor(task);
      const lastQaPair = await lastQaPairFor(task);
      const recalledMemories = await recalledMemoriesFor(task);
      const { packet, softBookPreference } = buildAgentRunPlan({
        resolvedQuestion: task.contract.resolvedQuestion ?? decision.resolvedQuestion,
        books,
        ...(task.request.focus ? { focus: task.request.focus } : {}),
        libraryOmitted,
        ...(lastQaPair ? { lastQaPair } : {}),
        recalledMemories,
        sourceConstraintMode: task.contract.sourceConstraint.mode,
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
          const onDriverEvent = createDriverEventAdapter(packet, session.researchSessionId, emit);
          const result = await driver.run({
            packet,
            softBookPreference,
            onEvent: onDriverEvent,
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

          const { finalAnswer, promotion, coverage } = await finalizeAgentAnswer(
            {
              researchSessionId: session.researchSessionId,
              conversationId: task.request.conversationId,
              contract: session.contract,
              answerText: result.answerText,
              guardEvents: result.guardEvents,
            },
            {
              candidateByAlias: registryStore.candidateByAlias,
              evidenceByCandidateRef: registryStore.evidenceByCandidateRef,
              insertEvidenceV2: registryStore.insertEvidenceV2,
              chunkSentences: fetchChunkSentences,
            },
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
          traceV2AnswerFinalize(session.researchSessionId, {
            destination: 'finalize',
            coverage: finalAnswer.coverage,
            answerBody: finalAnswer.body,
          });
          await closeAgentSession(session.researchSessionId, coverage === 'partial' ? 'partial' : 'completed');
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
 * 第一轮工具调用暴露出来的检索范围（C.3）。
 *
 * 范围判断内化进 prompt 之后，「模型到底决定搜哪几本」只有第一轮的 tool_calls 看得出来——
 * 这里读那一轮的参数拼展示串，零额外模型调用。不传 bookId = 在全部可检索的书内搜，不拼
 * 四十个书名（书单进不了一行副标题，也不是用户想看的信息）。
 */
function scopeSummaryOf(
  calls: ReadonlyArray<{ name: string; args: string }>,
  packet: FrozenTaskPacket,
): string {
  const titles: string[] = [];
  let allBooks = false;
  let web = false;
  for (const call of calls) {
    if (call.name === SEARCH_WEB) web = true;
    if (call.name !== SEARCH_BOOK) continue;
    const bookId = bookIdOf(call.args);
    if (!bookId) {
      allBooks = true;
      continue;
    }
    const title = `《${packet.bookTitles.get(bookId) ?? bookId}》`;
    if (!titles.includes(title)) titles.push(title);
  }
  const parts: string[] = [];
  if (allBooks) parts.push(`全部可检索的书（${packet.searchableBookIds.length} 本）`);
  else if (titles.length > 0) parts.push(titles.join('、'));
  if (web) parts.push('联网');
  return parts.join(' + ');
}

function bookIdOf(argsJson: string): string {
  try {
    const parsed: unknown = JSON.parse(argsJson || '{}');
    if (typeof parsed !== 'object' || parsed === null) return '';
    const bookId = (parsed as Record<string, unknown>).bookId;
    return typeof bookId === 'string' ? bookId.trim() : '';
  } catch {
    return '';
  }
}

/**
 * 驱动器事件 → runtime 事件的适配器（带一次性的范围外显）。
 *
 * 之所以要工厂而不是纯函数：research_scope_decided 每次运行只发一次，去重位得挂在这一次
 * 运行上。第一轮直接 final_answer（不调工具）时不发——那时没有「范围」这回事，三阶段卡
 * 靠 hasContent 推进，不会留白。
 */
export function createDriverEventAdapter(
  packet: FrozenTaskPacket,
  researchSessionId: string,
  emit: (event: Parameters<typeof emitRuntimeEvent>[2]) => void,
): (event: AgentRunEvent) => void {
  let scopeEmitted = false;
  return event => {
    if (
      !scopeEmitted
      && event.type === 'model_call'
      && event.round === 1
      && event.decision.kind === 'tool_calls'
    ) {
      const scopeSummary = scopeSummaryOf(event.decision.calls, packet);
      // 一个工具都认不出来时不发空事件：宁可退回 loop_started 的兜底文案
      if (scopeSummary) {
        scopeEmitted = true;
        emit({ type: 'research_scope_decided', scopeSummary });
      }
    }
    adaptDriverEvent(event, researchSessionId, emit);
  };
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
