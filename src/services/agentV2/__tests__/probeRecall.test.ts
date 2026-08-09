/**
 * probeRecall.test.ts — 远距离指代召回（BEV-361 §3.7）
 */
import { describe, it, expect, vi } from 'vitest';
import { MAX_RECALLED_TURNS, recallTurns, selectRecallMessageIds } from '../probe';
import {
  SUMMARY_SCHEMA_VERSION,
  bookRef,
  messageRef,
  type ConversationTurn,
  type RollingSummary,
  type SummaryReferent,
} from '../protocol';

function summaryWith(referents: SummaryReferent[]): RollingSummary {
  return {
    conversationId: 'conversation-1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
    summarizerVersion: 'v', status: 'current', coveredThroughMessageId: 'm', sourceHash: 'h',
    state: {
      userProvidedContext: [], constraints: [], decisions: [], priorAnswers: [],
      openThreads: [], corrections: [], referents,
    },
  };
}

function referent(expression: string, id: string): SummaryReferent {
  return {
    expression,
    targetRef: messageRef(id),
    label: expression,
    lastMentionMessageId: id,
  };
}

function turn(id: string, content: string): ConversationTurn {
  return { messageId: id, role: 'assistant', content, createdAt: '2026-07-24T00:00:00.000Z' };
}

describe('selectRecallMessageIds', () => {
  it('只在本轮问题命中指代表达时召回', () => {
    const summary = summaryWith([referent('第二个观点', 'm-2')]);
    expect(selectRecallMessageIds('展开说说第二个观点', summary)).toEqual(['m-2']);
    expect(selectRecallMessageIds('这本书讲了什么', summary)).toEqual([]);
  });

  it('普通领域实体即使被 includes 命中也不触发召回', () => {
    const summary = summaryWith([
      referent('经验主义', 'm-entity'),
      referent('专项债', 'm-bond'),
    ]);
    expect(selectRecallMessageIds('经验主义与专项债有什么关系', summary)).toEqual([]);
  });

  it('无摘要时不召回（不猜远距离指代）', () => {
    expect(selectRecallMessageIds('第二个观点', null)).toEqual([]);
  });

  it('最多 3 条，按最后提及倒序', () => {
    const summary = summaryWith(
      ['一', '二', '三', '四'].map((n, i) => referent(`第${n}点`, `m-${i}`)),
    );
    const ids = selectRecallMessageIds('第一点 第二点 第三点 第四点', summary);
    expect(ids).toHaveLength(MAX_RECALLED_TURNS);
    expect(ids[0]).toBe('m-3');
  });

  it('非消息类 targetRef 不召回（书籍/主题在 focus 与摘要里已可见）', () => {
    const summary = summaryWith([{
      expression: '那本书', targetRef: bookRef('b-1'), label: '《活着》', lastMentionMessageId: 'm-1',
    }]);
    expect(selectRecallMessageIds('那本书的作者是谁', summary)).toEqual([]);
  });
});

describe('recallTurns', () => {
  const summary = summaryWith([referent('第二个观点', 'm-2')]);

  it('召回片段带真实 ref', async () => {
    const result = await recallTurns({
      userMessage: '第二个观点是什么',
      summary,
      load: async () => [turn('m-2', '规模扩张会降低成本')],
    });
    expect(result).toEqual([
      { ref: messageRef('m-2'), role: 'assistant', excerpt: '规模扩张会降低成本' },
    ]);
  });

  it('超长片段截断，不挤占近期原文预算', async () => {
    const result = await recallTurns({
      userMessage: '第二个观点是什么',
      summary,
      load: async () => [turn('m-2', '长'.repeat(2000))],
    });
    expect(result?.[0].excerpt.endsWith('…')).toBe(true);
    expect(result?.[0].excerpt.length).toBeLessThan(400);
  });

  it('未命中时返回 undefined（不注入空块）', async () => {
    const load = vi.fn();
    expect(await recallTurns({ userMessage: '你好', summary, load })).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it('取数失败降级为无召回，绝不阻塞提问', async () => {
    const result = await recallTurns({
      userMessage: '第二个观点是什么',
      summary,
      load: async () => { throw new Error('db down'); },
    });
    expect(result).toBeUndefined();
  });
});
