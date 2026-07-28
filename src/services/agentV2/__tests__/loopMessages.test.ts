/**
 * loopMessages.test.ts — renderSearchToolResult 渲染（BEV-372 + BEV-377 P0-1 notice）
 *
 * 只测确定性渲染本身：同输入必须逐字节稳定（见 research/loopMessages.ts 头注释的
 * 前缀稳定性约束），notice 行渲染在候选列表之后、budgetRemaining 之前。
 */
import { describe, it, expect } from 'vitest';
import { renderSearchToolResult } from '../research/loopMessages';
import type { SearchToolResult } from '../protocol';

function baseResult(overrides: Partial<SearchToolResult> = {}): SearchToolResult {
  return {
    toolUseId: 'tu-1',
    status: 'ok',
    candidates: [
      { alias: 'src_1', snippet: '原文片段', citable: true, source: 'book' },
    ],
    budgetRemaining: { searchCalls: 5, pageReads: 3 },
    ...overrides,
  };
}

describe('renderSearchToolResult · notice（BEV-377 P0-1）', () => {
  it('带 notice → 渲染出该行，且位置在候选列表之后、budgetRemaining 之前', () => {
    const result = baseResult({ notice: '本次命中的书为短文档，已一次性返回其全部内容。' });
    const text = renderSearchToolResult(result);
    const lines = text.split('\n');
    const candidateIdx = lines.findIndex(l => l.startsWith('- src_1'));
    const noticeIdx = lines.findIndex(l => l.startsWith('notice: '));
    const budgetIdx = lines.findIndex(l => l.startsWith('budgetRemaining: '));
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(noticeIdx).toBeGreaterThan(candidateIdx);
    expect(noticeIdx).toBeLessThan(budgetIdx);
    expect(text).toContain('notice: 本次命中的书为短文档，已一次性返回其全部内容。');
  });

  it('不带 notice → 不渲染该行', () => {
    const text = renderSearchToolResult(baseResult());
    expect(text).not.toContain('notice:');
  });

  it('同一 SearchToolResult 重复渲染逐字节稳定', () => {
    const result = baseResult({ notice: '继续检索不会有新结果。' });
    expect(renderSearchToolResult(result)).toBe(renderSearchToolResult(result));
  });

  it('code review 修复 5：不带 notice 的输入重复渲染同样逐字节稳定', () => {
    const result = baseResult();
    expect(renderSearchToolResult(result)).toBe(renderSearchToolResult(result));
  });
});
