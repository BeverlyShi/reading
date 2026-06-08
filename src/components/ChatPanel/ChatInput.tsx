import { useCallback, useEffect, useRef, useState } from 'react';
import { CornerDownRight, Send, X, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ChatInputProps {
  contextText: string | null;
  onRemoveContext: () => void;
  onSend: (text: string) => void;
  placeholder?: string;
  /** S5 BEV-132：从画布节点「深入追问」带入的锚点（label 用于 chip 展示）；非空时输入框聚焦 */
  anchor?: { label: string } | null;
  /** 取消锚点（点 chip 上的 ✕） */
  onRemoveAnchor?: () => void;
  /** BEV-134：修正态——此时输入框文字用于「重出草图」而非提问（驱动聚焦；占位提示另由 correctionReady 控制） */
  correctionMode?: boolean;
  /** BEV-144：草图（预览）是否已生成完毕——仅生成完成后才把占位提示切到「修正这张草图」；生成中保持普通提问占位 */
  correctionReady?: boolean;
  /** 一次性引导提示：仅在首张草图刚出来时显示，之后靠占位提示，不再常驻 */
  correctionHint?: boolean;
  /** 禁用输入（如草图重出 / 落库进行中——单轮护栏） */
  disabled?: boolean;
}

export function ChatInput({
  contextText,
  onRemoveContext,
  onSend,
  placeholder = '向本书提问...',
  anchor = null,
  onRemoveAnchor,
  correctionMode = false,
  correctionReady = false,
  correctionHint = false,
  disabled = false,
}: ChatInputProps) {
  const [value, setValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (contextText) {
      textareaRef.current?.focus();
    }
  }, [contextText]);

  // 锚点 / 修正态设入时聚焦输入框，引导用户直接打字
  useEffect(() => {
    if (anchor || correctionMode) textareaRef.current?.focus();
  }, [anchor, correctionMode]);

  // BEV-134：一次性引导提示——首次出现后 3 秒自动隐去（之后只靠占位提示）
  const [hintVisible, setHintVisible] = useState(false);
  useEffect(() => {
    if (!correctionHint) { setHintVisible(false); return; }
    setHintVisible(true);
    const t = setTimeout(() => setHintVisible(false), 3000);
    return () => clearTimeout(t);
  }, [correctionHint]);

  const autoResize = useCallback((el: HTMLTextAreaElement) => {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, []);

  const handleSend = useCallback(() => {
    if (disabled) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setValue('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [value, onSend, disabled]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }, [handleSend]);

  const canSend = value.trim().length > 0 && !disabled;
  const truncate = (t: string, max = 60) =>
    t.length > max ? t.slice(0, max) + '...' : t;

  // BEV-144：占位提示只在草图生成完毕、且输入可交互时才切到「修正这张草图」——
  // 点「提炼到画布」到草图出来之前（生成中，disabled）保持普通提问占位，不提前冒出修正提示。
  const effectivePlaceholder = correctionReady && !disabled
    ? '说一句修正这张草图，例如「神经炎症和海马体是并列的，别串成链」'
    : placeholder;

  return (
    <div className="px-4 py-3">
      {/* BEV-134：一次性引导提示——首张草图出来时出现，3 秒后自动隐去，之后靠占位提示 */}
      {hintVisible && (
        <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 mb-2 transition-opacity duration-300">
          <Sparkles size={14} className="shrink-0 text-primary" />
          <span className="flex-1 truncate text-xs text-foreground/80">
            说一句就能重出整张图
          </span>
        </div>
      )}
      {/* S5 BEV-132：追问锚点 chip——表示「这次提问将从画布节点 X 发起」 */}
      {anchor && (
        <div className="flex items-center gap-2 rounded-lg border border-anchor/30 bg-anchor/10 px-3 py-2 mb-2">
          <CornerDownRight size={14} className="shrink-0 text-anchor" />
          <span className="flex-1 truncate text-xs text-anchor">
            追问节点：{truncate(anchor.label)}
          </span>
          <button
            onClick={onRemoveAnchor}
            className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-anchor hover:bg-anchor/20 transition-colors"
            aria-label="取消追问锚点"
          >
            <X size={12} />
          </button>
        </div>
      )}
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
          disabled={disabled}
          rows={1}
          placeholder={effectivePlaceholder}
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
