import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, ChevronDown, ChevronRight, BookOpen, Trash2, RotateCcw, AlertTriangle } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { cn } from '@/lib/utils';
import { ChatInput } from './ChatInput';
import {
  loadHistory,
  saveMessage,
  sendMessage,
  clearConversation,
  parseCitationMarkers,
  citationMarkerRegExp,
  citationKey,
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
import { extractLogicGraph, reviseLogicGraph, pickClusterRoot, type ExtractedGraph, type ExtractProgress } from '@/services/canvasExtractService';
import { isMessageExtracted, messageClusterHasUserEdits } from '@/services/canvasService';
import type { CanvasCluster, CanvasNode, CanvasEdge } from '@/services/canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import { CanvasDraftBubble } from '@/components/ConversationCanvas/CanvasDraftBubble';
import { layoutCluster } from '@/components/ConversationCanvas/canvasLayout';
import type { Book } from '@/types/book';

interface ChatPanelProps {
  initialContext: string | null;
  book: Book;
  currentChapter: string;
  /** BEV-155：点击回答里的原文引用角标 / 来源列表项 → 跳转并高亮对应原文片段 */
  onJumpToCitation?: (citation: Citation) => void;
}

type Anchor = { nodeId: string; label: string };

// BEV-155：在默认安全白名单基础上放行引用角标 <sup data-cite="N">
const CITATION_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'sup'],
  attributes: {
    ...defaultSchema.attributes,
    sup: [...(defaultSchema.attributes?.sup ?? []), 'dataCite', 'className'],
  },
};

/**
 * BEV-155：把回答正文里的 [段落 N："片段"] 角标转成可点 <sup>。
 * - 有 citations 时：按 (段落,片段) 映射到该引用的展示序号 no；data-cite 保留 no 供点击查回引用；
 *   映射不到的（模型幻觉/越界，resolveCitations 已丢弃）→ 移除，避免残留丑文本。
 * - 无 citations 时（流式中 / 纯通用回答）：原样返回，角标作为占位文本存在。
 */
function injectCitationMarkers(body: string, citations: Citation[] | undefined): string {
  if (!citations || citations.length === 0) return body;
  const noByKey = new Map(citations.map(c => [citationKey(c.chunkIndex, c.quote), c.no]));
  return body.replace(citationMarkerRegExp(), (_full, nStr: string, quote: string | undefined) => {
    const no = noByKey.get(citationKey(parseInt(nStr, 10), quote ?? ''));
    return no ? `<sup data-cite="${no}">${no}</sup>` : '';
  });
}

// BEV-134：对话内「提取草图会话」——临时态（B1），只进内存、不写聊天历史库；永久记录是画布。
interface DraftTurn {
  /** 触发这一版的用户气泡文字（首版为「提炼到画布」，后续为修正指令） */
  requestText: string;
  /** 该版草图；null = 抽取 / 重出进行中 */
  graph: ExtractedGraph | null;
  version: number;
}
interface DraftThread {
  sourceMessageId: string;
  sourceContent: string;
  anchor: Anchor | null;
  turns: DraftTurn[];
  /** 抽取 / 重出进行中（单轮护栏：期间禁用输入） */
  busy: boolean;
  /** 落库进行中 */
  applying: boolean;
  error: string | null;
  /** BEV-165 首版草图提速：当前生成中的实时进度（已识别的主题 / 节点名）；非生成态为 null */
  progress: ExtractProgress | null;
}

/** 取草图会话里最近一版「已生成」的图 */
function lastReadyGraph(thread: DraftThread): ExtractedGraph | null {
  for (let i = thread.turns.length - 1; i >= 0; i--) {
    if (thread.turns[i].graph) return thread.turns[i].graph;
  }
  return null;
}

// S5 BEV-132：追问回答提炼时，新簇落在锚点节点正下方的竖向间距
const ANCHOR_CHILD_GAP_Y = 220;

/** 取某条 AI 回答在消息流中「紧邻的前一条用户提问」内容（用于簇主题提炼的 QA 对）。无则空串。 */
function precedingQuestion(list: AIChatMessage[], aiMessageId: string): string {
  const idx = list.findIndex(m => m.id === aiMessageId);
  if (idx <= 0) return '';
  const prev = list[idx - 1];
  return prev.role === 'user' ? prev.content : '';
}

export function ChatPanel({ initialContext, book, currentChapter, onJumpToCitation }: ChatPanelProps) {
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
  // BEV-141：删除本次对话的二次确认弹窗
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  // BEV-165 P0：重新提炼覆盖前确认——待确认的目标消息（簇内有手动改动才弹）
  const [pendingReextract, setPendingReextract] = useState<AIChatMessage | null>(null);

  const loadCanvas = useCanvasStore(s => s.loadCanvas);
  const addCluster = useCanvasStore(s => s.addCluster);
  const removeCluster = useCanvasStore(s => s.removeCluster);
  const addEdge = useCanvasStore(s => s.addEdge);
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

  // BEV-134：当前活跃的草图会话（同一时间只允许一条）；本轮提炼/应用过的消息 id（让来源回答显示「已添加到画布」）
  const [draftThread, setDraftThread] = useState<DraftThread | null>(null);
  const [extractedIds, setExtractedIds] = useState<Set<string>>(new Set());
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

  // 载入画布数据（提炼后入库的簇）
  useEffect(() => {
    loadCanvas(book.id);
  }, [book.id, loadCanvas]);

  // 切书：清空临时草图会话与本轮提炼标记
  useEffect(() => {
    setDraftThread(null);
    setExtractedIds(new Set());
    setExtractNotice(null);
    setPendingReextract(null);
  }, [book.id]);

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
  }, [messages, isLoading, isSearching, draftThread]);

  // 监听滚动：判断是否贴底，决定是否暂停跟随 + 是否显示「回到最新」
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stickToBottomRef.current = atBottom;
    setShowJumpToBottom(!atBottom);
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
    setDraftThread(null);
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

  const correctionMode = !!draftThread;
  // BEV-144：草图（预览）已生成完毕才把输入框占位切到「修正这张草图」——生成中不提前提示
  const correctionReady = !!draftThread && lastReadyGraph(draftThread) !== null;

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
    });
  }, [contextText, book.id, bookCtx, followAnchor]);

  // ── BEV-134：提炼 → 草图会话 ───────────────────────────────────────────────
  const handleExtract = useCallback(async (message: AIChatMessage) => {
    if (draftThread) return; // 同一时间只允许一条草图会话
    setExtractNotice(null);
    const anchor = anchorByMessageRef.current.get(message.id) ?? null;
    setDraftThread({
      sourceMessageId: message.id,
      sourceContent: message.content,
      anchor,
      turns: [{ requestText: '提炼到画布', graph: null, version: 1 }],
      busy: true,
      applying: false,
      error: null,
      progress: null,
    });
    try {
      // 簇主题提炼：把「该回答的前一条用户提问 + 回答」一起喂模型，多产出一句 title
      const question = precedingQuestion(messagesRef.current, message.id);
      const onProgress = (p: ExtractProgress) =>
        setDraftThread(prev => prev && prev.sourceMessageId === message.id ? { ...prev, progress: p } : prev);
      const g = await extractLogicGraph(message.content, bookCtx, question, onProgress);
      if (g.nodes.length === 0) {
        setDraftThread(null);
        setExtractNotice({ messageId: message.id, text: '本条回复未找到可提炼的逻辑结构' });
        return;
      }
      setDraftThread(prev => {
        if (!prev || prev.sourceMessageId !== message.id) return prev;
        const turns = prev.turns.slice();
        turns[turns.length - 1] = { ...turns[turns.length - 1], graph: g };
        return { ...prev, turns, busy: false };
      });
    } catch (err) {
      console.error('[ChatPanel] 提炼失败:', err);
      setDraftThread(null);
      setExtractNotice({ messageId: message.id, text: `提炼失败，请重试${err instanceof Error ? `（${err.message}）` : ''}` });
    }
  }, [draftThread, bookCtx]);

  // ── BEV-165 P0：重新提炼覆盖前确认 ──────────────────────────────────────────
  // 提炼入口（按钮触发）：该回答对应的簇里若有「用户手动添加 / 修改」的节点，重新提炼应用时
  // 会覆盖这些改动，故先弹确认；纯 AI、没动过的簇直接进试衣间，不打扰。
  const requestExtract = useCallback((message: AIChatMessage) => {
    if (draftThread) return; // 同一时间只允许一条草图会话
    const { clusters, nodes } = useCanvasStore.getState();
    if (messageClusterHasUserEdits(clusters, nodes, message.id)) {
      setPendingReextract(message);
      return;
    }
    handleExtract(message);
  }, [draftThread, handleExtract]);

  // 弹窗「继续重新提炼」：确认后照常进试衣间（后续应用时覆盖，用户已知情）
  const handleConfirmReextract = useCallback(() => {
    const message = pendingReextract;
    setPendingReextract(null);
    if (message) handleExtract(message);
  }, [pendingReextract, handleExtract]);

  // ── BEV-141：草图阶段「重新生成」整张图（不必输入文字），从来源消息重抽 ────────
  const handleRegenerateDraft = useCallback(async () => {
    const thread = draftThread;
    if (!thread || thread.busy || thread.applying) return;
    // 重置为一版「正在生成」的全新草图（保留来源消息与锚点）
    setDraftThread({
      ...thread,
      turns: [{ requestText: '重新生成', graph: null, version: 1 }],
      busy: true,
      error: null,
      progress: null,
    });
    try {
      const question = precedingQuestion(messagesRef.current, thread.sourceMessageId);
      const onProgress = (p: ExtractProgress) =>
        setDraftThread(prev => prev && prev.sourceMessageId === thread.sourceMessageId ? { ...prev, progress: p } : prev);
      const g = await extractLogicGraph(thread.sourceContent, bookCtx, question, onProgress);
      if (g.nodes.length === 0) {
        setDraftThread(null);
        setExtractNotice({ messageId: thread.sourceMessageId, text: '本条回复未找到可提炼的逻辑结构' });
        return;
      }
      setDraftThread(prev => {
        if (!prev || prev.sourceMessageId !== thread.sourceMessageId) return prev;
        const turns = prev.turns.slice();
        turns[turns.length - 1] = { ...turns[turns.length - 1], graph: g };
        return { ...prev, turns, busy: false };
      });
    } catch (err) {
      console.error('[ChatPanel] 重新生成失败:', err);
      setDraftThread(prev => prev && ({ ...prev, busy: false, error: `重新生成失败，请重试${err instanceof Error ? `（${err.message}）` : ''}` }));
    }
  }, [draftThread, bookCtx]);

  // ── BEV-134：单轮重出（修正态下的发送） ─────────────────────────────────────
  const handleRevise = useCallback(async (text: string) => {
    const thread = draftThread;
    if (!thread || thread.busy || thread.applying) return;
    const prevGraph = lastReadyGraph(thread);
    if (!prevGraph) return;
    const nextVersion = thread.turns.length + 1;
    setDraftThread({
      ...thread,
      turns: [...thread.turns, { requestText: text, graph: null, version: nextVersion }],
      busy: true,
      error: null,
      progress: null,
    });
    try {
      const onProgress = (p: ExtractProgress) =>
        setDraftThread(prev => prev && prev.sourceMessageId === thread.sourceMessageId ? { ...prev, progress: p } : prev);
      const g = await reviseLogicGraph(prevGraph, text, bookCtx, onProgress);
      if (g.nodes.length === 0) {
        // 重出为空 → 撤回这次修正轮，提示
        setDraftThread(prev => prev && ({ ...prev, turns: prev.turns.slice(0, -1), busy: false, error: '重出结果为空，已撤回这次修正' }));
        return;
      }
      // 修正只调节点细节，簇主题不变 → 沿用上一版的 title，不重起名打扰用户
      const merged = { ...g, title: prevGraph.title };
      setDraftThread(prev => {
        if (!prev) return prev;
        const turns = prev.turns.slice();
        turns[turns.length - 1] = { ...turns[turns.length - 1], graph: merged };
        return { ...prev, turns, busy: false };
      });
    } catch (err) {
      console.error('[ChatPanel] 重出失败:', err);
      setDraftThread(prev => prev && ({ ...prev, turns: prev.turns.slice(0, -1), busy: false, error: `重出失败，请重试${err instanceof Error ? `（${err.message}）` : ''}` }));
    }
  }, [draftThread, bookCtx]);

  // 撤销到上一版（去掉最近一版重出）
  const handleUndoDraft = useCallback(() => {
    setDraftThread(prev => {
      if (!prev || prev.busy || prev.applying) return prev;
      const ready = prev.turns.filter(t => t.graph).length;
      if (ready <= 1) return prev;
      return { ...prev, turns: prev.turns.slice(0, -1), error: null };
    });
  }, []);

  // 退出修正态（放弃当前草图会话）
  const handleCancelDraft = useCallback(() => {
    setDraftThread(prev => (prev && prev.applying ? prev : null));
  }, []);

  // ── BEV-134：应用到画布（复用原 handleConfirm 落库逻辑） ────────────────────
  const handleApplyDraft = useCallback(async () => {
    const thread = draftThread;
    if (!thread || thread.busy || thread.applying) return;
    const final = lastReadyGraph(thread);
    if (!final || final.nodes.length === 0) return;

    setDraftThread(prev => prev && ({ ...prev, applying: true, error: null }));

    const now = Date.now();
    const bookId = bookCtx.bookId;
    const clusterId = crypto.randomUUID();
    const anchor = thread.anchor;

    // S5：带锚点且锚点节点仍在画布上 → 新簇落在锚点节点正下方并锁定；否则退回默认 (0,0) 未锁定（走画布自动竖向摆放）
    const st = useCanvasStore.getState();
    const anchorNode = anchor ? st.nodes.find(n => n.id === anchor.nodeId) : undefined;
    const anchorCluster = anchorNode ? st.clusters.find(c => c.id === anchorNode.clusterId) : undefined;
    const placeNear = !!(anchorNode && anchorCluster);
    const cluster: CanvasCluster = {
      id: clusterId,
      bookId,
      projectId: null,
      sourceMessageId: thread.sourceMessageId,
      sourceQuote: thread.sourceContent.slice(0, 500),
      title: final.title?.trim() || null,  // 簇主题：QA 对提炼所得（BEV-153）；空则未命名
      clusterSource: 'ai',     // 提炼簇恒为 AI 来源
      positionX: placeNear ? anchorCluster!.positionX + anchorNode!.positionX : 0,
      positionY: placeNear ? anchorCluster!.positionY + anchorNode!.positionY + ANCHOR_CHILD_GAP_Y : 0,
      positionLocked: placeNear,
      createdAt: now,
    };
    // S4：dagre 簇内分层布局，入库时算好坐标持久化（与草图共用 layoutCluster → 所见即所存）
    const pos = layoutCluster(final.nodes, final.edges);
    const nodes: CanvasNode[] = final.nodes.map((n) => ({
      id: n.id,
      bookId,
      projectId: null,
      clusterId,
      label: n.label,
      detail: n.detail,
      nodeSource: 'ai',        // 提炼节点恒为 AI 来源
      derivedFromNodeId: null, // 书内提炼节点非派生副本
      positionX: pos[n.id]?.x ?? 0,
      positionY: pos[n.id]?.y ?? 0,
      positionLocked: false,
      createdAt: now,
    }));
    const edges: CanvasEdge[] = final.edges.map(e => ({
      id: e.id,
      bookId,
      projectId: null,
      sourceNodeId: e.sourceNodeId,
      targetNodeId: e.targetNodeId,
      sourceKind: 'node',
      targetKind: 'node',
      relationshipLabel: e.relationshipLabel,
      relationshipType: e.relationshipType,
      evidenceQuote: null,
      edgeSource: 'batch',
      createdAt: now,
    }));
    try {
      // BEV-141「重新提炼 = 覆盖」：先删掉该来源消息已有的旧簇，再写入新簇
      const stale = st.clusters.filter(c => c.sourceMessageId === thread.sourceMessageId);
      for (const c of stale) await removeCluster(c.id);
      await addCluster(cluster, nodes, edges);
      // S5：带锚点 → 连一条「锚点 → 新簇根节点」的追问边
      if (placeNear) {
        const root = pickClusterRoot(final);
        if (root) {
          await addEdge({
            id: crypto.randomUUID(),
            bookId,
            projectId: null,
            sourceNodeId: anchor!.nodeId,
            targetNodeId: root.id,
            sourceKind: 'node',
            targetKind: 'node',
            relationshipLabel: '追问',
            relationshipType: null,
            evidenceQuote: null,
            edgeSource: 'user',
            createdAt: now,
          });
        }
      }
      setExtractedIds(prev => new Set(prev).add(thread.sourceMessageId));
      setDraftThread(null);
    } catch (err) {
      console.error('[ChatPanel] 应用到画布失败:', err);
      setDraftThread(prev => prev && ({ ...prev, applying: false, error: `应用到画布失败，请重试${err instanceof Error ? `（${err.message}）` : ''}` }));
    }
  }, [draftThread, bookCtx.bookId, addCluster, addEdge, removeCluster]);

  // 输入框发送：修正态走重出，否则走正常问答
  const handleSend = useCallback((text: string) => {
    if (correctionMode) return handleRevise(text);
    return sendChat(text);
  }, [correctionMode, handleRevise, sendChat]);

  const handleRemoveContext = useCallback(() => setContextText(null), []);

  const hasMessages = messages.length > 0;

  // 流式占位：AI 回复在收到首个 token 前 content 为空。此时只显示 LoadingBubble，不渲染空气泡。
  const lastMsg = messages[messages.length - 1];
  const awaitingFirstToken =
    isLoading && lastMsg?.role === 'assistant' && lastMsg.content === '';

  const readyVersions = draftThread ? draftThread.turns.filter(t => t.graph).length : 0;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* 标题栏：AI 对话 + 删除本次对话（仅有对话时显示） */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border/40 shrink-0">
        <span className="text-[12.5px] font-medium text-foreground/70">AI 对话</span>
        {hasMessages && (
          <button
            type="button"
            onClick={() => setShowClearConfirm(true)}
            title="删除本次对话"
            className="inline-flex items-center justify-center w-7 h-7 rounded-md text-muted-foreground/70
                       hover:text-destructive hover:bg-destructive/10 transition-colors"
          >
            <Trash2 className="h-4 w-4" />
          </button>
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
                    drafting={draftThread?.sourceMessageId === msg.id}
                    draftActive={correctionMode}
                    justExtracted={extractedIds.has(msg.id)}
                    notice={extractNotice?.messageId === msg.id ? extractNotice.text : null}
                    onJumpToCitation={onJumpToCitation}
                  />,
            )}
            {isSearching && <SearchingIndicator />}
            {!isSearching && awaitingFirstToken && <LoadingBubble />}

            {/* BEV-134：对话内草图会话（临时态，不写库） */}
            {draftThread && (
              <>
                {draftThread.turns.map((turn, i) => {
                  const isLast = i === draftThread.turns.length - 1;
                  return (
                    <Fragment key={i}>
                      <div className="self-end items-end max-w-[88%] flex flex-col min-w-0">
                        <div className="text-sm leading-relaxed text-foreground rounded-2xl rounded-tr-md px-3.5 py-2 bg-[#3a7afe]/[0.12]">
                          {turn.requestText}
                        </div>
                      </div>
                      <div className="self-stretch">
                        <CanvasDraftBubble
                          graph={turn.graph}
                          version={turn.version}
                          progress={isLast ? draftThread.progress : null}
                          active={isLast && !!turn.graph && !draftThread.applying}
                          applying={draftThread.applying}
                          canUndo={readyVersions > 1}
                          onApply={handleApplyDraft}
                          onUndo={handleUndoDraft}
                          onRegenerate={handleRegenerateDraft}
                          onDiscard={handleCancelDraft}
                        />
                      </div>
                    </Fragment>
                  );
                })}
                {draftThread.error && (
                  <div className="self-start text-[11px] text-destructive/80">{draftThread.error}</div>
                )}
              </>
            )}
          </div>
        )}
      </div>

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

      <ChatInput
        contextText={contextText}
        onRemoveContext={handleRemoveContext}
        onSend={handleSend}
        placeholder="向本书提问..."
        anchor={correctionMode ? null : followAnchor}
        onRemoveAnchor={() => setFollowAnchor(null)}
        correctionMode={correctionMode}
        correctionReady={correctionReady}
        correctionHint={!!draftThread && draftThread.turns.length === 1 && !!draftThread.turns[0].graph}
        disabled={!!draftThread && (draftThread.busy || draftThread.applying)}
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

/* ── Message bubble ── */

function MessageBubble({
  message, anchor, onExtract, drafting, draftActive, justExtracted, notice, onJumpToCitation,
}: {
  message: AIChatMessage;
  /** 该回答绑定的追问锚点（来自画布节点「深入追问」）；带锚点 → 提炼时自动连锚点边 */
  anchor?: Anchor;
  onExtract: (message: AIChatMessage) => void;
  /** 该回答当前正处于活跃草图会话（显示「草图编辑中」） */
  drafting: boolean;
  /** 存在活跃草图会话（其它回答的提炼按钮置灰） */
  draftActive: boolean;
  /** 本轮已应用到画布 */
  justExtracted: boolean;
  /** 提炼提示（无结构 / 失败），仅来源回答展示 */
  notice: string | null;
  /** BEV-155：点击引用角标 / 来源项 → 跳转原文片段 */
  onJumpToCitation?: (citation: Citation) => void;
}) {
  const isUser = message.role === 'user';
  const truncate = (t: string, max = 50) => t.length > max ? t.slice(0, max) + '...' : t;

  // BEV-155：引用归因（仅 assistant）。citations 为空 → 不渲染任何引用 UI。
  const citations = message.citations;
  const citeByNo = useMemo(
    () => new Map((citations ?? []).map(c => [c.no, c])),
    [citations],
  );

  // 分离引用前缀和正文
  const [quoteText, bodyText] = (() => {
    if (isUser && message.content.startsWith('[引用] ')) {
      const nl = message.content.indexOf('\n\n');
      if (nl !== -1) {
        return [message.content.slice(5, nl), message.content.slice(nl + 2)];
      }
    }
    return [null, message.content];
  })();

  // 历史提炼状态：该消息此前是否已入库（挂载时查一次）
  const [historyExtracted, setHistoryExtracted] = useState(false);
  useEffect(() => {
    if (isUser) return;
    let alive = true;
    isMessageExtracted(message.id).then(done => { if (alive) setHistoryExtracted(done); });
    return () => { alive = false; };
  }, [isUser, message.id]);

  const extracted = justExtracted || historyExtracted;
  const canShowButton = !isUser && bodyText.trim().length > 0;

  return (
    <div
      data-message-id={message.id}
      className={cn(
        'group flex flex-col min-w-0',
        isUser ? 'self-end items-end max-w-[88%]' : 'self-stretch items-start',
      )}
    >
      <div
        className={cn(
          'text-sm leading-relaxed text-foreground',
          isUser
            ? 'rounded-2xl rounded-tr-md px-3.5 py-2 bg-[#3a7afe]/[0.12]'
            : 'w-full',
        )}
      >
        {quoteText && (
          <div className="mb-1 text-[11px] text-muted-foreground truncate max-w-[240px] bg-background/50 rounded-md px-2 py-0.5 border border-border/50">
            {truncate(quoteText)}
          </div>
        )}
        {isUser ? (
          <span className="whitespace-pre-wrap">{bodyText}</span>
        ) : (
          <div className="prose prose-sm prose-neutral dark:prose-invert max-w-none
                          [&>p]:my-1 [&>ul]:my-1 [&>ol]:my-1 [&>ul]:pl-4 [&>ol]:pl-4
                          [&>p:first-child]:mt-0 [&>p:last-child]:mb-0
                          [&>h2]:mt-4 [&>h2]:mb-1.5 [&>h3]:mt-4 [&>h3]:mb-1.5 [&>h4]:mt-3 [&>h4]:mb-1">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              // rehypeRaw 解析模型输出的原始 HTML（如表格单元格里的 <br>、引用角标 <sup>）；
              // rehypeSanitize 紧随其后做安全白名单消毒（自定义 schema 放行 sup[data-cite]）
              rehypePlugins={[rehypeRaw, [rehypeSanitize, CITATION_SANITIZE_SCHEMA]]}
              components={{
                code: ({ children }) => (
                  <code className="bg-background/70 rounded px-1 py-0.5 text-[11px] font-mono">{children}</code>
                ),
                // BEV-155：原文引用角标。data-cite 携带展示序号 no；可点则跳转，无 cfi 时仅展示
                sup: ({ node, children }) => {
                  const raw = (node?.properties as { dataCite?: unknown } | undefined)?.dataCite;
                  const n = raw == null ? NaN : Number(raw);
                  const cite = Number.isNaN(n) ? undefined : citeByNo.get(n);
                  if (!cite) return <sup>{children}</sup>;
                  const jumpable = !!cite.jumpCfi && !!onJumpToCitation;
                  return (
                    <sup
                      onClick={jumpable ? () => onJumpToCitation!(cite) : undefined}
                      title={jumpable ? '跳转到原文' : undefined}
                      className={cn(
                        'mx-0.5 inline-flex items-center justify-center min-w-[16px] h-[16px] px-1',
                        'rounded text-[10px] font-semibold align-super leading-none',
                        jumpable
                          ? 'cursor-pointer bg-primary/15 text-primary hover:bg-primary/30 transition-colors'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {children}
                    </sup>
                  );
                },
                // 分隔不画线：把 --- 渲染成一段加大的留白，靠间距 + 标题层级组织结构
                hr: () => <div aria-hidden className="h-3" />,
                // 表格：用 not-prose 接管样式 —— 圆角描边容器、表头浅底、发丝线分隔、超宽横向滚动
                table: ({ children }) => (
                  <div className="not-prose my-2 overflow-hidden rounded-lg border border-border/70">
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-[12.5px]">{children}</table>
                    </div>
                  </div>
                ),
                thead: ({ children }) => (
                  <thead className="bg-foreground/[0.04]">{children}</thead>
                ),
                th: ({ children }) => (
                  <th className="text-left font-semibold text-foreground px-3 py-2 border-b border-border whitespace-nowrap">{children}</th>
                ),
                td: ({ children }) => (
                  <td className="px-3 py-2 border-b border-border/50 align-top">{children}</td>
                ),
              }}
            >
              {injectCitationMarkers(bodyText, citations)}
            </ReactMarkdown>

            {/* BEV-155：底部原文来源列表（仅基于原文的回答） */}
            {citations && citations.length > 0 && (
              <CitationList citations={citations} onJump={onJumpToCitation} />
            )}
          </div>
        )}
      </div>

      {/* 提炼入口 / 状态行（仅 AI 消息） */}
      {canShowButton && (
        <div className="flex justify-end mt-0.5 min-h-[18px]">
          {extracted ? (
            <span className="inline-flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground/60">
                <Sparkles className="h-3 w-3" />
                已添加到画布
              </span>
              <button
                type="button"
                onClick={() => onExtract(message)}
                disabled={draftActive}
                title={draftActive ? '请先处理当前草图' : '重新提炼，覆盖画布上已提取的内容'}
                className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground transition-colors opacity-0 group-hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed"
              >
                <RotateCcw className="h-3 w-3" />
                重新提炼
              </button>
            </span>
          ) : drafting ? (
            <span className="inline-flex items-center gap-1 text-[12px] text-primary">
              <Sparkles className="h-3 w-3 animate-pulse" />
              草图编辑中…
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onExtract(message)}
              disabled={draftActive}
              title={draftActive ? '请先处理当前草图' : undefined}
              className={cn(
                'inline-flex items-center gap-1 text-[12px] transition-opacity opacity-0 group-hover:opacity-100',
                'disabled:opacity-30 disabled:cursor-not-allowed',
                anchor ? 'text-anchor hover:brightness-110' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Sparkles className="h-3 w-3" />
              {anchor ? `提炼到画布 · 连到「${anchor.label}」` : '提炼到画布'}
            </button>
          )}
        </div>
      )}

      {/* 提示（无结构 / 提炼失败） */}
      {notice && (
        <div className="text-[11px] text-destructive/80 mt-0.5 text-right">{notice}</div>
      )}
    </div>
  );
}

/* ── BEV-155：底部原文来源列表（可折叠） ── */
function CitationList({
  citations,
  onJump,
}: {
  citations: Citation[];
  onJump?: (citation: Citation) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="not-prose mt-2 border-t border-border/40 pt-1.5">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground transition-colors"
      >
        <BookOpen className="h-3 w-3" />
        引用了 {citations.length} 处原文
        <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <ol className="mt-1.5 flex flex-col gap-1">
          {citations.map((c) => {
            const jumpable = !!c.jumpCfi && !!onJump;
            return (
              <li key={c.no} className="flex gap-1.5 text-[12px] leading-snug">
                <span className="shrink-0 text-muted-foreground/70 tabular-nums">{c.no}.</span>
                <button
                  type="button"
                  onClick={jumpable ? () => onJump!(c) : undefined}
                  disabled={!jumpable}
                  title={jumpable ? '跳转到原文' : '该段无法定位'}
                  className={cn(
                    'min-w-0 flex-1 text-left line-clamp-2',
                    jumpable
                      ? 'text-foreground/80 hover:text-primary transition-colors cursor-pointer'
                      : 'text-muted-foreground cursor-default',
                  )}
                >
                  「{c.text.trim()}」
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/* ── 正在查阅书籍内容 indicator ── */
function SearchingIndicator() {
  return (
    <div className="self-start flex items-center gap-2 py-1 text-xs text-muted-foreground">
      <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/50 animate-pulse" />
      正在查阅书籍内容…
    </div>
  );
}

/* ── Loading indicator ── */
function LoadingBubble() {
  return (
    <div className="self-start flex gap-1.5 py-2">
      <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40 animate-bounce" style={{ animationDelay: '0s' }} />
      <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40 animate-bounce" style={{ animationDelay: '0.15s' }} />
      <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40 animate-bounce" style={{ animationDelay: '0.3s' }} />
    </div>
  );
}
