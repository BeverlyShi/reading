/**
 * topicPinsStore.topicsOpen.test.ts — 侧栏「主题」子列表开合：落 localStorage，任何入口固定主题都会展开。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pinTopic, readTopicsOpen, useTopicPinsStore } from '../topicPinsStore';

vi.mock('sonner', () => ({ toast: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  useTopicPinsStore.setState({ pins: { '/wiki': [] }, topicsOpen: true, pinnedOpen: true });
});

describe('topicsOpen', () => {
  it('读 localStorage：只有显式 false 才算收起', () => {
    expect(readTopicsOpen()).toBe(true);
    localStorage.setItem('wenji.sidebar.topicsOpen', 'false');
    expect(readTopicsOpen()).toBe(false);
  });

  it('setTopicsOpen 同步写 localStorage', () => {
    useTopicPinsStore.getState().setTopicsOpen(false);
    expect(useTopicPinsStore.getState().topicsOpen).toBe(false);
    expect(localStorage.getItem('wenji.sidebar.topicsOpen')).toBe('false');
  });

  it('pinTopic 把收起的子列表展开；已固定的再固定一次也展开', () => {
    useTopicPinsStore.getState().setTopicsOpen(false);
    pinTopic('/wiki', 'questions/甲.md', '甲');
    expect(useTopicPinsStore.getState().topicsOpen).toBe(true);
    expect(localStorage.getItem('wenji.sidebar.topicsOpen')).toBe('true');

    useTopicPinsStore.getState().setTopicsOpen(false);
    pinTopic('/wiki', 'questions/甲.md', '甲', 0);
    expect(useTopicPinsStore.getState().topicsOpen).toBe(true);
  });

  it('pinTopic 同时把「主题」一节展开并记下来', () => {
    useTopicPinsStore.getState().setPinnedOpen(false);
    expect(localStorage.getItem('wenji.sidebar.pinnedOpen')).toBe('false');
    pinTopic('/wiki', 'questions/乙.md', '乙');
    expect(useTopicPinsStore.getState().pinnedOpen).toBe(true);
    expect(localStorage.getItem('wenji.sidebar.pinnedOpen')).toBe('true');
  });
});
