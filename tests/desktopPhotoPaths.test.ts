// @vitest-environment node
/**
 * 照片集落进 wiki 相册文件夹（主题即文件夹 · 批 2b）：照片用原文件名、同名加「 2」，非法字符清掉；
 * 相册文件夹按照片集的 relPath + wiki_root 设置算，越出 wiki 根的不认。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ root: null as string | null, relPath: null as string | null }));
// 主进程经服务的契约取 wiki 根（settings.get）与照片集的 relPath（books.get）
vi.mock('../packages/desktop/src/shell', () => ({
  serviceApi: () => ({
    call: async (op: string) => (op === 'settings.get' ? h.root : h.relPath === null ? null : { relPath: h.relPath }),
  }),
}));
vi.mock('@reading/core/paths', () => ({ getAppDataDir: () => '/data' }));

import { albumWikiDir, freePhotoName } from '../packages/desktop/src/photos/paths';

beforeEach(() => {
  h.root = null;
  h.relPath = null;
});

describe('freePhotoName', () => {
  it('原文件名 + 扩展名；本批已用或盘上已有的依次加序号；不分大小写；非法字符换空格', async () => {
    const used = new Set<string>();
    const onDisk = new Set(['img_1 2.jpg']);
    const exists = async (name: string) => onDisk.has(name.toLowerCase()); // macOS 默认的盘不分大小写
    expect(await freePhotoName('IMG_1', 'jpg', used, exists)).toBe('IMG_1.jpg');
    expect(await freePhotoName('img_1', 'jpg', used, exists)).toBe('img_1 3.jpg');
    expect(await freePhotoName('a:b', 'mov', used, exists)).toBe('a b.mov');
    expect(await freePhotoName('...', 'jpg', used, exists)).toBe('photo.jpg');
  });
});

describe('albumWikiDir', () => {
  it('有 rel_path 与 wiki 根才有；越出 wiki 根的不认', async () => {
    expect(await albumWikiDir('p')).toBeNull();
    h.relPath = '待整理/旅行';
    h.root = '/wiki';
    expect(await albumWikiDir('p')).toBe('/wiki/待整理/旅行');
    h.relPath = '../外面';
    expect(await albumWikiDir('p')).toBeNull();
  });
});
