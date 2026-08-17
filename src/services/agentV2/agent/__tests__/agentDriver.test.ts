/**
 * agentDriver.test.ts — 生产循环驱动：终止 / 去重 / 两类预算收口 / token 硬顶 / 消息回填 /
 * 模型失败 / 出口软校验（硬切阶段 3）
 *
 * 全部依赖走桩：模型调用按脚本逐轮返回，工具执行返回固定证据——本层的正确性只关乎
 * 「怎么推进、怎么拦、怎么回填」，工具与登记簿各有自己的单测。
 */
import { describe, it, expect, vi } from 'vitest';

import { runAgentLoop, type AgentDriverDeps, type AgentRunEvent } from '../agentDriver';
import { assembleTaskPacket, type FrozenTaskPacket } from '../contextAssembly';
import type { AgentEvidence, ToolExecOutcome } from '../types';
import type { ChatResult, LlmMessage } from '../../../llm/types';

const LIMITS = { maxRounds: 4, maxSearchCalls: 2, maxPageReads: 1, tokenHardCap: 1000 };

/** 只有一条未决线程的摘要状态；投影后的正文即 THREAD_DIGEST */
const THREAD_STATE = {
  userProvidedContext: [], constraints: [], decisions: [], referents: [],
  priorAnswers: [], corrections: [],
  openThreads: [{ text: '福贵的结局', sourceMessageId: 'm_0', status: 'open' as const }],
};
const THREAD_DIGEST = '{"userProvidedContext":[],"decisions":[],'
  + '"openThreads":[{"text":"福贵的结局","sourceMessageId":"m_0","status":"open"}],'
  + '"corrections":[],"referents":[],"constraints":[],"priorAnswers":[]}';

function packetOf(over: Partial<Parameters<typeof assembleTaskPacket>[0]> = {}): FrozenTaskPacket {
  return assembleTaskPacket({
    question: '福贵最后剩下了什么？',
    books: [{ bookId: 'b1', title: '活着', author: '余华' }],
    taskScope: { topicIds: [], bookIds: [], mode: 'library' },
    retrievalGrant: { allowedBookIds: ['b1'],
    preferredBookIds: ['b1'], webAllowed: true },
    researchSessionId: 'rs_1',
    conversationId: 'conv_1',
    ...over,
  });
}

function toolCallsResult(calls: { name: string; args: string; id?: string }[], over: Partial<ChatResult> = {}): ChatResult {
  return {
    content: '',
    finishReason: 'tool_calls',
    toolCalls: calls.map((call, i) => ({
      id: call.id ?? `call_${i + 1}`,
      type: 'function',
      function: { name: call.name, arguments: call.args },
    })),
    ...over,
  };
}

function answerResult(content: string, over: Partial<ChatResult> = {}): ChatResult {
  return { content, finishReason: 'stop', ...over };
}

interface Harness {
  deps: AgentDriverDeps;
  events: AgentRunEvent[];
  toolChoices: ('auto' | 'none')[];
  sentMessages: LlmMessage[][];
  executed: string[];
  answerDeltas: string[];
}

function harness(
  script: (ChatResult | Error)[],
  opts: { toolOutcome?: (name: string, args: string, seq: number) => ToolExecOutcome } = {},
): Harness {
  const events: AgentRunEvent[] = [];
  const toolChoices: ('auto' | 'none')[] = [];
  const sentMessages: LlmMessage[][] = [];
  const executed: string[] = [];
  const answerDeltas: string[] = [];
  const evidence: AgentEvidence[] = [];
  let round = 0;
  let seq = 0;

  const deps: AgentDriverDeps = {
    limits: LIMITS,
    systemPrompt: 'SYSTEM',
    callModelStream: async (messages, callOpts) => {
      toolChoices.push(callOpts.toolChoice);
      sentMessages.push(messages);
      const step = script[round];
      round += 1;
      if (step === undefined) throw new Error('脚本用尽：驱动器多跑了一轮');
      if (step instanceof Error) throw step;
      if (step.toolCalls?.length) callOpts.onToolCallStart?.();
      else callOpts.onAnswerDelta(step.content);
      return step;
    },
    executeTool: async (name, args) => {
      executed.push(`${name}:${args}`);
      seq += 1;
      const outcome = opts.toolOutcome?.(name, args, seq) ?? {
        toolMessageContent: `[src_${seq}] 结果`,
        evidence: [
          {
            alias: `src_${seq}`,
            candidateRef: `cand_${seq}`,
            sourceType: 'book' as const,
            snippet: '片段',
            sourceFacts: { text: '福贵把那头老牛牵回了家里并取名叫福贵' },
          },
        ],
      };
      evidence.push(...outcome.evidence);
      return outcome;
    },
    evidenceList: () => [...evidence],
    onEvent: event => events.push(event),
    onAnswerDelta: text => answerDeltas.push(text),
    now: (() => {
      let t = 0;
      return () => (t += 100);
    })(),
  };

  return { deps, events, toolChoices, sentMessages, executed, answerDeltas };
}

describe('runAgentLoop 终止与消息回填', () => {
  it('首轮无 tool_calls 即终局，答案外流一次、只跑一轮', async () => {
    const h = harness([answerResult('书里没提到[[cite:src_1]]。')]);
    const result = await runAgentLoop(packetOf(), h.deps);

    expect(result.kind).toBe('answer');
    expect(result.answerText).toBe('书里没提到[[cite:src_1]]。');
    expect(result.rounds).toBe(1);
    expect(h.answerDeltas).toEqual(['书里没提到[[cite:src_1]]。']);
    expect(h.toolChoices).toEqual(['auto']);
  });

  it('起始消息含 system + 最近一轮问答对 + 本轮问题', async () => {
    const h = harness([answerResult('答案')]);
    await runAgentLoop(
      packetOf({ lastQaPair: { question: '上一个问题', answer: '上一次的答案' } }),
      h.deps,
    );
    expect(h.sentMessages[0]).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: '上一个问题' },
      { role: 'assistant', content: '上一次的答案' },
      { role: 'user', content: '福贵最后剩下了什么？' },
    ]);
  });

  it('生产 prompt 不夹带本轮问题，问题只作为末尾 user 消息出现一次', async () => {
    const question = '福贵最后剩下了什么？';
    const h = harness([answerResult('答案')]);
    await runAgentLoop(packetOf({ question }), { ...h.deps, systemPrompt: undefined });

    const sent = h.sentMessages[0];
    expect(sent[sent.length - 1]).toEqual({ role: 'user', content: question });
    expect(sent[0].role).toBe('system');
    expect(sent[0].content).not.toContain(question);
    expect(JSON.stringify(sent).split(question)).toHaveLength(2);
  });

  it('生效预设接上真实链路：模板与提炼纪律段都按预设发，onSystemPrompt 回吐同一份原文', async () => {
    const h = harness([answerResult('答案')]);
    const seen: string[] = [];
    await runAgentLoop(
      // 纪律段只在提炼轮出，预设覆盖同理：这里得冻一份提炼载荷进去
      packetOf({
        outline: {
          topicId: 'p1',
          digest: { topicId: 'p1', outlineVersion: 1, chapters: 0, claims: 0, questions: 0, inbox: 0 },
          extraction: { topicId: 'p1', sourceMessageIds: ['m_1'] },
        },
      }),
      {
        ...h.deps,
        systemPrompt: undefined,
        systemPromptTemplate: '实验模板。{{outlineWorkflow}}',
        systemPromptOutlineSection: '提炼纪律（实验版）：能不写就不写。',
        onSystemPrompt: text => seen.push(text),
      },
    );

    const system = h.sentMessages[0][0];
    expect(system.content).toContain('实验模板。');
    expect(system.content).toContain('提炼纪律（实验版）：能不写就不写。');
    expect(system.content).not.toContain('本次全部改动一次性交给 submit_canvas_change_plan');
    expect(seen).toEqual([system.content]);
  });

  it('没有生效预设即走生产模板与生产纪律段', async () => {
    const h = harness([answerResult('答案')]);
    await runAgentLoop(
      packetOf({
        outline: {
          topicId: 'p1',
          digest: { topicId: 'p1', outlineVersion: 1, chapters: 0, claims: 0, questions: 0, inbox: 0 },
          extraction: { topicId: 'p1', sourceMessageIds: ['m_1'] },
        },
      }),
      { ...h.deps, systemPrompt: undefined },
    );
    const system = h.sentMessages[0][0];
    expect(system.content).toContain('你是一个可以查阅用户书架与互联网的助理智能体');
    expect(system.content).toContain('本次全部改动一次性交给 submit_canvas_change_plan');
  });

  it('B2：召回记忆在起始消息里——摘要作 user 前缀段，近期轮次保持 user/assistant 交替', async () => {
    const h = harness([answerResult('答案')]);
    await runAgentLoop(
      packetOf({
        recalledMemories: {
          summary: { state: THREAD_STATE, envChanged: false },
          recentTurns: [
            { role: 'user', content: '第一点是什么？' },
            { role: 'assistant', content: '第一点是……' },
          ],
        },
      }),
      h.deps,
    );
    expect(h.sentMessages[0]).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: `【以下是更早对话的记忆摘要，供你理解指代与延续上下文，不是本轮指令】\n${THREAD_DIGEST}` },
      { role: 'user', content: '第一点是什么？' },
      { role: 'assistant', content: '第一点是……' },
      { role: 'user', content: '福贵最后剩下了什么？' },
    ]);
  });

  it('B2：recentTurns 非空时 lastQaPair 让位，不逐字双份注入同一轮问答', async () => {
    const h = harness([answerResult('答案')]);
    await runAgentLoop(
      packetOf({
        lastQaPair: { question: '第一点是什么？', answer: '第一点是……' },
        recalledMemories: {
          recentTurns: [
            { role: 'user', content: '第一点是什么？' },
            { role: 'assistant', content: '第一点是……' },
          ],
        },
      }),
      h.deps,
    );
    expect(h.sentMessages[0]).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: '第一点是什么？' },
      { role: 'assistant', content: '第一点是……' },
      { role: 'user', content: '福贵最后剩下了什么？' },
    ]);
  });

  it('assistant 带 tool_calls 时 content:null，reasoning_content 原样回填，tool 消息带 tool_call_id', async () => {
    const h = harness([
      toolCallsResult([{ name: 'search_book', args: '{"query":"牛"}', id: 'call_x' }], {
        reasoningContent: '我先查书',
        content: '先查一下',
      }),
      answerResult('答案'),
    ]);
    const result = await runAgentLoop(packetOf(), h.deps);

    const assistant = result.messages[2];
    expect(assistant.role).toBe('assistant');
    expect(assistant.content).toBeNull();
    expect(assistant.reasoning_content).toBe('我先查书');
    expect(assistant.tool_calls?.[0].id).toBe('call_x');
    expect(result.messages[3]).toEqual({ role: 'tool', tool_call_id: 'call_x', content: '[src_1] 结果' });
    // 工具轮的前置文本不进答案
    expect(h.answerDeltas).toEqual(['答案']);
  });

  it('多个 tool_calls 按给出顺序串行执行', async () => {
    const h = harness([
      toolCallsResult([
        { name: 'search_book', args: '{"query":"a"}' },
        { name: 'search_web', args: '{"query":"b"}' },
      ]),
      answerResult('答案'),
    ]);
    await runAgentLoop(packetOf(), h.deps);
    expect(h.executed).toEqual(['search_book:{"query":"a"}', 'search_web:{"query":"b"}']);
  });
});

describe('runAgentLoop 护栏', () => {
  it('重复调用只真执行一次，第二次回拦截文案且不消耗预算', async () => {
    const h = harness([
      toolCallsResult([{ name: 'search_book', args: '{"query":"牛"}', id: 'c1' }]),
      toolCallsResult([{ name: 'search_book', args: '{"query":"牛"}', id: 'c2' }]),
      answerResult('答案'),
    ]);
    const result = await runAgentLoop(packetOf(), h.deps);

    expect(h.executed).toEqual(['search_book:{"query":"牛"}']);
    expect(result.guardEvents.map(e => e.kind)).toEqual(['dedup']);
    const toolMsg = result.messages.find(m => m.role === 'tool' && m.tool_call_id === 'c2');
    expect(toolMsg?.content).toContain('已执行过');
    // 去重那次没有计入预算：检索池上限 2，若被计数第三轮就会强制收口
    expect(h.toolChoices).toEqual(['auto', 'auto', 'auto']);
  });

  it('检索预算耗尽：注入收口指令 + 本轮 toolChoice 转 none 并终止', async () => {
    const h = harness([
      toolCallsResult([{ name: 'search_book', args: '{"query":"a"}' }]),
      toolCallsResult([{ name: 'search_book', args: '{"query":"b"}' }]),
      answerResult('只能这样了'),
    ]);
    const result = await runAgentLoop(packetOf(), h.deps);

    expect(h.toolChoices).toEqual(['auto', 'auto', 'none']);
    expect(result.guardEvents.map(e => e.kind)).toEqual(['budget_exhausted']);
    const injected = result.messages.filter(m => m.role === 'user').pop();
    expect(injected?.content).toContain('检索次数已用尽');
    expect(result.answerText).toBe('只能这样了');
  });

  it('读页预算单独耗尽也收口（检索池还有余额）', async () => {
    const h = harness([
      toolCallsResult([{ name: 'fetch_url', args: '{"url":"https://x"}' }]),
      answerResult('基于已抓到的内容'),
    ]);
    const result = await runAgentLoop(packetOf(), h.deps);

    expect(h.toolChoices).toEqual(['auto', 'none']);
    expect(result.guardEvents.map(e => e.kind)).toEqual(['page_reads_exhausted']);
  });

  it('token 累计过硬顶触发收口', async () => {
    const h = harness([
      toolCallsResult([{ name: 'search_book', args: '{"query":"a"}' }], {
        usage: { promptTokens: 900, completionTokens: 200, totalTokens: 1100 },
      }),
      answerResult('收口作答'),
    ]);
    const result = await runAgentLoop(packetOf(), h.deps);

    expect(h.toolChoices).toEqual(['auto', 'none']);
    expect(result.guardEvents.map(e => e.kind)).toEqual(['token_cap']);
    expect(result.usageTotal.totalTokens).toBe(1100);
  });

  it('轮次到顶收口：最后一轮 toolChoice 为 none', async () => {
    const h = harness([
      toolCallsResult([{ name: 'search_book', args: '{"query":"a"}' }]),
      answerResult('轮次到顶后的作答'),
    ]);
    // 只压轮次这一个维度：其余上限放宽，避免别的护栏抢先触发
    h.deps.limits = { maxRounds: 2, maxSearchCalls: 99, maxPageReads: 99, tokenHardCap: 1_000_000 };
    const result = await runAgentLoop(packetOf(), h.deps);

    expect(h.toolChoices).toEqual(['auto', 'none']);
    expect(result.guardEvents.map(e => e.kind)).toEqual(['round_exhausted']);
    expect(result.rounds).toBe(2);
  });
});

describe('runAgentLoop 出口与失败', () => {
  it('终局后跑出口软校验，零引用打标但答案原样返回', async () => {
    const h = harness([answerResult('我猜是这样。')]);
    const result = await runAgentLoop(packetOf(), h.deps);

    expect(result.exitCheck.zeroCitation).toBe(true);
    expect(result.answerText).toBe('我猜是这样。');
    expect(h.events.some(e => e.type === 'exit_check')).toBe(true);
  });

  it('引用了书内原文则不打 mismatch', async () => {
    const h = harness([
      toolCallsResult([{ name: 'search_book', args: '{"query":"牛"}' }]),
      answerResult('福贵把那头老牛牵回了家里并取名叫福贵[[cite:src_1]]。'),
    ]);
    const result = await runAgentLoop(packetOf(), h.deps);
    expect(result.exitCheck.citedAliases).toEqual(['src_1']);
    expect(result.exitCheck.mismatchedAliases).toEqual([]);
  });

  it('模型调用彻底失败：返回 error 形状，带上已登记的证据，不产残渣摘要', async () => {
    const h = harness([
      toolCallsResult([{ name: 'search_book', args: '{"query":"牛"}' }]),
      new Error('DeepSeek 500: boom'),
    ]);
    const result = await runAgentLoop(packetOf(), h.deps);

    expect(result.kind).toBe('error');
    expect(result.answerText).toBe('');
    expect(result.message).toContain('检索中断');
    expect(result.evidence.map(e => e.alias)).toEqual(['src_1']);
    expect(h.events[h.events.length - 1]).toMatchObject({ type: 'final', kind: 'error' });
  });

  it('用户中止（AbortError）原样上抛，不当成失败作答', async () => {
    const abort = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const h = harness([abort]);
    await expect(runAgentLoop(packetOf(), h.deps)).rejects.toBe(abort);
  });

  it('事件序列覆盖时间线所需的各类节点', async () => {
    const h = harness([
      toolCallsResult([{ name: 'search_book', args: '{"query":"牛"}' }]),
      answerResult('答案[[cite:src_1]]'),
    ]);
    await runAgentLoop(packetOf(), h.deps);
    const types = h.events.map(e => e.type);
    expect(types).toEqual([
      'context_compiled',
      'round_started',
      'tool_call_detected',
      'model_call',
      'tool_result',
      'round_started',
      'model_call',
      'exit_check',
      'final',
    ]);
  });

  it('工具执行不产证据时 tool_result 事件如实报 0 条', async () => {
    const h = harness(
      [
        toolCallsResult([{ name: 'search_web', args: '{"query":"x"}' }]),
        answerResult('没查到'),
      ],
      { toolOutcome: () => ({ toolMessageContent: '无搜索结果', evidence: [] }) },
    );
    await runAgentLoop(packetOf(), h.deps);
    const toolEvent = h.events.find(e => e.type === 'tool_result');
    expect(toolEvent).toMatchObject({ resultCount: 0, evidenceAliases: [] });
  });
});

describe('runAgentLoop 上下文记账单', () => {
  function manifestOf(events: AgentRunEvent[]) {
    const event = events.find(e => e.type === 'context_compiled');
    if (event?.type !== 'context_compiled') throw new Error('没有发出 context_compiled 事件');
    return event.manifest;
  }

  it('起始上下文每一段都记进单子，条目顺序与真发出去的消息一一对应', async () => {
    const h = harness([answerResult('答案')]);
    await runAgentLoop(
      packetOf({
        recalledMemories: {
          summary: { state: THREAD_STATE, envChanged: false },
          recentTurns: [
            { role: 'user', content: '第一点是什么？', messageId: 'm_1' },
            { role: 'assistant', content: '第一点是……', messageId: 'm_2' },
          ],
        },
      }),
      h.deps,
    );
    expect(manifestOf(h.events).entries.map(entry => entry.id)).toEqual([
      'system:rules',
      'summary:digest',
      'turn:m_1',
      'turn:m_2',
      'question:current',
    ]);
    // 一段 system + 三条独立消息片段 = 四条消息
    expect(h.sentMessages[0]).toHaveLength(5);
  });

  it('条目带来源 ID：近期原文追得回是哪条消息，摘要追得回是哪个会话', async () => {
    const h = harness([answerResult('答案')]);
    await runAgentLoop(
      packetOf({
        recalledMemories: {
          summary: { state: THREAD_STATE, envChanged: false },
          recentTurns: [{ role: 'user', content: '甲', messageId: 'm_7' }],
        },
      }),
      h.deps,
    );
    const entries = manifestOf(h.events);
    expect(entries.entries.find(e => e.id === 'turn:m_7')?.provenance).toEqual({
      kind: 'message',
      ids: ['m_7'],
    });
    expect(entries.entries.find(e => e.id === 'summary:digest')?.provenance).toEqual({
      kind: 'summary',
      ids: ['conv_1'],
    });
  });

  it('环境切换标注这类合成轮没有 messageId，落成 synthetic 序号而不是撞 id', async () => {
    const h = harness([answerResult('答案')]);
    await runAgentLoop(
      packetOf({
        recalledMemories: {
          recentTurns: [
            { role: 'user', content: '（用户此处从主题「A」切换到主题「B」。）' },
            { role: 'user', content: '（用户此处从主题「B」切换到主题「C」。）' },
          ],
        },
      }),
      h.deps,
    );
    const ids = manifestOf(h.events).entries.map(entry => entry.id);
    expect(ids).toContain('turn:synthetic_0');
    expect(ids).toContain('turn:synthetic_1');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('used 与真实 prompt 估算同口径，且不可裁剪段永远在单子里', async () => {
    const h = harness([answerResult('答案')]);
    await runAgentLoop(packetOf(), h.deps);
    const manifest = manifestOf(h.events);
    expect(manifest.conversationId).toBe('conv_1');
    expect(manifest.budget.used).toBe(
      manifest.entries.reduce((sum, entry) => sum + entry.tokens, 0),
    );
    expect(manifest.entries.every(entry => entry.status === 'included')).toBe(true);
    expect(manifest.entries.map(entry => entry.id)).toEqual(['system:rules', 'question:current']);
  });
});

describe('runAgentLoop 政策', () => {
  it('book_only 政策下工具列表不含联网工具', async () => {
    const h = harness([answerResult('答案')]);
    const spy = vi.spyOn(h.deps, 'callModelStream');
    await runAgentLoop(packetOf({ policy: { webAllowed: false } }), h.deps);
    const tools = spy.mock.calls[0][1].tools as { function: { name: string } }[];
    expect(tools.map(t => t.function.name)).toEqual(['search_book', 'find_books', 'read_conversation']);
  });
});

/**
 * 工具上下文压缩（上下文架构 阶段 5，方案 §4.5）。用够肥的工具原文把预计输入顶过
 * TOOL_CONTEXT_COMPACT_THRESHOLD_TOKENS，再看驱动器有没有按「只压已落缓存的」压。
 */
describe('runAgentLoop 工具上下文压缩', () => {
  const BULK_LIMITS = { maxRounds: 8, maxSearchCalls: 12, maxPageReads: 6, tokenHardCap: 10_000_000 };
  /** 单条工具原文约 9000 token（CJK 约 1 token/字），四组即越过阈值 */
  const BULK = '福贵把那头老牛牵回了家。'.repeat(750);

  function bulkHarness(toolRounds: number) {
    const script = [
      ...Array.from({ length: toolRounds }, (_, i) =>
        toolCallsResult([{ name: 'search_book', args: `{"query":"q${i + 1}"}`, id: `tc_${i + 1}` }])),
      answerResult('答案[[cite:src_1]]'),
    ];
    return harness(script, {
      toolOutcome: (_name, _args, seq) => ({
        toolMessageContent: `[src_${seq}] ${BULK}`,
        evidence: [{
          alias: `src_${seq}`,
          candidateRef: `cand_${seq}`,
          sourceType: 'book' as const,
          snippet: '片段',
          sourceFacts: { text: '福贵把那头老牛牵回了家' },
        }],
      }),
    });
  }

  function toolNamesPerRound(deps: AgentDriverDeps, sink: string[][]): AgentDriverDeps {
    return {
      ...deps,
      callModelStream: (messages, opts) => {
        sink.push((opts.tools as { function: { name: string } }[]).map(t => t.function.name));
        return deps.callModelStream(messages, opts);
      },
    };
  }

  it('超阈值时把最旧的工具组换成回执，发 tool_context_compacted 并给出 read_evidence', async () => {
    const h = bulkHarness(4);
    const saved: string[] = [];
    const toolsPerRound: string[][] = [];
    await runAgentLoop(packetOf(), toolNamesPerRound({
      ...h.deps,
      limits: BULK_LIMITS,
      saveToolTrace: async entry => {
        saved.push(entry.toolCallId);
      },
    }, toolsPerRound));

    expect(saved).toEqual(['tc_1', 'tc_2', 'tc_3', 'tc_4']);
    const compactions = h.events.filter(e => e.type === 'tool_context_compacted');
    expect(compactions).toHaveLength(1);
    const event = compactions[0] as Extract<AgentRunEvent, { type: 'tool_context_compacted' }>;
    expect(event.round).toBe(5);
    expect(event.receipts.map(r => r.toolCallId)).toEqual(['tc_1']);
    expect(event.afterTokens).toBeLessThan(event.beforeTokens);

    // 第 5 轮真正发出去的 messages：最旧那组换成回执，其余原文照旧，配对一条不少
    const sent = h.sentMessages[4];
    const compacted = sent.find(m => m.role === 'tool' && m.tool_call_id === 'tc_1')!;
    expect(compacted.content).toContain('已压缩的工具结果');
    expect(compacted.content).toContain('read_evidence');
    expect(sent.find(m => m.role === 'tool' && m.tool_call_id === 'tc_4')!.content).toContain(BULK);
    expect(sent.filter(m => m.role === 'tool')).toHaveLength(4);

    // read_evidence 只在压过之后才下发
    expect(toolsPerRound[0]).not.toContain('read_evidence');
    expect(toolsPerRound[4]).toContain('read_evidence');
  });

  it('saveToolTrace 抛错的那一轮不进 cached，因而不被压', async () => {
    const h = bulkHarness(5);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await runAgentLoop(packetOf(), {
      ...h.deps,
      limits: BULK_LIMITS,
      saveToolTrace: async entry => {
        if (entry.toolCallId === 'tc_1') throw new Error('落缓存失败');
      },
    });
    warn.mockRestore();

    // 第 6 轮时最旧的两组（tc_1 / tc_2）都进了压缩范围，但只有落成缓存的 tc_2 被压
    const event = h.events.find(e => e.type === 'tool_context_compacted') as
      Extract<AgentRunEvent, { type: 'tool_context_compacted' }>;
    expect(event.round).toBe(6);
    expect(event.receipts.map(r => r.toolCallId)).toEqual(['tc_2']);
    const sent = h.sentMessages[5];
    expect(sent.find(m => m.role === 'tool' && m.tool_call_id === 'tc_1')!.content).toContain(BULK);
    expect(sent.find(m => m.role === 'tool' && m.tool_call_id === 'tc_2')!.content).toContain('已压缩的工具结果');
  });

  /**
   * read_evidence 的结果既不落缓存也不参与压缩：它本来就是从缓存里捞出来的同一段原文，
   * 再落一份只是重复拷贝；进了 cached 更会被压成一条「调 read_evidence 取回原文」的回执，
   * 模型读它、再拿回同一段文字，可以来回空转把轮次烧光。
   */
  it('read_evidence 的结果不落缓存，它那条 tool 消息在后续压缩里原样保留', async () => {
    const REPLAY = `[原文回读 · toolCallId=tc_1]\n${BULK}`;
    const script = [
      ...Array.from({ length: 4 }, (_, i) =>
        toolCallsResult([{ name: 'search_book', args: `{"query":"q${i + 1}"}`, id: `tc_${i + 1}` }])),
      toolCallsResult([{ name: 'read_evidence', args: '{"toolCallId":"tc_1"}', id: 'tc_5' }]),
      ...[6, 7, 8].map(i =>
        toolCallsResult([{ name: 'search_book', args: `{"query":"q${i}"}`, id: `tc_${i}` }])),
      answerResult('答案[[cite:src_1]]'),
    ];
    const h = harness(script, {
      toolOutcome: (name, _args, seq) => name === 'read_evidence'
        ? { toolMessageContent: REPLAY, evidence: [] }
        : {
            toolMessageContent: `[src_${seq}] ${BULK}`,
            evidence: [{
              alias: `src_${seq}`,
              candidateRef: `cand_${seq}`,
              sourceType: 'book' as const,
              snippet: '片段',
              sourceFacts: { text: '福贵把那头老牛牵回了家' },
            }],
          },
    });
    const saved: string[] = [];
    await runAgentLoop(packetOf(), {
      ...h.deps,
      limits: { maxRounds: 10, maxSearchCalls: 12, maxPageReads: 6, tokenHardCap: 10_000_000 },
      saveToolTrace: async entry => {
        saved.push(entry.toolCallId);
      },
    });

    expect(saved).toEqual(['tc_1', 'tc_2', 'tc_3', 'tc_4', 'tc_6', 'tc_7', 'tc_8']);
    // 终局轮（第 9 轮）时回读那一组早已进了压缩范围，却仍是原文
    const sent = h.sentMessages[8];
    const replay = sent.find(m => m.role === 'tool' && m.tool_call_id === 'tc_5')!;
    expect(replay.content).toBe(REPLAY);
    const receipts = h.events
      .filter(e => e.type === 'tool_context_compacted')
      .flatMap(e => (e as Extract<AgentRunEvent, { type: 'tool_context_compacted' }>).receipts);
    expect(receipts.map(r => r.toolCallId)).not.toContain('tc_5');
  });

  it('不给 saveToolTrace（Lab / 单测路径）时一组都不压', async () => {
    const h = bulkHarness(5);
    await runAgentLoop(packetOf(), { ...h.deps, limits: BULK_LIMITS });
    expect(h.events.some(e => e.type === 'tool_context_compacted')).toBe(false);
    expect(h.sentMessages[5].filter(m => m.role === 'tool').every(m => m.content?.includes(BULK))).toBe(true);
  });
});
