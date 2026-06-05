import { useCallback, useEffect, useRef, useState } from 'react';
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

  // 挂载时从 SQLite 加载历史
  useEffect(() => {
    loadHistory(book.id).then(setMessages);
  }, [book.id]);

  // 同步外部 initialContext
  useEffect(() => {
    if (initialContext) setContextText(initialContext);
  }, [initialContext]);

  // 自动滚动到底部
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading, isSearching]);

  const handleSend = useCallback(async (text: string) => {
    if (isSendingRef.current) return;
    isSendingRef.current = true;

    const ctx = contextText;
    setContextText(null);

    // 用户消息入列 + 持久化
    const userMsg: AIChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: ctx ? `[引用] ${ctx}\n\n${text}` : text,
      createdAt: Date.now(),
    };
    setMessages(prev => [...prev, userMsg]);
    await saveMessage(book.id, 'user', userMsg.content);

    // AI 回复占位（流式逐字填入）
    const assistantId = crypto.randomUUID();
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
        await saveMessage(book.id, 'assistant', full);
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
  }, [contextText, book, currentChapter]);

  const handleRemoveContext = useCallback(() => setContextText(null), []);

  const hasMessages = messages.length > 0;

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
            {messages.map(msg => <MessageBubble key={msg.id} message={msg} />)}
            {isSearching && <SearchingIndicator />}
            {isLoading && !isSearching && <LoadingBubble />}
          </div>
        )}
      </div>

      <ChatInput
        contextText={contextText}
        onRemoveContext={handleRemoveContext}
        onSend={handleSend}
        placeholder="向本书提问..."
      />
    </div>
  );
}

/* ── Message bubble ── */
function MessageBubble({ message }: { message: AIChatMessage }) {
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

  return (
    <div className={cn('flex gap-2 max-w-[90%]', isUser ? 'self-end flex-row-reverse' : 'self-start')}>
      <div
        className={cn(
          'shrink-0 w-7 h-7 rounded-md flex items-center justify-center text-xs font-semibold',
          isUser ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
        )}
      >
        {isUser ? '你' : 'AI'}
      </div>

      <div
        className={cn(
          'rounded-xl px-3 py-2 text-sm leading-relaxed',
          isUser ? 'bg-primary/10 text-foreground' : 'bg-muted/60 text-foreground',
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
    </div>
  );
}

/* ── 正在查阅书籍内容 indicator ── */
function SearchingIndicator() {
  return (
    <div className="flex gap-2 self-start">
      <div className="shrink-0 w-7 h-7 rounded-md flex items-center justify-center bg-muted text-muted-foreground text-xs font-semibold">
        AI
      </div>
      <div className="rounded-xl px-3 py-2.5 bg-muted/60 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/50 animate-pulse" />
        正在查阅书籍内容…
      </div>
    </div>
  );
}

/* ── Loading indicator ── */
function LoadingBubble() {
  return (
    <div className="flex gap-2 self-start">
      <div className="shrink-0 w-7 h-7 rounded-md flex items-center justify-center bg-muted text-muted-foreground text-xs font-semibold">
        AI
      </div>
      <div className="rounded-xl px-4 py-3 bg-muted/60 flex gap-1.5">
        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/30 animate-bounce" style={{ animationDelay: '0s' }} />
        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/30 animate-bounce" style={{ animationDelay: '0.15s' }} />
        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/30 animate-bounce" style={{ animationDelay: '0.3s' }} />
      </div>
    </div>
  );
}
