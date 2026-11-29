/**
 * feed/saveToLibrary.ts — 把一条收件箱条目收录成一份资料（落在未归类）（技术方案 §5.2）。
 *
 * 正文有两条来路，优先级固定：feed 自带的全文（`contentHtml`，入库前已过白名单消毒）直接
 * 用，当作插件导入那种「正文已在手」的 source 喂给 importBook，一次网络都不打；只给摘要的
 * 源才退回按 link 走 Readability 抓全文——与资料导入完全同一条链路，口径不会分叉。
 *
 * 播客与视频先分流（批 3）：正文里有音频链接（a.feed-audio）的是播客单集，落成音视频书——条目链接
 * 是已知平台的单集页（如小宇宙）就按链接导入，否则拿音频直链当来源（转写前从来源重新解析音频，
 * 直链由 directAudio 适配器认）；条目链接是 YouTube 视频的落成音视频资料（bookService.importYouTubeVideo，简介转纯文本）。
 *
 * 外刊的一期（批 4）：条目链接是这一期的 epub / PDF，先下到本地缓存（和点开阅读共用一份），再按本地电子书导入，
 * 书名改成条目标题。
 *
 * 幂等是硬要求：阅读页的「收录」和「一划即收」可能先后打到同一条上，已经 saved 的
 * 直接把旧 bookId 还回去，不重复导入。
 */
import i18n from '@/i18n';
import * as feedRepo from './feedRepo';
import { feedAudioUrl, stripFeedAudio } from './feedMedia';
import { magazineIssueFormat } from './magazineFeeds';
import { canonicalYouTubeUrl, getYouTubeVideoId } from '../youtube';
import { isAudioFileUrl, isPodcastUrl } from '../podcast';
import { htmlToPlainText } from '../podcast/util';
import type { ResolvedEpisode } from '../podcast';
import type { YouTubeVideoInput } from '../bookService';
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

/** 播客单集按已知音频地址导入（bookService.importResolvedPodcastEpisode） */
type ImportEpisodeFn = (episode: ResolvedEpisode, feedId: string) => Promise<{ id: string }>;

/** YouTube 视频按条目里的信息导入（bookService.importYouTubeVideo） */
type ImportYouTubeFn = (video: YouTubeVideoInput, feedId: string) => Promise<{ id: string }>;

export interface SaveToLibraryDeps {
  importBook?: ImportBookFn;
  /** 外刊一期：把电子书文件下到本地（默认 remoteEbook.downloadRemoteEbook，同一期与阅读共用一份缓存） */
  downloadEbook?: (url: string) => Promise<string>;
  /** 外刊一期导入后改书名 / 作者（epub 自带的元数据是生成工具填的，如「TheEconomist.2026.11.28」「Kovid Goyal」） */
  updateBookMeta?: (id: string, data: { title?: string; author?: string; sourceUrl?: string }) => Promise<void>;
  importEpisode?: ImportEpisodeFn;
  importYouTube?: ImportYouTubeFn;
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

/** 怎么收：交给 importBook 的来源，或一期音频地址已知的播客单集；identity 是查重认旧账用的来源地址 */
type SavePlan =
  | { kind: 'source'; source: ParseSource; identity: string }
  | { kind: 'episode'; episode: ResolvedEpisode; identity: string }
  | { kind: 'youtube'; video: YouTubeVideoInput; identity: string }
  | { kind: 'ebook'; url: string; identity: string };

export function planSave(item: FeedItem, feed: Feed): SavePlan {
  // ① 播客单集：落成音视频书（转写要能从 source_url 重新解析出音频）
  const audioUrl = feedAudioUrl(item.contentHtml);
  if (audioUrl) {
    if (item.link && isPodcastUrl(item.link) && !isAudioFileUrl(item.link)) {
      return { kind: 'source', source: { type: 'path', path: item.link }, identity: item.link };
    }
    if (isAudioFileUrl(audioUrl) || !item.link) {
      const notes = item.contentHtml ? htmlToPlainText(stripFeedAudio(item.contentHtml)) : '';
      return {
        kind: 'episode',
        identity: audioUrl,
        episode: {
          episodeUrl: audioUrl,
          audioUrl,
          title: item.title,
          podcastName: feed.title,
          ...(notes ? { description: notes } : {}),
        },
      };
    }
    // 音频地址看不出是音频文件（没有后缀）：按单集页链接导入，由通用探测在页面 / RSS 里找音频
    return { kind: 'source', source: { type: 'path', path: item.link }, identity: item.link };
  }
  // ② YouTube 视频：落成音视频资料（音视频页在线播放、提取文字先拿字幕）。频道名用订阅源名，简介是条目正文。
  //    不能按链接当网页导入：YouTube 页面要跑 JS，Readability 抽不出正文，会报 READABILITY_FAILED。
  const videoId = item.link ? getYouTubeVideoId(item.link) : null;
  if (videoId) {
    return {
      kind: 'youtube',
      identity: canonicalYouTubeUrl(videoId),
      video: {
        videoId,
        title: item.title,
        channel: feed.title,
        ...(item.contentHtml ? { description: item.contentHtml } : {}),
      },
    };
  }
  // ③ 外刊的一期：条目链接就是这一期的 epub / PDF，下到本地按本地电子书导入
  if (magazineIssueFormat(item.link)) {
    return { kind: 'ebook', url: item.link!, identity: item.link! };
  }
  // ④ 其余照旧
  return { kind: 'source', source: buildSource(item, feed), identity: itemPath(item, feed) };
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
        // X 账号订阅的条目（guid 是 x:<推文 id>，见 platformFeeds.parseXStatuses）：正文是整串推文，
        // 照单收下；按推文链接重新抓只拿得到第一条
        ...(item.guid.startsWith('x:') ? { prebuilt: true } : {}),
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
  const plan = planSave(item, feed);

  // bookService 拖着全套解析器（pdfjs 等）一起进来，静态引它会把整条收件箱链路——连带
  // 只读红点的 inboxStore——都绑上这坨东西。真要收录时才现取（模块解析有缓存，不亏）。
  let bookId: string;
  let created = true;
  try {
    if (plan.kind === 'episode') {
      const importEpisode = deps.importEpisode ?? (await import('../bookService')).importResolvedPodcastEpisode;
      bookId = (await importEpisode(plan.episode, feed.id)).id;
    } else if (plan.kind === 'youtube') {
      const importYouTube = deps.importYouTube ?? (await import('../bookService')).importYouTubeVideo;
      bookId = (await importYouTube(plan.video, feed.id)).id;
    } else if (plan.kind === 'ebook') {
      const downloadEbook = deps.downloadEbook ?? (await import('./remoteEbook')).downloadRemoteEbook;
      const path = await downloadEbook(plan.url);
      const importBook = deps.importBook ?? (await import('../bookService')).importBook;
      bookId = (await importBook({ type: 'path', path }, undefined, undefined, undefined, feed.id)).id;
      const updateBookMeta = deps.updateBookMeta ?? (await import('../bookService')).updateBookMeta;
      // 书名用条目标题（「The Economist 2026.11.28」），作者用源名；来源记这一期的下载地址——
      // 在主题里打开时据此认出是外刊、用杂志模式（magazineFeeds.isMagazineIssueBook），重复收录也靠它认回已有那本。
      // 改不动不影响收录
      await updateBookMeta(bookId, { title: item.title, author: feed.title, sourceUrl: plan.url }).catch(err => console.warn('[saveToLibrary] updateBookMeta', err));
    } else {
      const importBook = deps.importBook ?? (await import('../bookService')).importBook;
      bookId = (await importBook(plan.source, undefined, undefined, undefined, feed.id)).id;
    }
  } catch (error) {
    // 这篇早先从别处（插件、手动贴链接）导入过：认下已有那本，条目照样标已收录，
    // 免得用户在收件箱里对着一条「收不进去」的报错干瞪眼。
    if (!(error instanceof Error) || error.message !== 'DUPLICATE') throw error;
    const findBookBySourceUrl = deps.findBookBySourceUrl
      ?? (await import('../bookService')).findBookBySourceUrl;
    const existing = await findBookBySourceUrl(plan.identity);
    if (!existing) throw error;
    bookId = existing.id;
    created = false;
  }

  await markSaved(item.id, bookId);
  return { bookId, created };
}
