/**
 * canonicalUrl.test.ts — research/tools/canonicalUrl.ts（BEV-373）
 */
import { describe, it, expect } from 'vitest';
import { canonicalizeUrl } from '../research/tools/canonicalUrl';

describe('canonicalizeUrl', () => {
  it('去除 utm_* 系列跟踪参数', () => {
    const url = 'https://example.com/article?utm_source=x&utm_medium=y&id=1';
    expect(canonicalizeUrl(url)).toBe('https://example.com/article?id=1');
  });

  it('去除 fbclid/gclid 等跟踪参数', () => {
    const url = 'https://example.com/a?fbclid=abc&gclid=def&keep=1';
    expect(canonicalizeUrl(url)).toBe('https://example.com/a?keep=1');
  });

  it('去除 URL fragment', () => {
    expect(canonicalizeUrl('https://example.com/a#section-2')).toBe('https://example.com/a');
  });

  it('host 大小写归一为小写', () => {
    expect(canonicalizeUrl('https://ExAmple.COM/a')).toBe('https://example.com/a');
  });

  it('去除末尾斜杠（根路径除外）', () => {
    expect(canonicalizeUrl('https://example.com/a/')).toBe('https://example.com/a');
    expect(canonicalizeUrl('https://example.com/')).toBe('https://example.com/');
  });

  it('保留其余 query 参数，且顺序不同也归一为同一结果', () => {
    const a = canonicalizeUrl('https://example.com/a?b=2&a=1');
    const b = canonicalizeUrl('https://example.com/a?a=1&b=2');
    expect(a).toBe(b);
  });

  it('多种归一维度组合后收敛到同一字符串', () => {
    const a = canonicalizeUrl('https://Example.com/article/?utm_source=x&id=1#top');
    const b = canonicalizeUrl('https://example.com/article?id=1&utm_campaign=y');
    expect(a).toBe(b);
  });

  it('非法 URL 退化为 trim 后原样返回，不抛错', () => {
    expect(canonicalizeUrl('  not a url  ')).toBe('not a url');
  });

  it('确定性：同输入两次调用结果一致', () => {
    const url = 'https://example.com/a?utm_source=x&b=2&a=1#frag';
    expect(canonicalizeUrl(url)).toBe(canonicalizeUrl(url));
  });
});
