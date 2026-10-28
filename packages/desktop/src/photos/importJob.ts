/**
 * photos/importJob.ts — 把清点过的照片导进一个照片集。
 *
 * 逐张（4 路并发）：复制正片（HEIC / HEIF / RAW 转 JPG，文件名 <photoId>.jpg；其余保留扩展名）、
 * 缩略图、读 EXIF、Live Photo 的 mov 复制成 <photoId>_live.mov，再落一行 photos。落库攒满 50 行
 * 一个事务。每完成一张（不论成败）推一次 photo-import-progress { jobId, albumId, done, total }。
 * 单张失败（损坏文件、读不了）记进 failed、清掉已写的半截文件，不中断整批。
 *
 * 照片集那行 books 由界面先建好（photoService.createAlbum），这里只管照片。
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { extOf, isRawExt } from '@reading/core/photos/scanPlan';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from '../commands';
import { enqueue, executeBatch, type BatchStatement } from '../db';
import { emit } from '../ipc';
import { readPhotoMeta } from './exif';
import { IMAGE_CONCURRENCY, convertAndThumb, runPool } from './images';
import { albumDir, thumbsDir } from './paths';

const BATCH_SIZE = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 浏览器显示不了、要转成 JPG 的；TIFF 只在 mac 上转（sips），其他平台原样复制 */
function needsJpeg(ext: string): boolean {
  if (ext === 'heic' || ext === 'heif' || isRawExt(ext)) return true;
  return process.platform === 'darwin' && (ext === 'tif' || ext === 'tiff');
}

export function assertAlbumId(albumId: string): void {
  if (!UUID_RE.test(albumId)) throw new Error(tr(`照片集 id 不合法：${albumId}`, `Invalid photo set id: ${albumId}`));
}

const INSERT_SQL = `INSERT INTO photos
  (id, album_id, file_path, thumb_path, source_path, file_name, size_bytes, width, height,
   taken_at, lat, lng, camera, live_video_path, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export async function importPhotos(args: {
  jobId: string;
  albumId: string;
  files: string[];
  livePairs: Record<string, string>;
}): Promise<{ imported: number; failed: Array<{ path: string; error: string }> }> {
  const { jobId, albumId, files, livePairs } = args;
  assertAlbumId(albumId);
  const dir = albumDir(albumId);
  const thumbs = thumbsDir(albumId);
  await fs.mkdir(thumbs, { recursive: true });

  const total = files.length;
  let done = 0;
  let imported = 0;
  const failed: Array<{ path: string; error: string }> = [];
  let pending: BatchStatement[] = [];
  let flushing: Promise<void> = Promise.resolve();

  /** 攒够一批就落库；落库串行，失败的那批照片记进 failed */
  const flush = (force = false) => {
    if (pending.length === 0 || (!force && pending.length < BATCH_SIZE)) return;
    const batch = pending;
    pending = [];
    flushing = flushing.then(async () => {
      try {
        await enqueue(() => executeBatch(batch));
        imported += batch.length;
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        for (const st of batch) failed.push({ path: String(st.params[4]), error });
      }
    });
  };

  await runPool(files, IMAGE_CONCURRENCY, async src => {
    const photoId = randomUUID();
    const ext = extOf(path.basename(src));
    const toJpeg = needsJpeg(ext);
    const full = path.join(dir, `${photoId}.${toJpeg ? 'jpg' : ext || 'jpg'}`);
    const thumb = path.join(thumbs, `${photoId}.jpg`);
    const liveSrc = livePairs[src];
    const live = liveSrc ? path.join(dir, `${photoId}_live.mov`) : null;
    try {
      const st = await fs.stat(src);
      const { thumb: hasThumb } = await convertAndThumb(src, full, thumb, { convertToJpeg: toJpeg });
      const meta = await readPhotoMeta(src, st.mtimeMs);
      let livePath: string | null = null;
      if (liveSrc && live) {
        livePath = await fs.copyFile(liveSrc, live).then(() => live, () => null);
      }
      pending.push({
        sql: INSERT_SQL,
        params: [
          photoId, albumId, full, hasThumb ? thumb : null, src, path.basename(src), st.size,
          meta.width, meta.height, meta.takenAt, meta.lat, meta.lng, meta.camera, livePath, Date.now(),
        ],
      });
      flush();
    } catch (e) {
      failed.push({ path: src, error: e instanceof Error ? e.message : String(e) });
      await Promise.all([full, thumb, live].filter((p): p is string => !!p).map(p => fs.rm(p, { force: true }).catch(() => {})));
    } finally {
      done++;
      emit('photo-import-progress', { jobId, albumId, done, total });
    }
  });

  flush(true);
  await flushing;
  return { imported, failed };
}

registerCommand('import_photos', a =>
  importPhotos({
    jobId: String(a.jobId ?? ''),
    albumId: String(a.albumId ?? ''),
    files: Array.isArray(a.files) ? a.files.map(String) : [],
    livePairs: a.livePairs && typeof a.livePairs === 'object' ? a.livePairs : {},
  }),
);
