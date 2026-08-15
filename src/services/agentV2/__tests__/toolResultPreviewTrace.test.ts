/**
 * toolResultPreviewTrace.test.ts — 工具回执必须进 trace（评测平台 trace 对齐单 Agent Loop）
 *
 * 此前 transcript 的 tool_result 只落 `evidenceAliases.join('、')`，于是凡是不产证据的返回
 * 在 trace 里就是一个空字符串——`scope_denied`（越过检索沙箱）、`import_denied`（越过导入
 * 来源沙箱）、零命中、参数缺失全都长得一模一样。写操作与沙箱拒绝因此在评测平台上不可见。
 *
 * 这里钉住两条：有证据时仍以别名为准（引用校验的抓手不能被回执文本挤掉），
 * 没有证据时落模型真正读到的那段回执。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { AgentRunEvent } from '../agent/agentDriver';
import { assembleTaskPacket } from '../agent/contextAssembly';

const traceV2Transcript = vi.fn();
vi.mock('../traceAdapter', () => ({
  traceV2Transcript: (...args: unknown[]) => traceV2Transcript(...args),
  traceV2AgentLoop: vi.fn(),
}));

const { createDriverEventAdapter } = await import('../agentRunEventAdapter');

const packet = assembleTaskPacket({
  question: '这本书怎么说的？',
  books: [{ bookId: 'b1', title: '活着' }],
  taskScope: { topicIds: [], bookIds: ['b1'], mode: 'explicit' },
  retrievalGrant: { allowedBookIds: ['b1'],
  preferredBookIds: ['b1'], webAllowed: false },
  researchSessionId: 'rs_1',
  conversationId: 'conv_1',
});

function toolResult(over: Partial<Extract<AgentRunEvent, { type: 'tool_result' }>>): AgentRunEvent {
  return {
    type: 'tool_result',
    round: 1,
    tool: 'search_book',
    args: '{"query":"苦难"}',
    resultCount: 0,
    evidenceAliases: [],
    resultPreview: '',
    ...over,
  };
}

/** 跑一遍适配器，取 transcript 落的 tool_result 条目 */
function transcriptContentOf(event: AgentRunEvent): string {
  const adapt = createDriverEventAdapter(packet, 'rs_1', () => {});
  adapt(event);
  const entry = traceV2Transcript.mock.calls
    .map(call => call[1] as { kind: string; content?: string })
    .find(e => e.kind === 'tool_result');
  return entry?.content ?? '';
}

describe('工具回执落 trace', () => {
  beforeEach(() => traceV2Transcript.mockClear());

  it('scope_denied 这类无证据的回执落原文，而不是空字符串', () => {
    const denial = 'scope_denied：bookId「b9」不在本轮检索范围内，未执行检索。本轮可搜：b1（活着）';
    expect(transcriptContentOf(toolResult({ resultPreview: denial }))).toBe(denial);
  });

  it('import_denied 同理——写操作被来源沙箱拦下必须留痕', () => {
    const denial = '~/Documents/合同.pdf：import_denied——这不是用户在本次对话里给出的来源，未执行导入。';
    expect(transcriptContentOf(toolResult({
      tool: 'import_to_bookshelf',
      resultPreview: denial,
    }))).toBe(denial);
  });

  it('有证据时仍以别名为准（引用校验的抓手不被回执文本挤掉）', () => {
    expect(transcriptContentOf(toolResult({
      resultCount: 2,
      evidenceAliases: ['src_1', 'src_2'],
      resultPreview: '这段回执文本不应该出现在 transcript 里',
    }))).toBe('src_1、src_2');
  });
});
