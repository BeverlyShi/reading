/**
 * SourceSentenceDialog.tsx
 * 多原句导航弹框：点击脑图节点后，当节点有多条 source_sentences 时显示
 *
 * UI 布局：
 * ┌─────────────────────────────────┐
 * │  论据原文  1 / 3          [✕]   │
 * │                                  │
 * │  "认知偏差并非偶发现象，……"       │
 * │                                  │
 * │  ← 上一条              下一条 → │
 * └─────────────────────────────────┘
 */

import { useEffect, useRef } from 'react';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Sentence } from '@/types/mindmap';

interface SourceSentenceDialogProps {
  sentences: Sentence[];
  currentIndex: number;
  onNavigate: (index: number) => void;
  onClose: () => void;
  /** 弹框定位（相对于阅读器容器）*/
  position?: { top: number; left: number };
}

export function SourceSentenceDialog({
  sentences,
  currentIndex,
  onNavigate,
  onClose,
  position,
}: SourceSentenceDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const total = sentences.length;
  const current = sentences[currentIndex];

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  // ESC 关闭
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && currentIndex > 0) onNavigate(currentIndex - 1);
      if (e.key === 'ArrowRight' && currentIndex < total - 1) onNavigate(currentIndex + 1);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, onNavigate, currentIndex, total]);

  if (!current) return null;

  return (
    <div
      ref={dialogRef}
      className={cn(
        'fixed z-50 w-80 rounded-lg border border-border bg-popover shadow-lg',
        'text-popover-foreground select-none',
      )}
      style={
        position
          ? { top: position.top, left: position.left }
          : { bottom: '5rem', right: '1.5rem' }
      }
    >
      {/* 标题栏 */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <span className="text-xs font-medium text-muted-foreground">
          论据原文&nbsp;&nbsp;
          <span className="text-foreground font-semibold">
            {currentIndex + 1} / {total}
          </span>
        </span>
        <button
          onClick={onClose}
          className="rounded p-0.5 hover:bg-accent transition-colors"
          aria-label="关闭"
        >
          <X className="h-3.5 w-3.5 text-muted-foreground" />
        </button>
      </div>

      {/* 句子内容 */}
      <div className="px-3 py-3">
        <p className="text-sm leading-relaxed text-foreground line-clamp-4">
          "{current.text}"
        </p>
      </div>

      {/* 导航按钮 */}
      <div className="flex items-center justify-between px-3 py-2 border-t border-border">
        <button
          onClick={() => currentIndex > 0 && onNavigate(currentIndex - 1)}
          disabled={currentIndex <= 0}
          className={cn(
            'flex items-center gap-1 text-xs px-2 py-1 rounded transition-colors',
            currentIndex > 0
              ? 'hover:bg-accent text-foreground'
              : 'text-muted-foreground/40 cursor-not-allowed',
          )}
        >
          <ChevronLeft className="h-3 w-3" />
          上一条
        </button>

        {/* 圆点指示器 */}
        {total <= 5 && (
          <div className="flex gap-1">
            {sentences.map((_, i) => (
              <button
                key={i}
                onClick={() => onNavigate(i)}
                className={cn(
                  'h-1.5 w-1.5 rounded-full transition-colors',
                  i === currentIndex ? 'bg-primary' : 'bg-muted-foreground/30',
                )}
              />
            ))}
          </div>
        )}

        <button
          onClick={() => currentIndex < total - 1 && onNavigate(currentIndex + 1)}
          disabled={currentIndex >= total - 1}
          className={cn(
            'flex items-center gap-1 text-xs px-2 py-1 rounded transition-colors',
            currentIndex < total - 1
              ? 'hover:bg-accent text-foreground'
              : 'text-muted-foreground/40 cursor-not-allowed',
          )}
        >
          下一条
          <ChevronRight className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}
