// @vitest-environment node
/**
 * transcriptionService.cleanup.test.ts — BEV-209 ④ 分批清洗装配回归。
 * assembleCleanup 把「逐批清洗结果」拼成全库回写列表：段号跨批累加保持全局单调，
 * 坏批回退原文不连累全篇——保证长转写清洗真正落地、且红线①下降级安全。
 */
import { describe, it, expect } from 'vitest';
import { assembleCleanup, type NormalizedBatch } from '../transcriptionService';

describe('assembleCleanup · 分批清洗装配', () => {
  it('单批两段：段内归一、cleanText 保留', () => {
    const out = assembleCleanup([
      { idxs: [0, 1, 2], cleanText: { 0: 'A。', 1: 'B。', 2: 'C。' }, groups: [[0, 1], [2]] },
    ]);
    expect(out).toEqual([
      { idx: 0, cleanText: 'A。', paragraph: 0 },
      { idx: 1, cleanText: 'B。', paragraph: 0 },
      { idx: 2, cleanText: 'C。', paragraph: 1 },
    ]);
  });

  it('跨批段号累加、不重号', () => {
    const batches: NormalizedBatch[] = [
      { idxs: [0, 1], cleanText: { 0: 'a', 1: 'b' }, groups: [[0, 1]] }, // 1 段 → base 1
      { idxs: [2, 3], cleanText: { 2: 'c', 3: 'd' }, groups: [[2], [3]] }, // 2 段 → 1,2
    ];
    expect(assembleCleanup(batches).map(u => u.paragraph)).toEqual([0, 0, 1, 2]);
  });

  it('坏批回退（整批一段）不连累后续批', () => {
    const batches: NormalizedBatch[] = [
      { idxs: [0, 1], cleanText: { 0: 'A', 1: 'B' }, groups: [[0, 1]] }, // base 1
      { idxs: [2, 3], cleanText: { 2: 'c原', 3: 'd原' }, groups: [[2, 3]] }, // 回退：整批一段 → para1
    ];
    expect(assembleCleanup(batches).map(u => u.paragraph)).toEqual([0, 0, 1, 1]);
  });

  it('漏在分组外的句子 → 归本批第一段', () => {
    const out = assembleCleanup([
      { idxs: [0, 1, 2], cleanText: { 0: 'a', 1: 'b', 2: 'c' }, groups: [[0], [2]] },
    ]);
    expect(out.map(u => u.paragraph)).toEqual([0, 0, 1]); // idx1 未被分组 → 段 0
  });

  it('空分组批也至少占一个段号，避免与下一批重号', () => {
    const batches: NormalizedBatch[] = [
      { idxs: [0], cleanText: { 0: 'a' }, groups: [] }, // 无分组 → 段 0，但占一号
      { idxs: [1], cleanText: { 1: 'b' }, groups: [[1]] }, // 段 1
    ];
    expect(assembleCleanup(batches).map(u => u.paragraph)).toEqual([0, 1]);
  });

  it('空输入 → 空列表', () => {
    expect(assembleCleanup([])).toEqual([]);
  });
});
