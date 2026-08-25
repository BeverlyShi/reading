/**
 * 大纲页的渲染冒烟：读一份快照 → 议题/观点上屏，点观点展开材料。
 * 库与环境判定都打桩（jsdom 里没有 Tauri）。
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { OutlineSnapshot } from '@reading/core/outline';

const snapshot: OutlineSnapshot = {
  nodes: [
    {
      id: 'i1', topicId: 't1', parentId: null, kind: 'issue', position: 0, text: '为什么会这样',
      body: null, attrs: {}, sourceKind: null, sourceChunkId: null,
      sourceLabel: '', canvasRegionId: null, canvasCardId: null,
    },
    {
      id: 'c1', topicId: 't1', parentId: 'i1', kind: 'claim', position: 0, text: '结论是甲',
      body: '展开说说', attrs: {}, sourceKind: null, sourceChunkId: null,
      sourceLabel: '', canvasRegionId: null, canvasCardId: null,
    },
    {
      id: 'm1', topicId: 't1', parentId: 'c1', kind: 'material', position: 0, text: '一段引文',
      body: null, attrs: {}, sourceKind: 'chunk', sourceChunkId: 'pc_1',
      sourceLabel: '《书》· 第一章', canvasRegionId: null, canvasCardId: null,
    },
  ],
  links: [],
};

vi.mock('@/services/env', () => ({ isTauri: () => true }));
vi.mock('@/services/db', () => ({ getDb: async () => ({}), executeBatchAtomic: vi.fn() }));
vi.mock('@/services/outline/projectionHook', () => ({ projectOutline: vi.fn(async () => {}) }));
vi.mock('@reading/core/commands/outline', () => ({
  readOutlineTree: async () => ({
    snapshot,
    latestVersion: { seq: 3, note: '第三轮提炼', author: 'agent', createdAt: Date.now() },
  }),
  listOutlineVersions: async () => [
    { seq: 3, note: '第三轮提炼', author: 'agent', createdAt: Date.now() },
    { seq: 2, note: '第二轮提炼', author: 'agent', createdAt: Date.now() - 60_000 },
  ],
  prepareOutlineRollback: vi.fn(),
  // 真正的语句由 core 的库级测试盯，这里只验「按钮 → 确认 → 原子批执行」这条线接上了
  prepareOutlineDeletion: async (_db: unknown, topicId: string) => [{ sql: 'DELETE-ALL', params: [topicId] }],
}));

const { OutlineView } = await import('../OutlineView');

describe('OutlineView', () => {
  it('渲染议题与观点，点观点展开材料出处', async () => {
    render(<OutlineView topicId="t1" topicName="拖延症" onBack={() => {}} />);

    expect(await screen.findByText('为什么会这样')).toBeTruthy();
    expect(screen.getByText('v3·第三轮提炼')).toBeTruthy();
    const claim = screen.getByText('结论是甲');
    expect(claim.parentElement?.textContent).not.toContain('✓');

    fireEvent.click(claim);
    await waitFor(() => expect(screen.getByText('一段引文')).toBeTruthy());
    expect(screen.getByText('出处：《书》· 第一章')).toBeTruthy();
    expect(screen.getByText('展开说说')).toBeTruthy();
  });

  it('点删除并二次确认后，整份删除走原子批执行', async () => {
    const { executeBatchAtomic } = await import('@/services/db');
    render(<OutlineView topicId="t1" topicName="拖延症" onBack={() => {}} />);

    fireEvent.click(await screen.findByTitle('删除整份大纲'));
    // 确认弹窗把「连版本历史一起、找不回来」说清楚了才算数
    expect(await screen.findByText('删除整份大纲？')).toBeTruthy();
    expect(screen.getByText(/全部版本历史/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(executeBatchAtomic).toHaveBeenCalledWith(
      [{ sql: 'DELETE-ALL', params: ['t1'] }],
    ));
  });

  it('回滚只写大纲事务，不再触发旧画布投影', async () => {
    const { executeBatchAtomic } = await import('@/services/db');
    const { prepareOutlineRollback } = await import('@reading/core/commands/outline');
    const { projectOutline } = await import('@/services/outline/projectionHook');
    vi.mocked(prepareOutlineRollback).mockResolvedValue({
      statements: [{ sql: 'ROLLBACK-OUTLINE', params: ['t1', 2] }],
      snapshot: { nodes: [], links: [] },
      seq: 4,
    });
    render(<OutlineView topicId="t1" topicName="拖延症" onBack={() => {}} />);

    fireEvent.click(await screen.findByText('版本历史'));
    fireEvent.click(await screen.findByTitle('回滚到此版'));
    fireEvent.click(await screen.findByRole('button', { name: '回滚' }));
    await waitFor(() => expect(executeBatchAtomic).toHaveBeenCalledWith(
      [{ sql: 'ROLLBACK-OUTLINE', params: ['t1', 2] }],
    ));
    expect(projectOutline).not.toHaveBeenCalled();
  });

  it('空大纲给的是「让 agent 用 revise_outline 创建」的提示，且不摆删除键', async () => {
    vi.resetModules();
    vi.doMock('@reading/core/commands/outline', () => ({
      readOutlineTree: async () => ({ snapshot: { nodes: [], links: [] }, latestVersion: null }),
      listOutlineVersions: async () => [],
      prepareOutlineRollback: vi.fn(),
      prepareOutlineDeletion: vi.fn(),
    }));
    const { OutlineView: Empty } = await import('../OutlineView');
    render(<Empty topicId="t1" topicName="拖延症" onBack={() => {}} />);
    expect(await screen.findByText(/revise_outline/)).toBeTruthy();
    expect(screen.queryByTitle('删除整份大纲')).toBeNull();
  });
});
