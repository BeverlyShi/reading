/**
 * 方案A · 主题改名行内编辑器（BEV-159）。从 TopicsView.tsx 拆出。
 * 下划线从左展开 + 重名校验 + 副作用前置告知（"保存后转为手动管理"）。
 */
import { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Topic } from '@/types/book';

export function TopicRenameEditor({
  topic, topics, onCancel, onSave,
}: {
  topic: Topic;
  topics: Topic[];
  onCancel: () => void;
  onSave: (name: string) => void;
}) {
  const [value, setValue] = useState(topic.name);
  const [lineOn, setLineOn] = useState(false);

  useEffect(() => {
    const id = requestAnimationFrame(() => setLineOn(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const trimmed = value.trim();
  const dup = !!trimmed && topics.some(o => o.id !== topic.id && o.name.toLowerCase() === trimmed.toLowerCase());
  const noop = !trimmed || trimmed === topic.name;

  const commit = () => {
    if (noop) { onCancel(); return; }
    if (dup) return;
    onSave(trimmed);
  };

  return (
    <div className="flex-1 min-w-0 max-w-[340px] animate-in fade-in-0 slide-in-from-bottom-1 duration-150">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <input
            autoFocus
            value={value}
            onChange={e => setValue(e.target.value)}
            maxLength={20}
            className="w-full text-sm font-semibold tracking-[-0.01em] bg-transparent outline-none pb-1"
            onKeyDown={e => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') onCancel();
            }}
            onBlur={() => setTimeout(() => { if (noop || dup) onCancel(); else commit(); }, 120)}
          />
          <div className={cn(
            'h-[1.5px] bg-primary origin-left transition-transform duration-300 ease-out',
            lineOn ? 'scale-x-100' : 'scale-x-0',
          )} />
        </div>
        <button
          title="保存（Enter）"
          disabled={dup}
          onMouseDown={e => { e.preventDefault(); commit(); }}
          className="w-6 h-6 flex items-center justify-center rounded-md bg-primary text-primary-foreground disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
        >
          <Check className="h-3.5 w-3.5" />
        </button>
        <button
          title="取消（Esc）"
          onMouseDown={e => { e.preventDefault(); onCancel(); }}
          className="w-6 h-6 flex items-center justify-center rounded-md bg-muted text-muted-foreground shrink-0"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {/* 副作用前置告知（方案A）：状态变化要在动作发生前看见，而不是事后 toast 惊讶 */}
      <p className={cn(
        'text-[11px] mt-1',
        dup ? 'text-destructive font-medium' : 'text-muted-foreground/70',
      )}>
        {dup
          ? `已有同名主题「${trimmed}」`
          : topic.source === 'ai'
            ? '保存后此主题转为手动管理，AI 不再自动调整它'
            : '此主题已是手动管理'}
      </p>
    </div>
  );
}
