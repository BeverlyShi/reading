import { describe, expect, it } from 'vitest';
import { importSubDir, plainFileFormat } from '../fileService';

describe('importSubDir', () => {
  it('保留选中文件夹和里面的层级', () => {
    expect(importSubDir('/u/照片/京都/1.jpg', ['/u/照片'])).toBe('照片/京都');
    expect(importSubDir('/u/照片/1.jpg', ['/u/照片/'])).toBe('照片');
  });
  it('散文件没有子目录', () => {
    expect(importSubDir('/u/a.pdf', ['/u/照片'])).toBe('');
    expect(importSubDir('/u/照片2/a.pdf', ['/u/照片'])).toBe('');
  });
  it('Windows 路径也认', () => {
    expect(importSubDir('C:\\u\\照片\\京都\\1.jpg', ['C:\\u\\照片'])).toBe('照片/京都');
  });
});

describe('plainFileFormat', () => {
  it('图片一张一行，其余只存放', () => {
    expect(plainFileFormat('/a/b.HEIC')).toBe('image');
    expect(plainFileFormat('/a/b.cr2')).toBe('image');
    expect(plainFileFormat('/a/b.docx')).toBe('file');
    expect(plainFileFormat('/a/没有扩展名')).toBe('file');
  });
});
