import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadHistory, clearConversation, type AIChatMessage, type BookContext, type ResearchScope } from '@/services/aiChatService';
import { conversationKeyFor } from '@/services/conversationKey';
import { deleteAgentConversation } from '@/services/agentV2/appEntry';
import { loadSummarizedMessageIds } from '@/services/canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import type { Book } from '@/types/book';
import type { CanvasScope } from '@/services/canvasService';
import type { Anchor } from './types';
import { useChatScroll } from './hooks/useChatScroll';
import { useChatStream } from './hooks/useChatStream';
import { useCanvasExtract } from './hooks/useCanvasExtract';
import { useResumeDelivery } from './hooks/useResumeDelivery';

/**
 * ChatPanel 容器编排 hook（对齐 #407 ReaderPage 拆分约定）。
 * 持有跨域共享 state/ref（messages/followAnchor/两个消息 ref/runSummarizeRef），
 * 组合 useCanvasExtract → useChatStream → useChatScroll（用 stickRef 打断 stream↔scroll 环），
 * 收口 clearConversation / handleSend / 挂载与镜头 effect，返回视图所需 VM。
 */
export function useChatPanel(props: {
  initialContext: string | null;
  /** 空主题（无成员书）下缺席——此时会话与画布都锚在项目上，见 bookCtx / canvasScope */
  book?: Book;
  currentChapter: string;
  canvasScope?: CanvasScope;
  /** 研究范围（多书主题情境）：喂给对话 Agent 做情境感知；缺省 = 单书旧行为 */
  researchScope?: ResearchScope;
}) {
  const { initialContext, book, currentChapter, canvasScope, researchScope } = props;

  // ── 跨域共享 state / ref ──
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  // 取「前一条提问」等用：避免 useCallback 闭包拿到旧 messages
  const messagesRef = useRef<AIChatMessage[]>([]);
  messagesRef.current = messages;
  // S5 BEV-132：当前追问锚点（来自画布节点「深入追问」）；发送后绑定到对应回答消息上（仅内存）
  const [followAnchor, setFollowAnchor] = useState<Anchor | null>(null);
  const anchorByMessageRef = useRef<Map<string, Anchor>>(new Map());
  // BEV-285 阶段4：runSummarize 的 ref，供 sendChat 回调稳定引用（避免 TDZ / 依赖环）
  const runSummarizeRef = useRef<((m: 'since_last' | 'all') => Promise<{ count: number; titles: string[] }>) | null>(null);
  // 打断 stream↔scroll 环：sendChat 需要 stickToBottomNow，而它来自后调用的 useChatScroll
  const stickRef = useRef<() => void>(() => {});
  // BEV-141：删除本次对话的二次确认弹窗
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  // 空主题下无锚点书：bookId 留空串，会话键与焦点冻结都改由 scope.projectId 承担
  //（conversationKeyFor 有 scope 就不看 bookId；focusFor 有 scope 时本就不冻结 currentBook）。
  const bookId = book?.id ?? '';
  const bookCtx = useMemo<BookContext>(() => ({
    bookId,
    title: book?.title ?? '',
    author: book?.author ?? '',
    currentChapter,
    scope: researchScope,
  }), [bookId, book?.title, book?.author, currentChapter, researchScope]);

  // BEV-368：统一会话键——ChatPanel 历史层与 agentV2 记忆层共用，不再各自按 book.id 拼键
  const convKey = useMemo(() => conversationKeyFor(bookCtx), [bookCtx]);

  const loadCanvas = useCanvasStore(s => s.loadCanvas);
  const loadScope = useCanvasStore(s => s.loadScope);
  const pendingFollowup = useCanvasStore(s => s.pendingFollowup);
  const consumeFollowup = useCanvasStore(s => s.consumeFollowup);

  // ── 组合域 hook：extract → stream → scroll ──
  const extract = useCanvasExtract({ bookId, bookCtx, canvasScope, messagesRef, anchorByMessageRef, runSummarizeRef });

  const stream = useChatStream({
    initialContext, bookCtx,
    followAnchor, setFollowAnchor, anchorByMessageRef, setMessages, messagesRef, runSummarizeRef,
    stickToBottomNow: () => stickRef.current(),
  });

  // P1-5：断点恢复结果原地上屏——面板开着期间登记 + 订阅，命中本会话的 delivery 按 id 去重追加
  const resumedIds = useResumeDelivery(convKey, setMessages);

  const scroll = useChatScroll({
    messages,
    isLoading: stream.isLoading,
    isSearching: stream.isSearching,
    landingMessageId: extract.landingMessageId,
  });
  stickRef.current = scroll.stickToBottomNow;

  // ── 挂载 / 镜头 effect ──
  // 加载历史：按会话键（book: 或 project:），工作台内切换成员书不重载/不切换历史
  useEffect(() => {
    loadHistory(convKey).then(setMessages);
  }, [convKey]);

  // 载入画布数据（提炼后入库的簇）。BEV-190：主壳传入 project 镜头时载项目范围，不劫持回 book
  useEffect(() => {
    if (canvasScope) void loadScope(canvasScope);
    else if (bookId) loadCanvas(bookId);
  }, [bookId, canvasScope, loadCanvas, loadScope]);

  // S5 BEV-132：响应画布节点「深入追问」→ 设为当前锚点（ChatInput 据此显示 chip 并聚焦）
  useEffect(() => {
    if (!pendingFollowup) return;
    setFollowAnchor(pendingFollowup);
    consumeFollowup();
  }, [pendingFollowup, consumeFollowup]);

  // 总结边界可视化：最后一条「已作为画布簇来源」的 AI 消息 id（分隔线渲在它之后），
  // 与 runSummarize('since_last') 的圈定口径同源（loadSummarizedMessageIds 查 DB）。
  // 依赖 messages.length 而非 messages 本体——流式逐 token 只改内容不改长度，避免逐 token 查库；
  // extractedIds / summarizing / extractUndo 变化覆盖「提炼完成 / 总结完成 / 撤销」三类边界移动时机。
  const [summaryBoundaryId, setSummaryBoundaryId] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const aiMsgs = messagesRef.current.filter(m => m.role === 'assistant' && m.content.trim());
    if (aiMsgs.length === 0) { setSummaryBoundaryId(null); return; }
    loadSummarizedMessageIds(aiMsgs.map(m => m.id)).then(ids => {
      if (!alive) return;
      const last = [...aiMsgs].reverse().find(m => ids.has(m.id));
      setSummaryBoundaryId(last?.id ?? null);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 刻意用 length 代替 messages 本体（见上注释）
  }, [messages.length, extract.extractedIds, extract.summarizing, extract.extractUndo]);

  // ── 跨域编排 ──
  // BEV-141：删除本次对话记录与记忆（确认后执行）；删库失败则不清 UI，避免重载后又出现
  const handleClearConversation = useCallback(async () => {
    setShowClearConfirm(false);
    try {
      // A2 删除口径统一：V1 的 clearConversation 只清 ai_conversations，agent 侧记忆
      //（agent_messages + 滚动摘要）不清就会继续注入 probe——用户删了对话模型却还记得。
      // convKey 与 agent 侧 conversationId 同为 conversationKeyFor 产物，同串直传，无需映射。
      //
      // F9 顺序：agent 记忆**先**删。两步不是一个事务，中途失败必留残缺态，只能挑代价小的那种：
      // agent 先失败 ⇒ V1 对话完好、UI 不清，用户原地重试即可；反过来 V1 先删掉再失败，
      // 对话记录已经没了、UI 却不清，重试也补不回来，且 agent 记忆残留继续注入 probe。
      await deleteAgentConversation(convKey);
      await clearConversation(convKey);
    } catch (e) {
      console.error('[ChatPanel] 删除对话失败:', e);
      return;
    }
    setMessages([]);
    extract.resetForClear();
    setFollowAnchor(null);
  }, [convKey, extract]);

  const handleSend = useCallback((text: string) => {
    void extract.detectTopicShift(text);
    stream.sendChat(text);
  }, [stream, extract]);

  const hasMessages = messages.length > 0;
  // 流式占位：AI 回复在收到首个 token 前 content 为空。此时只显示 LoadingBubble，不渲染空气泡。
  const lastMsg = messages[messages.length - 1];
  const awaitingFirstToken = stream.isLoading && lastMsg?.role === 'assistant' && lastMsg.content === '';

  return {
    // 数据 / 派生
    messages, hasMessages, awaitingFirstToken, summaryBoundaryId, resumedIds,
    isLoading: stream.isLoading, isSearching: stream.isSearching, progressLines: stream.progressLines,
    researchTimelines: stream.researchTimelines,
    anchorByMessageRef, followAnchor, setFollowAnchor,
    // 发送 / 停止 / 重答
    contextText: stream.contextText, handleRemoveContext: stream.handleRemoveContext, handleSend,
    stopGenerating: stream.stopGenerating, regenerateLast: stream.regenerateLast,
    // 滚动
    scrollRef: scroll.scrollRef, showJumpToBottom: scroll.showJumpToBottom, showTopFade: scroll.showTopFade,
    handleScroll: scroll.handleScroll, jumpToBottom: scroll.jumpToBottom,
    // 落卡 / 总结 / 撤销
    landingMessageId: extract.landingMessageId,
    extractUndo: extract.extractUndo, extractedIds: extract.extractedIds, extractNotice: extract.extractNotice,
    requestExtract: extract.requestExtract, handleUndoExtract: extract.handleUndoExtract,
    summarizing: extract.summarizing, handleSummarize: extract.handleSummarize,
    suggestSummary: extract.suggestSummary, setSuggestSummary: extract.setSuggestSummary,
    pendingReextract: extract.pendingReextract, setPendingReextract: extract.setPendingReextract,
    handleConfirmReextract: extract.handleConfirmReextract,
    // 弹窗
    showClearConfirm, setShowClearConfirm, handleClearConversation,
  };
}
