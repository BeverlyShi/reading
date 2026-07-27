/**
 * research/researchService.ts — 研究环主循环（BEV-363）
 *
 * Plan → 执行一批 → Supervisor 督导 → 再规划，直到收口。对状态机只暴露一个
 * ResearchPhaseResult，迭代细节不上浮（守 BEV-367 边界）。
 *
 * 断点续跑（BEV-363 决策四）：researchSessionId 直接取 operationId（形如
 * taskId:research:attempt，确定性派生），每轮把问题状态与证据落库。研究一轮可能
 * 跑上一分钟，若只靠 runIdempotentOperation 的整体幂等，应用中途重启就要从头再搜
 * 一遍——这与 BEV-367「已完成的工作不重做」的验收直接冲突。
 */

import { buildResearchBaseContext, buildSupervisorContext } from '../context/researchContext';
import { createConversation } from '../persistence/conversationStore';
import {
  createResearchSession,
  loadEvidence,
  loadNormalizedResults,
  loadResearchState,
  registerEvidence,
  setResearchSessionStatus,
  upsertQuestionState,
} from '../persistence/researchStore';
import { readWebpage } from '../../webReadService';
import {
  AGENT_V2_SCHEMA_VERSION,
  parseRef,
  type AgentBlocked,
  type Evidence,
  type NormalizedSearchResult,
  type ResearchAttempt,
  type ResearchBaseContext,
  type ResearchPhaseResult,
  type ResearchPlan,
  type ResearchQuestionState,
  type ResearchState,
  type ResourceDescriptor,
  type SearchAction,
  type SearchActionOutcome,
} from '../protocol';
import type { ResearchInput, ResearchService } from '../services';
import { resolveCapabilities, type CapabilitiesInput, type ResearchCapabilities } from './capabilities';
import { buildEvidence } from './evidenceFactory';
import { DEFAULT_RESEARCH_BUDGET, MAX_SUPERVISOR_ROUNDS } from './limits';
import type { PlanValidationContext } from './planValidation';
import { fingerprintQuery } from './queryFingerprint';
import { filterRepeatActions } from './actionDedup';
import { resolveResources, searchableBookIds, type ResolveResourcesInput } from './resourceResolver';
import { buildResearchOutput } from './researchOutput';
import { hydrateSession, newQuestionState, reconstructPlan } from './sessionState';
import { executeSearchBatch } from './scheduler';
import { searchBooks, type BookSearchInput } from './tools/searchBooks';
import { searchWeb, type WebSearchOutcome } from './tools/searchWeb';
import { createPlannerService } from './plannerService';
import { createSupervisorService, type ResearchSupervisorService } from './supervisorService';
import type { PlannerService } from '../services';
import { traceV2PlannerIO, traceV2SearchBatch, traceV2SupervisorIO } from '../traceAdapter';

export interface ResearchServiceDeps {
  planner: PlannerService;
  supervisor: ResearchSupervisorService;
  resolveResources: (input: ResolveResourcesInput) => Promise<ResourceDescriptor[]>;
  resolveCapabilities: (input: CapabilitiesInput) => Promise<ResearchCapabilities>;
  searchBooks: (input: BookSearchInput) => Promise<NormalizedSearchResult[]>;
  searchWeb: (action: SearchAction) => Promise<WebSearchOutcome>;
  store: {
    /** 补齐 agent_research_sessions.conversation_id 的 FK 父行（幂等） */
    ensureConversation: typeof createConversation;
    createResearchSession: typeof createResearchSession;
    setResearchSessionStatus: typeof setResearchSessionStatus;
    upsertQuestionState: typeof upsertQuestionState;
    loadResearchState: typeof loadResearchState;
    loadNormalizedResults: typeof loadNormalizedResults;
    registerEvidence: typeof registerEvidence;
    loadEvidence: typeof loadEvidence;
  };
  readWebpage: (url: string) => Promise<{ content: string; title?: string } | null>;
  now: () => string;
  budget: typeof DEFAULT_RESEARCH_BUDGET;
}

function defaults(apiKey?: string): ResearchServiceDeps {
  return {
    planner: createPlannerService({ apiKey }),
    supervisor: createSupervisorService({ apiKey }),
    resolveResources: input => resolveResources(input),
    resolveCapabilities: input => resolveCapabilities(input),
    searchBooks: input => searchBooks(input),
    searchWeb: action => searchWeb(action),
    store: {
      ensureConversation: createConversation,
      createResearchSession,
      setResearchSessionStatus,
      upsertQuestionState,
      loadResearchState,
      loadNormalizedResults,
      registerEvidence,
      loadEvidence,
    },
    readWebpage,
    now: () => new Date().toISOString(),
    budget: DEFAULT_RESEARCH_BUDGET,
  };
}

function blockedResult(blocked: AgentBlocked): ResearchPhaseResult {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'blocked',
    reasonCode: blocked.reasonCode,
    message: blocked.message,
    retryable: blocked.retryable,
  };
}

function attemptFor(
  outcome: SearchActionOutcome,
  supervisorOutcome: ResearchAttempt['outcome'] | undefined,
): ResearchAttempt {
  // 执行层只认失败与空；有命中时到底有没有用，取 Supervisor 的判断。
  // 兜底取 'irrelevant' 而非 'useful'：decisionValidation 已要求本批每个问题都被评估，
  // 真走到兜底说明判断缺失，此时谎称「这个方向有收获」会让模型不再重试它。
  const resolved: ResearchAttempt['outcome'] = outcome.status === 'failed'
    ? 'failed'
    : outcome.status === 'empty'
      ? 'empty'
      : supervisorOutcome ?? 'irrelevant';
  return {
    direction: outcome.action.query,
    outcome: resolved,
    source: outcome.action.source,
    queryFingerprint: fingerprintQuery(outcome.action.query),
    ...(outcome.action.targetRefs && outcome.action.targetRefs.length > 0
      ? { targetRefs: outcome.action.targetRefs }
      : {}),
  };
}

export function createResearchService(
  overrides: Partial<ResearchServiceDeps> & { apiKey?: string } = {},
): ResearchService {
  const deps = { ...defaults(overrides.apiKey), ...overrides };

  // 只在默认真实路径打点：单测注入 planner/supervisor/search 桩，不吃 console 噪音与落盘
  // （与 probeService 的 opts.complete ? undefined 同约定）
  const traceReal = !overrides.planner && !overrides.supervisor
    && !overrides.searchBooks && !overrides.searchWeb;

  return {
    async research(input: ResearchInput): Promise<ResearchPhaseResult> {
      const { task, decision } = input;
      const researchSessionId = input.operationId;
      const conversationId = task.request.conversationId;
      const startedAt = Date.now();

      const targets = decision.resolvedScope.status === 'resolved'
        ? decision.resolvedScope.targets
        : [];
      const resources = await deps.resolveResources({ targets, focus: task.request.focus });
      const capabilities = await deps.resolveCapabilities({
        sourceConstraint: decision.sourceConstraint,
        resources,
      });
      if (capabilities.blocked) return blockedResult(capabilities.blocked);

      const budget = { ...deps.budget };
      const base: ResearchBaseContext = buildResearchBaseContext({
        task,
        decision,
        resources,
        tools: capabilities.allowedSources,
        budget,
      });
      // let 而非 const：联网中途挂掉时要把 web 从可用来源里摘掉（见循环内）
      let planCtx: PlanValidationContext = {
        researchSessionId,
        allowedRefs: new Set(resources.map(r => r.ref)),
        scopeStatus: base.task.scopeStatus,
        allowedSources: capabilities.allowedSources,
      };

      // agent_research_sessions.conversation_id 有指向 agent_conversations 的 FK，而
      // getDb() 在返回的连接上开了 PRAGMA foreign_keys=ON。目前没有任何生产路径建会话行，
      // 不先补上这一步，createResearchSession 会以 FOREIGN KEY constraint failed 抛错，
      // 且每次重试都一样死。建会话是幂等的（ON CONFLICT 只更新 updated_at）。
      // TODO(BEV-366)：接线时把建会话上移到任务创建处，研究环不该负责创建会话。
      await deps.store.ensureConversation({ id: conversationId });
      await deps.store.createResearchSession({
        researchSessionId,
        taskId: task.taskId,
        conversationId,
      });

      // ── 续跑还是新开 ──
      const persistedState = await deps.store.loadResearchState(researchSessionId);
      const { states, resultCache, questions: resumed } = hydrateSession(
        persistedState,
        await deps.store.loadNormalizedResults(researchSessionId),
      );
      let questions = resumed;
      const isResume = resumed.length > 0;

      // resultCache 的 questionId 二级索引：persist 的载荷是按问题切的，没有它每次落盘
      // 都要把整个命中缓存扫一遍（问题数 × 全部命中）。两者必须同增同减，故统一走 cacheResult。
      const resultsByQuestion = new Map<string, NormalizedSearchResult[]>();
      const index = (result: NormalizedSearchResult): void => {
        const bucket = resultsByQuestion.get(result.questionId);
        if (bucket) bucket.push(result);
        else resultsByQuestion.set(result.questionId, [result]);
      };
      const cacheResult = (result: NormalizedSearchResult): void => {
        // 已缓存则不重复入索引：resultRef 是确定性派生的，同一 ref 再来一次就是同一条命中
        if (resultCache.has(result.resultRef)) return;
        resultCache.set(result.resultRef, result);
        index(result);
      };
      for (const result of resultCache.values()) index(result);

      let plan: ResearchPlan;
      let pendingActions: SearchAction[];
      if (questions.length > 0) {
        plan = reconstructPlan(researchSessionId, questions);
        // 续跑时上一轮的 nextActions 没有落库（它们是模型的瞬时输出）。用一次空批次的
        // 督导调用重新起势，比凭空替模型编一批检索词诚实。
        pendingActions = [];
      } else {
        plan = await deps.planner.plan({
          operationId: input.operationId,
          idempotencyKey: input.idempotencyKey,
          signal: input.signal,
          context: base,
          researchSessionId,
          allowedSources: capabilities.allowedSources,
        });
        if (traceReal) {
          traceV2PlannerIO(
            {
              resolvedQuestion: decision.resolvedQuestion,
              resourceLabels: resources.map(r => r.label),
              allowedSources: capabilities.allowedSources,
              budget: { searchCalls: budget.searchCalls, timeMs: budget.timeMs },
            },
            plan,
          );
        }
        questions = plan.questions;
        pendingActions = plan.initialActions;
        for (const question of questions) states.set(question.questionId, newQuestionState(question.questionId));
        input.onProgress?.(questions.length > 1
          ? `已把问题拆成 ${questions.length} 个方向，开始查证。`
          : '开始查证。');
      }

      const evidence: Evidence[] = questions.length > 0 && persistedState
        ? await deps.store.loadEvidence(researchSessionId)
        : [];
      // 与 evidence 同增：id 是确定性派生的，去重不必线性扫整个 Ledger
      const evidenceIds = new Set(evidence.map(e => e.id));

      // 走 parseRef 而不是裸切前缀（protocol/refs.ts：构造与解析一律走本模块）。
      // 同时把 chapter: 资源也纳进来——searchableBookIds 会从章节 ref 推出书 id，
      // 两处口径不一致时命中就会拿不到书名，BookEvidence.bookTitle 退化成裸 UUID。
      const bookTitles = new Map<string, string>();
      for (const resource of resources) {
        const parsed = parseRef(resource.ref);
        if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) continue;
        if (parsed.kind === 'book' || !bookTitles.has(parsed.id)) {
          bookTitles.set(parsed.id, resource.label);
        }
      }
      const bookIds = searchableBookIds(resources);
      // 联网供应商可能在规划之后才挂掉。resolveCapabilities 只在飞行前查一次，
      // 不把 unavailable 接回来，断腿就会被记成一次普通的「搜了没有」。
      let webUnavailable = false;
      const runAction = async (action: SearchAction): Promise<NormalizedSearchResult[]> => {
        if (action.source === 'book') {
          return deps.searchBooks({ action, searchableBookIds: bookIds, bookTitles });
        }
        const outcome = await deps.searchWeb(action);
        if (outcome.unavailable) webUnavailable = true;
        return outcome.results;
      };

      /**
       * 落盘一个问题的全量状态。载荷里带整段 chunk 原文，一次 upsert 并不便宜——
       * 调用方只该传本轮真的变过的问题（见循环末尾的 dirty），别整表重写。
       */
      const persist = async (questionId: string): Promise<void> => {
        const state = states.get(questionId);
        const spec = questions.find(q => q.questionId === questionId);
        if (!state || !spec) return;
        await deps.store.upsertQuestionState(researchSessionId, state, {
          spec,
          results: resultsByQuestion.get(questionId) ?? [],
          // findingSummary / remainingGap 在 ResearchQuestionState 上却没有 DB 列，
          // 不随载荷落库就会在重启后丢失（见 sessionState.hydrateSession）
          ...(state.findingSummary ? { findingSummary: state.findingSummary } : {}),
          ...(state.remainingGap ? { remainingGap: state.remainingGap } : {}),
        });
      };
      // 续跑时这些行刚从库里读出来，原样写回去没有意义；新计划的问题则必须先落盘，
      // 否则第一轮跑到一半重启，会话里一个问题都没有，等于从头再规划一次。
      if (!isResume) await Promise.all([...states.keys()].map(persist));

      const researchState = (): ResearchState => ({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        researchSessionId,
        status: 'active',
        questions: [...states.values()],
      });
      const idsWith = (status: ResearchQuestionState['status']): Set<string> => new Set(
        [...states.values()].filter(s => s.status === status).map(s => s.questionId),
      );
      const outOfBudget = (): boolean =>
        budget.searchCalls <= 0 || Date.now() - startedAt >= budget.timeMs;

      // 'stalled'：督导排不出任何新方向（过滤重复后为空）——已到证据边界，与 'rounds' 走同一条 partial 收口路径。
      let exit: 'complete' | 'budget' | 'rounds' | 'stalled' = 'rounds';
      // 连续零增量轮计数（见下方 A：本批命中全部已在 resultCache 中时 +1，否则清零）。
      let zeroIncrementRounds = 0;

      // 上限按当前问题数收缩（Math.min 与 MAX_SUPERVISOR_ROUNDS 二者取小）：单问题场景不该
      // 陪 5 问题计划一起空转到 6 轮。questions 可能被下方「应用计划增量」中途拉长，
      // 故不能提前算好存成常量，让 for 循环条件每轮用当前 questions.length 重新求值。
      for (
        let round = 0;
        round < Math.min(MAX_SUPERVISOR_ROUNDS, questions.length * 2 + 1);
        round += 1
      ) {
        if (pendingActions.length > 0 && outOfBudget()) {
          exit = 'budget';
          break;
        }
        // 本轮真的变过的问题。每轮整表重写要把每个问题的全量载荷（含整段原文）
        // 重新序列化一遍，6 轮 × 5 问题就是 30 次无谓的全量 upsert。
        const dirty = new Set<string>();

        // 按剩余预算截断，而不是「还剩 >0 次就整批放行」：一批的动作数没有上限
        // （Planner 可以为 5 个问题各排 4 条 = 20 个动作），不截就会超支且把 searchCalls 打成负数。
        const actions = pendingActions.slice(0, Math.max(0, budget.searchCalls));
        if (actions.length < pendingActions.length) {
          console.warn(
            `[agentV2] 检索预算不足，本批 ${pendingActions.length} 个动作截断为 ${actions.length} 个`,
          );
        }
        if (actions.length > 0) {
          input.onProgress?.(`正在检索：${actions.map(a => a.query).join('、')}`);
        }
        const batch = actions.length > 0
          ? await executeSearchBatch(actions, runAction, { signal: input.signal })
          : [];
        if (traceReal && batch.length > 0) traceV2SearchBatch(round + 1, batch);
        budget.searchCalls -= actions.length;
        // 本批新增命中数：在 cacheResult 落入缓存之前统计，否则「是否已见过」的判断就没了依据。
        let newHitCount = 0;
        for (const outcome of batch) {
          for (const result of outcome.results) {
            if (!resultCache.has(result.resultRef)) newHitCount += 1;
            cacheResult(result);
          }
          // 命中进了缓存就改变了这个问题的落库载荷，哪怕它的状态还没被评估过
          if (outcome.results.length > 0) dirty.add(outcome.action.questionId);
        }
        // 零增量强制收口（方案 A）：真执行了检索（batch 非空）但一条新命中都没有，计一次；
        // 只要有新命中或本轮压根没检索（续跑起势的空批次），清零——查询措辞怎么变，
        // 「结果全部见过」是代码能直接裁决的硬信号，绕不过。
        zeroIncrementRounds = batch.length > 0 && newHitCount === 0 ? zeroIncrementRounds + 1 : 0;

        // 联网在本轮断了：把 web 从可用来源里摘掉，Supervisor 之后排不出联网动作。
        // 两条腿都没了就直接以 tool_unavailable 收口，而不是继续空转到预算见底、
        // 最后报一句「范围内没有材料」——那是把一次工具故障说成了检索结论。
        if (webUnavailable && planCtx.allowedSources.includes('web')) {
          const remaining = planCtx.allowedSources.filter(s => s !== 'web');
          planCtx = { ...planCtx, allowedSources: remaining };
          if (remaining.length === 0) {
            await deps.store.setResearchSessionStatus(researchSessionId, 'blocked');
            return blockedResult({
              reasonCode: 'tool_unavailable',
              message: '联网检索在查证过程中不可用，无法继续。',
              retryable: true,
            });
          }
          input.onProgress?.('联网检索不可用，改为只在书内查证。');
        }

        const currentQuestionIds = batch.length > 0
          ? [...new Set(batch.map(o => o.action.questionId))]
          : questions
            .filter(q => states.get(q.questionId)?.status !== 'resolved'
              && states.get(q.questionId)?.status !== 'blocked')
            .map(q => q.questionId);
        for (const questionId of currentQuestionIds) {
          const state = states.get(questionId);
          if (state && state.status === 'pending') {
            state.status = 'in_progress';
            dirty.add(questionId);
          }
        }

        const { decision: supervised, questions: nextQuestions } = await deps.supervisor
          .superviseDecision({
            operationId: input.operationId,
            idempotencyKey: input.idempotencyKey,
            signal: input.signal,
            context: buildSupervisorContext({
              base,
              plan,
              researchState: researchState(),
              currentQuestionIds,
              batch,
              relevantEvidence: evidence.filter(e => currentQuestionIds.includes(e.questionId)),
              remainingBudget: budget,
            }),
            validation: {
              plan: planCtx,
              questions,
              batchQuestionIds: currentQuestionIds,
              resolvedQuestionIds: idsWith('resolved'),
              blockedQuestionIds: idsWith('blocked'),
              knownResultRefs: new Set(resultCache.keys()),
              citableResultRefs: new Set(
                [...resultCache.values()].filter(r => r.citable).map(r => r.resultRef),
              ),
            },
          });

        if (traceReal) traceV2SupervisorIO(round + 1, supervised);

        // ── 应用评估 ──
        const outcomeByQuestion = new Map(
          supervised.questionEvaluations.map(e => [e.questionId, e.outcome] as const),
        );
        for (const evaluation of supervised.questionEvaluations) {
          const state = states.get(evaluation.questionId) ?? newQuestionState(evaluation.questionId);
          state.status = evaluation.status;
          if (evaluation.findingSummary) state.findingSummary = evaluation.findingSummary;
          if (evaluation.remainingGap) state.remainingGap = evaluation.remainingGap;
          states.set(evaluation.questionId, state);
          dirty.add(evaluation.questionId);
        }
        for (const outcome of batch) {
          const state = states.get(outcome.action.questionId);
          if (!state) continue;
          state.attemptHistory.push(
            attemptFor(outcome, outcomeByQuestion.get(outcome.action.questionId)),
          );
          dirty.add(outcome.action.questionId);
        }

        // ── 登记证据 ──
        const built = await buildEvidence(
          { registrations: supervised.evidenceRegistrations, results: resultCache, budget },
          { readWebpage: deps.readWebpage, now: deps.now },
        );
        // 写库并发：每条都是一次独立的 ON CONFLICT DO NOTHING，彼此无序也无依赖
        await Promise.all(
          built.map(item => deps.store.registerEvidence(researchSessionId, conversationId, item)),
        );
        for (const item of built) {
          if (!evidenceIds.has(item.id)) {
            evidenceIds.add(item.id);
            evidence.push(item);
          }
          const state = states.get(item.questionId);
          if (state && !state.evidenceIds.includes(item.id)) {
            state.evidenceIds.push(item.id);
            dirty.add(item.questionId);
          }
        }

        // ── 应用计划增量 ──
        if (nextQuestions.length > questions.length) {
          for (const question of nextQuestions.slice(questions.length)) {
            states.set(question.questionId, newQuestionState(question.questionId));
            // 新问题一行都还没有，必须落盘：中途重启时它若不在库里，
            // hydrateSession 就还原不出它，一个没查过的问题会从 coverage 里整个消失
            dirty.add(question.questionId);
          }
          questions = nextQuestions;
          plan = { ...plan, questions };
        }

        await Promise.all([...dirty].map(persist));

        // 过滤重复劳动：督导排出的下一批里，凡这个问题已搜过、结果也看过的方向，
        // 再搜信息增量恒为零，丢弃。本批尝试史已在上方 push 进 attemptHistory，故能拦下
        // 「刚搜完又原样重排」。放在 onRound 之前算，让 droppedRepeatActions 进本轮快照。
        // 非 continue 的决策 nextActions 恒为空（校验保证），此处 fresh/dropped 均为空，无副作用。
        const { fresh: freshActions, dropped: droppedActions } = filterRepeatActions(
          supervised.nextActions,
          qid => states.get(qid)?.attemptHistory ?? [],
        );

        input.onRound?.({
          // 1 基：评测层用 Math.max(..., round) 统计轮数，0 基会永远少算一轮
          round: round + 1,
          planType: plan.planType,
          questionCount: questions.length,
          actionCount: batch.length,
          failedActions: batch.filter(o => o.status === 'failed').length,
          emptyActions: batch.filter(o => o.status === 'empty').length,
          resultCount: batch.reduce((sum, o) => sum + o.results.length, 0),
          newEvidenceCount: built.length,
          decision: supervised.kind,
          remainingSearchCalls: budget.searchCalls,
          droppedRepeatActions: droppedActions.length,
          elapsedMs: Date.now() - startedAt,
        });
        if (built.length > 0) input.onProgress?.(`已找到 ${built.length} 条可引用的材料。`);

        if (supervised.kind === 'blocked') {
          await deps.store.setResearchSessionStatus(researchSessionId, 'blocked');
          return blockedResult({
            reasonCode: supervised.blockedReason ?? 'required_material_missing',
            message: supervised.message ?? '在可检索范围内没有找到能回答这个问题的材料。',
            retryable: false,
          });
        }
        if (supervised.kind === 'needs_clarification') {
          await deps.store.setResearchSessionStatus(researchSessionId, 'blocked');
          return {
            schemaVersion: AGENT_V2_SCHEMA_VERSION,
            kind: 'needs_clarification',
            clarificationQuestion: supervised.message ?? '这个问题还需要你补充一点信息。',
            // 指向本次研究会话：作答环据此回捞已登记的证据，澄清后不必从零重搜
            stateRef: researchSessionId,
          };
        }
        if (supervised.kind === 'complete') {
          exit = 'complete';
          break;
        }
        // continue，但过滤后一条新方向都不剩：督导已排不出任何未搜过的方向，
        // 等于到了证据边界，强制收口——按现有证据走 partial，别空转到轮次上限。
        if (freshActions.length === 0) {
          exit = 'stalled';
          break;
        }
        // 第二个零增量轮：督导仍判 continue、还排得出「没搜过」的新方向，但连续两轮
        // 实际检索都没带来新命中——说明它在同一批材料上换措辞空转，代码接管收口，
        // 不再给第三次机会（第一个零增量轮已经放行过一次基于现有材料判断的机会）。
        if (zeroIncrementRounds >= 2) {
          exit = 'stalled';
          break;
        }
        pendingActions = freshActions;
      }

      // 一条证据都没有、也没有任何问题收口：交给作答环只会得到一段空洞的「查不到」，
      // 不如如实 blocked，让上层告诉用户换个问法。
      if (evidence.length === 0 && idsWith('resolved').size === 0) {
        await deps.store.setResearchSessionStatus(researchSessionId, 'blocked');
        return blockedResult({
          reasonCode: exit === 'budget' ? 'budget_exhausted' : 'required_material_missing',
          message: exit === 'budget'
            ? '这次查证用完了检索预算，仍然没有找到可用的材料。'
            : '在可检索范围内没有找到能回答这个问题的材料。',
          retryable: exit === 'budget',
        });
      }

      await deps.store.setResearchSessionStatus(researchSessionId, 'complete');
      return {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        kind: 'completed',
        output: buildResearchOutput({ base, questions, states, evidence }),
      };
    },
  };
}
