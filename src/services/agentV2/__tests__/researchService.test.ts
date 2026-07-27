/**
 * researchService.test.ts — 研究环主循环闭环（BEV-363 P4）
 *
 * 六条出口各一：complete / partial / blocked / needs_clarification / 预算耗尽 / 重启续跑。
 * 模型、检索、持久化全部走内存桩，不打网络、不碰真实库。
 */
import { describe, it, expect, vi } from 'vitest';
import { createResearchService } from '../research/researchService';
import { buildEvidence, evidenceId } from '../research/evidenceFactory';
import { frozenTask } from '../testing';
import { assertResearchPhaseResult, bookRef, AGENT_V2_SCHEMA_VERSION } from '../protocol';
import type {
  Evidence,
  NormalizedSearchResult,
  ProbeDecision,
  ResearchQuestionState,
  ResearchSupervisorDecision,
} from '../protocol';
import type { ResearchInput } from '../services';
import type { ValidatedSupervisorDecision } from '../research/decisionValidation';

const BOOK = bookRef('b1');

const investigate: Extract<ProbeDecision, { kind: 'investigate' }> = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  kind: 'investigate',
  resolvedQuestion: '《规模》的作者为什么反对经验主义？',
  resolvedScope: { status: 'resolved', confidence: 'high', targets: [{ type: 'named_book', ref: BOOK, label: '规模' }] },
  sourceConstraint: { mode: 'book_only' },
};

const QUESTION = {
  questionId: 'q1',
  question: '作者反对经验主义的理由',
  dependsOn: [] as string[],
  targetRefs: [BOOK],
  requiredSources: ['book' as const],
};

const PLAN = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  researchSessionId: 'task-1:research:0',
  planType: 'single' as const,
  reasonCodes: ['single_factual_lookup'],
  questions: [QUESTION],
  initialActions: [{ actionId: 'a1', questionId: 'q1', source: 'book' as const, query: '经验主义 批判' }],
};

function hit(over: Partial<NormalizedSearchResult> = {}): NormalizedSearchResult {
  return {
    resultRef: 'res:book:b1:c1',
    actionId: 'a1',
    questionId: 'q1',
    source: 'book',
    title: '规模 · 第三章',
    snippet: '作者认为经验主义忽略了尺度效应',
    citable: true,
    book: {
      bookRef: BOOK, bookTitle: '规模', chapterTitle: '第三章', chunkId: 'c1',
      text: '作者认为经验主义忽略了尺度效应，因此在跨量级推断时会系统性失真。',
      cfiStart: 'epubcfi(/6/4!/4/2)', cfiEnd: 'epubcfi(/6/4!/4/6)',
    },
    ...over,
  };
}

function decision(over: Partial<ResearchSupervisorDecision> = {}): ValidatedSupervisorDecision {
  return {
    decision: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'complete',
      questionEvaluations: [{
        questionId: 'q1', status: 'resolved', outcome: 'useful', findingSummary: '作者认为尺度效应被忽略了',
      }],
      evidenceRegistrations: [{
        questionId: 'q1', resultRef: 'res:book:b1:c1', claim: '经验主义忽略尺度效应', relation: 'supports',
      }],
      nextActions: [],
      ...over,
    },
    questions: [QUESTION],
  };
}

/** 内存持久化：只保留研究环真正用到的读写，语义与 researchStore 一致 */
function memoryStore() {
  const questions = new Map<string, ResearchQuestionState>();
  const payloads = new Map<string, unknown>();
  const evidence = new Map<string, Evidence>();
  const upserts = new Map<string, number>();
  let sessionStatus = 'active';
  let created = 0;
  return {
    created: () => created,
    sessionStatus: () => sessionStatus,
    evidenceCount: () => evidence.size,
    upsertsFor: (questionId: string) => upserts.get(questionId) ?? 0,
    resetUpserts: () => upserts.clear(),
    seed(state: ResearchQuestionState, payload: unknown) {
      questions.set(state.questionId, state);
      payloads.set(state.questionId, payload);
    },
    api: {
      ensureConversation: async () => {},
      createResearchSession: async () => { created += 1; },
      setResearchSessionStatus: async (_id: string, status: string) => { sessionStatus = status; },
      // 只保留 agent_research_state 真有列的四个字段。此前这里 structuredClone 整个对象，
      // 把真实 loadResearchState 会丢掉的 findingSummary / remainingGap 也带了回来，
      // 于是「重启续跑」用例全绿，而生产上结论其实丢了（审查发现的第 2 条）。
      upsertQuestionState: async (_id: string, q: ResearchQuestionState, payload?: unknown) => {
        upserts.set(q.questionId, (upserts.get(q.questionId) ?? 0) + 1);
        questions.set(q.questionId, {
          questionId: q.questionId,
          status: q.status,
          attemptHistory: structuredClone(q.attemptHistory),
          evidenceIds: [...q.evidenceIds],
        });
        if (payload !== undefined) payloads.set(q.questionId, structuredClone(payload));
      },
      loadResearchState: async () => (questions.size === 0 ? null : {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        researchSessionId: 'task-1:research:0',
        status: 'active' as const,
        questions: structuredClone([...questions.values()]),
      }),
      loadNormalizedResults: async () => new Map(structuredClone([...payloads.entries()])),
      registerEvidence: async (_s: string, _c: string, item: Evidence) => {
        if (!evidence.has(item.id)) evidence.set(item.id, item);
      },
      loadEvidence: async () => structuredClone([...evidence.values()]),
    },
  };
}

function service(over: Record<string, unknown> = {}, store = memoryStore()) {
  return createResearchService({
    planner: { plan: async () => PLAN },
    supervisor: { superviseDecision: async () => decision() },
    resolveResources: async () => [
      { ref: BOOK, label: '规模', kind: 'book', availability: 'available' },
    ],
    resolveCapabilities: async () => ({ allowedSources: ['book'] }),
    searchBooks: async () => [hit()],
    searchWeb: async () => ({ results: [], unavailable: false }),
    store: store.api,
    readWebpage: async () => null,
    now: () => '2026-07-25T00:00:00.000Z',
    ...over,
  } as never);
}

function call(): ResearchInput {
  return {
    operationId: 'task-1:research:0',
    idempotencyKey: 'task-1:research:0',
    signal: new AbortController().signal,
    task: frozenTask(),
    decision: investigate,
  };
}

describe('createResearchService', () => {
  it('complete：证据由代码从命中结果生成，产出通过协议硬校验', async () => {
    const store = memoryStore();
    const result = await service({}, store).research(call());
    expect(() => assertResearchPhaseResult(result)).not.toThrow();
    if (result.kind !== 'completed') throw new Error('expected completed');
    expect(result.output.coverage.status).toBe('complete');
    expect(result.output.findings[0]).toMatchObject({ status: 'supported', questionId: 'q1' });
    // 引文是整段 chunk 原文，定位是该 chunk 的 CFI —— 模型全程没碰过这两样
    const evidence = result.output.evidenceLedger[0];
    expect(evidence.sourceType).toBe('book');
    if (evidence.sourceType !== 'book') throw new Error('expected book evidence');
    expect(evidence.quote).toBe(hit().book?.text);
    expect(evidence.locator.cfiStart).toBe('epubcfi(/6/4!/4/2)');
    expect(result.output.findings[0].evidenceIds).toEqual([evidence.id]);
    expect(store.sessionStatus()).toBe('complete');
  });

  it('partial：问题没收口但有证据时如实标 partial，并带上缺口', async () => {
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue(decision({
        kind: 'complete',
        questionEvaluations: [{
          questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: '还缺作者的正面论证',
        }],
      })),
    };
    const result = await service({ supervisor }).research(call());
    if (result.kind !== 'completed') throw new Error('expected completed');
    expect(result.output.coverage.status).toBe('partial');
    expect(result.output.coverage.unresolvedQuestionIds).toEqual(['q1']);
    expect(result.output.coverage.gaps).toEqual(['还缺作者的正面论证']);
    expect(result.output.findings[0].status).toBe('inconclusive');
  });

  it('前置检查不通过时直接 blocked，一次模型都不调', async () => {
    const planner = { plan: vi.fn() };
    const result = await service({
      planner,
      resolveCapabilities: async () => ({
        allowedSources: [],
        blocked: { reasonCode: 'source_unavailable', message: '书还没建索引', retryable: false },
      }),
    }).research(call());
    expect(result).toMatchObject({ kind: 'blocked', reasonCode: 'source_unavailable' });
    expect(planner.plan).not.toHaveBeenCalled();
  });

  it('Supervisor 判 blocked 时按其原因码收口', async () => {
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue(decision({
        kind: 'blocked',
        questionEvaluations: [{ questionId: 'q1', status: 'blocked', outcome: 'irrelevant' }],
        evidenceRegistrations: [],
        blockedReason: 'required_material_missing',
        message: '这本书里没有相关章节',
      })),
    };
    const store = memoryStore();
    const result = await service({ supervisor }, store).research(call());
    expect(result).toMatchObject({
      kind: 'blocked', reasonCode: 'required_material_missing', message: '这本书里没有相关章节',
    });
    expect(store.sessionStatus()).toBe('blocked');
  });

  it('needs_clarification 的 stateRef 指向本次研究会话，已登记证据不丢', async () => {
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue(decision({
        kind: 'needs_clarification',
        questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful' }],
        message: '你指的是第几版？',
      })),
    };
    const store = memoryStore();
    const result = await service({ supervisor }, store).research(call());
    expect(result).toMatchObject({
      kind: 'needs_clarification',
      clarificationQuestion: '你指的是第几版？',
      stateRef: 'task-1:research:0',
    });
    expect(store.evidenceCount()).toBe(1);
  });

  it('预算耗尽且一条证据都没拿到 → blocked(budget_exhausted) 且可重试', async () => {
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue(decision({
        kind: 'continue',
        questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'empty' }],
        evidenceRegistrations: [],
        // 排一个「没搜过的新方向」，好让预算闸门（而非重复判重）成为退出原因——
        // 若原样重排 initialActions，会先被 actionDedup 判为 stalled，测不到预算路径。
        nextActions: [{ actionId: 'a2', questionId: 'q1', source: 'book', query: '尺度效应 论证' }],
      })),
    };
    const result = await service({
      supervisor,
      searchBooks: async () => [],
      budget: { searchCalls: 1, readCalls: 0, timeMs: 60_000 },
    }).research(call());
    expect(result).toMatchObject({ kind: 'blocked', reasonCode: 'budget_exhausted', retryable: true });
    // 预算只够一批：第一轮打出去，第二轮进不去
    expect(supervisor.superviseDecision).toHaveBeenCalledTimes(1);
  });

  it('stalled：督导只会重排已搜过的方向时提前收口，不空转到轮次上限', async () => {
    const onRound = vi.fn();
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue(decision({
        kind: 'continue',
        questionEvaluations: [{
          questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: '还缺作者的正面论证',
        }],
        // 与首轮逐字相同 —— 重复劳动，过滤后为空 → stalled
        nextActions: PLAN.initialActions,
      })),
    };
    const result = await service({ supervisor }).research({ ...call(), onRound });
    if (result.kind !== 'completed') throw new Error('expected completed');
    // 第 1 轮后过滤即空即收口，绝不进第 2 轮（不空转到 MAX_SUPERVISOR_ROUNDS）
    expect(supervisor.superviseDecision).toHaveBeenCalledTimes(1);
    // 有证据但问题没收口 → partial，缺口原样保留给用户
    expect(result.output.coverage.status).toBe('partial');
    expect(result.output.coverage.gaps).toEqual(['还缺作者的正面论证']);
    // 拦下的重复动作可观测
    expect(onRound.mock.calls[0][0].droppedRepeatActions).toBe(1);
  });

  it('正常慢收敛不受影响：每轮换新方向时照常进入下一轮', async () => {
    const supervisor = {
      superviseDecision: vi.fn()
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: '还差一层' }],
          nextActions: [{ actionId: 'a2', questionId: 'q1', source: 'book', query: '尺度效应 跨量级' }],
        }))
        .mockResolvedValueOnce(decision()), // 第二轮收口
    };
    const result = await service({ supervisor }).research(call());
    // 换了新方向，判重是空操作，照常进第 2 轮
    expect(supervisor.superviseDecision).toHaveBeenCalledTimes(2);
    expect(result.kind).toBe('completed');
  });

  it('零增量强制收口：连续两轮换措辞重搜但结果全是已见过的 resultRef 时，第二个零增量轮后不再进下一轮', async () => {
    // 用两个问题把轮次上限撑到 5（避免与 C 的单问题 3 轮上限混在一起，测的就是 A 单独的效果）；
    // q2 全程没有动作，只是为了把 questions.length 撑大，不参与本用例的断言。
    const q2 = { ...QUESTION, questionId: 'q2', question: '第二个方向' };
    const plan = { ...PLAN, planType: 'decomposed' as const, questions: [QUESTION, q2] };
    const supervisor = {
      superviseDecision: vi.fn()
        // 第 1 轮：拿到真实新命中（首次搜到 c1），零增量计数不动
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: '还差一层' }],
          nextActions: [{ actionId: 'a2', questionId: 'q1', source: 'book', query: '尺度效应 论证' }],
        }))
        // 第 2 轮：换了措辞，但 searchBooks 桩固定返回同一条 c1——第一个零增量轮，仍给一次机会
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'irrelevant', remainingGap: '还差一层' }],
          nextActions: [{ actionId: 'a3', questionId: 'q1', source: 'book', query: '尺度效应 应用' }],
        }))
        // 第 3 轮：又换了措辞，命中仍是同一条 c1——第二个零增量轮，代码接管收口
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'irrelevant', remainingGap: '还差一层' }],
          nextActions: [{ actionId: 'a4', questionId: 'q1', source: 'book', query: '尺度效应 意义' }],
        })),
    };
    const result = await service({ planner: { plan: async () => plan }, supervisor }).research(call());
    if (result.kind !== 'completed') throw new Error('expected completed');
    // 第二个零增量轮处理完就 break，不会有第 4 次督导调用
    expect(supervisor.superviseDecision).toHaveBeenCalledTimes(3);
    expect(result.output.coverage.status).toBe('partial');
  });

  it('轮次上限随问题数收缩：单问题计划最多 3 轮督导，不陪多问题计划一起跑满 6 轮', async () => {
    // searchBooks 按 actionId 返回不同 resultRef，避免真实新命中触发 A 的零增量收口，
    // 单独测 C 的轮次上限。
    const searchBooks = vi.fn(async ({ action }: { action: { actionId: string } }) => [
      hit({ resultRef: `res:book:b1:${action.actionId}` }),
    ]);
    const supervisor = {
      superviseDecision: vi.fn()
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: '还差一层' }],
          // 登记的 ref 要与本用例 searchBooks 桩的产出一致（res:book:b1:a1），
          // decision() 默认登记的 c1 在这里不存在，证据会建不出来、结果退化成 blocked
          evidenceRegistrations: [{ questionId: 'q1', resultRef: 'res:book:b1:a1', claim: '尺度效应被忽略', relation: 'supports' }],
          nextActions: [{ actionId: 'a2', questionId: 'q1', source: 'book', query: '方向二' }],
        }))
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: '还差一层' }],
          evidenceRegistrations: [],
          nextActions: [{ actionId: 'a3', questionId: 'q1', source: 'book', query: '方向三' }],
        }))
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: '还差一层' }],
          evidenceRegistrations: [],
          nextActions: [{ actionId: 'a4', questionId: 'q1', source: 'book', query: '方向四' }],
        })),
    };
    const result = await service({ supervisor, searchBooks }).research(call());
    if (result.kind !== 'completed') throw new Error('expected completed');
    // 单问题：Math.min(6, 1*2+1) = 3 轮封顶，第 3 轮处理完就退出循环，不会有第 4 次督导调用
    expect(supervisor.superviseDecision).toHaveBeenCalledTimes(3);
    expect(result.output.coverage.status).toBe('partial');
  });

  it('planPatch 中途加问题后轮次上限相应放宽：不卡在旧问题数算出的上限', async () => {
    const q2 = { ...QUESTION, questionId: 'q2', question: '第二个方向' };
    const searchBooks = vi.fn(async ({ action }: { action: { actionId: string } }) => [
      hit({ resultRef: `res:book:b1:${action.actionId}` }),
    ]);
    const supervisor = {
      superviseDecision: vi.fn()
        // 第 1 轮：单问题计划本该 3 轮封顶，但这一轮把问题数追加到 2，上限随之放宽到 5
        .mockResolvedValueOnce({
          decision: decision({
            kind: 'continue',
            questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: 'x' }],
            nextActions: [{ actionId: 'a2', questionId: 'q1', source: 'book', query: '方向二' }],
          }).decision,
          questions: [QUESTION, q2],
        })
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: 'x' }],
          nextActions: [{ actionId: 'a3', questionId: 'q1', source: 'book', query: '方向三' }],
        }))
        .mockResolvedValueOnce(decision({
          kind: 'continue',
          questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful', remainingGap: 'x' }],
          nextActions: [{ actionId: 'a4', questionId: 'q1', source: 'book', query: '方向四' }],
        }))
        // 第 4 轮才收口——若上限仍按最初的单问题算成 3，压根轮不到这一次调用
        .mockResolvedValueOnce(decision()),
    };
    const result = await service({ supervisor, searchBooks }).research(call());
    expect(supervisor.superviseDecision).toHaveBeenCalledTimes(4);
    expect(result.kind).toBe('completed');
  });

  it('检索预算不足时截断本批动作，searchCalls 不会被打成负数', async () => {
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue(decision()),
    };
    const searchBooks = vi.fn().mockResolvedValue([hit()]);
    const onRound = vi.fn();
    // 计划排了 3 条动作，预算只剩 2 次
    const plan = {
      ...PLAN,
      initialActions: ['a1', 'a2', 'a3'].map(id => ({
        actionId: id, questionId: 'q1', source: 'book' as const, query: `查询 ${id}`,
      })),
    };
    await service({
      planner: { plan: async () => plan },
      supervisor,
      searchBooks,
      budget: { searchCalls: 2, readCalls: 6, timeMs: 60_000 },
    }).research({ ...call(), onRound });
    expect(searchBooks).toHaveBeenCalledTimes(2);
    expect(onRound.mock.calls[0][0]).toMatchObject({ actionCount: 2, remainingSearchCalls: 0 });
  });

  it('联网中途断腿且书内不可用 → tool_unavailable 且可重试，而不是「没有材料」', async () => {
    const webPlan = {
      ...PLAN,
      questions: [{ ...QUESTION, targetRefs: [], requiredSources: ['web' as const] }],
      initialActions: [{ actionId: 'a1', questionId: 'q1', source: 'web' as const, query: '最新进展' }],
    };
    const supervisor = { superviseDecision: vi.fn() };
    const result = await service({
      planner: { plan: async () => webPlan },
      supervisor,
      resolveCapabilities: async () => ({ allowedSources: ['web'] }),
      searchWeb: async () => ({ results: [], unavailable: true }),
    }).research(call());
    expect(result).toMatchObject({
      kind: 'blocked', reasonCode: 'tool_unavailable', retryable: true,
    });
    // 断腿当轮就收口，不再多烧一次督导调用
    expect(supervisor.superviseDecision).not.toHaveBeenCalled();
  });

  it('续跑保住上一轮的阶段结论——它没有 DB 列，只能随载荷往返', async () => {
    const store = memoryStore();
    await service({}, store).research(call());

    // 第二次：q1 已 resolved，不再进入本批，Supervisor 也不会重新给结论
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue({
        decision: {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          kind: 'complete',
          questionEvaluations: [],
          evidenceRegistrations: [],
          nextActions: [],
        },
        questions: [QUESTION],
      }),
    };
    const result = await service({ supervisor }, store).research(call());
    if (result.kind !== 'completed') throw new Error('expected completed');
    expect(result.output.findings[0].conclusion).toBe('作者认为尺度效应被忽略了');
    expect(result.output.coverage.status).toBe('complete');
  });

  it('持久化载荷形状不合时整体放弃续跑、重新规划，绝不带着残缺计划报 complete', async () => {
    const store = memoryStore();
    // 旧版本写下的 spec：还没有 targetRefs / requiredSources
    store.seed(
      { questionId: 'q1', status: 'in_progress', attemptHistory: [], evidenceIds: [] },
      { spec: { questionId: 'q1', question: '旧题面', dependsOn: [] }, results: [] },
    );
    const planner = { plan: vi.fn().mockResolvedValue(PLAN) };
    const result = await service({ planner }, store).research(call());
    expect(planner.plan).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe('completed');
  });

  it('外发进度文案与每轮计量，供 UI 与 BEV-365 看板各取所需', async () => {
    const onProgress = vi.fn();
    const onRound = vi.fn();
    await service().research({ ...call(), onProgress, onRound });
    expect(onProgress.mock.calls.map(c => c[0])).toEqual([
      '开始查证。',
      '正在检索：经验主义 批判',
      '已找到 1 条可引用的材料。',
    ]);
    expect(onRound).toHaveBeenCalledTimes(1);
    expect(onRound.mock.calls[0][0]).toMatchObject({
      // 1 基：评测层用 Math.max 统计轮数，0 基会永远少算一轮
      round: 1,
      planType: 'single',
      questionCount: 1,
      actionCount: 1,
      failedActions: 0,
      emptyActions: 0,
      resultCount: 1,
      newEvidenceCount: 1,
      decision: 'complete',
      remainingSearchCalls: 11,
    });
  });

  it('每轮只落盘本轮变动过的问题，不整表重写', async () => {
    const store = memoryStore();
    const q2 = { ...QUESTION, questionId: 'q2', question: '第二个方向' };
    // 两个问题，但只给 q1 排了检索动作，Supervisor 也只评估 q1
    const plan = { ...PLAN, planType: 'decomposed' as const, questions: [QUESTION, q2] };
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue({
        decision: decision().decision,
        questions: [QUESTION, q2],
      }),
    };
    await service({ planner: { plan: async () => plan }, supervisor }, store).research(call());

    // q1：建会话时一次 + 本轮变动一次。q2 本轮一个字都没变，只该有建会话那一次
    expect(store.upsertsFor('q1')).toBe(2);
    expect(store.upsertsFor('q2')).toBe(1);
  });

  it('续跑不把刚读出来的行原样写回去', async () => {
    const store = memoryStore();
    await service({}, store).research(call());
    store.resetUpserts();

    // 续跑首轮空批次，q1 已 resolved 不再进本批；只有督导重新评估它才该落盘
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue({
        decision: {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          kind: 'complete',
          questionEvaluations: [],
          evidenceRegistrations: [],
          nextActions: [],
        },
        questions: [QUESTION],
      }),
    };
    await service({ supervisor }, store).research(call());
    expect(store.upsertsFor('q1')).toBe(0);
  });

  it('重启续跑：已 resolved 的问题不重搜、不重跑 Planner、证据不重复登记', async () => {
    const store = memoryStore();
    await service({}, store).research(call());
    const evidenceAfterFirst = store.evidenceCount();

    const planner = { plan: vi.fn() };
    const searchBooks = vi.fn();
    const supervisor = {
      superviseDecision: vi.fn().mockResolvedValue(decision()),
    };
    const result = await service({ planner, searchBooks, supervisor }, store).research(call());

    expect(planner.plan).not.toHaveBeenCalled();
    // 续跑首轮是空批次：没有检索被重放
    expect(searchBooks).not.toHaveBeenCalled();
    expect(supervisor.superviseDecision.mock.calls[0][0].context.batch).toEqual([]);
    expect(store.evidenceCount()).toBe(evidenceAfterFirst);
    expect(result.kind).toBe('completed');
  });
});

describe('buildEvidence', () => {
  const registration = {
    questionId: 'q1', resultRef: 'res:book:b1:c1', claim: '论断', relation: 'supports' as const,
  };
  const deps = { readWebpage: vi.fn(), now: () => '2026-07-25T00:00:00.000Z' };

  it('证据 id 由 questionId + resultRef 确定性派生，续跑时算得出同一个', () => {
    expect(evidenceId('q1', 'res:book:b1:c1')).toBe('ev:q1:res:book:b1:c1');
  });

  it('缺 CFI 的命中拼不出合法 locator，直接丢弃而不是写一条会在校验时炸的证据', async () => {
    const broken = hit({ citable: false, book: { ...hit().book!, cfiStart: undefined } });
    const evidence = await buildEvidence(
      { registrations: [registration], results: new Map([[broken.resultRef, broken]]), budget: { readCalls: 0 } },
      deps,
    );
    expect(evidence).toEqual([]);
  });

  it('web 摘要过短时补一次正文，并扣减 readCalls', async () => {
    const web: NormalizedSearchResult = {
      resultRef: 'res:web:https://example.com/a', actionId: 'a1', questionId: 'q1',
      source: 'web', title: '标题', snippet: '太短', citable: true,
      web: { url: 'https://example.com/a', publisher: '示例站' },
    };
    const readWebpage = vi.fn().mockResolvedValue({ content: '很长的正文'.repeat(50) });
    const budget = { readCalls: 1 };
    const [evidence] = await buildEvidence(
      { registrations: [{ ...registration, resultRef: web.resultRef }], results: new Map([[web.resultRef, web]]), budget },
      { ...deps, readWebpage },
    );
    expect(readWebpage).toHaveBeenCalledWith('https://example.com/a');
    expect(budget.readCalls).toBe(0);
    if (evidence.sourceType !== 'web') throw new Error('expected web evidence');
    expect(evidence.excerpt?.length).toBeGreaterThan(100);
    expect(evidence.accessedAt).toBe('2026-07-25T00:00:00.000Z');
  });

  it('readCalls 见底时不再补正文，沿用摘要', async () => {
    const web: NormalizedSearchResult = {
      resultRef: 'res:web:https://example.com/b', actionId: 'a1', questionId: 'q1',
      source: 'web', title: '标题', snippet: '短摘要', citable: true,
      web: { url: 'https://example.com/b' },
    };
    const readWebpage = vi.fn();
    const [evidence] = await buildEvidence(
      {
        registrations: [{ ...registration, resultRef: web.resultRef }],
        results: new Map([[web.resultRef, web]]),
        budget: { readCalls: 0 },
      },
      { ...deps, readWebpage },
    );
    expect(readWebpage).not.toHaveBeenCalled();
    if (evidence.sourceType !== 'web') throw new Error('expected web evidence');
    expect(evidence.excerpt).toBe('短摘要');
  });

  it('并发构建也不超支 readCalls——预算在第一个 await 之前就扣完了', async () => {
    const results = new Map<string, NormalizedSearchResult>();
    const registrations = Array.from({ length: 5 }, (_, i) => {
      const resultRef = `res:web:https://example.com/p${i}`;
      results.set(resultRef, {
        resultRef, actionId: 'a1', questionId: 'q1', source: 'web',
        title: `标题 ${i}`, snippet: '太短', citable: true,
        web: { url: `https://example.com/p${i}` },
      });
      return { ...registration, resultRef };
    });
    // 五条都想补正文，但只有两次 readCalls
    const readWebpage = vi.fn().mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      return { content: '正文'.repeat(200) };
    });
    const budget = { readCalls: 2 };
    const evidence = await buildEvidence({ registrations, results, budget }, { ...deps, readWebpage });

    expect(readWebpage).toHaveBeenCalledTimes(2);
    expect(budget.readCalls).toBe(0);
    // 没补到正文的三条仍是合法证据，只是沿用短摘要
    expect(evidence).toHaveLength(5);
  });
});
