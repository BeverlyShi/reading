// @vitest-environment node
/**
 * assistantTask.test.ts — 请助手做事：没有助手时直接报错不调命令；结果 ok 交回值、失败按原因 reject（学习路线 · 批 2）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ available: true, invoke: vi.fn() }));

vi.mock('@/platform', () => ({ invoke: mocks.invoke }));
vi.mock('@/services/agentService', () => ({
  agentAvailable: () => mocks.available,
  getAgentModel: async () => 'deepseek-flash',
}));

const { runAssistantTask } = await import('../assistantTask');

beforeEach(() => {
  mocks.available = true;
  mocks.invoke.mockReset();
});

describe('runAssistantTask', () => {
  it('没有助手（不在桌面版）：报错，不调命令', async () => {
    mocks.available = false;
    await expect(runAssistantTask({ task: 'x', topic: 'AI' })).rejects.toThrow();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('调 agent_task，带任务号、模型与语言；ok 交回值', async () => {
    mocks.invoke.mockResolvedValue({ ok: true, value: { score: 90 } });
    expect(await runAssistantTask({ id: 't1', task: '批改', input: [1], topic: 'AI' })).toEqual({ score: 90 });
    expect(mocks.invoke).toHaveBeenCalledWith('agent_task', expect.objectContaining({
      id: 't1', task: '批改', input: [1], topic: 'AI', model: 'deepseek-flash', lang: expect.stringMatching(/^(zh|en)$/),
    }));
  });

  it('失败按原因 reject', async () => {
    mocks.invoke.mockResolvedValue({ ok: false, error: '任务已取消' });
    await expect(runAssistantTask({ task: 'x', topic: null })).rejects.toThrow('任务已取消');
  });
});
