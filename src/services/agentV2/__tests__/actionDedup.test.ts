/**
 * actionDedup.test.ts — 检索动作判重纯函数（BEV-366）
 *
 * 判据：一个 (questionId, source, query 指纹, targetRefs) 已搜过、结果督导也看过，
 * 再搜增量恒为零 → 拦。例外：只失败过（超时等瞬时故障）的方向放行一次重试。
 */
import { describe, it, expect } from 'vitest';
import { filterRepeatActions } from '../research/actionDedup';
import { fingerprintQuery } from '../research/queryFingerprint';
import type { ResearchAttempt, SearchAction } from '../protocol';

const Q = '经验主义 批判';

function action(over: Partial<SearchAction> = {}): SearchAction {
  return { actionId: 'a1', questionId: 'q1', source: 'book', query: Q, ...over };
}
function attempt(over: Partial<ResearchAttempt> = {}): ResearchAttempt {
  return { direction: Q, outcome: 'useful', source: 'book', queryFingerprint: fingerprintQuery(Q), ...over };
}
/** 所有问题共用同一段历史 */
const historyOf = (list: ResearchAttempt[]) => () => list;

describe('filterRepeatActions', () => {
  it('没搜过的方向放行', () => {
    const r = filterRepeatActions([action()], historyOf([]));
    expect(r.fresh).toHaveLength(1);
    expect(r.dropped).toHaveLength(0);
  });

  it('搜过且有结果的方向拦掉', () => {
    const r = filterRepeatActions([action()], historyOf([attempt({ outcome: 'useful' })]));
    expect(r.dropped).toHaveLength(1);
    expect(r.fresh).toHaveLength(0);
  });

  it('搜过但空/无关的方向也拦——重搜增量恒为零', () => {
    expect(filterRepeatActions([action()], historyOf([attempt({ outcome: 'empty' })])).dropped).toHaveLength(1);
    expect(filterRepeatActions([action()], historyOf([attempt({ outcome: 'irrelevant' })])).dropped).toHaveLength(1);
  });

  it('失败的方向放行一次重试，第二次失败后拦掉', () => {
    const once = filterRepeatActions([action()], historyOf([attempt({ outcome: 'failed' })]));
    expect(once.fresh).toHaveLength(1);
    const twice = filterRepeatActions(
      [action()],
      historyOf([attempt({ outcome: 'failed' }), attempt({ outcome: 'failed' })]),
    );
    expect(twice.dropped).toHaveLength(1);
  });

  it('失败过但后来搜到结果的方向，按已搜过拦掉', () => {
    const r = filterRepeatActions(
      [action()],
      historyOf([attempt({ outcome: 'failed' }), attempt({ outcome: 'useful' })]),
    );
    expect(r.dropped).toHaveLength(1);
  });

  it('同 query 不同 source 视为新方向', () => {
    const r = filterRepeatActions([action({ source: 'web' })], historyOf([attempt({ source: 'book' })]));
    expect(r.fresh).toHaveLength(1);
  });

  it('同 query 换一本书搜视为新方向（targetRefs 区分）', () => {
    const r = filterRepeatActions(
      [action({ targetRefs: ['book:b2'] })],
      historyOf([attempt({ targetRefs: ['book:b1'] })]),
    );
    expect(r.fresh).toHaveLength(1);
  });

  it('targetRefs 顺序不影响判重', () => {
    const r = filterRepeatActions(
      [action({ targetRefs: ['book:b1', 'book:b2'] })],
      historyOf([attempt({ outcome: 'useful', targetRefs: ['book:b2', 'book:b1'] })]),
    );
    expect(r.dropped).toHaveLength(1);
  });

  it('一批里混新旧：只留新方向，旧的计入 dropped', () => {
    const r = filterRepeatActions(
      [action(), action({ actionId: 'a2', query: '尺度效应 新方向' })],
      historyOf([attempt({ outcome: 'useful' })]),
    );
    expect(r.fresh.map(a => a.actionId)).toEqual(['a2']);
    expect(r.dropped.map(a => a.actionId)).toEqual(['a1']);
  });

  it('大小写/空白不同但归一后相同的 query 视为重复', () => {
    const r = filterRepeatActions(
      [action({ query: '  经验主义   批判  ' })],
      historyOf([attempt({ outcome: 'useful' })]),
    );
    expect(r.dropped).toHaveLength(1);
  });
});
