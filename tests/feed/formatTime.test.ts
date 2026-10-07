/**
 * 收件箱 · 列表时间的说法
 *
 * 覆盖：今天 HH:mm / 昨天 HH:mm / 再远只报 M月D日。
 */
import { describe, it, expect } from 'vitest';
import { formatListTime } from '../../src/services/feed/formatTime';

const NOW = new Date(2026, 8, 10, 15, 30).getTime(); // 2026-09-10 15:30 本地时区

describe('formatListTime', () => {
  it('今天与昨天报钟点，跨零点按日历日算', () => {
    expect(formatListTime(new Date(2026, 8, 10, 9, 5).getTime(), NOW)).toBe('今天 09:05');
    expect(formatListTime(new Date(2026, 8, 10, 0, 0).getTime(), NOW)).toBe('今天 00:00');
    expect(formatListTime(new Date(2026, 8, 9, 23, 59).getTime(), NOW)).toBe('昨天 23:59');
    expect(formatListTime(new Date(2026, 8, 9, 0, 0).getTime(), NOW)).toBe('昨天 00:00');
  });

  it('更早只报月日，不补零也不带年份', () => {
    expect(formatListTime(new Date(2026, 8, 8, 23, 59).getTime(), NOW)).toBe('9月8日');
    expect(formatListTime(new Date(2025, 0, 3, 8, 0).getTime(), NOW)).toBe('1月3日');
  });

  it('昨天跨月跨年也认得', () => {
    const newYear = new Date(2026, 0, 1, 8, 0).getTime();
    expect(formatListTime(new Date(2025, 11, 31, 22, 10).getTime(), newYear)).toBe('昨天 22:10');
  });
});
