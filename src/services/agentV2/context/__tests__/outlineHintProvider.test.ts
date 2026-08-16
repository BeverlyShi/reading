/**
 * outlineHintProvider.test.ts — 大纲存在性提示（大纲 2.0 · PRD 13.5 第一层）
 *
 * 这一行的两个失败模式都不便宜：**没有大纲却不说**，模型会白读一轮 read_outline；
 * **有大纲却不说**，它会上来就全部新建，把已有结构重写一遍。所以用例钉的是措辞本身，
 * 外加「原材料缺席时整段不出现」——零 IO 的 Provider 不许自己编一个数出来。
 */
import { describe, it, expect } from 'vitest';

import { assembleTaskPacket, type AgentOutlineContext, type FrozenTaskPacket } from '../../agent/contextAssembly';
import type { OutlineDigest } from '../../../canvas/outlineRead';
import { SECTION_PRIORITY } from '../contextBudget';
import { outlineHintProvider, type ProviderInput } from '../providers';

function digestOf(over: Partial<OutlineDigest> = {}): OutlineDigest {
  return { topicId: 'p1', outlineVersion: 3, chapters: 5, claims: 42, questions: 0, inbox: 0, ...over };
}

function packetOf(outline?: AgentOutlineContext): FrozenTaskPacket {
  return assembleTaskPacket({
    question: '把刚才那段讨论提炼进大纲',
    books: [{ bookId: 'b1', title: '活着' }],
    taskScope: { topicIds: ['p1'], bookIds: [], mode: 'explicit' },
    retrievalGrant: { allowedBookIds: ['b1'], preferredBookIds: ['b1'], webAllowed: true },
    environment: { kind: 'workspace', topicName: '写作与结构', topicBookCount: 1 },
    ...(outline ? { outline } : {}),
    researchSessionId: 'rs_1',
    conversationId: 'conv_1',
  });
}

function inputOf(packet: FrozenTaskPacket): ProviderInput {
  return {
    packet,
    taskScope: packet.taskScope,
    knownTopicIds: [],
    currentDateLine: '2026 年 8 月 15 日',
    softBookPreference: false,
  };
}

describe('outlineHintProvider', () => {
  it('有大纲：报章数与观点数，并指路 read_outline', async () => {
    const { sections } = await outlineHintProvider.collect(inputOf(packetOf({
      topicId: 'p1',
      digest: digestOf({ questions: 2, inbox: 1 }),
    })));
    expect(sections).toHaveLength(1);
    const [section] = sections;
    expect(section.priority).toBe(SECTION_PRIORITY.outlineHint);
    expect(section.render.target).toBe('system');
    const text = section.render.target === 'system' ? section.render.text : '';
    expect(text).toContain('研究主题「写作与结构」（topicId：p1）已有研究大纲');
    expect(text).toContain('5 章、42 个观点、2 个待研究问题、待整理区 1 项');
    expect(text).toContain('read_outline');
  });

  it('大纲为空也要明说，免得模型为确认「是不是真的空」白读一轮', async () => {
    const { sections } = await outlineHintProvider.collect(inputOf(packetOf({
      topicId: 'p1',
      digest: digestOf({ chapters: 0, claims: 0, questions: 0 }),
    })));
    const text = sections[0].render.target === 'system' ? sections[0].render.text : '';
    expect(text).toContain('还没有大纲');
    expect(text).toContain('全部内容都走新建');
  });

  it('没有研究主题 / 取数失败即整段缺席，不编一个假数', async () => {
    expect((await outlineHintProvider.collect(inputOf(packetOf()))).sections).toEqual([]);
    // 有主题但摘要没读到（读库失败降级）：同样不出这一行
    expect((await outlineHintProvider.collect(inputOf(packetOf({ topicId: 'p1' })))).sections)
      .toEqual([]);
  });
});
