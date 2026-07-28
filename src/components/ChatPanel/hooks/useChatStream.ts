import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  loadHistory,
  saveMessage,
  sendMessage,
  parseCitationMarkers,
  parseEvidenceMarkers,
  parseWebMarkers,
  type AIChatMessage,
  type BookContext,
  type Citation,
  type CitationCandidate,
  type SendMessageCallbacks,
} from '@/services/aiChatService';
import { resolveCitations, resolveEvidenceCitations, resolveWebCitations, type WebCitation } from '@/services/citationLocator';
import { activeAgentChain, sendMessageV2 } from '@/services/agentV2/appEntry';
import { conversationKeyFor } from '@/services/conversationKey';
import type { EvidenceEntry } from '@/services/aiChatLedger';
import type { Anchor } from '../types';

/**
 * 发送 / 流式域（从 ChatPanel 外提）：引用上下文、正常问答发送、
 * 流式回调（检索→吐字→归因→落库）、summarize 工具回调转交。
 *
 * Agent 面板重设计新增：
 * - runTurn：sendChat / regenerateLast 共用的「占位回答 → 流式回调 → 落库」一轮执行体。
 * - stopGenerating（物理中止 + 软停止）：BEV-343 真中止基建——AbortController 透传链路物理掐断 LLM；
 *   同时保留软停止逻辑（冻结上屏、解锁输入、半截回答非空则落库、空则移除占位）。
 * - regenerateLast：仅最后一条 assistant 可重出——就地清空内容，复用同一消息 id 重跑一轮，
 *   落库靠 saveMessage 按 id upsert 覆盖旧回答。
 */
export function useChatStream(deps: {
  initialContext: string | null;
  bookCtx: BookContext;
  followAnchor: Anchor | null;
  setFollowAnchor: Dispatch<SetStateAction<Anchor | null>>;
  anchorByMessageRef: React.MutableRefObject<Map<string, Anchor>>;
  setMessages: Dispatch<SetStateAction<AIChatMessage[]>>;
  /** 当前消息列表 ref（regenerateLast 取「最后一轮问答」用，避免闭包旧值） */
  messagesRef: React.MutableRefObject<AIChatMessage[]>;
  runSummarizeRef: React.MutableRefObject<((m: 'since_last' | 'all') => Promise<{ count: number; titles: string[] }>) | null>;
  /** 发送新消息时强制贴底跟随（来自 useChatScroll） */
  stickToBottomNow: () => void;
}) {
  const { initialContext, bookCtx, followAnchor, setFollowAnchor, anchorByMessageRef, setMessages, messagesRef, runSummarizeRef, stickToBottomNow } = deps;

  // BEV-368：统一会话键——历史落库/回灌按会话键，不再按 book.id
  const convKey = conversationKeyFor(bookCtx);

  const [contextText, setContextText] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const isSendingRef = useRef(false);
  // BEV-155：暂存本轮 RAG 候选段落（onSources 给来，onDone 时据此对回答做片段级归因）
  const pendingSourcesRef = useRef<CitationCandidate[]>([]);
  // BEV-322 S5-③：暂存本轮证据账本（onLedger 给来，onDone 时用于 E 标记解析）
  const pendingLedgerRef = useRef<EvidenceEntry[]>([]);
  // BEV-329 PR2：暂存本轮网页证据引用（从 onLedger 过滤出的 web 条目）
  const pendingWebCitationsRef = useRef<WebCitation[]>([]);
  // BEV-366：Agent V2 结构化引用（onCitations 给来，onDone 直接采用，跳过 V1 标记解析）
  const pendingV2CitationsRef = useRef<{ citations: Citation[]; webCitations: WebCitation[] } | null>(null);
  // BEV-343：中止控制器（每轮新建，物理掐断 LLM 请求）
  const controllerRef = useRef<AbortController | null>(null);
  // 软停止：指向「截停当前这一轮」的闭包；无进行中轮次时为 null
  const stopRef = useRef<(() => void) | null>(null);

  // 同步外部 initialContext
  useEffect(() => {
    if (initialContext) setContextText(initialContext);
  }, [initialContext]);

  // ── 一轮问答执行体（sendChat / regenerateLast 共用）────────────────────────
  // 调用前提：assistantId 的空占位消息已在列表中，isSendingRef 已置位。
  // userMessageId：本轮用户消息的稳定 id（UI 消息本身已有，直接复用）——V2 路径靠它
  // 落库 user turn 并写进 request.userMessageId（探测环据此过滤 recentTurns 里的当前问题）；
  // 「重新回答」复用上一轮的同一对 user/assistant id，配合 saveMessage 按 id upsert，
  // 避免每次重出都在 agent_messages 里新增一对消息。
  const runTurn = useCallback(async (assistantId: string, history: AIChatMessage[], userContent: string, userMessageId: string) => {
    setIsLoading(true);
    stickToBottomNow();

    // BEV-155：清空上一轮候选，避免串轮误挂引用
    pendingSourcesRef.current = [];
    // BEV-322：清空上一轮证据账本
    pendingLedgerRef.current = [];
    // BEV-329 PR2：清空上一轮网页证据引用
    pendingWebCitationsRef.current = [];
    // BEV-366：清空上一轮 V2 结构化引用
    pendingV2CitationsRef.current = null;

    // BEV-343：创建本轮中止控制器（闭包捕获本轮实例，防旧轮 stop 误杀新轮）
    const controller = new AbortController();
    controllerRef.current = controller;

    let partial = '';   // 已上屏的半截内容（软停止时以此为准落库）
    let stopped = false;

    stopRef.current = () => {
      if (stopped) return;
      stopped = true;
      stopRef.current = null;
      setIsLoading(false);
      setIsSearching(false);
      isSendingRef.current = false;
      // BEV-343：物理中止 LLM 请求（捕获本轮 controller 实例）
      controller.abort();
      if (partial.trim()) {
        // 半截回答保留：用户可基于它继续追问；upsert 按 id 覆盖占位
        void saveMessage(convKey, 'assistant', partial, assistantId);
      } else {
        // 一字未出就停：移除空占位，不留空气泡
        setMessages(prev => prev.filter(m => m.id !== assistantId));
      }
    };

    const callbacks: SendMessageCallbacks = {
      onToolCall: () => {
        if (!stopped) setIsSearching(true);
      },
      onSources: (sources) => {
        pendingSourcesRef.current = sources;
      },
      onLedger: (evidence) => {
        pendingLedgerRef.current = evidence;
      },
      onCitations: (citations, webCitations) => {
        pendingV2CitationsRef.current = { citations, webCitations };
      },
      onToken: (token) => {
        if (stopped) return;
        partial += token;
        // BEV-143：开始吐字即进入「输出阶段」，熄灭「查阅书籍内容中」提示
        setIsSearching(false);
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: m.content + token } : m),
        );
      },
      onDone: async (full) => {
        if (stopped) return; // 已截停：半截内容即最终态，丢弃迟到的完整回答
        stopRef.current = null;
        setIsLoading(false);
        setIsSearching(false);
        isSendingRef.current = false;
        // BEV-366：V2 结构化引用直取（编号已与正文 [C n] 对齐），跳过 V1 标记解析
        // BEV-322 S5-③：V1 双路径解析——先试 E 标记，无命中回退 [段落 N] 路径
        // sources 只读取/清空一次，防止 E 路径解析为空后回退路径拿到已清空的数组
        const v2Citations = pendingV2CitationsRef.current;
        pendingV2CitationsRef.current = null;
        let citations: Citation[] = [];
        let webCitations: WebCitation[] = [];
        const ledger = pendingLedgerRef.current;
        pendingLedgerRef.current = [];
        const sources = pendingSourcesRef.current;
        pendingSourcesRef.current = [];

        if (v2Citations) {
          citations = v2Citations.citations;
          webCitations = v2Citations.webCitations;
          pendingWebCitationsRef.current = webCitations;
        } else {
          const eIds = parseEvidenceMarkers(full);
          if (eIds.length > 0 && ledger.length > 0) {
            // E 路径：[E N] 标记存在且已收到账本 → 用 E 编号解析
            citations = await resolveEvidenceCitations(eIds, ledger, sources);
          }

          // E 路径无命中或无标记 → 回退 [段落 N] 路径
          if (citations.length === 0) {
            const markers = parseCitationMarkers(full);
            citations = await resolveCitations(markers, sources);
          }

          // BEV-329 PR2：解析 [W n] 标记（网页证据）→ webCitations
          // W 不持久化，每轮重新解析；重启后标记被 injectCitationMarkers 清除
          const wIds = parseWebMarkers(full);
          if (wIds.length > 0 && ledger.length > 0) {
            webCitations = resolveWebCitations(wIds, ledger);
            pendingWebCitationsRef.current = webCitations;
          }
        }

        // 用最终完整内容更新（防止流式 race condition）
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: full, citations: citations.length ? citations : undefined, webCitations: webCitations.length ? webCitations : undefined } : m),
        );
        await saveMessage(convKey, 'assistant', full, assistantId, citations);
      },
      onError: (err) => {
        if (stopped) return;
        stopRef.current = null;
        setIsLoading(false);
        setIsSearching(false);
        isSendingRef.current = false;
        const errMsg = `抱歉，出现了错误：${err.message}`;
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: errMsg } : m),
        );
      },
      // BEV-285 阶段4：模型调用 summarize_to_canvas → 交回这里执行真正的多卡提炼
      // 已截停的轮次不再执行（防止「停止」后模型工具回调仍在后台默默落卡）
      onSummarize: async ({ scope }) => (!stopped && runSummarizeRef.current ? runSummarizeRef.current(scope) : null),
    };

    // BEV-366：默认走 Agent V2；localStorage['agent.chain']='v1' 或 window.__agentChain='v1' 回退旧链路
    // turnIds 只对 v2 有意义（问题 3/5：过滤当前问题重复注入 + 「重新回答」按 id upsert 覆盖）
    if (activeAgentChain() === 'v2') {
      await sendMessageV2(bookCtx, history, userContent, callbacks, {
        signal: controller.signal,
        turnIds: { user: userMessageId, assistant: assistantId },
      });
    } else {
      await sendMessage(bookCtx, history, userContent, callbacks, { signal: controller.signal });
    }
  }, [convKey, bookCtx, setMessages, runSummarizeRef, stickToBottomNow]);

  // ── 正常问答发送 ──────────────────────────────────────────────────────────
  const sendChat = useCallback(async (text: string) => {
    if (isSendingRef.current) return;
    isSendingRef.current = true;

    // BEV-343：清理旧控制器防泄漏
    controllerRef.current = null;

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
    await saveMessage(convKey, 'user', userMsg.content, userMsg.id);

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
    const historySnapshot = await loadHistory(convKey);
    await runTurn(assistantId, historySnapshot, userMsg.content, userMsg.id);
  }, [contextText, convKey, followAnchor, setFollowAnchor, anchorByMessageRef, setMessages, stickToBottomNow, runTurn]);

  // ── 软停止：截停当前进行中的一轮 ─────────────────────────────────────────
  const stopGenerating = useCallback(() => {
    stopRef.current?.();
  }, []);

  // ── 重新回答：仅最后一条 assistant，就地清空后复用同一 id 重跑一轮 ─────────
  const regenerateLast = useCallback(async () => {
    if (isSendingRef.current) return;
    const all = messagesRef.current;
    const last = all[all.length - 1];
    if (!last || last.role !== 'assistant') return;
    // 找到本轮提问（最后一条 assistant 前最近的 user）
    let ui = all.length - 2;
    while (ui >= 0 && all[ui].role !== 'user') ui--;
    if (ui < 0) return;

    isSendingRef.current = true;
    setIsLoading(true);
    // 就地清空旧回答（内容 + 引用），流式重新填入；落库由 onDone 的 upsert 覆盖
    setMessages(prev => prev.map(m => m.id === last.id ? { ...m, content: '', citations: undefined } : m));
    // history 用内存态干净切出「本轮之前」（提问由 sendMessage 内部拼入，不重复）
    const history = all.slice(0, ui);
    // 复用上一轮的同一对 user/assistant id（问题 5）：user 内容不变、assistant 被覆盖为新结果，
    // agent_messages 靠 saveMessage 的按 id upsert 不新增消息。
    await runTurn(last.id, history, all[ui].content, all[ui].id);
  }, [messagesRef, setMessages, runTurn]);

  const handleRemoveContext = useCallback(() => setContextText(null), []);

  return { contextText, isLoading, isSearching, sendChat, stopGenerating, regenerateLast, handleRemoveContext };
}
