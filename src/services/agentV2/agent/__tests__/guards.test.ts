/**
 * guards.test.ts — 护栏：精确去重 / 两个预算池分开计 / token 硬顶 / 一次性收口（硬切阶段 3）
 */
import { describe, it, expect } from 'vitest';

import { createAgentGuards } from '../guards';
import { DEFAULT_AGENT_LIMITS } from '../limits';

const LIMITS = { maxRounds: 8, maxSearchCalls: 2, maxPageReads: 2, tokenHardCap: 1000 };

describe('createAgentGuards 去重', () => {
  it('同工具同参数（键序不同）判为重复，并回指上次的别名区间', () => {
    const guards = createAgentGuards(LIMITS);
    expect(guards.checkCall('search_book', '{"query":"福贵"}')).toBeNull();
    guards.recordCall('search_book', '{"query":"福贵"}', ['src_1', 'src_2', 'src_3']);

    const hit = guards.checkCall('search_book', '{ "query" : "福贵" }');
    expect(hit?.kind).toBe('dedup');
    expect(hit?.detail).toContain('src_1~src_3');
  });

  it('上次没有产出证据时给出无结果版文案', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall('search_web', '{"query":"x"}', []);
    expect(guards.checkCall('search_web', '{"query":"x"}')?.detail).toContain('没有拿到任何结果');
  });

  it('参数不同不算重复', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall('search_book', '{"query":"a"}', ['src_1']);
    expect(guards.checkCall('search_book', '{"query":"b"}')).toBeNull();
  });
});

describe('createAgentGuards 预算', () => {
  it('search_book / search_web 计入检索池，fetch_url 计入读页池', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall('search_book', '{"query":"a"}', []);
    guards.recordCall('search_web', '{"query":"b"}', []);
    guards.recordCall('fetch_url', '{"url":"https://x"}', []);
    expect(guards.snapshot()).toEqual({ searchCalls: 2, pageReads: 1, totalTokens: 0 });
  });

  it('检索池耗尽触发 budget_exhausted', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall('search_book', '{"query":"a"}', []);
    guards.recordCall('search_book', '{"query":"b"}', []);
    expect(guards.checkClosure(1)?.kind).toBe('budget_exhausted');
  });

  it('读页池单独耗尽也触发收口（检索池还有余额）', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall('fetch_url', '{"url":"a"}', []);
    guards.recordCall('fetch_url', '{"url":"b"}', []);
    const closure = guards.checkClosure(1);
    expect(closure?.kind).toBe('page_reads_exhausted');
    expect(guards.snapshot().searchCalls).toBe(0);
  });

  it('token 累计过硬顶触发 token_cap', () => {
    const guards = createAgentGuards(LIMITS);
    guards.addTokens(600);
    expect(guards.checkClosure(1)).toBeNull();
    guards.addTokens(400);
    expect(guards.checkClosure(1)?.kind).toBe('token_cap');
  });

  it('轮次到顶触发 round_exhausted，且收口只触发一次', () => {
    const guards = createAgentGuards(LIMITS);
    expect(guards.checkClosure(7)).toBeNull();
    expect(guards.checkClosure(8)?.kind).toBe('round_exhausted');
    expect(guards.checkClosure(8)).toBeNull();
  });

  it('默认上限就是 limits.ts 的常量', () => {
    expect(DEFAULT_AGENT_LIMITS).toEqual({
      maxRounds: 8,
      maxSearchCalls: 12,
      maxPageReads: 6,
      tokenHardCap: 200_000,
    });
  });
});
