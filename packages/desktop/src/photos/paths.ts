/**
 * photos/paths.ts — 照片集文件的位置。
 *
 * 老布局（照片集没有 rel_path）：
 *   <数据目录>/photos/<albumId>/<photoId>.<ext>        正片（HEIC/RAW 已转 JPG）
 *   <数据目录>/photos/<albumId>/<photoId>_live.mov     Live Photo 的视频
 * 主题即文件夹布局（books.rel_path 指向 wiki 里的相册文件夹）：正片与 Live Photo 的 mov 落在
 *   <wiki 根>/<rel_path>/<原文件名>.<ext>（同名加「 2」）
 * 缩略图两种布局都在数据目录：<数据目录>/photos/<albumId>/thumbs/<photoId>.jpg（长边 512）
 */

import path from 'node:path';
import { getAppDataDir } from '@reading/core/paths';
import { dbSelect } from '../db';

export function photosDir(): string {
  return path.join(getAppDataDir(), 'photos');
}

export function albumDir(albumId: string): string {
  return path.join(photosDir(), albumId);
}

export function thumbsDir(albumId: string): string {
  return path.join(albumDir(albumId), 'thumbs');
}

/** app 选的 wiki 根（settings.wiki_root，同 src/services/wiki/wikiService.getWikiRoot） */
export async function wikiRootFromDb(): Promise<string | null> {
  const rows = await dbSelect<Array<{ value: string | null }>>('SELECT value FROM settings WHERE key = ?', ['wiki_root']);
  return rows[0]?.value || null;
}

/** 相册文件夹在 wiki 里的绝对路径（照片集已落盘且选了 wiki 根才有），否则 null */
export async function albumWikiDir(albumId: string): Promise<string | null> {
  const rows = await dbSelect<Array<{ rel_path: string | null }>>('SELECT rel_path FROM books WHERE id = ?', [albumId]);
  const rel = rows[0]?.rel_path;
  if (!rel) return null;
  const root = await wikiRootFromDb();
  if (!root) return null;
  const dir = path.resolve(root, rel);
  const check = path.relative(path.resolve(root), dir);
  if (!check || check.startsWith('..') || path.isAbsolute(check)) return null;
  return dir;
}

/** 文件名里不能出现的字符（同界面 sourceFiles.safeFileName） */
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[/\\:*?"<>|\u0000-\u001f]/g;

/**
 * 在 dir 里给一张照片起个不撞名的文件名：原文件名（去掉扩展名、清掉非法字符）+ ext，撞了试「名字 2」……
 * used 记本批已经占掉的名字（小写），并发复制时互相避开；盘上已有的由 exists 判断。
 */
export async function freePhotoName(
  base: string,
  ext: string,
  used: Set<string>,
  exists: (name: string) => Promise<boolean>,
): Promise<string> {
  const clean = base.replace(ILLEGAL, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '') || 'photo';
  for (let n = 1; ; n++) {
    const name = `${n === 1 ? clean : `${clean} ${n}`}${ext ? `.${ext}` : ''}`;
    if (used.has(name.toLowerCase())) continue;
    used.add(name.toLowerCase());
    if (await exists(name)) continue;
    return name;
  }
}
