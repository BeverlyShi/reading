/**
 * sessionSummaryProvider.test.ts — 摘要按 scope 投影（方案 §4.2 兜底四规则）
 *
 * 这一层的失败模式是不对称的：多注入一条无关摘要最多啰嗦，少注入一条相关摘要是用户
 * 完全察觉不到的静默失忆。所以用例的重点不是「过滤得准不准」，而是**每一条本该在场的
 * 记忆都还在**，以及**每一条被筛掉的记忆都能在 Manifest 里查到**。
 *
 * 全部走手搓 state 夹具，不碰库。
 */
import { describe, it, expect } from 'vitest';

import { assembleTaskPacket, type FrozenTaskPacket } from '../../agent/contextAssembly';
import type { MemoryScope, RollingSummaryState, TaskScope } from '../../protocol';
import { sessionSummaryProvider } from '../providers';
import type { ProviderInput, ProviderOutput } from '../providers';

function stateWith(over: Partial<RollingSummaryState> = {}): RollingSummaryState {
  return {
    userProvidedContext: [], constraints: [], decisions: [], referents: [],
    priorAnswers: [], openThreads: [], corrections: [],
    ...over,
  };
}

function thread(text: string, sourceMessageId: string, scope?: MemoryScope) {
  return { text, sourceMessageId, status: 'open' as const, ...(scope ? { scope } : {}) };
}

function packetOf(
  state: RollingSummaryState,
  opts: { taskScope: TaskScope; allowedBookIds?: string[]; envChanged?: boolean },
): FrozenTaskPacket {
  return assembleTaskPacket({
    question: '福贵最后剩下了什么？',
    books: [{ bookId: 'b1', title: '活着' }],
    taskScope: opts.taskScope,
    retrievalGrant: { allowedBookIds: opts.allowedBookIds ?? ['b1'], webAllowed: true },
    recalledMemories: {
      summary: { state, envChanged: opts.envChanged ?? false },
      recentTurns: [],
    },
    researchSessionId: 'rs_1',
    conversationId: 'conv_1',
  });
}

function inputOf(packet: FrozenTaskPacket, knownTopicIds: string[] = []): ProviderInput {
  return {
    packet,
    taskScope: packet.taskScope,
    knownTopicIds,
    currentDateLine: '2026 年 8 月 12 日',
    softBookPreference: false,
  };
}

/** 取出投影后的摘要正文；没产片段时返回 undefined */
function digestOf(output: ProviderOutput): Record<string, unknown> | undefined {
  const section = output.sections[0];
  if (!section) return undefined;
  if (section.render.target !== 'message' || typeof section.render.message.content !== 'string') {
    throw new Error('摘要段应当是一条 user 消息');
  }
  return JSON.parse(section.render.message.content.split('\n')[1]) as Record<string, unknown>;
}

const TOPIC_A: TaskScope = { topicIds: ['topic_a'], bookIds: [], mode: 'explicit' };
const LIBRARY: TaskScope = { topicIds: [], bookIds: [], mode: 'library' };

describe('SessionSummaryProvider · 兜底规则一：没有 scope 的条目永远在场', () => {
  it('存量条目（无 scope）在任何 taskScope 下都注入，一条也不进排除清单', async () => {
    const state = stateWith({ openThreads: [thread('福贵的结局', 'm_1')] });
    for (const taskScope of [TOPIC_A, LIBRARY, { topicIds: [], bookIds: ['b9'], mode: 'explicit' as const }]) {
      const output = await sessionSummaryProvider.collect(
        inputOf(packetOf(state, { taskScope }), ['topic_a']),
      );
      expect(digestOf(output)?.openThreads).toEqual([thread('福贵的结局', 'm_1')]);
      expect(output.excluded ?? []).toEqual([]);
    }
  });
});

describe('SessionSummaryProvider · 兜底规则二：任一命中即注入', () => {
  it('topic 命中：条目的 topicId 落在本轮范围里', async () => {
    const state = stateWith({
      openThreads: [thread('主题 A 的线索', 'm_1', { topicIds: ['topic_a'], bookIds: [] })],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: TOPIC_A }), ['topic_a', 'topic_c']),
    );
    expect((digestOf(output)?.openThreads as unknown[])).toHaveLength(1);
    expect(output.excluded ?? []).toEqual([]);
  });

  it('book 命中：条目记在 book:b7，本轮是主题 A 而 A 的成员书含 b7', async () => {
    const state = stateWith({
      openThreads: [thread('读 b7 时留下的线索', 'm_1', { topicIds: [], bookIds: ['b7'] })],
    });
    const output = await sessionSummaryProvider.collect(inputOf(
      // taskScope 只有 topicIds，两边 topic/book 各说各话——靠沙箱（主题展开后的成员书）搭上
      packetOf(state, { taskScope: TOPIC_A, allowedBookIds: ['b7', 'b8'] }),
      ['topic_a'],
    ));
    expect((digestOf(output)?.openThreads as unknown[])).toHaveLength(1);
    expect(output.excluded ?? []).toEqual([]);
  });

  it('两侧都不命中 → 筛掉，但 100% 记进排除清单且原因说得清', async () => {
    const state = stateWith({
      openThreads: [
        thread('主题 C 的线索', 'm_9', { topicIds: ['topic_c'], bookIds: ['b7'] }),
        thread('全局线索', 'm_1'),
      ],
    });
    const output = await sessionSummaryProvider.collect(inputOf(
      packetOf(state, { taskScope: TOPIC_A, allowedBookIds: ['b1'] }),
      ['topic_a', 'topic_c'],
    ));
    expect(digestOf(output)?.openThreads).toEqual([thread('全局线索', 'm_1')]);

    const excluded = output.excluded ?? [];
    expect(excluded).toHaveLength(1);
    expect(excluded[0].status).toBe('filtered_scope');
    expect(excluded[0].reason).toBe('scope 未命中本轮范围（topic:topic_c / book:b7）');
    expect(excluded[0].section.id).toBe('summary:openThread:m_9');
    expect(excluded[0].section.provenance).toEqual({ kind: 'summary', ids: ['m_9'] });
    expect(excluded[0].section.tokens).toBeGreaterThan(0);
  });
});

describe('SessionSummaryProvider · 兜底规则三：library 模式一条都不筛', () => {
  it('没有范围指代 / 解析降级时全量注入，绝不因「匹配不到」注入空集', async () => {
    const state = stateWith({
      openThreads: [
        thread('主题 C 的线索', 'm_9', { topicIds: ['topic_c'], bookIds: ['b7'] }),
        thread('全局线索', 'm_1'),
      ],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: LIBRARY }), ['topic_a', 'topic_c']),
    );
    expect((digestOf(output)?.openThreads as unknown[])).toHaveLength(2);
    expect(output.excluded ?? []).toEqual([]);
  });
});

describe('SessionSummaryProvider · 兜底规则四：主题被删 → 降级进全局桶，不丢弃', () => {
  it('scope 的主题都不在现存清单里、又没有 bookId 兜底 → 照常注入', async () => {
    const state = stateWith({
      openThreads: [thread('删掉的主题里的线索', 'm_5', { topicIds: ['topic_gone'], bookIds: [] })],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: TOPIC_A }), ['topic_a']),
    );
    expect((digestOf(output)?.openThreads as unknown[])).toHaveLength(1);
    expect(output.excluded ?? []).toEqual([]);
  });

  it('主题被删但还带着 bookId：按 bookId 判，命中不了就筛掉（有据可依才筛）', async () => {
    const state = stateWith({
      openThreads: [thread('删掉的主题里的线索', 'm_5', { topicIds: ['topic_gone'], bookIds: ['b9'] })],
    });
    const output = await sessionSummaryProvider.collect(inputOf(
      packetOf(state, { taskScope: TOPIC_A, allowedBookIds: ['b1'] }),
      ['topic_a'],
    ));
    expect(digestOf(output)).toBeUndefined();
    expect((output.excluded ?? []).map(item => item.section.id)).toEqual(['summary:openThread:m_5']);
  });
});

describe('SessionSummaryProvider · 各类记忆与正文形态', () => {
  it('决定 / 旧回答 / 已验证约束 / 历史目标各按自己的 scope 判，片段 id 各带自己的前缀', async () => {
    const otherScope: MemoryScope = { topicIds: ['topic_c'], bookIds: [] };
    const state = stateWith({
      activeGoal: { text: '研究主题 C', sourceMessageId: 'm_g', scope: otherScope },
      decisions: [{ text: '决定只看书', sourceMessageId: 'm_d', relatedRefs: [], scope: otherScope }],
      userProvidedContext: [{ text: '我是法学背景', sourceMessageId: 'm_u' }],
      constraints: [{
        type: 'source', value: '只用书内内容', scope: 'conversation', sourceMessageId: 'm_c',
        status: 'active', provenance: 'explicit_user', validation: 'validated',
        memoryScope: otherScope,
      }],
      priorAnswers: [{
        messageRef: 'm_p', summary: '上次的结论', evidenceIds: [], limitations: [],
        provenance: 'assistant_message', validation: 'validated', scope: otherScope,
      }],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: TOPIC_A }), ['topic_a', 'topic_c']),
    );

    const digest = digestOf(output);
    // 无 scope 的用户背景仍在场；有 scope 且不命中的四类全被筛走
    expect(digest?.userProvidedContext).toEqual([{ text: '我是法学背景', sourceMessageId: 'm_u' }]);
    expect(digest).not.toHaveProperty('historicalGoal');
    expect(digest?.decisions).toEqual([]);
    expect(digest?.constraints).toEqual([]);
    expect(digest?.priorAnswers).toEqual([]);
    expect((output.excluded ?? []).map(item => item.section.id).sort()).toEqual([
      'summary:constraint:m_c',
      'summary:decision:m_d',
      'summary:goal:m_g',
      'summary:priorAnswer:m_p',
    ]);
  });

  it('投影后所有桶都空 → 不产摘要片段（不塞一个空壳），但排除清单照记', async () => {
    const state = stateWith({
      openThreads: [thread('主题 C 的线索', 'm_9', { topicIds: ['topic_c'], bookIds: [] })],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: TOPIC_A }), ['topic_a', 'topic_c']),
    );
    expect(output.sections).toEqual([]);
    expect((output.excluded ?? []).map(item => item.section.id)).toEqual(['summary:openThread:m_9']);
  });

  it('envChanged 的剥离与 scope 过滤叠加生效：goal/referents 掉，事实性旧回答留', async () => {
    const state = stateWith({
      activeGoal: { text: '继续研究旧主题', sourceMessageId: 'm_g' },
      referents: [{
        expression: '这个主题', targetRef: 'topic:旧主题', label: '旧主题', lastMentionMessageId: 'm_r',
      }],
      priorAnswers: [{
        messageRef: 'm_p', summary: '可信旧结论', evidenceIds: [], limitations: [],
        provenance: 'assistant_message', validation: 'validated',
      }],
      openThreads: [thread('主题 C 的线索', 'm_9', { topicIds: ['topic_c'], bookIds: [] })],
    });
    const output = await sessionSummaryProvider.collect(inputOf(
      packetOf(state, { taskScope: TOPIC_A, envChanged: true }),
      ['topic_a', 'topic_c'],
    ));

    const digest = digestOf(output);
    expect(digest).not.toHaveProperty('historicalGoal');
    expect(digest).not.toHaveProperty('referents');
    expect(digest?.priorAnswers).toEqual([
      { messageRef: 'm_p', summary: '可信旧结论', evidenceIds: [], limitations: [] },
    ]);
    // envChanged 剥掉的那两项不算「按范围筛掉」，清单里只有真被 scope 拦下的那条
    expect((output.excluded ?? []).map(item => item.section.id)).toEqual(['summary:openThread:m_9']);
  });

  it('未验证的约束与旧回答照旧不注入，也不冒充成「被 scope 筛掉」', async () => {
    const state = stateWith({
      constraints: [{
        type: 'source', value: '只用书内内容', scope: 'conversation',
        sourceMessageId: 'm_c', status: 'active',
      }],
      priorAnswers: [{ messageRef: 'm_p', summary: '没验过的结论', evidenceIds: [], limitations: [] }],
      openThreads: [thread('全局线索', 'm_1')],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: TOPIC_A }), ['topic_a']),
    );
    expect(digestOf(output)?.constraints).toEqual([]);
    expect(digestOf(output)?.priorAnswers).toEqual([]);
    expect(output.excluded ?? []).toEqual([]);
  });

  it('无可用摘要时不产任何片段', async () => {
    const packet = assembleTaskPacket({
      question: '福贵最后剩下了什么？',
      books: [{ bookId: 'b1', title: '活着' }],
      taskScope: LIBRARY,
      retrievalGrant: { allowedBookIds: ['b1'], webAllowed: true },
      researchSessionId: 'rs_1',
      conversationId: 'conv_1',
    });
    expect(await sessionSummaryProvider.collect(inputOf(packet))).toEqual({ sections: [] });
  });
});
