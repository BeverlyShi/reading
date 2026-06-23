/** 播客适配器共享工具（BEV-250）。 */
import { appFetch } from '../httpClient';

export const PODCAST_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/** GET 一个页面/feed 的文本（带桌面 UA，避开部分站点的 UA 拦截）。 */
export async function fetchText(url: string): Promise<string> {
  const resp = await appFetch(url, { headers: { 'User-Agent': PODCAST_UA } });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.text();
}

/** 解析 `HH:MM:SS` / `MM:SS` / 纯秒数字 → 毫秒。无法解析返回 undefined。 */
export function parseDurationToMs(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10) * 1000; // 纯秒
  const parts = s.split(':').map(p => parseInt(p, 10));
  if (parts.some(n => Number.isNaN(n))) return undefined;
  let sec = 0;
  for (const n of parts) sec = sec * 60 + n;
  return sec * 1000;
}

/** 抓封面图 → base64 dataURL。失败返回 null（封面非关键路径，不阻断导入）。 */
export async function fetchImageAsBase64(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const resp = await appFetch(url, { headers: { 'User-Agent': PODCAST_UA } });
    if (!resp.ok) return null;
    const buf = await resp.arrayBuffer();
    const mime = resp.headers.get('content-type') ?? 'image/jpeg';
    let binary = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return `data:${mime};base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}
