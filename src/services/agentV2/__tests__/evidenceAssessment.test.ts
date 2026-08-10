/**
 * evidenceAssessment.test.ts — Evidence Assessment 宽松解析 + 门禁判定 + transcript 重建（P0-3）
 *
 * 纯函数测试，不接库：覆盖 parseEvidenceAssessment 的宽松/保守取舍、checkAssessmentForSearchCall
 * 的四种结果分支，以及 deriveLatestAssessment 的「覆盖式取最近一次」重建语义。
 */
import { describe, expect, it } from 'vitest';
import {
  assessmentSignature,
  assessmentStructureMatches,
  checkAssessmentForSearchCall,
  deriveEntranceAssessment,
  deriveLatestAssessment,
  parseEvidenceAssessment,
} from '../research/evidenceAssessment';
import { checkInitialAssessment, type EvidenceAssessment, type TranscriptEntry } from '../protocol';

function dim(overrides: Partial<EvidenceAssessment['answerDimensions'][number]> = {}) {
  return {
    id: 'definition',
    label: '核心定义',
    necessity: 'required' as const,
    status: 'missing' as const,
    supportingAliases: [] as string[],
    ...overrides,
  };
}

describe('parseEvidenceAssessment', () => {
  it('合法结构 → 解析成功', () => {
    const raw = {
      answerDimensions: [dim({ status: 'supported', supportingAliases: ['src_1'] })],
      verdict: 'sufficient_complete',
    };
    expect(parseEvidenceAssessment(raw)).toEqual(raw);
  });

  it.each([
    undefined,
    null,
    'not an object',
    123,
    [],
    {},
    { answerDimensions: 'not an array', verdict: 'insufficient' },
    { answerDimensions: [], verdict: 'unknown_verdict' },
    { answerDimensions: [{ id: 'x' }], verdict: 'insufficient' }, // 维度缺字段
    { answerDimensions: [{ ...dim(), necessity: 'urgent' }], verdict: 'insufficient' },
    { answerDimensions: [{ ...dim(), status: 'done' }], verdict: 'insufficient' },
  ])('形状不对 → 返回 undefined（宁可整体忽略）: %j', raw => {
    expect(parseEvidenceAssessment(raw)).toBeUndefined();
  });

  it('supportingAliases 混入非字符串元素 → 过滤掉，不整体判失败', () => {
    const raw = {
      answerDimensions: [dim({ supportingAliases: ['src_1', 42, null, 'src_2'] as unknown as string[] })],
      verdict: 'insufficient',
    };
    const parsed = parseEvidenceAssessment(raw);
    expect(parsed?.answerDimensions[0].supportingAliases).toEqual(['src_1', 'src_2']);
  });

  it('answerDimensions 为空数组仍合法', () => {
    expect(parseEvidenceAssessment({ answerDimensions: [], verdict: 'insufficient' })).toEqual({
      answerDimensions: [],
      verdict: 'insufficient',
    });
  });
});

describe('checkAssessmentForSearchCall', () => {
  it('未携带 assessment → no_assessment（向后兼容，不做任何判定）', () => {
    expect(checkAssessmentForSearchCall(undefined, 'definition', new Set())).toEqual({ kind: 'no_assessment' });
  });

  it('gapId 指向 required+missing 维度，别名合法 → ok', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ status: 'missing', supportingAliases: ['src_1'] })],
      verdict: 'insufficient',
    };
    expect(checkAssessmentForSearchCall(assessment, 'definition', new Set([1]))).toEqual({ kind: 'ok' });
  });

  it('gapId 缺失 → gap_not_open', () => {
    const assessment: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'insufficient' };
    expect(checkAssessmentForSearchCall(assessment, undefined, new Set())).toEqual({ kind: 'gap_not_open' });
  });

  it('gapId 指向不存在的维度 → gap_not_open', () => {
    const assessment: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'insufficient' };
    expect(checkAssessmentForSearchCall(assessment, 'nonexistent', new Set())).toEqual({ kind: 'gap_not_open' });
  });

  it('gapId 指向 optional 维度 → gap_not_open', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ id: 'mechanism', necessity: 'optional', status: 'missing' })],
      verdict: 'insufficient',
    };
    expect(checkAssessmentForSearchCall(assessment, 'mechanism', new Set())).toEqual({ kind: 'gap_not_open' });
  });

  it('gapId 指向已 supported 的维度 → gap_not_open', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [
        dim({ id: 'definition', status: 'supported', supportingAliases: ['src_1'] }),
        dim({ id: 'other', status: 'missing' }),
      ],
      verdict: 'insufficient',
    };
    expect(checkAssessmentForSearchCall(assessment, 'definition', new Set([1]))).toEqual({ kind: 'gap_not_open' });
  });

  it('全部 required 维度已 supported → all_required_supported，优先于 gapId 判定', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ status: 'supported', supportingAliases: ['src_1'] })],
      verdict: 'sufficient_complete',
    };
    expect(checkAssessmentForSearchCall(assessment, 'definition', new Set([1]))).toEqual({
      kind: 'all_required_supported',
    });
  });

  it('零 required 维度（只有 optional）不触发 all_required_supported（避免真空判定锁死首轮）', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ necessity: 'optional', status: 'missing' })],
      verdict: 'insufficient',
    };
    expect(checkAssessmentForSearchCall(assessment, 'definition', new Set())).toEqual({ kind: 'gap_not_open' });
  });

  it('supportingAliases 引用未登记别名 → invalid_alias，优先于其余判定', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ status: 'missing', supportingAliases: ['src_9'] })],
      verdict: 'insufficient',
    };
    expect(checkAssessmentForSearchCall(assessment, 'definition', new Set([1]))).toEqual({
      kind: 'invalid_alias',
      alias: 'src_9',
    });
  });

  it('supportingAliases 形状非法（parseAlias 失败）→ invalid_alias', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ status: 'missing', supportingAliases: ['not-an-alias'] })],
      verdict: 'insufficient',
    };
    expect(checkAssessmentForSearchCall(assessment, 'definition', new Set())).toEqual({
      kind: 'invalid_alias',
      alias: 'not-an-alias',
    });
  });
});

describe('deriveLatestAssessment', () => {
  function assistant(turnIndex: number, tool: string, assessment: unknown): TranscriptEntry {
    return {
      kind: 'assistant',
      turnIndex,
      ordinal: 0,
      toolCalls: [{ toolUseId: `tu-${turnIndex}`, tool, input: { query: 'q', assessment } }],
    };
  }

  it('空 transcript → undefined', () => {
    expect(deriveLatestAssessment([])).toBeUndefined();
  });

  it('begin_research 的 assessment 参与重建，并可单独还原入口清单', () => {
    const entrance: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'insufficient' };
    const transcript = [assistant(0, 'begin_research', entrance)];
    expect(deriveLatestAssessment(transcript)).toEqual(entrance);
    expect(deriveEntranceAssessment(transcript)).toEqual(entrance);
  });

  it('多轮各带一份 assessment → 取最近一次（按 turnIndex 升序覆盖）', () => {
    const first: EvidenceAssessment = { answerDimensions: [dim({ status: 'missing' })], verdict: 'insufficient' };
    const second: EvidenceAssessment = {
      answerDimensions: [dim({ status: 'supported', supportingAliases: ['src_1'] })],
      verdict: 'sufficient_complete',
    };
    const transcript = [assistant(0, 'search_books', first), assistant(1, 'submit_answer', second)];
    expect(deriveLatestAssessment(transcript)).toEqual(second);
  });

  it('后续轮次未携带 assessment（形状不对）→ 沿用此前最近一次合法值', () => {
    const first: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'insufficient' };
    const transcript = [assistant(0, 'search_books', first), assistant(1, 'search_books', { bogus: true })];
    expect(deriveLatestAssessment(transcript)).toEqual(first);
  });

  it('tool_result entry 与非 assessment 承载工具（read_page）被忽略', () => {
    const valid: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'insufficient' };
    const readPageOnly: EvidenceAssessment = {
      answerDimensions: [dim({ id: 'other', status: 'supported', supportingAliases: ['src_1'] })],
      verdict: 'sufficient_complete',
    };
    const transcript: TranscriptEntry[] = [
      assistant(0, 'search_books', valid),
      { kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'tu-0', content: 'status: ok' },
      // read_page 不在 assessment 承载工具集合内，即便携带了合法 assessment 也不应更新「最近一次」
      assistant(1, 'read_page', readPageOnly),
    ];
    expect(deriveLatestAssessment(transcript)).toEqual(valid);
  });
});

describe('assessmentStructureMatches', () => {
  const entrance: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'insufficient' };

  it('只更新 status 与 supportingAliases → 允许', () => {
    const current: EvidenceAssessment = {
      answerDimensions: [dim({ status: 'supported', supportingAliases: ['src_1'] })],
      verdict: 'sufficient_complete',
    };
    expect(assessmentStructureMatches(entrance, current)).toBe(true);
  });

  it('重命名、增删或改变 necessity → 拒绝', () => {
    expect(assessmentStructureMatches(entrance, {
      answerDimensions: [dim({ label: '被改写' })], verdict: 'insufficient',
    })).toBe(false);
    expect(assessmentStructureMatches(entrance, {
      answerDimensions: [dim({ necessity: 'optional' })], verdict: 'insufficient',
    })).toBe(false);
  });
});

// ── #10：同轮一致性签名 + Turn 0 初始状态校验 ──────────────────────────────

describe('assessmentSignature（#10 同轮并发一致性比较）', () => {
  it('维度顺序与别名顺序不同但内容相同 → 同一签名', () => {
    const a: EvidenceAssessment = {
      answerDimensions: [
        dim({ id: 'd1', status: 'supported', supportingAliases: ['src_2', 'src_1'] }),
        dim({ id: 'd2' }),
      ],
      verdict: 'insufficient',
    };
    const b: EvidenceAssessment = {
      answerDimensions: [
        dim({ id: 'd2' }),
        dim({ id: 'd1', status: 'supported', supportingAliases: ['src_1', 'src_2'] }),
      ],
      verdict: 'insufficient',
    };
    expect(assessmentSignature(a)).toBe(assessmentSignature(b));
  });

  it('维度状态或 verdict 不同 → 签名不同', () => {
    const base: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'insufficient' };
    const statusChanged: EvidenceAssessment = {
      answerDimensions: [dim({ status: 'supported', supportingAliases: ['src_1'] })],
      verdict: 'insufficient',
    };
    const verdictChanged: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'sufficient_partial' };
    expect(assessmentSignature(base)).not.toBe(assessmentSignature(statusChanged));
    expect(assessmentSignature(base)).not.toBe(assessmentSignature(verdictChanged));
  });

  it('多出一个维度 → 签名不同（同轮各说各话必须被识别出来）', () => {
    const one: EvidenceAssessment = { answerDimensions: [dim({ id: 'd1' })], verdict: 'insufficient' };
    const two: EvidenceAssessment = {
      answerDimensions: [dim({ id: 'd1' }), dim({ id: 'd2' })],
      verdict: 'insufficient',
    };
    expect(assessmentSignature(one)).not.toBe(assessmentSignature(two));
  });
});

describe('checkInitialAssessment（#10 Turn 0 初始状态）', () => {
  it('全 missing / aliases 为空 / insufficient → 合法', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ id: 'd1' }), dim({ id: 'd2', necessity: 'optional' })],
      verdict: 'insufficient',
    };
    expect(checkInitialAssessment(assessment)).toBeNull();
  });

  it('出现 supported → status_not_missing，并指出是哪个维度', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ id: 'd1' }), dim({ id: 'd2', status: 'supported' })],
      verdict: 'insufficient',
    };
    expect(checkInitialAssessment(assessment)).toEqual({ kind: 'status_not_missing', dimensionId: 'd2' });
  });

  it('supportingAliases 非空 → aliases_not_empty', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [dim({ id: 'd1', supportingAliases: ['src_1'] })],
      verdict: 'insufficient',
    };
    expect(checkInitialAssessment(assessment)).toEqual({ kind: 'aliases_not_empty', dimensionId: 'd1' });
  });

  it('verdict 非 insufficient → verdict_not_insufficient', () => {
    const assessment: EvidenceAssessment = { answerDimensions: [dim()], verdict: 'sufficient_partial' };
    expect(checkInitialAssessment(assessment))
      .toEqual({ kind: 'verdict_not_insufficient', verdict: 'sufficient_partial' });
  });
});
