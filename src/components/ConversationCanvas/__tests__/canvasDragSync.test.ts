/**
 * canvasDragSync.test.ts — 拖岛位移扇出给成员节点（纯逻辑单测）
 */
import { describe, it, expect } from 'vitest';
import type { Node, NodeChange, NodePositionChange } from '@xyflow/react';
import { expandIslandDragChanges } from '../canvasDragSync';

function islandNode(id: string, x: number, y: number): Node {
  return { id: `island:${id}`, type: 'islandRegion', position: { x, y }, data: { islandId: id } };
}
function member(id: string, islandId: string, x: number, y: number): Node {
  return { id, type: 'canvasNode', position: { x, y }, data: { islandId } };
}

describe('expandIslandDragChanges', () => {
  const nodes: Node[] = [
    islandNode('i1', 0, 0),
    member('m1', 'i1', 10, 10),
    member('m2', 'i1', 20, 20),
    islandNode('i2', 100, 100),
    member('m3', 'i2', 110, 110),
    { id: 'free1', type: 'canvasNode', position: { x: 5, y: 5 }, data: {} },
  ];

  it('同岛成员各追加同位移的 change，dragging 标志透传', () => {
    const changes: NodeChange[] = [
      { id: 'island:i1', type: 'position', position: { x: 15, y: 25 }, dragging: true },
    ];
    const out = expandIslandDragChanges(changes, nodes) as NodePositionChange[];
    expect(out).toHaveLength(3); // 原变更 + m1 + m2
    const m1 = out.find(c => c.id === 'm1') as NodePositionChange;
    const m2 = out.find(c => c.id === 'm2') as NodePositionChange;
    expect(m1.position).toEqual({ x: 25, y: 35 }); // dx=15 dy=25
    expect(m2.position).toEqual({ x: 35, y: 45 });
    expect(m1.dragging).toBe(true);
    expect(m2.dragging).toBe(true);
    expect(m1.type).toBe('position');
  });

  it('其他岛成员、岛节点本体不受影响', () => {
    const changes: NodeChange[] = [
      { id: 'island:i1', type: 'position', position: { x: 15, y: 25 }, dragging: true },
    ];
    const out = expandIslandDragChanges(changes, nodes) as NodePositionChange[];
    expect(out.find(c => c.id === 'm3')).toBeUndefined();
    expect(out.find(c => c.id === 'island:i2')).toBeUndefined();
    // 岛节点本体只出现一次（原始那条），不重复追加
    expect(out.filter(c => c.id === 'island:i1')).toHaveLength(1);
  });

  it('非岛节点的 position change 原样透传、不扇出', () => {
    const changes: NodeChange[] = [
      { id: 'free1', type: 'position', position: { x: 6, y: 6 }, dragging: true },
    ];
    const out = expandIslandDragChanges(changes, nodes) as NodePositionChange[];
    expect(out).toEqual(changes);
  });

  it('changes 里岛节点在 nodes 中不存在 → 不炸、原样透传', () => {
    const changes: NodeChange[] = [
      { id: 'island:ghost', type: 'position', position: { x: 1, y: 1 }, dragging: false },
    ];
    const out = expandIslandDragChanges(changes, nodes) as NodePositionChange[];
    expect(out).toEqual(changes);
  });

  it('dragging:false（松手帧）同样扇出', () => {
    const changes: NodeChange[] = [
      { id: 'island:i1', type: 'position', position: { x: 15, y: 25 }, dragging: false },
    ];
    const out = expandIslandDragChanges(changes, nodes) as NodePositionChange[];
    const m1 = out.find(c => c.id === 'm1') as NodePositionChange;
    expect(m1).toBeDefined();
    expect(m1.dragging).toBe(false);
    expect(m1.position).toEqual({ x: 25, y: 35 });
  });

  it('零位移不追加', () => {
    const changes: NodeChange[] = [
      { id: 'island:i1', type: 'position', position: { x: 0, y: 0 }, dragging: true },
    ];
    const out = expandIslandDragChanges(changes, nodes) as NodePositionChange[];
    expect(out).toEqual(changes);
  });
});
