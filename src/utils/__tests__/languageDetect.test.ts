// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { detectContentLanguage } from '../languageDetect';

describe('detectContentLanguage', () => {
  it('纯中文正文判定为 zh', () => {
    expect(detectContentLanguage('测'.repeat(150))).toBe('zh');
  });

  it('纯英文正文判定为 en', () => {
    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(10);
    expect(detectContentLanguage(text)).toBe('en');
  });

  it('中文书夹大量英文术语仍判 zh（汉字骨架占多数）', () => {
    const text = '这是一本关于人工智能与深度学习 deep learning 的中文技术书籍，书中大量引用了 '
      + 'machine learning、neural network、gradient descent 等英文术语，但正文的叙述语言、'
      + '语法结构与绝大多数字符仍然是汉字构成的中文，因此整体应当被判定为中文书籍而不是英文书籍，'
      + '即使里面出现不少英文专有名词或缩写词，这类词汇的占比远低于中文正文本身的篇幅规模。';
    expect(detectContentLanguage(text)).toBe('zh');
  });

  it('样本过短（有效字符 <100）判不准，返回 null', () => {
    expect(detectContentLanguage('你好')).toBeNull();
    expect(detectContentLanguage('Hello world')).toBeNull();
  });

  it('中英各半、比例落在阈值之间判不准，返回 null', () => {
    const text = '这是一段包含中文字符的示例文本用来测试语言检测的边界情况共有若干汉字。'.repeat(2)
      + ' The following English passage is deliberately long enough to balance the ratio '
      + 'between Chinese and Latin characters so that the detector cannot confidently '
      + 'classify the language of this mixed content sample text here now today somehow '
      + 'surely definitely certainly absolutely';
    expect(detectContentLanguage(text)).toBeNull();
  });

  it('空字符串 / 空值返回 null', () => {
    expect(detectContentLanguage('')).toBeNull();
  });
});
