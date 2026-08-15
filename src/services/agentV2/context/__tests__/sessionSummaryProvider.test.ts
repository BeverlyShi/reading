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
  opts: {
    taskScope: TaskScope;
    /** 硬边界（工具能碰哪些书）；与投影判据无关，投影读的是 preferredBookIds */
    allowedBookIds?: string[];
    /** 软偏好 = 改造前的沙箱，投影的实际判据；缺省沿用 allowedBookIds */
    preferredBookIds?: string[];
    envChanged?: boolean;
    /** 本轮书目 = knownBookIds（书还在不在书架上，规则四判据之一） */
    books?: { bookId: string; title: string }[];
  },
): FrozenTaskPacket {
  return assembleTaskPacket({
    question: '福贵最后剩下了什么？',
    books: opts.books ?? [{ bookId: 'b1', title: '活着' }],
    taskScope: opts.taskScope,
    retrievalGrant: {
      allowedBookIds: opts.allowedBookIds ?? ['b1'],
      // 投影读的是 preferredBookIds（硬边界已与范围解耦），断言口径跟着它走
      preferredBookIds: opts.preferredBookIds ?? opts.allowedBookIds ?? ['b1'],
      webAllowed: true,
    },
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

describe('SessionSummaryProvider · 兜底规则四：认不出来的资料 → 降级进全局桶，不丢弃', () => {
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

  it('主题被删但那本书还在书架上：按 bookId 判，命中不了就筛掉（有据可依才筛）', async () => {
    const state = stateWith({
      openThreads: [thread('删掉的主题里的线索', 'm_5', { topicIds: ['topic_gone'], bookIds: ['b9'] })],
    });
    const output = await sessionSummaryProvider.collect(inputOf(
      // b9 在本轮书目里（认得出来），只是没进本轮沙箱 → 有据可依，筛掉
      packetOf(state, {
        taskScope: TOPIC_A,
        allowedBookIds: ['b1'],
        preferredBookIds: ['b1'],
        books: [{ bookId: 'b1', title: '活着' }, { bookId: 'b9', title: '许三观卖血记' }],
      }),
      ['topic_a'],
    ));
    expect(digestOf(output)).toBeUndefined();
    expect((output.excluded ?? []).map(item => item.section.id)).toEqual(['summary:openThread:m_5']);
  });

  it('主题被删、书也不在本轮书目里（删掉/滑出窗口）→ 救回全局桶，绝不静默消失', async () => {
    const state = stateWith({
      openThreads: [thread('删掉的主题里的线索', 'm_5', { topicIds: ['topic_gone'], bookIds: ['b9'] })],
    });
    const output = await sessionSummaryProvider.collect(inputOf(
      // 书目里只有 b1：b9 一个都认不出来 → 当作没打过标签，照常注入
      packetOf(state, { taskScope: TOPIC_A, allowedBookIds: ['b1'] }),
      ['topic_a'],
    ));
    expect((digestOf(output)?.openThreads as unknown[])).toHaveLength(1);
    expect(output.excluded ?? []).toEqual([]);
  });

  it('只打了 bookId 的记忆在那本书被删之后照样在场（规则四对主题和书对称）', async () => {
    const state = stateWith({
      openThreads: [thread('读那本被删的书时留下的线索', 'm_7', { topicIds: [], bookIds: ['b9'] })],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: TOPIC_A, allowedBookIds: ['b1'] }), ['topic_a']),
    );
    expect((digestOf(output)?.openThreads as unknown[])).toHaveLength(1);
    expect(output.excluded ?? []).toEqual([]);
  });
});

describe('SessionSummaryProvider · 各类记忆与正文形态', () => {
  it('决定 / 旧回答 / 历史目标各按自己的 scope 判；约束豁免范围过滤，片段 id 各带自己的前缀', async () => {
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
    // 无 scope 的用户背景仍在场；有 scope 且不命中的三类被筛走
    expect(digest?.userProvidedContext).toEqual([{ text: '我是法学背景', sourceMessageId: 'm_u' }]);
    expect(digest).not.toHaveProperty('historicalGoal');
    expect(digest?.decisions).toEqual([]);
    expect(digest?.priorAnswers).toEqual([]);
    // 约束是会话级的规矩，memoryScope 只作出处：主题 C 立的规矩在主题 A 下照样生效（B-1）
    expect((digest?.constraints as Array<{ value: string }>).map(item => item.value))
      .toEqual(['只用书内内容']);
    expect((output.excluded ?? []).map(item => item.section.id).sort()).toEqual([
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
    // envChanged 剥掉的两项同样进清单（没进 prompt 的都得查得到），但理由写明是环境切换，
    // 不能让人误以为是 scope 标签打错了
    const excluded = output.excluded ?? [];
    expect(excluded.map(item => item.section.id).sort()).toEqual([
      'summary:goal:m_g',
      'summary:openThread:m_9',
      'summary:referent:m_r',
    ]);
    expect(excluded.every(item => item.status === 'filtered_scope')).toBe(true);
    for (const id of ['summary:goal:m_g', 'summary:referent:m_r']) {
      expect(excluded.find(item => item.section.id === id)?.reason).toContain('环境已切换');
    }
    expect(excluded.find(item => item.section.id === 'summary:openThread:m_9')?.reason)
      .toContain('scope 未命中本轮范围');
  });

  it('旧回答带问题原文与成色标注一起注入；存量条目没有问题原文就不凭空造一个', async () => {
    const state = stateWith({
      priorAnswers: [
        {
          messageRef: 'm_p', question: '福贵最后剩下了什么？', summary: '只剩一头牛',
          evidenceIds: [], limitations: ['该回答未附引用来源'],
          provenance: 'assistant_message', validation: 'validated',
        },
        {
          messageRef: 'm_old', summary: '存量结论', evidenceIds: ['e-1'], limitations: [],
          provenance: 'assistant_message', validation: 'validated',
        },
      ],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: TOPIC_A }), ['topic_a']),
    );
    // 模型要靠问题原文认出「这题上一轮答过」，limitations 让它知道那次答得有多勉强
    expect(digestOf(output)?.priorAnswers).toEqual([
      {
        messageRef: 'm_p', question: '福贵最后剩下了什么？', summary: '只剩一头牛',
        evidenceIds: [], limitations: ['该回答未附引用来源'],
      },
      { messageRef: 'm_old', summary: '存量结论', evidenceIds: ['e-1'], limitations: [] },
    ]);
    expect(output.excluded ?? []).toEqual([]);
  });

  it('未验证的约束与旧回答照旧不注入，进清单但记成 filtered_untrusted，不冒充成「被 scope 筛掉」', async () => {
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

    const excluded = output.excluded ?? [];
    expect(excluded.map(item => item.section.id).sort()).toEqual([
      'summary:constraint:m_c',
      'summary:priorAnswer:m_p',
    ]);
    // 原意保住：这两条是「信不过」，不是「范围不对」——一条 filtered_scope 都不许有，
    // 否则排查的人会被引去查 scope 标签，而真正的原因在摘要写入侧
    expect(excluded.every(item => item.status === 'filtered_untrusted')).toBe(true);
    expect(excluded.some(item => item.status === 'filtered_scope')).toBe(false);
    expect(excluded.every(item => String(item.reason).includes('可信度校验'))).toBe(true);
  });

  it('同一条消息产出两条同类记忆：排除清单里两条 id 不相同（撞车才补序号）', async () => {
    const otherScope: MemoryScope = { topicIds: ['topic_c'], bookIds: [] };
    const state = stateWith({
      openThreads: [
        thread('主题 C 的线索一', 'm_9', otherScope),
        thread('主题 C 的线索二', 'm_9', otherScope),
      ],
    });
    const output = await sessionSummaryProvider.collect(
      inputOf(packetOf(state, { taskScope: TOPIC_A }), ['topic_a', 'topic_c']),
    );
    const ids = (output.excluded ?? []).map(item => item.section.id);
    // 第一条仍是一眼看得懂的样子，只有真撞上的第二条才补 #2
    expect(ids).toEqual(['summary:openThread:m_9', 'summary:openThread:m_9#2']);
    expect(new Set(ids).size).toBe(2);
    // 出处两条都指回同一条消息（补的是 id，不是来源）
    expect((output.excluded ?? []).map(item => item.section.provenance)).toEqual([
      { kind: 'summary', ids: ['m_9'] },
      { kind: 'summary', ids: ['m_9'] },
    ]);
  });

  it('无可用摘要时不产任何片段', async () => {
    const packet = assembleTaskPacket({
      question: '福贵最后剩下了什么？',
      books: [{ bookId: 'b1', title: '活着' }],
      taskScope: LIBRARY,
      retrievalGrant: { allowedBookIds: ['b1'],
      preferredBookIds: ['b1'], webAllowed: true },
      researchSessionId: 'rs_1',
      conversationId: 'conv_1',
    });
    expect(await sessionSummaryProvider.collect(inputOf(packet))).toEqual({ sections: [] });
  });
});
