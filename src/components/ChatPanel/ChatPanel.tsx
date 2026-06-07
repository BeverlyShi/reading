import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { cn } from '@/lib/utils';
import { ChatInput } from './ChatInput';
import {
  loadHistory,
  saveMessage,
  sendMessage,
  type AIChatMessage,
  type BookContext,
} from '@/services/aiChatService';
import { extractLogicGraph, pickClusterRoot, type ExtractedGraph } from '@/services/canvasExtractService';
import { isMessageExtracted } from '@/services/canvasService';
import type { CanvasCluster, CanvasNode, CanvasEdge } from '@/services/canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import { CanvasClusterPreview } from '@/components/ConversationCanvas/CanvasClusterPreview';
import { layoutCluster } from '@/components/ConversationCanvas/canvasLayout';
import type { Book } from '@/types/book';

interface ChatPanelProps {
  initialContext: string | null;
  book: Book;
  currentChapter: string;
}

export function ChatPanel({ initialContext, book, currentChapter }: ChatPanelProps) {
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  const [contextText, setContextText] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const isSendingRef = useRef(false);

  const loadCanvas = useCanvasStore(s => s.loadCanvas);
  const pendingScrollMessageId = useCanvasStore(s => s.pendingScrollMessageId);
  const consumeScrollToMessage = useCanvasStore(s => s.consumeScrollToMessage);
  const pendingFollowup = useCanvasStore(s => s.pendingFollowup);
  const consumeFollowup = useCanvasStore(s => s.consumeFollowup);

  // S5 BEV-132：当前追问锚点（来自画布节点「深入追问」）；发送后绑定到对应回答消息上（仅内存）
  const [followAnchor, setFollowAnchor] = useState<{ nodeId: string; label: string } | null>(null);
  const anchorByMessageRef = useRef<Map<string, { nodeId: string; label: string }>>(new Map());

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

  // 自动滚动到底部
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading, isSearching]);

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

  const handleSend = useCallback(async (text: string) => {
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

    const bookCtx: BookContext = {
      bookId: book.id,
      title: book.title,
      author: book.author ?? '',
      currentChapter,
    };

    // 发送前的 history 不含刚加的 userMsg（sendMessage 内部会拼入）
    const historySnapshot = await loadHistory(book.id);

    await sendMessage(bookCtx, historySnapshot, userMsg.content, {
      onToolCall: () => {
        setIsSearching(true);
      },
      onToken: (token) => {
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: m.content + token } : m),
        );
      },
      onDone: async (full) => {
        setIsLoading(false);
        setIsSearching(false);
        isSendingRef.current = false;
        // 用最终完整内容更新（防止流式 race condition）
        setMessages(prev =>
          prev.map(m => m.id === assistantId ? { ...m, content: full } : m),
        );
        await saveMessage(book.id, 'assistant', full, assistantId);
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
  }, [contextText, book, currentChapter, followAnchor]);

  const handleRemoveContext = useCallback(() => setContextText(null), []);

  const hasMessages = messages.length > 0;

  // 流式占位：AI 回复在收到首个 token 前 content 为空。此时只显示 LoadingBubble，
  // 不渲染空气泡；收到首个 token 后改由消息气泡承载，LoadingBubble 隐藏。
  const lastMsg = messages[messages.length - 1];
  const awaitingFirstToken =
    isLoading && lastMsg?.role === 'assistant' && lastMsg.content === '';

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div ref={scrollRef} className="flex-1 overflow-y-auto min-h-0 px-4 py-3">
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
                    bookCtx={bookCtx}
                    anchor={anchorByMessageRef.current.get(msg.id)}
                  />,
            )}
            {isSearching && <SearchingIndicator />}
            {!isSearching && awaitingFirstToken && <LoadingBubble />}
          </div>
        )}
      </div>

      <ChatInput
        contextText={contextText}
        onRemoveContext={handleRemoveContext}
        onSend={handleSend}
        placeholder="向本书提问..."
        anchor={followAnchor}
        onRemoveAnchor={() => setFollowAnchor(null)}
      />
    </div>
  );
}

/* ── Message bubble ── */
// checking: 查询是否已提炼 / idle: 未提炼 / loading: 提炼中 / preview: 展示确认卡片
// collapsed: 已生成但取消，结果缓存在内存，可「查看结果」重看 / added: 已添加到画布
type ExtractState = 'checking' | 'idle' | 'loading' | 'preview' | 'collapsed' | 'added';

// S5 BEV-132：追问回答提炼时，新簇落在锚点节点正下方的竖向间距
const ANCHOR_CHILD_GAP_Y = 220;

function MessageBubble({
  message, bookCtx, anchor,
}: {
  message: AIChatMessage;
  bookCtx: BookContext;
  /** 该回答绑定的追问锚点（来自画布节点「深入追问」）；带锚点 → 提炼时自动连锚点边 */
  anchor?: { nodeId: string; label: string };
}) {
  const isUser = message.role === 'user';
  const truncate = (t: string, max = 50) => t.length > max ? t.slice(0, max) + '...' : t;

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

  // ── 提炼到画布（仅 AI 消息） ──────────────────────────────────────────────
  const addCluster = useCanvasStore(s => s.addCluster);
  const addEdge = useCanvasStore(s => s.addEdge);
  const [extractState, setExtractState] = useState<ExtractState>('checking');
  const [graph, setGraph] = useState<ExtractedGraph | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 初始：该消息是否已提炼过
  useEffect(() => {
    if (isUser) return;
    let alive = true;
    isMessageExtracted(message.id).then(done => {
      if (alive) setExtractState(done ? 'added' : 'idle');
    });
    return () => { alive = false; };
  }, [isUser, message.id]);

  const handleExtract = useCallback(async () => {
    setExtractState('loading');
    setNotice(null);
    try {
      const g = await extractLogicGraph(message.content, bookCtx);
      if (g.nodes.length === 0) {
        setExtractState('idle');
        setNotice('本条回复未找到可提炼的逻辑结构');
        return;
      }
      setGraph(g);
      setExtractState('preview');
    } catch (err) {
      console.error('[ChatPanel] 提炼失败:', err);
      setExtractState('idle');
      setNotice(`提炼失败，请重试${err instanceof Error ? `（${err.message}）` : ''}`);
    }
  }, [message.content, bookCtx]);

  // 取消：不丢弃已生成的图，折叠为「查看结果」，避免重新调用 AI
  const handleCancelPreview = useCallback((edited: ExtractedGraph) => {
    setGraph(edited);
    setExtractState('collapsed');
  }, []);

  // 重新打开缓存的结果
  const handleReopen = useCallback(() => {
    setExtractState('preview');
  }, []);

  const handleConfirm = useCallback(async (final: ExtractedGraph) => {
    const now = Date.now();
    const bookId = bookCtx.bookId;
    const clusterId = crypto.randomUUID();

    // S5：带锚点且锚点节点仍在画布上 → 新簇落在锚点节点正下方并锁定（就近、连线不跨屏）；
    //     锚点已被删除 / 无锚点 → 退回默认 (0,0) 未锁定（走画布自动竖向摆放）。
    const st = useCanvasStore.getState();
    const anchorNode = anchor ? st.nodes.find(n => n.id === anchor.nodeId) : undefined;
    const anchorCluster = anchorNode ? st.clusters.find(c => c.id === anchorNode.clusterId) : undefined;
    const placeNear = !!(anchorNode && anchorCluster);
    const cluster: CanvasCluster = {
      id: clusterId,
      bookId,
      sourceMessageId: message.id,
      sourceQuote: message.content.slice(0, 500),
      positionX: placeNear ? anchorCluster!.positionX + anchorNode!.positionX : 0,
      positionY: placeNear ? anchorCluster!.positionY + anchorNode!.positionY + ANCHOR_CHILD_GAP_Y : 0,
      positionLocked: placeNear,
      createdAt: now,
    };
    // S4：dagre 簇内分层布局，入库时算好坐标持久化（与预览共用 layoutCluster → 所见即所存）
    const pos = layoutCluster(final.nodes, final.edges);
    const nodes: CanvasNode[] = final.nodes.map((n) => ({
      id: n.id,
      bookId,
      clusterId,
      label: n.label,
      // 抽取层（S2）产出的富节点详情；无富内容时为 null（渲染回退小标签）
      detail: n.detail,
      positionX: pos[n.id]?.x ?? 0,
      positionY: pos[n.id]?.y ?? 0,
      positionLocked: false,
      createdAt: now,
    }));
    const edges: CanvasEdge[] = final.edges.map(e => ({
      id: e.id,
      bookId,
      sourceNodeId: e.sourceNodeId,
      targetNodeId: e.targetNodeId,
      relationshipLabel: e.relationshipLabel,
      relationshipType: e.relationshipType,
      evidenceQuote: null,
      edgeSource: 'batch',
      createdAt: now,
    }));
    try {
      await addCluster(cluster, nodes, edges);
      // S5：带锚点 → 连一条「锚点 → 新簇根节点」的追问边（relationshipType=null + label '追问' + user）
      if (placeNear) {
        const root = pickClusterRoot(final);
        if (root) {
          await addEdge({
            id: crypto.randomUUID(),
            bookId,
            sourceNodeId: anchor!.nodeId,
            targetNodeId: root.id,
            relationshipLabel: '追问',
            relationshipType: null,
            evidenceQuote: null,
            edgeSource: 'user',
            createdAt: now,
          });
        }
      }
      setGraph(null);
      setNotice(null);
      setExtractState('added');
    } catch (err) {
      console.error('[ChatPanel] 添加到画布失败:', err);
      // 保持卡片打开，让用户重试
      setNotice(`添加失败，请重试${err instanceof Error ? `（${err.message}）` : ''}`);
    }
  }, [addCluster, addEdge, anchor, bookCtx.bookId, message.id, message.content]);

  const isLoading = extractState === 'loading';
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
          // 用户：右对齐浅主色气泡，靠侧上角收小形成对话指向
          // AI：无气泡、铺满整栏，最大化阅读宽度
          isUser
            ? 'rounded-2xl rounded-tr-md px-3.5 py-2 bg-primary/15'
            : 'w-full',
          isLoading && !isUser && 'border-l-2 border-primary/40 pl-3',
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
                          [&>p:first-child]:mt-0 [&>p:last-child]:mb-0">
            <ReactMarkdown
              components={{
                code: ({ children }) => (
                  <code className="bg-background/70 rounded px-1 py-0.5 text-[11px] font-mono">{children}</code>
                ),
              }}
            >
              {bodyText}
            </ReactMarkdown>
          </div>
        )}
      </div>

        {/* 提炼入口 / 状态行（仅 AI 消息） */}
        {canShowButton && (
          <div className="flex justify-end mt-0.5 min-h-[18px]">
            {extractState === 'idle' && (
              <button
                type="button"
                onClick={handleExtract}
                className={cn(
                  'inline-flex items-center gap-1 text-[12px] transition-opacity opacity-0 group-hover:opacity-100',
                  anchor ? 'text-anchor hover:brightness-110' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Sparkles className="h-3 w-3" />
                {anchor ? `提炼到画布 · 连到「${anchor.label}」` : '提炼到画布'}
              </button>
            )}
            {extractState === 'loading' && (
              <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
                <Sparkles className="h-3 w-3 animate-pulse" />
                正在提炼…
              </span>
            )}
            {extractState === 'collapsed' && (
              <button
                type="button"
                onClick={handleReopen}
                className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
              >
                <Sparkles className="h-3 w-3" />
                查看结果
              </button>
            )}
            {extractState === 'added' && (
              <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground/60">
                <Sparkles className="h-3 w-3" />
                已添加到画布
              </span>
            )}
          </div>
        )}

        {/* 提示（无结构 / 提炼失败 / 添加失败） */}
        {notice && (extractState === 'idle' || extractState === 'preview') && (
          <div className="text-[11px] text-destructive/80 mt-0.5 text-right">{notice}</div>
        )}

        {/* 确认卡片迷你图 */}
        {extractState === 'preview' && graph && (
          <CanvasClusterPreview
            graph={graph}
            onCancel={handleCancelPreview}
            onConfirm={handleConfirm}
          />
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
