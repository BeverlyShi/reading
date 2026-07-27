import { describe, expect, it } from 'vitest';
import type { CanvasCluster, CanvasNode } from '@/services/canvasService';
import { resolveConnectionEndpoint } from '../hooks/useConnectLogic';
import { resolveVisibleRelationEndpoint } from '../hooks/useCanvasEdges';

describe('画布连线端点映射', () => {
  it('把子簇的 React Flow 展示 ID 还原为数据库簇 ID', () => {
    const clusterById = new Map([['child', {} as CanvasCluster]]);
    const nodeById = new Map<string, CanvasNode>();

    expect(resolveConnectionEndpoint('clu:child', clusterById, nodeById)).toEqual({
      id: 'child',
      kind: 'cluster',
      node: undefined,
    });
  });

  it('把数据库簇端点映射回可见的子簇胶囊', () => {
    const clusterEndpointById = new Map([['child', 'clu:child']]);
    const visibleNodeIds = new Set(['visible-node']);

    expect(resolveVisibleRelationEndpoint('cluster', 'child', clusterEndpointById, visibleNodeIds))
      .toBe('clu:child');
    expect(resolveVisibleRelationEndpoint('node', 'visible-node', clusterEndpointById, visibleNodeIds))
      .toBe('visible-node');
    expect(resolveVisibleRelationEndpoint('node', 'hidden-node', clusterEndpointById, visibleNodeIds))
      .toBeNull();
  });
});
