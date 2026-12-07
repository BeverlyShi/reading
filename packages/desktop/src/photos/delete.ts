/**
 * photos/delete.ts — 从照片集里删几张照片：删掉它们的正片、缩略图、Live Photo 的 mov，再删 photos 行。
 *
 * 只删落在 <数据目录>/photos/<albumId>/ 或照片集在 wiki 里的相册文件夹里的文件（路径解析后校验前缀），文件已不在就跳过；
 * 只认属于这个照片集的行（album_id 对得上）。引用这些照片的总结页不动，模块里显示「照片已删除」。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { registerCommand } from '../commands';
import { shellOp } from '../shell';
import { assertAlbumId } from './importJob';
import { albumDir, albumWikiDir } from './paths';

/** 照片的文件位置（同 core/service/node/shellOps.ts 的 ShellPhotoFiles） */
interface ShellPhotoFiles {
  id: string;
  filePath: string;
  thumbPath: string | null;
  sourcePath: string;
  liveVideoPath: string | null;
}

/** 解析后落在照片集目录里面才删，越界的路径一律不碰 */
function insideAlbum(root: string, file: string): boolean {
  const resolved = path.resolve(file);
  return resolved.startsWith(root + path.sep);
}

export async function deletePhotos(albumId: string, photoIds: string[]): Promise<{ deleted: number }> {
  assertAlbumId(albumId);
  const ids = [...new Set(photoIds.filter(id => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0) return { deleted: 0 };
  const rows = await shellOp<ShellPhotoFiles[]>('x.shell.photos.files', { albumId, ids });
  if (rows.length === 0) return { deleted: 0 };

  // 数据目录里的相册（缩略图、老布局的正片）与 wiki 里的相册文件夹（主题即文件夹布局的正片）
  const wikiDir = await albumWikiDir(albumId);
  const roots = [path.resolve(albumDir(albumId)), ...(wikiDir ? [path.resolve(wikiDir)] : [])];
  const files = rows.flatMap(r => [r.filePath, r.thumbPath, r.liveVideoPath])
    .filter((p): p is string => !!p && roots.some(root => insideAlbum(root, p)));
  await Promise.all(files.map(p => fs.rm(p, { force: true }).catch(() => {})));

  const found = rows.map(r => r.id);
  await shellOp('x.shell.photos.delete', { albumId, ids: found });
  return { deleted: found.length };
}

registerCommand('delete_photos', a =>
  deletePhotos(String(a.albumId ?? ''), Array.isArray(a.photoIds) ? a.photoIds.map(String) : []),
);
