/**
 * readingStatsService.ts
 * 每日阅读时长的写入缓冲。
 *
 * 数据来源：阅读器计时器（useChapterReadTimer）在每个「有效活跃秒」调用
 * bumpTodaySeconds(1)。本服务把秒数在内存里攒着，定时/主动 flush 到
 * daily_reading_stats 表（一天一行，跨所有书聚合；经契约 progress.addActiveSeconds）。
 *
 * 设计要点：
 * - 不每秒写库：内存缓冲 + 每 15 秒批量累加，崩溃最多丢 ≤15 秒。
 * - 日期用本地时区 YYYY-MM-DD，与用户对「今天」的感知一致。
 * 读侧（首页激励条的今日 / 本周统计）已随首页改版下线，表留着，以后要用再加查询。
 */

import { getApi } from './api';
import { isDesktop } from './env';

const FLUSH_INTERVAL_MS = 15_000;

/** 把 Date 转成本地时区的 'YYYY-MM-DD'（非 UTC） */
function localDayString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ── 写入缓冲 ────────────────────────────────────────────────────────────────

let bufferedSeconds = 0;
let flushTimer: ReturnType<typeof setInterval> | null = null;

/** 累加 n 个有效活跃秒到「今天」。仅缓冲，不立即写库。 */
export function bumpTodaySeconds(n: number): void {
  if (!isDesktop() || n <= 0) return;
  bufferedSeconds += n;
  if (flushTimer === null) {
    flushTimer = setInterval(() => { void flushNow(); }, FLUSH_INTERVAL_MS);
  }
}

/** 立即把缓冲的秒数落库（切后台 / 离开阅读器 / 关 App 时调用）。 */
export async function flushNow(): Promise<void> {
  if (!isDesktop()) return;
  const seconds = Math.round(bufferedSeconds);
  if (seconds <= 0) return;
  bufferedSeconds = 0;  // 先清零，避免重复写；失败时回补
  try {
    await getApi().call('progress.addActiveSeconds', { day: localDayString(new Date()), seconds });
  } catch {
    bufferedSeconds += seconds;  // 回补，下次再试
  }
}
