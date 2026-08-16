/**
 * outlinePreloadProvider.test.ts — 大纲骨架预载（大纲 2.0 · PRD 13.5 第三层）
 *
 * 三个失败模式都不便宜：**该出不出**，点击提炼时模型得多花一轮 read_outline 换回同一份骨架；
 * **不该出也出**，普通问答每轮白背一整份大纲；**候选编造**，把「没查过」渲染成
 * 「查过没有相似观点」会让模型跳过自己该做的陈述比对。所以用例钉的是出/不出与措辞本身。
 */
import { describe, it, expect } from 'vitest';

import { assembleTaskPacket, type AgentOutlineContext, type FrozenTaskPacket } from '../../agent/contextAssembly';
import type { OutlineSkeleton } from '../../../canvas/outlineRead';
import { SECTION_PRIORITY } from '../contextBudget';
import { outlinePreloadProvider, type ProviderInput } from '../providers';

const EXTRACTION = { topicId: 'p1', sourceMessageIds: ['m_1', 'm_2'] };

function skeletonOf(over: Partial<OutlineSkeleton> = {}): OutlineSkeleton {
  return {
    topicId: 'p1',
    outlineVersion: 7,
    chapters: [{
      id: 'ch-1',
      title: '土地财政的形成',
      nodes: [{
        id: 'c-land',
        kind: 'claim',
        text: '土地财政是分税制的产物',
        materials: 3,
        relations: 1,
        children: [{
          id: 'c-tax',
          kind: 'claim',
          text: '分税制重构了央地财权',
          materials: 2,
          relations: 0,
          userEdited: true,
        }],
      }, {
        id: 'q-1',
        kind: 'question',
        text: '土地出让金占比何时见顶？',
        materials: 0,
        relations: 0,
      }],
    }],
    inbox: [{ id: 'c-loose', kind: 'claim', text: '还没安家的一句判断', materials: 1, relations: 0 }],
    ...over,
  };
}

function packetOf(outline?: AgentOutlineContext): FrozenTaskPacket {
  return assembleTaskPacket({
    question: '把刚才那段讨论提炼进大纲',
    books: [{ bookId: 'b1', title: '置身事内' }],
    taskScope: { topicIds: ['p1'], bookIds: [], mode: 'explicit' },
    retrievalGrant: { allowedBookIds: ['b1'], preferredBookIds: ['b1'], webAllowed: true },
    environment: { kind: 'workspace', topicName: '城市化', topicBookCount: 1 },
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

async function textOf(outline?: AgentOutlineContext): Promise<string | undefined> {
  const { sections } = await outlinePreloadProvider.collect(inputOf(packetOf(outline)));
  if (sections.length === 0) return undefined;
  expect(sections).toHaveLength(1);
  expect(sections[0].priority).toBe(SECTION_PRIORITY.outlinePreload);
  return sections[0].render.target === 'system' ? sections[0].render.text : '';
}

describe('outlinePreloadProvider', () => {
  it('有骨架：章节 + 陈述句那一层，带层级、计数与 outlineVersion，并指路 read_outline', async () => {
    const text = await textOf({ topicId: 'p1', extraction: EXTRACTION, skeleton: skeletonOf() });
    expect(text).toContain('topicId：p1｜outlineVersion：7');
    expect(text).toContain('第 1 章「土地财政的形成」（ch-1）');
    expect(text).toContain('- [c-land] 土地财政是分税制的产物（材料 3 · 关系 1）');
    // 子观点缩进一级：压平会让「挂在谁下面」消失
    expect(text).toContain('  - [c-tax] 分税制重构了央地财权（材料 2 · 用户改过陈述）');
    expect(text).toContain('- [q-1] 待研究问题：土地出让金占比何时见顶？');
    expect(text).toContain('待整理区（还没归入任何章节）：');
    expect(text).toContain('- [c-loose] 还没安家的一句判断（材料 1）');
    expect(text).toContain('basedOnVersion 抄 7');
    expect(text).toContain('read_outline');
  });

  it('没有提炼载荷（对话入口）即整段缺席，哪怕骨架在包里', async () => {
    expect(await textOf({ topicId: 'p1', skeleton: skeletonOf() })).toBeUndefined();
    // 有载荷但骨架没读到（读库失败降级）：同样不出这一段
    expect(await textOf({ topicId: 'p1', extraction: EXTRACTION })).toBeUndefined();
    expect(await textOf()).toBeUndefined();
    // 空大纲不出空壳：那一行存在性提示已经说清「还没有大纲」
    expect(await textOf({
      topicId: 'p1',
      extraction: EXTRACTION,
      skeleton: skeletonOf({ chapters: [], inbox: [] }),
    })).toBeUndefined();
  });

  it('有候选就跟在骨架后面，带相似度与比对纪律', async () => {
    const text = await textOf({
      topicId: 'p1',
      extraction: EXTRACTION,
      skeleton: skeletonOf(),
      candidates: [{ id: 'c-tax', text: '分税制重构了央地财权', score: 0.82 }],
    });
    expect(text).toContain('- [c-tax] 分税制重构了央地财权（相似度 0.82）');
    expect(text).toContain('逐条比对陈述');
  });

  it('没有候选就不渲染这一节——「没找到」会被当成系统已经替它查过重', async () => {
    const text = await textOf({ topicId: 'p1', extraction: EXTRACTION, skeleton: skeletonOf() });
    expect(text).not.toContain('相似度');
    expect(text).not.toContain('语义最接近');
  });
});
