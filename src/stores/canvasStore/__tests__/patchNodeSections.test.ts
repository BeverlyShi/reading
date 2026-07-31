/**
 * patchNodeSections.test.ts — 第二段·卡片分支补积木写回通道验收
 *
 * 覆盖：落库走 updateNodeDetailAuto 而非 updateNode（不置 node_source='user'）；
 * 三条写入前守卫（节点不存在 / 已被用户编辑 / 已有 sections）静默跳过；
 * 正常写入：落库、内存 sections 更新、nodeSource 仍为 'ai'、role 变 'concept'、
 * recentClusterId 不被清空（与 updateNodeContent 的 clearRecent 口径刻意不同）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/services/canvasService', async (importActual) => {
  const actual = await importActual<typeof import('@/services/canvasService')>();
  return {
    ...actual,
    updateNodeDetailAuto: vi.fn(async () => {}),
    updateNode: vi.fn(async () => { throw new Error('不应调用 updateNode'); }),
  };
});

import { useCanvasStore } from '@/stores/canvasStore';
import * as svc from '@/services/canvasService';
import type { CanvasNode, Section } from '@/services/canvasService';

const mkNode = (over: Partial<CanvasNode> & { id: string }): CanvasNode => ({
  bookId: 'b', projectId: null, clusterId: 'clu1', label: '结论',
  detail: { role: 'point', summary: '', sections: [], origin: 'ai' },
  nodeSource: 'ai', derivedFromNodeId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
  ...over,
});

const sections: Section[] = [{ type: 'text', title: '要点', body: '内容' }];

beforeEach(() => {
  vi.clearAllMocks();
  useCanvasStore.setState({ clusters: [], islands: [], nodes: [], edges: [], recentClusterId: null });
});

describe('patchNodeSections', () => {
  it('落库走 updateNodeDetailAuto，而不是 updateNode', async () => {
    useCanvasStore.setState({ nodes: [mkNode({ id: 'n1' })] });
    await useCanvasStore.getState().patchNodeSections('n1', sections);
    expect(svc.updateNodeDetailAuto).toHaveBeenCalledTimes(1);
    expect(svc.updateNode).not.toHaveBeenCalled();
  });

  it('守卫：节点不存在 → 静默跳过，不落库不改内存', async () => {
    useCanvasStore.setState({ nodes: [] });
    await useCanvasStore.getState().patchNodeSections('missing', sections);
    expect(svc.updateNodeDetailAuto).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().nodes).toHaveLength(0);
  });

  it('守卫：node_source=user（用户已编辑过）→ 静默跳过', async () => {
    useCanvasStore.setState({ nodes: [mkNode({ id: 'n1', nodeSource: 'user' })] });
    await useCanvasStore.getState().patchNodeSections('n1', sections);
    expect(svc.updateNodeDetailAuto).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().nodes[0].detail?.sections).toEqual([]);
  });

  it('守卫：sections 已非空（已经补过了）→ 静默跳过', async () => {
    const existing: Section[] = [{ type: 'text', title: '旧', body: '旧内容' }];
    useCanvasStore.setState({
      nodes: [mkNode({ id: 'n1', detail: { role: 'concept', summary: '', sections: existing, origin: 'ai' } })],
    });
    await useCanvasStore.getState().patchNodeSections('n1', sections);
    expect(svc.updateNodeDetailAuto).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().nodes[0].detail?.sections).toEqual(existing);
  });

  it('正常写入：落库、内存 sections 更新、nodeSource 仍为 ai、role 变 concept', async () => {
    useCanvasStore.setState({ nodes: [mkNode({ id: 'n1' })] });
    await useCanvasStore.getState().patchNodeSections('n1', sections);
    expect(svc.updateNodeDetailAuto).toHaveBeenCalledWith('n1', expect.objectContaining({
      role: 'concept', sections,
    }));
    const node = useCanvasStore.getState().nodes.find(n => n.id === 'n1');
    expect(node?.nodeSource).toBe('ai');
    expect(node?.detail?.role).toBe('concept');
    expect(node?.detail?.sections).toEqual(sections);
  });

  it('recentClusterId 不被清空：目标节点所属簇正是 recentClusterId，patch 后仍在', async () => {
    useCanvasStore.setState({
      nodes: [mkNode({ id: 'n1', clusterId: 'clu1' })],
      recentClusterId: 'clu1',
    });
    await useCanvasStore.getState().patchNodeSections('n1', sections);
    expect(useCanvasStore.getState().recentClusterId).toBe('clu1');
  });
});
