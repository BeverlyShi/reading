/**
 * 收件箱 · 最近拉取时间的说法
 *
 * 覆盖：刚刚 / N 分钟前 / 今天 HH:mm / 昨天 HH:mm / 同年 M 月 D 日 / 跨年带年份 / 没拉过。
 */
import { describe, it, expect } from 'vitest';
import { formatFetchedAt, formatListTime } from '../../src/services/feed/formatTime';

const NOW = new Date(2026, 8, 10, 15, 30).getTime(); // 2026-09-10 15:30 本地时区
const MINUTE = 60 * 1000;

describe('formatFetchedAt', () => {
  it('没拉过就直说', () => {
    expect(formatFetchedAt(null, NOW)).toBe('尚未拉取');
  });

  it('不满一分钟算刚刚，机器时钟跳到未来也算', () => {
    expect(formatFetchedAt(NOW, NOW)).toBe('刚刚');
    expect(formatFetchedAt(NOW - 59 * 1000, NOW)).toBe('刚刚');
    expect(formatFetchedAt(NOW + 5 * MINUTE, NOW)).toBe('刚刚');
  });

  it('一小时内报分钟', () => {
    expect(formatFetchedAt(NOW - MINUTE, NOW)).toBe('1 分钟前');
    expect(formatFetchedAt(NOW - 59 * MINUTE, NOW)).toBe('59 分钟前');
  });

  it('同一天报钟点', () => {
    expect(formatFetchedAt(new Date(2026, 8, 10, 9, 5).getTime(), NOW)).toBe('今天 09:05');
    expect(formatFetchedAt(new Date(2026, 8, 10, 0, 0).getTime(), NOW)).toBe('今天 00:00');
  });

  it('前一个日历日是昨天，哪怕只差两小时', () => {
    expect(formatFetchedAt(new Date(2026, 8, 9, 23, 40).getTime(), NOW)).toBe('昨天 23:40');
    const earlyMorning = new Date(2026, 8, 10, 1, 0).getTime();
    expect(formatFetchedAt(new Date(2026, 8, 9, 23, 0).getTime(), earlyMorning)).toBe('昨天 23:00');
  });

  it('再往前同年只报月日', () => {
    expect(formatFetchedAt(new Date(2026, 8, 8, 12, 0).getTime(), NOW)).toBe('9 月 8 日');
    expect(formatFetchedAt(new Date(2026, 0, 1, 12, 0).getTime(), NOW)).toBe('1 月 1 日');
  });

  it('跨年补上年份', () => {
    expect(formatFetchedAt(new Date(2025, 11, 31, 23, 0).getTime(), NOW)).toBe('2025 年 12 月 31 日');
  });
});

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
