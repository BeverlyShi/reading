/**
 * fileAccess — 主题文件夹里图片和通用文件的打开（主进程实现见 packages/desktop/src/photos/fileAccess.ts）。
 * 非桌面环境下一律拿不到，界面退回图标。
 */

import { invoke } from '@/platform';
import { isTauri } from '@/services/env';

export interface FileInfo {
  size: number;
  mtimeMs: number;
}

export async function imageThumb(path: string): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>('image_thumb', { path }).catch(() => null);
}

export async function imagePreview(path: string): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>('image_preview', { path }).catch(() => null);
}

export async function fileInfo(path: string): Promise<FileInfo | null> {
  if (!isTauri()) return null;
  return invoke<FileInfo | null>('file_info', { path }).catch(() => null);
}

export async function openFileExternally(path: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('open_file_external', { path });
}
