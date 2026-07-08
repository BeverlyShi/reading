/**
 * citationLocator.test.ts — BEV-155 方案 2：引用片段定位 + BEV-304 逐字校验（纯函数）
 */
import { describe, it, expect } from 'vitest';
import { locateQuote, verifyQuote, type ChunkSentence } from '@/services/citationLocator';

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

describe('verifyQuote (BEV-304 逐字校验)', () => {
  const chunkText = `Set a specific goal and outcome you desire for your 8-week journey.
Set a regular time to sleep at night and wake up each morning.
This week, you are avoiding high glycemic foods within 1 hour of caffeine.`;

  it('精确片段 → 验证通过', () => {
    expect(verifyQuote('regular time to sleep at night', chunkText)).toBe(true);
  });

  it('大小写/空白差异 → 规范化后仍验证通过', () => {
    expect(verifyQuote('  REGULAR TIME TO SLEEP  ', chunkText)).toBe(true);
  });

  it('中英文引号统一 → 验证通过', () => {
    // 模拟引文中包含了不同的引号样式
    const textWithQuote = `You said "hello world" about coffee.`;
    expect(verifyQuote('"hello world"', textWithQuote)).toBe(true);
    expect(verifyQuote('"hello world"', textWithQuote)).toBe(true); // 中文引号
    expect(verifyQuote("'hello world'", textWithQuote)).toBe(true); // 单引号
  });

  it('编造的片段 → 验证失败', () => {
    expect(verifyQuote('quantum chromodynamics lagrangian', chunkText)).toBe(false);
  });

  it('改写的片段 → 验证失败', () => {
    // 原文是 "regular time to sleep at night and wake up each morning"
    // 改写成 "regular time to sleep and wake up"（改了内容）
    expect(verifyQuote('regular time to sleep and wake up', chunkText)).toBe(false);
  });

  it('空 quote / 空 chunkText → 验证失败', () => {
    expect(verifyQuote('', chunkText)).toBe(false);
    expect(verifyQuote('anything', '')).toBe(false);
  });

  it('子串但有额外空白 → 规范化后验证通过', () => {
    expect(verifyQuote('avoiding  high   glycemic foods', chunkText)).toBe(true);
  });
});
