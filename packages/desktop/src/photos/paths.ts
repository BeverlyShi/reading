/**
 * photos/paths.ts — 照片集文件在数据目录里的位置。
 *
 *   <数据目录>/photos/<albumId>/<photoId>.<ext>        正片（HEIC/RAW 已转 JPG）
 *   <数据目录>/photos/<albumId>/<photoId>_live.mov     Live Photo 的视频
 *   <数据目录>/photos/<albumId>/thumbs/<photoId>.jpg   缩略图（长边 512）
 */

import path from 'node:path';
import { getAppDataDir } from '@reading/core/paths';

export function photosDir(): string {
  return path.join(getAppDataDir(), 'photos');
}

export function albumDir(albumId: string): string {
  return path.join(photosDir(), albumId);
}

export function thumbsDir(albumId: string): string {
  return path.join(albumDir(albumId), 'thumbs');
}
