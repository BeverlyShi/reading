/**
 * islandGrouping.test.ts — 群岛分组纯逻辑回归（BEV-272 · P1）
 *
 * 覆盖与网络/DB 解耦的核心：targetIslandCount（岛数派生）、fallbackGroup（无 key 兜底·词面重叠贪心、
 * 确定性 → 重跑稳定）、parseIslandGrouping（LLM 输出解析·去重/越界丢弃/全覆盖兜底）。
 */

import { describe, it, expect } from 'vitest';
import {
  targetIslandCount, fallbackGroup, parseIslandGrouping, ISLAND_MAX,
} from '../islandGroupingService';
import type { ClusterRepr } from '../canvasClusterDedupService';

const repr = (id: string, title: string, nodeLabels: string[] = []): ClusterRepr => ({ id, title, nodeLabels });
const idSet = (g: { clusterIds: string[] }) => new Set(g.clusterIds);

describe('targetIslandCount', () => {
  it('簇很少（≤2）合一岛', () => {
    expect(targetIslandCount(0)).toBe(0 <= 2 ? 1 : 0); // n<=2 → 1
    expect(targetIslandCount(1)).toBe(1);
    expect(targetIslandCount(2)).toBe(1);
  });
  it('约 n/3，夹在 [2, ISLAND_MAX]', () => {
    expect(targetIslandCount(3)).toBe(2);
    expect(targetIslandCount(6)).toBe(2);
    expect(targetIslandCount(9)).toBe(3);
    expect(targetIslandCount(100)).toBe(ISLAND_MAX);
  });
});

describe('fallbackGroup（确定性词面重叠聚类）', () => {
  it('把语义相近的簇聚到一起、无关的分开', () => {
    const reprs = [
      repr('a', '基础阅读', ['略读', '检视阅读']),
      repr('b', '检视阅读', ['略读']),
      repr('c', '膳食脂肪', ['DHA', 'omega3']),
      repr('d', 'DHA 补充', ['omega3', '膳食脂肪']),
    ];
    const groups = fallbackGroup(reprs);
    expect(groups).toHaveLength(2); // n=4 → target 2
    const sets = groups.map(idSet);
    expect(sets).toContainEqual(new Set(['a', 'b']));
    expect(sets).toContainEqual(new Set(['c', 'd']));
  });

  it('每个簇恰好出现一次（不丢、不重）', () => {
    const reprs = ['a', 'b', 'c', 'd', 'e'].map(x => repr(x, x));
    const groups = fallbackGroup(reprs);
    const all = groups.flatMap(g => g.clusterIds).sort();
    expect(all).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('重跑稳定：同输入 → 同结果', () => {
    const reprs = [
      repr('a', '基础阅读', ['略读']),
      repr('b', '检视阅读', ['略读']),
      repr('c', '睡眠循环', ['褪黑素']),
      repr('d', '深度睡眠', ['褪黑素']),
    ];
    expect(fallbackGroup(reprs)).toEqual(fallbackGroup(reprs));
  });

  it('空输入 → 空', () => {
    expect(fallbackGroup([])).toEqual([]);
  });
});

describe('parseIslandGrouping（LLM 输出解析）', () => {
  const reprs = ['r0', 'r1', 'r2', 'r3'].map(x => repr(x, x));

  it('按编号分组，岛名取用', () => {
    const groups = parseIslandGrouping(
      { islands: [{ name: '阅读', members: [0, 1] }, { name: '健康', members: [2, 3] }] },
      reprs,
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ name: '阅读', clusterIds: ['r0', 'r1'] });
    expect(groups[1]).toMatchObject({ name: '健康', clusterIds: ['r2', 'r3'] });
  });

  it('漏掉的簇各自成岛（全覆盖、绝不丢簇）', () => {
    const groups = parseIslandGrouping({ islands: [{ name: '阅读', members: [0, 1] }] }, reprs);
    const all = groups.flatMap(g => g.clusterIds).sort();
    expect(all).toEqual(['r0', 'r1', 'r2', 'r3']);
  });

  it('越界 / 重复编号被丢弃；空岛跳过', () => {
    const groups = parseIslandGrouping(
      { islands: [{ name: '岛1', members: [0, 0, 99, -1] }, { name: '空岛', members: [] }] },
      reprs,
    );
    // r0 只进一次；99/-1 丢弃；空岛跳过；r1/r2/r3 覆盖兜底成单簇岛
    const first = groups.find(g => g.name === '岛1');
    expect(first?.clusterIds).toEqual(['r0']);
    expect(groups.flatMap(g => g.clusterIds).sort()).toEqual(['r0', 'r1', 'r2', 'r3']);
  });

  it('岛名缺失 → 兜底取代表簇标题', () => {
    const named = parseIslandGrouping({ islands: [{ members: [0, 1] }] }, [
      repr('r0', '基础阅读', ['a', 'b']),
      repr('r1', '检视', []),
      repr('r2', 'x'),
      repr('r3', 'y'),
    ]);
    expect(named[0].name).toBe('基础阅读'); // r0 节点更多 → 代表
  });

  it('空 / 缺字段输入不报错', () => {
    expect(parseIslandGrouping(null, reprs).flatMap(g => g.clusterIds).sort()).toEqual(['r0', 'r1', 'r2', 'r3']);
    expect(parseIslandGrouping({}, reprs)).toHaveLength(4);
  });
});
