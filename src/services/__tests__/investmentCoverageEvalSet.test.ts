import { describe, expect, it } from 'vitest';
import { INVESTMENT_COVERAGE_SET } from '../__evals__/investmentCoverageEvalSet';

describe('investment coverage eval set', () => {
  it('contains 15 unique questions and covers all source/operation/trap dimensions', () => {
    expect(INVESTMENT_COVERAGE_SET).toHaveLength(15);
    expect(new Set(INVESTMENT_COVERAGE_SET.map(q => q.id)).size).toBe(15);
    expect(new Set(INVESTMENT_COVERAGE_SET.map(q => q.sourceMode))).toEqual(new Set([
      '单书', '跨书', '书网混合', '纯联网',
    ]));
    expect(new Set(INVESTMENT_COVERAGE_SET.map(q => q.operation))).toEqual(new Set([
      '事实定位', '概括归纳', '多跳推理', '比较对照', '论证评估', '综合建构',
    ]));
    expect(new Set(INVESTMENT_COVERAGE_SET.flatMap(q => q.trap ? [q.trap] : []))).toEqual(new Set([
      '无答案', '来源矛盾', '错误前提', '强干扰', '时效失效', '概念假同义',
    ]));
  });
});
