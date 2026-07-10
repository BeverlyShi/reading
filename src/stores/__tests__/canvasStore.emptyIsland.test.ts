/**
 * canvasStore.emptyIsland.test.ts — 空岛回收（删簇后内存同步清空岛）验收
 *
 * 覆盖 removeCluster 的内存镜像逻辑（B 层）：删掉岛里最后一张卡 → 该岛从 state.islands 移除；
 * 删掉岛里两张卡之一 → 岛保留。DB 写入（svc.deleteCluster / deleteEmptyIslands）在此打桩为 no-op，
 * 只验证 store 的内存派生，与 svc 层的 SQL 回收（deleteCluster/deleteEmptyIslands）互为镜像。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// 打桩两个 DB 写函数为 no-op（非 Tauri 下本就 no-op，这里显式固定，避免环境泄漏）；其余导出保持真实。
vi.mock('@/services/canvasService', async (importActual) => {
  const actual = await importActual<typeof import('@/services/canvasService')>();
  return { ...actual, deleteCluster: vi.fn(async () => {}), deleteEmptyIslands: vi.fn(async () => {}) };
});

import { useCanvasStore } from '@/stores/canvasStore';
import type { CanvasCluster, CanvasIsland } from '@/services/canvasService';

const mkCluster = (id: string, islandId: string | null): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});
const mkIsland = (id: string): CanvasIsland => ({
  id, bookId: 'b', projectId: null, title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});

beforeEach(() => {
  useCanvasStore.setState({ clusters: [], islands: [], nodes: [], edges: [], recentClusterId: null });
});

describe('removeCluster 空岛回收', () => {
  it('删掉岛里最后一张卡 → 该空岛从内存移除', async () => {
    useCanvasStore.setState({
      clusters: [mkCluster('c1', 'isl1')],
      islands: [mkIsland('isl1')],
    });
    await useCanvasStore.getState().removeCluster('c1');
    const { clusters, islands } = useCanvasStore.getState();
    expect(clusters.map(c => c.id)).toEqual([]);
    expect(islands.map(i => i.id)).toEqual([]); // 空壳岛被回收
  });

  it('岛里两张卡删其一 → 岛保留（仍有存活成员）', async () => {
    useCanvasStore.setState({
      clusters: [mkCluster('c1', 'isl1'), mkCluster('c2', 'isl1')],
      islands: [mkIsland('isl1')],
    });
    await useCanvasStore.getState().removeCluster('c1');
    const { clusters, islands } = useCanvasStore.getState();
    expect(clusters.map(c => c.id)).toEqual(['c2']);
    expect(islands.map(i => i.id)).toEqual(['isl1']); // 岛仍有 c2，保留
  });

  it('删未分组簇（islandId=null）→ 不误删任何岛', async () => {
    useCanvasStore.setState({
      clusters: [mkCluster('c1', null), mkCluster('c2', 'isl1')],
      islands: [mkIsland('isl1')],
    });
    await useCanvasStore.getState().removeCluster('c1');
    const { islands } = useCanvasStore.getState();
    expect(islands.map(i => i.id)).toEqual(['isl1']); // isl1 与被删簇无关，保留
  });

  it('只删自己岛的空壳，不波及别的空岛（若存在）', async () => {
    // 别的岛 isl2 恰好也无成员（历史孤儿），删 c1 只回收 c1 所属的 isl1，isl2 由 loadScope 自愈路径处理
    useCanvasStore.setState({
      clusters: [mkCluster('c1', 'isl1')],
      islands: [mkIsland('isl1'), mkIsland('isl2')],
    });
    await useCanvasStore.getState().removeCluster('c1');
    const { islands } = useCanvasStore.getState();
    expect(islands.map(i => i.id)).toEqual(['isl2']); // isl1 回收，isl2 不受 removeCluster 影响
  });
});
