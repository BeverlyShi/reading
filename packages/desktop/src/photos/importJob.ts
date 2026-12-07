/**
 * photos/importJob.ts — 把清点过的照片导进一个照片集。
 *
 * 逐张（4 路并发）：复制正片（HEIC / HEIF / RAW 转 JPG，文件名 <photoId>.jpg；其余保留扩展名）、
 * 缩略图、读 EXIF、Live Photo 的 mov 复制成 <photoId>_live.mov，再落一行 photos。落库攒满 50 行
 * 一个事务。每完成一张（不论成败）推一次 photo-import-progress { jobId, albumId, done, total }。
 * 单张失败（损坏文件、读不了）记进 failed、清掉已写的半截文件，不中断整批。
 *
 * 照片集那行 books 由界面先建好（photoService.createAlbum），这里只管照片。
 * 主题即文件夹布局下照片集有 rel_path：正片与 mov 落进 wiki 里的相册文件夹，用原文件名（同名加「 2」）；
 * 缩略图照旧在数据目录。
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { extOf, isRawExt } from '@reading/core/photos/scanPlan';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from '../commands';
import { shellOp } from '../shell';
import { emit } from '../ipc';
import { readPhotoMeta } from './exif';
import { IMAGE_CONCURRENCY, convertAndThumb, runPool } from './images';
import { albumDir, albumWikiDir, freePhotoName, thumbsDir } from './paths';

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

/** 照片一行（同 core/service/node/shellOps.ts 的 ShellPhotoRow） */
interface PhotoRow {
  id: string;
  albumId: string;
  filePath: string;
  thumbPath: string | null;
  sourcePath: string;
  fileName: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  takenAt: number | null;
  lat: number | null;
  lng: number | null;
  camera: string | null;
  liveVideoPath: string | null;
  createdAt: number;
}

export async function importPhotos(args: {
  jobId: string;
  albumId: string;
  files: string[];
  livePairs: Record<string, string>;
}): Promise<{ imported: number; failed: Array<{ path: string; error: string }> }> {
  const { jobId, albumId, files, livePairs } = args;
  assertAlbumId(albumId);
  const wikiDir = await albumWikiDir(albumId);
  const dir = wikiDir ?? albumDir(albumId);
  const thumbs = thumbsDir(albumId);
  await fs.mkdir(thumbs, { recursive: true });
  if (wikiDir) await fs.mkdir(wikiDir, { recursive: true });
  const used = new Set<string>();
  const exists = (name: string) => fs.stat(path.join(dir, name)).then(() => true, () => false);
  /** 正片落盘的文件名：老布局 <photoId>.<ext>，wiki 里用原文件名 */
  const fileName = (src: string, photoId: string, ext: string, suffix = '') => (wikiDir
    ? freePhotoName(`${path.parse(src).name}${suffix}`, ext, used, exists)
    : Promise.resolve(`${photoId}${suffix}.${ext}`));

  const total = files.length;
  let done = 0;
  let imported = 0;
  const failed: Array<{ path: string; error: string }> = [];
  let pending: PhotoRow[] = [];
  let flushing: Promise<void> = Promise.resolve();

  /** 攒够一批就落库；落库串行，失败的那批照片记进 failed */
  const flush = (force = false) => {
    if (pending.length === 0 || (!force && pending.length < BATCH_SIZE)) return;
    const batch = pending;
    pending = [];
    flushing = flushing.then(async () => {
      try {
        await shellOp('x.shell.photos.insert', { rows: batch });
        imported += batch.length;
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        for (const row of batch) failed.push({ path: row.sourcePath, error });
      }
    });
  };

  await runPool(files, IMAGE_CONCURRENCY, async src => {
    const photoId = randomUUID();
    const ext = extOf(path.basename(src));
    const toJpeg = needsJpeg(ext);
    const full = path.join(dir, await fileName(src, photoId, toJpeg ? 'jpg' : ext || 'jpg'));
    const thumb = path.join(thumbs, `${photoId}.jpg`);
    const liveSrc = livePairs[src];
    const live = liveSrc ? path.join(dir, await fileName(src, photoId, 'mov', '_live')) : null;
    try {
      const st = await fs.stat(src);
      const { thumb: hasThumb } = await convertAndThumb(src, full, thumb, { convertToJpeg: toJpeg });
      const meta = await readPhotoMeta(src, st.mtimeMs);
      let livePath: string | null = null;
      if (liveSrc && live) {
        livePath = await fs.copyFile(liveSrc, live).then(() => live, () => null);
      }
      pending.push({
        id: photoId, albumId, filePath: full, thumbPath: hasThumb ? thumb : null, sourcePath: src, fileName: path.basename(src),
        sizeBytes: st.size, width: meta.width, height: meta.height, takenAt: meta.takenAt, lat: meta.lat, lng: meta.lng,
        camera: meta.camera, liveVideoPath: livePath, createdAt: Date.now(),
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

/**
 * 一次性迁移：老布局导进数据目录 photos/<albumId>/ 的正片与 mov 搬进照片集在 wiki 里的相册文件夹，
 * photos 行的 file_path / live_video_path 跟着改。缩略图不动。幂等：已经不在数据目录里的行跳过；
 * 照片集还没有 rel_path（没落盘）什么都不做。返回搬了几张。
 */
export async function movePhotoAlbumIntoWiki(albumId: string): Promise<{ moved: number }> {
  assertAlbumId(albumId);
  const wikiDir = await albumWikiDir(albumId);
  if (!wikiDir) return { moved: 0 };
  const dataDir = path.resolve(albumDir(albumId));
  const inData = (p: string | null): p is string => !!p && path.dirname(path.resolve(p)) === dataDir;
  const rows = (await shellOp<Array<{ id: string; filePath: string; sourcePath: string; liveVideoPath: string | null }>>(
    'x.shell.photos.files',
    { albumId },
  )).map(r => ({ id: r.id, file_path: r.filePath, source_path: r.sourcePath, live_video_path: r.liveVideoPath }));
  await fs.mkdir(wikiDir, { recursive: true });
  const used = new Set<string>();
  const exists = (name: string) => fs.stat(path.join(wikiDir, name)).then(() => true, () => false);
  /** 同盘直接改名，跨盘退回复制再删 */
  const move = async (from: string, to: string) => {
    try {
      await fs.rename(from, to);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      await fs.copyFile(from, to);
      await fs.rm(from, { force: true });
    }
  };
  let moved = 0;
  for (const row of rows) {
    const updates: Array<[string, string]> = [];
    if (inData(row.file_path) && await fs.stat(row.file_path).then(() => true, () => false)) {
      const name = await freePhotoName(path.parse(row.source_path || row.file_path).name, extOf(path.basename(row.file_path)), used, exists);
      const to = path.join(wikiDir, name);
      await move(row.file_path, to);
      updates.push(['file_path', to]);
    }
    if (inData(row.live_video_path) && await fs.stat(row.live_video_path).then(() => true, () => false)) {
      const name = await freePhotoName(`${path.parse(row.source_path || row.live_video_path).name}_live`, 'mov', used, exists);
      const to = path.join(wikiDir, name);
      await move(row.live_video_path, to);
      updates.push(['live_video_path', to]);
    }
    if (updates.length === 0) continue;
    await shellOp('x.shell.photos.setPaths', {
      id: row.id,
      ...Object.fromEntries(updates.map(([col, value]) => [col === 'file_path' ? 'filePath' : 'liveVideoPath', value])),
    });
    moved++;
  }
  return { moved };
}

registerCommand('move_photo_album_into_wiki', a => movePhotoAlbumIntoWiki(String(a.albumId ?? '')));
