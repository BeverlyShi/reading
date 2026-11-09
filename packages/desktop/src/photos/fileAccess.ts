/**
 * photos/fileAccess.ts — 主题文件夹里图片和通用文件的打开：左栏缩略图、预览图、给助手看的图、文件信息、用系统应用打开。
 *
 * 图片的原文件一律不动。缩略图和浏览器显示不了的格式（HEIC、RAW、TIFF）转出来的预览图放在
 * <数据目录>/photos/file-cache/，按路径 + 大小 + 修改时间命名，文件一改自然换一份。
 * mac 用系统 sips；其他平台用 Electron nativeImage，转不了就返回 null，界面退回图标。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nativeImage, shell } from 'electron';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from '../commands';
import { readPhotoMeta } from './exif';
import { IMAGE_CONCURRENCY, sips } from './images';
import { photosDir, wikiRootFromDb } from './paths';

const THUMB_EDGE = 64;
const WEB_IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.bmp', '.svg']);

function cacheDir(): string {
  return path.join(photosDir(), 'file-cache');
}

/** 同时最多转几张：左栏一次露出几十行，别一口气起几十个 sips */
let running = 0;
const waiting: Array<() => void> = [];
async function limited<T>(job: () => Promise<T>): Promise<T> {
  if (running >= IMAGE_CONCURRENCY) await new Promise<void>(resolve => waiting.push(resolve));
  running++;
  try {
    return await job();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

async function cachedPath(src: string, kind: string): Promise<{ dest: string; ready: boolean } | null> {
  const st = await fs.stat(src).catch(() => null);
  if (!st?.isFile()) return null;
  const key = createHash('sha1').update(`${src}\0${st.size}\0${st.mtimeMs}\0${kind}`).digest('hex');
  const dest = path.join(cacheDir(), `${key}.jpg`);
  const ready = await fs.access(dest).then(() => true, () => false);
  if (!ready) await fs.mkdir(cacheDir(), { recursive: true });
  return { dest, ready };
}

async function convert(src: string, dest: string, longEdge: number | null): Promise<boolean> {
  try {
    if (process.platform === 'darwin') {
      await sips(['-s', 'format', 'jpeg', ...(longEdge ? ['-Z', String(longEdge)] : []), src, '--out', dest]);
      return true;
    }
    const img = nativeImage.createFromPath(src);
    if (img.isEmpty()) return false;
    const { width, height } = img.getSize();
    const out = !longEdge ? img : width >= height ? img.resize({ width: Math.min(longEdge, width) }) : img.resize({ height: Math.min(longEdge, height) });
    await fs.writeFile(dest, out.toJPEG(82));
    return true;
  } catch {
    return false;
  }
}

/** 左栏缩略图的路径；转不了返回 null */
export function imageThumb(src: string): Promise<string | null> {
  return limited(async () => {
    const cached = await cachedPath(src, 'thumb');
    if (!cached) return null;
    if (cached.ready) return cached.dest;
    return (await convert(src, cached.dest, THUMB_EDGE)) ? cached.dest : null;
  });
}

/** 预览用的路径：浏览器能直接显示的就是原文件，其余转一张放缓存；转不了返回 null */
export function imagePreview(src: string): Promise<string | null> {
  if (WEB_IMAGE_EXT.has(path.extname(src).toLowerCase())) return Promise.resolve(src);
  return limited(async () => {
    const cached = await cachedPath(src, 'preview');
    if (!cached) return null;
    if (cached.ready) return cached.dest;
    return (await convert(src, cached.dest, null)) ? cached.dest : null;
  });
}

/** 给助手看的图：长边缩到这个范围里（工具传 1024） */
const MODEL_EDGE_MIN = 64;
const MODEL_EDGE_MAX = 2048;

export interface ModelImage {
  mime: string;
  /** JPEG 的 base64 */
  data: string;
  /** 原图显示方向的宽高（EXIF / sips 量不到就用转出来那张的） */
  width: number;
  height: number;
  /** EXIF 拍摄时间（毫秒）；没有 EXIF 时间就不给（不拿文件修改时间充数） */
  taken?: number;
}

/**
 * 给助手看的图（browse_topics read 图片资料）：转成 JPEG、长边缩到 maxEdge（比它小的不放大），
 * 转好的那张放缓存（同预览图），返回 base64。HEIC 等格式同预览图一样靠 sips / nativeImage 转；转不了返回 null
 */
export function imageForModel(src: string, maxEdge: number): Promise<ModelImage | null> {
  const edge = Math.min(MODEL_EDGE_MAX, Math.max(MODEL_EDGE_MIN, Math.round(maxEdge) || 1024));
  return limited(async () => {
    const cached = await cachedPath(src, `model-${edge}`);
    if (!cached) return null;
    // 拍摄时间缺省本该取 mtime，传 NaN 让它缺省成 NaN，就分得出「EXIF 里没有」
    const meta = await readPhotoMeta(src, Number.NaN);
    const small = meta.width != null && meta.height != null && Math.max(meta.width, meta.height) <= edge;
    if (!cached.ready && !(await convert(src, cached.dest, small ? null : edge))) return null;
    const bytes = await fs.readFile(cached.dest).catch(() => null);
    if (!bytes?.length) return null;
    const shown = nativeImage.createFromBuffer(bytes).getSize();
    return {
      mime: 'image/jpeg',
      data: bytes.toString('base64'),
      width: meta.width ?? shown.width,
      height: meta.height ?? shown.height,
      ...(Number.isFinite(meta.takenAt) ? { taken: meta.takenAt } : {}),
    };
  });
}

function absolute(a: { path?: unknown }): string {
  const file = String(a.path ?? '');
  if (!path.isAbsolute(file)) throw new Error(tr(`不是绝对路径：${file}`, `Not an absolute path: ${file}`));
  return file;
}

registerCommand('image_thumb', a => imageThumb(absolute(a)));
registerCommand('image_preview', a => imagePreview(absolute(a)));
registerCommand('image_for_model', a => imageForModel(absolute(a), Number(a.maxEdge)));
registerCommand('file_info', async a => {
  const st = await fs.stat(absolute(a)).catch(() => null);
  return st?.isFile() ? { size: st.size, mtimeMs: Math.round(st.mtimeMs) } : null;
});
// 用系统应用打开：只放行 wiki 里的文件，界面传错路径也打不开别处的东西
registerCommand('open_file_external', async a => {
  const file = absolute(a);
  const root = await wikiRootFromDb();
  const rel = root ? path.relative(await fs.realpath(root), await fs.realpath(file)) : '..';
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(tr('只能打开知识库里的文件', 'Can only open files in the wiki'));
  const error = await shell.openPath(file);
  if (error) throw new Error(error);
});
