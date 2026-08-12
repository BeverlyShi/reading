/**
 * agentAnswerActor.ts — agent 循环的接线层（硬切阶段 4）
 *
 * 唯一执行 actor：把冻结任务包交给 agent 驱动器跑完一整轮「检索 → 作答」，
 * 再把驱动器的结构化事件翻成既有 runtime 事件（进度 UI / trace 消费方零改动），最后把答案
 * 正文里的 [[cite:src_N]] 晋升成 Evidence 并渲染成 FinalAnswer。
 *
 * 与旧 research + Gate + Compose + Repair + Finalize 五段链的关系：那五段全部塌缩进这里的
 * 一个幂等 operation（`taskId:agent:0`）。中途没有第二个模型环节，因此也没有
 * 「Gate 判失败 → 修一次 → 再判」这类跨状态往返——护栏在驱动器内，出口校验只打标不拦截。
 */

import {
  assertFinalAnswer,
  isValidatedExplicitConversationConstraint,
  isValidatedPriorAnswer,
  parseRef,
  type AgentBlocked,
  type FinalAnswer,
  type FrozenTask,
  type ResourceDescriptor,
  type RollingSummary,
  type SummaryReferent,
} from './protocol';
import { annotateEnvSwitches, environmentTagOf } from './conversationEnv';
import { operationId, runIdempotentOperation } from './operation';
import { emitRuntimeEvent } from './runtimeEvents';
import { registryStore, conversationStore, summaryStore } from './persistence';
import { closeAgentSession, ensureAgentSession } from './agent/agentSession';
import type { AgentBookRef, AgentQaPair, AgentRecalledMemories } from './agent/contextAssembly';
import { buildAgentRunPlan, webAllowedFor } from './agent/runPlan';
import { LIBRARY_LIST_LIMIT } from './agent/agentSystemPrompt';
import { isSummaryUsable, trimRecentTurns } from './context/conversationMemory';
import { resolveTaskScopeFor } from './context/taskScopeWiring';
import { createDriverEventAdapter, summarizeToolArgs } from './agentRunEventAdapter';
import { TOKEN_BUDGET } from './tokens';
import { listLibraryResources, resolveResources, searchableBookIds } from './research/resourceResolver';
import { finalizeAgentAnswer } from './answer/finalizeAgentAnswer';
import { fetchChunkSentences } from '../citationLocator';
import { traceV2AgentLoop, traceV2AnswerFinalize } from './traceAdapter';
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
 * 会话记忆 → 冻结包的召回槽。滚动摘要与近期原文都由 agent 直接读取：摘要只认 isSummaryUsable
 * （current + schema 匹配 + 结构完整），近期原文按 TOKEN_BUDGET.recentMax 用 trimRecentTurns 截断。
 *
 * 本轮的 user 消息在 appEntry 里先于任务启动就已落库，按 id 剔除——它已经作为
 * 最后一条 user message 单独注入，留在记忆里就是双份。
 *
 * 回灌前按 env 列插入环境切换标注（conversationEnv.annotateEnvSwitches）：会话键全局唯一
 * 之后，二十轮旧对话逐字回灌时模型看不出「用户已经换了主题」，「这个主题」只能落回旧书。
 *
 * 顺带返回摘要里的指代索引 referents：范围解析（§4.3）判断对话指代（「刚才那本」）要用它，
 * 而摘要在这里已经读过一次——为它再查一次库只是多一次往返。
 */
async function recalledMemoriesFor(
  task: FrozenTask,
): Promise<{ memories: AgentRecalledMemories; referents: SummaryReferent[] }> {
  const conversationId = task.request.conversationId;
  const [turnsRaw, summary] = await Promise.all([
    conversationStore.loadRecentTurns(conversationId, 20),
    summaryStore.loadRollingSummary(conversationId),
  ]);
  const lastTurn = turnsRaw[turnsRaw.length - 1];
  const turns = task.request.userMessageId
    ? turnsRaw.filter(turn => turn.messageId !== task.request.userMessageId)
    : lastTurn?.role === 'user'
        && lastTurn.content.trim() === task.request.userMessage.trim()
      ? turnsRaw.slice(0, -1)
      : turnsRaw;
  const currentEnv = environmentTagOf(task.request.focus);
  const usableSummary = isSummaryUsable(summary) ? summary : undefined;
  // 摘要生成时的环境从它覆盖到的那条消息回查：环境挂在消息上，摘要自身没有这一位
  const summaryEnv = usableSummary
    ? await conversationStore.loadMessageEnv(conversationId, usableSummary.coveredThroughMessageId)
    : undefined;
  const envChanged = Boolean(summaryEnv) && summaryEnv !== currentEnv;
  const summaryText = usableSummary ? summaryDigest(usableSummary, { envChanged }) : undefined;
  return {
    memories: {
      ...(summaryText ? { summaryText } : {}),
      recentTurns: annotateEnvSwitches(
        trimRecentTurns(turns, TOKEN_BUDGET.recentMax)
          .map(turn => ({
            role: turn.role,
            content: turn.content,
            messageId: turn.messageId,
            ...(turn.env ? { env: turn.env } : {}),
          })),
        currentEnv,
      ),
    },
    // 换过环境就不给 referents，同 summaryDigest 的口径：它们是把指代拉向旧对象的力量本身，
    // 拿它去解析「这个主题」只会把范围定回上一个主题的书
    referents: envChanged ? [] : usableSummary?.state.referents ?? [],
  };
}

/**
 * 摘要的安全投影文本：版本 / 哈希 / 覆盖指针不外泄，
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
      const driver = services.agentDriver;

      const session = await ensureAgentSession({
        taskId: task.taskId,
        conversationId: task.request.conversationId,
        contract: task.contract,
      });
      const { books, libraryOmitted } = await booksFor(task);
      const lastQaPair = await lastQaPairFor(task);
      const { memories: recalledMemories, referents } = await recalledMemoriesFor(task);
      const scope = await resolveTaskScopeFor(
        {
          question: task.request.userMessage,
          ...(task.request.focus ? { focus: task.request.focus } : {}),
          webAllowed: webAllowedFor(task.contract.sourceConstraint.mode),
        },
        books,
        referents,
        recalledMemories.recentTurns,
      );
      traceV2AgentLoop(session.researchSessionId, {
        stage: 'task_scope',
        scope: scope.scope,
        grant: scope.grant,
        reason: scope.reason,
        rejectedIds: scope.rejectedIds,
        degraded: scope.degraded,
      });
      const { packet, softBookPreference } = buildAgentRunPlan({
        question: task.request.userMessage,
        books,
        ...(task.request.focus ? { focus: task.request.focus } : {}),
        libraryOmitted,
        ...(lastQaPair ? { lastQaPair } : {}),
        recalledMemories,
        taskScope: scope.scope,
        retrievalGrant: scope.grant,
        sourceConstraintMode: task.contract.sourceConstraint.mode,
        researchSessionId: session.researchSessionId,
        conversationId: task.request.conversationId,
      });

      const emit = (event: Parameters<typeof emitRuntimeEvent>[2]) =>
        emitRuntimeEvent(services.eventSink, task, event, now);

      const id = operationId(task.taskId, 'agent');
      return withPhaseEvents(services, task, 'research', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'research',
        operationId: id,
        attempt: 0,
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
