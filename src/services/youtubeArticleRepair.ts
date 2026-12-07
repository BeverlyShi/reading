/**
 * youtubeArticleRepair — 存量 YouTube「文章」改成音视频资料（启动时跑一次，完成标记落 settings）。
 *
 * 以前 YouTube 视频导进来是 format='article'（正文只有简介，阅读器上方挂播放器）；现在是 format='transcript'
 * 的音视频资料（见 bookService.importYouTubeVideo）。老的那几条逐条改：
 *   · format 改 transcript；source_url / file_path 改成规范链接（file_path 有 UNIQUE，规范链接已被别的书占着就保留原值）；
 *   · content_raw 里的简介 HTML 转纯文本（音视频页的简介按纯文本显示）；
 *   · reading_progress 里文章阅读器记的 `para:N` 位置清掉（音视频的进度是播放时间，另存）；
 *   · 新布局下文件夹里的 .md 快照按音视频快照重写（页头换成规范链接、正文是来源链接），指纹跟着更新。
 * 全部改完才写完成标记；中途失败的那条下次启动再来（已改过的不再是 article，不会被重复处理）。
 * 跑完调用方重读书库。不是 SQL 迁移：要解析网址、转 HTML，SQL 做不了。
 */
import { getApi } from './api';
import { markMigrationDone, readLegacyRow } from './api/legacySettingsRows';
import { isDesktop } from './env';
import { htmlToPlainText } from './podcast/util';
import { canonicalYouTubeUrl, getYouTubeVideoId } from './youtube';
import type { PlaceableBook } from './sources/sourceFiles';
import { useWikiStore } from '@/stores/wikiStore';

export const YOUTUBE_ARTICLE_REPAIR_KEY = 'youtube_article_to_transcript_done';

/** 修复要看的那几样（契约 BookMeta 的子集） */
export interface RepairBook {
  id: string;
  format: string;
  filePath: string;
  title: string;
  sourceUrl: string | null;
  createdAt: number;
  relPath: string | null;
}

export interface YouTubeArticleRepairPorts {
  /** 全部资料（books.list） */
  listBooks: () => Promise<RepairBook[]>;
  /** 库里原样存的正文（books.storedText）；没有为 null */
  readStoredText: (bookId: string) => Promise<string | null>;
  writeStoredText: (bookId: string, rawText: string) => Promise<void>;
  /** 改成音视频资料（books.patch：format、来源、file_path） */
  markTranscript: (bookId: string, patch: { sourceUrl: string; filePath: string }) => Promise<void>;
  /** 文章阅读器记的 `para:N` 位置清掉（音视频的进度是播放时间，另存） */
  clearParagraphProgress: (bookId: string) => Promise<void>;
  /** 完成标记：读到非空 = 做过了 */
  isDone: () => Promise<boolean>;
  markDone: () => Promise<void>;
  /** 新布局下重写这本书的快照（老布局 / 没落盘的不调） */
  rewriteSnapshot: (book: PlaceableBook, rel: string) => Promise<void>;
  /** 当前 wiki 根且已是新布局；不是返回 null */
  folderRoot: () => string | null;
}

/** 改一轮，返回改过的书 id。已有完成标记直接返回空 */
export async function repairYouTubeArticles(ports: YouTubeArticleRepairPorts): Promise<string[]> {
  if (await ports.isDone()) return [];
  const books = await ports.listBooks();
  const rows = books.filter(b => b.format === 'article' && `${b.sourceUrl ?? ''}${b.filePath}`.includes('youtu'));
  const changed: string[] = [];
  for (const row of rows) {
    const videoId = getYouTubeVideoId(row.sourceUrl) ?? getYouTubeVideoId(row.filePath);
    if (!videoId) continue;
    const url = canonicalYouTubeUrl(videoId);
    // file_path 有 UNIQUE：规范链接已被别的书占着就保留原值
    const taken = books.some(b => b.id !== row.id && b.filePath === url);
    const filePath = taken ? row.filePath : url;

    const raw = await ports.readStoredText(row.id);
    if (raw !== null) await ports.writeStoredText(row.id, htmlToPlainText(raw));
    await ports.markTranscript(row.id, { sourceUrl: url, filePath });
    await ports.clearParagraphProgress(row.id);

    const root = ports.folderRoot();
    if (root && row.relPath) {
      await ports.rewriteSnapshot(
        { id: row.id, title: row.title, format: 'transcript', filePath, createdAt: row.createdAt, sourceUrl: url },
        row.relPath,
      ).catch(err => console.warn('[youtubeArticleRepair] snapshot rewrite failed, skipped:', row.id, err));
    }
    changed.push(row.id);
  }
  await ports.markDone();
  return changed;
}

async function productionPorts(): Promise<YouTubeArticleRepairPorts> {
  const api = getApi();
  const [{ folderLayoutRoot }, { rewriteTranscriptSnapshot }] = await Promise.all([
    import('./sources/bookFolders'),
    import('./sources/sourceFiles'),
  ]);
  return {
    listBooks: () => api.call('books.list', {}),
    readStoredText: id => api.call('books.storedText', { id }),
    writeStoredText: async (id, rawText) => { await api.call('books.setContent', { id, rawText }); },
    markTranscript: async (id, { sourceUrl, filePath }) => {
      await api.call('books.patch', { id, patch: { format: 'transcript', sourceUrl, filePath } });
    },
    clearParagraphProgress: async id => {
      const progress = await api.call('progress.get', { bookId: id });
      if (progress?.position?.startsWith('para:')) await api.call('progress.save', { ...progress, position: null });
    },
    isDone: async () => !!(await readLegacyRow(YOUTUBE_ARTICLE_REPAIR_KEY)),
    markDone: () => markMigrationDone(YOUTUBE_ARTICLE_REPAIR_KEY),
    folderRoot: folderLayoutRoot,
    rewriteSnapshot: (book, rel) => rewriteTranscriptSnapshot(folderLayoutRoot()!, book, rel),
  };
}

/**
 * 启动时跑一次：等 wiki 根读完（快照要按新布局重写），改到了就重读书库、刷新文件树与索引。
 * 返回的函数取消（还没开始就不开始）。失败只记日志，下次启动再来。
 */
export function startYouTubeArticleRepair(onChanged: () => Promise<void> | void): () => void {
  if (!isDesktop()) return () => {};
  let cancelled = false;
  let unsubscribe: (() => void) | null = null;
  const run = () => {
    unsubscribe?.();
    unsubscribe = null;
    if (cancelled) return;
    void (async () => {
      try {
        const changed = await repairYouTubeArticles(await productionPorts());
        if (changed.length > 0 && !cancelled) await onChanged();
      } catch (err) {
        console.warn('[youtubeArticleRepair]', err);
      }
    })();
  };
  if (useWikiStore.getState().rootLoaded) run();
  else unsubscribe = useWikiStore.subscribe(state => { if (state.rootLoaded) run(); });
  return () => {
    cancelled = true;
    unsubscribe?.();
  };
}
