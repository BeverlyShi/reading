// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  isOutputRel,
  outputRel,
  outputTitle,
  validateOutputTitle,
} from '../outputService';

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
