/**
 * agentStore.checkpoint.test.ts — 每轮检查点（W3）：这一轮改了文件，done 带 checkpoint 就在末尾出撤销行；
 * 撤销调 checkpoints.undo，撤完能恢复（撤销那次撤销），又被改过的文件可以点名再撤。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/services/api', async orig => ({
  ...(await orig<typeof import('@/services/api')>()),
  getApi: () => ({ call: api.call, onChange: () => () => {} }),
}));

const { applyEvents, useAgentStore } = await import('../agentStore');

beforeEach(() => {
  api.call.mockReset();
});

describe('每轮检查点', () => {
  it('done 带改过的文件才出撤销行', () => {
    const blocks = applyEvents([{ kind: 'user', text: '改' }], [
      { type: 'done', aborted: false, tokens: 1, cost: 0, checkpoint: { id: 'c1', files: ['a.md'] } },
    ]);
    expect(blocks.at(-1)).toEqual({ kind: 'checkpoint', id: 'c1', files: ['a.md'], state: 'ready' });
    expect(applyEvents([], [{ type: 'done', aborted: false, tokens: 1, cost: 0 }])).toEqual([]);
  });

  it('撤销 → 恢复 → 再撤销；又被改过的点名再撤', async () => {
    useAgentStore.setState({ blocks: [{ kind: 'checkpoint', id: 'c1', files: ['a.md', 'b.md'], state: 'ready' }] });
    const cp = () => useAgentStore.getState().blocks[0] as Extract<ReturnType<typeof useAgentStore.getState>['blocks'][number], { kind: 'checkpoint' }>;

    api.call.mockResolvedValueOnce({ restored: ['b.md'], conflicts: [{ rel: 'a.md', reason: 'changed' }], undoId: 'u1' });
    await useAgentStore.getState().undoCheckpoint('c1');
    expect(api.call).toHaveBeenLastCalledWith('checkpoints.undo', { id: 'c1' });
    expect(cp()).toMatchObject({ state: 'undone', undoId: 'u1', conflicts: ['a.md'] });

    api.call.mockResolvedValueOnce({ restored: ['a.md'], conflicts: [], undoId: 'u2' });
    await useAgentStore.getState().undoCheckpoint('c1', ['a.md']);
    expect(api.call).toHaveBeenLastCalledWith('checkpoints.undo', { id: 'c1', force: ['a.md'] });
    expect(cp()).toMatchObject({ state: 'undone', undoId: 'u2', conflicts: [] });

    // 恢复：撤销那次撤销，之后这一行撤的是重做出来的检查点
    api.call.mockResolvedValueOnce({ restored: ['a.md'], conflicts: [], undoId: 'r1' });
    await useAgentStore.getState().undoCheckpoint('c1');
    expect(api.call).toHaveBeenLastCalledWith('checkpoints.undo', { id: 'u2' });
    expect(cp()).toMatchObject({ id: 'r1', state: 'ready' });
  });

  it('服务报错：回到原来的状态，标失败', async () => {
    useAgentStore.setState({ blocks: [{ kind: 'checkpoint', id: 'c1', files: ['a.md'], state: 'ready' }] });
    api.call.mockRejectedValueOnce(new Error('down'));
    await useAgentStore.getState().undoCheckpoint('c1');
    expect(useAgentStore.getState().blocks[0]).toMatchObject({ state: 'ready', failed: true });
  });
});
