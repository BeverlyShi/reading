/**
 * feed/formatTime.ts — 订阅表格「更新时间」列的时间说法：今天 / 昨天说钟点，再远只报日历日期。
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
