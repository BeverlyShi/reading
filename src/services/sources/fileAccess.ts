/**
 * fileAccess — 主题文件夹里图片和通用文件的打开（主进程实现见 packages/desktop/src/photos/fileAccess.ts）。
 * 非桌面环境下一律拿不到，界面退回图标。
 */

import { invoke } from '@/platform';
import { isDesktop } from '@/services/env';

export interface FileInfo {
  size: number;
  mtimeMs: number;
}

export async function imageThumb(path: string): Promise<string | null> {
  if (!isDesktop()) return null;
  return invoke<string | null>('image_thumb', { path }).catch(() => null);
}

export async function imagePreview(path: string): Promise<string | null> {
  if (!isDesktop()) return null;
  return invoke<string | null>('image_preview', { path }).catch(() => null);
}

/** 给助手看的图：长边缩到 maxEdge 的 JPEG（base64），带原图宽高与 EXIF 拍摄时间；转不了返回 null */
export interface ModelImage {
  mime: string;
  data: string;
  width: number;
  height: number;
  taken?: number;
}

export async function imageForModel(path: string, maxEdge: number): Promise<ModelImage | null> {
  if (!isDesktop()) return null;
  return invoke<ModelImage | null>('image_for_model', { path, maxEdge }).catch(() => null);
}

export async function fileInfo(path: string): Promise<FileInfo | null> {
  if (!isDesktop()) return null;
  return invoke<FileInfo | null>('file_info', { path }).catch(() => null);
}

export async function openFileExternally(path: string): Promise<void> {
  if (!isDesktop()) return;
  await invoke('open_file_external', { path });
}
