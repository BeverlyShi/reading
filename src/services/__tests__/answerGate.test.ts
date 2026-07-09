import { describe, it, expect } from 'vitest';
import {
  stripUnverifiedQuotes,
  stripEmptySourceShells,
  stripTruncationLeak,
} from '../answerGate';

describe('stripUnverifiedQuotes', () => {
  it('should remove fake quotes with book claim but preserve those in whitelist', () => {
    const content = '书中提到「30 万片，是 2024 年的 3 倍」，但我们知道真实数据是「50 万片」';
    const whitelist: string[] = ['50 万片'];
    const result = stripUnverifiedQuotes(content, whitelist);
    expect(result.cleaned).toContain('30 万片，是 2024 年的 3 倍');
    expect(result.cleaned).toContain('「50 万片」');
    expect(result.removedCount).toBe(1);
  });

  it('should not remove quotes without book claim', () => {
    const content = '他说「30 万片」是正确数据';
    const whitelist: string[] = [];
    const result = stripUnverifiedQuotes(content, whitelist);
    expect(result.cleaned).toBe(content);
    expect(result.removedCount).toBe(0);
  });

  it('should not remove short quotes (< 8 chars)', () => {
    const content = '书中原文提到「简短」的观点';
    const whitelist: string[] = [];
    const result = stripUnverifiedQuotes(content, whitelist);
    // 「简短」只有 2 个字，不符合 ≥8 字的条件
    expect(result.cleaned).toBe(content);
    expect(result.removedCount).toBe(0);
  });

  it('should handle empty whitelist - delete all unverified quotes', () => {
    const content = '书中原文提到「这是一个很长的引用，超过八个字的内容」';
    const whitelist: string[] = [];
    const result = stripUnverifiedQuotes(content, whitelist);
    expect(result.cleaned).toContain('这是一个很长的引用，超过八个字的内容');
    expect(result.cleaned).not.toContain('书中原文提到');
    expect(result.removedCount).toBe(1);
  });

  it('should preserve quotes when text is in whitelist', () => {
    const content = '原书「完整的原文内容信息」说';
    const whitelist = ['完整的原文内容信息'];
    const result = stripUnverifiedQuotes(content, whitelist);
    expect(result.cleaned).toBe(content);
    expect(result.removedCount).toBe(0);
  });

  it('should handle multiple quotes in one content', () => {
    const content = '书中提到「这是第一个很长的伪造引用文本」，原文又说「第二个伪造的引用内容这里」';
    const whitelist: string[] = [];
    const result = stripUnverifiedQuotes(content, whitelist);
    expect(result.removedCount).toBe(2);
  });

  it('should work with different book claim phrases', () => {
    const content = '根据《某书》「十个字以上的虚假引用内容在这里」，或者出自《另一本》「超过八字的另一个虚假引用」';
    const whitelist: string[] = [];
    const result = stripUnverifiedQuotes(content, whitelist);
    expect(result.removedCount).toBe(2);
  });
});

describe('stripEmptySourceShells', () => {
  it('should remove empty source shells like （出自 ）', () => {
    const content = '某观点（出自 ）听起来不太对';
    const result = stripEmptySourceShells(content);
    expect(result.cleaned).toBe('某观点听起来不太对');
    expect(result.removedCount).toBe(1);
  });

  it('should remove shells with various spacing', () => {
    const content = '结论（　出自　）是这样的';
    const result = stripEmptySourceShells(content);
    expect(result.cleaned).toBe('结论是这样的');
    expect(result.removedCount).toBe(1);
  });

  it('should not remove shells with actual content', () => {
    const content = '根据资料（出自 《某书》）的结论';
    const result = stripEmptySourceShells(content);
    expect(result.cleaned).toBe(content);
    expect(result.removedCount).toBe(0);
  });

  it('should handle 来自 variant', () => {
    const content = '某说法（来自 ）被认为是错的';
    const result = stripEmptySourceShells(content);
    expect(result.cleaned).toBe('某说法被认为是错的');
    expect(result.removedCount).toBe(1);
  });

  it('should remove multiple empty shells', () => {
    const content = '第一点（出自 ）和第二点（来自 ）都没有来源';
    const result = stripEmptySourceShells(content);
    expect(result.cleaned).toBe('第一点和第二点都没有来源');
    expect(result.removedCount).toBe(2);
  });

  it('should not affect normal parentheses content', () => {
    const content = '这个观点（在第三章）很重要';
    const result = stripEmptySourceShells(content);
    expect(result.cleaned).toBe(content);
    expect(result.removedCount).toBe(0);
  });
});

describe('stripTruncationLeak', () => {
  it('should remove truncation markers with 已省略', () => {
    const content = '前面的内容很长〔更早回答的后文已省略；若需其中的事实，请重新检索原文〕后续内容继续';
    const result = stripTruncationLeak(content);
    expect(result.cleaned).toBe('前面的内容很长后续内容继续');
    expect(result.removedCount).toBe(1);
  });

  it('should remove truncation markers with 请重新检索', () => {
    const content = '某观点〔此处内容已省略请重新检索原文内容以继续讨论〕后续讨论';
    const result = stripTruncationLeak(content);
    expect(result.cleaned).toBe('某观点后续讨论');
    expect(result.removedCount).toBe(1);
  });

  it('should not remove normal brackets', () => {
    const content = '这是段落 1〔段落内容〕继续';
    const result = stripTruncationLeak(content);
    expect(result.cleaned).toBe(content);
    expect(result.removedCount).toBe(0);
  });

  it('should not remove 省略 without special markers', () => {
    const content = '推导过程省略这里是结论';
    const result = stripTruncationLeak(content);
    expect(result.cleaned).toBe(content);
    expect(result.removedCount).toBe(0);
  });

  it('should handle multiple truncation markers', () => {
    const content = '前文〔更早已省略且需要检索〕中间〔此处也省略请重新检索〕后续';
    const result = stripTruncationLeak(content);
    expect(result.cleaned).toBe('前文中间后续');
    expect(result.removedCount).toBe(2);
  });
});

describe('Integration: cleanup chain', () => {
  it('should apply all three cleanups in sequence', () => {
    let content = '书中说「这是超过八字的伪造引用文本」，（出自 ）无处可查，〔更早内容已省略请检索〕结束';
    const whitelist: string[] = [];

    const q1 = stripUnverifiedQuotes(content, whitelist);
    expect(q1.removedCount).toBe(1);

    const q2 = stripEmptySourceShells(q1.cleaned);
    expect(q2.removedCount).toBe(1);

    const q3 = stripTruncationLeak(q2.cleaned);
    expect(q3.removedCount).toBe(1);

    expect(q3.cleaned).not.toContain('书中说');
    expect(q3.cleaned).not.toContain('（出自');
    expect(q3.cleaned).not.toContain('〔');
  });
});
