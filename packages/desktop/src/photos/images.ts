/**
 * photos/images.ts — 正片落盘与缩略图。
 *
 * mac 用系统 /usr/bin/sips：HEIC / RAW（以及浏览器显示不了的 TIFF）转 JPG、长边 512 的缩略图。sips 保留
 * EXIF 朝向，浏览器显示时会自动转正，这里不再手动旋转。不用转换的格式正片直接复制。
 * 其他平台没有 sips：正片照样复制，缩略图用 Electron nativeImage 缩（只认 JPG / PNG / WebP 等），
 * 缩不了不报错，thumb_path 记 NULL。
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { nativeImage } from 'electron';

const SIPS = '/usr/bin/sips';
const THUMB_LONG_EDGE = 512;
const THUMB_JPEG_QUALITY = 82;
/** 同时处理几张 */
export const IMAGE_CONCURRENCY = 4;

export function sips(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(SIPS, args, { maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`sips: ${String(stderr).trim() || err.message}`));
      else resolve(String(stdout));
    });
  });
}

/** 简单的 worker 池：最多 limit 个任务同时跑，按输入顺序取活 */
export async function runPool<T>(items: T[], limit: number, worker: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  });
  await Promise.all(lanes);
}

async function thumbWithNativeImage(src: string, destThumb: string): Promise<boolean> {
  try {
    const img = nativeImage.createFromPath(src);
    if (img.isEmpty()) return false;
    const { width, height } = img.getSize();
    const resized = width >= height
      ? img.resize({ width: Math.min(THUMB_LONG_EDGE, width), quality: 'good' })
      : img.resize({ height: Math.min(THUMB_LONG_EDGE, height), quality: 'good' });
    await fs.writeFile(destThumb, resized.toJPEG(THUMB_JPEG_QUALITY));
    return true;
  } catch {
    return false;
  }
}

/**
 * 写正片与缩略图。正片失败抛错（这张算导入失败）；缩略图失败返回 thumb: false，不抛。
 */
export async function convertAndThumb(
  src: string,
  destFull: string,
  destThumb: string,
  opts: { convertToJpeg: boolean },
): Promise<{ thumb: boolean }> {
  if (process.platform === 'darwin') {
    if (opts.convertToJpeg) await sips(['-s', 'format', 'jpeg', src, '--out', destFull]);
    else await fs.copyFile(src, destFull);
    try {
      await sips(['-s', 'format', 'jpeg', '-Z', String(THUMB_LONG_EDGE), src, '--out', destThumb]);
      return { thumb: true };
    } catch {
      return { thumb: false };
    }
  }
  await fs.copyFile(src, destFull);
  return { thumb: await thumbWithNativeImage(src, destThumb) };
}
