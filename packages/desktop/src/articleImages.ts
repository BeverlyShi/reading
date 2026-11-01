/**
 * articleImages.ts — 文章图片本地化的下载端（原 src-tauri/src/article_images.rs）。
 *
 * 只做「把一张外链图片抓到本地」：HTML 解析、src 改写、写库都在界面（articleImageService.ts）。
 * 走主进程是因为防盗链图床（微信 mmbiz 等）按 Referer 放行，界面里的 fetch 设不了 Referer。
 *
 * 落盘位置 <数据目录>/article_images/<destDir>/<文件名>，destDir 一般是 book_id；同名已存在就直接
 * 返回旧路径（幂等，补跑不重下）。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { articleImagesDir } from '@reading/core/paths';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';

const DOWNLOAD_TIMEOUT_MS = 15_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** 路径分段消毒：只留字母数字与 -_.，其余换成 _，顺带掐掉 .. 穿越 */
export function sanitizeComponent(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9\-_.]/g, '_').replace(/^\.+|\.+$/g, '');
  return cleaned || 'unnamed';
}

const EXT: Record<string, string> = {
  jpg: 'jpg',
  jpeg: 'jpg',
  png: 'png',
  gif: 'gif',
  webp: 'webp',
  avif: 'avif',
  bmp: 'bmp',
  svg: 'svg',
};

function normalizeExt(ext: string): string | null {
  return EXT[ext.replace(/^\./, '').toLowerCase()] ?? null;
}

function extFromContentType(ct: string): string | null {
  const main = ct.split(';')[0].trim().toLowerCase();
  if (!main.startsWith('image/')) return null;
  const sub = main.slice('image/'.length);
  return normalizeExt(sub === 'svg+xml' ? 'svg' : sub);
}

/** 扩展名：文件名自带的优先，否则看 Content-Type，都认不出就 img（浏览器会嗅探真实内容） */
export function pickExtension(fileName: string, contentType: string): string {
  const dot = fileName.lastIndexOf('.');
  const own = dot > 0 ? normalizeExt(fileName.slice(dot + 1)) : null;
  return own ?? extFromContentType(contentType) ?? 'img';
}

export function fileStem(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot > 0 && normalizeExt(fileName.slice(dot + 1))) return fileName.slice(0, dot);
  return fileName;
}

async function findExisting(dir: string, stem: string): Promise<string | null> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return null;
  }
  for (const name of names) {
    if (path.parse(name).name !== stem) continue;
    const full = path.join(dir, name);
    const stat = await fs.stat(full).catch(() => null);
    if (stat && stat.size > 0) return full;
  }
  return null;
}

registerCommand('download_article_image', async a => {
  const url = String(a.url ?? '');
  if (!/^https?:\/\//i.test(url.trim())) throw new Error(tr(`不支持的图片地址: ${url}`, `Unsupported image URL: ${url}`));
  const dir = path.join(articleImagesDir(), sanitizeComponent(String(a.destDir ?? '')));
  await fs.mkdir(dir, { recursive: true });
  const safeName = sanitizeComponent(String(a.fileName ?? ''));
  const stem = fileStem(safeName);
  const existing = await findExisting(dir, stem);
  if (existing) return existing;

  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  const referer = String(a.referer ?? '').trim();
  if (referer) headers.Referer = referer;
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  } catch (e) {
    throw new Error(tr(`下载图片失败: ${(e as Error).message}`, `Failed to download image: ${(e as Error).message}`));
  }
  if (!res.ok) throw new Error(tr(`下载图片失败：HTTP ${res.status}`, `Failed to download image: HTTP ${res.status}`));
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length === 0) throw new Error(tr('图片内容为空', 'Image is empty'));
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(tr(`图片过大: ${bytes.length} 字节`, `Image too large: ${bytes.length} bytes`));
  const out = path.join(dir, `${stem}.${pickExtension(safeName, res.headers.get('content-type') ?? '')}`);
  await fs.writeFile(out, bytes);
  return out;
});

/** 删一本书时清掉它本地化的图片（<数据目录>/article_images/<book_id>/）；只认单段目录名，越界一律不碰 */
registerCommand('remove_article_images', async a => {
  const bookId = String(a.bookId ?? '');
  if (!bookId || sanitizeComponent(bookId) !== bookId) return;
  const root = path.resolve(articleImagesDir());
  const target = path.resolve(root, bookId);
  if (path.dirname(target) !== root) return;
  await fs.rm(target, { recursive: true, force: true });
});
