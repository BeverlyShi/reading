/**
 * runPlan.test.ts — 「契约 → 冻结任务包 + 政策措辞」的纯推导（D-P0 提取 + B2 记忆注入口）
 *
 * 这层是生产与 Lab 共用的口径：webAllowed / softBookPreference 怎么从 sourceConstraint 推，
 * 以及 actor 读来的召回记忆怎么原样落进冻结包（agent 只认包，不认仓库）。
 */
import { describe, it, expect } from 'vitest';
import { buildAgentRunPlan } from '../runPlan';
import type { RollingSummaryState } from '../../protocol';

const SUMMARY_STATE: RollingSummaryState = {
  userProvidedContext: [], constraints: [], decisions: [], referents: [],
  priorAnswers: [], openThreads: [], corrections: [],
};

const BASE = {
  question: '福贵最后剩下了什么？',
  books: [{ bookId: 'b1', title: '活着' }],
  taskScope: { topicIds: [], bookIds: [], mode: 'library' as const },
  retrievalGrant: { allowedBookIds: ['b1'],
  preferredBookIds: ['b1'], webAllowed: true },
  sourceConstraintMode: 'none' as const,
  researchSessionId: 'rs_1',
  conversationId: 'global:main',
};

describe('buildAgentRunPlan', () => {
  it('book_only：不放联网工具，也就没有「优先翻书」的软偏好可言', () => {
    const plan = buildAgentRunPlan({ ...BASE, sourceConstraintMode: 'book_only' });
    expect(plan.packet.policy.webAllowed).toBe(false);
    expect(plan.softBookPreference).toBe(false);
  });

  it('C.2：软偏好生产侧恒关——范围判断已内化进 prompt 的「工作方式」段', () => {
    expect(buildAgentRunPlan(BASE).softBookPreference).toBe(false);
    expect(buildAgentRunPlan({ ...BASE, sourceConstraintMode: 'web_required' }).softBookPreference).toBe(false);
    expect(buildAgentRunPlan({ ...BASE, books: [] }).softBookPreference).toBe(false);
  });

  it('C.1/C.2：环境线索与全库截断数原样进包', () => {
    const plan = buildAgentRunPlan({
      ...BASE,
      focus: { currentBook: { ref: 'book:b1', label: '《活着》' } },
      libraryOmitted: 5,
    });
    expect(plan.packet.environment).toEqual({ kind: 'reader', bookTitle: '活着', bookId: 'b1' });
    expect(plan.packet.libraryOmitted).toBe(5);
  });

  it('不传焦点：环境按书架页处理，不编一个当前书', () => {
    expect(buildAgentRunPlan(BASE).packet.environment).toEqual({ kind: 'bookshelf' });
    expect(buildAgentRunPlan(BASE).packet.libraryOmitted).toBe(0);
  });

  it('B2：召回记忆原样进包（摘要 + 近期轮次）', () => {
    const plan = buildAgentRunPlan({
      ...BASE,
      recalledMemories: {
        summary: { state: SUMMARY_STATE, envChanged: false },
        recentTurns: [
          { role: 'user', content: '第一点是什么？' },
          { role: 'assistant', content: '第一点是……' },
        ],
      },
    });
    // 摘要状态原样转交（投影归 SessionSummaryProvider，这里不该动它一个字段）
    expect(plan.packet.recalledMemories.summary).toEqual({ state: SUMMARY_STATE, envChanged: false });
    expect(plan.packet.recalledMemories.recentTurns).toEqual([
      { role: 'user', content: '第一点是什么？' },
      { role: 'assistant', content: '第一点是……' },
    ]);
  });

  it('不传召回记忆：包里是「无摘要 + 空轮次」，行为同接入记忆之前', () => {
    const plan = buildAgentRunPlan(BASE);
    expect(plan.packet.recalledMemories).toEqual({ recentTurns: [] });
  });
});
