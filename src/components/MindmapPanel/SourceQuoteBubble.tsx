/**
 * SourceQuoteBubble.tsx
 * 原文引用内联气泡：锚定在高亮文字上方/下方，替代居中浮层弹窗。
 *
 * UI 布局：
 * ┌──────────────────────────────────┐
 * │  论据原文  1 / 2           [✕]   │
 * │                                   │
 * │  "Well-meaning coworkers…"        │  ← 最大 160px，overflow-y: auto
 * │                                   │
 * │  ← 上一条      ●○      下一条 → │
 * └──────────────────────────────────┘
 *
 * 定位方式：absolute（挂载在 readerAreaRef 容器内），与 TranslationBubble 一致。
 */

import { useEffect, useRef } from 'react';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { calcPosition } from '@/lib/bubblePosition';
import type { Sentence } from '@/types/mindmap';

// ── 气泡尺寸常量 ──────────────────────────────────────────────────────────────
const BUBBLE_W       = 320;   // 固定宽度 px
const MAX_H          = 160;   // 内容区最大高度 px（内容滚动区上限）
const FIXED_H        = 100;   // 标题栏 + 导航栏的固定高度合计（约 36 + 36 + 内边距）
const MIN_CONTENT_H  = 80;    // 内容区最小可读高度 px（约 4 行文字）
const FORM_CAP       = MAX_H + FIXED_H;          // 传入 calcPosition 的整体高度上限（260px）
const MIN_SHOW_ABOVE = FIXED_H + MIN_CONTENT_H;  // 上方空间低于此值（180px）时降级到下方

interface SourceQuoteBubbleProps {
  sentences: Sentence[];
  currentIndex: number;
  /** 高亮文字的容器坐标（由 getHighlightRect 提供）；null 时降级到右下角固定位置 */
  position: { x: number; y: number; yBottom: number } | null;
  containerWidth: number;
  containerHeight: number;
  onNavigate: (index: number) => void;
  onClose: () => void;
}

export function SourceQuoteBubble({
  sentences,
  currentIndex,
  position,
  containerWidth,
  containerHeight,
  onNavigate,
  onClose,
}: SourceQuoteBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const total   = sentences.length;
  const current = sentences[currentIndex];

  // 点击气泡外部关闭
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Element | null;
      // 忽略气泡内部的点击
      if (bubbleRef.current?.contains(target)) return;
      // 忽略脑图面板内部的点击：脑图节点点击会通过 jumpToSource 自行管理气泡状态，
      // 若在此处抢先调用 onClose，会与 jumpToSource 的异步流程产生竞态导致气泡无法打开
      if (target?.closest('[data-no-close-bubble]')) return;
      onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  // ESC / 方向键支持
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && currentIndex > 0) onNavigate(currentIndex - 1);
      if (e.key === 'ArrowRight' && currentIndex < total - 1) onNavigate(currentIndex + 1);
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose, onNavigate, currentIndex, total]);

  if (!current) return null;

  // ── 定位计算 ────────────────────────────────────────────────────────────────
  // position 为 null 时（坐标读取失败）：降级到右下角固定偏移
  let style: React.CSSProperties;
  if (!position) {
    style = { position: 'absolute', bottom: '5rem', right: '1.5rem', width: BUBBLE_W };
  } else {
    const { clampedX, topPx, transform, maxHeight } = calcPosition(
      position.x,
      position.y,
      position.yBottom,
      BUBBLE_W,
      FORM_CAP,        // 整体高度上限（内容区 + 固定 UI），让 calcPosition 正确约束总高度
      containerWidth,
      containerHeight,
      MIN_SHOW_ABOVE,  // 180px：上方空间不足以显示固定 UI + 最小可读内容时，降级到下方
    );
    style = {
      width: BUBBLE_W,
      left: clampedX,
      top: topPx,
      transform,
      // maxHeight 已由 calcPosition 按可用空间约束，直接使用，不额外 +100
      // （旧写法 maxHeight + 100 会使气泡超出可用空间，导致上方显示时被容器裁切）
      maxHeight,
    };
  }

  return (
    <div
      ref={bubbleRef}
      className={cn(
        'absolute z-30 pointer-events-auto flex flex-col',
        'rounded-xl border border-border/40 bg-background/95 backdrop-blur-xl shadow-xl',
        'animate-in fade-in zoom-in-95 duration-150 select-none',
      )}
      style={style}
      onWheel={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
    >
      {/* ── 标题栏 ── */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border shrink-0">
        <span className="text-xs text-muted-foreground">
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

      {/* ── 引用内容（内部滚动） ── */}
      <div
        className="flex-1 overflow-y-auto px-3 py-3 min-h-0"
        style={{ maxHeight: MAX_H }}
        onWheel={e => e.stopPropagation()}
      >
        <p className="text-sm leading-relaxed text-foreground">
          "{current.text}"
        </p>
      </div>

      {/* ── 导航栏 ── */}
      <div className="flex items-center justify-between px-3 py-2 border-t border-border shrink-0">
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

        {/* 圆点指示器（≤5 条时显示） */}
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
