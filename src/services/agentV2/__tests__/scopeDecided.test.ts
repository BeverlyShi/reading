/**
 * scopeDecided.test.ts — 第一轮工具调用 → research_scope_decided（C.3）
 *
 * 范围判断内化进 agent 之后，「模型到底决定搜哪几本」只有第一轮的 tool_calls 看得出来。
 * 这里钉住三件事：文案怎么拼（指定书 / 不指定 bookId / 带联网）、只发一次、
 * 第一轮直接作答时根本不发（那时没有「范围」这回事，三阶段卡靠 hasContent 推进）。
 */
import { describe, it, expect } from 'vitest';

import { createDriverEventAdapter, sandboxScopeSummary } from '../agentRunEventAdapter';
import { assembleTaskPacket } from '../agent/contextAssembly';
import type { AgentRunEvent } from '../agent/agentDriver';

const packet = assembleTaskPacket({
  question: '两本书对苦难的写法有什么不同？',
  books: [
    { bookId: 'b1', title: '活着' },
    { bookId: 'b2', title: '许三观卖血记' },
  ],
  taskScope: { topicIds: [], bookIds: [], mode: 'library' },
  retrievalGrant: { allowedBookIds: ['b1', 'b2'],
  preferredBookIds: ['b1', 'b2'], webAllowed: true },
  researchSessionId: 'rs_1',
  conversationId: 'conv_1',
});

function modelCall(
  calls: Array<{ name: string; args: string }>,
  round = 1,
): AgentRunEvent {
  return {
    type: 'model_call',
    round,
    durationMs: 1,
    decision: calls.length > 0 ? { kind: 'tool_calls', calls } : { kind: 'final_answer' },
    requestMessages: [],
  };
}

function collect(events: AgentRunEvent[]): string[] {
  const emitted: string[] = [];
  const adapt = createDriverEventAdapter(packet, 'rs_1', event => {
    if (event.type === 'research_scope_decided') emitted.push(event.scopeSummary);
  });
  for (const event of events) adapt(event);
  return emitted;
}

describe('research_scope_decided', () => {
  it('第一轮点名两本书 → 书名拼接', () => {
    expect(collect([modelCall([
      { name: 'search_book', args: '{"query":"苦难","bookId":"b1"}' },
      { name: 'search_book', args: '{"query":"苦难","bookId":"b2"}' },
    ])])).toEqual(['《活着》、《许三观卖血记》']);
  });

  it('不传 bookId → 全部可检索的书（N 本），不拼一整份书单', () => {
    expect(collect([modelCall([
      { name: 'search_book', args: '{"query":"苦难"}' },
    ])])).toEqual(['全部可检索的书（2 本）']);
  });

  it('同时发了联网 → 追加「+ 联网」；纯联网只写联网', () => {
    expect(collect([modelCall([
      { name: 'search_book', args: '{"query":"苦难","bookId":"b1"}' },
      { name: 'search_web', args: '{"query":"余华 苦难"}' },
    ])])).toEqual(['《活着》 + 联网']);
    expect(collect([modelCall([
      { name: 'search_web', args: '{"query":"今天的股价"}' },
    ])])).toEqual(['联网']);
  });

  it('只发一次：第二轮换了范围也不再发', () => {
    expect(collect([
      modelCall([{ name: 'search_book', args: '{"query":"q","bookId":"b1"}' }]),
      modelCall([{ name: 'search_book', args: '{"query":"q","bookId":"b2"}' }], 2),
    ])).toEqual(['《活着》']);
  });

  it('第一轮直接作答（无工具调用）→ 不发', () => {
    expect(collect([modelCall([])])).toEqual([]);
  });

  it('参数不是合法 JSON / 认不出工具时不发空事件', () => {
    expect(collect([modelCall([{ name: 'search_book', args: '{坏 JSON' }])]))
      .toEqual(['全部可检索的书（2 本）']);
    expect(collect([modelCall([{ name: 'mystery_tool', args: '{}' }])])).toEqual([]);
  });

  it('bookId 是书单外的 id 时原样展示，不假装认识它', () => {
    expect(collect([modelCall([{ name: 'search_book', args: '{"bookId":"b9"}' }])]))
      .toEqual(['《b9》']);
  });
});

/**
 * research_loop_started 的事前范围（scopeSummary）报的必须是**沙箱**，不是整份书目：
 * 后者是「焦点 ∪ 全库清单（最多 40 本）」，范围收窄到三本时用户会看到四十个书名；
 * 而模型首轮直接作答时 research_scope_decided 根本不发，这条错的就是用户唯一看到的范围。
 */
describe('research_loop_started 的事前范围', () => {
  const shelf = Array.from({ length: 12 }, (_, i) => ({ bookId: `b${i + 1}`, title: `书${i + 1}` }));

  function packetWith(allowedBookIds: string[]) {
    return assembleTaskPacket({
      question: '问题',
      books: shelf,
      taskScope: { topicIds: [], bookIds: [], mode: 'library' },
      retrievalGrant: { allowedBookIds, preferredBookIds: allowedBookIds, webAllowed: true },
      researchSessionId: 'rs_1',
      conversationId: 'conv_1',
    });
  }

  it('沙箱窄于书目 → 报的是沙箱那几本', () => {
    expect(sandboxScopeSummary(packetWith(['b2', 'b5']))).toBe('《书2》、《书5》');
  });

  it('沙箱等于全书架 → 报总数，不拼一整份书单', () => {
    expect(sandboxScopeSummary(packetWith(shelf.map(book => book.bookId))))
      .toBe('全部可检索的书（12 本）');
  });

  it('沙箱为空 → 仅联网', () => {
    expect(sandboxScopeSummary(packetWith([]))).toBe('无可检索的书（仅联网）');
  });
});
