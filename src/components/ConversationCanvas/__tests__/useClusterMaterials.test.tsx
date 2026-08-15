/**
 * useClusterMaterials.test.tsx — 画布卡片材料取数的两条内容源（大纲 2.0 · 阶段 3b）
 *
 * 验收：canvas_materials 有行 → 用它；没有行的存量旧卡 → 回退节点详情（legacyMaterialsOf）；
 * 两头都空的簇不进 Map（卡上不出材料入口）。取数口径必须与研究侧栏逐字一致。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { CanvasCluster, CanvasMaterial, CanvasNode } from '@/services/canvasService';

const loadMaterialsByClusters = vi.fn<(ids: string[]) => Promise<CanvasMaterial[]>>();
vi.mock('@/services/canvas/materials', () => ({
  loadMaterialsByClusters: (ids: string[]) => loadMaterialsByClusters(ids),
}));

const { useClusterMaterials } = await import('../hooks/useClusterMaterials');

let seq = 0;
const clu = (id: string): CanvasCluster => ({
  id, bookId: null, projectId: 'p1', sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', archetype: 'card', parentClusterId: null, islandId: 'i1',
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++,
});
const mat = (id: string, clusterId: string, content: string): CanvasMaterial => ({
  id, clusterId, content, role: null, sourceMessageId: null, orderIndex: 1000, createdAt: seq++,
});
const nod = (id: string, clusterId: string, label: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id, bookId: null, projectId: 'p1', clusterId, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});

beforeEach(() => {
  loadMaterialsByClusters.mockReset();
  loadMaterialsByClusters.mockResolvedValue([]);
});

describe('useClusterMaterials', () => {
  it('canvas_materials 有行 → 按簇归集这些行', async () => {
    loadMaterialsByClusters.mockResolvedValue([
      mat('m1', 'c1', '实验：先检视再精读'),
      mat('m2', 'c1', '案例：三小时读完一本方法书'),
      mat('m3', 'c2', '另一个观点的材料'),
    ]);
    const { result } = renderHook(() => useClusterMaterials([clu('c1'), clu('c2')], []));

    await waitFor(() => expect(result.current.get('c1')).toHaveLength(2));
    expect(result.current.get('c1')!.map(m => m.content))
      .toEqual(['实验：先检视再精读', '案例：三小时读完一本方法书']);
    expect(result.current.get('c2')!.map(m => m.id)).toEqual(['m3']);
  });

  it('旧卡（没有 canvas_materials 行）→ 回退节点详情，口径同侧栏', async () => {
    const nodes = [nod('n1', 'c1', '旧卡要点', { detail: { role: 'point', summary: '要点摘要', sections: [] } })];
    const { result } = renderHook(() => useClusterMaterials([clu('c1')], nodes));

    await waitFor(() => expect(loadMaterialsByClusters).toHaveBeenCalledWith(['c1']));
    expect(result.current.get('c1')!.map(m => m.content)).toEqual(['旧卡要点\n要点摘要']);
  });

  it('有材料行的簇不再回退节点详情（两条源不并列）', async () => {
    loadMaterialsByClusters.mockResolvedValue([mat('m1', 'c1', '归纳后的材料')]);
    const nodes = [nod('n1', 'c1', '旧卡要点', { detail: { role: 'point', summary: '要点摘要', sections: [] } })];
    const { result } = renderHook(() => useClusterMaterials([clu('c1')], nodes));

    // 不能只等长度：材料行落地前 hook 先渲染节点详情回退（长度同为 1），长度断言会提前放行，
    // 内容断言就跟异步取数赛跑（低频 flake）。直接对最终内容 waitFor。
    await waitFor(() => expect(result.current.get('c1')![0].content).toBe('归纳后的材料'));
    expect(result.current.get('c1')).toHaveLength(1);
  });

  it('两条源都空的簇不进 Map（卡上不出材料入口）', async () => {
    const { result } = renderHook(() => useClusterMaterials([clu('c1')], []));

    await waitFor(() => expect(loadMaterialsByClusters).toHaveBeenCalled());
    expect(result.current.has('c1')).toBe(false);
  });

  it('无簇时不发查询', async () => {
    const { result } = renderHook(() => useClusterMaterials([], []));

    await waitFor(() => expect(loadMaterialsByClusters).toHaveBeenCalledWith([]));
    expect(result.current.size).toBe(0);
  });
});
