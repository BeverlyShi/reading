/**
 * BEV-336 拖动体系纯逻辑单测
 *
 * 测试对象：
 * 1. sort_key 中点插值与 rekey
 * 2. 防循环判定
 * 3. 三区（become-child / insert-before / insert-after）命中计算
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
