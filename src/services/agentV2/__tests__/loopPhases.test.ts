/**
 * loopPhases.test.ts — Research Agent Runtime 纯派生层的单测（方案 §五-阶段1 第 6 项）
 *
 * 覆盖 loopDriver 接线 Policy 时新增的三件事：guard 裁决的边界归一、Gate checkpoint → Policy
 * assessment 的构造、以及从持久化 transcript 重建 streak/已消费动作。全部离线，不碰数据库与
 * 模型——这一层但凡需要夹具才能测，就说明它又把 IO 混进来了。
 */
import { describe, expect, it } from 'vitest';
import type { ResearchSessionV2, TranscriptEntry } from '../protocol';
import {
  buildLoopSnapshot,
  citableCountsByTurn,
  consumedActionKeysOf,
  deriveNoRevisionStreaks,
  forcedClosureDimensionOf,
  guardDecisionOf,
  noRevisionAcquisitionOutcomeOf,
  noRevisionOutcomeOf,
  policyAssessmentOf,
} from '../research/loopPhases';
import { decidePrecheck } from '../research/researchAgentPolicy';
import type { SufficiencyCheckpoint } from '../research/sufficiencyCheckpoint';
import type { SufficiencyGateResult } from '../research/sufficiencyGate';

// ── guard 裁决的边界归一 ────────────────────────────────────────────────────

describe('guardDecisionOf', () => {
  it('continue / forceClosure 归一成 typed 形状，维度换算成领域化 stop reason', () => {
    expect(guardDecisionOf('continue')).toEqual({ policy: { kind: 'continue' } });
    expect(guardDecisionOf({ forceClosure: { dimension: 'max_search_calls' } })).toEqual({
      policy: {
        kind: 'force_closure',
        dimension: 'max_search_calls',
        stopReason: { kind: 'budget_exhausted', dimension: 'search_calls' },
      },
    });
  });

  it('未收录的 forceClosure 维度直接抛错（§3.10：不静默降级成某个具体维度）', () => {
    expect(() => guardDecisionOf({ forceClosure: { dimension: 'made_up' } })).toThrow(/未收录/);
  });

  it('blocked 保留 guard 原始的 reasonCode/message（落库与出口口径本阶段不变）', () => {
    expect(guardDecisionOf({ blocked: { reasonCode: 'no_usable_evidence', message: '没有材料' } })).toEqual({
      policy: { kind: 'blocked', stopReason: { kind: 'no_usable_evidence' } },
      blocked: { reasonCode: 'no_usable_evidence', message: '没有材料' },
    });
  });

  it('未收录的 blocked reasonCode 不抛错也不丢信息：路由按 no_usable_evidence，出口仍用原值', () => {
    expect(guardDecisionOf({ blocked: { reasonCode: 'budget_exhausted', message: '预算耗尽' } })).toEqual({
      policy: { kind: 'blocked', stopReason: { kind: 'no_usable_evidence' } },
      blocked: { reasonCode: 'budget_exhausted', message: '预算耗尽' },
    });
  });
});

// ── 会话上的强制收口标记 ────────────────────────────────────────────────────

function sessionWithTermination(reason?: string): ResearchSessionV2 {
  return { terminationReason: reason } as unknown as ResearchSessionV2;
}

describe('forcedClosureDimensionOf', () => {
  it('未标记 / 非强制收口原因 → undefined', () => {
    expect(forcedClosureDimensionOf(sessionWithTermination())).toBeUndefined();
    expect(forcedClosureDimensionOf(sessionWithTermination('{"reasonCode":"x"}'))).toBeUndefined();
  });

  it('标记后读出触发维度', () => {
    expect(forcedClosureDimensionOf(sessionWithTermination('forced_closure:sources_exhausted')))
      .toBe('sources_exhausted');
  });

  it('未收录的维度后缀抛错——静默当成未标记会把已判死的会话放回研究状态', () => {
    expect(() => forcedClosureDimensionOf(sessionWithTermination('forced_closure:made_up'))).toThrow(/未收录/);
  });
});

// ── Gate checkpoint → Policy assessment ────────────────────────────────────

const CHECKPOINT = {
  evidenceRevisionId: 'rev_a',
  openRequiredGapIds: ['d1', 'd2'],
} as unknown as SufficiencyCheckpoint;

describe('policyAssessmentOf', () => {
  it('nextQueries 逐条映射成 Policy 意图（补上 kind=search），开放缺口原样透传', () => {
    const result: SufficiencyGateResult = {
      verdict: 'insufficient',
      decisionReason: '缺少根源。',
      dimensions: [{ id: 'd2', status: 'missing', supportingAliases: [], analysis: '未出现。' }],
      nextQueries: [
        { gapId: 'd2', query: 'root cause', queryLanguage: 'en', rationale: '补查根源。' },
      ],
    };
    expect(policyAssessmentOf(CHECKPOINT, result)).toEqual({
      evidenceRevisionId: 'rev_a',
      verdict: 'insufficient',
      nextAcquisitions: [
        { kind: 'search', gapId: 'd2', query: 'root cause', queryLanguage: 'en', rationale: '补查根源。' },
      ],
      openRequiredGapIds: ['d1', 'd2'],
    });
  });

  it('判足时没有下一批取证意图', () => {
    const result: SufficiencyGateResult = {
      verdict: 'sufficient',
      decisionReason: '已覆盖。',
      dimensions: [{ id: 'd1', status: 'supported', supportingAliases: ['src_1'], analysis: '完整。' }],
      nextQueries: [],
    };
    const assessment = policyAssessmentOf(CHECKPOINT, result);
    expect(assessment.verdict).toBe('sufficient');
    expect(assessment.nextAcquisitions).toEqual([]);
  });
});

// ── transcript 派生：streak ─────────────────────────────────────────────────

function assistant(turnIndex: number, calls: Array<{ toolUseId: string; tool: string; input?: Record<string, unknown> }>): TranscriptEntry {
  return {
    kind: 'assistant',
    turnIndex,
    ordinal: 0,
    toolCalls: calls.map(call => ({ toolUseId: call.toolUseId, tool: call.tool, input: call.input ?? {} })),
  };
}

function toolResult(
  turnIndex: number,
  ordinal: number,
  toolUseId: string,
  content: string,
  error?: string,
): TranscriptEntry {
  return {
    kind: 'tool_result',
    turnIndex,
    ordinal,
    toolUseId,
    content,
    ...(error ? { isError: true, errorCode: error } : {}),
  };
}

/** turn 0 交接轮 + turn 1 命中新别名 + turn 2 空手 + turn 3 空手 */
const BASE_TRANSCRIPT: TranscriptEntry[] = [
  assistant(0, [{ toolUseId: 'seed-begin', tool: 'begin_research' }]),
  toolResult(0, 1, 'seed-begin', '研究已开始。'),
  assistant(1, [{ toolUseId: 'c-1', tool: 'search_books', input: { query: 'q1' } }]),
  toolResult(1, 1, 'c-1', 'status: ok\n- src_1 [book] 命中正文'),
  assistant(2, [{ toolUseId: 'c-2', tool: 'search_books', input: { query: 'q2' } }]),
  toolResult(2, 1, 'c-2', 'status: empty'),
  assistant(3, [{ toolUseId: 'c-3', tool: 'search_books', input: { query: 'q3' } }]),
  toolResult(3, 1, 'c-3', 'status: empty'),
];

/**
 * 阶段 3（§五-阶段3 第 5 项）：「这一轮有没有新证据」的事实来源从工具结果展示文本扫 src_N
 * 换成登记簿事实（逐轮新增可引用别名数，由 loopDriver 从 citable 候选 + 取证轮映射算出）。
 * 场景本身不变，只是把原先靠文本推断的那个数字改成显式传入——展示文本不再参与任何判定。
 */
const BASE_CITABLE_COUNTS = new Map([[1, 1]]);

describe('deriveNoRevisionStreaks', () => {
  it('交接轮不计、新别名轮清零、随后连续空手各自累计', () => {
    expect(deriveNoRevisionStreaks(BASE_TRANSCRIPT, 4, BASE_CITABLE_COUNTS)).toEqual({
      evidence: 2, duplicate: 0, protocol: 0, source: 0,
    });
  });

  it('citableCountsByTurn：按 alias → 取证轮映射分组，映射缺席时不猜（空表）', () => {
    expect(citableCountsByTurn([1, 2, 3], new Map([[1, 1], [2, 4], [3, 4]])))
      .toEqual(new Map([[1, 1], [4, 2]]));
    expect(citableCountsByTurn([1, 2], undefined)).toEqual(new Map());
  });

  it('新 revision 重置全部计数（空手在前、命中在后）', () => {
    const transcript: TranscriptEntry[] = [
      ...BASE_TRANSCRIPT,
      assistant(4, [{ toolUseId: 'c-4', tool: 'search_books', input: { query: 'q4' } }]),
      toolResult(4, 1, 'c-4', 'status: ok\n- src_2 [book] 新命中'),
    ];
    expect(deriveNoRevisionStreaks(transcript, 5, new Map([[1, 1], [4, 1]]))).toEqual({
      evidence: 0, duplicate: 0, protocol: 0, source: 0,
    });
  });

  it('只重复出现旧别名的轮次不算新 revision（known_alias_only 仍计 evidence 桶）', () => {
    const transcript: TranscriptEntry[] = [
      ...BASE_TRANSCRIPT.slice(0, 4),
      assistant(2, [{ toolUseId: 'c-2', tool: 'search_books', input: { query: 'q2' } }]),
      toolResult(2, 1, 'c-2', 'status: ok\n- src_1 [book] 还是同一条'),
    ];
    // 命中的是登记簿里已有的 src_1，没有新增可引用别名 → 该轮不产生 revision
    expect(deriveNoRevisionStreaks(transcript, 3, BASE_CITABLE_COUNTS)).toEqual({
      evidence: 1, duplicate: 0, protocol: 0, source: 0,
    });
  });

  it('整轮被 duplicate_query 拒绝走 duplicate 桶；整轮可修复协议拒绝走 protocol 桶', () => {
    const transcript: TranscriptEntry[] = [
      assistant(0, [{ toolUseId: 'seed-begin', tool: 'begin_research' }]),
      toolResult(0, 1, 'seed-begin', '研究已开始。'),
      assistant(1, [{ toolUseId: 'c-1', tool: 'search_books', input: { query: 'q1' } }]),
      toolResult(1, 1, 'c-1', 'status: rejected', 'duplicate_query'),
      assistant(2, [{ toolUseId: 'c-2', tool: 'search_books', input: { query: 'q1' } }]),
      toolResult(2, 1, 'c-2', 'status: rejected', 'duplicate_query'),
      assistant(3, [{ toolUseId: 'c-3', tool: 'search_books', input: { query: 'q3' } }]),
      toolResult(3, 1, 'c-3', 'status: rejected', 'invalid_arguments'),
    ];
    expect(deriveNoRevisionStreaks(transcript, 4, new Map())).toEqual({
      evidence: 0, duplicate: 2, protocol: 1, source: 0,
    });
  });

  it('结果尚未落全的轮次沿用 loopGuard 的缺省口径（算一次语义零进展），不另立第二套判定', () => {
    const transcript: TranscriptEntry[] = [
      ...BASE_TRANSCRIPT,
      assistant(4, [{ toolUseId: 'c-4', tool: 'search_books', input: { query: 'q4' } }]),
    ];
    expect(deriveNoRevisionStreaks(transcript, 5, BASE_CITABLE_COUNTS).evidence).toBe(3);
  });

  it('跨进程重建结论不变：同一份持久化事实、乱序读出、分段重放都得到同一个 streak', () => {
    const expected = deriveNoRevisionStreaks(BASE_TRANSCRIPT, 4, BASE_CITABLE_COUNTS);
    // 进程 B 从数据库读出的顺序不同（存储层不保证 ORDER BY 之外的稳定性）
    const shuffled = [...BASE_TRANSCRIPT].reverse();
    expect(deriveNoRevisionStreaks(shuffled, 4, BASE_CITABLE_COUNTS)).toEqual(expected);
    // 进程 C 先跑到 turn 2 就崩溃、重启后读同一份 transcript 继续——不归零、不重复累计
    const upToTurnTwo = BASE_TRANSCRIPT.filter(entry => entry.turnIndex <= 2);
    expect(deriveNoRevisionStreaks(upToTurnTwo, 3, BASE_CITABLE_COUNTS).evidence).toBe(1);
    expect(deriveNoRevisionStreaks(BASE_TRANSCRIPT, 4, BASE_CITABLE_COUNTS).evidence).toBe(2);
  });
});

// ── transcript 派生：no_acquisition / empty / new_revision 判别联合（P2-4）─────

describe('noRevisionAcquisitionOutcomeOf：no_acquisition / empty / new_revision 判别联合', () => {
  it('turnIndex < 0（会话尚无任何轮次）→ 显式 no_acquisition，不是 undefined', () => {
    expect(noRevisionAcquisitionOutcomeOf(BASE_TRANSCRIPT, -1)).toEqual({ kind: 'no_acquisition' });
  });

  it('交接轮（只有 begin_research，无取证工具调用）→ no_acquisition', () => {
    const transcript: TranscriptEntry[] = [
      assistant(0, [{ toolUseId: 'seed-begin', tool: 'begin_research' }]),
      toolResult(0, 1, 'seed-begin', '研究已开始。'),
    ];
    expect(noRevisionAcquisitionOutcomeOf(transcript, 0)).toEqual({ kind: 'no_acquisition' });
  });

  it('确实发起了取证但零结果 → empty，与 no_acquisition 是两个不同的判别分支', () => {
    expect(noRevisionAcquisitionOutcomeOf(BASE_TRANSCRIPT, 2)).toMatchObject({ kind: 'empty' });
  });

  it('产出新 revision 的轮次 → undefined（成功，不是失败边，不会被误当成 empty）', () => {
    const transcript: TranscriptEntry[] = [
      assistant(1, [{ toolUseId: 'c-1', tool: 'search_books', input: { query: 'q1' } }]),
      toolResult(1, 1, 'c-1', 'status: ok\n- src_1 [book] 命中正文'),
    ];
    expect(noRevisionAcquisitionOutcomeOf(transcript, 1, new Map([[1, 1]]))).toBeUndefined();
  });

  it('noRevisionOutcomeOf（纯 Trace 用）把 no_acquisition 与 new_revision 都收敛成 undefined', () => {
    expect(noRevisionOutcomeOf(BASE_TRANSCRIPT, -1)).toBeUndefined();
    const transcript: TranscriptEntry[] = [
      assistant(1, [{ toolUseId: 'c-1', tool: 'search_books', input: { query: 'q1' } }]),
      toolResult(1, 1, 'c-1', 'status: ok\n- src_1 [book] 命中正文'),
    ];
    expect(noRevisionOutcomeOf(transcript, 1, new Map([[1, 1]]))).toBeUndefined();
    expect(noRevisionOutcomeOf(BASE_TRANSCRIPT, 2)).toBe('empty');
  });
});

// ── transcript 派生：已消费动作 ─────────────────────────────────────────────

describe('consumedActionKeysOf', () => {
  it('只收已落 tool_result 的取证调用；逐轮变化的自评不参与动作身份', () => {
    const transcript: TranscriptEntry[] = [
      assistant(0, [{ toolUseId: 'seed-begin', tool: 'begin_research' }]),
      toolResult(0, 1, 'seed-begin', '研究已开始。'),
      assistant(1, [{ toolUseId: 'c-1', tool: 'search_books', input: { query: 'q1', assessment: { v: 1 } } }]),
      toolResult(1, 1, 'c-1', 'status: empty'),
      // 同一条 query 换一轮再发一次：同一个动作，不因 turnIndex/自评不同而变成两个键
      assistant(2, [{ toolUseId: 'c-2', tool: 'search_books', input: { query: 'q1', assessment: { v: 2 } } }]),
      toolResult(2, 1, 'c-2', 'status: empty'),
      // 未落 tool_result（崩溃缝）：尚未消费
      assistant(3, [{ toolUseId: 'c-3', tool: 'search_books', input: { query: 'q3' } }]),
    ];
    const keys = consumedActionKeysOf(transcript);
    expect(keys).toHaveLength(1);
    expect(keys[0].startsWith('search_books:')).toBe(true);
  });

  it('不同 query / 不同工具是不同动作', () => {
    const transcript: TranscriptEntry[] = [
      assistant(1, [
        { toolUseId: 'c-1', tool: 'search_books', input: { query: 'q1' } },
        { toolUseId: 'c-2', tool: 'search_web', input: { query: 'q1' } },
        { toolUseId: 'c-3', tool: 'search_books', input: { query: 'q2' } },
      ]),
      toolResult(1, 1, 'c-1', 'ok'),
      toolResult(1, 2, 'c-2', 'ok'),
      toolResult(1, 3, 'c-3', 'ok'),
    ];
    expect(new Set(consumedActionKeysOf(transcript)).size).toBe(3);
  });
});

// ── 快照构造 ────────────────────────────────────────────────────────────────

describe('buildLoopSnapshot', () => {
  it('有可引用证据且 revision 尚未评估时，PRECHECK 让位于「先评估最后一批证据」', () => {
    const snapshot = buildLoopSnapshot({
      guard: {
        kind: 'force_closure',
        dimension: 'max_search_calls',
        stopReason: { kind: 'budget_exhausted', dimension: 'search_calls' },
      },
      allSourcesExhausted: false,
      hasCitableEvidence: true,
      latestRevisionId: 'rev_a',
      transcript: BASE_TRANSCRIPT,
      turnCount: 4,
      newCitableCountsByTurn: BASE_CITABLE_COUNTS,
    });
    expect(snapshot.streaks).toEqual({ evidence: 2, duplicate: 0, protocol: 0, source: 0 });
    expect(decidePrecheck(snapshot)).toEqual({
      type: 'assess_first', next: 'ASSESS_EVIDENCE', evidenceRevisionId: 'rev_a',
    });
  });

  it('一条可引用证据都没有（没有 revision）时回到原判定：guard 判死即收口', () => {
    const snapshot = buildLoopSnapshot({
      guard: {
        kind: 'force_closure',
        dimension: 'max_search_calls',
        stopReason: { kind: 'budget_exhausted', dimension: 'search_calls' },
      },
      allSourcesExhausted: false,
      hasCitableEvidence: true,
      transcript: BASE_TRANSCRIPT,
      turnCount: 4,
    });
    expect(decidePrecheck(snapshot)).toMatchObject({
      type: 'close',
      exit: { state: 'PACKAGE_PARTIAL', trigger: 'guard_limit' },
    });
  });

  // 阶段 2：Gate 不可用不再伪装成「没有 revision」——revision 照常是登记簿事实，只是本轮
  // 不再要求评估它（见 researchAgentPolicy.evidenceAssessmentUnavailable）。
  it('Gate 本轮不可用时 revision 事实保留，但不再要求评估，回到 guard 的原判定', () => {
    const snapshot = buildLoopSnapshot({
      guard: {
        kind: 'force_closure',
        dimension: 'max_search_calls',
        stopReason: { kind: 'budget_exhausted', dimension: 'search_calls' },
      },
      allSourcesExhausted: false,
      hasCitableEvidence: true,
      latestRevisionId: 'rev_a',
      evidenceAssessmentUnavailable: true,
      transcript: BASE_TRANSCRIPT,
      turnCount: 4,
    });
    expect(snapshot.latestRevisionId).toBe('rev_a');
    expect(decidePrecheck(snapshot)).toMatchObject({
      type: 'close',
      exit: { state: 'PACKAGE_PARTIAL', trigger: 'guard_limit' },
    });
  });
});
