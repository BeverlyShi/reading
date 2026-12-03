/**
 * agentStore.assessment.test.ts — 输入框里打「/单元测评」：在单元页上自动绑定到这个单元（学习计划改版批 4）。
 * 不在这段绑定的对话里就另开一段带去处的对话；已经是同一个去处就接着说；找不到单元按普通消息发。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ send: vi.fn(), start: vi.fn(), close: vi.fn(), find: vi.fn() }));

vi.mock('@/services/agentService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/agentService')>()),
  sendToAgent: mocks.send,
  startAgent: mocks.start,
  closeAgent: mocks.close,
}));
vi.mock('@/services/agent/assessmentBinding', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/agent/assessmentBinding')>()),
  findAssessmentTarget: mocks.find,
}));

const { useAgentStore } = await import('../agentStore');

const binding = { topic: 'AI', data: 'progress-p1', key: 'quiz-u2', kind: 'quiz' as const };
const context = { label: '第 2 单元：进阶', data: { unit: { id: 'u2' } } };

beforeEach(async () => {
  mocks.send.mockReset().mockResolvedValue(undefined);
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.find.mockReset().mockResolvedValue({ binding, context });
  mocks.start.mockReset().mockResolvedValue({ sessionPath: '/s/new.jsonl', model: 'deepseek-flash', history: [] });
  // 清掉上一个用例留下的会话去处
  await useAgentStore.getState().newChat();
  mocks.close.mockClear();
  useAgentStore.setState({
    blocks: [{ kind: 'text', text: '旧对话' }], busy: false, sessionPath: '/s/old.jsonl', sessionReady: true,
    title: '旧的', pendingText: null, drafts: [], quote: null,
  });
});

describe('「/单元测评」自动绑定', () => {
  it('另开一段带去处的对话，带上单元的附带数据', async () => {
    await useAgentStore.getState().send('/单元测评 出 5 道选择题');
    expect(mocks.find).toHaveBeenCalledWith('出 5 道选择题');
    expect(mocks.close).toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledWith({ open: undefined, model: 'deepseek-flash', bind: binding });
    expect(mocks.send).toHaveBeenCalledWith('/skill:unit-assessment 出 5 道选择题', [], null, context);
    const s = useAgentStore.getState();
    expect(s.blocks).toEqual([expect.objectContaining({ kind: 'user', skill: 'unit-assessment', context: { label: context.label } })]);
    expect(s.title).toBe('出 5 道选择题');
  });

  it('同一个去处接着说：不另开，仍带最新的附带数据', async () => {
    await useAgentStore.getState().send('/单元测评 出题');
    useAgentStore.setState({ busy: false });
    await useAgentStore.getState().send('/单元测评 再加两道');
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[1][3]).toEqual(context);
  });

  it('找不到单元、别的技能：照常在当前对话发，不绑定', async () => {
    mocks.find.mockResolvedValueOnce(null);
    await useAgentStore.getState().send('/单元测评 出题');
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.send).toHaveBeenCalledWith('/skill:unit-assessment 出题', [], null, null);
    useAgentStore.setState({ busy: false });
    await useAgentStore.getState().send('/学习计划 学 Rust');
    expect(mocks.find).toHaveBeenCalledTimes(1);
  });

  it('空白对话里：不用关旧的，直接开带去处的会话', async () => {
    useAgentStore.setState({ blocks: [], sessionPath: null, sessionReady: false });
    await useAgentStore.getState().send('/单元测评');
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledWith({ open: undefined, model: 'deepseek-flash', bind: binding });
  });
});
