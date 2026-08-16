/**
 * summaryProjection.test.ts — 投影的两条「不许朝遗忘倒」的口径（评审修复 B-1 / B-2）
 *
 *  1. 约束豁免 scope 过滤：会话级的规矩不属于某个主题，拿本轮范围去筛它就是静默失忆；
 *  2. 查询侧主题展开：在主题里记下的记忆，从单书入口再问那本书时也得召得回来。
 *
 * 端到端的分桶剧本在 __tests__/scopedMemoryE2E.test.ts，这里只钉投影这一层的判定。
 */
import { describe, it, expect } from 'vitest';

import { projectSummary, type SummaryProjectionInput } from '../summaryProjection';
import type {
  MemoryScope,
  RollingSummaryState,
  ScopedSessionMemory,
  SummaryConstraint,
  TaskScope,
} from '../../protocol';

const TOPIC = 'topic_t';
const BOOK = 'book_b';

function emptyState(over: Partial<RollingSummaryState> = {}): RollingSummaryState {
  return {
    userProvidedContext: [], constraints: [], decisions: [], referents: [],
    priorAnswers: [], openThreads: [], corrections: [], ...over,
  };
}

function bucket(scope: MemoryScope, over: Partial<ScopedSessionMemory> = {}): ScopedSessionMemory {
  return {
    scope,
    userProvidedContext: [], decisions: [], referents: [], priorAnswers: [], openThreads: [],
    ...over,
  };
}

function project(over: Partial<SummaryProjectionInput> & { state: RollingSummaryState }) {
  return projectSummary({
    envChanged: false,
    taskScope: { topicIds: [], bookIds: [BOOK], mode: 'current_environment' } satisfies TaskScope,
    retrievalGrant: { allowedBookIds: [BOOK],
    preferredBookIds: [BOOK], webAllowed: true },
    knownTopicIds: [TOPIC],
    knownBookIds: [BOOK],
    ...over,
  });
}

function digestOf(projection: ReturnType<typeof projectSummary>) {
  if (!projection.digest) throw new Error('本轮应当产出摘要正文');
  return JSON.parse(projection.digest) as { constraints: Array<{ value: string }>; decisions: Array<{ text: string }> };
}

const chineseOnly: SummaryConstraint = {
  type: 'language',
  value: '以后都用中文回答',
  scope: 'conversation',
  sourceMessageId: 'm_rule',
  status: 'active',
  provenance: 'explicit_user',
  validation: 'validated',
  // 立规矩那轮正好在主题 T 下，于是章盖的是 T——但这条规矩跟 T 没有任何关系
  memoryScope: { topicIds: [TOPIC], bookIds: [] },
};

describe('约束豁免 scope 过滤（B-1）', () => {
  it('memoryScope 与本轮范围完全不搭也照样注入：会话级规矩不按主题失效', () => {
    const projection = project({
      state: emptyState({ constraints: [chineseOnly] }),
      taskScope: { topicIds: ['topic_别的'], bookIds: [], mode: 'explicit' },
      retrievalGrant: { allowedBookIds: [],
      preferredBookIds: [], webAllowed: true },
      knownTopicIds: [TOPIC, 'topic_别的'],
      knownBookIds: [],
    });
    expect(digestOf(projection).constraints.map(c => c.value)).toEqual(['以后都用中文回答']);
    // 也不该在排除清单里露面——它压根没被筛
    expect(projection.filtered).toEqual([]);
  });

  it('没过可信度校验的约束仍走 filtered_untrusted（这一档没有被一起去掉）', () => {
    const { provenance: _drop, ...unvalidated } = chineseOnly;
    const projection = project({
      state: emptyState({ constraints: [unvalidated] }),
      taskScope: { topicIds: [TOPIC], bookIds: [], mode: 'explicit' },
      retrievalGrant: { allowedBookIds: [],
      preferredBookIds: [], webAllowed: true },
      knownBookIds: [],
    });
    expect(projection.digest).toBeUndefined();
    expect(projection.filtered).toHaveLength(1);
    expect(projection.filtered[0]).toMatchObject({
      id: 'summary:constraint:m_rule',
      status: 'filtered_untrusted',
    });
  });
});

describe('查询侧主题展开（B-2）', () => {
  const decision = {
    text: '先按主题里定的口径读这本书', sourceMessageId: 'm_t1', relatedRefs: [],
    scope: { topicIds: [TOPIC], bookIds: [] },
  };
  const state = () => emptyState({
    scopedMemories: [bucket({ topicIds: [TOPIC], bookIds: [] }, { decisions: [decision] })],
  });

  it('单书入口问 b、b 是主题 T 的成员书 → T 的记忆注入（单向召回修复）', () => {
    const projection = project({ state: state(), topicMemberBooks: { [TOPIC]: [BOOK] } });
    expect(digestOf(projection).decisions.map(d => d.text)).toEqual([decision.text]);
    expect(projection.filtered).toEqual([]);
  });

  it('拿不到成员书映射时照旧 filtered_scope（存量行为一字不动）', () => {
    const projection = project({ state: state() });
    expect(projection.digest).toBeUndefined();
    expect(projection.filtered).toHaveLength(1);
    expect(projection.filtered[0]).toMatchObject({
      id: 'summary:decision:m_t1',
      status: 'filtered_scope',
    });
  });

  it('electGoal 用同一份展开口径：主题+书那个桶的目标因展开而胜出', () => {
    const withGoals = emptyState({
      scopedMemories: [
        bucket({ topicIds: [TOPIC], bookIds: [BOOK] },
          { activeGoal: { text: '在主题里通读这本书', sourceMessageId: 'm_g1' } }),
        bucket({ topicIds: [], bookIds: [BOOK] },
          { activeGoal: { text: '只把这本书读完', sourceMessageId: 'm_g2' } }),
      ],
    });
    // 不展开：两个桶交集都只有一本书，取范围更窄的那个（纯书桶）
    const narrow = project({ state: withGoals });
    expect(JSON.parse(narrow.digest!).historicalGoal.text).toBe('只把这本书读完');
    // 展开后：主题+书那个桶交集变成 2，更贴题
    const expanded = project({ state: withGoals, topicMemberBooks: { [TOPIC]: [BOOK] } });
    expect(JSON.parse(expanded.digest!).historicalGoal.text).toBe('在主题里通读这本书');
    expect(expanded.filtered.find(item => item.id === 'summary:goal:m_g2')?.reason)
      .toBe('另有更贴合本轮范围的目标');
  });
});
