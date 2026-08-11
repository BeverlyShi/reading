/**
 * probeNormalize.test.ts — 首轮工具调用归一（BEV-369）
 *
 * 重点守四件事：路由工具数量裁决、检索同轮裁决（§2.2）、ref 真值、用户决定的前置钉死。
 */
import { describe, it, expect, vi } from 'vitest';
import { normalizeFirstTurn, type ParsedToolCall } from '../probe';
import { probeContext } from '../testing';
import { AGENT_V2_SCHEMA_VERSION, ProtocolValidationError, assertProbeDecision, bookRef, type ProbeContext } from '../protocol';

const book = bookRef('b-1');
const other = bookRef('b-2');
const initialAssessment = {
  answerDimensions: [{
    id: 'd1',
    label: '回答问题所需的核心证据',
    necessity: 'required',
    status: 'missing',
    supportingAliases: [],
  }],
  verdict: 'insufficient',
};

function ctxWithTwoBooks(): ProbeContext {
  return probeContext({
    focus: {
      currentBook: { ref: book, label: '《活着》' },
      mentionedResources: [{ ref: other, label: '《反脆弱》' }],
    },
  });
}

/**
 * begin_research 的两个入口必填项在这里补默认值：`assessment` 是既有约定；`evidenceGoal`
 * 是阶段 5（§3.7 末段第 1 条）新增的硬要求——缺失即协议错误，不再静默降级 relevance。
 * 用例除非专门测这两项，否则不必逐个重复它们（专测的用例自己显式传值/传非法值）。
 */
function call(name: string, input: Record<string, unknown> = {}, toolUseId = `t-${name}`): ParsedToolCall {
  if (name !== 'begin_research') return { toolUseId, name, input };
  return {
    toolUseId,
    name,
    input: {
      ...('assessment' in input ? {} : { assessment: initialAssessment }),
      ...('evidenceGoal' in input ? {} : { evidenceGoal: 'relevance' }),
      ...input,
    },
  };
}

function normalize(
  toolCalls: ParsedToolCall[],
  context = probeContext(),
  extra: { onRefRejected?: (r: unknown) => void } = {},
) {
  return normalizeFirstTurn({ toolCalls, context, ...extra });
}

describe('四个路由工具各自归一为正确 kind', () => {
  it('answer_direct → direct', () => {
    const decision = normalize([call('answer_direct', { answerDraft: '你好呀', basis: 'conversation' })]);
    expect(decision.kind).toBe('direct');
    if (decision.kind === 'direct') {
      expect(decision.answerDraft).toBe('你好呀');
      expect(decision.basis).toBe('conversation');
    }
  });

  it('request_clarification → clarify', () => {
    const decision = normalize([
      call('request_clarification', { question: '哪一本？', candidateRefs: [book, other] }),
    ], ctxWithTwoBooks());
    expect(decision.kind).toBe('clarify');
    if (decision.kind === 'clarify') expect(decision.clarificationQuestion).toBe('哪一本？');
  });

  it('report_restricted → restricted（会话级约束为 no_retrieval 时合法）', () => {
    const context = probeContext({ task: { sessionSourceConstraint: { mode: 'no_retrieval' } } });
    const decision = normalize([call('report_restricted', {})], context);
    expect(decision.kind).toBe('restricted');
  });

  it('begin_research 独立成功并保存初始清单', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [],
        sourceMode: 'none',
      }),
    ]);
    expect(decision.kind).toBe('investigate');
    if (decision.kind === 'investigate') {
      expect(decision.initialSearchCalls).toBeUndefined();
      expect(decision.initialAssessment).toEqual(initialAssessment);
    }
  });
});

describe('§2.2 违规裁决', () => {
  it('coverage 不生成 initialSearchCalls，首批结构读取留给代码 bootstrap', () => {
    // 阶段 5（§3.7 末段第 3 条）：coverage 必须带可解析范围，故本例的 refs 从空数组改为
    // 一本真实的书；被测行为（coverage 不产出 initialSearchCalls）不变。
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '这本书主要讲什么？',
        refs: [book],
        sourceMode: 'none',
        evidenceGoal: 'coverage',
      }),
    ], ctxWithTwoBooks());
    expect(decision).toMatchObject({ kind: 'investigate', evidenceGoal: 'coverage' });
    if (decision.kind === 'investigate') expect(decision.initialSearchCalls).toBeUndefined();
  });

  it('relevance 不再要求同轮初搜', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [],
        sourceMode: 'none',
        evidenceGoal: 'relevance',
      }),
    ]);
    expect(decision).toMatchObject({ kind: 'investigate', evidenceGoal: 'relevance' });
  });

  it('零个路由工具 → 打回', () => {
    expect(() => normalize([call('search_books', { query: 'x' })]))
      .toThrow(ProtocolValidationError);
  });

  it('两个路由工具同轮 → 打回，错误消息列出实际调用组合', () => {
    expect(() => normalize([
      call('answer_direct', { answerDraft: 'x', basis: 'conversation' }),
      call('report_restricted', {}),
    ])).toThrow(/answer_direct、report_restricted/);
  });

  it('answer_direct + 检索调用同轮 → 打回（自相矛盾）', () => {
    expect(() => normalize([
      call('answer_direct', { answerDraft: 'x', basis: 'conversation' }),
      call('search_books', { query: 'x' }),
    ])).toThrow(ProtocolValidationError);
  });

  it('request_clarification + 检索同轮 → 打回', () => {
    expect(() => normalize([
      call('request_clarification', { question: '哪一本？', candidateRefs: [book, other] }),
      call('search_books', { query: 'x' }),
    ], ctxWithTwoBooks())).toThrow(ProtocolValidationError);
  });

  it('report_restricted + 检索同轮 → 打回', () => {
    const context = probeContext({ task: { sessionSourceConstraint: { mode: 'no_retrieval' } } });
    expect(() => normalize([
      call('report_restricted', {}),
      call('search_web', { query: 'x' }),
    ], context)).toThrow(ProtocolValidationError);
  });

  it('begin_research 同轮 0 个检索调用 → 成功', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: 'q', refs: [], sourceMode: 'none',
      }),
    ]);
    expect(decision.kind).toBe('investigate');
  });

  it('begin_research 与任何检索同轮 → 打回', () => {
    expect(() => normalize([
      call('begin_research', {
        resolvedQuestion: 'q', refs: [], sourceMode: 'none',
      }),
      call('search_books', { query: 'a' }, 'c1'),
    ])).toThrow(ProtocolValidationError);
  });
});

describe('begin_research 初始 assessment 校验', () => {
  function beginWith(assessment: unknown) {
    return normalize([call('begin_research', {
      resolvedQuestion: 'q', refs: [], sourceMode: 'none', assessment,
    })]);
  }

  it('缺失、空清单或没有 required 维度 → 拒绝', () => {
    expect(() => beginWith(undefined)).toThrow(/assessment/);
    expect(() => beginWith({ answerDimensions: [], verdict: 'insufficient' })).toThrow(/非空数组/);
    expect(() => beginWith({
      answerDimensions: [{
        id: 'd1', label: '可选信息', necessity: 'optional', status: 'missing', supportingAliases: [],
      }],
      verdict: 'insufficient',
    })).toThrow(/required/);
  });

  it('supported、非空 aliases 或非 insufficient verdict → 拒绝', () => {
    expect(() => beginWith({
      ...initialAssessment,
      answerDimensions: [{ ...initialAssessment.answerDimensions[0], status: 'supported' }],
    })).toThrow(/status 必须为 missing/);
    expect(() => beginWith({
      ...initialAssessment,
      answerDimensions: [{ ...initialAssessment.answerDimensions[0], supportingAliases: ['src_1'] }],
    })).toThrow(/supportingAliases 必须为空数组/);
    expect(() => beginWith({ ...initialAssessment, verdict: 'sufficient_complete' }))
      .toThrow(/verdict 必须为 insufficient/);
  });
});

describe('complexity 分级（延迟优化专项）', () => {
  it('relevance + complexity=single_point → 决策带出 complexity', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '什么是检视阅读？',
        refs: [],
        sourceMode: 'none',
        evidenceGoal: 'relevance',
        complexity: 'single_point',
      }),
    ]);
    expect(decision).toMatchObject({ kind: 'investigate', complexity: 'single_point' });
  });

  it('relevance + complexity=multi_part → 决策带出 complexity', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '按周比较作者提出的几种阅读方法',
        refs: [],
        sourceMode: 'none',
        evidenceGoal: 'relevance',
        complexity: 'multi_part',
      }),
    ]);
    expect(decision).toMatchObject({ kind: 'investigate', complexity: 'multi_part' });
  });

  it('relevance 未传 complexity → 落 undefined（消费方按 multi_part 解释）', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [],
        sourceMode: 'none',
        evidenceGoal: 'relevance',
      }),
    ]);
    expect(decision.kind).toBe('investigate');
    if (decision.kind === 'investigate') expect(decision.complexity).toBeUndefined();
  });

  it('relevance + 非法 complexity 值 → 宽容丢弃，落 undefined', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [],
        sourceMode: 'none',
        evidenceGoal: 'relevance',
        complexity: 'super_hard',
      }),
    ]);
    expect(decision.kind).toBe('investigate');
    if (decision.kind === 'investigate') expect(decision.complexity).toBeUndefined();
  });

  it('coverage 任务忽略 complexity：即使模型传了 single_point 也不落入决策（既有覆盖优先）', () => {
    // 同上：coverage 现在必须带可解析范围（§3.7 末段第 3 条），refs 由空数组改为一本真实的书。
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '这本书主要讲什么？',
        refs: [book],
        sourceMode: 'none',
        evidenceGoal: 'coverage',
        complexity: 'single_point',
      }),
    ], ctxWithTwoBooks());
    expect(decision).toMatchObject({ kind: 'investigate', evidenceGoal: 'coverage' });
    if (decision.kind === 'investigate') expect(decision.complexity).toBeUndefined();
  });
});

describe('scope 真值校验与分级降级（begin_research）', () => {
  it('无约束时全部 ref 失效 → 降为 none（交研究环全域）', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: 'q',
        refs: [bookRef('nope')],
        sourceMode: 'none',
      }),
    ]);
    expect(decision.resolvedScope).toEqual({ status: 'none' });
  });

  it('book_only 下全部 ref 失效 → 回落当前书，绝不降成全域检索', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: 'q',
        refs: [bookRef('nope')],
        sourceMode: 'book_only',
      }),
    ]);
    expect(decision.resolvedScope).toEqual({
      status: 'resolved',
      confidence: 'low',
      targets: [{ type: 'current_book', ref: book, label: '《活着》' }],
    });
  });

  it('有来源约束又无任何可回落范围 → 抛错走修复重试，不自造范围', () => {
    const context = probeContext({ focus: {} });
    expect(() => normalize([
      call('begin_research', {
        resolvedQuestion: 'q',
        refs: [bookRef('nope')],
        sourceMode: 'book_only',
      }),
    ], context)).toThrow(/没有一个合法 ref/);
  });

  it('剔除事件外发给调用方（模型编 ID 必须可计量）', () => {
    const onRefRejected = vi.fn();
    normalize([
      call('begin_research', {
        resolvedQuestion: 'q',
        refs: [bookRef('nope')],
        sourceMode: 'none',
      }),
    ], probeContext(), { onRefRejected });
    expect(onRefRejected).toHaveBeenCalledWith({ ref: bookRef('nope'), reason: 'unknown_ref' });
  });

  it('候选超过 4 个 → 截断为前 4', () => {
    const context = probeContext({
      focus: {
        currentBook: { ref: book, label: 'A' },
        mentionedResources: [2, 3, 4, 5].map(i => ({ ref: bookRef(`b-${i}`), label: `B${i}` })),
      },
    });
    const decision = normalize([
      call('request_clarification', {
        question: '哪一本？',
        candidateRefs: [book, ...[2, 3, 4, 5].map(i => bookRef(`b-${i}`))],
      }),
    ], context);
    expect(decision.kind).toBe('clarify');
    if (decision.kind === 'clarify') expect(decision.resolvedScope.candidates).toHaveLength(4);
  });

  it('candidateRefs 合法候选 <2 → 打回重试', () => {
    expect(() => normalize([
      call('request_clarification', { question: '哪一本？', candidateRefs: [bookRef('nope')] }),
    ])).toThrow(/candidateRefs/);
  });
});

describe('#10 begin_research 扁平入口：refs / sourceMode', () => {
  function beginResearch(input: Record<string, unknown>, context = probeContext()) {
    return normalize([call('begin_research', input)], context);
  }

  it('空 refs = 不限定范围 → scope 落 none', () => {
    const decision = beginResearch({ resolvedQuestion: 'q', refs: [], sourceMode: 'none' });
    expect(decision.resolvedScope).toEqual({ status: 'none' });
  });

  it('合法 refs → resolved/high，并翻译成内部 ScopeTarget（type 取索引真值）', () => {
    const decision = beginResearch(
      { resolvedQuestion: 'q', refs: [book], sourceMode: 'none' },
      ctxWithTwoBooks(),
    );
    expect(decision.resolvedScope).toEqual({
      status: 'resolved',
      confidence: 'high',
      targets: [{ type: 'current_book', ref: book, label: '《活着》' }],
    });
  });

  it('编造 refs 仍走既有真值校验（无约束 → 降 none）并外发剔除事件', () => {
    const onRefRejected = vi.fn();
    const decision = normalize([
      call('begin_research', { resolvedQuestion: 'q', refs: [bookRef('nope')], sourceMode: 'none' }),
    ], probeContext(), { onRefRejected });
    expect(decision.resolvedScope).toEqual({ status: 'none' });
    expect(onRefRejected).toHaveBeenCalledWith({ ref: bookRef('nope'), reason: 'unknown_ref' });
  });

  it.each([
    ['none', { mode: 'none' }],
    ['book_only', { mode: 'book_only' }],
    ['web_required', { mode: 'web_required' }],
  ] as const)('sourceMode=%s → 内部 SourceConstraint %j', (mode, expected) => {
    const decision = beginResearch({ resolvedQuestion: 'q', refs: [], sourceMode: mode });
    expect(decision.sourceConstraint).toEqual(expected);
  });

  it('sourceMode=no_retrieval → 打回，并引导改用 report_restricted', () => {
    expect(() => beginResearch({ resolvedQuestion: 'q', refs: [], sourceMode: 'no_retrieval' }))
      .toThrow(/report_restricted/);
  });

  it('sourceMode 缺失或非法值 → 打回，不静默回落 none', () => {
    expect(() => beginResearch({ resolvedQuestion: 'q', refs: [] })).toThrow(/sourceMode/);
    expect(() => beginResearch({ resolvedQuestion: 'q', refs: [], sourceMode: 'whatever' }))
      .toThrow(/sourceMode/);
  });

  it('refs 缺失或不是数组 → 打回，不静默当作空数组', () => {
    expect(() => beginResearch({ resolvedQuestion: 'q', sourceMode: 'none' })).toThrow(/refs/);
    expect(() => beginResearch({ resolvedQuestion: 'q', refs: 'book:b-1', sourceMode: 'none' }))
      .toThrow(/refs/);
  });

  it('旧外形（resolvedScope.refs / sourceConstraint.mode）仍可归一——Prompt Lab 新旧候选 A/B', () => {
    const decision = beginResearch({
      resolvedQuestion: 'q',
      resolvedScope: { refs: [book] },
      sourceConstraint: { mode: 'book_only' },
    }, ctxWithTwoBooks());
    expect(decision.sourceConstraint).toEqual({ mode: 'book_only' });
    expect(decision.resolvedScope).toMatchObject({ status: 'resolved', confidence: 'high' });
  });

  it('旧外形沿用宽容语义：非法 mode 落 none，不打回（严格只对新外形生效）', () => {
    const decision = beginResearch({
      resolvedQuestion: 'q',
      resolvedScope: { refs: [] },
      sourceConstraint: { mode: 'whatever' },
    });
    expect(decision.sourceConstraint).toEqual({ mode: 'none' });
  });

  it('allow_once 已钉死时，模型自报的 sourceMode 不能覆盖既成决定', () => {
    const context = probeContext({
      task: {
        userMessage: 'q',
        sessionSourceConstraint: { mode: 'no_retrieval' },
        retrievalGrant: 'allow_once',
        pendingDecision: {
          originalQuestion: '现有内容不足以可靠回答，是否允许本次检索？',
          selectedOption: { id: 'allow_once', label: 'allow_once' },
        },
      },
    });
    const decision = beginResearch({ resolvedQuestion: 'q', refs: [], sourceMode: 'book_only' }, context);
    expect(decision.sourceConstraint).toEqual({ mode: 'none' });
  });
});

describe('来源约束优先级：本轮 > 会话级 > none', () => {
  const session = probeContext({ task: { userMessage: 'q', sessionSourceConstraint: { mode: 'book_only' } } });

  it('本轮明确要求（begin_research 的 sourceMode）胜出', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: 'q', refs: [], sourceMode: 'web_required',
      }),
    ], session);
    expect(decision.sourceConstraint).toEqual({ mode: 'web_required' });
  });

  it('本轮未提出（none）→ 沿用有效会话级约束', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: 'q', refs: [], sourceMode: 'none',
      }),
    ], session);
    expect(decision.sourceConstraint).toEqual({ mode: 'book_only' });
  });

  it('两者都没有 → none', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: 'q', refs: [], sourceMode: 'none',
      }),
    ]);
    expect(decision.sourceConstraint).toEqual({ mode: 'none' });
  });

  it('非 begin_research 工具没有 sourceConstraint 参数，仍沿用会话级约束', () => {
    const decision = normalize([
      call('answer_direct', { answerDraft: 'x', basis: 'conversation' }),
    ], session);
    expect(decision.sourceConstraint).toEqual({ mode: 'book_only' });
  });
});

describe('挂起决定的前置钉死', () => {
  function afterDecision(optionId: string): ProbeContext {
    return probeContext({
      task: {
        userMessage: '作者为什么反对经验主义？',
        sessionSourceConstraint: { mode: 'no_retrieval' },
        retrievalGrant: optionId === 'allow_once' ? 'allow_once' : undefined,
        pendingDecision: {
          originalQuestion: '现有内容不足以可靠回答，是否允许本次检索？',
          selectedOption: { id: optionId, label: optionId },
        },
      },
    });
  }

  it('keep_restricted：answer_direct → direct + evidence_boundary + no_retrieval', () => {
    const decision = normalize([
      call('answer_direct', { answerDraft: '目前只能说明证据边界', basis: 'conversation' }),
    ], afterDecision('keep_restricted'));
    expect(decision.kind).toBe('direct');
    if (decision.kind === 'direct') expect(decision.basis).toBe('evidence_boundary');
    expect(decision.sourceConstraint).toEqual({ mode: 'no_retrieval' });
  });

  it('keep_restricted：调用 begin_research 等其它路由工具 → 打回', () => {
    expect(() => normalize([
      call('begin_research', {
        resolvedQuestion: 'q', refs: [], sourceMode: 'none',
      }),
    ], afterDecision('keep_restricted'))).toThrow(/保持不检索/);
  });

  it('allow_once：调用 report_restricted → 打回（v2 无法诚实改判 investigate）', () => {
    expect(() => normalize([call('report_restricted', {})], afterDecision('allow_once')))
      .toThrow(/report_restricted/);
  });
});

describe('assertProbeDecision：新字段可选，恢复重放兼容旧落库数据', () => {
  it('带 answerDraft / initialSearchCalls 的新数据通过', () => {
    expect(() => assertProbeDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'direct',
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      basis: 'conversation',
      answerDraft: '答案草稿',
    })).not.toThrow();

    expect(() => assertProbeDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'investigate',
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      initialSearchCalls: [{ toolUseId: 't1', tool: 'search_books', input: { query: 'x' } }],
    })).not.toThrow();
  });

  it('不带新字段的旧落库数据通过（BEV-361 起的历史数据没有 answerDraft/initialSearchCalls）', () => {
    expect(() => assertProbeDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'direct',
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      basis: 'conversation',
    })).not.toThrow();

    expect(() => assertProbeDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'investigate',
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
    })).not.toThrow();
  });

  it('initialSearchCalls 形状非法时拒绝', () => {
    expect(() => assertProbeDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'investigate',
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      initialSearchCalls: [{ toolUseId: 't1', tool: 'not_a_tool', input: {} }],
    })).toThrow(ProtocolValidationError);
  });

  it('P2-2：带 initialQuery/queryLanguage 的新数据通过；不带时（旧落库数据）同样通过', () => {
    expect(() => assertProbeDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'investigate',
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      initialQuery: 'why the author rejects empiricism',
      queryLanguage: 'en',
    })).not.toThrow();

    expect(() => assertProbeDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'investigate',
      resolvedQuestion: 'q',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
    })).not.toThrow();
  });
});

/**
 * 阶段 5（方案 §3.7 末段）：Probe 入口一致性校验。四条里的前三条落在 normalize（本文件），
 * 第四条（Gate 跳过时记结构化 skipReason）落在研究环 Trace，见 research/loopDriver.ts 与
 * traceAdapter.traceV2SufficiencyGateSkipped。
 */
describe('入口一致性校验（§3.7 末段）', () => {
  it('evidenceGoal 缺失 → 协议错误，不静默降级 relevance', () => {
    expect(() => normalize([{
      toolUseId: 't',
      name: 'begin_research',
      input: { resolvedQuestion: 'q', refs: [], sourceMode: 'none', assessment: initialAssessment },
    }])).toThrow(/evidenceGoal 不合法/);
  });

  it('evidenceGoal 非法值 → 协议错误（同样不降级）', () => {
    expect(() => normalize([{
      toolUseId: 't',
      name: 'begin_research',
      input: {
        resolvedQuestion: 'q', refs: [], sourceMode: 'none',
        evidenceGoal: 'thorough', assessment: initialAssessment,
      },
    }])).toThrow(/evidenceGoal 不合法/);
  });

  it('完整遍历类 answerRequirement + 已解析范围 → 不接受 relevance', () => {
    expect(() => normalize([
      call('begin_research', {
        resolvedQuestion: '这本书每一章讲了什么？',
        refs: [book],
        sourceMode: 'book_only',
        evidenceGoal: 'relevance',
        answerRequirements: [{ type: 'structure', value: '逐章列出要点，不要遗漏' }],
      }),
    ], ctxWithTwoBooks())).toThrow(/evidenceGoal 不能是 relevance/);
  });

  it('普通 answerRequirement 不误伤 relevance', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '作者怎么看经验主义？',
        refs: [book],
        sourceMode: 'book_only',
        evidenceGoal: 'relevance',
        answerRequirements: [{ type: 'length', value: '三百字以内' }],
      }),
    ], ctxWithTwoBooks());
    expect(decision).toMatchObject({ kind: 'investigate', evidenceGoal: 'relevance' });
  });

  it('coverage 但没有可解析范围 → 打回重试（不静默继续，也不自造范围）', () => {
    expect(() => normalize([
      call('begin_research', {
        resolvedQuestion: '概述一下',
        refs: [],
        sourceMode: 'none',
        evidenceGoal: 'coverage',
      }),
    ])).toThrow(/evidenceGoal=coverage 必须给出可解析的 refs/);
  });
});

describe('P2-2 / 方案 4c：begin_research 的 initialQuery/queryLanguage 契约', () => {
  function ctxWithBook(language?: 'zh' | 'en'): ProbeContext {
    return probeContext({
      focus: { currentBook: { ref: book, label: '《The Window Has Closed》' } },
      ...(language ? { bookLanguages: { 'b-1': language } } : {}),
    });
  }

  it('目标资源语言唯一且 queryLanguage 一致 → 决策带出 initialQuery/queryLanguage', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [book],
        sourceMode: 'book_only',
        initialQuery: 'why does the author reject empiricism',
        queryLanguage: 'en',
      }),
    ], ctxWithBook('en'));
    expect(decision).toMatchObject({
      kind: 'investigate',
      initialQuery: 'why does the author reject empiricism',
      queryLanguage: 'en',
    });
  });

  it('queryLanguage 与唯一目标资源语言不一致 → 协议错误，打回重试', () => {
    expect(() => normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [book],
        sourceMode: 'book_only',
        initialQuery: '作者为什么反对经验主义',
        queryLanguage: 'zh',
      }),
    ], ctxWithBook('en'))).toThrow(/queryLanguage.*与范围内目标资源语言.*不一致/);
  });

  // 方案 4c：initialQuery 恒必填、queryLanguage 只在语言唯一时给出，两者不再成对绑定。
  it('只给 initialQuery、不给 queryLanguage → 合法（语言由 Runtime 回退补齐）', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [book],
        sourceMode: 'book_only',
        initialQuery: 'why does the author reject empiricism',
      }),
    ], ctxWithBook('en'));
    expect(decision).toMatchObject({ kind: 'investigate', initialQuery: 'why does the author reject empiricism' });
    if (decision.kind === 'investigate') expect(decision.queryLanguage).toBeUndefined();
  });

  it('只给 queryLanguage、不给 initialQuery → 协议错误（语言标注没有标注对象）', () => {
    expect(() => normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [book],
        sourceMode: 'book_only',
        queryLanguage: 'en',
      }),
    ], ctxWithBook('en'))).toThrow(/queryLanguage 只能与非空 initialQuery 一起提供/);
  });

  it('queryLanguage 格式不合法（非两位小写字母）→ 协议错误', () => {
    expect(() => normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [book],
        sourceMode: 'book_only',
        initialQuery: 'why does the author reject empiricism',
        queryLanguage: 'ENG',
      }),
    ], ctxWithBook('en'))).toThrow(/ISO 639-1/);
  });

  it('目标资源语言不唯一（多本书混合语言）→ 不因单一语言校验被拒', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '比较这两本书的观点', refs: [book, other], sourceMode: 'book_only',
        initialQuery: 'compare the viewpoints of these two books', queryLanguage: 'en',
      }),
    ], probeContext({
      focus: {
        currentBook: { ref: book, label: '《The Window Has Closed》' },
        mentionedResources: [{ ref: other, label: '《活着》' }],
      },
      bookLanguages: { 'b-1': 'en', 'b-2': 'zh' },
    }));
    expect(decision).toMatchObject({ kind: 'investigate', initialQuery: 'compare the viewpoints of these two books' });
  });

  // 方案 4c：契约上 initialQuery 必填，但校验层保持宽容——恢复重放会读回本变更前落库的
  // decision，这里收紧会让恢复直接炸；缺失时由 Runtime 首搜降级处理。
  it('不给 initialQuery/queryLanguage（legacy 形状）→ 决策不带这两个字段，不抛错', () => {
    const decision = normalize([
      call('begin_research', {
        resolvedQuestion: '作者为什么反对经验主义？',
        refs: [book],
        sourceMode: 'book_only',
      }),
    ], ctxWithBook('en'));
    expect(decision.kind).toBe('investigate');
    if (decision.kind === 'investigate') {
      expect(decision.initialQuery).toBeUndefined();
      expect(decision.queryLanguage).toBeUndefined();
    }
  });
});
