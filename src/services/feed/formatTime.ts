/**
 * feed/formatTime.ts — 源列表「最近拉取」那一列的时间说法。
 *
 * 近的说相对（刚刚 / N 分钟前），一天内说钟点（今天 / 昨天 HH:mm），再远就报日历日期——
 * 拉取这件事关心的是「新不新」，隔了半年的准确时刻没人看，反倒是「几分钟前」最有用。
 */

const pad = (n: number) => String(n).padStart(2, '0');

/** 昨天 = 今天往前推一天的那个日历日，跨月跨年都由 Date 自己算。 */
function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

/** 没拉过就说没拉过；未来的时间（机器时钟跳过）按「刚刚」处理，不说「-3 分钟前」。 */
export function formatFetchedAt(ts: number | null, now: number = Date.now()): string {
  if (ts == null) return '尚未拉取';
  const diff = now - ts;
  if (diff < 60 * 1000) return '刚刚';

  const minutes = Math.floor(diff / (60 * 1000));
  if (minutes < 60) return `${minutes} 分钟前`;

  const d = new Date(ts);
  const today = new Date(now);
  if (isSameDay(d, today)) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(d, yesterday)) return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const md = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return d.getFullYear() === today.getFullYear() ? md : `${d.getFullYear()} 年 ${md}`;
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
