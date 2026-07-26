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
import { resolveResources, searchableBookIds, type ResolveResourcesInput } from './resourceResolver';
import { buildResearchOutput } from './researchOutput';
import { hydrateSession, newQuestionState, reconstructPlan } from './sessionState';
import { executeSearchBatch } from './scheduler';
import { searchBooks, type BookSearchInput } from './tools/searchBooks';
import { searchWeb, type WebSearchOutcome } from './tools/searchWeb';
import { createPlannerService } from './plannerService';
import { createSupervisorService, type ResearchSupervisorService } from './supervisorService';
import type { PlannerService } from '../services';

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
  };
}

export function createResearchService(
  overrides: Partial<ResearchServiceDeps> & { apiKey?: string } = {},
): ResearchService {
  const deps = { ...defaults(overrides.apiKey), ...overrides };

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

      const persist = async (questionId: string): Promise<void> => {
        const state = states.get(questionId);
        const spec = questions.find(q => q.questionId === questionId);
        if (!state || !spec) return;
        const results = [...resultCache.values()].filter(r => r.questionId === questionId);
        await deps.store.upsertQuestionState(researchSessionId, state, {
          spec,
          results,
          // findingSummary / remainingGap 在 ResearchQuestionState 上却没有 DB 列，
          // 不随载荷落库就会在重启后丢失（见 sessionState.hydrateSession）
          ...(state.findingSummary ? { findingSummary: state.findingSummary } : {}),
          ...(state.remainingGap ? { remainingGap: state.remainingGap } : {}),
        });
      };
      await Promise.all([...states.keys()].map(persist));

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

      let exit: 'complete' | 'budget' | 'rounds' = 'rounds';

      for (let round = 0; round < MAX_SUPERVISOR_ROUNDS; round += 1) {
        if (pendingActions.length > 0 && outOfBudget()) {
          exit = 'budget';
          break;
        }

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
        budget.searchCalls -= actions.length;
        for (const outcome of batch) {
          for (const result of outcome.results) resultCache.set(result.resultRef, result);
        }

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
          if (state && state.status === 'pending') state.status = 'in_progress';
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
        }
        for (const outcome of batch) {
          const state = states.get(outcome.action.questionId);
          state?.attemptHistory.push(
            attemptFor(outcome, outcomeByQuestion.get(outcome.action.questionId)),
          );
        }

        // ── 登记证据 ──
        const built = await buildEvidence(
          { registrations: supervised.evidenceRegistrations, results: resultCache, budget },
          { readWebpage: deps.readWebpage, now: deps.now },
        );
        for (const item of built) {
          await deps.store.registerEvidence(researchSessionId, conversationId, item);
          if (!evidence.some(e => e.id === item.id)) evidence.push(item);
          const state = states.get(item.questionId);
          if (state && !state.evidenceIds.includes(item.id)) state.evidenceIds.push(item.id);
        }

        // ── 应用计划增量 ──
        if (nextQuestions.length > questions.length) {
          for (const question of nextQuestions.slice(questions.length)) {
            states.set(question.questionId, newQuestionState(question.questionId));
          }
          questions = nextQuestions;
          plan = { ...plan, questions };
        }

        await Promise.all([...states.keys()].map(persist));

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
        pendingActions = supervised.nextActions;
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
