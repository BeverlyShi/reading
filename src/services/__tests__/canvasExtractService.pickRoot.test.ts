/**
 * canvasExtractService.pickRoot.test.ts — 选新簇根节点（S5 / BEV-132）
 *
 * pickClusterRoot 决定 S5 追问边的连接目标（决策 B：连漏斗顶端的源头节点）。纯函数，无 mock。
 *   - 单源头：取无入边的那个
 *   - 多源头：优先 concept
 *   - 含环 / 全有入边：退回首个节点
 *   - 空图：null
 */

import { describe, it, expect } from 'vitest';
import { pickClusterRoot, type ExtractedGraph, type ExtractedNode } from '../canvasExtractService';
import type { NodeRole } from '../canvasService';

const node = (id: string, role: NodeRole = 'point'): ExtractedNode => ({
  id, label: id, detail: { role, summary: '', sections: [] },
});
const edge = (from: string, to: string) => ({
  id: `${from}->${to}`, sourceNodeId: from, targetNodeId: to,
  relationshipType: 'caused_by' as const, relationshipLabel: '导致',
});

describe('pickClusterRoot', () => {
  it('单一源头：取无入边的源头节点', () => {
    const g: ExtractedGraph = { nodes: [node('a'), node('b'), node('c')], edges: [edge('a', 'b'), edge('b', 'c')] };
    expect(pickClusterRoot(g)?.id).toBe('a');
  });

  it('多个源头：优先 concept', () => {
    const g: ExtractedGraph = {
      nodes: [node('p1'), node('c1', 'concept'), node('leaf')],
      edges: [edge('p1', 'leaf'), edge('c1', 'leaf')], // p1、c1 都无入边
    };
    expect(pickClusterRoot(g)?.id).toBe('c1');
  });

  it('多个源头无 concept：取首个无入边节点', () => {
    const g: ExtractedGraph = {
      nodes: [node('p1'), node('p2'), node('leaf')],
      edges: [edge('p1', 'leaf'), edge('p2', 'leaf')],
    };
    expect(pickClusterRoot(g)?.id).toBe('p1');
  });

  it('全有入边（含环）：退回首个节点', () => {
    const g: ExtractedGraph = { nodes: [node('a'), node('b')], edges: [edge('a', 'b'), edge('b', 'a')] };
    expect(pickClusterRoot(g)?.id).toBe('a');
  });

  it('单节点无边：即根', () => {
    expect(pickClusterRoot({ nodes: [node('only')], edges: [] })?.id).toBe('only');
  });

  it('空图：null', () => {
    expect(pickClusterRoot({ nodes: [], edges: [] })).toBeNull();
  });
});
