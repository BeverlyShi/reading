/**
 * currentDate.ts — 当前日期行注入（BEV-368：修复模型无当前日期锚点导致「昨天/最新」误判年份）
 *
 * 模型上下文里若无任何当前日期信息，解析「昨天」「最新」「近期」等相对时间表达时只能
 * 依赖训练知识猜测年份，猜错会直接带偏检索 query（例如把「昨天」解析成训练截止年份）。
 * probe 与 researcher 两处都需要注入，故抽成共享函数，格式统一。
 */

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 格式：2026-07-29（周三）。注入模型上下文用；now 可注入以便测试，用本地时区 */
export function formatCurrentDateLine(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const weekday = WEEKDAY_LABELS[now.getDay()];
  return `${year}-${month}-${day}（${weekday}）`;
}
