/**
 * photoStore — 照片集的界面状态：各照片集的照片与视频、首页卡片用的摘要、进行中的导入。
 *
 * 数据真源在库里（photoService），这里只是按照片集缓存；导入结束后重读该照片集与它的摘要。
 */
import { create } from 'zustand';
import * as svc from '@/services/photoService';
import type { AlbumSummary, AlbumVideo, Photo, PhotoImportResult } from '@/services/photoService';

export interface PhotoImportJob {
  albumId: string;
  done: number;
  total: number;
}

interface PhotoStore {
  photosByAlbum: Record<string, Photo[]>;
  videosByAlbum: Record<string, AlbumVideo[]>;
  summaries: Record<string, AlbumSummary>;
  /** 进行中的导入，按 jobId */
  importing: Record<string, PhotoImportJob>;

  /** 读一个照片集的照片与视频 */
  loadAlbum: (albumId: string) => Promise<void>;
  /** 读一批照片集的摘要（张数、日期范围、封面） */
  loadSummaries: (albumIds: string[]) => Promise<void>;
  /** 把照片导进照片集；进度写进 importing，结束后刷新该照片集与摘要 */
  runImport: (args: { albumId: string; files: string[]; livePairs: Record<string, string> }) => Promise<PhotoImportResult>;
  /** 删几张照片、移除几个视频的登记，然后重读该照片集与摘要 */
  deletePhotos: (args: { albumId: string; photoIds: string[]; videoBookIds: string[] }) => Promise<void>;
  /** 照片集整个删掉之后：丢掉内存里它的照片、视频与摘要（文件已删，留着会让引用它的模块显示裂图） */
  forgetAlbums: (albumIds: string[]) => void;
}

export const usePhotoStore = create<PhotoStore>((set, get) => ({
  photosByAlbum: {},
  videosByAlbum: {},
  summaries: {},
  importing: {},

  loadAlbum: async albumId => {
    const [photos, videos] = await Promise.all([svc.listPhotos(albumId), svc.listAlbumVideos(albumId)]);
    set(s => ({
      photosByAlbum: { ...s.photosByAlbum, [albumId]: photos },
      videosByAlbum: { ...s.videosByAlbum, [albumId]: videos },
    }));
  },

  forgetAlbums: albumIds => {
    if (albumIds.length === 0) return;
    set(s => {
      const drop = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => !albumIds.includes(id)));
      return { photosByAlbum: drop(s.photosByAlbum), videosByAlbum: drop(s.videosByAlbum), summaries: drop(s.summaries) };
    });
  },

  loadSummaries: async albumIds => {
    if (albumIds.length === 0) return;
    const next = await svc.albumSummary(albumIds);
    set(s => ({ summaries: { ...s.summaries, ...next } }));
  },

  runImport: async ({ albumId, files, livePairs }) => {
    const jobId = crypto.randomUUID();
    set(s => ({ importing: { ...s.importing, [jobId]: { albumId, done: 0, total: files.length } } }));
    try {
      return await svc.importPhotos({
        albumId,
        files,
        livePairs,
        jobId,
        onProgress: p => {
          set(s => (s.importing[jobId]
            ? { importing: { ...s.importing, [jobId]: { albumId, done: p.done, total: p.total } } }
            : s));
        },
      });
    } finally {
      await Promise.all([get().loadAlbum(albumId), get().loadSummaries([albumId])]).catch(err =>
        console.warn('[photoStore] refresh after import', err),
      );
      set(s => {
        const { [jobId]: _done, ...rest } = s.importing;
        return { importing: rest };
      });
    }
  },

  deletePhotos: async ({ albumId, photoIds, videoBookIds }) => {
    try {
      await Promise.all([svc.deletePhotos(albumId, photoIds), svc.removeAlbumVideos(albumId, videoBookIds)]);
    } finally {
      await Promise.all([get().loadAlbum(albumId), get().loadSummaries([albumId])]).catch(err =>
        console.warn('[photoStore] refresh after delete', err),
      );
    }
  },
}));
