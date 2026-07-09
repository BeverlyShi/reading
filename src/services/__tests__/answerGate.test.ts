import { describe, it, expect } from 'vitest';
import {
  detectGateSignals,
  stripUnverifiedQuotes,
  stripEmptySourceShells,
  stripTruncationLeak,
  buildGateBounceFeedback,
} from '../answerGate';

describe('detectGateSignals', () => {
  it('BEV-324 S6-③：有效 E 编号背书 → 放行', () => {
    const content = '这个观点由 [E1] 支撑。';
    const ledgerIds = new Set([1, 2]);
    const signals = detectGateSignals(content, ledgerIds, false, false);
    expect(signals.validEIds).toEqual([1]);
    expect(signals.invalidEIds).toEqual([]);
    expect(signals.wouldIntercept).toBe(false); // E 背书，放行
  });

  it('BEV-324 S6-③：无效 E 编号（编造）→ 拦截', () => {
    const content = '这个观点由 [E1] 和 [E99] 支撑。';
    const ledgerIds = new Set([1, 2]);
    const signals = detectGateSignals(content, ledgerIds, false, false);
    expect(signals.validEIds).toEqual([1]);
    expect(signals.invalidEIds).toEqual([99]);
    expect(signals.wouldIntercept).toBe(true); // 编造编号，拦
  });

  it('BEV-324 S6-③：有〔检索判断〕声明 → 放行', () => {
    const content = '这个观点很有趣。';
    const ledgerIds = new Set([]);
    const signals = detectGateSignals(content, ledgerIds, true, false); // hasJudgment=true
    expect(signals.validEIds).toEqual([]);
    expect(signals.hasJudgment).toBe(true);
    expect(signals.wouldIntercept).toBe(false); // 有声明，放行
  });

  it('BEV-324 S6-③：本轮检索 → 放行', () => {
    const content = '这是一个直接的答案。';
    const ledgerIds = new Set([]);
    const signals = detectGateSignals(content, ledgerIds, false, true); // searchedThisTurn=true
    expect(signals.searchedThisTurn).toBe(true);
    expect(signals.wouldIntercept).toBe(false); // 本轮检索，放行
  });

  it('BEV-324 S6-③：无背书无声明无检索 → 拦截（裸答）', () => {
    const content = '这个观点很有趣。';
    const ledgerIds = new Set([]);
    const signals = detectGateSignals(content, ledgerIds, false, false);
    expect(signals.validEIds).toEqual([]);
    expect(signals.invalidEIds).toEqual([]);
    expect(signals.hasJudgment).toBe(false);
    expect(signals.searchedThisTurn).toBe(false);
    expect(signals.wouldIntercept).toBe(true); // 裸答，拦
  });

  it('BEV-324 S6-③：多个有效 E 编号 → 放行', () => {
    const content = '这由 [E1]、[E2] 和 [E3] 支撑。';
    const ledgerIds = new Set([1, 2, 3, 4]);
    const signals = detectGateSignals(content, ledgerIds, false, false);
    expect(signals.validEIds).toEqual([1, 2, 3]);
    expect(signals.wouldIntercept).toBe(false);
  });

  it('BEV-324 S6-③：混合有效无效 E 编号 → 拦截（优先编造）', () => {
    const content = '这由 [E1]、[E2] 和 [E99] 支撑。';
    const ledgerIds = new Set([1]);
    const signals = detectGateSignals(content, ledgerIds, false, false);
    expect(signals.validEIds).toEqual([1]);
    expect(signals.invalidEIds).toEqual([2, 99]);
    expect(signals.wouldIntercept).toBe(true); // 有编造，优先拦
  });

  it('BEV-324 S6-③：E 编号去重', () => {
    const content = '这由 [E1] 和 [E1] 再次支撑。';
    const ledgerIds = new Set([1]);
    const signals = detectGateSignals(content, ledgerIds, false, false);
    expect(signals.validEIds).toEqual([1]); // 去重后只有 [1]
    expect(signals.wouldIntercept).toBe(false);
  });
});

describe('buildGateBounceFeedback', () => {
  it('should contain instruction not to mention previous draft', () => {
    const feedback = buildGateBounceFeedback('测试问题');
    expect(feedback).toContain('不要提及');
    expect(feedback).toContain('用户没有看到过它');
  });

  it('should anchor to the current question and include problem text', () => {
    const feedback = buildGateBounceFeedback('有分析白酒或消费板块吗');
    expect(feedback).toContain('用户当前的问题是');
    expect(feedback).toContain('有分析白酒或消费板块吗');
  });

  it('should include anchor word 这个 and instruction about not answering earlier rounds', () => {
    const feedback = buildGateBounceFeedback('测试问题');
    expect(feedback).toContain('这个');
    expect(feedback).toContain('不要回答更早轮次的问题');
  });

  it('should truncate long questions at 200 chars with ellipsis', () => {
    const longQuestion = 'x'.repeat(300);
    const feedback = buildGateBounceFeedback(longQuestion);
    // Should contain first 200 chars + ellipsis, but NOT the full 300
    expect(feedback).toContain('x'.repeat(200) + '……');
    expect(feedback).not.toContain('x'.repeat(300));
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

describe('BEV-313 D4a: stripUnverifiedQuotes with user message in whitelist', () => {
  it('should preserve user question text in quotes (regression: round 6 breakage)', () => {
    // 真机第 6 轮：模型复述用户问题里的原话加引号，删壳误伤
    // 恢复带引号的原始形态（自己按删壳逆推）
    const userMsg = '为什么 fin 认为『HBM 的容量第一次能决定 AI 系统最高的 KPI』，而不是其他硬件参数？';
    const content = '根据《AI半导体终局推演2026(II)》的「HBM 的容量第一次能决定 AI 系统最高的 KPI」的逻辑如下：';

    // 白名单含用户提问，复述用户措辞的引用应保留
    const result = stripUnverifiedQuotes(content, [userMsg]);
    expect(result.cleaned).toContain('HBM 的容量第一次能决定 AI 系统最高的 KPI');
    expect(result.removedCount).toBe(0); // 应完全保留，不删壳
  });

  it('should preserve user question text in quotes (regression: round 8 breakage)', () => {
    // 真机第 8 轮：另一个真机实测破损用例
    const userMsg = '你对 HBM 的指数增长与能否摆脱周期有什么看法？';
    const content = '根据检索到的「HBM 的指数增长 / 能否摆脱周期」的侧重分析如下：';

    const result = stripUnverifiedQuotes(content, [userMsg]);
    expect(result.cleaned).toContain('HBM 的指数增长 / 能否摆脱周期');
    expect(result.removedCount).toBe(0);
  });

  it('should still delete truly unverified quotes even with user msg in whitelist', () => {
    const userMsg = '为什么长鑫 2028 年的产能这么高？';
    const content = '书中原文提到「长鑫 2028 年达到 30 万片，是 2024 年的 3 倍」';

    // userMsg 里没这段引文，所以应该删壳
    const result = stripUnverifiedQuotes(content, [userMsg]);
    expect(result.cleaned).toContain('30 万片，是 2024 年的 3 倍');
    expect(result.cleaned).not.toContain('书中原文提到');
    expect(result.removedCount).toBe(1);
  });
});

describe('BEV-313 D4b: comb duplicate particles after quote removal', () => {
  it('should fold duplicate 的 after quote shell removal', () => {
    // 删壳前：根据《X》「文本」的逻辑
    // 删壳后：文本的逻辑（声称词去掉，但留下了「的」）
    // 如果相邻有另一个「的」，会变成「的的」
    const content = '某结论的的关键在于...';
    const result = stripUnverifiedQuotes(content, []);
    expect(result.cleaned).not.toContain('的的');
  });

  it('should fold duplicate 。 (period)', () => {
    const content = '前半句。。后半句';
    const result = stripUnverifiedQuotes(content, []);
    expect(result.cleaned).not.toContain('。。');
  });

  it('should fold duplicate 、 (comma)', () => {
    const content = '列表项、、下一项';
    const result = stripUnverifiedQuotes(content, []);
    expect(result.cleaned).not.toContain('、、');
  });

  it('should fold duplicate ， (Chinese comma)', () => {
    const content = '某项，，另一项';
    const result = stripUnverifiedQuotes(content, []);
    expect(result.cleaned).not.toContain('，，');
  });

  it('should fold duplicate ：(Chinese colon)', () => {
    const content = '说明：：具体内容';
    const result = stripUnverifiedQuotes(content, []);
    expect(result.cleaned).not.toContain('：：');
  });

  it('should handle realistic case: delete quote shell causing duplicate particles', () => {
    // 原文：根据《书名》「8字以上长引用文本」的分析
    // 删壳变成：8字以上长引用文本的分析
    // 如果后面有「的某事」，会变成「的的」
    const content = '根据《某书》「这是一个很长的超过八字的伪造引用内容」的的逻辑证明了这一点';
    const result = stripUnverifiedQuotes(content, []);
    // 应该删壳并折叠「的的」
    expect(result.cleaned).toContain('伪造引用内容');
    expect(result.cleaned).not.toContain('的的');
    expect(result.cleaned).toContain('的逻辑');
    expect(result.removedCount).toBe(1);
  });
});

describe('BEV-313 合并前评审修复回归', () => {
  it('声称词与引号之间隔中文逗号仍应删壳（逃逸案）', () => {
    const content = '根据《某书》，「一段书中并不存在的超过八字的伪造引文」可见结论成立';
    const result = stripUnverifiedQuotes(content, []);
    expect(result.removedCount).toBe(1);
    expect(result.cleaned).not.toContain('「');
    expect(result.cleaned).toContain('伪造引文');
  });

  it('声称词与引号之间隔句号/顿号也应删壳', () => {
    const comma = stripUnverifiedQuotes('出自《某书》。「另一段超过八个字的伪造引文内容」', []);
    expect(comma.removedCount).toBe(1);
    const dun = stripUnverifiedQuotes('来自《某书》、「再来一段超过八个字的伪造引文」', []);
    expect(dun.removedCount).toBe(1);
  });

  it('删壳后必须保留换行——Markdown 表格/列表不得被压平', () => {
    const content =
      '根据《某书》「一段书中并不存在的超过八字的伪造引文」。\n\n## 小结\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- 列表项一\n- 列表项二';
    const result = stripUnverifiedQuotes(content, []);
    expect(result.removedCount).toBe(1);
    // 换行必须存活（此前 \s+ → ' ' 会把整个答案压成一行）
    expect(result.cleaned).toContain('\n');
    expect(result.cleaned).toContain('## 小结');
    expect(result.cleaned).toContain('|---|---|');
    expect(result.cleaned.split('\n').length).toBeGreaterThan(5);
  });
});
