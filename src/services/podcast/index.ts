/**
 * 播客适配器注册表 + 链接分流（BEV-250）。
 *
 * 入口流程：粘链接 → isPodcastUrl 判定 →
 *   - 命中支持的适配器 → 走转写链路（resolvePodcastEpisode）
 *   - 命中「暂不支持的播客平台」（Apple/Spotify 等）→ 抛 UNSUPPORTED_PODCAST_SOURCE，给明确提示
 *   - 都不命中 → 回落原文章导入（article parser）
 *
 * v1 只接两个适配器：小宇宙 + 标准 RSS/Fireside（详见各自实现）。架构留好「适配器插槽」，
 * 每加一个平台多一个实现并注册到 ADAPTERS。
 */
import type { PodcastAdapter, ResolvedEpisode } from './types';
import { xiaoyuzhouAdapter } from './xiaoyuzhou';
import { firesideRssAdapter } from './firesideRss';

export type { PodcastAdapter, ResolvedEpisode } from './types';

/** v1 注册的适配器（顺序即优先级：小宇宙 host 精确匹配在前，RSS 兜底在后）。 */
const ADAPTERS: PodcastAdapter[] = [xiaoyuzhouAdapter, firesideRssAdapter];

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

/** 是否为「支持的播客单集链接」（仅 URL 判定，不联网）。 */
export function isPodcastUrl(url: string): boolean {
  return ADAPTERS.some(a => a.match(url));
}

/** 是否为「已知但暂不支持的播客平台」链接。 */
export function isUnsupportedPodcastUrl(url: string): boolean {
  const host = hostOf(url);
  return !!host && UNSUPPORTED_HOSTS.some(h => host === h || host.endsWith(`.${h}`));
}

/**
 * 解析单集 → 音频直链 + 元数据。
 * - 命中支持的适配器：调其 resolve。
 * - 命中暂不支持平台：抛 UNSUPPORTED_PODCAST_SOURCE。
 * - 都不命中：抛 NOT_A_PODCAST（调用方据此回落文章导入）。
 */
export async function resolvePodcastEpisode(url: string): Promise<ResolvedEpisode> {
  const adapter = ADAPTERS.find(a => a.match(url));
  if (adapter) return adapter.resolve(url);
  if (isUnsupportedPodcastUrl(url)) throw new Error('UNSUPPORTED_PODCAST_SOURCE');
  throw new Error('NOT_A_PODCAST');
}
