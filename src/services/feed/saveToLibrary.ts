/**
 * feed/saveToLibrary.ts — 把一条收件箱条目收录成一份资料（落在未归类）（技术方案 §5.2）。
 *
 * 正文有两条来路，优先级固定：feed 自带的全文（`contentHtml`，入库前已过白名单消毒）直接
 * 用，当作插件导入那种「正文已在手」的 source 喂给 importBook，一次网络都不打；只给摘要的
 * 源才退回按 link 走 Readability 抓全文——与资料导入完全同一条链路，口径不会分叉。
 *
 * 幂等是硬要求：阅读页的「收录」和「一划即收」可能先后打到同一条上，已经 saved 的
 * 直接把旧 bookId 还回去，不重复导入。
 */
import i18n from '@/i18n';
import * as feedRepo from './feedRepo';
import type { ParseSource } from '../parsers/base';
import type { Feed, FeedItem } from './types';

/** 只用到 importBook 的「给什么源 + 记哪个 feed」这一面，其余回调这里一律不传。 */
type ImportBookFn = (
  source: ParseSource,
  onStatsReady: undefined,
  onDeepParseError: undefined,
  onLightweightAiDone: undefined,
  feedId: string,
) => Promise<{ id: string }>;

export interface SaveToLibraryDeps {
  importBook?: ImportBookFn;
  findBookBySourceUrl?: (url: string) => Promise<{ id: string } | null>;
  markSaved?: (itemId: string, bookId: string) => Promise<void>;
}

export interface SaveToLibraryResult {
  bookId: string;
  /** 这一次真的新建了一份资料（撤销收录只对它成立；认下旧账的不能删）。 */
  created: boolean;
}

/**
 * 条目在库里的身份是它的原文地址；link 缺失（不少 feed 全文源不给 link）时用
 * 「源地址 # guid」顶上，保证同一条重复收录仍能被 importBook 的 file_path 查重挡住。
 */
function itemPath(item: FeedItem, feed: Feed): string {
  return item.link ?? `${feed.url}#${encodeURIComponent(item.guid)}`;
}

function buildSource(item: FeedItem, feed: Feed): ParseSource {
  const path = itemPath(item, feed);
  if (item.contentHtml) {
    return {
      type: 'extension',
      path,
      extensionPayload: {
        url: path,
        title: item.title,
        html: item.contentHtml,
        siteName: feed.title,
        ...(item.publishedAt != null ? { capturedAt: item.publishedAt } : {}),
      },
    };
  }
  if (!item.link) throw new Error(i18n.t('feeds:errors.noContentNoLink'));
  return { type: 'path', path: item.link };
}

export async function saveToLibrary(
  item: FeedItem,
  feed: Feed,
  deps: SaveToLibraryDeps = {},
): Promise<SaveToLibraryResult> {
  // 已经收过：直接还旧账，不再走一遍导入（阅读页两个入口可能先后打到同一条）
  if (item.status === 'saved' && item.savedBookId) return { bookId: item.savedBookId, created: false };

  const markSaved = deps.markSaved ?? feedRepo.markSaved;
  const source = buildSource(item, feed);

  // bookService 拖着全套解析器（pdfjs 等）一起进来，静态引它会把整条收件箱链路——连带
  // 只读红点的 inboxStore——都绑上这坨东西。真要收录时才现取（模块解析有缓存，不亏）。
  let bookId: string;
  let created = true;
  try {
    const importBook = deps.importBook ?? (await import('../bookService')).importBook;
    const book = await importBook(source, undefined, undefined, undefined, feed.id);
    bookId = book.id;
  } catch (error) {
    // 这篇早先从别处（插件、手动贴链接）导入过：认下已有那本，条目照样标已收录，
    // 免得用户在收件箱里对着一条「收不进去」的报错干瞪眼。
    if (!(error instanceof Error) || error.message !== 'DUPLICATE') throw error;
    const findBookBySourceUrl = deps.findBookBySourceUrl
      ?? (await import('../bookService')).findBookBySourceUrl;
    const existing = await findBookBySourceUrl(itemPath(item, feed));
    if (!existing) throw error;
    bookId = existing.id;
    created = false;
  }

  await markSaved(item.id, bookId);
  return { bookId, created };
}
