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
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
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

      <div className="flex gap-2 items-end">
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
            'flex-1 resize-none rounded-lg border px-3 py-2',
            'text-sm leading-relaxed outline-none',
            'min-h-[34px] max-h-[120px]',
            'bg-muted/60 border-border text-foreground',
            'placeholder:text-muted-foreground/50',
            'focus:border-primary focus:bg-background',
            'transition-all duration-150',
          )}
        />
        <button
          onClick={handleSend}
          disabled={!canSend}
          className={cn(
            'shrink-0 w-8 h-8 flex items-center justify-center rounded-lg',
            'transition-all duration-150',
            canSend
              ? 'bg-primary text-primary-foreground hover:brightness-110'
              : 'bg-muted text-muted-foreground/40 cursor-default',
          )}
          aria-label="发送"
        >
          <Send size={15} />
        </button>
      </div>
      <p className="text-[10px] text-muted-foreground/40 text-center mt-1.5">
        Enter 发送 · Shift+Enter 换行
      </p>
    </div>
  );
}
