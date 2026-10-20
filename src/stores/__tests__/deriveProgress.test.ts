// @vitest-environment node
/**
 * deriveProgress.test.ts — BEV-216 转写进度事件 → 卡片视图态映射回归。
 * 保证「解析中」卡显示的是**真实事件**派生的进度/文案（非假动画）。
 */
import { describe, it, expect } from 'vitest';
import { deriveProgress } from '../transcribeProgress';

describe('deriveProgress · 转写进度映射', () => {
  it('extract → 抽音频', () => {
    expect(deriveProgress({ phase: 'extract' })).toEqual({ phase: 'extract', percent: 5, label: '抽取音频中…' });
  });

  it('chunked → 段数', () => {
    expect(deriveProgress({ phase: 'chunked', segments: 8 }).label).toBe('准备转写 8 段');
  });

  it('asr → 百分比 = done/total，文案 N/total', () => {
    const v = deriveProgress({ phase: 'asr', done: 3, total: 8, sentences: 40 });
    expect(v.label).toBe('转写中 3/8 段');
    expect(v.percent).toBe(38); // round(3/8*100)
  });

  it('asr 满段也封顶 99%（done=total 时不提前显示 100，留给 done 阶段）', () => {
    expect(deriveProgress({ phase: 'asr', done: 8, total: 8 }).percent).toBe(99);
  });

  it('asr_sentence → percent=-1（沿用上一进度），文案带句数', () => {
    const v = deriveProgress({ phase: 'asr_sentence', sentences: 12 });
    expect(v.percent).toBe(-1);
    expect(v.label).toBe('转写中…已 12 句');
  });

  it('done → 100%', () => {
    expect(deriveProgress({ phase: 'done', sentences: 50 }).percent).toBe(100);
  });

  it('未知阶段 → 安全兜底', () => {
    expect(deriveProgress({ phase: 'whatever' }).percent).toBe(0);
  });
});
