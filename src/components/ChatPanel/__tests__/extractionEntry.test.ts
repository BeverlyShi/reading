/**
 * extractionEntry.test.ts — 两个提炼入口的载荷组装 + 一路送进 AgentRequest（大纲 2.0 阶段 4）
 *
 * 前半段钉纯函数：两个入口只差「范围谁来圈」——单条回答定死消息 id，总结讨论留空由模型自己圈。
 * 后半段钉链路：入口 → sendChat → sendMessageV2 的 opts.extraction（appEntry 在那里把它冻进
 * request.extraction）。普通提问必须**不带**这份载荷，否则那条路上的范围就被前端替模型定死了。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useRef, useState } from 'react';
import type { AIChatMessage, BookContext, SendMessageCallbacks } from '@/services/aiChatService';
import type { Anchor } from '../types';
import { extractionEntryForDiscussion, extractionEntryForMessage } from '../extractionEntry';

const sendMessageV2 = vi.fn<
  (bookCtx: BookContext, history: unknown[], userContent: string, callbacks: SendMessageCallbacks, opts?: Record<string, unknown>) => Promise<void>
>(async () => {});

vi.mock('@/services/agentV2/appEntry', () => ({
  sendMessageV2: (...args: Parameters<typeof sendMessageV2>) => sendMessageV2(...args),
}));

vi.mock('@/services/aiChatService', async (importActual) => {
  const actual = await importActual<typeof import('@/services/aiChatService')>();
  return { ...actual, loadHistory: vi.fn(async () => []), saveMessage: vi.fn(async () => {}) };
});

import { useChatStream } from '../hooks/useChatStream';

const BOOK_CTX: BookContext = { bookId: 'b1', title: '活着', author: '余华', currentChapter: '' };

function useHarness() {
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  const messagesRef = useRef<AIChatMessage[]>([]);
  messagesRef.current = messages;
  const anchorByMessageRef = useRef<Map<string, Anchor>>(new Map());
  return useChatStream({
    initialContext: null,
    bookCtx: BOOK_CTX,
    followAnchor: null,
    setFollowAnchor: () => {},
    anchorByMessageRef,
    setMessages,
    messagesRef,
    stickToBottomNow: () => {},
  });
}

beforeEach(() => {
  sendMessageV2.mockClear();
});

describe('extractionEntry', () => {
  it('单条回答：范围定死「提问 + 回答」两条，用户消息里带一句可辨认的摘要', () => {
    const entry = extractionEntryForMessage('p1', { id: 'a1', content: '第一句判断。\n第二句展开。' }, 'q1');
    expect(entry.extraction).toEqual({ topicId: 'p1', sourceMessageIds: ['q1', 'a1'] });
    expect(entry.text).toContain('第一句判断。 第二句展开。'); // 换行压平，气泡里不散架
  });

  it('取不到提问时只给回答；长回答的摘要截断加省略号', () => {
    const entry = extractionEntryForMessage('p1', { id: 'a1', content: '很长'.repeat(100) }, null);
    expect(entry.extraction.sourceMessageIds).toEqual(['a1']);
    expect(entry.text).toContain('…');
    expect(entry.text.length).toBeLessThan(80);
  });

  it('总结讨论：只冻结主题，消息范围留空由模型自己圈（PRD 13.3）', () => {
    const entry = extractionEntryForDiscussion('p1');
    expect(entry.extraction).toEqual({ topicId: 'p1', sourceMessageIds: [] });
    expect(entry.text).toContain('总结');
  });
});

describe('入口载荷 → AgentRequest', () => {
  it('带 extraction 发送：原样进 sendMessageV2 的 opts（appEntry 在那里冻进 request）', async () => {
    const entry = extractionEntryForMessage('p1', { id: 'a1', content: '一条判断' }, 'q1');
    const { result } = renderHook(() => useHarness());
    await act(async () => {
      await result.current.sendChat(entry.text, [], { extraction: entry.extraction });
    });
    expect(sendMessageV2).toHaveBeenCalledTimes(1);
    const [, , userContent, , opts] = sendMessageV2.mock.calls[0];
    expect(userContent).toBe(entry.text);
    expect(opts?.extraction).toEqual({ topicId: 'p1', sourceMessageIds: ['q1', 'a1'] });
  });

  it('普通提问不带 extraction：范围留给模型自己圈', async () => {
    const { result } = renderHook(() => useHarness());
    await act(async () => {
      await result.current.sendChat('随便问一句');
    });
    const [, , , , opts] = sendMessageV2.mock.calls[0];
    expect(opts && 'extraction' in opts).toBe(false);
  });
});
