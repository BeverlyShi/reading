/**
 * feed/formatTime.ts — 订阅页的时间说法：动态行尾的「今天 / 昨天说钟点，再远只报日历日期」，
 * 与管理订阅「最近更新」列的相对时间（N 分钟前 / N 小时前 / N 天前 / N 个月前）。
 */

const pad = (n: number) => String(n).padStart(2, '0');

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
  if (isSameDay(d, new Date(now))) return `今天 ${hm}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(d, yesterday)) return `昨天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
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
  if (diff < MINUTE) return '刚刚';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} 分钟前`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} 小时前`;
  if (diff < STALE_AFTER_MS) return `${Math.floor(diff / DAY)} 天前`;
  return `${Math.floor(diff / STALE_AFTER_MS)} 个月前`;
}

/** 「最近一条发布于 10月3日」的日期部分（不在今年的带年份）。 */
export function formatMonthDay(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : `${d.getFullYear()}年`;
  return `${year}${d.getMonth() + 1}月${d.getDate()}日`;
}
