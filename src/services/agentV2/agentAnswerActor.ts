/**
 * agentAnswerActor.ts — agent 循环的接线层（硬切阶段 4）
 *
 * 唯一执行 actor：把冻结任务包交给 agent 驱动器跑完一整轮「检索 → 作答」，
 * 再把驱动器的结构化事件翻成既有 runtime 事件（进度 UI / trace 消费方零改动），最后把答案
 * 正文里的 [[cite:src_N]] 晋升成 Evidence 并渲染成 FinalAnswer。
 *
 * 与旧 research + Gate + Compose + Repair + Finalize 五段链的关系：那五段全部塌缩进这里的
 * 一个幂等 operation（`taskId:agent:0`）；此外只有本轮范围解析单独占一个（`taskId:scope:0`，
 * 它也调模型、也必须重放同一个结果）。中途没有第二个模型环节，因此也没有
 * 「Gate 判失败 → 修一次 → 再判」这类跨状态往返——护栏在驱动器内，出口校验只打标不拦截。
 */

import {
  assertFinalAnswer,
  parseRef,
  type AgentBlocked,
  type AgentExtraction,
  type ConversationTurn,
  type FinalAnswer,
  type FrozenTask,
  type ResourceDescriptor,
  type SummaryReferent,
  type TaskScope,
} from './protocol';
import { annotateEnvSwitches, environmentTagOf } from './conversationEnv';
import { operationId, runIdempotentOperation } from './operation';
import { emitRuntimeEvent } from './runtimeEvents';
import { registryStore, conversationStore, summaryStore, toolTraceStore } from './persistence';
import { closeAgentSession, ensureAgentSession } from './agent/agentSession';
import type {
  AgentBookRef,
  AgentOutlineContext,
  AgentQaPair,
  AgentRecalledMemories,
} from './agent/contextAssembly';
import {
  recallSimilarClaims, type ClaimEmbedSource, type ClaimRecallHit,
} from '../canvas/claimEmbedding';
import {
  loadOutlineDigest, loadOutlineSkeleton,
  type OutlineSkeleton, type OutlineSkeletonNode,
} from '../canvas/outlineRead';
import { buildAgentRunPlan, webAllowedFor } from './agent/runPlan';
import { LIBRARY_LIST_LIMIT } from './agent/agentSystemPrompt';
import { isSummaryUsable, trimRecentTurns } from './context/conversationMemory';
import { allBuckets } from './summary/scopedBuckets';
import { assertResolvedTaskScope, resolveTaskScopeFor } from './context/taskScopeWiring';
import { createDriverEventAdapter, sandboxScopeSummary, summarizeToolArgs } from './agentRunEventAdapter';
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
 * 近期原文的读库条数。与摘要维护的加载窗口（summary/maintenance.ts MAINTENANCE_LOAD_LIMIT）
 * 取同一个 60：两边条数一致、token 预算又都是 recentMax，逐字窗口挤出的那一段才恰好等于
 * 摘要该覆盖的那一段——条数对不上就会重新裂出「既不在窗口、也没进摘要」的记忆黑带。
 * 真正的把关是 TOKEN_BUDGET.recentMax（trimRecentTurns），条数只是读库的粗上界。
 */
const RECENT_TURNS_LOAD_LIMIT = 60;

/**
 * 全库索引的取数上限：没有上限，只是 listLibraryResources 的形参要一个数。书架再长也要取全——
 * find_books 的存在意义就是让清单之外那些书够得着，索引跟着清单一起截断等于工具白加。
 */
const LIBRARY_INDEX_LIMIT = Number.MAX_SAFE_INTEGER;

/**
 * 本次可检索的书 = 环境相关书 ∪ 全库可检索书（C.1）。
 *
 * 两段式的理由：范围判断内化进 agent 之后，焦点派生的那几本只是「用户此刻在看什么」的
 * 线索，不再是检索的边界——书架上其余的书必须同样在取值域里，模型才可能在读 A 时去搜 B。
 * 焦点书排在前面（模型看清单时的第一眼），全库清单按最近阅读倒序补在后面，重复的由
 * assembleTaskPacket 按 bookId 去重。
 */
async function booksFor(
  task: FrozenTask,
): Promise<{ books: AgentBookRef[]; libraryIndex: AgentBookRef[]; libraryOmitted: number }> {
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

  // 一次取全、就地切两份：清单进 prompt（受 LIBRARY_LIST_LIMIT 截断），全量进 libraryIndex
  // 供 find_books 匹配。不分两次调——listLibraryResources 每次都要把整个书架连封面搬进内存。
  const library = await listLibraryResources(LIBRARY_INDEX_LIMIT);
  const libraryIndex: AgentBookRef[] = [];
  for (const resource of library.resources) {
    const parsed = parseRef(resource.ref);
    if (!parsed || parsed.kind !== 'book') continue;
    const book: AgentBookRef = {
      bookId: parsed.id,
      title: resource.label,
      ...(resource.author ? { author: resource.author } : {}),
    };
    libraryIndex.push(book);
    if (libraryIndex.length <= LIBRARY_LIST_LIMIT) push({ ...book });
  }
  return {
    books,
    libraryIndex,
    libraryOmitted: Math.max(0, libraryIndex.length - LIBRARY_LIST_LIMIT),
  };
}

/**
 * 大纲上下文的唯一取数点（PRD 13.5 / 13.9）：Provider 与工具 schema 都零 IO，原材料必须先
 * 冻进任务包，重放同一个 operation 时才拿得到同一份大纲事实。
 *
 * 目标主题优先取点击入口冻结的 extraction.topicId，其次是焦点里的当前研究主题——用户人在
 * 主题工作台里说「提炼进大纲」，指的就是他面前这个主题；两者都没有即本轮没有大纲可写
 * （policy.outlineAllowed 随之为 false，两件工具不下发）。
 *
 * 骨架只在点击入口预载（第三层）：意图已明确，省掉一轮 read_outline；对话入口不预载，
 * 普通问答白读一遍整份大纲是纯浪费。
 *
 * 读失败一律降级为缺省，不上抛：那一行提示随之消失（模型改为自己调 read_outline），
 * 好过为一次读库失败把一轮提问打断。
 */
async function outlineContextFor(task: FrozenTask): Promise<AgentOutlineContext | undefined> {
  const extraction = task.request.extraction;
  const focusTopic = task.request.focus?.currentTopic;
  const topicId = extraction?.topicId
    ?? (focusTopic ? parseRef(focusTopic.ref)?.id : undefined);
  if (!topicId) return undefined;
  const [digest, skeleton] = await Promise.all([
    loadOutlineDigest(topicId).catch((e: unknown) => {
      console.warn('[agentV2] 大纲摘要读取失败（本轮不给存在性提示）:', e);
      return undefined;
    }),
    extraction
      ? loadOutlineSkeleton(topicId).catch((e: unknown) => {
          console.warn('[agentV2] 大纲骨架预载失败（模型改为自行 read_outline）:', e);
          return undefined;
        })
      : Promise.resolve(undefined),
  ]);
  const candidates = extraction && skeleton
    ? await candidateClaimsFor(task.request.conversationId, extraction, skeleton)
    : undefined;
  return {
    topicId,
    ...(digest ? { digest } : {}),
    ...(skeleton ? { skeleton } : {}),
    ...(candidates && candidates.length > 0 ? { candidates } : {}),
    ...(extraction ? { extraction } : {}),
  };
}

/**
 * 候选观点召回的 query 上限（字符）。来源消息是一整轮问答，全文喂给 embedding 既贵又稀释——
 * 判断「这段讨论说的是不是大纲里已有的那个判断」靠的是开头几段的主张，不是末尾的展开。
 */
const CANDIDATE_QUERY_MAX_CHARS = 1500;

/** 骨架里的全部观点（含各级子观点）；问题节点不进池：候选提示问的是「要不要并入这个观点」。 */
function claimPoolOf(skeleton: OutlineSkeleton): ClaimEmbedSource[] {
  const pool: ClaimEmbedSource[] = [];
  const walk = (node: OutlineSkeletonNode) => {
    if (node.kind !== 'question' && node.text.trim()) pool.push({ id: node.id, text: node.text });
    for (const child of node.children ?? []) walk(child);
  };
  for (const chapter of skeleton.chapters) chapter.nodes.forEach(walk);
  skeleton.inbox.forEach(walk);
  return pool;
}

/**
 * 点击入口的候选观点（PRD 13.5）：拿用户点的那几条消息作 query，在骨架的观点池里向量召回
 * Top-N，冻进任务包供 outlinePreload 渲染。**只在冻结时做一次**，与骨架同一时机——循环内
 * 每轮重算既拿不到新信息，又会让重放的 prompt 与第一次不同。
 *
 * 失败 / 不可用 / 无命中一律返回空：召回是注意力辅助，模型自己读骨架比对是兜底路径，
 * 为一次向量服务不可用把提炼打断是本末倒置。
 */
async function candidateClaimsFor(
  conversationId: string,
  extraction: AgentExtraction,
  skeleton: OutlineSkeleton,
): Promise<ClaimRecallHit[]> {
  const pool = claimPoolOf(skeleton);
  if (pool.length === 0) return [];
  try {
    const messages = await conversationStore.loadMessagesByIds(
      conversationId, extraction.sourceMessageIds,
    );
    const query = messages
      .map(message => message.content.trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, CANDIDATE_QUERY_MAX_CHARS);
    if (!query) return [];
    return (await recallSimilarClaims(query, pool)) ?? [];
  } catch (e) {
    console.warn('[agentV2] 候选观点召回失败（模型改为自行比对骨架）:', e);
    return [];
  }
}

/**
 * 最近一轮问答对。从召回记忆已经取回的那份轮次里派生（剔除本轮 user 消息之后的原始文本），
 * 不再为它单独查一次库——同一份数据查两遍只是多一次往返。
 *
 * 从尾部倒着找最后一条 assistant，而不是取最后两条：用户可能连问两句没等回答，
 * 只按「最后两条」取会把他刚问的这句话当成「上一轮的问题」，或者干脆取不到对。
 */
function lastQaPairOf(turns: readonly ConversationTurn[]): AgentQaPair | undefined {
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
 *
 * envChanged 一并回吐（先按页面环境算）：它的最终判据要等范围解析出来才定得下（见
 * envChangedFor），而范围解析又要吃这里的 referents / recentTurns，顺序上只能先算后修。
 *
 * lastQaPair 同样在这里派生：它要的原文就在这份轮次里（截断与环境标注之前的那一份）。
 *
 * 裁剪本身打一条 trace（recent_turns_trimmed）：这一刀在 context provider 流水线之前落下，
 * 被砍掉的轮次连 context_manifest 都记不上账——「没进 prompt 的必须查得到」。
 */
async function recalledMemoriesFor(
  task: FrozenTask,
  researchSessionId: string,
): Promise<{
  memories: AgentRecalledMemories;
  referents: SummaryReferent[];
  envChanged: boolean;
  lastQaPair: AgentQaPair | undefined;
}> {
  const conversationId = task.request.conversationId;
  const [turnsRaw, summary] = await Promise.all([
    conversationStore.loadRecentTurns(conversationId, RECENT_TURNS_LOAD_LIMIT),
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
  const keptTurns = trimRecentTurns(turns, TOKEN_BUDGET.recentMax);
  const keptIds = new Set(keptTurns.map(turn => turn.messageId));
  const droppedMessageIds = turns.filter(turn => !keptIds.has(turn.messageId)).map(turn => turn.messageId);
  traceV2AgentLoop(researchSessionId, {
    stage: 'recent_turns_trimmed',
    loaded: turns.length,
    kept: keptTurns.length,
    dropped: droppedMessageIds.length,
    droppedMessageIds,
  });
  const usableSummary = isSummaryUsable(summary) ? summary : undefined;
  // 摘要生成时的环境从它覆盖到的那条消息回查：环境挂在消息上，摘要自身没有这一位
  const summaryEnv = usableSummary
    ? await conversationStore.loadMessageEnv(conversationId, usableSummary.coveredThroughMessageId)
    : undefined;
  const envChanged = Boolean(summaryEnv) && summaryEnv !== currentEnv;
  return {
    memories: {
      // 只取数不投影：安全字段过滤、scope 投影与 envChanged 剥离都在 SessionSummaryProvider
      ...(usableSummary ? { summary: { state: usableSummary.state, envChanged } } : {}),
      recentTurns: annotateEnvSwitches(
        keptTurns.map(turn => ({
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
    //
    // 全局桶与各 scope 桶的指代**一起给**（§4.2）：这一步正是在解析本轮范围，范围还没定下来，
    // 按范围先筛一遍是循环论证；漏给某个桶的指代只会让「刚才那本」解析不出来。
    referents: envChanged
      ? []
      : (usableSummary ? allBuckets(usableSummary.state).flatMap(bucket => bucket.referents) : []),
    envChanged,
    lastQaPair: lastQaPairOf(turns),
  };
}

/**
 * envChanged 的最终判据（P1-3）：页面环境变了 **且** 本轮范围不是用户明说的。
 *
 * 只看页面会误伤显式提问：用户人在主题 C 的页面上说「把主题 A 和 B 的观点综合起来」，范围
 * 已经正确解析成 explicit [A,B]，可 currentEnv（C）与摘要环境不同，historicalGoal 与 referents
 * 照样被剥掉——用户已经把要哪些资料说死了，他停在哪一页与该带哪些记忆无关。
 * current_environment / library 仍按页面判：那两种模式下范围本来就是从「用户在哪」推出来的，
 * 换了环境就是换了话题。
 */
function envChangedFor(envChanged: boolean, mode: TaskScope['mode']): boolean {
  return envChanged && mode !== 'explicit';
}

/** envChanged 定案后回填进召回槽（摘要投影的剥离判据在 Provider 侧读它） */
function withEnvChanged(memories: AgentRecalledMemories, envChanged: boolean): AgentRecalledMemories {
  return memories.summary
    ? { ...memories, summary: { ...memories.summary, envChanged } }
    : memories;
}

/**
 * 本轮范围写回提问消息（§4.2）：摘要更新是任务结束后的异步批处理，一批可能横跨多轮、
 * 多个范围，只有按 sourceMessageId 回查才能给每个新条目盖对章——所以 scope 挂在消息上。
 *
 * 失败只 warn 不上抛：范围留痕丢了，最坏结果是那几条摘要没有 scope、每轮都注入（啰嗦）；
 * 而让一次 UPDATE 失败把用户的提问打断，是实打实的功能损失。
 */
async function recordMessageScope(task: FrozenTask, scope: { topicIds: string[]; bookIds: string[] }): Promise<void> {
  if (!task.request.userMessageId) return;
  try {
    await conversationStore.setMessageScope(
      task.request.conversationId,
      task.request.userMessageId,
      { topicIds: scope.topicIds, bookIds: scope.bookIds },
    );
  } catch (e) {
    console.warn('[agentV2] 本轮范围写回消息失败（不影响提问）:', e);
  }
}

/**
 * 任务收尾时清一遍 Tool Trace 缓存（§4.5）。
 *
 * 清的是草稿纸不是档案：被答案引用的内容在定稿时已经晋升进 Evidence Ledger（永久、逐字
 * 验真），缓存条目此后不再被任何东西引用，删掉不影响任何已发布答案的引用。
 * 失败只 warn：清理是整洁性维护，让它把一次已经答完的提问变成失败才是真损失。
 */
async function pruneToolTraceCache(): Promise<void> {
  try {
    await toolTraceStore.pruneToolTraces();
  } catch (e) {
    console.warn('[agentV2] Tool Trace 缓存清理失败（不影响本次作答）:', e);
  }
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
      // 取书 / 取记忆 / 取大纲互不相干，并行跑；范围解析仍排在它们之后——它吃的正是前两份产出
      const [
        { books, libraryIndex, libraryOmitted },
        { memories, referents, envChanged, lastQaPair },
        outline,
      ] = await Promise.all([
        booksFor(task),
        recalledMemoriesFor(task, session.researchSessionId),
        outlineContextFor(task),
      ]);
      // 范围解析自己走一个幂等 operation：它要调一次模型、要查一遍项目表，而重放时
      // referents / 近期原文都已经变了，重算很可能解析出另一个沙箱——同一 operationId
      // 必须拿到同一个范围，否则幂等重跑会给出另一份答案（见 protocol/contextCompiler.ts）
      const scope = await runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'research',
        operationId: operationId(task.taskId, 'scope'),
        attempt: 0,
        recover: input.recover,
        now,
        validate: assertResolvedTaskScope,
        execute: () => resolveTaskScopeFor(
          {
            question: task.request.userMessage,
            ...(task.request.focus ? { focus: task.request.focus } : {}),
            webAllowed: webAllowedFor(task.contract.sourceConstraint.mode),
          },
          books,
          referents,
          memories.recentTurns,
        ),
      });
      const recalledMemories = withEnvChanged(memories, envChangedFor(envChanged, scope.scope.mode));
      traceV2AgentLoop(session.researchSessionId, {
        stage: 'task_scope',
        scope: scope.scope,
        grant: scope.grant,
        reason: scope.reason,
        rejectedIds: scope.rejectedIds,
        degraded: scope.degraded,
      });
      await recordMessageScope(task, scope.scope);
      const { packet, softBookPreference } = buildAgentRunPlan({
        question: task.request.userMessage,
        books,
        libraryIndex,
        ...(task.request.focus ? { focus: task.request.focus } : {}),
        libraryOmitted,
        ...(lastQaPair ? { lastQaPair } : {}),
        recalledMemories,
        taskScope: scope.scope,
        retrievalGrant: scope.grant,
        knownTopicIds: scope.knownTopicIds,
        // 批次 A 之前落库的解析结果没有这一位，重放读回来即 undefined——照缺省不展开处理
        ...(scope.topicMemberBooks ? { topicMemberBooks: scope.topicMemberBooks } : {}),
        sourceConstraintMode: task.contract.sourceConstraint.mode,
        ...(outline ? { outline } : {}),
        researchSessionId: session.researchSessionId,
        conversationId: task.request.conversationId,
        taskId: task.taskId,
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
          // 按沙箱（packet.searchableBookIds）拼，不按 books：后者是「焦点 ∪ 全库清单」，
          // 范围收窄到三本时报四十本书名，是在骗用户
          emit({ type: 'research_loop_started', scopeSummary: sandboxScopeSummary(packet) });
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
            await pruneToolTraceCache();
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
          await pruneToolTraceCache();
          return finalAnswer;
        },
      }));
    },
  };
}
