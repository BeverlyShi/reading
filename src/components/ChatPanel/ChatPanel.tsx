import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, ChevronDown, Trash2, AlertTriangle, Wand2, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ChatInput } from './ChatInput';
import { MessageBubble } from './components/MessageBubble';
import { SearchingIndicator, LoadingBubble } from './components/AuroraPill';
import { landGraph as landGraphSvc, landCard as landCardSvc, landCards as landCardsSvc } from './landing';
import { placeCandidateCluster as placeCandidateClusterSvc } from './placement';
import {
  loadHistory,
  saveMessage,
  sendMessage,
  clearConversation,
  parseCitationMarkers,
  type AIChatMessage,
  type BookContext,
  type Citation,
  type CitationCandidate,
} from '@/services/aiChatService';
import { resolveCitations } from '@/services/citationLocator';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { extractLogicGraph, type ExtractedGraph, type ExtractProgress } from '@/services/canvasExtractService';
import { extractCard, extractCards, type ExtractedCard } from '@/services/cardExtractService';
import { embedQuery, getSiliconflowKey } from '@/services/embeddingService';
import { getCardExtractEnabled } from '@/services/bookService';
import { regroupIslands as regroupIslandsSvc } from '@/services/islandGroupingService';
import { toast } from 'sonner';
import { messageClusterHasUserEdits, loadSummarizedMessageIds } from '@/services/canvasService';
import type { CanvasScope } from '@/services/canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import type { Book } from '@/types/book';
import type { Anchor, ExtractUndo } from './types';
import { TOPIC_SHIFT_SIM, cosineSim, precedingQuestion } from './chatUtils';

interface ChatPanelProps {
  initialContext: string | null;
  book: Book;
  currentChapter: string;
  /**
   * 画布范围（BEV-190）：画布主壳/嵌入阅读面板传 project 镜头——载入与提炼落库都锚项目，
   * 不再把全局画布劫持回 book 镜头。缺省 = book 镜头（现有 ReaderPage 行为不变）。
   */
  canvasScope?: CanvasScope;
  /** BEV-155：点击回答里的原文引用角标 / 来源列表项 → 跳转并高亮对应原文片段 */
  onJumpToCitation?: (citation: Citation) => void;
}

export function ChatPanel({ initialContext, book, currentChapter, canvasScope, onJumpToCitation }: ChatPanelProps) {
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  const [contextText, setContextText] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const isSendingRef = useRef(false);
  // BEV-155：暂存本轮 RAG 候选段落（onSources 给来），onDone 时据此对回答做片段级归因
  const pendingSourcesRef = useRef<CitationCandidate[]>([]);
  // BEV-143：智能贴底 —— 用户向上滚则暂停自动跟随，滚回底部再恢复
  const stickToBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  // 方案C（BEV-226）：内容滚到标题栏下方时，顶部浮出一层背景色渐隐，把滑入的文字边缘柔柔「吃掉」
  const [showTopFade, setShowTopFade] = useState(false);
  // BEV-141：删除本次对话的二次确认弹窗
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  // BEV-165 P0：重新提炼覆盖前确认——待确认的目标消息（簇内有手动改动才弹）
  const [pendingReextract, setPendingReextract] = useState<AIChatMessage | null>(null);

  const loadCanvas = useCanvasStore(s => s.loadCanvas);
  const loadScope = useCanvasStore(s => s.loadScope);
  const beginDedup = useCanvasStore(s => s.beginDedup);
  const endDedup = useCanvasStore(s => s.endDedup);
  const addCluster = useCanvasStore(s => s.addCluster);
  const removeCluster = useCanvasStore(s => s.removeCluster);
  const deleteIsland = useCanvasStore(s => s.deleteIsland);
  const markPlacing = useCanvasStore(s => s.markPlacing);
  const unmarkPlacing = useCanvasStore(s => s.unmarkPlacing);
  // BEV-174：画布「新」标随撤销令牌同生命周期；recentClusterId 由 store 在用户编辑新簇时清
  const recentClusterId = useCanvasStore(s => s.recentClusterId);
  const pendingScrollMessageId = useCanvasStore(s => s.pendingScrollMessageId);
  const consumeScrollToMessage = useCanvasStore(s => s.consumeScrollToMessage);
  const pendingFollowup = useCanvasStore(s => s.pendingFollowup);
  const consumeFollowup = useCanvasStore(s => s.consumeFollowup);

  // S5 BEV-132：当前追问锚点（来自画布节点「深入追问」）；发送后绑定到对应回答消息上（仅内存）
  const [followAnchor, setFollowAnchor] = useState<Anchor | null>(null);
  const anchorByMessageRef = useRef<Map<string, Anchor>>(new Map());
  // 取「前一条提问」用：避免 useCallback 闭包拿到旧 messages
  const messagesRef = useRef<AIChatMessage[]>([]);
  messagesRef.current = messages;
  // BEV-285 阶段4：runSummarize 的 ref，供 sendChat 回调稳定引用（runSummarize 声明在后，避免 TDZ / 依赖环）
  const runSummarizeRef = useRef<((m: 'since_last' | 'all') => Promise<{ count: number; titles: string[] }>) | null>(null);

  // BEV-174：正在提炼落地的来源消息 id（同一时间只允许一条）+ 实时进度（主题/概念名逐个冒出）
  const [landingMessageId, setLandingMessageId] = useState<string | null>(null);
  const [landingProgress, setLandingProgress] = useState<ExtractProgress | null>(null);
  // BEV-174：最近一次提炼的「撤销此次」令牌（单槽）；本轮提炼过的消息 id（让来源回答显示「已添加到画布」）
  const [extractUndo, setExtractUndo] = useState<ExtractUndo | null>(null);
  const [extractedIds, setExtractedIds] = useState<Set<string>>(new Set());
  const [summarizing, setSummarizing] = useState(false); // BEV-285 阶段3：多轮总结进行中
  const [suggestSummary, setSuggestSummary] = useState(false); // BEV-285 阶段5：话题切换 → 建议提炼
  const prevUserEmbedRef = useRef<number[] | null>(null);
  const [extractNotice, setExtractNotice] = useState<{ messageId: string; text: string } | null>(null);

  const bookCtx = useMemo<BookContext>(() => ({
    bookId: book.id,
    title: book.title,
    author: book.author ?? '',
    currentChapter,
  }), [book.id, book.title, book.author, currentChapter]);

  // 挂载时从 SQLite 加载历史
  useEffect(() => {
    loadHistory(book.id).then(setMessages);
  }, [book.id]);

  // 载入画布数据（提炼后入库的簇）。BEV-190：主壳传入 project 镜头时载项目范围，不劫持回 book
  useEffect(() => {
    if (canvasScope) void loadScope(canvasScope);
    else loadCanvas(book.id);
  }, [book.id, canvasScope, loadCanvas, loadScope]);

  // 切书：清空提炼落地态、撤销令牌与本轮提炼标记
  useEffect(() => {
    setLandingMessageId(null);
    setLandingProgress(null);
    setExtractUndo(null);
    setExtractedIds(new Set());
    setExtractNotice(null);
    setPendingReextract(null);
  }, [book.id]);

  // BEV-174：撤销令牌与画布「新」标同生命周期——store 一旦清掉/改变 recentClusterId
  //（用户编辑了新簇 / 切书 / 下一次提炼覆盖），「撤销此次」随之失效，状态行回到常态。
  useEffect(() => {
    setExtractUndo(prev => (prev && prev.newClusterId !== recentClusterId ? null : prev));
  }, [recentClusterId]);

  // 同步外部 initialContext
  useEffect(() => {
    if (initialContext) setContextText(initialContext);
  }, [initialContext]);

  // S5 BEV-132：响应画布节点「深入追问」→ 设为当前锚点（ChatInput 据此显示 chip 并聚焦）
  useEffect(() => {
    if (!pendingFollowup) return;
    setFollowAnchor(pendingFollowup);
    consumeFollowup();
  }, [pendingFollowup, consumeFollowup]);

  // BEV-143：仅在「贴底跟随」时才自动滚动到底部；用户向上滚后不再被拽回
  useEffect(() => {
    if (stickToBottomRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading, isSearching, landingMessageId]);

  // 监听滚动：判断是否贴底，决定是否暂停跟随 + 是否显示「回到最新」
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stickToBottomRef.current = atBottom;
    setShowJumpToBottom(!atBottom);
    // 方案C：顶端（scrollTop≈0）保持干净无遮罩；一旦内容上滚到标题下方才渐隐
    setShowTopFade(el.scrollTop > 6);
  }, []);

  const jumpToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
  }, []);

  // BEV-141：删除本次对话记录与记忆（确认后执行）；删库失败则不清 UI，避免重载后又出现
  const handleClearConversation = useCallback(async () => {
    setShowClearConfirm(false);
    try {
      await clearConversation(book.id);
    } catch (e) {
      console.error('[ChatPanel] 删除对话失败:', e);
      return;
    }
    setMessages([]);
    setExtractUndo(null);
    setExtractNotice(null);
    setExtractedIds(new Set());
    setFollowAnchor(null);
  }, [book.id]);

  // S3（BEV-130）：响应画布富节点「来自对话」→ 滚动定位到对应消息并短暂高亮（决策 E）
  useEffect(() => {
    if (!pendingScrollMessageId) return;
    const root = scrollRef.current;
    const el = root?.querySelector<HTMLElement>(`[data-message-id="${pendingScrollMessageId}"]`);
    consumeScrollToMessage(); // 无论是否命中都消费，避免信号滞留
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const HL = ['bg-primary/10', 'rounded-lg', 'transition-colors'];
    el.classList.add(...HL);
    const t = setTimeout(() => el.classList.remove(...HL), 1500);
    return () => clearTimeout(t);
  }, [pendingScrollMessageId, consumeScrollToMessage]);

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
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);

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
  }, [contextText, book.id, bookCtx, followAnchor]);

  // ── BEV-174：提炼即落地——落卡纯逻辑外提到 landing.ts；这里的适配器只负责应用 React state ──
  const landGraph = useCallback(async (message: AIChatMessage, final: ExtractedGraph, anchor: Anchor | null) => {
    const { clusterId, replaced } = await landGraphSvc(message, final, anchor, { bookId: bookCtx.bookId, canvasScope });
    setExtractedIds(prev => new Set(prev).add(message.id));
    setExtractUndo({ messageId: message.id, newClusterId: clusterId, replaced });
    return clusterId;
  }, [bookCtx.bookId, canvasScope]);

  const landCard = useCallback(async (message: AIChatMessage, card: ExtractedCard, anchor: Anchor | null) => {
    const { clusterId, replaced } = await landCardSvc(message, card, anchor, { bookId: bookCtx.bookId, canvasScope });
    setExtractedIds(prev => new Set(prev).add(message.id));
    setExtractUndo({ messageId: message.id, newClusterId: clusterId, replaced });
    return clusterId;
  }, [bookCtx.bookId, canvasScope]);

  const landCards = useCallback(async (cards: ExtractedCard[], scope: AIChatMessage[]) => {
    const newIds = await landCardsSvc(cards, scope, { bookId: bookCtx.bookId, canvasScope });
    setExtractedIds(prev => { const next = new Set(prev); for (const m of scope) if (m.role === 'assistant') next.add(m.id); return next; });
    return newIds;
  }, [bookCtx.bookId, canvasScope]);

  // BEV-277 落位判定：撤销令牌补丁经 patchUndo 回写（含 newClusterId/messageId 匹配守卫，与原地内联同口径）
  const patchUndo = useCallback((candidateId: string, messageId: string, patch: Partial<ExtractUndo>) => {
    setExtractUndo(prev => (prev && prev.newClusterId === candidateId && prev.messageId === messageId
      ? { ...prev, ...patch } : prev));
  }, []);

  const placeCandidateCluster = useCallback(
    (messageId: string, candidateId: string, siblingIds?: Set<string>) =>
      placeCandidateClusterSvc(messageId, candidateId, { bookId: book.id, canvasScope, patchUndo }, siblingIds),
    [book.id, canvasScope, patchUndo],
  );

  // 提炼入口：直接抽取并落地（同一时间只允许一条），全程在来源回答的状态行展示进度
  const handleExtract = useCallback(async (message: AIChatMessage) => {
    if (landingMessageId) return;
    setExtractNotice(null);
    setLandingMessageId(message.id);
    setLandingProgress(null);
    const anchor = anchorByMessageRef.current.get(message.id) ?? null;
    try {
      // 簇主题提炼：把「该回答的前一条用户提问 + 回答」一起喂模型，多产出一句 title
      const question = precedingQuestion(messagesRef.current, message.id);
      // BEV-285 阶段1：开关开 → 出「结论卡」；关（默认）→ 旧「逻辑图」路径。下游落位判定共用。
      const useCards = await getCardExtractEnabled();
      let newClusterId: string;
      if (useCards) {
        const card = await extractCard(message.content, bookCtx, question);
        if (card.nodes.length === 0) {
          setExtractNotice({ messageId: message.id, text: '本条回复未找到可提炼的内容' });
          return;
        }
        newClusterId = await landCard(message, card, anchor);
      } else {
        const g = await extractLogicGraph(message.content, bookCtx, question, p => setLandingProgress(p));
        if (g.nodes.length === 0) {
          setExtractNotice({ messageId: message.id, text: '本条回复未找到可提炼的逻辑结构' });
          return;
        }
        newClusterId = await landGraph(message, g, anchor);
      }
      // BEV-277：候选乐观落地后异步跑落位判定（same/child/parallel/independent），不挡提炼。
      // 顶部「正在识别重复…」状态条由 beginDedup/endDedup 计数驱动；
      // markPlacing 让群岛模式下该簇卡片显示「识别中」loading（精确到簇），落地/出错即取消。
      beginDedup();
      markPlacing(newClusterId);
      void placeCandidateCluster(message.id, newClusterId)
        .catch(e => console.warn('[ChatPanel] 落位判定失败（不影响提炼）:', e))
        .finally(() => { endDedup(); unmarkPlacing(newClusterId); });
    } catch (err) {
      console.error('[ChatPanel] 提炼失败:', err);
      setExtractNotice({ messageId: message.id, text: `提炼失败，请重试${err instanceof Error ? `（${err.message}）` : ''}` });
    } finally {
      setLandingMessageId(null);
      setLandingProgress(null);
    }
  }, [landingMessageId, bookCtx, landGraph, landCard, beginDedup, endDedup, markPlacing, unmarkPlacing, placeCandidateCluster]);

  // BEV-285 阶段3/4：总结核心——按 mode 圈定 scope → 多卡 → 落地 + 逐张进岛。供头部按钮与 agent 工具共用。
  // 持久「已总结边界」：当前对话里已作为某簇来源的 AI 消息 id。直接查 DB（不读画布 store）——
  // store 异步加载，刚重进画布时为空，会让 since_last 误判全部未总结、再次总结整段。
  const summarizedMsgIds = useCallback(async (): Promise<Set<string>> => {
    const aiIds = messagesRef.current.filter(m => m.role === 'assistant').map(m => m.id);
    return loadSummarizedMessageIds(aiIds);
  }, []);

  const runSummarize = useCallback(async (mode: 'since_last' | 'all'): Promise<{ count: number; titles: string[] }> => {
    const all = messagesRef.current.filter(m => m.content.trim());
    let scope = all;
    if (mode === 'since_last') {
      // 边界用持久来源（查 DB）：最后一条「已作为某簇来源」的 AI 消息之后；都没总结过 → 整段对话。
      const summarized = await summarizedMsgIds();
      let start = 0;
      for (let i = all.length - 1; i >= 0; i--) {
        if (all[i].role === 'assistant' && summarized.has(all[i].id)) { start = i + 1; break; }
      }
      scope = all.slice(start);
    }
    if (!scope.some(m => m.role === 'assistant')) return { count: 0, titles: [] };
    const transcript = scope.map(m => `${m.role === 'user' ? '用户' : 'AI'}：${m.content}`).join('\n\n');
    const cards = await extractCards(transcript, bookCtx);
    if (cards.length === 0) return { count: 0, titles: [] };
    const ids = await landCards(cards, scope);
    const anchorId = [...scope].reverse().find(m => m.role === 'assistant')?.id ?? scope[scope.length - 1].id;
    beginDedup();
    const batch = new Set(ids); // 本批兄弟簇：落位时互相排除，只与画布既有旧簇判重
    for (const id of ids) { // 顺序执行，避免并发改 store 互相干扰
      markPlacing(id);
      await placeCandidateCluster(anchorId, id, batch).catch(e => console.warn('[ChatPanel] 落位判定失败:', e));
      unmarkPlacing(id);
    }
    endDedup();
    // 同批簇互不合并（各自独立成簇）后，按语义把它们整体分到岛——复用「整理」逻辑：
    // 逻辑相关的簇归同一个岛、不相干的分开，且尊重用户 pin/改名过的岛。
    const canvasScopeResolved: CanvasScope = canvasScope ?? { kind: 'book', id: book.id };
    await regroupIslandsSvc(canvasScopeResolved).catch(e => console.warn('[ChatPanel] 总结后整体分岛失败:', e));
    if (canvasScope) await loadScope(canvasScope); else await loadCanvas(book.id);
    return { count: ids.length, titles: cards.map(c => (c.title || c.headline).trim()).filter(Boolean) };
  }, [summarizedMsgIds, bookCtx, landCards, beginDedup, endDedup, markPlacing, unmarkPlacing, placeCandidateCluster, canvasScope, book.id, loadScope, loadCanvas]);
  runSummarizeRef.current = runSummarize;

  // 头部「总结讨论」按钮：总结「自上次以来」+ toast 提示
  const handleSummarize = useCallback(async () => {
    if (summarizing || landingMessageId) return;
    setSummarizing(true);
    try {
      const r = await runSummarize('since_last');
      toast(r.count > 0 ? `已总结为 ${r.count} 张结论卡` : '没有新的讨论可总结');
    } catch (err) {
      console.error('[ChatPanel] 总结失败:', err);
      toast(`总结失败${err instanceof Error ? `（${err.message}）` : ''}`);
    } finally {
      setSummarizing(false);
    }
  }, [summarizing, landingMessageId, runSummarize]);

  // ── BEV-165 P0：重新提炼覆盖前确认 ──────────────────────────────────────────
  // 提炼入口（按钮触发）：该回答对应的簇里若有「用户手动添加 / 修改」的节点，重新提炼应用时
  // 会覆盖这些改动，故先弹确认；纯 AI、没动过的簇直接进试衣间，不打扰。
  const requestExtract = useCallback((message: AIChatMessage) => {
    if (landingMessageId) return; // 同一时间只允许一条提炼落地
    const { clusters, nodes } = useCanvasStore.getState();
    if (messageClusterHasUserEdits(clusters, nodes, message.id)) {
      setPendingReextract(message);
      return;
    }
    handleExtract(message);
  }, [landingMessageId, handleExtract]);

  // 弹窗「继续重新提炼」：确认后照常进试衣间（后续应用时覆盖，用户已知情）
  const handleConfirmReextract = useCallback(() => {
    const message = pendingReextract;
    setPendingReextract(null);
    if (message) handleExtract(message);
  }, [pendingReextract, handleExtract]);

  // ── BEV-174：撤销此次（一键净删本次落地的新簇；若覆盖了旧簇则连旧簇一并复原） ──────
  const handleUndoExtract = useCallback(async () => {
    const token = extractUndo;
    if (!token) return;
    setExtractUndo(null);
    try {
      if (token.merge) {
        // BEV-262 same_as 还原：候选已并入 target（候选簇已删）→ 删当前 target（含并入+合并结果），
        // 重建 target 并前 + 候选并前两份快照，整体回到这次提炼之前。
        await removeCluster(token.merge.targetClusterId);
        await addCluster(token.merge.targetBefore.cluster, token.merge.targetBefore.nodes, token.merge.targetBefore.edges, { markRecent: false });
        await addCluster(token.merge.candidateBefore.cluster, token.merge.candidateBefore.nodes, token.merge.candidateBefore.edges, { markRecent: false });
        setExtractedIds(prev => { const next = new Set(prev); next.delete(token.messageId); return next; });
        return;
      }
      await removeCluster(token.newClusterId);
      // BEV-277：independent 落位时为本次新建了独立岛 → 删候选后清掉这个空岛
      if (token.createdIslandId) await deleteIsland(token.createdIslandId);
      if (token.replaced) {
        // 这次提炼覆盖了旧簇 → 复原旧簇（连节点带边）；复原的旧簇不再标「新」
        await addCluster(token.replaced.cluster, token.replaced.nodes, token.replaced.edges, { markRecent: false });
      } else {
        // 首次提炼的撤销 → 该来源消息已无簇，状态行回到「提炼到画布」
        setExtractedIds(prev => {
          const next = new Set(prev);
          next.delete(token.messageId);
          return next;
        });
      }
    } catch (err) {
      console.error('[ChatPanel] 撤销此次失败:', err);
      setExtractNotice({ messageId: token.messageId, text: `撤销失败，请重试${err instanceof Error ? `（${err.message}）` : ''}` });
    }
  }, [extractUndo, removeCluster, addCluster, deleteIsland]);

  // BEV-285 阶段5：话题切换检测——embed 当前用户消息与上一条比余弦；骤降 + 有未总结讨论 → 建议提炼。
  // fire-and-forget，不阻塞发送；无 SiliconFlow key 时静默跳过。
  const detectTopicShift = useCallback(async (text: string) => {
    try {
      const key = await getSiliconflowKey();
      if (!key) return;
      const emb = await embedQuery(text, key);
      if (!emb?.length) return;
      const prev = prevUserEmbedRef.current;
      prevUserEmbedRef.current = emb;
      if (!prev) return; // 首条用户消息，无可比
      const summarized = await summarizedMsgIds();
      const hasUnsummarized = messagesRef.current.some(
        m => m.role === 'assistant' && m.content.trim() && !summarized.has(m.id),
      );
      if (cosineSim(prev, emb) < TOPIC_SHIFT_SIM && hasUnsummarized) setSuggestSummary(true);
    } catch { /* 检测失败不影响主流程 */ }
  }, [summarizedMsgIds]);

  const handleSend = useCallback((text: string) => {
    void detectTopicShift(text);
    sendChat(text);
  }, [sendChat, detectTopicShift]);

  const handleRemoveContext = useCallback(() => setContextText(null), []);

  const hasMessages = messages.length > 0;

  // 流式占位：AI 回复在收到首个 token 前 content 为空。此时只显示 LoadingBubble，不渲染空气泡。
  const lastMsg = messages[messages.length - 1];
  const awaitingFirstToken =
    isLoading && lastMsg?.role === 'assistant' && lastMsg.content === '';

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* 标题栏（BEV-226：与左栏阅读头等高同级——h-11 + sparkle 身份 + 同口径图标按钮）。AI 对话 + 删除本次对话（仅有对话时显示） */}
      <div className="h-11 flex items-center justify-between px-3 shrink-0 gap-2 select-none">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="h-[15px] w-[15px] shrink-0 text-[var(--canvas-accent)]" />
          <span className="text-sm font-semibold text-foreground/80 truncate">AI 对话</span>
        </div>
        {hasMessages && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleSummarize}
              disabled={summarizing}
              title="总结讨论为结论卡（自上次总结以来）"
              className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                         hover:text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent)]/10 transition-colors disabled:opacity-50"
            >
              {summarizing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setShowClearConfirm(true)}
              title="删除本次对话"
              className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-md text-muted-foreground/70
                         hover:text-destructive hover:bg-destructive/10 transition-colors"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
      <div className="relative flex-1 min-h-0 flex flex-col">
      <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto min-h-0 px-5 py-3">
        {!hasMessages && !isLoading ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="w-12 h-12 rounded-xl bg-foreground/[0.06] flex items-center justify-center mb-3">
              <Sparkles className="h-5 w-5 text-muted-foreground/50" />
            </div>
            <h3 className="text-sm font-medium text-foreground/80 mb-1">向本书提问</h3>
            <p className="text-xs text-muted-foreground leading-relaxed max-w-[240px]">
              可以自由输入问题，或选中书中文字后点击灵感按钮，将选中内容作为上下文进行提问。
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {messages.map(msg =>
              msg.role === 'assistant' && !msg.content
                ? null
                : <MessageBubble
                    key={msg.id}
                    message={msg}
                    anchor={anchorByMessageRef.current.get(msg.id)}
                    onExtract={requestExtract}
                    landing={landingMessageId === msg.id}
                    landingProgress={landingMessageId === msg.id ? landingProgress : null}
                    busy={!!landingMessageId}
                    justExtracted={extractedIds.has(msg.id)}
                    canUndo={extractUndo?.messageId === msg.id}
                    onUndo={handleUndoExtract}
                    notice={extractNotice?.messageId === msg.id ? extractNotice.text : null}
                    onJumpToCitation={onJumpToCitation}
                  />,
            )}
            {isSearching && <SearchingIndicator />}
            {!isSearching && awaitingFirstToken && <LoadingBubble />}
          </div>
        )}
      </div>

        {/* 方案C（BEV-226）：顶部柔化渐隐——背景色→透明的薄遮罩覆在滚动内容之上，
            内容滑入标题区时被柔柔「吃掉」边缘，不再与标题硬顶；顶端无遮罩、滚动时淡入。 */}
        <div
          aria-hidden
          style={{ background: 'linear-gradient(to bottom, var(--background), transparent)' }}
          className={cn(
            'pointer-events-none absolute inset-x-0 top-0 h-8 z-[1] transition-opacity duration-200',
            showTopFade ? 'opacity-100' : 'opacity-0',
          )}
        />

        {/* BEV-143：暂停跟随时浮出「回到最新」，点击跳回底部并恢复跟随 */}
        {showJumpToBottom && (
          <button
            type="button"
            onClick={jumpToBottom}
            className="absolute left-1/2 -translate-x-1/2 bottom-3 inline-flex items-center gap-1
                       rounded-full border border-border bg-background/95 backdrop-blur
                       px-3 py-1.5 text-[12px] font-medium text-primary shadow-md
                       hover:brightness-105 transition"
          >
            <ChevronDown className="h-3.5 w-3.5" />
            回到最新
          </button>
        )}
      </div>

      {suggestSummary && (
        <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-[var(--canvas-accent)]/30 bg-[var(--canvas-accent)]/[0.06] px-3 py-2">
          <Wand2 className="h-4 w-4 shrink-0 text-[var(--canvas-accent)]" />
          <span className="flex-1 text-[12.5px] text-foreground/80">看起来你切换了话题——把刚才的讨论提炼到画布？</span>
          <button type="button" onClick={() => { setSuggestSummary(false); void handleSummarize(); }} className="shrink-0 rounded-md bg-[var(--canvas-accent)] px-2.5 py-1 text-[12px] font-medium text-white hover:opacity-90">提炼</button>
          <button type="button" onClick={() => setSuggestSummary(false)} className="shrink-0 rounded-md px-2 py-1 text-[12px] text-muted-foreground hover:bg-foreground/5">忽略</button>
        </div>
      )}

      <ChatInput
        contextText={contextText}
        onRemoveContext={handleRemoveContext}
        onSend={handleSend}
        placeholder="向本书提问..."
        anchor={followAnchor}
        onRemoveAnchor={() => setFollowAnchor(null)}
      />

      {/* BEV-141：删除本次对话二次确认（方案 B 居中版） */}
      <Dialog open={showClearConfirm} onOpenChange={setShowClearConfirm}>
        <DialogContent showCloseButton={false} className="sm:max-w-[340px] gap-0 p-[18px] rounded-[14px]">
          <div className="flex flex-col items-center text-center">
            {/* 图标 chip + 标题（居中） */}
            <div className="mb-2 flex items-center justify-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#e5484d]/10">
                <Trash2 className="h-4 w-4 text-[#e5484d]" />
              </span>
              <DialogTitle className="text-[15px] font-semibold tracking-[-0.005em]">删除本次对话？</DialogTitle>
            </div>
            {/* 正文（居中） */}
            <DialogDescription className="text-[12.5px] leading-relaxed text-foreground/70">
              将永久删除本次对话记录，以及 Agent 为本次对话记住的内容。此操作不可恢复，已提炼到画布的内容不受影响。
            </DialogDescription>
            {/* 按钮（居中） */}
            <div className="mt-4 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="rounded-[9px] border border-border px-4 py-1.5 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.04]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleClearConversation}
                className="rounded-[9px] bg-[#e5484d] px-4 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#d93b40]"
              >
                删除
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* BEV-165 P0：重新提炼覆盖确认（仅簇内有手动改动时弹；样式同「删除本次对话」） */}
      <Dialog open={pendingReextract !== null} onOpenChange={open => { if (!open) setPendingReextract(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[340px] gap-0 p-[18px] rounded-[14px]">
          <div className="flex flex-col items-center text-center">
            <div className="mb-2 flex items-center justify-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#e5484d]/10">
                <AlertTriangle className="h-4 w-4 text-[#e5484d]" />
              </span>
              <DialogTitle className="text-[15px] font-semibold tracking-[-0.005em]">重新提炼会覆盖你的手动改动？</DialogTitle>
            </div>
            <DialogDescription className="text-[12.5px] leading-relaxed text-foreground/70">
              该图块里有你手动添加 / 修改的内容，重新提炼应用后会被替换，此操作不可恢复。
            </DialogDescription>
            <div className="mt-4 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setPendingReextract(null)}
                className="rounded-[9px] border border-border px-4 py-1.5 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.04]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmReextract}
                className="rounded-[9px] bg-[#e5484d] px-4 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#d93b40]"
              >
                继续重新提炼
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
