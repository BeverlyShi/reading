/**
 * photos/remove.ts — 删照片集时清掉它在数据目录里的文件（photos 行由 books 外键级联删）。
 * 只删 <数据目录>/photos/<albumId>：id 必须是 uuid 形状，解析后的路径必须落在 photos/ 里。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from '../commands';
import { assertAlbumId } from './importJob';
import { photosDir } from './paths';

registerCommand('remove_photo_album_files', async a => {
  const albumId = String(a.albumId ?? '');
  assertAlbumId(albumId);
  const root = path.resolve(photosDir());
  const target = path.resolve(root, albumId);
  if (path.dirname(target) !== root) {
    throw new Error(tr(`不能删除这个目录：${target}`, `Can't delete this folder: ${target}`));
  }
  await fs.rm(target, { recursive: true, force: true });
});
