/**
 * 小宇宙单集适配器（BEV-250）。
 *
 * 实测（2026-06）：小宇宙单集页是 Next.js SSR，**原始 HTML 即含**音频直链——
 * 无需隐藏 WebView（不同于知乎 BEV-201 的 zse-ck 风控页）。两条解析路径：
 *  ① `__NEXT_DATA__` 里的 `props.pageProps.episode`：enclosure.url / media.source.url + title/duration/image；
 *  ② 兜底 `og:audio` / `og:title` / `og:image` meta。
 * 音频是 `media.xyzcdn.net/*.m4a`，mode=PUBLIC、无防盗链，可直接喂 ASR。
 * 付费/私密单集（isPrivateMedia=true 或 payType!=FREE）无公网音频 → 抛错提示。
 */
import type { PodcastAdapter, ResolvedEpisode } from './types';
import { fetchText, fetchImageAsBase64, htmlToPlainText } from './util';

function matchUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)xiaoyuzhoufm\.com$/.test(u.hostname) && /\/episode\/[a-z0-9]+/i.test(u.pathname);
  } catch {
    return false;
  }
}

interface XyzEpisode {
  title?: string;
  duration?: number; // 秒
  image?: string | { picUrl?: string; smallPicUrl?: string };
  enclosure?: { url?: string };
  media?: { source?: { mode?: string; url?: string }; mimeType?: string };
  isPrivateMedia?: boolean;
  payType?: string;
  podcast?: { title?: string; author?: string };
  /** 简介：shownotes 是 HTML（带时间点的话题提示），description 是纯文本摘要 */
  shownotes?: string;
  description?: string;
}

/** 从 SSR HTML 取 __NEXT_DATA__ 里的 episode 对象（结构可能随小宇宙发版变，取不到即返回 null）。 */
function extractFromNextData(html: string): XyzEpisode | null {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    const json = JSON.parse(m[1]);
    const ep = json?.props?.pageProps?.episode;
    return ep && typeof ep === 'object' ? (ep as XyzEpisode) : null;
  } catch {
    return null;
  }
}

function metaContent(html: string, property: string): string | null {
  const re = new RegExp(`<meta[^>]+property=["']${property}["'][^>]+content=["']([^"']+)["']`, 'i');
  const m = html.match(re);
  return m ? m[1] : null;
}

function imageUrlOf(ep: XyzEpisode | null): string | null {
  const img = ep?.image;
  if (!img) return null;
  if (typeof img === 'string') return img;
  return img.picUrl ?? img.smallPicUrl ?? null;
}

export const xiaoyuzhouAdapter: PodcastAdapter = {
  id: 'xiaoyuzhou',
  match: matchUrl,

  async resolve(url: string): Promise<ResolvedEpisode> {
    const html = await fetchText(url);
    const ep = extractFromNextData(html);

    // 付费/私密：无公网音频，直接给明确错误（避免后续 ASR 拉到鉴权页）
    if (ep && (ep.isPrivateMedia === true || (ep.payType && ep.payType !== 'FREE'))) {
      throw new Error('XIAOYUZHOU_PRIVATE_MEDIA');
    }

    const audioUrl =
      ep?.enclosure?.url ??
      ep?.media?.source?.url ??
      metaContent(html, 'og:audio') ??
      '';
    if (!audioUrl) throw new Error('XIAOYUZHOU_AUDIO_NOT_FOUND');

    const title = ep?.title ?? metaContent(html, 'og:title') ?? '未命名单集'; // i18n-exception: 缺省标题写进资料库
    const podcastName = ep?.podcast?.title ?? ep?.podcast?.author ?? '小宇宙'; // i18n-exception: 平台名（品牌），写进资料库
    const durationMs = ep?.duration != null ? ep.duration * 1000 : undefined;
    const coverUrl = imageUrlOf(ep) ?? metaContent(html, 'og:image');
    const coverData = await fetchImageAsBase64(coverUrl);

    const description = htmlToPlainText(ep?.shownotes || ep?.description || metaContent(html, 'og:description') || '') || undefined;

    return { episodeUrl: url, audioUrl, title, podcastName, durationMs, coverData, description };
  },
};
