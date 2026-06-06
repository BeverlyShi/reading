import { useCallback, useEffect, useRef, useState } from 'react';
import { Send, X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ChatInputProps {
  contextText: string | null;
  onRemoveContext: () => void;
  onSend: (text: string) => void;
  placeholder?: string;
}

export function ChatInput({
  contextText,
  onRemoveContext,
  onSend,
  placeholder = '向本书提问...',
}: ChatInputProps) {
  const [value, setValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (contextText) {
      textareaRef.current?.focus();
    }
  }, [contextText]);

  const autoResize = useCallback((el: HTMLTextAreaElement) => {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, []);

  const handleSend = useCallback(() => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setValue('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [value, onSend]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }, [handleSend]);

  const canSend = value.trim().length > 0;
  const truncate = (t: string, max = 60) =>
    t.length > max ? t.slice(0, max) + '...' : t;

  return (
    <div className="px-4 py-3">
      {contextText && (
        <div
          className={cn(
            'flex items-center gap-2 rounded-lg border px-3 py-2 mb-2',
            'bg-amber-50 border-amber-200',
            'dark:bg-amber-950/30 dark:border-amber-800/50',
          )}
        >
          <svg
            width="14" height="14" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="shrink-0 text-amber-600 dark:text-amber-400"
          >
            <path d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"/>
          </svg>
          <span className="flex-1 truncate text-xs text-amber-900 dark:text-amber-200">
            {truncate(contextText)}
          </span>
          <button
            onClick={onRemoveContext}
            className={cn(
              'shrink-0 w-5 h-5 flex items-center justify-center rounded',
              'text-amber-600 dark:text-amber-400',
              'hover:bg-amber-200 dark:hover:bg-amber-800/50',
              'transition-colors',
            )}
            aria-label="移除上下文"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* 统一 composer：textarea 与发送按钮共用一个圆角容器，按钮浮于右下角内部。
          flex items-center + 容器 min-h：单行时 textarea 被垂直居中，
          多行时容器随内容长高，文本仍从顶部自然流动。 */}
      <div
        className={cn(
          'relative flex items-center min-h-[48px] rounded-2xl border bg-muted/50 border-border',
          'transition-all duration-150',
          'focus-within:border-primary/60 focus-within:bg-background',
          'focus-within:ring-4 focus-within:ring-primary/5',
        )}
      >
        <textarea
          ref={textareaRef}
          value={value}
          onChange={e => {
            setValue(e.target.value);
            autoResize(e.target);
          }}
          onKeyDown={handleKeyDown}
          rows={1}
          placeholder={placeholder}
          style={{ scrollbarWidth: 'none' }}
          className={cn(
            'flex-1 resize-none bg-transparent outline-none',
            'px-3.5 py-2 pr-12',
            'text-sm leading-relaxed text-foreground',
            'max-h-[140px]',
            'placeholder:text-muted-foreground/50',
          )}
        />
        <button
          onClick={handleSend}
          disabled={!canSend}
          className={cn(
            'absolute bottom-2 right-2 w-8 h-8 flex items-center justify-center rounded-full',
            'transition-all duration-150',
            canSend
              ? 'bg-primary text-primary-foreground shadow-sm hover:brightness-110 active:scale-90'
              : 'bg-muted-foreground/10 text-muted-foreground/40 cursor-default',
          )}
          aria-label="发送"
        >
          <Send size={15} className="-ml-px" />
        </button>
      </div>
    </div>
  );
}
