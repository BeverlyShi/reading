/**
 * youtubeEmbed — 探测一条 YouTube 视频允不允许在外站播放。
 *
 * 判据是 oembed 的状态码：401 = 上传者禁止外站嵌入（播放器只会给一屏黑的 Video unavailable），
 * 200 = 允许，其余状态码与网络失败一律算「未知」（null），调用方按不拦处理。
 *
 * Tauri 下走 Rust 命令（前端不直连 YouTube，CSP 不用开口子），web 预览直接 fetch。
 * 结果按 videoId 在内存里缓存到本次会话结束，null 也缓存——探不出来就别反复探。
 */

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '@/services/env';

const cache = new Map<string, boolean | null>();

/** 仅供测试：清掉本次会话的探测结果 */
export function __resetYouTubeEmbedCache(): void {
  cache.clear();
}

async function probe(videoId: string): Promise<boolean | null> {
  if (isTauri()) {
    try {
      return await invoke<boolean>('check_youtube_embeddable', { videoId });
    } catch {
      return null;
    }
  }
  try {
    const url = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
    const response = await fetch(url);
    if (response.status === 401) return false;
    if (response.status === 200) return true;
    return null;
  } catch {
    return null;
  }
}

/** true = 可嵌入，false = 上传者禁止外站播放，null = 未知（不拦） */
export async function checkYouTubeEmbeddable(videoId: string): Promise<boolean | null> {
  const cached = cache.get(videoId);
  if (cached !== undefined) return cached;
  const result = await probe(videoId);
  cache.set(videoId, result);
  return result;
}
