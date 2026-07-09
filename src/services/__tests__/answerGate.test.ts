import { describe, it, expect } from 'vitest';
import {
  detectGateSignals,
  stripUnverifiedQuotes,
  stripEmptySourceShells,
  stripTruncationLeak,
  GATE_BOUNCE_FEEDBACK,
} from '../answerGate';

describe('detectGateSignals', () => {
  it('should detect claims with book-backed language', () => {
    const answer = '根据《三体》，这是宇宙社会学的第一法则。';
    const signals = detectGateSignals(answer, false, 1);
    expect(signals.claimsBookBacking).toBe(true);
  });

  it('should detect claims with 根据检索结果 pattern (without book quotes)', () => {
    const answer = '根据检索结果，这个观点得到了验证。';
    const signals = detectGateSignals(answer, false, 1);
    expect(signals.claimsBookBacking).toBe(true);
  });

  it('should detect claims with 检索结果表明 pattern', () => {
    const answer = '检索结果表明，这个事实确实存在。';
    const signals = detectGateSignals(answer, false, 1);
    expect(signals.claimsBookBacking).toBe(true);
  });

  it('should detect claims with 根据原文 pattern', () => {
    const answer = '根据检索到的原文，可以看出这一点。';
    const signals = detectGateSignals(answer, false, 1);
    expect(signals.claimsBookBacking).toBe(true);
  });

  it('should not trigger on 提议去检索 (not a backing claim)', () => {
    const answer = '建议您检索一下这个话题的相关资料。';
    const signals = detectGateSignals(answer, false, 1);
    expect(signals.claimsBookBacking).toBe(false);
  });

  it('should intercept when claiming backing without searching this turn (g-flag regression test)', () => {
    const answer = '根据《原书》，这是核心观点。';
    // 连续调用 3 次，都应该检测为 true（检查 g 标志状态残留 bug）
    const signals1 = detectGateSignals(answer, false, 1);
    const signals2 = detectGateSignals(answer, false, 1);
    const signals3 = detectGateSignals(answer, false, 1);
    expect(signals1.claimsBookBacking).toBe(true);
    expect(signals2.claimsBookBacking).toBe(true);
    expect(signals3.claimsBookBacking).toBe(true);
    // 都应该拦截
    expect(signals1.wouldIntercept).toBe(true);
    expect(signals2.wouldIntercept).toBe(true);
    expect(signals3.wouldIntercept).toBe(true);
  });

  it('should not intercept when searched this turn (even with fake citation markers)', () => {
    const answer = '根据《某书》，[段落 1] 提到了这一点。';
    const signals = detectGateSignals(answer, true, 1); // searchedThisTurn = true
    expect(signals.claimsBookBacking).toBe(true);
    expect(signals.hasCitationMarkers).toBe(true);
    expect(signals.wouldIntercept).toBe(false); // 因为本轮已检索，不拦
  });

  it('should intercept when not searched + claiming + no real check (new logic)', () => {
    const answer = '根据检索结果，[段落 5] 说明了这个事实。';
    const signals = detectGateSignals(answer, false, 1); // searchedThisTurn = false
    expect(signals.claimsBookBacking).toBe(true);
    expect(signals.hasCitationMarkers).toBe(true);
    // 新逻辑：去掉 !hasCitationMarkers 豁免，未检索时任何声称都拦
    expect(signals.wouldIntercept).toBe(true);
  });

  it('should not intercept when no claim is made', () => {
    const answer = '这个观点很有趣。';
    const signals = detectGateSignals(answer, false, 1);
    expect(signals.claimsBookBacking).toBe(false);
    expect(signals.wouldIntercept).toBe(false);
  });
});

describe('GATE_BOUNCE_FEEDBACK', () => {
  it('should contain instruction not to mention previous draft', () => {
    expect(GATE_BOUNCE_FEEDBACK).toContain('不要提及');
    expect(GATE_BOUNCE_FEEDBACK).toContain('用户没有看到过它');
  });
});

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
