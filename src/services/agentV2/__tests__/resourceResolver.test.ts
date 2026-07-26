/**
 * resourceResolver.test.ts — 选区/prior_turn 兜底来源书优先级
 *
 * 背景（agentV2 焦点冻结修复）：主题工作台入口下 focus.currentBook 缺席是设计意图
 * （代码兜底选出的锚点书不是真信号），resolveResources 的 selected_text / prior_turn
 * 兜底必须优先用选区自带的来源书，其次才是单书入口的 currentBook；两者都没有时不再
 * 造一本假书出来。
 */
import { describe, it, expect } from 'vitest';
import { resolveResources } from '../research/resourceResolver';
import { bookRef, type ScopeTarget } from '../protocol';

const selectedTextTarget: ScopeTarget = { type: 'selected_text', ref: 'selection:abc', label: '引用选区' };
const priorTurnTarget: ScopeTarget = { type: 'prior_turn', ref: 'message:m1', label: '上一轮' };

function deps() {
  return {
    loadBooks: async (ids: string[]) => ids.map(id => ({ id, title: `书-${id}`, topicId: null })),
    loadTopicBooks: async () => [],
    indexStates: async (ids: string[]) => new Map(ids.map(id => [id, 'ready' as const])),
  };
}

describe('resolveResources 选区/prior_turn 兜底', () => {
  it('优先使用选区自带的来源书，忽略 currentBook', async () => {
    const resources = await resolveResources({
      targets: [selectedTextTarget],
      focus: {
        selection: { ref: 'selection:abc', label: '引用选区', preview: '……', sourceBook: { ref: bookRef('true-book'), label: '《真书》' } },
        currentBook: { ref: bookRef('fake-book'), label: '《假书》' },
      },
    }, deps());

    expect(resources).toEqual([
      { ref: bookRef('true-book'), label: '书-true-book', kind: 'book', availability: 'available' },
    ]);
  });

  it('主题工作台入口（无 currentBook）下，无选区时不臆造来源书', async () => {
    const resources = await resolveResources({
      targets: [priorTurnTarget],
      focus: {
        currentTopic: { ref: 'topic:t1', label: '投资与产业链分析' },
        mentionedResources: [{ ref: bookRef('b1'), label: '《书一》' }],
      },
    }, deps());

    expect(resources).toEqual([]);
  });

  it('单书入口无选区时仍回落到 currentBook（行为不变）', async () => {
    const resources = await resolveResources({
      targets: [priorTurnTarget],
      focus: {
        currentBook: { ref: bookRef('b1'), label: '《活着》' },
      },
    }, deps());

    expect(resources).toEqual([
      { ref: bookRef('b1'), label: '书-b1', kind: 'book', availability: 'available' },
    ]);
  });
});
