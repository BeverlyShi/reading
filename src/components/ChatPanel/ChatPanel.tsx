import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ChatInput } from './ChatInput';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  context?: string;
  timestamp: number;
}

interface ChatPanelProps {
  initialContext: string | null;
}

export function ChatPanel({ initialContext }: ChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [contextText, setContextText] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Sync external initialContext into local state
  useEffect(() => {
    if (initialContext) {
      setContextText(initialContext);
    }
  }, [initialContext]);

  // Auto-scroll to bottom when messages change
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading]);

  const addMessage = useCallback((role: 'user' | 'assistant', content: string, ctx?: string) => {
    const msg: ChatMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role,
      content,
      context: ctx,
      timestamp: Date.now(),
    };
    setMessages(prev => [...prev, msg]);
  }, []);

  const handleSend = useCallback((text: string) => {
    const ctx = contextText;
    setContextText(null);

    addMessage('user', text, ctx ?? undefined);
    setIsLoading(true);

    // TODO: replace with real AI backend call
    setTimeout(() => {
      setIsLoading(false);
      const reply = ctx
        ? '关于你引用的这段内容，让我来帮你分析一下。你想深入了解哪个方面？'
        : '收到你的问题，让我来帮你解答。';
      addMessage('assistant', reply);
    }, 1200);
  }, [contextText, addMessage]);

  const handleRemoveContext = useCallback(() => {
    setContextText(null);
  }, []);

  const hasMessages = messages.length > 0;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto min-h-0 px-4 py-3"
      >
        {!hasMessages && !isLoading ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="w-12 h-12 rounded-xl bg-foreground/[0.06] flex items-center justify-center mb-3">
              <Sparkles className="h-5 w-5 text-muted-foreground/50" />
            </div>
            <h3 className="text-sm font-medium text-foreground/80 mb-1">
              向本书提问
            </h3>
            <p className="text-xs text-muted-foreground leading-relaxed max-w-[240px]">
              可以自由输入问题，或选中书中文字后点击灵感按钮，将选中内容作为上下文进行提问。
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {messages.map(msg => (
              <MessageBubble key={msg.id} message={msg} />
            ))}
            {isLoading && <LoadingBubble />}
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
function MessageBubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === 'user';
  const truncate = (t: string, max = 50) =>
    t.length > max ? t.slice(0, max) + '...' : t;

  return (
    <div className={cn('flex gap-2 max-w-[90%]', isUser ? 'self-end flex-row-reverse' : 'self-start')}>
      <div
        className={cn(
          'shrink-0 w-7 h-7 rounded-md flex items-center justify-center text-xs font-semibold',
          isUser
            ? 'bg-primary/10 text-primary'
            : 'bg-muted text-muted-foreground',
        )}
      >
        {isUser ? '你' : 'AI'}
      </div>

      <div
        className={cn(
          'rounded-xl px-3 py-2 text-sm leading-relaxed',
          isUser
            ? 'bg-primary/10 text-foreground'
            : 'bg-muted/60 text-foreground',
        )}
      >
        {message.context && (
          <div className="mb-1 text-[11px] text-muted-foreground truncate max-w-[240px] bg-background/50 rounded-md px-2 py-0.5 border border-border/50">
            {truncate(message.context)}
          </div>
        )}
        {message.content}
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

