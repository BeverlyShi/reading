/**
 * feed/formatTime.ts — 订阅页的时间说法：动态行尾的「今天 / 昨天说钟点，再远只报日历日期」，
 * 与管理订阅「最近更新」列的相对时间（N 分钟前 / N 小时前 / N 天前 / N 个月前）。
 * 跟随当前界面语言（文案见 i18n/locales/<语言>/time.json，日历日期走 Intl）；切语言时整棵界面重挂，调用方不用订阅。
 */

import i18n, { currentUiLanguage } from '@/i18n';

const pad = (n: number) => String(n).padStart(2, '0');

/** 月日（zh「10月3日」/ en「Oct 3」），withYear 时带年份（zh「2025年10月3日」/ en「Oct 3, 2025」） */
function monthDay(d: Date, withYear: boolean): string {
  const locale = currentUiLanguage() === 'en' ? 'en' : 'zh-CN';
  return new Intl.DateTimeFormat(locale, {
    year: withYear ? 'numeric' : undefined,
    month: locale === 'en' ? 'short' : 'long',
    day: 'numeric',
  }).format(d);
}

/** 昨天 = 今天往前推一天的那个日历日，跨月跨年都由 Date 自己算。 */
function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

/**
 * 条目列表行尾的时间：今天 HH:mm / 昨天 HH:mm / 再远只报 M月D日。
 * 未来的时间（feed 把发布时间写到了明天）不单独说法，照日历日报。
 */
export function formatListTime(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (isSameDay(d, new Date(now))) return i18n.t('time:today', { time: hm });
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(d, yesterday)) return i18n.t('time:yesterday', { time: hm });
  return monthDay(d, false);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 最近更新这么久以前算「很久没更新」，表格里灰掉。 */
export const STALE_AFTER_MS = 30 * DAY;

/**
 * 管理订阅「最近更新」列：不到一分钟「刚刚」，再往上 N 分钟前 / N 小时前 / N 天前（30 天内）/ N 个月前（按 30 天一个月）。
 * 未来的时间（feed 把发布时间写到了前头）按「刚刚」说。
 */
export function formatAgo(ts: number, now: number = Date.now()): string {
  const diff = now - ts;
  if (diff < MINUTE) return i18n.t('time:justNow');
  if (diff < HOUR) return i18n.t('time:minutesAgo', { count: Math.floor(diff / MINUTE) });
  if (diff < DAY) return i18n.t('time:hoursAgo', { count: Math.floor(diff / HOUR) });
  if (diff < STALE_AFTER_MS) return i18n.t('time:daysAgo', { count: Math.floor(diff / DAY) });
  return i18n.t('time:monthsAgo', { count: Math.floor(diff / STALE_AFTER_MS) });
}

/** 时间线左列的钟点 HH:mm（哪一天由日期头说） */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 时间线日期头的三段：大号日数字、主标题、灰字副标题 */
export interface DayHeading {
  /** 几号（「29」） */
  day: string;
  /** 今天 / 昨天说相对日；更早的说月份（zh「11月」/ en「Nov」，不在今年的带年份） */
  title: string;
  /** 今天 / 昨天补「月份 · 星期」；更早的只补星期 */
  sub: string;
  /** 读屏用的完整日期（zh「11月29日」） */
  full: string;
}

/** ts 所在那一天的日期头说法；now 决定今天 / 昨天 / 是否跨年 */
export function formatDayHeading(ts: number, now: number = Date.now()): DayHeading {
  const d = new Date(ts);
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const en = currentUiLanguage() === 'en';
  const locale = en ? 'en' : 'zh-CN';
  const withYear = d.getFullYear() !== today.getFullYear();
  // zh 的月份写法 Intl 要分情况给：单月 numeric 出「11月」（long 会出「十一月」），带年份 long 出「2025年11月」（numeric 会出「2025/11」）
  const zhMonth = withYear ? 'long' : 'numeric';
  const month = new Intl.DateTimeFormat(locale, {
    year: withYear ? 'numeric' : undefined,
    month: en ? 'short' : zhMonth,
  }).format(d);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(d);
  const relative = isSameDay(d, today) ? i18n.t('time:todayLabel') : isSameDay(d, yesterday) ? i18n.t('time:yesterdayLabel') : null;
  return {
    day: String(d.getDate()),
    title: relative ?? month,
    sub: relative ? `${month} · ${weekday}` : weekday,
    full: monthDay(d, withYear),
  };
}

/** 「最近一条发布于 10月3日」的日期部分（不在今年的带年份）。 */
export function formatMonthDay(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  return monthDay(d, d.getFullYear() !== new Date(now).getFullYear());
}
