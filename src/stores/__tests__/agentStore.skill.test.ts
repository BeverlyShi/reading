/**
 * agentStore.skill.test.ts — 开头带技能词的一句：发给助手的是 /skill:<id> + 后面的话，消息块里分开存技能和话；
 * 缺 key 重发同样走换写法；对话标题用后面的话，只点了技能用技能名。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ send: vi.fn(), start: vi.fn() }));

vi.mock('@/services/agentService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/agentService')>()),
  sendToAgent: mocks.send,
  startAgent: mocks.start,
  closeAgent: vi.fn(async () => {}),
}));

const { AgentMissingKeyError } = await import('@/services/agentService');
const { useAgentStore } = await import('../agentStore');

beforeEach(() => {
  mocks.send.mockReset().mockResolvedValue(undefined);
  mocks.start.mockReset().mockResolvedValue({ sessionPath: '/s/1.jsonl', model: 'deepseek-flash', history: [] });
  useAgentStore.setState({ blocks: [], busy: false, sessionPath: null, sessionReady: false, title: null, pendingText: null, drafts: [], quote: null });
});

describe('agentStore.send：技能词', () => {
  it('发 /skill:learning-plan + 后面的话；消息块存 skill + 话；标题用话', async () => {
    await useAgentStore.getState().send('/学习计划 学 Rust，每周 5 小时');
    expect(mocks.send).toHaveBeenCalledWith('/skill:learning-plan 学 Rust，每周 5 小时', [], null, null);
    const s = useAgentStore.getState();
    expect(s.blocks[0]).toEqual({ kind: 'user', text: '学 Rust，每周 5 小时', skill: 'learning-plan' });
    expect(s.title).toBe('学 Rust，每周 5 小时');
  });

  it('只点了技能：标题用技能名', async () => {
    await useAgentStore.getState().send('/学习计划 ');
    expect(mocks.send).toHaveBeenCalledWith('/skill:learning-plan ', [], null, null);
    expect(useAgentStore.getState().blocks[0]).toEqual({ kind: 'user', text: '', skill: 'learning-plan' });
    expect(useAgentStore.getState().title).toBe('学习计划制定');
  });

  it('不存在的 /xxx 当普通文字发', async () => {
    await useAgentStore.getState().send('/翻译 这段');
    expect(mocks.send).toHaveBeenCalledWith('/翻译 这段', [], null, null);
    expect(useAgentStore.getState().blocks[0]).toEqual({ kind: 'user', text: '/翻译 这段' });
  });

  it('缺 key 后重发：仍发 /skill:，不留重复的消息', async () => {
    mocks.start.mockRejectedValueOnce(new AgentMissingKeyError('missing_key:'));
    await useAgentStore.getState().send('/学习计划 学 Rust');
    expect(mocks.send).not.toHaveBeenCalled();
    expect(useAgentStore.getState().pendingText).toBe('/学习计划 学 Rust');
    await useAgentStore.getState().retryAfterKey();
    expect(mocks.send).toHaveBeenCalledWith('/skill:learning-plan 学 Rust', [], null, null);
    expect(useAgentStore.getState().blocks.filter(b => b.kind === 'user')).toEqual([{ kind: 'user', text: '学 Rust', skill: 'learning-plan' }]);
  });
});
