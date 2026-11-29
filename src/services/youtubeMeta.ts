/**
 * youtubeMeta — 导入 YouTube 视频时补标题、频道、简介、封面（都是尽力而为，拿不到不拦导入）。
 *
 * 标题与频道走 oEmbed（官方公开接口，不用登录，最稳）；简介 oEmbed 没有，读视频页里
 * ytInitialPlayerResponse 的 shortDescription（全文，带章节时间点），读不到退回页面的 description meta（只有开头一截）。
 * 封面用 i.ytimg.com 的固定缩略图。
 */
import { appFetch } from './httpClient';
import { fetchImageAsBase64, PODCAST_UA } from './podcast/util';

export interface YouTubeVideoMeta {
  title?: string;
  channel?: string;
  description?: string;
}

/** 联网等多久：补元信息不该把导入拖住 */
const META_TIMEOUT_MS = 8000;

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

function timed(init: RequestInit = {}): RequestInit {
  return { ...init, signal: AbortSignal.timeout(META_TIMEOUT_MS) };
}

async function oEmbed(videoId: string, fetchFn: FetchFn): Promise<Pick<YouTubeVideoMeta, 'title' | 'channel'>> {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
    const res = await fetchFn(url, timed());
    if (!res.ok) return {};
    const data = await res.json() as { title?: unknown; author_name?: unknown };
    return {
      ...(typeof data.title === 'string' && data.title.trim() ? { title: data.title.trim() } : {}),
      ...(typeof data.author_name === 'string' && data.author_name.trim() ? { channel: data.author_name.trim() } : {}),
    };
  } catch {
    return {};
  }
}

function decodeHtmlAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

/** 视频页 HTML 里的简介：先找播放器数据里的全文，再退回 description meta；都没有返回空串 */
export function parseWatchPageDescription(html: string): string {
  const m = /"shortDescription":("(?:[^"\\]|\\.)*")/.exec(html);
  if (m) {
    try {
      const text = JSON.parse(m[1]) as string;
      if (text.trim()) return text.trim();
    } catch { /* 退回 meta */ }
  }
  const meta = /<meta\s+(?:name|property)="(?:og:)?description"\s+content="([^"]*)"/i.exec(html);
  return meta ? decodeHtmlAttr(meta[1]).trim() : '';
}

async function pageDescription(videoId: string, fetchFn: FetchFn): Promise<string> {
  try {
    const res = await fetchFn(`https://www.youtube.com/watch?v=${videoId}`, timed({ headers: { 'User-Agent': PODCAST_UA } }));
    if (!res.ok) return '';
    return parseWatchPageDescription(await res.text());
  } catch {
    return '';
  }
}

/** 补元信息：need 里列的才去拿（订阅条目自带标题简介，只补频道之类） */
export async function fetchYouTubeMeta(
  videoId: string,
  need: { title?: boolean; channel?: boolean; description?: boolean },
  fetchFn: FetchFn = appFetch,
): Promise<YouTubeVideoMeta> {
  const [embed, description] = await Promise.all([
    need.title || need.channel ? oEmbed(videoId, fetchFn) : Promise.resolve({} as Pick<YouTubeVideoMeta, 'title' | 'channel'>),
    need.description ? pageDescription(videoId, fetchFn) : Promise.resolve(''),
  ]);
  return { ...embed, ...(description ? { description } : {}) };
}

/** 封面：hqdefault 每个视频都有（480×360）；拿不到返回 null */
export function fetchYouTubeCover(videoId: string): Promise<string | null> {
  return fetchImageAsBase64(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
}
