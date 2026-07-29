/**
 * currentDate.test.ts — 当前日期行注入（BEV-368）：固定 Date 输出格式与星期正确性
 */
import { describe, it, expect } from 'vitest';
import { formatCurrentDateLine } from '../currentDate';

describe('formatCurrentDateLine', () => {
  it('2026-07-29 是周三', () => {
    expect(formatCurrentDateLine(new Date(2026, 6, 29))).toBe('2026-07-29（周三）');
  });

  it('2026-08-02 是周日', () => {
    expect(formatCurrentDateLine(new Date(2026, 7, 2))).toBe('2026-08-02（周日）');
  });

  it('月/日个位数补零', () => {
    expect(formatCurrentDateLine(new Date(2026, 0, 5))).toBe('2026-01-05（周一）');
  });
});
