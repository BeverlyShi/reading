/**
 * readingStatsService.ts
 * 每日阅读时长统计 — 写入缓冲 + 聚合查询
 *
 * 数据来源：阅读器计时器（useChapterReadTimer）在每个「有效活跃秒」调用
 * bumpTodaySeconds(1)。本服务把秒数在内存里攒着，定时/主动 flush 到
 * daily_reading_stats 表（一天一行，跨所有书聚合）。
 *
 * 设计要点：
 * - 不每秒写库：内存缓冲 + 每 15 秒批量 upsert，崩溃最多丢 ≤15 秒。
 * - 日期用本地时区 YYYY-MM-DD，与用户对「今天 / 本周」的感知一致。
 * - 周起始为周一，对应 Hero 上「每周一重置 0/7」。
 */

import { getDb } from './db';
import { isTauri } from './env';

const FLUSH_INTERVAL_MS = 15_000;
const ACTIVE_DAY_THRESHOLD_SECONDS = 60;  // 当天累计 ≥60 秒才算「活跃一天」
const DEFAULT_DAILY_GOAL_MINUTES = 20;

// ── 本地日期工具 ────────────────────────────────────────────────────────────

/** 把 Date 转成本地时区的 'YYYY-MM-DD'（非 UTC） */
function localDayString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 本周一 00:00（本地时间）对应的 Date */
function startOfWeek(now: Date): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // getDay(): 周日=0, 周一=1 … 周六=6；转成「距本周一的天数」
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return d;
}

/** 本周一→周日 7 天的本地日期字符串 */
function weekDayStrings(now: Date): string[] {
  const monday = startOfWeek(now);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return localDayString(d);
  });
}

// ── 写入缓冲 ────────────────────────────────────────────────────────────────

let bufferedSeconds = 0;
let flushTimer: ReturnType<typeof setInterval> | null = null;

/** 累加 n 个有效活跃秒到「今天」。仅缓冲，不立即写库。 */
export function bumpTodaySeconds(n: number): void {
  if (!isTauri() || n <= 0) return;
  bufferedSeconds += n;
  if (flushTimer === null) {
    flushTimer = setInterval(() => { void flushNow(); }, FLUSH_INTERVAL_MS);
  }
}

/** 立即把缓冲的秒数落库（切后台 / 离开阅读器 / 关 App 时调用）。 */
export async function flushNow(): Promise<void> {
  if (!isTauri()) return;
  const seconds = bufferedSeconds;
  if (seconds <= 0) return;
  bufferedSeconds = 0;  // 先清零，避免重复写；失败时回补
  try {
    const db = await getDb();
    const day = localDayString(new Date());
    await db.execute(
      `INSERT INTO daily_reading_stats(day, active_seconds, updated_at)
       VALUES(?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET
         active_seconds = active_seconds + excluded.active_seconds,
         updated_at     = excluded.updated_at`,
      [day, seconds, Date.now()],
    );
  } catch {
    bufferedSeconds += seconds;  // 回补，下次再试
  }
}

// ── 聚合查询 ────────────────────────────────────────────────────────────────

export interface ReadingStats {
  todayMinutes: number;
  goalMinutes: number;
  todayGoalPct: number;      // 0–100
  weekMinutes: number;
  weekActiveDays: number;    // 0–7
  weekDots: boolean[];       // 长度 7，周一→周日，是否活跃
  todayIndex: number;        // 今天是 weekDots 第几格（0–6）
}

const EMPTY_STATS: ReadingStats = {
  todayMinutes: 0,
  goalMinutes: DEFAULT_DAILY_GOAL_MINUTES,
  todayGoalPct: 0,
  weekMinutes: 0,
  weekActiveDays: 0,
  weekDots: [false, false, false, false, false, false, false],
  todayIndex: 0,
};

async function getDailyGoalMinutes(db: Awaited<ReturnType<typeof getDb>>): Promise<number> {
  try {
    const rows = await db.select<Array<{ value: string }>>(
      "SELECT value FROM settings WHERE key = 'daily_goal_minutes'",
    );
    const n = Number(rows[0]?.value);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_GOAL_MINUTES;
  } catch {
    return DEFAULT_DAILY_GOAL_MINUTES;
  }
}

/** 读取 Hero 激励条所需的全部统计。非 Tauri 或出错时返回零值，不阻塞 UI。 */
export async function getReadingStats(): Promise<ReadingStats> {
  if (!isTauri()) return EMPTY_STATS;
  // 先 flush，保证读到的是最新值（含刚读完还没定时落库的秒数）
  await flushNow();
  try {
    const db = await getDb();
    const now = new Date();
    const days = weekDayStrings(now);
    const todayStr = localDayString(now);

    const placeholders = days.map(() => '?').join(',');
    const rows = await db.select<Array<{ day: string; active_seconds: number }>>(
      `SELECT day, active_seconds FROM daily_reading_stats WHERE day IN (${placeholders})`,
      days,
    );
    const secByDay = new Map(rows.map(r => [r.day, r.active_seconds]));

    const weekDots = days.map(d => (secByDay.get(d) ?? 0) >= ACTIVE_DAY_THRESHOLD_SECONDS);
    const weekActiveDays = weekDots.filter(Boolean).length;
    const weekSeconds = days.reduce((sum, d) => sum + (secByDay.get(d) ?? 0), 0);
    const todaySeconds = secByDay.get(todayStr) ?? 0;
    const todayIndex = Math.max(0, days.indexOf(todayStr));

    const goalMinutes = await getDailyGoalMinutes(db);
    const todayMinutes = Math.floor(todaySeconds / 60);
    const todayGoalPct = goalMinutes > 0
      ? Math.min(100, Math.round((todaySeconds / (goalMinutes * 60)) * 100))
      : 0;

    return {
      todayMinutes,
      goalMinutes,
      todayGoalPct,
      weekMinutes: Math.floor(weekSeconds / 60),
      weekActiveDays,
      weekDots,
      todayIndex,
    };
  } catch {
    return EMPTY_STATS;
  }
}
