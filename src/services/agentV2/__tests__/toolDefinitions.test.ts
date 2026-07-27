/**
 * toolDefinitions.test.ts — 首轮工具集定义（BEV-369）
 */
import { describe, it, expect } from 'vitest';
import { FIRST_TURN_TOOLS, buildBeginResearchToolResult } from '../research/toolDefinitions';
import { DEFAULT_RESEARCH_BUDGET } from '../research/limits';

describe('FIRST_TURN_TOOLS', () => {
  it('恰好注册 6 个工具，函数名齐全', () => {
    const names = FIRST_TURN_TOOLS.map(t => (t as { function: { name: string } }).function.name);
    expect(names).toEqual([
      'answer_direct',
      'request_clarification',
      'report_restricted',
      'begin_research',
      'search_books',
      'search_web',
    ]);
  });
});

describe('buildBeginResearchToolResult', () => {
  it('含范围 label、来源约束、两个预算数', () => {
    const text = buildBeginResearchToolResult({
      scopeLabels: ['《大模型推理系统》'],
      sourceConstraint: { mode: 'none' },
      budget: { searchCalls: DEFAULT_RESEARCH_BUDGET.searchCalls, pageReads: DEFAULT_RESEARCH_BUDGET.readCalls },
    });
    expect(text).toContain('《大模型推理系统》');
    expect(text).toContain('来源约束：无');
    expect(text).toContain(`搜索 ${DEFAULT_RESEARCH_BUDGET.searchCalls} 次`);
    expect(text).toContain(`读页 ${DEFAULT_RESEARCH_BUDGET.readCalls} 次`);
  });

  it('scopeLabels 为空 → 不限定', () => {
    const text = buildBeginResearchToolResult({
      scopeLabels: [],
      sourceConstraint: { mode: 'book_only' },
      budget: { searchCalls: 12, pageReads: 6 },
    });
    expect(text).toContain('范围：不限定');
  });
});
