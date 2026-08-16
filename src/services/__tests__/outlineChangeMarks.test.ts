/**
 * outlineChangeMarks.test.ts — Agent 变更标记的查询口径与知悉清除（大纲 2.0 阶段 4）
 *
 * 钉死三件事：哪些操作该标（撤销/删除/章节类都不标）、标在谁身上（关系标起点）、
 * 知悉之后不再回来（localStorage 痕迹参与过滤）。ChangeSet 两表在此打桩，
 * 表本身的行为由 canvasChangeSet.test.ts 覆盖。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { CanvasChangeOp, CanvasChangeSet } from '@/services/canvas/types';

const loadChangeSetsByStatus = vi.fn<(topicId: string, status: string) => Promise<CanvasChangeSet[]>>();
const loadChangeOps = vi.fn<(changeSetId: string) => Promise<CanvasChangeOp[]>>();

vi.mock('@/services/canvas/changeSetStore', () => ({
  loadChangeSetsByStatus: (topicId: string, status: string) => loadChangeSetsByStatus(topicId, status),
  loadChangeOps: (changeSetId: string) => loadChangeOps(changeSetId),
}));

import {
  acknowledgeClusterMark,
  loadAcknowledgedClusters,
  loadOutlineChangeMarks,
} from '@/services/canvas/changeMarks';

const mkSet = (id: string, createdAt: number, summary: string | null): CanvasChangeSet => ({
  id, taskId: 't1', topicId: 'p1', status: 'applied', basedOnVersion: 1,
  sourceMessageIds: ['m1'], summaryJson: summary, createdAt,
});

const mkOp = (
  seq: number, opType: string, resolved: Record<string, unknown>,
  status: CanvasChangeOp['status'] = 'applied',
): CanvasChangeOp => ({
  changeSetId: 'cs1', seq, opType, targetId: null,
  payloadJson: JSON.stringify({ resolved, riskNote: '' }),
  risk: 'low', reason: 'r', status, appliedResultJson: null,
});

beforeEach(() => {
  localStorage.clear();
  loadChangeSetsByStatus.mockReset();
  loadChangeOps.mockReset();
});

describe('loadOutlineChangeMarks', () => {
  it('只标已应用的写入：删除类与章节类不标，关系类标在起点观点上', async () => {
    loadChangeSetsByStatus.mockResolvedValue([mkSet('cs1', 100, '已更新大纲\n新增观点 2 项')]);
    loadChangeOps.mockResolvedValue([
      mkOp(0, 'create_claim', { op: 'create_claim', clusterId: 'c1' }),
      mkOp(1, 'move_node', { op: 'move_node', clusterId: 'c2' }),
      // 删掉的卡已经不在画布上，没有可标记的对象
      mkOp(2, 'delete_node', { op: 'delete_node', clusterId: 'c3' }),
      // 章节层的改动由侧栏摘要行交代，不落到卡上
      mkOp(3, 'rename_chapter', { op: 'rename_chapter', islandId: 'i1' }),
      // 关系标起点（大纲里那条关系也只挂在起点下）
      mkOp(4, 'create_relationship', { op: 'create_relationship', fromClusterId: 'c4', toClusterId: 'c5' }),
      // 没执行的那条不算数
      mkOp(5, 'create_claim', { op: 'create_claim', clusterId: 'c6' }, 'rejected'),
    ]);

    const marks = await loadOutlineChangeMarks('p1');
    expect([...marks.clusterIds].sort()).toEqual(['c1', 'c2', 'c4']);
    expect(loadChangeSetsByStatus).toHaveBeenCalledWith('p1', 'applied');
  });

  it('latest = 最近一份 ChangeSet：摘要取首行，opCount 只算已应用的操作', async () => {
    loadChangeSetsByStatus.mockResolvedValue([
      mkSet('cs1', 200, '已更新大纲\n新增观点 1 项\n移动 1 项'),
      mkSet('cs0', 100, '已更新大纲\n新增观点 3 项'),
    ]);
    loadChangeOps.mockImplementation(async (id) => (id === 'cs1'
      ? [
        mkOp(0, 'create_claim', { op: 'create_claim', clusterId: 'c1' }),
        mkOp(1, 'move_node', { op: 'move_node', clusterId: 'c2' }),
        mkOp(2, 'create_claim', { op: 'create_claim', clusterId: 'c9' }, 'rolled_back'),
      ]
      : [mkOp(0, 'create_claim', { op: 'create_claim', clusterId: 'c7' })]));

    const marks = await loadOutlineChangeMarks('p1');
    expect(marks.latest).toEqual({
      changeSetId: 'cs1', summary: '已更新大纲', opCount: 2, createdAt: 200,
    });
    // 更早那份的标记同样在（撤销才会让它们消失，不是「只标最近一次」）
    expect([...marks.clusterIds].sort()).toEqual(['c1', 'c2', 'c7']);
  });

  it('摘要为空时给一句兜底文案，不显示空白行', async () => {
    loadChangeSetsByStatus.mockResolvedValue([mkSet('cs1', 100, null)]);
    loadChangeOps.mockResolvedValue([mkOp(0, 'create_claim', { op: 'create_claim', clusterId: 'c1' })]);
    expect((await loadOutlineChangeMarks('p1')).latest?.summary).toBe('已更新大纲');
  });

  it('一次都没写过 → 空标记 + latest null（不去读操作表）', async () => {
    loadChangeSetsByStatus.mockResolvedValue([]);
    expect(await loadOutlineChangeMarks('p1')).toEqual({ clusterIds: [], latest: null });
    expect(loadChangeOps).not.toHaveBeenCalled();
  });

  it('载荷坏掉只影响这一条的标记，其余照常', async () => {
    loadChangeSetsByStatus.mockResolvedValue([mkSet('cs1', 100, '已更新大纲')]);
    loadChangeOps.mockResolvedValue([
      { ...mkOp(0, 'create_claim', {}), payloadJson: '{不是 JSON' },
      mkOp(1, 'create_claim', { op: 'create_claim', clusterId: 'c2' }),
    ]);
    expect((await loadOutlineChangeMarks('p1')).clusterIds).toEqual(['c2']);
  });
});

describe('知悉清除', () => {
  it('点开过的卡不再进标记集合，且按主题分键互不干扰', async () => {
    loadChangeSetsByStatus.mockResolvedValue([mkSet('cs1', 100, '已更新大纲')]);
    loadChangeOps.mockResolvedValue([
      mkOp(0, 'create_claim', { op: 'create_claim', clusterId: 'c1' }),
      mkOp(1, 'create_claim', { op: 'create_claim', clusterId: 'c2' }),
    ]);

    acknowledgeClusterMark('p1', 'c1');
    expect((await loadOutlineChangeMarks('p1')).clusterIds).toEqual(['c2']);
    // 另一个主题的痕迹互不相干
    expect(loadAcknowledgedClusters('p2').size).toBe(0);
  });

  it('重复知悉不重复记账；读坏的痕迹当作「没知悉过」', () => {
    acknowledgeClusterMark('p1', 'c1');
    acknowledgeClusterMark('p1', 'c1');
    expect([...loadAcknowledgedClusters('p1')]).toEqual(['c1']);

    localStorage.setItem('outline.changeAck.p1', '{不是 JSON');
    expect(loadAcknowledgedClusters('p1').size).toBe(0);
  });
});
