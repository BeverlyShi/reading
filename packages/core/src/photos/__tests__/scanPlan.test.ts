/**
 * scanPlan：导入清点的纯规则。
 *
 * 覆盖：五类分行与顺序、子文件夹、RAW 与同名 JPG 配对跳过 / 落单 RAW 按平台、Live Photo 的 mov
 * 跟照片走（照片被跳过时 mov 随之跳过）、系统文件与隐藏目录、已导入过（照片按原路径与名+大小，
 * 其余按 books.file_path）、非 mac 跳 HEIC、不支持的扩展名归并明细、Windows 分隔符。
 */

import { describe, it, expect } from 'vitest';

import { buildScanPlan, type ScanEntry, type ScanExisting } from '../scanPlan.js';

const ROOT = '/Users/me/Trip';

function entries(...relPaths: Array<string | [string, number]>): ScanEntry[] {
  return relPaths.map(p => (Array.isArray(p) ? { relPath: p[0], size: p[1], mtimeMs: 0 } : { relPath: p, size: 100, mtimeMs: 0 }));
}

function none(): ScanExisting {
  return { sourcePaths: new Set(), nameSizeKeys: new Set(), bookPaths: new Set() };
}

const abs = (rel: string) => `${ROOT}/${rel}`;

describe('buildScanPlan', () => {
  it('五类分行，只列有的，顺序固定；子文件夹一起算，大小写不敏感', () => {
    const plan = buildScanPlan(
      entries('book.EPUB', 'a.jpg', 'day2/b.PNG', 'clip.mp4', 'note.txt', 'voice.m4a', 'paper.pdf'),
      none(), 'darwin', ROOT,
    );
    expect(plan.categories.map(c => [c.kind, c.count])).toEqual([
      ['photo', 2], ['video', 1], ['audio', 1], ['doc', 2], ['book', 1],
    ]);
    expect(plan.categories[0].files).toEqual([abs('a.jpg'), abs('day2/b.PNG')]);
    expect(plan.skips).toEqual([]);
    expect(plan.livePairs).toEqual({});
  });

  it('RAW 有同目录同名 JPG / HEIC → 跳过；不同目录不算配对；落单 RAW 在 mac 上导', () => {
    const plan = buildScanPlan(
      entries('IMG_1.CR2', 'IMG_1.JPG', 'IMG_2.nef', 'IMG_2.heic', 'IMG_3.dng', 'sub/IMG_1.cr2'),
      none(), 'darwin', ROOT,
    );
    const photo = plan.categories.find(c => c.kind === 'photo')!;
    expect(photo.files).toEqual([abs('IMG_1.JPG'), abs('IMG_2.heic'), abs('IMG_3.dng'), abs('sub/IMG_1.cr2')]);
    expect(plan.skips).toEqual([{ reason: 'rawWithJpg', count: 2, detail: 'CR2 · NEF' }]);
  });

  it('非 mac：落单 RAW 与 HEIC / HEIF 跳过（unsupportedOnPlatform）', () => {
    const plan = buildScanPlan(entries('a.heic', 'b.HEIF', 'c.arw', 'd.jpg'), none(), 'linux', ROOT);
    expect(plan.categories).toEqual([{ kind: 'photo', count: 1, files: [abs('d.jpg')] }]);
    expect(plan.skips).toEqual([{ reason: 'unsupportedOnPlatform', count: 3, detail: 'HEIC · HEIF · RAW' }]);
  });

  it('Live Photo：mov 与同名照片并存 → 不算视频，记进 livePairs；落单 mov 照常算视频', () => {
    const plan = buildScanPlan(entries('IMG_5.HEIC', 'IMG_5.MOV', 'walk.mov'), none(), 'darwin', ROOT);
    expect(plan.categories.map(c => [c.kind, c.files])).toEqual([
      ['photo', [abs('IMG_5.HEIC')]],
      ['video', [abs('walk.mov')]],
    ]);
    expect(plan.livePairs).toEqual({ [abs('IMG_5.HEIC')]: abs('IMG_5.MOV') });
  });

  it('Live Photo 的照片被跳过时，mov 随之跳过、不进视频', () => {
    const plan = buildScanPlan(entries('IMG_5.HEIC', 'IMG_5.MOV'), none(), 'win32', 'C:\\Trip');
    expect(plan.categories).toEqual([]);
    expect(plan.livePairs).toEqual({});
    expect(plan.skips).toEqual([{ reason: 'unsupportedOnPlatform', count: 2, detail: 'HEIC' }]);
  });

  it('系统文件与隐藏目录跳过', () => {
    const plan = buildScanPlan(
      entries('.DS_Store', '._a.jpg', 'Thumbs.db', 'sub/desktop.ini', '.git/x.jpg', '.git/y.jpg', 'a.jpg'),
      none(), 'darwin', ROOT,
    );
    expect(plan.categories).toEqual([{ kind: 'photo', count: 1, files: [abs('a.jpg')] }]);
    expect(plan.skips).toEqual([
      { reason: 'system', count: 6, detail: '.DS_Store · ._a.jpg · Thumbs.db · desktop.ini · .git' },
    ]);
  });

  it('已导入过：照片按原路径或「文件名+大小」，其余按 books.file_path', () => {
    const existing: ScanExisting = {
      sourcePaths: new Set([abs('a.jpg')]),
      nameSizeKeys: new Set(['b.jpg\u0000500']),
      bookPaths: new Set([abs('talk.mp4')]),
    };
    const plan = buildScanPlan(
      entries('a.jpg', ['other/b.jpg', 500], ['c/b.jpg', 501], 'talk.mp4', 'new.mp4'),
      existing, 'darwin', ROOT,
    );
    expect(plan.categories).toEqual([
      { kind: 'photo', count: 1, files: [abs('c/b.jpg')] },
      { kind: 'video', count: 1, files: [abs('new.mp4')] },
    ]);
    expect(plan.skips).toEqual([{ reason: 'duplicate', count: 3, detail: '' }]);
  });

  it('不支持的扩展名：大写去重、最多列 6 个', () => {
    const plan = buildScanPlan(
      entries('a.zip', 'b.ZIP', 'c.psd', 'd.ai', 'e.sketch', 'f.key', 'g.numbers', 'h.pages', 'README'),
      none(), 'darwin', ROOT,
    );
    expect(plan.categories).toEqual([]);
    expect(plan.skips).toEqual([
      { reason: 'unsupported', count: 9, detail: 'ZIP · PSD · AI · SKETCH · KEY · NUMBERS …' },
    ]);
  });

  it('Windows：按反斜杠拼绝对路径', () => {
    const plan = buildScanPlan(entries('sub/a.jpg', 'b.png'), none(), 'win32', 'C:\\Trip\\');
    expect(plan.categories[0].files).toEqual(['C:\\Trip\\sub\\a.jpg', 'C:\\Trip\\b.png']);
  });
});
