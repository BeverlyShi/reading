/**
 * 照片集（1.6，架构 v2 任务 B3）：照片集是 books 里 format = photos 的一行；照片在 photos 表，随照片导进来的视频
 * 各自是独立的音视频资料，在 photo_album_videos 里登记归属。
 * 清点、导入（缩略图、EXIF）、删照片文件要碰磁盘与图片库，留在主进程（scan_import_paths / import_photos / delete_photos）；
 * 这里只有库里的读写。
 */
import { Type } from 'typebox';

import { command, query } from '../op.js';
import { BookMeta, Id, Millis, Nullable } from '../schema.js';

export const Photo = Type.Object({
  id: Id,
  albumId: Id,
  filePath: Type.String(),
  thumbPath: Nullable(Type.String()),
  sourcePath: Nullable(Type.String()),
  fileName: Type.String(),
  sizeBytes: Nullable(Type.Number()),
  width: Nullable(Type.Number()),
  height: Nullable(Type.Number()),
  /** 拍摄时间（EXIF，没有退文件时间） */
  takenAt: Nullable(Millis),
  lat: Nullable(Type.Number()),
  lng: Nullable(Type.Number()),
  camera: Nullable(Type.String()),
  liveVideoPath: Nullable(Type.String()),
  createdAt: Millis,
});

export const AlbumVideo = Type.Object({ albumId: Id, bookId: Id, takenAt: Nullable(Millis) });

export const AlbumSummary = Type.Object({
  count: Type.Integer({ minimum: 0 }),
  from: Nullable(Millis),
  to: Nullable(Millis),
  /** 前 3 张的缩略图路径（按拍摄时间） */
  coverThumbs: Type.Array(Type.String()),
});

const VideoRef = Type.Object({ bookId: Id, takenAt: Nullable(Millis) });

export const PHOTOS = {
  'photos.list': query('照片集里的照片，按拍摄时间升序', Type.Object({ albumId: Id }), Type.Array(Photo)),
  'photos.albumVideos': query('照片集登记的视频，按拍摄时间升序', Type.Object({ albumId: Id }), Type.Array(AlbumVideo)),
  'photos.albumSummary': query(
    '一批照片集的张数、日期范围与封面；没有照片的也有一条（count 0）',
    Type.Object({ albumIds: Type.Array(Id) }),
    Type.Record(Type.String(), AlbumSummary),
  ),
  'photos.createAlbum': command(
    '建一个照片集（books 一行，format = photos）。sourceDir = 文件夹导入的源文件夹；不给 file_path 记 photos://<id>。' +
      '放进 wiki 文件夹（rel_path）由调用方随后做',
    Type.Object({ title: Type.String({ minLength: 1 }), sourceDir: Type.Optional(Type.String({ minLength: 1 })) }),
    BookMeta,
    { emits: ['book'] },
  ),
  'photos.addVideos': command(
    '登记随照片导进来的视频；已登记过的忽略',
    Type.Object({ albumId: Id, videos: Type.Array(VideoRef) }),
    Type.Null(),
  ),
  'photos.removeVideos': command(
    '视频不再出现在这个照片集（只删登记，音视频资料还在）',
    Type.Object({ albumId: Id, bookIds: Type.Array(Id) }),
    Type.Null(),
  ),
} as const;
