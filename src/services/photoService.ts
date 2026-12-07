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
import { getApi } from './api';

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
  // 库里那一行经服务建（任务 B3）：id、file_path、建档时间以服务为准；非桌面（浏览器预览）只在内存里给一个
  const localId = crypto.randomUUID();
  const meta = isDesktop()
    ? await getApi().call('photos.createAlbum', { title, ...(sourceDir ? { sourceDir } : {}) })
    : { id: localId, filePath: sourceDir ?? `photos://${localId}`, createdAt: Date.now() };
  const book: Book = {
    id: meta.id,
    filePath: meta.filePath,
    title,
    author: '',
    language: '',
    format: 'photos',
    toc: [],
    createdAt: meta.createdAt,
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
  return getApi().call('photos.list', { albumId });
}

/** 照片集登记的视频（各自是独立的音视频原文），按拍摄时间升序 */
export async function listAlbumVideos(albumId: string): Promise<AlbumVideo[]> {
  if (!isDesktop()) return [];
  return getApi().call('photos.albumVideos', { albumId });
}

/** 登记随照片导进来的视频；已登记过的忽略 */
export async function addAlbumVideos(albumId: string, videos: Array<{ bookId: string; takenAt: number | null }>): Promise<void> {
  if (!isDesktop() || videos.length === 0) return;
  await getApi().call('photos.addVideos', { albumId, videos });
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
  await getApi().call('photos.removeVideos', { albumId, bookIds });
}

/** 一批照片集的张数、日期范围与封面（前 3 张缩略图）；没有照片的照片集也有一条（count 0） */
export async function albumSummary(albumIds: string[]): Promise<Record<string, AlbumSummary>> {
  const out: Record<string, AlbumSummary> = {};
  for (const id of albumIds) out[id] = { count: 0, from: null, to: null, coverThumbs: [] };
  if (!isDesktop() || albumIds.length === 0) return out;
  return { ...out, ...(await getApi().call('photos.albumSummary', { albumIds })) };
}

/** 本地照片路径 → img src */
export function photoUrl(path: string): string {
  return localFileUrl(path);
}
