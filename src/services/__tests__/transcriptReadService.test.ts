/**
 * transcriptReadService.test.ts — BEV-217 时间块分组回归。
 * groupIntoBlocks 决定阅读面板「按时间块呈现 + 点段跳播」的最小单位。
 */
import { describe, it, expect } from 'vitest';
import { groupIntoBlocks, formatTimecode } from '../transcriptReadService';

const seg = (idx: number, startMs: number, endMs: number, text: string, paragraph: number | null = null, cleanText: string | null = null) =>
  ({ idx, startMs, endMs, text, paragraph, cleanText });

describe('groupIntoBlocks · 时间块分组', () => {
  it('按 paragraph 归并：同段相邻句合一块，startMs=首句、endMs=末句、text 拼接', () => {
    const blocks = groupIntoBlocks([
      seg(0, 0, 1000, '大家好', 0),
      seg(1, 1000, 2500, '今天讲学习', 0),
      seg(2, 2500, 4000, '第一点', 1),
    ]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ startMs: 0, endMs: 2500, text: '大家好今天讲学习', segIdxStart: 0 });
    expect(blocks[1]).toMatchObject({ startMs: 2500, endMs: 4000, text: '第一点', segIdxStart: 2 });
  });

  it('优先用 clean_text（清洗后带标点）', () => {
    const blocks = groupIntoBlocks([
      seg(0, 0, 1000, '大家好', 0, '大家好，'),
      seg(1, 1000, 2000, '开始吧', 0, '开始吧。'),
    ]);
    expect(blocks[0].text).toBe('大家好，开始吧。');
  });

  it('paragraph 全为 null（未清洗）→ 每句各自成块', () => {
    const blocks = groupIntoBlocks([
      seg(0, 0, 1000, 'A'),
      seg(1, 1000, 2000, 'B'),
      seg(2, 2000, 3000, 'C'),
    ]);
    expect(blocks).toHaveLength(3);
    expect(blocks.map(b => b.text)).toEqual(['A', 'B', 'C']);
  });

  it('混合：有段号的归并、无段号的独立', () => {
    const blocks = groupIntoBlocks([
      seg(0, 0, 1000, 'A', 0),
      seg(1, 1000, 2000, 'B', 0),
      seg(2, 2000, 3000, 'C', null),
    ]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe('AB');
    expect(blocks[1].text).toBe('C');
  });

  it('空数组 → 空块', () => {
    expect(groupIntoBlocks([])).toEqual([]);
  });
});

describe('formatTimecode', () => {
  it('毫秒 → mm:ss', () => {
    expect(formatTimecode(0)).toBe('00:00');
    expect(formatTimecode(65_000)).toBe('01:05');
    expect(formatTimecode(3_600_000)).toBe('60:00');
  });
});
