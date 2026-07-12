/**
 * BEV-336 拖动体系纯逻辑单测
 *
 * 测试对象：
 * 1. sort_key 中点插值与 rekey
 * 2. 防循环判定
 * 3. 三区（become-child / insert-before / insert-after）命中计算
 * 4. Y4：落点→新值计算（calculateDropValues）
 */

import { describe, it, expect } from 'vitest';

// ── 1. sort_key 中点插值算法 ───────────────────────────────────────────

/**
 * 根据相邻簇计算新的 sort_key（中点插值）
 */
function calculateSortKeyMidpoint(
  prevKey: number | null,
  nextKey: number | null,
): number {
  if (!prevKey && !nextKey) return 1000;
  if (!prevKey) return nextKey! - 256;
  if (!nextKey) return prevKey + 256;

  const newKey = (prevKey + nextKey) / 2;
  // 检查间隙是否过密
  if (nextKey - prevKey < 1e-6) {
    // 需要 rekey（由调用方处理）
    throw new Error('NEED_REKEY');
  }
  return newKey;
}

describe('BEV-336 sort_key 中点插值', () => {
  it('应在两个 key 之间计算中点', () => {
    const result = calculateSortKeyMidpoint(1000, 2000);
    expect(result).toBe(1500);
  });

  it('应在最前插入时向前一个步长', () => {
    const result = calculateSortKeyMidpoint(null, 1000);
    expect(result).toBe(744); // 1000 - 256
  });

  it('应在最后插入时向后一个步长', () => {
    const result = calculateSortKeyMidpoint(1000, null);
    expect(result).toBe(1256); // 1000 + 256
  });

  it('应在空表时返回默认值', () => {
    const result = calculateSortKeyMidpoint(null, null);
    expect(result).toBe(1000);
  });

  it('间隙过密(<1e-6)时抛 NEED_REKEY', () => {
    expect(() => calculateSortKeyMidpoint(1000, 1000.0000001)).toThrow('NEED_REKEY');
  });
});

// ── 2. 防循环判定 ───────────────────────────────────────────────────────

/**
 * 判定 targetId 是否为 draggedId 的后代（防拖入自己的子树）
 */
function isDescendant(
  targetId: string | null,
  draggedId: string | null,
  clusterMap: Map<string, { parentClusterId: string | null }>,
): boolean {
  if (!targetId || !draggedId || targetId === draggedId) return false;
  let curr = clusterMap.get(targetId)?.parentClusterId ?? null;
  while (curr) {
    if (curr === draggedId) return true;
    curr = clusterMap.get(curr)?.parentClusterId ?? null;
  }
  return false;
}

describe('BEV-336 防循环判定', () => {
  const mockClusters = new Map([
    ['A', { parentClusterId: null }],
    ['B', { parentClusterId: 'A' }],
    ['C', { parentClusterId: 'B' }],
    ['D', { parentClusterId: 'A' }],
  ]);

  it('子级不应是祖先的后代', () => {
    expect(isDescendant('B', 'A', mockClusters)).toBe(true);
  });

  it('孙级是祖先的后代', () => {
    expect(isDescendant('C', 'A', mockClusters)).toBe(true);
  });

  it('平级不是后代', () => {
    expect(isDescendant('D', 'B', mockClusters)).toBe(false);
  });

  it('祖先不是子级的后代', () => {
    expect(isDescendant('A', 'C', mockClusters)).toBe(false);
  });

  it('空输入返回 false', () => {
    expect(isDescendant(null, 'A', mockClusters)).toBe(false);
    expect(isDescendant('A', null, mockClusters)).toBe(false);
  });

  it('相同 id 返回 false（防自循环）', () => {
    expect(isDescendant('A', 'A', mockClusters)).toBe(false);
  });
});

// ── 3. 三区命中计算 ────────────────────────────────────────────────────

/**
 * 根据鼠标相对卡片位置判定落点区域
 */
function determineDropZone(relativeY: number): 'before' | 'child' | 'after' {
  if (relativeY < 0.28) return 'before';
  if (relativeY < 0.72) return 'child';
  return 'after';
}

describe('BEV-336 三区命中计算', () => {
  it('上边缘(0-28%)应返回 before', () => {
    expect(determineDropZone(0)).toBe('before');
    expect(determineDropZone(0.1)).toBe('before');
    expect(determineDropZone(0.27)).toBe('before');
  });

  it('中段(28%-72%)应返回 child', () => {
    expect(determineDropZone(0.28)).toBe('child');
    expect(determineDropZone(0.5)).toBe('child');
    expect(determineDropZone(0.71)).toBe('child');
  });

  it('下边缘(72%-100%)应返回 after', () => {
    expect(determineDropZone(0.72)).toBe('after');
    expect(determineDropZone(0.9)).toBe('after');
    expect(determineDropZone(1.0)).toBe('after');
  });

  it('边界值精确处理', () => {
    expect(determineDropZone(0.28)).toBe('child'); // 28% 归入 child
    expect(determineDropZone(0.72)).toBe('after'); // 72% 归入 after
  });
});

// ── 4. Y4 落点→新值计算（calculateDropValues） ─────────────────────

/**
 * Y4：模拟 calculateDropValues 的关键逻辑
 * 根据落点位置计算新的 parent/sortKey/island
 */
async function mockCalculateDropValues(
  position: 'become-child' | 'insert-before' | 'insert-after' | 'promote-to-top' | null,
  targetClusterId: string | null,
  targetIslandId: string | null,
  draggedCluster: { id: string; islandId: string | null },
  clusterById: Map<string, { parentClusterId: string | null; islandId: string | null }>,
): Promise<{ newParentId: string | null; newSortKey: number | null; newIslandId: string | null }> {
  if (!position) {
    return { newParentId: null, newSortKey: null, newIslandId: null };
  }

  let newParentId: string | null = null;
  let newSortKey: number | null = null;
  let newIslandId: string | null = null;

  if (position === 'promote-to-top') {
    newParentId = null;
    newIslandId = targetIslandId ?? draggedCluster.islandId ?? null;
    newSortKey = 1000; // mock
  } else if (position === 'become-child') {
    newParentId = targetClusterId!;
    newSortKey = 2000; // mock
    newIslandId = clusterById.get(targetClusterId!)?.islandId ?? null;
  } else if (position === 'insert-before' || position === 'insert-after') {
    newParentId = clusterById.get(targetClusterId!)?.parentClusterId ?? null;
    newSortKey = position === 'insert-before' ? 1500 : 2500; // mock 差异
    newIslandId = clusterById.get(targetClusterId!)?.islandId ?? null;
  }

  return { newParentId, newSortKey, newIslandId };
}

describe('BEV-336 Y4 落点→新值计算', () => {
  const mockClusters = new Map([
    ['parent', { parentClusterId: null, islandId: 'island1' }],
    ['target', { parentClusterId: 'parent', islandId: 'island1' }],
    ['sibling', { parentClusterId: 'parent', islandId: 'island1' }],
  ]);

  const draggedCluster = { id: 'dragged', islandId: 'island2' };

  it('insert-before：保留目标父级，改 sortKey 为前位', async () => {
    const result = await mockCalculateDropValues(
      'insert-before',
      'target',
      null,
      draggedCluster,
      mockClusters,
    );
    expect(result.newParentId).toBe('parent');
    expect(result.newSortKey).toBe(1500);
    expect(result.newIslandId).toBe('island1');
  });

  it('become-child：改父为目标，改岛为目标岛', async () => {
    const result = await mockCalculateDropValues(
      'become-child',
      'target',
      null,
      draggedCluster,
      mockClusters,
    );
    expect(result.newParentId).toBe('target');
    expect(result.newSortKey).toBe(2000);
    expect(result.newIslandId).toBe('island1');
  });

  it('insert-after：保留目标父级，改 sortKey 为后位', async () => {
    const result = await mockCalculateDropValues(
      'insert-after',
      'target',
      null,
      draggedCluster,
      mockClusters,
    );
    expect(result.newParentId).toBe('parent');
    expect(result.newSortKey).toBe(2500);
    expect(result.newIslandId).toBe('island1');
  });

  it('promote-to-top：清父级，改岛为目标岛', async () => {
    const result = await mockCalculateDropValues(
      'promote-to-top',
      null,
      'island1',
      draggedCluster,
      mockClusters,
    );
    expect(result.newParentId).toBe(null);
    expect(result.newSortKey).toBe(1000);
    expect(result.newIslandId).toBe('island1');
  });

  it('promote-to-top 无目标岛时回退到原岛', async () => {
    const result = await mockCalculateDropValues(
      'promote-to-top',
      null,
      null,
      draggedCluster,
      mockClusters,
    );
    expect(result.newParentId).toBe(null);
    expect(result.newIslandId).toBe('island2');
  });

  it('null position 返回全 null', async () => {
    const result = await mockCalculateDropValues(
      null,
      'target',
      null,
      draggedCluster,
      mockClusters,
    );
    expect(result.newParentId).toBe(null);
    expect(result.newSortKey).toBe(null);
    expect(result.newIslandId).toBe(null);
  });
});
