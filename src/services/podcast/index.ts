/**
 * 播客适配器注册表 + 链接分流（BEV-250）。
 *
 * 入口流程：粘链接 →
 *   - 命中「暂不支持的播客平台」（Apple/Spotify 等）→ 抛 UNSUPPORTED_PODCAST_SOURCE，给明确提示
 *   - isPodcastUrl 命中已知适配器（小宇宙 / 标准 RSS·Fireside，仅 URL 判定）→ 走音视频链路
 *   - 都不命中 → probeMediaEpisode 联网探测（页面 <audio>/<video>、RSS enclosure，见 generic.ts），
 *     恰好一个媒体候选才当音视频，否则回落原文章导入（article parser）
 *
 * 架构留好「适配器插槽」：每加一个平台多一个实现，注册到 ADAPTERS 里 genericAdapter 之前。
 */
import type { PodcastAdapter, ResolvedEpisode } from './types';
import { xiaoyuzhouAdapter } from './xiaoyuzhou';
import { directAudioAdapter } from './directAudio';
import { firesideRssAdapter } from './firesideRss';
import { genericAdapter, probeMediaEpisode } from './generic';

export type { PodcastAdapter, ResolvedEpisode } from './types';
export { probeMediaEpisode };
export { isAudioFileUrl } from './directAudio';

/**
 * 已知平台的适配器（仅凭 URL 就能判定）：音频直链最先（它可能托管在 Fireside 等域名上），
 * 小宇宙 host 精确匹配其次，RSS 兜底在后。
 */
const KNOWN_ADAPTERS: PodcastAdapter[] = [directAudioAdapter, xiaoyuzhouAdapter, firesideRssAdapter];
/** 解析顺序：已知适配器 → 通用探测（对任何 http(s) 都 match，必须排最后）。 */
const ADAPTERS: PodcastAdapter[] = [...KNOWN_ADAPTERS, genericAdapter];

/** 暂不支持的播客平台 host 关键字——命中则明确提示「暂不支持」，而非误当文章导入。 */
const UNSUPPORTED_HOSTS = [
  'podcasts.apple.com',
  'open.spotify.com',
  'spotify.com',
  'podcasts.google.com',
  'music.youtube.com',
];

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** 是否为「已知平台的播客单集链接」（仅 URL 判定，不联网；通用探测不在此列）。 */
export function isPodcastUrl(url: string): boolean {
  return KNOWN_ADAPTERS.some(a => a.match(url));
}

/** 是否为「已知但暂不支持的播客平台」链接。 */
export function isUnsupportedPodcastUrl(url: string): boolean {
  const host = hostOf(url);
  return !!host && UNSUPPORTED_HOSTS.some(h => host === h || host.endsWith(`.${h}`));
}

/**
 * 解析单集 → 音频直链 + 元数据（导入后下载、转写前重新解析直链都走这里）。
 * - 命中暂不支持平台：抛 UNSUPPORTED_PODCAST_SOURCE。
 * - 命中已知适配器：调其 resolve；其余 http(s) 链接走通用探测。
 * - 都解析不出：抛 NOT_A_PODCAST（调用方据此回落文章导入）。
 */
export async function resolvePodcastEpisode(url: string): Promise<ResolvedEpisode> {
  if (isUnsupportedPodcastUrl(url)) throw new Error('UNSUPPORTED_PODCAST_SOURCE');
  const adapter = ADAPTERS.find(a => a.match(url));
  if (adapter) return adapter.resolve(url);
  throw new Error('NOT_A_PODCAST');
}
