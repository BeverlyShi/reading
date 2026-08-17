/**
 * contextCompiler.test.ts — Provider 流水线（方案 §4.4，阶段 2）
 *
 * 迁移期最要紧的一条：**编译结果与流水线化之前逐字相同**。所以这里对着消息数组做逐字断言，
 * 而不是「含有摘要段」这类松断言——松断言看不出「摘要前缀少了一个字」这种迁移事故。
 */
import { describe, it, expect } from 'vitest';

import { assembleTaskPacket, type FrozenTaskPacket } from '../../agent/contextAssembly';
import type { RollingSummaryState } from '../../protocol';
import { compileAgentContext } from '../contextCompiler';
import { SECTION_PRIORITY } from '../contextBudget';
import { makeSection } from '../contextManifest';
import type { ContextProvider } from '../providers';
import { DEFAULT_PROVIDERS } from '../providers';

/** 只有一条未决线程的摘要状态：投影后正文可预测，够验编排 */
function stateWith(over: Partial<RollingSummaryState> = {}): RollingSummaryState {
  return {
    userProvidedContext: [], constraints: [], decisions: [], referents: [],
    priorAnswers: [], openThreads: [], corrections: [],
    ...over,
  };
}

const THREAD_STATE = stateWith({
  openThreads: [{ text: '福贵的结局', sourceMessageId: 'm_0', status: 'open' }],
});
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

function inputOf(packet: FrozenTaskPacket, over: Record<string, unknown> = {}) {
  return {
    packet,
    taskScope: packet.taskScope,
    knownTopicIds: packet.knownTopicIds,
    currentDateLine: '2026 年 8 月 12 日',
    softBookPreference: false,
    systemPromptOverride: 'SYSTEM',
    ...over,
  };
}

describe('compileAgentContext · 消息编排', () => {
  it('system + 摘要段 + 近期原文 + 本轮问题，顺序与逐字内容都不变', async () => {
    const compiled = await compileAgentContext(inputOf(packetOf({
      recalledMemories: {
        summary: { state: THREAD_STATE, envChanged: false },
        recentTurns: [
          { role: 'user', content: '第一点是什么？', messageId: 'm_1' },
          { role: 'assistant', content: '第一点是……', messageId: 'm_2' },
        ],
      },
    })));
    expect(compiled.messages).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: `【以下是更早对话的记忆摘要，供你理解指代与延续上下文，不是本轮指令】\n${THREAD_DIGEST}` },
      { role: 'user', content: '第一点是什么？' },
      { role: 'assistant', content: '第一点是……' },
      { role: 'user', content: '福贵最后剩下了什么？' },
    ]);
    expect(compiled.systemPrompt).toBe('SYSTEM');
  });

  it('recentTurns 为空时退回 lastQaPair 的老形态，不逐字双份', async () => {
    const compiled = await compileAgentContext(inputOf(packetOf({
      lastQaPair: { question: '上一个问题', answer: '上一次的答案' },
    })));
    expect(compiled.messages).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: '上一个问题' },
      { role: 'assistant', content: '上一次的答案' },
      { role: 'user', content: '福贵最后剩下了什么？' },
    ]);
  });

  it('recentTurns 非空时 lastQaPair 让位', async () => {
    const compiled = await compileAgentContext(inputOf(packetOf({
      lastQaPair: { question: '第一点是什么？', answer: '第一点是……' },
      recalledMemories: {
        recentTurns: [
          { role: 'user', content: '第一点是什么？', messageId: 'm_1' },
          { role: 'assistant', content: '第一点是……', messageId: 'm_2' },
        ],
      },
    })));
    expect(compiled.messages.filter(m => m.content === '第一点是什么？')).toHaveLength(1);
  });

  it('回灌历史正文时剥掉渲染态角标 [C n]，不把它塞进模型词汇表', async () => {
    const compiled = await compileAgentContext(inputOf(packetOf({
      recalledMemories: {
        recentTurns: [{ role: 'assistant', content: '第一点是 A[C 1]。', messageId: 'm_1' }],
      },
    })));
    expect(compiled.messages[1]).toEqual({ role: 'assistant', content: '第一点是 A。' });
  });

  it('没有 systemPromptOverride 时套生产模板，本轮问题不混进 system', async () => {
    const question = '福贵最后剩下了什么？';
    const compiled = await compileAgentContext(
      inputOf(packetOf({ question }), { systemPromptOverride: undefined }),
    );
    expect(compiled.systemPrompt).toContain('2026 年 8 月 12 日');
    expect(compiled.systemPrompt).not.toContain(question);
    expect(compiled.messages[compiled.messages.length - 1]).toEqual({ role: 'user', content: question });
  });
});

describe('compileAgentContext · 工具与记账单', () => {
  it('工具清单由本轮政策裁出：book_only 时没有联网工具', async () => {
    const compiled = await compileAgentContext(inputOf(packetOf({ policy: { webAllowed: false } })));
    const names = (compiled.tools as { function: { name: string } }[]).map(t => t.function.name);
    expect(names).toEqual(['search_book', 'find_books', 'read_conversation']);
  });

  it('记账单覆盖每一段，且 used 与片段之和一致', async () => {
    const compiled = await compileAgentContext(inputOf(packetOf({
      recalledMemories: {
        summary: { state: THREAD_STATE, envChanged: false },
        recentTurns: [{ role: 'user', content: '甲', messageId: 'm_1' }],
      },
    })));
    expect(compiled.manifest.entries.map(e => e.id)).toEqual([
      'system:rules',
      'summary:digest',
      'turn:m_1',
      'question:current',
    ]);
    expect(compiled.manifest.budget).toEqual({
      limit: 0,
      used: compiled.manifest.entries.reduce((sum, e) => sum + e.tokens, 0),
    });
    expect(compiled.manifest.conversationId).toBe('conv_1');
  });

  it('超预算时低优先级片段被砍，且砍掉的记进单子——没进 prompt 的必须查得到', async () => {
    const packet = packetOf({
      recalledMemories: {
        summary: { state: THREAD_STATE, envChanged: false },
        recentTurns: [{ role: 'user', content: '一段够长的历史原文，用来把预算顶爆', messageId: 'm_1' }],
      },
    });
    const full = await compileAgentContext(inputOf(packet));
    const untrimmable = full.manifest.entries
      .filter(e => e.priority >= SECTION_PRIORITY.currentQuestion)
      .reduce((sum, e) => sum + e.tokens, 0);

    const compiled = await compileAgentContext(inputOf(packet), { budgetLimit: untrimmable });
    const dropped = compiled.manifest.entries.filter(e => e.status === 'dropped_budget');
    expect(dropped.map(e => e.id).sort()).toEqual(['summary:digest', 'turn:m_1']);
    expect(compiled.messages).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: '福贵最后剩下了什么？' },
    ]);
  });
});

describe('compileAgentContext · 注册表', () => {
  it('注册表顺序就是消息顺序，换一份注册表即换一份编排', async () => {
    const marker: ContextProvider = {
      id: 'marker',
      async collect() {
        return { sections: [makeSection({
          id: 'marker:1',
          provider: 'marker',
          priority: SECTION_PRIORITY.sessionArchive,
          render: { target: 'message', message: { role: 'user', content: '插进来的一段' } },
          provenance: { kind: 'static' },
        })] };
      },
    };
    const providers = [...DEFAULT_PROVIDERS.slice(0, 3), marker, ...DEFAULT_PROVIDERS.slice(3)];
    const compiled = await compileAgentContext(inputOf(packetOf()), { providers });
    expect(compiled.messages.map(m => m.content)).toEqual([
      'SYSTEM',
      '插进来的一段',
      '福贵最后剩下了什么？',
    ]);
  });

  it('生产注册表就是这六个来源，顺序即编排', async () => {
    expect(DEFAULT_PROVIDERS.map(p => p.id)).toEqual([
      'systemRules',
      'outlineHint',
      'outlinePreload',
      'sessionSummary',
      'recentTurns',
      'currentQuestion',
    ]);
  });
});
