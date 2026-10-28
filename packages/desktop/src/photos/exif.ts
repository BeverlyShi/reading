/**
 * photos/exif.ts — 读拍摄时间、地点、相机、宽高。
 *
 * exifr 纯 JS，HEIC / JPG / 多数 RAW 都能读；任何异常都当没有 EXIF。拍摄时间缺省取文件 mtime。
 * 宽高记的是「显示方向」的：Orientation 5–8（转了 90°）时把宽高对调，与浏览器自动转正后的样子一致。
 * EXIF 里没宽高时 mac 用 sips 量，其他平台留空。
 */

import exifr from 'exifr';
import { sips } from './images';

export interface PhotoMeta {
  takenAt: number;
  lat: number | null;
  lng: number | null;
  camera: string | null;
  width: number | null;
  height: number | null;
}

const PICK = [
  'DateTimeOriginal', 'CreateDate', 'GPSLatitude', 'GPSLongitude', 'GPSLatitudeRef', 'GPSLongitudeRef',
  'Make', 'Model', 'ExifImageWidth', 'ExifImageHeight', 'Orientation',
];

function toTime(v: unknown): number | null {
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** [度, 分, 秒] + 南北/东西 → 十进制；exifr 已算好 latitude / longitude 时直接用 */
function toCoord(computed: unknown, dms: unknown, ref: unknown, negRef: string): number | null {
  if (typeof computed === 'number' && Number.isFinite(computed)) return computed;
  if (!Array.isArray(dms) || dms.length === 0) return null;
  const [d = 0, m = 0, s = 0] = dms.map(Number);
  const v = d + m / 60 + s / 3600;
  if (!Number.isFinite(v)) return null;
  return String(ref ?? '').toUpperCase() === negRef ? -v : v;
}

function cameraName(make: unknown, model: unknown): string | null {
  const mk = typeof make === 'string' ? make.trim() : '';
  const md = typeof model === 'string' ? model.trim() : '';
  if (!mk) return md || null;
  if (!md) return mk;
  // 「Canon」+「Canon EOS R5」→「Canon EOS R5」
  return md.toLowerCase().startsWith(mk.toLowerCase()) ? md : `${mk} ${md}`;
}

function positive(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

async function measureWithSips(src: string): Promise<{ width: number | null; height: number | null }> {
  if (process.platform !== 'darwin') return { width: null, height: null };
  try {
    const out = await sips(['-g', 'pixelWidth', '-g', 'pixelHeight', src]);
    return {
      width: positive(/pixelWidth:\s*(\d+)/.exec(out)?.[1]),
      height: positive(/pixelHeight:\s*(\d+)/.exec(out)?.[1]),
    };
  } catch {
    return { width: null, height: null };
  }
}

export async function readPhotoMeta(src: string, mtimeMs: number): Promise<PhotoMeta> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let tags: Record<string, any> = {};
  try {
    tags = (await exifr.parse(src, { pick: PICK, gps: true, translateValues: false })) ?? {};
  } catch {
    tags = {};
  }

  let width = positive(tags.ExifImageWidth);
  let height = positive(tags.ExifImageHeight);
  if (width == null || height == null) ({ width, height } = await measureWithSips(src));
  const orientation = Number(tags.Orientation);
  if (orientation >= 5 && orientation <= 8) [width, height] = [height, width];

  return {
    takenAt: toTime(tags.DateTimeOriginal) ?? toTime(tags.CreateDate) ?? Math.round(mtimeMs),
    lat: toCoord(tags.latitude, tags.GPSLatitude, tags.GPSLatitudeRef, 'S'),
    lng: toCoord(tags.longitude, tags.GPSLongitude, tags.GPSLongitudeRef, 'W'),
    camera: cameraName(tags.Make, tags.Model),
    width,
    height,
  };
}
