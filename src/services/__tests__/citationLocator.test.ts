/**
 * citationLocator.test.ts — BEV-155 方案 2：引用片段定位（纯函数 locateQuote）
 */
import { describe, it, expect } from 'vitest';
import { locateQuote, type ChunkSentence } from '@/services/citationLocator';

const S = (text: string, i: number): ChunkSentence => ({
  text,
  cfiRange: `epubcfi(/6/4!/4/2/${i}:0,/${i}:end)`,
  seqInChunk: i,
});

const sentences: ChunkSentence[] = [
  S('Set a specific goal and outcome you desire for your 8-week journey.', 0),
  S('Set a regular time to sleep at night and wake up each morning.', 1),
  S('This week, you are avoiding high glycemic foods within 1 hour of caffeine.', 2),
];

describe('locateQuote', () => {
  it('精确片段 → 命中所在句', () => {
    const loc = locateQuote('regular time to sleep at night', sentences);
    expect(loc).toEqual({ startIdx: 1, endIdx: 1 });
  });

  it('大小写/空白不敏感', () => {
    const loc = locateQuote('  AVOIDING   high glycemic FOODS ', sentences);
    expect(loc).toEqual({ startIdx: 2, endIdx: 2 });
  });

  it('跨句片段 → 覆盖区间', () => {
    const loc = locateQuote('8-week journey. Set a regular time to sleep', sentences);
    expect(loc).toEqual({ startIdx: 0, endIdx: 1 });
  });

  it('近似（非逐字）→ 模糊兜底命中最相近句', () => {
    const loc = locateQuote('set a specific goal and outcome you want', sentences);
    expect(loc).toEqual({ startIdx: 0, endIdx: 0 });
  });

  it('完全不相关 → null', () => {
    expect(locateQuote('quantum chromodynamics lagrangian', sentences)).toBeNull();
  });

  it('空 quote / 空句子 → null', () => {
    expect(locateQuote('', sentences)).toBeNull();
    expect(locateQuote('anything', [])).toBeNull();
  });
});
