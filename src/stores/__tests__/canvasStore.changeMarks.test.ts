/**
 * canvasStore.changeMarks.test.ts — 变更标记与新链路运行信号（大纲 2.0 阶段 4）
 *
 * 覆盖 store 侧的三件事：标记按主题重查（切走后迟到的结果不许盖）、知悉即清一张、
 * 「Agent 正在整理大纲…」信号的起落计数。数据源（ChangeSet 两表）在此打桩，
 * 查询口径由 services/__tests__/outlineChangeMarks.test.ts 覆盖。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const loadOutlineChangeMarks = vi.fn();
const acknowledgeClusterMark = vi.fn();
const undoChangeSet = vi.fn(async (_id: string) => ({ status: 'rolled_back' as const, summary: '已撤销本次变更' }));

vi.mock('@/services/canvas/changeMarks', () => ({
  loadOutlineChangeMarks: (topicId: string) => loadOutlineChangeMarks(topicId),
  acknowledgeClusterMark: (topicId: string, clusterId: string) => acknowledgeClusterMark(topicId, clusterId),
  loadAcknowledgedClusters: () => new Set<string>(),
}));

vi.mock('@/services/canvasService', async (importActual) => {
  const actual = await importActual<typeof import('@/services/canvasService')>();
  return { ...actual, undoChangeSet: (id: string) => undoChangeSet(id) };
});

import { useCanvasStore } from '@/stores/canvasStore';

const LATEST = { changeSetId: 'cs1', summary: '已更新大纲', opCount: 2, createdAt: 100 };

beforeEach(() => {
  loadOutlineChangeMarks.mockReset();
  acknowledgeClusterMark.mockReset();
  undoChangeSet.mockClear();
  useCanvasStore.setState({
    scope: { kind: 'project', id: 'p1' },
    changeMarkClusterIds: new Set(),
    latestOutlineChange: null,
    outlineAgentRunning: 0,
  });
});

describe('refreshChangeMarks', () => {
  it('project 镜头：按主题查回标记与最近一次变更', async () => {
    loadOutlineChangeMarks.mockResolvedValue({ clusterIds: ['c1', 'c2'], latest: LATEST });
    await useCanvasStore.getState().refreshChangeMarks();
    const { changeMarkClusterIds, latestOutlineChange } = useCanvasStore.getState();
    expect(loadOutlineChangeMarks).toHaveBeenCalledWith('p1');
    expect([...changeMarkClusterIds].sort()).toEqual(['c1', 'c2']);
    expect(latestOutlineChange).toEqual(LATEST);
  });

  it('book 镜头（散书）没有大纲：直接清空，不查库', async () => {
    useCanvasStore.setState({
      scope: { kind: 'book', id: 'b1' },
      changeMarkClusterIds: new Set(['c1']),
      latestOutlineChange: LATEST,
    });
    await useCanvasStore.getState().refreshChangeMarks();
    expect(loadOutlineChangeMarks).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().changeMarkClusterIds.size).toBe(0);
    expect(useCanvasStore.getState().latestOutlineChange).toBeNull();
  });

  it('查询期间切走了镜头：迟到的结果不许盖到别的主题上', async () => {
    loadOutlineChangeMarks.mockImplementation(async () => {
      useCanvasStore.setState({ scope: { kind: 'project', id: 'p2' } });
      return { clusterIds: ['c1'], latest: LATEST };
    });
    await useCanvasStore.getState().refreshChangeMarks();
    expect(useCanvasStore.getState().changeMarkClusterIds.size).toBe(0);
  });
});

describe('acknowledgeChangeMark', () => {
  it('点开一张卡 = 只清这一张的标记，并落本机痕迹', () => {
    useCanvasStore.setState({ changeMarkClusterIds: new Set(['c1', 'c2']) });
    useCanvasStore.getState().acknowledgeChangeMark('c1');
    expect([...useCanvasStore.getState().changeMarkClusterIds]).toEqual(['c2']);
    expect(acknowledgeClusterMark).toHaveBeenCalledWith('p1', 'c1');
  });

  it('本来就没标记的卡：不写痕迹、不改 state 引用', () => {
    const before = useCanvasStore.getState().changeMarkClusterIds;
    useCanvasStore.getState().acknowledgeChangeMark('c9');
    expect(acknowledgeClusterMark).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().changeMarkClusterIds).toBe(before);
  });
});

describe('undoLatestOutlineChange', () => {
  it('撤销走与结果卡同一条确定性命令，按 changeSetId 提交', async () => {
    useCanvasStore.setState({ latestOutlineChange: LATEST, scope: null });
    loadOutlineChangeMarks.mockResolvedValue({ clusterIds: [], latest: null });
    await useCanvasStore.getState().undoLatestOutlineChange();
    expect(undoChangeSet).toHaveBeenCalledWith('cs1');
  });

  it('没有可撤销的变更时什么都不做', async () => {
    await useCanvasStore.getState().undoLatestOutlineChange();
    expect(undoChangeSet).not.toHaveBeenCalled();
  });
});

describe('「Agent 正在整理大纲…」信号', () => {
  it('起落计数：跑起来 > 0，跑完归零，不会被减成负数', () => {
    const s = () => useCanvasStore.getState();
    s().beginOutlineAgentRun();
    expect(s().outlineAgentRunning).toBe(1);
    s().beginOutlineAgentRun();
    expect(s().outlineAgentRunning).toBe(2);
    s().endOutlineAgentRun();
    s().endOutlineAgentRun();
    expect(s().outlineAgentRunning).toBe(0);
    s().endOutlineAgentRun();
    expect(s().outlineAgentRunning).toBe(0);
  });

  it('旧提炼链路的信号位一个都不碰（阶段 5 才随旧链路退役）', () => {
    useCanvasStore.setState({ dedupRunning: 0, recentClusterId: null, pendingPlacementIds: new Set() });
    useCanvasStore.getState().beginOutlineAgentRun();
    const st = useCanvasStore.getState();
    expect(st.dedupRunning).toBe(0);
    expect(st.recentClusterId).toBeNull();
    expect(st.pendingPlacementIds.size).toBe(0);
  });
});
