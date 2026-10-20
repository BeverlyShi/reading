// @vitest-environment node
/**
 * 收件箱 · 列表时间的说法
 *
 * 覆盖：今天 HH:mm / 昨天 HH:mm / 再远只报 M月D日；英文界面下三个函数的说法（Today / 5 min ago / Oct 3）。
 */
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import i18n from '../../src/i18n';
import { formatAgo, formatListTime, formatMonthDay, STALE_AFTER_MS } from '../../src/services/feed/formatTime';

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

describe('英文界面', () => {
  beforeEach(async () => { await i18n.changeLanguage('en'); });
  afterEach(async () => { await i18n.changeLanguage('zh'); });

  it('formatListTime：Today / Yesterday 报钟点，再远报 Oct 3', () => {
    expect(formatListTime(new Date(2026, 8, 10, 14, 5).getTime(), NOW)).toBe('Today 14:05');
    expect(formatListTime(new Date(2026, 8, 9, 14, 5).getTime(), NOW)).toBe('Yesterday 14:05');
    expect(formatListTime(new Date(2026, 8, 3, 8, 0).getTime(), NOW)).toBe('Sep 3');
  });

  it('formatAgo：just now / min / hr / day 单复数 / month 单复数', () => {
    expect(formatAgo(NOW - 20_000, NOW)).toBe('just now');
    expect(formatAgo(NOW - 5 * 60_000, NOW)).toBe('5 min ago');
    expect(formatAgo(NOW - 3 * 3_600_000, NOW)).toBe('3 hr ago');
    expect(formatAgo(NOW - 86_400_000, NOW)).toBe('1 day ago');
    expect(formatAgo(NOW - 2 * 86_400_000, NOW)).toBe('2 days ago');
    expect(formatAgo(NOW - STALE_AFTER_MS, NOW)).toBe('1 month ago');
    expect(formatAgo(NOW - 95 * 86_400_000, NOW)).toBe('3 months ago');
  });

  it('formatMonthDay：今年 Oct 3，跨年带年份', () => {
    expect(formatMonthDay(new Date(2026, 9, 3).getTime(), NOW)).toBe('Oct 3');
    expect(formatMonthDay(new Date(2025, 9, 3).getTime(), NOW)).toBe('Oct 3, 2025');
  });
});
