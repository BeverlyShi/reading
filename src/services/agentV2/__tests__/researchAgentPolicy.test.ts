/**
 * researchAgentPolicy.test.ts — 研究环 Policy 纯单测（方案 §五-阶段1 第 1-4 项）
 *
 * 全部用例只调纯函数：不打库、不调模型、不 import loopDriver（工程验收 6.2 第 1 条
 * 「路由 policy 可纯单元测试」）。覆盖正常闭环、四类 no-revision 失败边与各自预算、
 * 最后一批证据先评估再收口、stale assessment 拒绝路由、§3.8 退出矩阵每一行，以及 stop
 * reason 映射的穷尽性与往返。
 *
 * P2-3：Action Resolver 已整体删除——不足预算耗尽前统一按同一种 `retry_acquisition` 意图恢复
 * （不再有「首次换向 vs 之后重试」的分支），Runtime 侧原地再问一次 Gate（loopDriver.ts
 * repairAssessment），不再由 Policy 区分「换不换向」。
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_NO_REVISION_STREAK_LIMITS,
  EMPTY_NO_REVISION_STREAKS,
  NO_REVISION_BUDGET_SEMANTICS,
  RESEARCH_AGENT_STATES,
  accumulateStreaks,
  classifyNoRevision,
  consumesToolBudget,
  decidePrecheck,
  hasUnassessedRevision,
  isAssessmentStale,
  policyGuardVerdictOf,
  routeAfterAssessment,
  type AcquisitionOutcomeKind,
  type PolicyAssessment,
  type ResearchLoopSnapshot,
} from '../research/researchAgentPolicy';
import {
  blockedReasonCodeForStopReason,
  guardDimensionForStopReason,
  isBlockedReasonCode,
  isGuardClosureDimension,
  stopReasonForBlockedReasonCode,
  stopReasonForGuardDimension,
  type BlockedReasonCode,
  type GuardClosureDimension,
} from '../research/researchStopReason';
import { DEFAULT_LOOP_LIMITS } from '../research/loopGuard';
import { closureReasonForGuardDimension } from '../protocol';

const GUARD_DIMENSIONS: GuardClosureDimension[] = [
  'max_turns',
  'max_search_calls',
  'max_page_reads',
  'max_elapsed_ms',
  'no_progress',
  'duplicate_query_loop',
  'protocol_repair_exhausted',
  'sources_exhausted',
  // 阶段 3 接通：剩余 required 缺口全部被逐 gap 尝试上限判死
  'gap_attempt_limit',
];

function assessment(overrides: Partial<PolicyAssessment> = {}): PolicyAssessment {
  return {
    evidenceRevisionId: 'rev-1',
    verdict: 'insufficient',
    nextAcquisitions: [
      { kind: 'search', gapId: 'gap-1', query: '皮质醇 体重', queryLanguage: 'zh' },
    ],
    openRequiredGapIds: ['gap-1'],
    ...overrides,
  };
}

function snapshot(overrides: Partial<ResearchLoopSnapshot> = {}): ResearchLoopSnapshot {
  return {
    guard: { kind: 'continue' },
    allSourcesExhausted: false,
    hasCitableEvidence: true,
    latestRevisionId: 'rev-1',
    latestAssessment: assessment(),
    streaks: { ...EMPTY_NO_REVISION_STREAKS },
    consumedActionKeys: [],
    ...overrides,
  };
}

describe('状态与预算常量', () => {
  it('状态集合与方案 §3.1 一致', () => {
    expect([...RESEARCH_AGENT_STATES]).toEqual([
      'PRECHECK',
      'ACQUIRE_EVIDENCE',
      'ASSESS_EVIDENCE',
      'CLASSIFY_NO_REVISION',
      'PACKAGE_COMPLETE',
      'PACKAGE_PARTIAL',
      'BLOCKED',
    ]);
  });

  it('streak 阈值复用 loopGuard 现有口径，不发明新数字', () => {
    expect(DEFAULT_NO_REVISION_STREAK_LIMITS.evidence).toBe(DEFAULT_LOOP_LIMITS.maxConsecutiveNoNewCandidateTurns);
    expect(DEFAULT_NO_REVISION_STREAK_LIMITS.duplicate).toBe(DEFAULT_LOOP_LIMITS.maxConsecutiveNoNewCandidateTurns);
    expect(DEFAULT_NO_REVISION_STREAK_LIMITS.protocol).toBe(DEFAULT_LOOP_LIMITS.maxConsecutiveProtocolRepairTurns);
    expect(DEFAULT_NO_REVISION_STREAK_LIMITS.source).toBe(1);
  });

  it('§3.6 预算语义：duplicate/protocol/source 不消耗真实工具预算，其余消耗', () => {
    expect(consumesToolBudget('empty')).toBe(true);
    expect(consumesToolBudget('failure')).toBe(true);
    expect(consumesToolBudget('known_alias_only')).toBe(true);
    expect(consumesToolBudget('new_revision')).toBe(true);
    expect(consumesToolBudget('duplicate')).toBe(false);
    expect(consumesToolBudget('protocol')).toBe(false);
    expect(consumesToolBudget('source_exhausted')).toBe(false);
  });

  it('每个取证结果分类都声明了预算语义（新增分类必须同步这张表）', () => {
    const kinds: AcquisitionOutcomeKind[] = [
      'new_revision', 'no_acquisition', 'empty', 'failure', 'known_alias_only', 'duplicate', 'protocol',
      'source_exhausted',
    ];
    expect(Object.keys(NO_REVISION_BUDGET_SEMANTICS).sort()).toEqual([...kinds].sort());
  });

  it('新 revision 重置全部 streak，失败只累加自己那一桶', () => {
    const afterEmpty = accumulateStreaks(EMPTY_NO_REVISION_STREAKS, { kind: 'empty' });
    expect(afterEmpty).toEqual({ evidence: 1, duplicate: 0, protocol: 0, source: 0 });
    const afterFailure = accumulateStreaks(afterEmpty, { kind: 'failure' });
    expect(afterFailure.evidence).toBe(2);
    const afterDuplicate = accumulateStreaks(afterFailure, { kind: 'duplicate' });
    expect(afterDuplicate).toEqual({ evidence: 2, duplicate: 1, protocol: 0, source: 0 });
    expect(accumulateStreaks(afterDuplicate, { kind: 'new_revision' })).toEqual(EMPTY_NO_REVISION_STREAKS);
  });

  // P2-4：no_acquisition（本轮根本没有发起过取证）既不是"成功"也不属于任何失败桶，
  // 不能再用 `undefined ?? empty` 把它和 empty/new_revision 三个不同事实压成一处。
  it('no_acquisition 不计入任何 streak 桶，也不重置已经累积的其它桶', () => {
    const afterDuplicate = accumulateStreaks(EMPTY_NO_REVISION_STREAKS, { kind: 'duplicate' });
    const afterNoAcquisition = accumulateStreaks(afterDuplicate, { kind: 'no_acquisition' });
    expect(afterNoAcquisition).toEqual(afterDuplicate);
  });

  it('no_acquisition 没有归属桶，classifyNoRevision 永远判 recover，不会自行耗尽收口', () => {
    let state = snapshot();
    for (let i = 0; i < 20; i += 1) {
      const decision = classifyNoRevision({ kind: 'no_acquisition' }, state);
      expect(decision.type).toBe('recover');
      expect(decision.streaks).toEqual(EMPTY_NO_REVISION_STREAKS);
      state = { ...state, streaks: decision.streaks };
    }
  });
});

describe('正常闭环 Acquire → Assess → insufficient → Acquire', () => {
  it('precheck 放行到取证', () => {
    expect(decidePrecheck(snapshot())).toEqual({ type: 'continue', next: 'ACQUIRE_EVIDENCE' });
  });

  it('insufficient 且预算允许时按 nextAcquisitions 继续取证', () => {
    const current = assessment();
    const route = routeAfterAssessment(current, snapshot({ latestAssessment: current }));
    expect(route).toEqual({
      type: 'next_acquisition',
      next: 'ACQUIRE_EVIDENCE',
      intents: current.nextAcquisitions,
    });
  });

  it('insufficient 但没有可映射意图时交给 Runtime 原地修正（P2-3：不再是 Action Resolver）', () => {
    const current = assessment({ nextAcquisitions: [] });
    expect(routeAfterAssessment(current, snapshot({ latestAssessment: current }))).toEqual({
      type: 'resolve_action',
      next: 'ACQUIRE_EVIDENCE',
      cause: 'no_mappable_intent',
    });
  });

  it('sufficient 直接 PACKAGE_COMPLETE 并携带 assessment', () => {
    const current = assessment({ verdict: 'sufficient', nextAcquisitions: [], openRequiredGapIds: [] });
    expect(routeAfterAssessment(current, snapshot({ latestAssessment: current }))).toEqual({
      type: 'package',
      exit: { state: 'PACKAGE_COMPLETE', trigger: 'gate_sufficient', assessment: current },
    });
  });
});

describe('最后一批证据必须先评估再收口（§3.1 末段）', () => {
  it('guard 请求收口 + 存在未评估 revision 时，precheck 选评估', () => {
    const state = snapshot({
      guard: {
        kind: 'force_closure',
        dimension: 'max_search_calls',
        stopReason: { kind: 'budget_exhausted', dimension: 'search_calls' },
      },
      latestRevisionId: 'rev-2',
      latestAssessment: assessment({ evidenceRevisionId: 'rev-1' }),
    });
    expect(hasUnassessedRevision(state)).toBe(true);
    expect(decidePrecheck(state)).toEqual({
      type: 'assess_first',
      next: 'ASSESS_EVIDENCE',
      evidenceRevisionId: 'rev-2',
    });
  });

  it('从未评估过（无 assessment）同样先评估，不被 guard 抢先收口', () => {
    const state = snapshot({
      guard: {
        kind: 'force_closure',
        dimension: 'max_turns',
        stopReason: { kind: 'budget_exhausted', dimension: 'turns' },
      },
      latestAssessment: undefined,
    });
    expect(decidePrecheck(state)).toMatchObject({ type: 'assess_first', evidenceRevisionId: 'rev-1' });
  });

  it('评估完成后同一 guard 收口才生效：证据不足 → PACKAGE_PARTIAL 带 stop reason', () => {
    const current = assessment({ evidenceRevisionId: 'rev-2' });
    const state = snapshot({
      guard: {
        kind: 'force_closure',
        dimension: 'max_search_calls',
        stopReason: { kind: 'budget_exhausted', dimension: 'search_calls' },
      },
      latestRevisionId: 'rev-2',
      latestAssessment: current,
    });
    expect(routeAfterAssessment(current, state)).toEqual({
      type: 'package',
      exit: {
        state: 'PACKAGE_PARTIAL',
        trigger: 'guard_limit',
        stopReason: { kind: 'budget_exhausted', dimension: 'search_calls' },
        assessment: current,
      },
    });
  });

  it('恰好耗尽预算的那一批证据若被判足，仍是 PACKAGE_COMPLETE 而非 partial', () => {
    const current = assessment({
      evidenceRevisionId: 'rev-2',
      verdict: 'sufficient',
      nextAcquisitions: [],
      openRequiredGapIds: [],
    });
    const state = snapshot({
      guard: {
        kind: 'force_closure',
        dimension: 'max_search_calls',
        stopReason: { kind: 'budget_exhausted', dimension: 'search_calls' },
      },
      latestRevisionId: 'rev-2',
      latestAssessment: current,
    });
    expect(routeAfterAssessment(current, state)).toEqual({
      type: 'package',
      exit: { state: 'PACKAGE_COMPLETE', trigger: 'gate_sufficient', assessment: current },
    });
  });
});

describe('stale assessment 禁止路由与收口（§3.6 末段）', () => {
  it('assessment 绑定 R0、registry 已到 R1 时判 stale', () => {
    const stale = assessment({ evidenceRevisionId: 'rev-0' });
    expect(isAssessmentStale(stale, 'rev-1')).toBe(true);
    expect(routeAfterAssessment(stale, snapshot({ latestRevisionId: 'rev-1' }))).toEqual({
      type: 'stale',
      next: 'ASSESS_EVIDENCE',
      evidenceRevisionId: 'rev-1',
    });
  });

  it('stale + guard 收口时也不得 package，仍必须先评估 R1', () => {
    const stale = assessment({ evidenceRevisionId: 'rev-0', verdict: 'sufficient', nextAcquisitions: [] });
    const state = snapshot({
      latestRevisionId: 'rev-1',
      latestAssessment: stale,
      guard: {
        kind: 'force_closure',
        dimension: 'max_turns',
        stopReason: { kind: 'budget_exhausted', dimension: 'turns' },
      },
    });
    expect(routeAfterAssessment(stale, state)).toMatchObject({ type: 'stale' });
    expect(decidePrecheck(state)).toMatchObject({ type: 'assess_first' });
  });

  /**
   * 阶段 2：Gate 本轮不可用（未装配/降级）不再伪装成「没有 revision」——revision 仍是登记簿
   * 事实，因此绑定 R0 的旧 assessment 依然 stale，不得拿去 complete，只能按收口请求走 partial。
   */
  it('Gate 不可用时不再要求评估，但绑定旧 revision 的 assessment 仍不得用于 complete', () => {
    const stale = assessment({ evidenceRevisionId: 'rev-0', verdict: 'sufficient', nextAcquisitions: [] });
    const state = snapshot({
      latestRevisionId: 'rev-1',
      latestAssessment: stale,
      evidenceAssessmentUnavailable: true,
      guard: {
        kind: 'force_closure',
        dimension: 'max_turns',
        stopReason: { kind: 'budget_exhausted', dimension: 'turns' },
      },
    });
    expect(hasUnassessedRevision(state)).toBe(false);
    expect(decidePrecheck(state)).toMatchObject({
      type: 'close',
      exit: { state: 'PACKAGE_PARTIAL', trigger: 'guard_limit' },
    });
  });

  it('revision 未变化时同一 assessment 仍可用', () => {
    const current = assessment();
    expect(isAssessmentStale(current, 'rev-1')).toBe(false);
    expect(hasUnassessedRevision(snapshot({ latestAssessment: current }))).toBe(false);
  });
});

describe('CLASSIFY_NO_REVISION：四类失败边的 streak 累计与收口', () => {
  const cases: Array<{
    kind: Exclude<AcquisitionOutcomeKind, 'new_revision'>;
    bucket: 'evidence' | 'duplicate' | 'protocol' | 'source';
    limit: number;
    stopReason: unknown;
    trigger: string;
  }> = [
    {
      kind: 'empty',
      bucket: 'evidence',
      limit: DEFAULT_NO_REVISION_STREAK_LIMITS.evidence,
      stopReason: { kind: 'no_new_evidence', streak: 'evidence_no_progress' },
      trigger: 'guard_limit',
    },
    {
      kind: 'failure',
      bucket: 'evidence',
      limit: DEFAULT_NO_REVISION_STREAK_LIMITS.evidence,
      stopReason: { kind: 'no_new_evidence', streak: 'evidence_no_progress' },
      trigger: 'guard_limit',
    },
    {
      kind: 'duplicate',
      bucket: 'duplicate',
      limit: DEFAULT_NO_REVISION_STREAK_LIMITS.duplicate,
      stopReason: { kind: 'no_new_evidence', streak: 'duplicate_query_loop' },
      trigger: 'guard_limit',
    },
    {
      kind: 'protocol',
      bucket: 'protocol',
      limit: DEFAULT_NO_REVISION_STREAK_LIMITS.protocol,
      stopReason: { kind: 'protocol_repair_exhausted' },
      trigger: 'protocol_fallback',
    },
  ];

  for (const testCase of cases) {
    it(`${testCase.kind}：未达阈值先恢复，达到阈值后收口为 partial`, () => {
      let state = snapshot();
      for (let attempt = 1; attempt < testCase.limit; attempt += 1) {
        const decision = classifyNoRevision({ kind: testCase.kind }, state);
        expect(decision.type).toBe('recover');
        expect(decision.streaks[testCase.bucket]).toBe(attempt);
        state = { ...state, streaks: decision.streaks };
      }
      const closing = classifyNoRevision({ kind: testCase.kind }, state);
      expect(closing.streaks[testCase.bucket]).toBe(testCase.limit);
      expect(closing).toMatchObject({
        type: 'close',
        exit: { state: 'PACKAGE_PARTIAL', trigger: testCase.trigger, stopReason: testCase.stopReason },
      });
    });
  }

  it('empty 只累加 evidence 桶，不动 duplicate/protocol 预算', () => {
    const decision = classifyNoRevision({ kind: 'empty' }, snapshot());
    expect(decision.streaks).toEqual({ evidence: 1, duplicate: 0, protocol: 0, source: 0 });
  });

  it('source_exhausted 第一次就收口，且带上 gapId', () => {
    const decision = classifyNoRevision(
      { kind: 'source_exhausted', gapId: 'gap-1' },
      snapshot(),
    );
    expect(decision).toMatchObject({
      type: 'close',
      exit: {
        state: 'PACKAGE_PARTIAL',
        trigger: 'guard_limit',
        stopReason: { kind: 'source_exhausted', gapId: 'gap-1' },
      },
    });
  });

  it('无任何 citable 证据时连续两次 empty 收口为 BLOCKED / no_usable_evidence', () => {
    let state = snapshot({
      hasCitableEvidence: false,
      latestRevisionId: undefined,
      latestAssessment: undefined,
    });
    const first = classifyNoRevision({ kind: 'empty' }, state);
    expect(first.type).toBe('recover');
    state = { ...state, streaks: first.streaks };
    expect(classifyNoRevision({ kind: 'empty' }, state)).toMatchObject({
      type: 'close',
      exit: { state: 'BLOCKED', stopReason: { kind: 'no_usable_evidence' } },
    });
  });

  it('streak 耗尽也不能越过未评估 revision——必须先补评估', () => {
    const state = snapshot({
      streaks: { ...EMPTY_NO_REVISION_STREAKS, evidence: DEFAULT_NO_REVISION_STREAK_LIMITS.evidence - 1 },
      latestRevisionId: 'rev-2',
      latestAssessment: assessment({ evidenceRevisionId: 'rev-1' }),
    });
    expect(classifyNoRevision({ kind: 'empty' }, state)).toMatchObject({
      type: 'assess_first',
      evidenceRevisionId: 'rev-2',
    });
  });

  it('收口时复用同 revision 的 assessment（有证据 + open gap → partial 带 assessment）', () => {
    const current = assessment();
    const state = snapshot({
      streaks: { ...EMPTY_NO_REVISION_STREAKS, evidence: DEFAULT_NO_REVISION_STREAK_LIMITS.evidence - 1 },
      latestAssessment: current,
    });
    expect(classifyNoRevision({ kind: 'empty' }, state)).toMatchObject({
      type: 'close',
      exit: { state: 'PACKAGE_PARTIAL', assessment: current },
    });
  });

  it('有新 revision 的结果不该进这条边', () => {
    expect(() => classifyNoRevision({ kind: 'new_revision' }, snapshot())).toThrow(/无新 revision/);
  });
});

describe('no-revision 恢复意图（P2-3：不再有 Resolver 换向，统一按 retry_acquisition 恢复）', () => {
  it('未耗尽预算时恢复意图恒是 retry_acquisition，并带上排除的已消费动作', () => {
    const decision = classifyNoRevision(
      { kind: 'empty' },
      snapshot({ consumedActionKeys: ['a1'] }),
    );
    expect(decision).toMatchObject({
      type: 'recover',
      next: 'PRECHECK',
      intent: { kind: 'retry_acquisition', cause: 'empty', excludeActionKeys: ['a1'] },
    });
  });

  it('stale assessment 不影响恢复意图（未评估 revision 的否决只在收口时生效）', () => {
    const decision = classifyNoRevision(
      { kind: 'duplicate' },
      snapshot({
        latestRevisionId: 'rev-2',
        latestAssessment: assessment({ evidenceRevisionId: 'rev-1' }),
        // 未评估 revision 的否决只在收口时生效，这里 streak 未满，仍走 recover
      }),
    );
    expect(decision).toMatchObject({ type: 'recover', intent: { kind: 'retry_acquisition', cause: 'duplicate' } });
  });
});

describe('退出矩阵（§3.8）逐行', () => {
  it('第 1 行 最新 revision 已评估且充分 → PACKAGE_COMPLETE', () => {
    const current = assessment({ verdict: 'sufficient', nextAcquisitions: [], openRequiredGapIds: [] });
    expect(routeAfterAssessment(current, snapshot({ latestAssessment: current }))).toMatchObject({
      exit: { state: 'PACKAGE_COMPLETE', trigger: 'gate_sufficient' },
    });
  });

  it('第 2 行 guard/来源耗尽且有部分证据 → PACKAGE_PARTIAL', () => {
    const state = snapshot({ allSourcesExhausted: true });
    expect(decidePrecheck(state)).toEqual({
      type: 'close',
      exit: {
        state: 'PACKAGE_PARTIAL',
        trigger: 'guard_limit',
        stopReason: { kind: 'source_exhausted' },
        assessment: state.latestAssessment,
      },
    });
  });

  it('第 2 行 已标记 forced_closure 的会话按原维度收口，不改归因', () => {
    expect(decidePrecheck(snapshot({ forcedClosure: 'no_progress' }))).toMatchObject({
      type: 'close',
      exit: {
        state: 'PACKAGE_PARTIAL',
        stopReason: { kind: 'no_new_evidence', streak: 'evidence_no_progress' },
      },
    });
  });

  it('第 3 行 guard 判死且无证据 → BLOCKED', () => {
    const state = snapshot({
      hasCitableEvidence: false,
      latestRevisionId: undefined,
      latestAssessment: undefined,
      guard: { kind: 'blocked', stopReason: { kind: 'no_usable_evidence' } },
    });
    expect(decidePrecheck(state)).toEqual({
      type: 'close',
      exit: { state: 'BLOCKED', stopReason: { kind: 'no_usable_evidence' } },
    });
  });

  it('第 3 行 预算耗尽但一条证据都没有时同样 BLOCKED', () => {
    const state = snapshot({
      hasCitableEvidence: false,
      latestRevisionId: undefined,
      latestAssessment: undefined,
      guard: {
        kind: 'force_closure',
        dimension: 'max_turns',
        stopReason: { kind: 'budget_exhausted', dimension: 'turns' },
      },
    });
    expect(decidePrecheck(state)).toEqual({
      type: 'close',
      exit: { state: 'BLOCKED', stopReason: { kind: 'no_usable_evidence' } },
    });
  });

  it('第 4 行 协议失败且有证据 → 确定性 partial（trigger=protocol_fallback）', () => {
    const state = snapshot({
      streaks: { ...EMPTY_NO_REVISION_STREAKS, protocol: DEFAULT_NO_REVISION_STREAK_LIMITS.protocol - 1 },
    });
    expect(classifyNoRevision({ kind: 'protocol' }, state)).toMatchObject({
      type: 'close',
      exit: {
        state: 'PACKAGE_PARTIAL',
        trigger: 'protocol_fallback',
        stopReason: { kind: 'protocol_repair_exhausted' },
      },
    });
  });

  // 矩阵后两行（Compose/Packager 失败、Review degraded）在研究环之外，由 answer 链兜底，
  // 不属于本 Policy 的出口。
});

describe('guard 裁决归一', () => {
  it('continue 原样透传', () => {
    expect(policyGuardVerdictOf('continue')).toEqual({ kind: 'continue' });
  });

  it('forceClosure 携带领域化 stop reason', () => {
    expect(policyGuardVerdictOf({ forceClosure: { dimension: 'max_page_reads' } })).toEqual({
      kind: 'force_closure',
      dimension: 'max_page_reads',
      stopReason: { kind: 'budget_exhausted', dimension: 'page_reads' },
    });
  });

  it('blocked 走 reasonCode 映射', () => {
    expect(policyGuardVerdictOf({ blocked: { reasonCode: 'no_usable_evidence', message: 'x' } })).toEqual({
      kind: 'blocked',
      stopReason: { kind: 'no_usable_evidence' },
    });
  });

  it('未收录的 dimension / reasonCode 一律抛错，不静默降级', () => {
    expect(() => policyGuardVerdictOf({ forceClosure: { dimension: 'made_up' } })).toThrow(/未收录/);
    expect(() => policyGuardVerdictOf({ blocked: { reasonCode: 'made_up', message: 'x' } })).toThrow(/未收录/);
    expect(() => policyGuardVerdictOf({ blocked: { reasonCode: 'research_failed', message: 'x' } }))
      .toThrow(/没有可用的终止原因/);
  });
});

describe('ResearchStopReason 映射（§3.5 / §3.10）', () => {
  it('loopGuard 的每个 dimension 都有领域值，且能无损往返', () => {
    for (const dimension of GUARD_DIMENSIONS) {
      const reason = stopReasonForGuardDimension(dimension);
      expect(reason).toBeTruthy();
      expect(guardDimensionForStopReason(reason)).toBe(dimension);
    }
  });

  it('预算四维分别映射到 budget_exhausted 的四个 dimension', () => {
    expect(stopReasonForGuardDimension('max_turns')).toEqual({ kind: 'budget_exhausted', dimension: 'turns' });
    expect(stopReasonForGuardDimension('max_search_calls'))
      .toEqual({ kind: 'budget_exhausted', dimension: 'search_calls' });
    expect(stopReasonForGuardDimension('max_page_reads'))
      .toEqual({ kind: 'budget_exhausted', dimension: 'page_reads' });
    expect(stopReasonForGuardDimension('max_elapsed_ms'))
      .toEqual({ kind: 'budget_exhausted', dimension: 'elapsed_time' });
  });

  it('no_progress 与 duplicate_query_loop 不被压成同一个失败值', () => {
    expect(stopReasonForGuardDimension('no_progress'))
      .not.toEqual(stopReasonForGuardDimension('duplicate_query_loop'));
  });

  it('未知 dimension 在边界被识别出来（不进映射函数）', () => {
    expect(isGuardClosureDimension('max_turns')).toBe(true);
    expect(isGuardClosureDimension('research_failed')).toBe(false);
    expect(() => stopReasonForGuardDimension('research_failed' as GuardClosureDimension)).toThrow(/未收录/);
  });

  it('blocked reasonCode 映射：research_failed 是原因已丢失的显式 null，不伪造', () => {
    expect(stopReasonForBlockedReasonCode('no_usable_evidence')).toEqual({ kind: 'no_usable_evidence' });
    expect(stopReasonForBlockedReasonCode('invalid_researcher_output'))
      .toEqual({ kind: 'protocol_repair_exhausted' });
    expect(stopReasonForBlockedReasonCode('research_failed')).toBeNull();
    expect(isBlockedReasonCode('nope')).toBe(false);
    expect(() => stopReasonForBlockedReasonCode('nope' as BlockedReasonCode)).toThrow(/未收录/);
  });

  it('BLOCKED 出口反向映射只接受两种终止原因', () => {
    expect(blockedReasonCodeForStopReason({ kind: 'no_usable_evidence' })).toBe('no_usable_evidence');
    expect(blockedReasonCodeForStopReason({ kind: 'protocol_repair_exhausted' }))
      .toBe('invalid_researcher_output');
    expect(() => blockedReasonCodeForStopReason({ kind: 'budget_exhausted', dimension: 'turns' }))
      .toThrow(/不是 BLOCKED 出口/);
  });

  // 阶段 3：gap_attempt_limit 已接通事实来源（canonical 快照的逐 gap blocked），因此有了自己的
  // guard 维度与 ClosureReason；反解回 stop reason 时拿不回 gapId（那一列只存维度），不伪造。
  it('gap_attempt_limit 接通后有专属 guard 维度，且往返不伪造 gapId', () => {
    expect(guardDimensionForStopReason({ kind: 'gap_attempt_limit', gapId: 'gap-1' }))
      .toBe('gap_attempt_limit');
    expect(stopReasonForGuardDimension('gap_attempt_limit')).toEqual({ kind: 'gap_attempt_limit' });
    expect(closureReasonForGuardDimension('gap_attempt_limit')).toBe('gap_attempt_limit');
  });

  it('阶段 4 才接通的终止原因暂无 guard 维度，但不静默变别的值', () => {
    expect(guardDimensionForStopReason({ kind: 'tool_forbidden', tool: 'search_web' })).toBeNull();
    expect(guardDimensionForStopReason({ kind: 'no_usable_evidence' })).toBeNull();
  });
});
