/**
 * zhihuFetch.test.ts — 知乎回答链接识别（BEV-201）
 *
 * 只覆盖纯函数 isZhihuAnswerUrl：哪些 URL 会被分流到隐藏 WebView 抓取路径。
 * fetchZhihuAnswer 依赖 Tauri WebView，留给手动验收。
 */

import { describe, it, expect } from 'vitest';
import { isZhihuAnswerUrl } from '../zhihuFetch';

describe('isZhihuAnswerUrl', () => {
  it('命中标准回答页（www / 裸域）', () => {
    expect(isZhihuAnswerUrl('https://www.zhihu.com/question/2048003050531558553/answer/2049537011460182357')).toBe(true);
    expect(isZhihuAnswerUrl('https://zhihu.com/question/123/answer/456')).toBe(true);
  });

  it('容忍首尾空白', () => {
    expect(isZhihuAnswerUrl('  https://www.zhihu.com/question/1/answer/2  ')).toBe(true);
  });

  it('不命中专栏 / 问题页 / 想法（首版只做回答）', () => {
    expect(isZhihuAnswerUrl('https://zhuanlan.zhihu.com/p/95609459')).toBe(false);
    expect(isZhihuAnswerUrl('https://www.zhihu.com/question/2048003050531558553')).toBe(false);
    expect(isZhihuAnswerUrl('https://www.zhihu.com/pin/123456')).toBe(false);
  });

  it('不命中非知乎域名与非法输入', () => {
    expect(isZhihuAnswerUrl('https://example.com/question/1/answer/2')).toBe(false);
    expect(isZhihuAnswerUrl('https://notzhihu.com.evil.com/question/1/answer/2')).toBe(false);
    expect(isZhihuAnswerUrl('not a url')).toBe(false);
    expect(isZhihuAnswerUrl('')).toBe(false);
  });
});
