// @vitest-environment node
/**
 * transcriptionService.test.ts — BEV-215 清洗红线①（句子边界守恒）回归。
 * 校验 boundariesPreserved：唯有「返回 idx 集合 == 原 idx 集合」才放行清洗，否则回退原始转写。
 */
import { describe, it, expect } from 'vitest';
import { boundariesPreserved } from '../transcriptionService';

describe('boundariesPreserved · 清洗红线①（边界守恒）', () => {
  it('完全一致 → 放行', () => {
    expect(boundariesPreserved([0, 1, 2, 3], [0, 1, 2, 3])).toBe(true);
    expect(boundariesPreserved([0, 1, 2, 3], [3, 1, 0, 2])).toBe(true); // 顺序无关，集合一致即可
  });

  it('少了一句（合并/吞句）→ 拦下', () => {
    expect(boundariesPreserved([0, 1, 2, 3], [0, 1, 2])).toBe(false);
  });

  it('多了一句（拆句/新增）→ 拦下', () => {
    expect(boundariesPreserved([0, 1, 2], [0, 1, 2, 3])).toBe(false);
  });

  it('数量相同但 idx 漂移（改写错位）→ 拦下', () => {
    expect(boundariesPreserved([0, 1, 2, 3], [0, 1, 2, 4])).toBe(false);
  });

  it('返回含重复 idx（长度相同但集合更小）→ 拦下', () => {
    expect(boundariesPreserved([0, 1, 2, 3], [0, 1, 2, 2])).toBe(false);
  });

  it('空集合 → 放行（无句可清洗）', () => {
    expect(boundariesPreserved([], [])).toBe(true);
  });
});
