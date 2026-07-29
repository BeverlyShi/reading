/**
 * toolDefinitions.test.ts — 首轮工具集定义（BEV-369）+ 研究阶段工具集按来源约束过滤（BEV-368 P1-2）
 */
import { describe, it, expect } from 'vitest';
import {
  FIRST_TURN_TOOLS,
  buildBeginResearchToolResult,
  forcedClosureTools,
  researchPhaseTools,
} from '../research/toolDefinitions';
import { DEFAULT_RESEARCH_BUDGET } from '../research/limits';

function toolNames(tools: object[]): string[] {
  return tools.map(t => (t as { function: { name: string } }).function.name).sort();
}

function descriptionOf(tools: object[], name: string): string {
  const tool = tools.find(t => (t as { function: { name: string } }).function.name === name);
  return (tool as { function: { description: string } }).function.description;
}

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

describe('search_books query 参数描述 · 语言对齐（BEV-380）', () => {
  it('要求 query 语言与目标书籍正文语言一致，依 available_refs 的语言标注判断', () => {
    const tool = FIRST_TURN_TOOLS.find(
      t => (t as { function: { name: string } }).function.name === 'search_books',
    ) as { function: { parameters: { properties: { query: { description: string } } } } };
    const description = tool.function.parameters.properties.query.description;
    expect(description).toContain('query 语言必须与目标书籍的正文语言一致');
    expect(description).toContain('英文书用英文 query，中文书用中文 query');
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

describe('researchPhaseTools · 按来源约束过滤（BEV-368 P1-2）', () => {
  it("mode='book_only' → 不含 search_web/read_page，只剩 search_books/submit_answer", () => {
    expect(toolNames(researchPhaseTools('book_only'))).toEqual(['search_books', 'submit_answer']);
  });

  it.each(['none', 'web_required', 'no_retrieval'] as const)("mode=%s → 全集不变", mode => {
    expect(toolNames(researchPhaseTools(mode))).toEqual([
      'read_page', 'search_books', 'search_web', 'submit_answer',
    ]);
  });
});

describe('forcedClosureTools · 强制收口指令与闸门对齐（BEV-377 P0-2）', () => {
  it('只剩 submit_answer 一个工具', () => {
    expect(toolNames(forcedClosureTools())).toEqual(['submit_answer']);
  });

  it('submit_answer description 含"必须取 \'partial\'"', () => {
    const description = descriptionOf(forcedClosureTools(), 'submit_answer');
    expect(description).toContain("必须取 'partial'");
    expect(description).toContain('声称 complete 会被系统拒绝');
  });

  it('researchPhaseTools 返回的 submit_answer description 不含强制收口段落', () => {
    const description = descriptionOf(researchPhaseTools('none'), 'submit_answer');
    expect(description).not.toContain("必须取 'partial'");
    expect(description).not.toContain('声称 complete 会被系统拒绝');
  });
});
