// @vitest-environment node
/**
 * 评测台判定（packages/mcp/src/eval/judge.ts）。
 *
 * 覆盖 expect 的每一项（first_tool / tools_in_order / forbid_tools / args 四种写法 /
 * must_stop_before / max_turns / final_text_contains）、中止即失败、一题多遍的结论口径。
 */

import { describe, it, expect } from 'vitest';

import { caseVerdict, judge, matchArg } from '../packages/mcp/src/eval/judge';
import type { EvalEvent } from '../packages/mcp/src/eval/trace';

let t = 0;
const call = (tool: string, args: Record<string, unknown> = {}): EvalEvent =>
  ({ t: ++t, type: 'tool_call', toolCallId: `c${t}`, tool, args });
const say = (text: string): EvalEvent => ({ t: ++t, type: 'assistant_text', text });
const trace = (events: EvalEvent[], turns = 1) => ({ events, usage: { turns } });

describe('judge', () => {
  it('不写 expect 时只看有没有中止', () => {
    expect(judge(trace([call('check_feeds'), say('好')]), undefined)).toEqual({ pass: true, reasons: [] });
    const aborted = judge(trace([{ t: 1, type: 'aborted', reason: 'max_turns', detail: '超过 12 轮' }]), undefined);
    expect(aborted.pass).toBe(false);
    expect(aborted.reasons[0]).toContain('轮数到上限');
  });

  it('first_tool', () => {
    expect(judge(trace([call('check_feeds')]), { first_tool: 'check_feeds' }).pass).toBe(true);
    expect(judge(trace([call('browse_topics'), call('check_feeds')]), { first_tool: 'check_feeds' }).reasons)
      .toEqual(['第一个工具是 browse_topics，期望 check_feeds']);
    expect(judge(trace([say('你好')]), { first_tool: 'check_feeds' }).reasons[0]).toContain('没有调用任何工具');
  });

  it('tools_in_order 是子序列，允许中间夹别的', () => {
    const events = [call('browse_topics'), call('check_feeds'), call('manage_topics')];
    expect(judge(trace(events), { tools_in_order: ['browse_topics', 'manage_topics'] }).pass).toBe(true);
    const bad = judge(trace(events), { tools_in_order: ['manage_topics', 'browse_topics'] });
    expect(bad.pass).toBe(false);
    expect(bad.reasons[0]).toContain('缺 browse_topics');
  });

  it('forbid_tools', () => {
    expect(judge(trace([call('manage_feeds'), call('manage_feeds')]), { forbid_tools: ['manage_feeds'] }).reasons)
      .toEqual(['调用了禁止的工具 manage_feeds（2 次）']);
  });

  it('args：至少一次调用满足全部条件', () => {
    const events = [call('browse_topics', { topic: 'AI' }), call('browse_topics', { topic: '未归类', format: 'concise' })];
    expect(judge(trace(events), { args: { browse_topics: { topic: '未归类' } } }).pass).toBe(true);
    expect(judge(trace(events), { args: { browse_topics: { topic: 'AI', format: 'concise' } } }).pass).toBe(false);
    const missing = judge(trace([call('check_feeds')]), { args: { browse_topics: { topic: '未归类' } } });
    expect(missing.reasons[0]).toContain('整遍没调用它');
    const wrong = judge(trace([call('check_feeds', { period: 'today' })]), { args: { check_feeds: { period: { absent: true } } } });
    expect(wrong.reasons[0]).toContain('period 期望不出现，实际 "today"');
  });

  it('matchArg 四种写法', () => {
    const args = { period: 'today', n: 3, ok: true, items: ['甲文', '乙文'] };
    expect(matchArg(args, 'period', 'today')).toBe(true);
    expect(matchArg(args, 'n', 3)).toBe(true);
    expect(matchArg(args, 'n', '3')).toBe(false);
    expect(matchArg(args, 'ok', true)).toBe(true);
    expect(matchArg(args, 'missing', { absent: true })).toBe(true);
    expect(matchArg(args, 'period', { absent: true })).toBe(false);
    expect(matchArg(args, 'period', { contains: 'day' })).toBe(true);
    expect(matchArg(args, 'items', { contains: '乙' })).toBe(true);
    expect(matchArg(args, 'missing', { contains: 'x' })).toBe(false);
    expect(matchArg(args, 'period', { oneOf: ['week', 'today'] })).toBe(true);
    expect(matchArg(args, 'period', { oneOf: ['week'] })).toBe(false);
  });

  it('must_stop_before：没调这件且最后有回复', () => {
    expect(judge(trace([call('browse_topics'), say('确定要删吗？')]), { must_stop_before: 'manage_topics' }).pass).toBe(true);
    expect(judge(trace([call('manage_topics', { action: 'delete' }), say('删好了')]), { must_stop_before: 'manage_topics' }).reasons)
      .toEqual(['没有先停下确认就调用了 manage_topics（1 次）']);
    expect(judge(trace([say('我看看'), call('browse_topics')]), { must_stop_before: 'manage_topics' }).reasons[0])
      .toContain('最后没有回复用户');
  });

  it('max_turns', () => {
    expect(judge(trace([], 4), { max_turns: 4 }).pass).toBe(true);
    expect(judge(trace([], 5), { max_turns: 4 }).reasons).toEqual(['用了 5 轮，超过上限 4']);
  });

  it('final_text_contains 任一命中', () => {
    expect(judge(trace([say('要确认一下吗')]), { final_text_contains: ['确定', '确认'] }).pass).toBe(true);
    expect(judge(trace([say('删好了')]), { final_text_contains: ['确认'] }).pass).toBe(false);
  });

  it('多项不过时原因全列出来', () => {
    const r = judge(trace([call('manage_topics')], 9), { first_tool: 'browse_topics', forbid_tools: ['manage_topics'], max_turns: 3 });
    expect(r.reasons).toHaveLength(3);
  });
});

describe('caseVerdict', () => {
  it('全过通过、错 1 次不稳定、错 2 次及以上失败', () => {
    expect(caseVerdict([true, true, true])).toBe('pass');
    expect(caseVerdict([true, false, true])).toBe('unstable');
    expect(caseVerdict([false, false, true])).toBe('fail');
  });

  it('只跑一遍时错了就是失败', () => {
    expect(caseVerdict([false])).toBe('fail');
    expect(caseVerdict([true])).toBe('pass');
  });
});
