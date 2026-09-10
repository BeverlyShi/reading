/**
 * feed/fetchFavicon.ts — 把源站的小图标抓下来存成 data URL（技术方案 §5.5）。
 *
 * 存 data URL 而不是存地址：左栏每次渲染都去人家站上取一张图既慢又暴露行踪，图标又小
 * （限 64KB，超了就当没有），一次抓完躺在库里最省事。
 *
 * 抓不到不是错——UI 早有首字母头像兜底，所以全程吞异常，只返回 null。
 */
import { appFetch } from '../httpClient';

/** 超过这个大小的不要：favicon 正常几 KB，几百 KB 的多半是被当成整张首图返回了。 */
const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 8000;

type FetchImpl = typeof appFetch;

function isImage(contentType: string): boolean {
  return /^image\//i.test(contentType) || /icon/i.test(contentType);
}

function toDataUrl(bytes: Uint8Array, contentType: string): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const mime = isImage(contentType) ? contentType.split(';')[0].trim() : 'image/x-icon';
  return `data:${mime};base64,${btoa(binary)}`;
}

/**
 * 优先用发现阶段拿到的 iconUrl，没有就按站点根探 `/favicon.ico`。
 * 两个地址都没有（连站点地址都不知道）时直接返回 null，不瞎猜。
 */
export async function fetchFavicon(
  iconUrl: string | null | undefined,
  siteUrl?: string | null,
  fetchImpl: FetchImpl = appFetch,
): Promise<string | null> {
  const candidates: string[] = [];
  if (iconUrl) candidates.push(iconUrl);
  if (siteUrl) {
    try {
      candidates.push(new URL('/favicon.ico', siteUrl).toString());
    } catch { /* 站点地址畸形就少一个候选，不影响前一个 */ }
  }

  for (const url of candidates) {
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'Wenji/1.0' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const buffer = await res.arrayBuffer();
      if (!buffer.byteLength || buffer.byteLength > MAX_BYTES) continue;
      return toDataUrl(new Uint8Array(buffer), res.headers.get('content-type') ?? '');
    } catch {
      /* 单个候选失败就试下一个；都失败留空，UI 用首字母头像 */
    }
  }
  return null;
}
