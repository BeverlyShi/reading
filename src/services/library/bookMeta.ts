/**
 * 契约形状（BookMeta / ReadingProgress，见 @reading/core/api）↔ 界面老形状（types/book 的 Book / BookProgress）。
 *
 * 书库读写走 getApi() 之后（任务 16b），界面拿到的是契约形状；书库 store、实体缓存与各页面仍用 Book，
 * 在这里一处换算。Book 上的封面、目录不在 BookMeta 里（books.cover / books.toc 单取），合并时沿用旧值。
 */
import type { BookMeta, ReadingProgress } from '@reading/core/api';
import type { Book, BookProgress, TocItem } from '@/types/book';

/** BookProgress（界面老形状）→ 契约 ReadingProgress（百分比夹到 0–100） */
export function toReadingProgress(bookId: string, p: BookProgress): ReadingProgress {
  return {
    bookId,
    progressPercent: Math.max(0, Math.min(100, Number.isFinite(p.progressPercent) ? p.progressPercent : 0)),
    currentChapter: p.currentChapter ?? null,
    lastReadAt: p.lastReadAt ?? null,
    position: p.cfiPosition ?? null,
  };
}

/** ReadingProgress → BookProgress */
export function toBookProgress(p: ReadingProgress): BookProgress {
  return {
    progressPercent: p.progressPercent,
    currentChapter: p.currentChapter ?? undefined,
    lastReadAt: p.lastReadAt ?? undefined,
    cfiPosition: p.position ?? undefined,
  };
}

/** books.cover 的结果 → <img src> 能直接用的 data URL（老数据不是 data URL 的原样还回去） */
export function coverToDataUrl(cover: { mime: string; data: string } | null): string | undefined {
  if (!cover) return undefined;
  return cover.mime ? `data:${cover.mime};base64,${cover.data}` : cover.data;
}

/**
 * BookMeta → Book（与以前 bookService.toBook 逐字段同口径）：null 一律换成 undefined；
 * topicSource 没有记录按 'ai'；transcriptReady 只对音视频给。
 */
export function metaToBook(
  meta: BookMeta,
  extra: { coverData?: string; toc?: TocItem[]; progress?: ReadingProgress | null } = {},
): Book {
  return {
    id: meta.id,
    filePath: meta.filePath,
    title: meta.title,
    author: meta.author,
    language: meta.language,
    coverData: extra.coverData,
    format: meta.format,
    mediaPath: meta.mediaPath ?? undefined,
    sourceUrl: meta.sourceUrl ?? undefined,
    totalChars: meta.totalChars ?? undefined,
    toc: extra.toc,
    createdAt: meta.createdAt,
    aiSummary: meta.aiSummary ?? undefined,
    tags: meta.tags,
    topicId: meta.topicId ?? null,
    topicSource: meta.topicSource === 'user' ? 'user' : 'ai',
    firstOpenedAt: meta.firstOpenedAt ?? null,
    relPath: meta.relPath ?? undefined,
    fileHash: meta.fileHash ?? undefined,
    ...(meta.format === 'transcript' ? { transcriptReady: meta.transcriptReady } : {}),
    progress: extra.progress ? toBookProgress(extra.progress) : undefined,
  };
}

/** 两本书的元数据相同（进度以外的字段逐个比；数组按内容比；没有的键与 undefined 等同） */
export function sameBookMeta(a: object, b: object): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (key === 'progress') continue;
    const x = (a as Record<string, unknown>)[key];
    const y = (b as Record<string, unknown>)[key];
    if (x === y) continue;
    if (Array.isArray(x) && Array.isArray(y) && JSON.stringify(x) === JSON.stringify(y)) continue;
    return false;
  }
  return true;
}

/**
 * 服务推来的 book upsert 合进界面已有的那本：元数据以服务为准，封面、目录、进度快照沿用旧值
 * （服务说没封面了才清掉封面）。合完和旧的一样就还回旧对象，按条目订阅的组件不重渲。
 */
export function mergeBookMeta<T extends Omit<Book, 'progress'>>(existing: T | undefined, meta: BookMeta): T {
  const fresh = metaToBook(meta);
  delete (fresh as Partial<Book>).progress;
  const next = {
    ...(existing ?? {}),
    ...fresh,
    coverData: meta.hasCover ? existing?.coverData : undefined,
    toc: existing?.toc,
  } as unknown as T;
  return existing && sameBookMeta(existing, next) ? existing : next;
}
