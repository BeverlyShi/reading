/**
 * conversationMemory.test.ts — 近期原文窗口的裁剪口径。
 *
 * 只测 trimRecentTurns：窗口边界必须落在问答对上。留答案丢提问的窗口比小一点的窗口更糟——
 * 模型看到一段没有出处的结论，「上面那个方案」指向空气。
 */
import { describe, it, expect } from 'vitest';

import { trimRecentTurns } from '../context/conversationMemory';
import type { ConversationTurn } from '../protocol';
import { estimateConversationTokens } from '../tokens';

const ISO = '2026-08-14T00:00:00.000Z';

/** 约 104 token/条（非 CJK：ceil(400/4)=100 + 4 role 开销） */
function turn(id: string, role: 'user' | 'assistant', content = 'x'.repeat(400)): ConversationTurn {
  return { messageId: id, role, content, createdAt: ISO };
}

const ids = (turns: ConversationTurn[]) => turns.map(t => t.messageId);

describe('trimRecentTurns', () => {
  it('未超预算 → 原样返回', () => {
    const turns = [turn('u1', 'user'), turn('a1', 'assistant'), turn('u2', 'user'), turn('a2', 'assistant')];
    expect(ids(trimRecentTurns(turns, 10000))).toEqual(['u1', 'a1', 'u2', 'a2']);
  });

  it('预算正好切在问答对中间 → 把提问一并拉回来（允许小幅超预算）', () => {
    const turns = [turn('u1', 'user'), turn('a1', 'assistant'), turn('u2', 'user'), turn('a2', 'assistant')];
    // 150 只装得下 a2 一条（104），按纯预算裁会留下一条没有提问的答案
    const kept = trimRecentTurns(turns, 150);
    expect(ids(kept)).toEqual(['u2', 'a2']);
    expect(estimateConversationTokens(kept)).toBeGreaterThan(150);
  });

  it('窗口头是没有提问的 assistant（提问在加载窗口之外）→ 连它一起砍', () => {
    const turns = [turn('a0', 'assistant'), turn('u1', 'user'), turn('a1', 'assistant')];
    expect(ids(trimRecentTurns(turns, 10000))).toEqual(['u1', 'a1']);
  });

  it('单条远超预算 → 最近一个完整问答对仍然保住', () => {
    const turns = [
      turn('u1', 'user'),
      turn('a1', 'assistant'),
      turn('u2', 'user', 'y'.repeat(40000)),
      turn('a2', 'assistant', 'z'.repeat(40000)),
    ];
    expect(ids(trimRecentTurns(turns, 100))).toEqual(['u2', 'a2']);
  });

  it('末尾是还没被回答的提问 → 不把它前面那一对切散', () => {
    const turns = [turn('u1', 'user'), turn('a1', 'assistant'), turn('u2', 'user')];
    expect(ids(trimRecentTurns(turns, 100))).toEqual(['u1', 'a1', 'u2']);
  });

  it('只有一条消息 → 无论预算多小都保住它', () => {
    expect(ids(trimRecentTurns([turn('u1', 'user')], 1))).toEqual(['u1']);
    expect(ids(trimRecentTurns([turn('a1', 'assistant')], 1))).toEqual(['a1']);
  });

  it('空会话 → 空窗口', () => {
    expect(trimRecentTurns([], 6000)).toEqual([]);
  });
});
