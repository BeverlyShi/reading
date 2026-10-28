/**
 * photoDays — 照片集页面的按天分段与日期说法（纯函数）。
 *
 * 照片与视频按拍摄时间落到本地日历日；拍摄时间为空的归到最后一段「未知日期」（key 为 UNKNOWN_DAY）。
 * 日期跟随界面语言走 Intl：zh「10月20日 周二」/ en「Oct 20 Tue」；年份另给，调用方决定显不显示。
 */

import i18n, { currentUiLanguage } from '@/i18n';
import type { AlbumVideo, Photo } from '@/services/photoService';

export const UNKNOWN_DAY = 'unknown';

export interface PhotoDay {
  /** `YYYY-MM-DD`（本地日），或 UNKNOWN_DAY */
  key: string;
  /** 这一天任一时刻（ms）；未知日期为 null */
  at: number | null;
  photos: Photo[];
  videos: AlbumVideo[];
}

const pad = (n: number) => String(n).padStart(2, '0');

export function dayKeyOf(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return UNKNOWN_DAY;
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const byTakenAt = <T extends { takenAt: number | null }>(a: T, b: T) =>
  (a.takenAt ?? Number.POSITIVE_INFINITY) - (b.takenAt ?? Number.POSITIVE_INFINITY);

/** 照片按拍摄时间升序分到各天；视频归到同一天，只有视频的日子也成一段；未知日期排最后 */
export function groupByDay(photos: Photo[], videos: AlbumVideo[]): PhotoDay[] {
  const days = new Map<string, PhotoDay>();
  const dayOf = (takenAt: number | null): PhotoDay => {
    const key = dayKeyOf(takenAt);
    let day = days.get(key);
    if (!day) {
      day = { key, at: key === UNKNOWN_DAY ? null : takenAt, photos: [], videos: [] };
      days.set(key, day);
    }
    return day;
  };
  for (const p of [...photos].sort(byTakenAt)) dayOf(p.takenAt).photos.push(p);
  for (const v of [...videos].sort(byTakenAt)) dayOf(v.takenAt).videos.push(v);
  return [...days.values()].sort((a, b) => {
    if (a.key === UNKNOWN_DAY) return 1;
    if (b.key === UNKNOWN_DAY) return -1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
}

function locale(): string {
  return currentUiLanguage() === 'en' ? 'en' : 'zh-CN';
}

/** 月日（zh「10月18日」/ en「Oct 18」），withYear 时带年份 */
export function formatPhotoDate(ms: number, withYear = false): string {
  const loc = locale();
  return new Intl.DateTimeFormat(loc, {
    year: withYear ? 'numeric' : undefined,
    month: loc === 'en' ? 'short' : 'long',
    day: 'numeric',
  }).format(new Date(ms));
}

/** 日期行的主文字：月日 + 星期（zh「10月20日 周二」/ en「Oct 20 Tue」） */
export function formatDayLabel(ms: number): string {
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(new Date(ms));
  return `${formatPhotoDate(ms)} ${weekday}`;
}

/** 日期行的年份：今年留空，其余给「2025」 */
export function formatDayYear(ms: number, now: number = Date.now()): string {
  const year = new Date(ms).getFullYear();
  return year === new Date(now).getFullYear() ? '' : String(year);
}

/** 页头的日期范围：同一天一个日期；跨天「10月18日 – 10月22日」；跨年两头都带年份。没有时间返回 null */
export function formatDateRange(times: Array<number | null>): string | null {
  const known = times.filter((t): t is number => t != null && Number.isFinite(t));
  if (known.length === 0) return null;
  const from = Math.min(...known);
  const to = Math.max(...known);
  if (dayKeyOf(from) === dayKeyOf(to)) return formatPhotoDate(from);
  const crossYear = new Date(from).getFullYear() !== new Date(to).getFullYear();
  return i18n.t('photos:album.dateRange', {
    from: formatPhotoDate(from, crossYear),
    to: formatPhotoDate(to, crossYear),
  });
}
