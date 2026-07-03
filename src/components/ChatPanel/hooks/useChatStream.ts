import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  loadHistory,
  saveMessage,
  sendMessage,
  parseCitationMarkers,
  type AIChatMessage,
  type BookContext,
  type CitationCandidate,
} from '@/services/aiChatService';
import { resolveCitations } from '@/services/citationLocator';
import type { Book } from '@/types/book';
import type { Anchor } from '../types';

/**
 * 发送 / 流式域（从 ChatPanel 外提，行为零改动）：引用上下文、正常问答发送、
 * 流式回调（检索→吐字→归因→落库）、summarize 工具回调转交。
 */
export function useChatStream(deps: {
  initialContext: string | null;
  book: Book;
  bookCtx: BookContext;
  followAnchor: Anchor | null;
  setFollowAnchor: Dispatch<SetStateAction<Anchor | null>>;
  anchorByMessageRef: React.MutableRefObject<Map<string, Anchor>>;
  setMessages: Dispatch<SetStateAction<AIChatMessage[]>>;
  runSummarizeRef: React.MutableRefObject<((m: 'since_last' | 'all') => Promise<{ count: number; titles: string[] }>) | null>;
  /** 发送新消息时强制贴底跟随（来自 useChatScroll） */
  stickToBottomNow: () => void;
}) {
  const { initialContext, book, bookCtx, followAnchor, setFollowAnchor, anchorByMessageRef, setMessages, runSummarizeRef, stickToBottomNow } = deps;

  const [contextText, setContextText] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const isSendingRef = useRef(false);
  // BEV-155：暂存本轮 RAG 候选段落（onSources 给来），onDone 时据此对回答做片段级归因
  const pendingSourcesRef = useRef<CitationCandidate[]>([]);

  // 同步外部 initialContext
  useEffect(() => {
    if (initialContext) setContextText(initialContext);
  }, [initialContext]);

  // ── 正常问答发送 ──────────────────────────────────────────────────────────
  const sendChat = useCallback(async (text: string) => {
    if (isSendingRef.current) return;
    isSendingRef.current = true;

    const ctx = contextText;
    setContextText(null);

    // S5：发送时锁定锚点，绑定到本轮 AI 回答；随即清空锚点态（一次追问只绑一条回答）
    const anchor = followAnchor;
    setFollowAnchor(null);

    // 用户消息入列 + 持久化
    const userMsg: AIChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: ctx ? `[引用] ${ctx}\n\n${text}` : text,
      createdAt: Date.now(),
    };
    setMessages(prev => [...prev, userMsg]);
    await saveMessage(book.id, 'user', userMsg.content, userMsg.id);

    // AI 回复占位（流式逐字填入）
    const assistantId = crypto.randomUUID();
    // 带锚点的回答：记下 messageId → 锚点，供该条「提炼到画布」时自动连锚点边
    if (anchor) anchorByMessageRef.current.set(assistantId, anchor);
    const assistantMsg: AIChatMessage = { id: assistantId, role: 'assistant', content: '', createdAt: Date.now() };
    setMessages(prev => [...prev, assistantMsg]);
    setIsLoading(true);
    // 发送新消息：强制贴底跟随
    stickToBottomNow();

    // 发送前的 history 不含刚加的 userMsg（sendMessage 内部会拼入）
    const historySnapshot = await loadHistory(book.id);

    // BEV-155：清空上一轮候选，避免串轮误挂引用
    pendingSourcesRef.current = [];

    await sendMessage(bookCtx, historySnapshot, userMsg.content, {
      onToolCall: () => {
        setIsSearching(true);
      },
      onSources: (sources) => {
        // BEV-155：暂存本轮候选段落，待回答输出完毕再做归因
        pendingSourcesRef.current = sources;
      },
      onToken: (token) => {
        // BEV-143：开始吐字即进入「输出阶段」，熄灭「查阅书籍内容中」提示
        setIsSearching(false);
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: m.content + token } : m),
        );
      },
      onDone: async (full) => {
        setIsLoading(false);
        setIsSearching(false);
        isSendingRef.current = false;
        // BEV-155：方案 2 片段级归因——抽取 [段落 N:"片段"] 标记，再在该段句子序列里定位到具体句子
        const markers = parseCitationMarkers(full);
        const sources = pendingSourcesRef.current;
        pendingSourcesRef.current = [];
        const citations = await resolveCitations(markers, sources);
        // 用最终完整内容更新（防止流式 race condition）
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: full, citations: citations.length ? citations : undefined } : m),
        );
        await saveMessage(book.id, 'assistant', full, assistantId, citations);
      },
      onError: (err) => {
        setIsLoading(false);
        setIsSearching(false);
        isSendingRef.current = false;
        const errMsg = `抱歉，出现了错误：${err.message}`;
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: errMsg } : m),
        );
      },
      // BEV-285 阶段4：模型调用 summarize_to_canvas → 交回这里执行真正的多卡提炼
      onSummarize: async ({ scope }) => (runSummarizeRef.current ? runSummarizeRef.current(scope) : null),
    });
  }, [contextText, book.id, bookCtx, followAnchor, setFollowAnchor, anchorByMessageRef, setMessages, runSummarizeRef, stickToBottomNow]);

  const handleRemoveContext = useCallback(() => setContextText(null), []);

  return { contextText, isLoading, isSearching, sendChat, handleRemoveContext };
}
