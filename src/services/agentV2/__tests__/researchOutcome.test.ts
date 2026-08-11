/**
 * researchOutcome.test.ts — 结构化 ResearchOutcome 的组装与兼容派生（阶段 4 WP-12，§3.8）
 *
 * 纯函数单测：不碰持久层，只钉住三个字段各自的来源事实与退出矩阵的逐行映射。
 * 端到端组装（真实研究环收口）在 loopDriver.test.ts / systemForcedSubmit.test.ts 覆盖。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  buildResearchOutcome,
  composeAllowlistOf,
  packageTriggerFromSession,
  researchOutcomeFromSession,
} from '../research/researchOutcome';
import {
  AGENT_V2_SCHEMA_VERSION,
  type GateAssessmentRecord,
  type ResearchProgress,
  type ResearchSessionV2,
  type TranscriptEntry,
} from '../protocol';

const SESSION_ID = 'research:task-1';

function makeSession(overrides: Partial<ResearchSessionV2> = {}): ResearchSessionV2 {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: SESSION_ID,
    taskId: 'task-1',
    conversationId: 'conv-1',
    status: 'answer_pending',
    contract: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      answerRequirements: [],
    },
    budgetLimits: { searchCalls: 8, pageReads: 4 },
    elapsedMs: 0,
    ...overrides,
  };
}

const PROGRESS: ResearchProgress = {
  answerDimensions: [
    {
      id: 'd1', label: '核心定义', necessity: 'required', status: 'supported',
      supportingAliases: ['src_1', 'src_2'], attempts: 1, lastUpdatedTurn: 1,
    },
    {
      id: 'd2', label: '补充背景', necessity: 'optional', status: 'supported',
      supportingAliases: ['src_2'], attempts: 1, lastUpdatedTurn: 1,
    },
  ],
};

const GATE_ASSESSMENT: GateAssessmentRecord = {
  evidenceRevisionId: 'rev-1',
  verdict: 'sufficient',
  dimensions: [{ id: 'd1', status: 'supported', supportingAliases: ['src_1'] }],
};

describe('buildResearchOutcome — 新运行的组装点', () => {
  it('status/limitations 取自 submit_answer 参数；assessment 有才带，不伪造', () => {
    const outcome = buildResearchOutcome({
      args: { coverage: 'partial', limitations: ['缺 X'] },
      submissionOrigin: 'legacy_researcher',
      forced: false,
      progress: PROGRESS,
    });
    expect(outcome.status).toBe('partial');
    expect(outcome.limitations).toEqual(['缺 X']);
    expect(outcome.assessment).toBeUndefined();
  });

  it('evidenceAliases 取 canonical progress 的 supportingAliases 并集（去重）', () => {
    const outcome = buildResearchOutcome({
      args: { coverage: 'complete' },
      submissionOrigin: 'evidence_agent',
      packageTrigger: 'gate_sufficient',
      forced: false,
      assessment: GATE_ASSESSMENT,
      progress: PROGRESS,
    });
    expect(outcome.evidenceAliases).toEqual(['src_1', 'src_2']);
    // P3 验证：GATE_ASSESSMENT 只是当轮判定（只带 d1、且 d1 只列了 src_1），而 canonical
    // progress 是跨轮累积状态（d1 累积到 src_1+src_2，d2 也已 supported）——两者不一致时
    // assessment.dimensions 必须按 canonical progress 归一化，不得原样存一份与 evidenceAliases
    // 矛盾的当轮原始判定（见 research/researchOutcome.ts normalizeAssessment）。
    expect(outcome.assessment).toEqual({
      ...GATE_ASSESSMENT,
      dimensions: [
        { id: 'd1', status: 'supported', supportingAliases: ['src_1', 'src_2'] },
        { id: 'd2', status: 'supported', supportingAliases: ['src_2'] },
      ],
    });
    expect(outcome.limitations).toEqual([]);
  });

  it('当轮原始 Gate 判定与 canonical progress 不一致时记一条 console.warn（观测用）', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    buildResearchOutcome({
      args: { coverage: 'complete' },
      submissionOrigin: 'evidence_agent',
      packageTrigger: 'gate_sufficient',
      forced: false,
      assessment: GATE_ASSESSMENT,
      progress: PROGRESS,
    });
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('canonical progress 归一化'),
      expect.objectContaining({ evidenceRevisionId: 'rev-1' }),
    );
    warnSpy.mockRestore();
  });

  it('当轮原始 Gate 判定与 canonical progress 一致时不记 console.warn', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const consistentAssessment: GateAssessmentRecord = {
      evidenceRevisionId: 'rev-2',
      verdict: 'sufficient',
      dimensions: [
        { id: 'd1', status: 'supported', supportingAliases: ['src_1', 'src_2'] },
        { id: 'd2', status: 'supported', supportingAliases: ['src_2'] },
      ],
    };
    buildResearchOutcome({
      args: { coverage: 'complete' },
      submissionOrigin: 'evidence_agent',
      packageTrigger: 'gate_sufficient',
      forced: false,
      assessment: consistentAssessment,
      progress: PROGRESS,
    });
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('progress 不可用（系统代提交）→ evidenceAliases 退化为引文依据别名', () => {
    const outcome = buildResearchOutcome({
      args: {
        coverage: 'partial',
        limitations: ['样板'],
        citationQuotes: [{ alias: 'src_3', quote: 'q' }, { alias: 'src_3', quote: 'q2' }],
      },
      submissionOrigin: 'system_fallback',
      packageTrigger: 'protocol_fallback',
      forced: false,
    });
    expect(outcome.evidenceAliases).toEqual(['src_3']);
  });

  it('未显式给 packageTrigger 时按本轮 forced 推断（resume 补执行只剩这条事实）', () => {
    const forced = buildResearchOutcome({
      args: { coverage: 'partial', limitations: ['缺 X'] },
      submissionOrigin: 'legacy_researcher',
      forced: true,
    });
    expect(forced.packageTrigger).toBe('guard_limit');

    const voluntary = buildResearchOutcome({
      args: { coverage: 'complete' },
      submissionOrigin: 'legacy_researcher',
      forced: false,
    });
    expect(voluntary.packageTrigger).toBe('gate_sufficient');
  });

  it('显式 packageTrigger 优先于 forced 推断：Gate 判足轮即便预算耗尽仍是 gate_sufficient', () => {
    const outcome = buildResearchOutcome({
      args: { coverage: 'complete' },
      submissionOrigin: 'evidence_agent',
      packageTrigger: 'gate_sufficient',
      forced: true,
    });
    expect(outcome.packageTrigger).toBe('gate_sufficient');
  });
});

// 退出矩阵（§3.8 表格）在老会话上的逐行反查：老 operation 没有 ResearchOutcome，只能从
// 会话列确定性派生，不得靠猜。
describe('packageTriggerFromSession — 老会话兼容派生', () => {
  it('closureReason=semantic_sufficient → gate_sufficient', () => {
    expect(packageTriggerFromSession(makeSession({ closureReason: 'semantic_sufficient' }), 'legacy_researcher'))
      .toBe('gate_sufficient');
  });

  it.each(['search_budget', 'turn_limit', 'sources_exhausted', 'gap_attempt_limit'] as const)(
    'closureReason=%s（guard/来源耗尽类）→ guard_limit',
    reason => {
      expect(packageTriggerFromSession(makeSession({ closureReason: reason }), 'system_fallback'))
        .toBe('guard_limit');
    },
  );

  it('无 closureReason + system_fallback → protocol_fallback（只可能来自协议失败兜底）', () => {
    expect(packageTriggerFromSession(makeSession(), 'system_fallback')).toBe('protocol_fallback');
  });

  it('无 closureReason + 模型自主提交 → gate_sufficient', () => {
    expect(packageTriggerFromSession(makeSession(), 'legacy_researcher')).toBe('gate_sufficient');
    expect(packageTriggerFromSession(makeSession(), 'evidence_agent')).toBe('gate_sufficient');
  });
});

describe('researchOutcomeFromSession — 恢复/老 operation 的重建', () => {
  const transcript: TranscriptEntry[] = [
    {
      kind: 'assistant',
      turnIndex: 0,
      ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: { query: 'q' } }],
      gateAssessment: {
        evidenceRevisionId: 'rev-0',
        verdict: 'insufficient',
        dimensions: [{ id: 'd1', status: 'missing', supportingAliases: [] }],
      },
    },
    {
      kind: 'assistant',
      turnIndex: 1,
      ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-submit', tool: 'submit_answer', input: { coverage: 'complete', answerDraft: 'x' } }],
      gateAssessment: GATE_ASSESSMENT,
    },
  ];

  it('取 transcript 里最后一条 Gate 判定，不取更早的 revision', () => {
    const outcome = researchOutcomeFromSession({
      session: makeSession({ closureReason: 'semantic_sufficient' }),
      transcript,
      submissionOrigin: 'legacy_researcher',
      args: { coverage: 'complete', citationQuotes: [{ alias: 'src_1', quote: 'q' }] },
    });
    expect(outcome.assessment?.evidenceRevisionId).toBe('rev-1');
    expect(outcome).toMatchObject({
      status: 'complete',
      submissionOrigin: 'legacy_researcher',
      packageTrigger: 'gate_sufficient',
      evidenceAliases: ['src_1'],
      limitations: [],
    });
  });

  it('无 Gate 判定的旧 transcript → assessment 缺省，其余字段照常重建', () => {
    const outcome = researchOutcomeFromSession({
      session: makeSession({ closureReason: 'turn_limit' }),
      transcript: [],
      submissionOrigin: 'system_fallback',
      args: { coverage: 'partial', limitations: ['缺 X'] },
    });
    expect(outcome.assessment).toBeUndefined();
    expect(outcome.packageTrigger).toBe('guard_limit');
    expect(outcome.evidenceAliases).toEqual([]);
  });
});

// ── P3（BEV-378/380 收敛 Gate → Compose 证据 allowlist）：C ⊆ B ⊆ A 不变量的 B ──────────
describe('composeAllowlistOf — Compose 证据权限的唯一计算点', () => {
  it('存在 assessment → 取全部 status=supported 维度 supportingAliases 并集', () => {
    const allowlist = composeAllowlistOf({
      assessment: {
        evidenceRevisionId: 'rev-1',
        verdict: 'sufficient',
        dimensions: [
          { id: 'd1', status: 'supported', supportingAliases: ['src_3'] },
          { id: 'd2', status: 'missing', supportingAliases: [] },
        ],
      },
      evidenceAliases: ['src_1', 'src_2', 'src_3', 'src_4'],
    });
    // registry 另有 src_1/2/4，但 Gate 只支持 src_3 → allowlist 只含 src_3。
    expect(allowlist).toEqual(['src_3']);
  });

  it('多个 supported 维度、不同别名 → allowlist 取并集', () => {
    const allowlist = composeAllowlistOf({
      assessment: {
        evidenceRevisionId: 'rev-1',
        verdict: 'sufficient',
        dimensions: [
          { id: 'd1', status: 'supported', supportingAliases: ['src_1', 'src_2'] },
          { id: 'd2', status: 'supported', supportingAliases: ['src_3'] },
        ],
      },
      evidenceAliases: ['src_1', 'src_2', 'src_3'],
    });
    expect(allowlist).toEqual(['src_1', 'src_2', 'src_3']);
  });

  it('partial：只有 supported 维度的证据进入 allowlist，missing 维度的检索噪声被排除', () => {
    const allowlist = composeAllowlistOf({
      assessment: {
        evidenceRevisionId: 'rev-1',
        verdict: 'insufficient',
        dimensions: [
          { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
          { id: 'd2', status: 'missing', supportingAliases: [] },
        ],
      },
      evidenceAliases: ['src_1'],
    });
    expect(allowlist).toEqual(['src_1']);
  });

  it('assessment 存在但并集为空 → 返回空数组，不得静默退回全部 citable（调用方走 blocked/fallback）', () => {
    const allowlist = composeAllowlistOf({
      assessment: {
        evidenceRevisionId: 'rev-1',
        verdict: 'insufficient',
        dimensions: [{ id: 'd1', status: 'missing', supportingAliases: [] }],
      },
      evidenceAliases: [],
    });
    expect(allowlist).toEqual([]);
  });

  it('无 assessment（旧会话/系统降级出口）但 evidenceAliases 非空 → 按 evidenceAliases 过滤', () => {
    expect(composeAllowlistOf({ evidenceAliases: ['src_2'] })).toEqual(['src_2']);
  });

  it('assessment 与 evidenceAliases 都没有 → 返回空数组（没有任何获批证据，不是"不限制"），调用方按此过滤出零证据，走既有 blocked/fallback 兜底', () => {
    expect(composeAllowlistOf({ evidenceAliases: [] })).toEqual([]);
  });
});

/**
 * 主线 B · allowlist 语义修复（docs/agent-v2-检索取证与收口修复主线-20260811.md §主线 B）
 *
 * 原口径只放行 status=supported 的 supportingAliases，把「判官确实认定与该维度相关、只是
 * 没满足维度要求」的证据一并挡在 compose 之外，直接制造了两类事故：
 *  - Busy Brain：唯一维度判缺席 ⇒ allowlist 空 ⇒ compose 一条证据都看不到 ⇒ 写出「现有资料
 *    未提及该测试的存在」这种与事实相反的话，且零引用必被 assertCitationConsistency 拒 ⇒
 *    compose_unavailable ⇒ 兜底倒残渣；
 *  - 特斯拉：想写「未找到 8/10，最近可确认 8/7 收盘 328.58」，但 8/7 那条挂在 missing 维度上，
 *    compose 拿不到，「部分作答」在构造上不可能带引用。
 */
describe('composeAllowlistOf — 主线 B 三态放行', () => {
  it('confirmed_absent 的缺席证明进 allowlist（Busy Brain 形状）', () => {
    expect(composeAllowlistOf({
      assessment: {
        evidenceRevisionId: 'rev-1',
        verdict: 'sufficient',
        dimensions: [
          { id: 'questions', status: 'confirmed_absent', supportingAliases: ['src_27'] },
        ],
      },
      evidenceAliases: ['src_27'],
    })).toEqual(['src_27']);
  });

  it('missing 维度上挂着的证据也进 allowlist（特斯拉部分作答形状）', () => {
    expect(composeAllowlistOf({
      assessment: {
        evidenceRevisionId: 'rev-1',
        verdict: 'insufficient',
        dimensions: [
          // 问的是 8/10，手上只有 8/7——维度不满足，但这条证据必须能被引用
          { id: 'close_0810', status: 'missing', supportingAliases: ['src_5'] },
        ],
      },
      evidenceAliases: ['src_5'],
    })).toEqual(['src_5']);
  });

  it('三态混合：并集去重，顺序稳定', () => {
    expect(composeAllowlistOf({
      assessment: {
        evidenceRevisionId: 'rev-1',
        verdict: 'sufficient',
        dimensions: [
          { id: 'a', status: 'supported', supportingAliases: ['src_1', 'src_2'] },
          { id: 'b', status: 'confirmed_absent', supportingAliases: ['src_2', 'src_3'] },
          { id: 'c', status: 'missing', supportingAliases: ['src_4'] },
        ],
      },
      evidenceAliases: [],
    })).toEqual(['src_1', 'src_2', 'src_3', 'src_4']);
  });

  it('维度完全无证据时仍是空集——放行的是「有证据但不达标」，不是「无中生有」', () => {
    expect(composeAllowlistOf({
      assessment: {
        evidenceRevisionId: 'rev-1',
        verdict: 'insufficient',
        dimensions: [{ id: 'd1', status: 'missing', supportingAliases: [] }],
      },
      evidenceAliases: ['src_9'],
    })).toEqual([]);
  });
});
