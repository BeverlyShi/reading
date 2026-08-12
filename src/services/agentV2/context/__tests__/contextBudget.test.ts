/**
 * contextBudget.test.ts — 优先级表驱动的裁剪（方案 §5，阶段 2）
 *
 * 预算只认 priority 与 tokens，不认片段的身份——所以这里全用合成片段，
 * 不去构造真实的摘要/原文：一旦测试依赖真实内容，「改表不改代码」就名存实亡。
 */
import { describe, it, expect } from 'vitest';

import { SECTION_PRIORITY, UNTRIMMABLE_PRIORITY, applyBudget } from '../contextBudget';
import type { ContextSection } from '../../protocol/contextCompiler';

function section(id: string, priority: number, tokens: number): ContextSection {
  return {
    id,
    provider: 'test',
    priority,
    tokens,
    render: { target: 'message', message: { role: 'user', content: id } },
    provenance: { kind: 'message', ids: [id] },
  };
}

describe('applyBudget', () => {
  it('limit <= 0 视为不设上限，原样放行', () => {
    const sections = [section('a', SECTION_PRIORITY.recentTurns, 900)];
    expect(applyBudget(sections, 0)).toEqual({ kept: sections, dropped: [] });
  });

  it('总量没超就不动手，一段都不砍', () => {
    const sections = [section('a', SECTION_PRIORITY.recentTurns, 40), section('b', SECTION_PRIORITY.summaryGlobal, 50)];
    expect(applyBudget(sections, 100).dropped).toEqual([]);
  });

  it('从优先级最低的开始砍，砍到装得下为止', () => {
    const sections = [
      section('system', UNTRIMMABLE_PRIORITY, 30),
      section('summary', SECTION_PRIORITY.summaryGlobal, 30),
      section('turn', SECTION_PRIORITY.recentTurns, 30),
      section('tool', SECTION_PRIORITY.toolWorkingSet, 30),
    ];
    const { kept, dropped } = applyBudget(sections, 90);
    expect(dropped.map(item => item.section.id)).toEqual(['tool']);
    expect(kept.map(s => s.id)).toEqual(['system', 'summary', 'turn']);
  });

  it('同优先级先砍靠前的——近期原文里越早的越该让位', () => {
    const sections = [
      section('turn:old', SECTION_PRIORITY.recentTurns, 30),
      section('turn:new', SECTION_PRIORITY.recentTurns, 30),
      section('question', UNTRIMMABLE_PRIORITY, 10),
    ];
    const { kept } = applyBudget(sections, 45);
    expect(kept.map(s => s.id)).toEqual(['turn:new', 'question']);
  });

  it('保留传入顺序：裁剪只做减法，绝不重排', () => {
    const sections = [
      section('a', SECTION_PRIORITY.summaryGlobal, 20),
      section('b', SECTION_PRIORITY.toolWorkingSet, 20),
      section('c', SECTION_PRIORITY.recentTurns, 20),
    ];
    expect(applyBudget(sections, 40).kept.map(s => s.id)).toEqual(['a', 'c']);
  });

  it('不可裁剪档一段不动，砍光可裁的仍超限就如实超出', () => {
    const sections = [
      section('system', UNTRIMMABLE_PRIORITY, 500),
      section('question', UNTRIMMABLE_PRIORITY, 500),
      section('turn', SECTION_PRIORITY.recentTurns, 100),
    ];
    const { kept, dropped } = applyBudget(sections, 200);
    expect(kept.map(s => s.id)).toEqual(['system', 'question']);
    expect(dropped).toHaveLength(1);
  });

  it('被砍的片段带 dropped_budget 与原因，不是无声消失', () => {
    const sections = [
      section('system', UNTRIMMABLE_PRIORITY, 10),
      section('turn', SECTION_PRIORITY.recentTurns, 100),
    ];
    expect(applyBudget(sections, 50).dropped[0]).toMatchObject({
      status: 'dropped_budget',
      reason: '预算不足（上限 50）',
    });
  });
});
