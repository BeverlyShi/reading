/**
 * agentStore.chat.test.ts — 模块打开对话（startChat）：新开对话、带附带数据发出、结果去处只交给新开的会话；
 * 助手忙时不排队；手动开新对话会清掉还没用上的去处。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ send: vi.fn(), start: vi.fn(), close: vi.fn() }));

vi.mock('@/services/agentService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/agentService')>()),
  sendToAgent: mocks.send,
  startAgent: mocks.start,
  closeAgent: mocks.close,
}));

const { AgentMissingKeyError } = await import('@/services/agentService');
const { useAgentStore, AgentBusyError } = await import('../agentStore');

const bind = { topic: 'AI', data: 'progress-p1', key: 'grade-u2', kind: 'grade' as const };
const context = { label: '第 2 单元的题目和回答', data: { questions: [{ id: 'q1' }], answers: { q1: '…' } } };

beforeEach(() => {
  mocks.send.mockReset().mockResolvedValue(undefined);
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.start.mockReset().mockResolvedValue({ sessionPath: '/s/new.jsonl', model: 'deepseek-flash', history: [] });
  useAgentStore.setState({
    blocks: [{ kind: 'text', text: '旧对话' }], busy: false, sessionPath: '/s/old.jsonl', sessionReady: true,
    title: '旧的', pendingText: null, drafts: [], quote: null, panelOpen: false,
  });
});

describe('agentStore.startChat', () => {
  it('关掉旧对话、新开一段带去处的对话、打开面板、发出技能词和附带数据，返回新会话', async () => {
    const session = await useAgentStore.getState().startChat({ text: '/单元测评 批改第 2 单元', context, bind });
    expect(mocks.close).toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledWith({ open: undefined, model: 'deepseek-flash', bind });
    expect(session).toBe('/s/new.jsonl');
    const s = useAgentStore.getState();
    expect(s.panelOpen).toBe(true);
    expect(s.blocks).toEqual([expect.objectContaining({ kind: 'user', context: { label: context.label } })]);
    expect(mocks.send.mock.calls[0][3]).toEqual(context);
  });

  it('之后在同一段对话里接着发：不再交去处，也不带附带数据', async () => {
    await useAgentStore.getState().startChat({ text: '批改', context, bind });
    useAgentStore.setState({ busy: false });
    await useAgentStore.getState().send('第 1 题我觉得我答对了');
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[1]).toEqual(['第 1 题我觉得我答对了', [], null, null]);
  });

  it('助手正在回答：抛 AgentBusyError，不动当前对话', async () => {
    useAgentStore.setState({ busy: true });
    await expect(useAgentStore.getState().startChat({ text: 'x', bind })).rejects.toBeInstanceOf(AgentBusyError);
    expect(mocks.close).not.toHaveBeenCalled();
    expect(useAgentStore.getState().sessionPath).toBe('/s/old.jsonl');
  });

  it('缺 key：填完重发时仍带去处和附带数据', async () => {
    mocks.start.mockRejectedValueOnce(new AgentMissingKeyError('missing_key:'));
    await useAgentStore.getState().startChat({ text: '批改', context, bind });
    expect(mocks.send).not.toHaveBeenCalled();
    await useAgentStore.getState().retryAfterKey();
    expect(mocks.start).toHaveBeenLastCalledWith({ open: undefined, model: 'deepseek-flash', bind });
    expect(mocks.send.mock.calls[0][3]).toEqual(context);
  });

  it('没用上的去处：手动开新对话就清掉', async () => {
    mocks.start.mockRejectedValueOnce(new AgentMissingKeyError('missing_key:'));
    await useAgentStore.getState().startChat({ text: '批改', bind });
    await useAgentStore.getState().newChat();
    await useAgentStore.getState().send('随便聊聊');
    expect(mocks.start).toHaveBeenLastCalledWith({ open: undefined, model: 'deepseek-flash' });
  });
});
