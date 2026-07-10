import { describe, it, expect } from 'vitest';
import {
  detectGateSignals,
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
