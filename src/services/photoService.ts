/**
 * photoService — 照片集的数据读写与导入调度。
 *
 * 照片集就是 books 里 format='photos' 的一行（见迁移 v108），照片在 photos 表、随照片一起导进来的
 * 视频登记在 photo_album_videos。清点与导入的重活在主进程（packages/desktop/src/photos/）：
 * scan_import_paths 清点、import_photos 复制 / 转码 / 缩略图 / 落库，进度事件 photo-import-progress。
 */

import { invoke, localFileUrl, listen } from '@/platform';
import type { ScanPlan } from '@reading/core/photos/scanPlan';
import type { Book } from '@/types/book';
import { isDesktop } from './env';
import { getDb } from './db';

export type { ScanPlan, ScanCategory, ScanCategoryKind, ScanSkip, ScanSkipReason } from '@reading/core/photos/scanPlan';

export interface Photo {
  id: string;
  albumId: string;
  /** 复制进数据目录的正片（HEIC / RAW 已转 JPG） */
  filePath: string;
  /** 长边 512 的缩略图；生成失败为 null（界面退回用正片） */
  thumbPath: string | null;
  /** 原文件绝对路径 */
  sourcePath: string;
  fileName: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  /** 拍摄时间（ms），缺省是文件修改时间 */
  takenAt: number | null;
  lat: number | null;
  lng: number | null;
  camera: string | null;
  /** Live Photo 的 mov */
  liveVideoPath: string | null;
  createdAt: number;
}

export interface AlbumVideo {
  albumId: string;
  bookId: string;
  takenAt: number | null;
}

export interface AlbumSummary {
  count: number;
  /** 最早 / 最晚拍摄时间（ms）；没有照片为 null */
  from: number | null;
  to: number | null;
  /** 按拍摄时间的前 3 张缩略图路径 */
  coverThumbs: string[];
}

export interface ScanImportResult {
  plan: ScanPlan;
  /** 选中的目录（绝对路径） */
  roots: string[];
  /** 建议的照片集名：第一个目录的名字，没有目录时「照片 YYYY-MM-DD」 */
  suggestedName: string;
  /** 第一个目录以前导入过的照片集（同一文件夹再导默认并入它） */
  existingAlbumId: string | null;
  /** 视频类文件的修改时间（ms），按绝对路径；登记照片集视频时当拍摄时间 */
  mtimes: Record<string, number>;
}

export interface PhotoImportProgress {
  jobId: string;
  albumId: string;
  done: number;
  total: number;
}

export interface PhotoImportResult {
  imported: number;
  failed: Array<{ path: string; error: string }>;
}

interface PhotoRow {
  id: string;
  album_id: string;
  file_path: string;
  thumb_path: string | null;
  source_path: string;
  file_name: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  taken_at: number | null;
  lat: number | null;
  lng: number | null;
  camera: string | null;
  live_video_path: string | null;
  created_at: number;
}

function toPhoto(r: PhotoRow): Photo {
  return {
    id: r.id,
    albumId: r.album_id,
    filePath: r.file_path,
    thumbPath: r.thumb_path,
    sourcePath: r.source_path,
    fileName: r.file_name,
    sizeBytes: r.size_bytes,
    width: r.width,
    height: r.height,
    takenAt: r.taken_at,
    lat: r.lat,
    lng: r.lng,
    camera: r.camera,
    liveVideoPath: r.live_video_path,
    createdAt: r.created_at,
  };
}

/** 清点选中的文件 / 文件夹（递归），分五类并列出自动跳过的部分 */
export async function scanImportPaths(paths: string[], mode: 'album' | 'files' = 'album'): Promise<ScanImportResult | null> {
  if (!isDesktop()) return null;
  return invoke<ScanImportResult>('scan_import_paths', { paths, mode });
}

/**
 * 建一个照片集（books 一行）。sourceDir = 文件夹导入的源文件夹绝对路径（同一文件夹再导并入它）；
 * 零散照片 / 新建空照片集不传，file_path 记 `photos://<id>`。
 */
/**
 * 新建一个照片集（books 一行）。主题即文件夹布局下另在 destDir（缺省 `待整理/`）建一个同名的相册文件夹，
 * rel_path 指向它，之后导进来的照片落在这个文件夹里（主进程 import_photos 按 rel_path 找）。
 */
export async function createAlbum({ title, sourceDir, destDir }: { title: string; sourceDir?: string; destDir?: string }): Promise<Book> {
  const id = crypto.randomUUID();
  const now = Date.now();
  const filePath = sourceDir ?? `photos://${id}`;
  if (isDesktop()) {
    const db = await getDb();
    await db.execute(
      `INSERT INTO books (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at)
       VALUES (?, ?, ?, '', '', NULL, 'photos', NULL, '[]', ?)`,
      [id, filePath, title, now],
    );
  }
  const book: Book = {
    id,
    filePath,
    title,
    author: '',
    language: '',
    format: 'photos',
    toc: [],
    createdAt: now,
    topicId: null,
    topicSource: 'ai',
    firstOpenedAt: null,
  };
  if (!isDesktop()) return book;
  const placed = await (await import('./sources/bookFolders')).placeNewBook(book, destDir);
  return placed ? { ...book, ...placed } : book;
}

/** 把清点出的照片导进照片集；onProgress 收本次导入的进度。jobId 不传就现生成一个 */
export async function importPhotos({
  albumId,
  files,
  livePairs,
  onProgress,
  jobId = crypto.randomUUID(),
}: {
  albumId: string;
  files: string[];
  livePairs: Record<string, string>;
  onProgress?: (p: PhotoImportProgress) => void;
  jobId?: string;
}): Promise<PhotoImportResult> {
  if (!isDesktop() || files.length === 0) return { imported: 0, failed: [] };
  const unlisten = await listen<PhotoImportProgress>('photo-import-progress', e => {
    if (e.payload.jobId === jobId) onProgress?.(e.payload);
  });
  try {
    return await invoke<PhotoImportResult>('import_photos', { jobId, albumId, files, livePairs });
  } finally {
    unlisten();
  }
}

/** 照片集里的照片，按拍摄时间升序 */
export async function listPhotos(albumId: string): Promise<Photo[]> {
  if (!isDesktop()) return [];
  const db = await getDb();
  const rows = await db.select<PhotoRow[]>(
    'SELECT * FROM photos WHERE album_id = ? ORDER BY taken_at ASC, created_at ASC',
    [albumId],
  );
  return rows.map(toPhoto);
}

/** 照片集登记的视频（各自是独立的音视频原文），按拍摄时间升序 */
export async function listAlbumVideos(albumId: string): Promise<AlbumVideo[]> {
  if (!isDesktop()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ album_id: string; book_id: string; taken_at: number | null }>>(
    'SELECT album_id, book_id, taken_at FROM photo_album_videos WHERE album_id = ? ORDER BY taken_at ASC',
    [albumId],
  );
  return rows.map(r => ({ albumId: r.album_id, bookId: r.book_id, takenAt: r.taken_at }));
}

/** 登记随照片导进来的视频；已登记过的忽略 */
export async function addAlbumVideos(albumId: string, videos: Array<{ bookId: string; takenAt: number | null }>): Promise<void> {
  if (!isDesktop() || videos.length === 0) return;
  const db = await getDb();
  for (const v of videos) {
    await db.execute(
      'INSERT OR IGNORE INTO photo_album_videos (album_id, book_id, taken_at) VALUES (?, ?, ?)',
      [albumId, v.bookId, v.takenAt],
    );
  }
}

/** 从照片集里删几张照片（主进程删正片、缩略图、Live mov 与行）；返回实际删掉的张数 */
export async function deletePhotos(albumId: string, photoIds: string[]): Promise<number> {
  if (!isDesktop() || photoIds.length === 0) return 0;
  const { deleted } = await invoke<{ deleted: number }>('delete_photos', { albumId, photoIds });
  return deleted;
}

/** 视频不再出现在这个照片集（只删登记，音视频原文还在） */
export async function removeAlbumVideos(albumId: string, bookIds: string[]): Promise<void> {
  if (!isDesktop() || bookIds.length === 0) return;
  const db = await getDb();
  await db.execute(
    `DELETE FROM photo_album_videos WHERE album_id = ? AND book_id IN (${bookIds.map(() => '?').join(', ')})`,
    [albumId, ...bookIds],
  );
}

/** 一批照片集的张数、日期范围与封面（前 3 张缩略图）；没有照片的照片集也有一条（count 0） */
export async function albumSummary(albumIds: string[]): Promise<Record<string, AlbumSummary>> {
  const out: Record<string, AlbumSummary> = {};
  for (const id of albumIds) out[id] = { count: 0, from: null, to: null, coverThumbs: [] };
  if (!isDesktop() || albumIds.length === 0) return out;
  const db = await getDb();
  const marks = albumIds.map(() => '?').join(', ');
  const [stats, covers] = await Promise.all([
    db.select<Array<{ album_id: string; n: number; t_from: number | null; t_to: number | null }>>(
      `SELECT album_id, COUNT(*) AS n, MIN(taken_at) AS t_from, MAX(taken_at) AS t_to
         FROM photos WHERE album_id IN (${marks}) GROUP BY album_id`,
      albumIds,
    ),
    db.select<Array<{ album_id: string; thumb_path: string }>>(
      `SELECT album_id, thumb_path FROM (
         SELECT album_id, thumb_path,
                ROW_NUMBER() OVER (PARTITION BY album_id ORDER BY taken_at ASC, created_at ASC) AS rn
           FROM photos WHERE album_id IN (${marks}) AND thumb_path IS NOT NULL
       ) WHERE rn <= 3 ORDER BY album_id, rn`,
      albumIds,
    ),
  ]);
  for (const s of stats) out[s.album_id] = { ...out[s.album_id], count: s.n, from: s.t_from, to: s.t_to };
  for (const c of covers) out[c.album_id]?.coverThumbs.push(c.thumb_path);
  return out;
}

/** 本地照片路径 → img src */
export function photoUrl(path: string): string {
  return localFileUrl(path);
}
