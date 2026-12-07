/**
 * 主进程外壳的库读写（架构 v2 任务 B5 第 3 步，取代过渡期的 x.sql.* / x.cmd）。
 *
 * 主进程里还留着几件后台活：照片导入 / 清点 / 删除、YouTube 字幕回写、播客与 YouTube 下音频、文字版刷新取数。
 * 它们以前经 x.sql 发任意 SQL，现在每件事一个有名字的内部操作（契约之外，`x.shell.*`，只给 origin = service 的主进程连接），
 * 语句都写死在这里：服务是唯一写入方，主进程拿不到任意 SQL。能用契约操作的（settings.get、books.get、books.savePages）直接用契约。
 */
import { ApiError } from '../../api/protocol.js';
import { bookTextSourceFromDb } from '../../tools/bookText.js';
import type { McpUiLanguage } from '../../tools/types.js';
import type { ExtensionOps } from '../server.js';
import type { Repository } from './repository.js';
import { writeSegments, type Segment } from './transcribe/dashscope.js';

/** 照片一行（导入时插入） */
export interface ShellPhotoRow {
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

/** 照片的文件位置（搬家、删除用） */
export interface ShellPhotoFiles {
  id: string;
  filePath: string;
  thumbPath: string | null;
  sourcePath: string;
  liveVideoPath: string | null;
}

/** 写了 books / photos 这些表：告诉依赖它们的内存状态（wiki 索引）对一下 */
type DbWriteHook = (sql: string, params?: readonly unknown[]) => void;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Args = Record<string, any>;

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v) throw new ApiError('invalid_args', `${name} 必须是非空字符串`);
  return v;
};
const strArray = (v: unknown, name: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new ApiError('invalid_args', `${name} 必须是字符串数组`);
  return v as string[];
};

const PHOTO_INSERT_SQL = `INSERT INTO photos
  (id, album_id, file_path, thumb_path, source_path, file_name, size_bytes, width, height,
   taken_at, lat, lng, camera, live_video_path, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** 一条 SQL 的 IN (?, ?, …) */
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/** 文字版取数能调的几件（BookTextSource 的方法） */
const BOOK_TEXT_METHODS = new Set(['book', 'pages', 'chapters', 'transcript']);

export function createShellOps(repo: Repository, onWrite: DbWriteHook): ExtensionOps {
  const callers = ['service'] as const;
  const db = repo.db;
  const bookText = bookTextSourceFromDb(db);
  return {
    /** 播客 / YouTube 的音频下好了：记在资料上 */
    'x.shell.setMediaPath': {
      callers,
      handler: async (a) => {
        const { bookId, mediaPath } = (a ?? {}) as Args;
        await db.execute('UPDATE books SET media_path = ? WHERE id = ?', [str(mediaPath, 'mediaPath'), str(bookId, 'bookId')]);
        onWrite('UPDATE books', []);
        return null;
      },
    },
    /** 整份逐句转写稿重写（YouTube 字幕那条链路） */
    'x.shell.writeSegments': {
      callers,
      handler: async (a) => {
        const { bookId, segments } = (a ?? {}) as Args;
        if (!Array.isArray(segments)) throw new ApiError('invalid_args', 'segments 必须是数组');
        await writeSegments({ writeBatch: (statements) => repo.executeBatch(statements) }, str(bookId, 'bookId'), segments as Segment[]);
        return null;
      },
    },
    /** 界面清洗后的逐句 clean_text / paragraph，一次事务回写 */
    'x.shell.transcriptCleanup': {
      callers,
      handler: async (a) => {
        const { bookId, updates } = (a ?? {}) as Args;
        const id = str(bookId, 'bookId');
        if (!Array.isArray(updates)) throw new ApiError('invalid_args', 'updates 必须是数组');
        if (updates.length === 0) return null;
        await repo.executeBatch(
          (updates as Array<{ idx: number; cleanText: string; paragraph: number }>).map((u) => ({
            sql: 'UPDATE transcript_segments SET clean_text = ?, paragraph = ? WHERE book_id = ? AND idx = ?',
            params: [u.cleanText, u.paragraph, id, u.idx],
          })),
        );
        return null;
      },
    },
    /** 文字版刷新取数（BookTextSource 的一个方法） */
    'x.shell.bookText': {
      callers,
      handler: async (a) => {
        const { method, bookId, lang } = (a ?? {}) as Args;
        if (!BOOK_TEXT_METHODS.has(method)) throw new ApiError('invalid_args', `未知的取数：${String(method)}`);
        const id = str(bookId, 'bookId');
        if (method === 'transcript') return bookText.transcript(id, (lang === 'en' ? 'en' : 'zh') as McpUiLanguage);
        return (bookText[method as 'book' | 'pages' | 'chapters'])(id);
      },
    },

    // ── 照片 ──
    /** 一批照片落库（一个事务） */
    'x.shell.photos.insert': {
      callers,
      handler: async (a) => {
        const rows = ((a ?? {}) as Args).rows as ShellPhotoRow[] | undefined;
        if (!Array.isArray(rows)) throw new ApiError('invalid_args', 'rows 必须是数组');
        if (rows.length === 0) return null;
        await repo.executeBatch(rows.map((r) => ({
          sql: PHOTO_INSERT_SQL,
          params: [
            r.id, r.albumId, r.filePath, r.thumbPath, r.sourcePath, r.fileName, r.sizeBytes,
            r.width, r.height, r.takenAt, r.lat, r.lng, r.camera, r.liveVideoPath, r.createdAt,
          ],
        })));
        onWrite('INSERT INTO photos', []);
        return null;
      },
    },
    /** 一个照片集（可限定几张）的文件位置，按拍摄时间升序 */
    'x.shell.photos.files': {
      callers,
      handler: async (a) => {
        const { albumId, ids } = (a ?? {}) as Args;
        const album = str(albumId, 'albumId');
        const only = ids === undefined ? null : strArray(ids, 'ids');
        if (only && only.length === 0) return [];
        const rows = await db.select<Array<{ id: string; file_path: string; thumb_path: string | null; source_path: string; live_video_path: string | null }>>(
          `SELECT id, file_path, thumb_path, source_path, live_video_path FROM photos WHERE album_id = ?${only ? ` AND id IN (${marks(only.length)})` : ''}
           ORDER BY taken_at, created_at`,
          [album, ...(only ?? [])],
        );
        return rows.map((r): ShellPhotoFiles => ({
          id: r.id,
          filePath: r.file_path,
          thumbPath: r.thumb_path,
          sourcePath: r.source_path,
          liveVideoPath: r.live_video_path,
        }));
      },
    },
    /** 照片搬了家：改正片 / 实况视频的位置 */
    'x.shell.photos.setPaths': {
      callers,
      handler: async (a) => {
        const { id, filePath, liveVideoPath } = (a ?? {}) as Args;
        const sets: string[] = [];
        const params: unknown[] = [];
        if (filePath !== undefined) (sets.push('file_path = ?'), params.push(str(filePath, 'filePath')));
        if (liveVideoPath !== undefined) (sets.push('live_video_path = ?'), params.push(str(liveVideoPath, 'liveVideoPath')));
        if (sets.length === 0) return null;
        await db.execute(`UPDATE photos SET ${sets.join(', ')} WHERE id = ?`, [...params, str(id, 'id')]);
        return null;
      },
    },
    /** 删照片的库行（文件由主进程删） */
    'x.shell.photos.delete': {
      callers,
      handler: async (a) => {
        const { albumId, ids } = (a ?? {}) as Args;
        const list = strArray(ids, 'ids');
        if (list.length === 0) return 0;
        const out = await db.execute(`DELETE FROM photos WHERE album_id = ? AND id IN (${marks(list.length)})`, [str(albumId, 'albumId'), ...list]);
        onWrite('DELETE FROM photos', []);
        return out.rowsAffected;
      },
    },
    /** 清点导入时查重用：已导入照片的来源路径与「文件名 + 大小」，全部资料的文件路径 */
    'x.shell.photos.scanState': {
      callers,
      handler: async () => {
        const [photos, books] = await Promise.all([
          db.select<Array<{ source_path: string; file_name: string; size_bytes: number }>>('SELECT source_path, file_name, size_bytes FROM photos'),
          db.select<Array<{ file_path: string }>>('SELECT file_path FROM books'),
        ]);
        return {
          photos: photos.map((p) => ({ sourcePath: p.source_path, fileName: p.file_name, sizeBytes: p.size_bytes })),
          bookPaths: books.map((b) => b.file_path),
        };
      },
    },
    /** 按源文件夹找已有的照片集 */
    'x.shell.photos.albumByDir': {
      callers,
      handler: async (a) => {
        const dir = str(((a ?? {}) as Args).dir, 'dir');
        const rows = await db.select<Array<{ id: string }>>("SELECT id FROM books WHERE format = 'photos' AND file_path = ? LIMIT 1", [dir]);
        return rows[0]?.id ?? null;
      },
    },
  };
}

/** 写入流水里当写记的 x.shell.* 操作 */
export const SHELL_WRITE_OPS: ReadonlySet<string> = new Set([
  'x.shell.setMediaPath',
  'x.shell.writeSegments',
  'x.shell.transcriptCleanup',
  'x.shell.photos.insert',
  'x.shell.photos.setPaths',
  'x.shell.photos.delete',
]);

/** 全部 x.shell.* 操作名（停住的服务对它们回原因） */
export const SHELL_OPS: readonly string[] = [
  'x.shell.setMediaPath',
  'x.shell.writeSegments',
  'x.shell.transcriptCleanup',
  'x.shell.bookText',
  'x.shell.photos.insert',
  'x.shell.photos.files',
  'x.shell.photos.setPaths',
  'x.shell.photos.delete',
  'x.shell.photos.scanState',
  'x.shell.photos.albumByDir',
];
