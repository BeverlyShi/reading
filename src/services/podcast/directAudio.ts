/**
 * 音频直链适配器：链接本身就是一个音频文件（.mp3 / .m4a …），它自己就是一期节目。
 *
 * 订阅里的播客单集收进主题时，条目链接认不出是哪个平台的单集页，就拿音频直链当 source_url
 * （见 feed/saveToLibrary.ts）；转写前「从 source_url 重新解析音频」走到这里，原样返回即可。
 * 仅凭 URL 判定（看路径后缀），不联网——绝不能让通用探测把整个音频文件当网页文本拉下来。
 * 排在其他已知适配器前面：音频可能托管在 *.fireside.fm 这类本来按「单集页」处理的域名上。
 */
import type { PodcastAdapter, ResolvedEpisode } from './types';

const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i;

/** 链接是不是一个音频文件（http(s)、路径以音频后缀结尾；转发跟踪链接里编码过的路径也认） */
export function isAudioFileUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (AUDIO_EXT.test(u.pathname)) return true;
    try {
      return AUDIO_EXT.test(decodeURIComponent(u.pathname));
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}

function fileTitle(u: URL): string {
  const last = u.pathname.split('/').filter(Boolean).pop() ?? '';
  let name = last;
  try { name = decodeURIComponent(last); } catch { /* 原样用 */ }
  return name.replace(AUDIO_EXT, '') || u.hostname;
}

export const directAudioAdapter: PodcastAdapter = {
  id: 'direct-audio',
  match: isAudioFileUrl,

  async resolve(url: string): Promise<ResolvedEpisode> {
    const u = new URL(url);
    return { episodeUrl: url, audioUrl: url, title: fileTitle(u), podcastName: u.hostname.replace(/^www\./, '') };
  },
};
