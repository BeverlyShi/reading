/**
 * guards.test.ts — 护栏：精确去重 / 两个预算池分开计 / token 硬顶 / 一次性收口（硬切阶段 3）
 */
import { describe, it, expect } from 'vitest';

import { createAgentGuards } from '../guards';
import { DEFAULT_AGENT_LIMITS } from '../limits';
import { READ_OUTLINE, SUBMIT_CANVAS_CHANGE_PLAN } from '../tools';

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
    expect(guards.snapshot()).toEqual({ searchCalls: 2, pageReads: 1, importCalls: 0, totalTokens: 0 });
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
      maxImportCalls: 4,
    });
  });
});

describe('createAgentGuards 动作类工具（写操作）', () => {
  const IMPORT = 'import_to_bookshelf';
  const sources = (...values: string[]) =>
    JSON.stringify({ sources: values.map(value => ({ kind: 'file', value })) });

  it('重复导入的措辞不再劝它换个说法再试一次', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall(IMPORT, sources('/x/a.pdf'), []);
    const hit = guards.checkCall(IMPORT, sources('/x/a.pdf'));
    expect(hit?.kind).toBe('dedup');
    // 取材类那句「没拿到任何结果，请换措辞或换工具」在这里等于劝模型再写一次
    expect(hit?.detail).not.toContain('没有拿到任何结果');
    expect(hit?.detail).not.toContain('换措辞');
    expect(hit?.detail).toContain('已经生效的写操作');
  });

  it('只换展示名不算新调用——那是装饰性字段，改一个字就绕开判重等于没判', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall(IMPORT, JSON.stringify({
      sources: [{ kind: 'file', value: '/x/a.pdf', name: 'a.pdf' }],
    }), []);
    const hit = guards.checkCall(IMPORT, JSON.stringify({
      sources: [{ kind: 'file', value: '/x/a.pdf', name: '深度工作' }],
    }));
    expect(hit?.kind).toBe('dedup');
  });

  it('来源顺序不同也是同一次调用', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall(IMPORT, sources('/x/a.pdf', '/x/b.pdf'), []);
    expect(guards.checkCall(IMPORT, sources('/x/b.pdf', '/x/a.pdf'))?.kind).toBe('dedup');
  });

  it('换了来源就是新调用，照常放行', () => {
    const guards = createAgentGuards(LIMITS);
    guards.recordCall(IMPORT, sources('/x/a.pdf'), []);
    expect(guards.checkCall(IMPORT, sources('/x/c.pdf'))).toBeNull();
  });

  it('写操作单独计数、单独封顶，且不触发强制收口', () => {
    const guards = createAgentGuards({ ...LIMITS, maxImportCalls: 2 });
    guards.recordCall(IMPORT, sources('/x/a.pdf'), []);
    guards.recordCall(IMPORT, sources('/x/b.pdf'), []);
    expect(guards.snapshot()).toMatchObject({ importCalls: 2, searchCalls: 0 });

    const capped = guards.checkCall(IMPORT, sources('/x/c.pdf'));
    expect(capped?.kind).toBe('import_capped');
    expect(capped?.detail).toContain('导入内容');
    // 收口是取材预算的语义：为一次写操作把整轮对话掐停是另一回事
    expect(guards.checkClosure(1)).toBeNull();
  });
});

/**
 * 提炼任务的救生索（大纲 2.0 风险清单）：「收口护栏不给提交工具留活路 → 说写了没写」。
 * 与样例集无关（那是模型行为），所以钉在护栏这里。
 */
describe('createAgentGuards 提炼任务：预算见底时仍能提交', () => {
  const limits = { ...DEFAULT_AGENT_LIMITS, maxSearchCalls: 1, maxRounds: 6 };

  it('AC-点击入口的提炼任务：检索预算耗尽的那一轮仍放行工具调用，并点名提交工具', () => {
    const guards = createAgentGuards(limits, { extractionTask: true });
    guards.recordCall('search_book', '{"query":"分税制"}', []);
    const closure = guards.checkClosure(2);
    expect(closure?.kind).toBe('budget_exhausted');
    expect(closure?.toolChoice).toBe('auto');
    expect(closure?.detail).toContain('submit_canvas_change_plan');
  });

  it('AC-对话入口没有提炼载荷时，「读过大纲」同样算提炼中', () => {
    const guards = createAgentGuards(limits);
    guards.recordCall(READ_OUTLINE, '{"topicId":"t1"}', []);
    guards.recordCall('search_book', '{"query":"分税制"}', []);
    expect(guards.checkClosure(2)?.toolChoice).toBe('auto');
  });

  it('AC-已经提交过就不再留活路：照常硬收口', () => {
    const guards = createAgentGuards(limits, { extractionTask: true });
    guards.recordCall(SUBMIT_CANVAS_CHANGE_PLAN, '{"topicId":"t1"}', []);
    guards.recordCall('search_book', '{"query":"分税制"}', []);
    const closure = guards.checkClosure(2);
    expect(closure?.toolChoice).toBeUndefined();
    expect(closure?.detail).not.toContain('submit_canvas_change_plan');
  });

  it('AC-救生索只给一次，且提交工具本身不被去重护栏拦下', () => {
    const guards = createAgentGuards(limits, { extractionTask: true });
    guards.recordCall('search_book', '{"query":"分税制"}', []);
    expect(guards.checkClosure(2)?.toolChoice).toBe('auto');
    // 救过一次仍不提交 → 第二次收口是硬收口
    expect(guards.checkClosure(3)?.toolChoice).toBeUndefined();

    const args = '{"topicId":"t1","basedOnVersion":7}';
    guards.recordCall(SUBMIT_CANVAS_CHANGE_PLAN, args, []);
    expect(guards.checkCall(SUBMIT_CANVAS_CHANGE_PLAN, args)).toBeNull();
  });
});
