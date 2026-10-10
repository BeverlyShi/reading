/**
 * articleImageService.ts — 文章图片本地化（插件导入批次 3）
 *
 * 插件存下来的正文里图片全是外链，图床防盗链一变、原文一删就开天窗。这里在入库后
 * 异步把图片抓到本地并改写 src，失败的那张保留原外链降级——本地化是「让阅读更稳」，
 * 不该反过来把文章弄坏。
 *
 * 下载走 Rust（article_images::download_article_image）：防盗链图床要按 Referer 放行，
 * 而浏览器不允许 JS 自定义 Referer 头。
 *
 * 补跑不用状态表：「正文里还有没有 http(s) 外链 img」本身就是天然判据，ArticleReader
 * 打开时看一眼，有残留就再跑一次（下载侧幂等，已下过的图不会重下）。
 */

import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import { getContentRawText } from './contentRawService';
import { updateArticleRawText } from './bookService';

// 模块级防重：同一本书同一时刻只跑一份（入库触发 + 打开阅读器补跑可能撞上）
const localizing = new Set<string>();

/** 是否是需要本地化的外链图片（data:/asset: 等已就地或已本地化的跳过） */
function isRemoteImage(src: string | null): src is string {
  return !!src && /^https?:\/\//i.test(src.trim());
}

/** 提取正文里所有待本地化的图片地址（去重，保持出现顺序） */
export function extractRemoteImageUrls(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const urls: string[] = [];
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = img.getAttribute('src');
    if (isRemoteImage(src) && !urls.includes(src.trim())) urls.push(src.trim());
  }
  return urls;
}

/** 正文里是否还有外链图片（ArticleReader 判断要不要补跑） */
export function hasRemoteImages(html: string): boolean {
  if (!html.includes('<img')) return false;
  return extractRemoteImageUrls(html).length > 0;
}

/**
 * 按 URL 算文件名（FNV-1a + djb2 双哈希拼 16 位 hex，够本地去重用），带得出扩展名时
 * 附上——附不上也没关系，Rust 侧会按响应 Content-Type 定扩展名。
 */
export function imageFileName(url: string): string {
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    fnv = Math.imul(fnv ^ c, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) + c) >>> 0;
  }
  const stem = fnv.toString(16).padStart(8, '0') + djb.toString(16).padStart(8, '0');
  const ext = url.split(/[?#]/)[0].match(/\.(jpe?g|png|gif|webp|avif|bmp|svg)$/i);
  return ext ? `${stem}.${ext[1].toLowerCase()}` : stem;
}

/**
 * 把一本书正文里的外链图片下载到本地并改写 src。全部失败则不写库；只要有一张成功就
 * 把改写后的 HTML 写回 raw_text——只动 src、不动文字，故**不触发重索引**。
 */
export async function localizeArticleImages(bookId: string, sourceUrl?: string): Promise<number> {
  if (!isTauri() || !bookId || localizing.has(bookId)) return 0;
  localizing.add(bookId);
  try {
    const raw = await getContentRawText(bookId);
    if (!raw || !raw.includes('<img')) return 0;

    const doc = new DOMParser().parseFromString(raw, 'text/html');
    const imgs = Array.from(doc.querySelectorAll('img')).filter(img =>
      isRemoteImage(img.getAttribute('src')),
    );
    if (imgs.length === 0) return 0;

    // 串行下载：一篇长文几十张图，并发打过去容易被图床限流，也没必要抢这点时间。
    // 同一 URL 在正文里重复出现时只下一次（'' 表示这张下载失败，保留原外链）。
    const resolved = new Map<string, string>();
    for (const img of imgs) {
      const src = (img.getAttribute('src') ?? '').trim();
      if (!resolved.has(src)) {
        let local = '';
        try {
          const path = await invoke<string>('download_article_image', {
            url: src,
            referer: sourceUrl ?? '',
            destDir: bookId,
            fileName: imageFileName(src),
          });
          local = convertFileSrc(path);
        } catch (err) {
          console.warn('[articleImage] image download failed, keeping remote URL:', src, err);
        }
        resolved.set(src, local);
      }
      const local = resolved.get(src);
      if (local) img.setAttribute('src', local);
    }

    const succeeded = Array.from(resolved.values()).filter(Boolean).length;
    if (succeeded === 0) return 0;
    await updateArticleRawText(bookId, doc.body.innerHTML);
    console.log(`[articleImage] localized ${succeeded}/${resolved.size} images (book ${bookId})`);
    return succeeded;
  } catch (err) {
    console.error('[articleImage] localization failed:', err);
    return 0;
  } finally {
    localizing.delete(bookId);
  }
}
