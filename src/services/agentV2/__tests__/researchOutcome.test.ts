/**
 * researchOutcome.test.ts — 结构化 ResearchOutcome 的组装与兼容派生（阶段 4 WP-12，§3.8）
 *
 * 纯函数单测：不碰持久层，只钉住三个字段各自的来源事实与退出矩阵的逐行映射。
 * 端到端组装（真实研究环收口）在 loopDriver.test.ts / systemForcedSubmit.test.ts 覆盖。
 */
import { describe, expect, it } from 'vitest';
import {
  buildResearchOutcome,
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
    expect(outcome.assessment).toEqual(GATE_ASSESSMENT);
    expect(outcome.limitations).toEqual([]);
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
