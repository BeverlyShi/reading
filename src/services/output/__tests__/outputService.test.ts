import { describe, it, expect } from 'vitest';
import type { WikiEntry } from '@/services/wiki/wikiService';
import {
  isOutputRel,
  listOutputDocs,
  nextUntitledTitle,
  outputRel,
  outputTitle,
  validateOutputTitle,
} from '../outputService';

function file(relPath: string, mtimeMs?: number | null): WikiEntry {
  return { relPath, name: relPath.split('/').pop() ?? '', isDir: false, mtimeMs };
}

describe('输出文档的路径口径', () => {
  it('标题与 rel 互转', () => {
    expect(outputRel('未命名')).toBe('输出/未命名.md');
    expect(outputTitle('输出/未命名 2.md')).toBe('未命名 2');
  });

  it('只认输出目录下直接挂着的 .md', () => {
    expect(isOutputRel('输出/一篇.md')).toBe(true);
    expect(isOutputRel('输出/子目录/一篇.md')).toBe(false);
    expect(isOutputRel('questions/一篇.md')).toBe(false);
    expect(isOutputRel('输出/图.png')).toBe(false);
  });

  it('标题非法时给出原因', () => {
    expect(validateOutputTitle('正常标题')).toBeNull();
    expect(validateOutputTitle('  ')).not.toBeNull();
    expect(validateOutputTitle('a/b')).not.toBeNull();
    expect(validateOutputTitle('.隐藏')).not.toBeNull();
  });
});

describe('列表按修改时间倒序', () => {
  it('最近改的排前面，目录与非输出文件不进列表', () => {
    const tree: WikiEntry[] = [
      { relPath: '输出', name: '输出', isDir: true, mtimeMs: null },
      file('输出/旧的.md', 1000),
      file('输出/新的.md', 3000),
      file('输出/中间.md', 2000),
      file('questions/某问题.md', 9000),
      file('CLAUDE.md', 9000),
    ];
    expect(listOutputDocs(tree).map(d => d.title)).toEqual(['新的', '中间', '旧的']);
  });

  it('没有时间戳的垫底，同一时间按标题排', () => {
    const tree = [
      file('输出/无时间.md', null),
      file('输出/乙.md', 2000),
      file('输出/甲.md', 2000),
    ];
    expect(listOutputDocs(tree).map(d => d.title)).toEqual(['甲', '乙', '无时间']);
  });
});

describe('默认名的重名序号', () => {
  it('第一篇不带序号', () => {
    expect(nextUntitledTitle([])).toBe('未命名');
    expect(nextUntitledTitle(['别的'])).toBe('未命名');
  });

  it('被占了就往后找', () => {
    expect(nextUntitledTitle(['未命名'])).toBe('未命名 2');
    expect(nextUntitledTitle(['未命名', '未命名 2'])).toBe('未命名 3');
  });

  it('中间空出来的号能被填回去', () => {
    expect(nextUntitledTitle(['未命名', '未命名 3'])).toBe('未命名 2');
  });
});
