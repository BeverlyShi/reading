/**
 * photos 领域（架构 v2 任务 B3）：照片集的库读写。原 src/services/photoService.ts 的裸 SQL 原样搬来。
 * 不碰 Node（界面进程也要能加载）：服务里跑，没有服务进程时（测试、浏览器预览）界面进程内跑同一份（src/services/api/index.ts）。
 * 清点、导入、删照片文件仍在主进程（packages/desktop/src/photos/）。
 */
import type { ChangeBus, PartialHandlers } from '../api/client.js';
import { ApiError } from '../api/protocol.js';
import type { SqlExecutor } from '../db/types.js';
import { libraryRepo } from './library.js';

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

const toPhoto = (r: PhotoRow) => ({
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
});

const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

export function createPhotoHandlers(db: SqlExecutor, bus: ChangeBus): PartialHandlers {
  const books = libraryRepo(db);
  return {
    'photos.list': async ({ albumId }) =>
      (await db.select<PhotoRow[]>('SELECT * FROM photos WHERE album_id = ? ORDER BY taken_at ASC, created_at ASC', [albumId])).map(toPhoto),

    'photos.albumVideos': async ({ albumId }) =>
      (
        await db.select<Array<{ album_id: string; book_id: string; taken_at: number | null }>>(
          'SELECT album_id, book_id, taken_at FROM photo_album_videos WHERE album_id = ? ORDER BY taken_at ASC',
          [albumId],
        )
      ).map((r) => ({ albumId: r.album_id, bookId: r.book_id, takenAt: r.taken_at })),

    'photos.albumSummary': async ({ albumIds }) => {
      const out: Record<string, { count: number; from: number | null; to: number | null; coverThumbs: string[] }> = {};
      for (const id of albumIds) out[id] = { count: 0, from: null, to: null, coverThumbs: [] };
      if (albumIds.length === 0) return out;
      const m = marks(albumIds.length);
      const stats = await db.select<Array<{ album_id: string; n: number; t_from: number | null; t_to: number | null }>>(
        `SELECT album_id, COUNT(*) AS n, MIN(taken_at) AS t_from, MAX(taken_at) AS t_to
           FROM photos WHERE album_id IN (${m}) GROUP BY album_id`,
        albumIds,
      );
      const covers = await db.select<Array<{ album_id: string; thumb_path: string }>>(
        `SELECT album_id, thumb_path FROM (
           SELECT album_id, thumb_path,
                  ROW_NUMBER() OVER (PARTITION BY album_id ORDER BY taken_at ASC, created_at ASC) AS rn
             FROM photos WHERE album_id IN (${m}) AND thumb_path IS NOT NULL
         ) WHERE rn <= 3 ORDER BY album_id, rn`,
        albumIds,
      );
      for (const s of stats) out[s.album_id] = { ...out[s.album_id]!, count: s.n, from: s.t_from, to: s.t_to };
      for (const c of covers) out[c.album_id]?.coverThumbs.push(c.thumb_path);
      return out;
    },

    'photos.createAlbum': async ({ title, sourceDir }, ctx) => {
      const id = globalThis.crypto.randomUUID();
      await db.execute(
        `INSERT INTO books (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at)
         VALUES (?, ?, ?, '', '', NULL, 'photos', NULL, '[]', ?)`,
        [id, sourceDir ?? `photos://${id}`, title, Date.now()],
      );
      const meta = await books.get(id);
      if (!meta) throw new ApiError('internal', '照片集建好后读不回来');
      bus.publish(ctx.origin, ctx.requestId, [{ entity: 'book', op: 'upsert', key: id, data: meta }]);
      return meta;
    },

    'photos.addVideos': async ({ albumId, videos }) => {
      for (const v of videos) {
        await db.execute('INSERT OR IGNORE INTO photo_album_videos (album_id, book_id, taken_at) VALUES (?, ?, ?)', [albumId, v.bookId, v.takenAt]);
      }
      return null;
    },

    'photos.removeVideos': async ({ albumId, bookIds }) => {
      if (bookIds.length > 0) {
        await db.execute(`DELETE FROM photo_album_videos WHERE album_id = ? AND book_id IN (${marks(bookIds.length)})`, [albumId, ...bookIds]);
      }
      return null;
    },
  };
}
