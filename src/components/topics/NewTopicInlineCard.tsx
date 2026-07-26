/**
 * 方案A · 新建主题行内出生卡（BEV-159）。从 TopicsView.tsx 拆出。
 * 高度 0 生长进场，Enter 创建 / Esc 取消 / 空内容失焦自动消失。
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { createTopic } from '@/services/bookService';
import { cn } from '@/lib/utils';
import type { Topic } from '@/types/book';
import { EASE_OUT, prefersReducedMotion } from './motion';
import { SourceChip } from './SourceChip';

export function NewTopicInlineCard({
  topics, onCancel, onCreated,
}: {
  topics: Topic[];
  onCancel: () => void;
  onCreated: (topic: Topic) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || prefersReducedMotion()) return;
    const h = el.offsetHeight;
    el.style.overflow = 'hidden';
    const anim = el.animate(
      [{ height: '0px', opacity: 0 }, { height: `${h}px`, opacity: 1 }],
      { duration: 260, easing: EASE_OUT },
    );
    anim.onfinish = () => { el.style.overflow = ''; };
    return () => anim.cancel();
  }, []);

  const trimmed = name.trim();
  const dup = !!trimmed && topics.some(t => t.name.toLowerCase() === trimmed.toLowerCase());

  const submit = async () => {
    if (!trimmed) { onCancel(); return; }
    if (dup || busy) return;
    setBusy(true);
    try {
      const topic = await createTopic(trimmed);
      onCreated(topic);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建主题失败，请重试');
      setBusy(false);
    }
  };

  return (
    <div ref={cardRef} className="rounded-2xl border border-primary ring-[3px] ring-primary/10 bg-card p-4">
      <div className="flex items-center gap-2.5">
        <span className="w-2 h-2 rounded-full bg-primary/30 shrink-0" />
        <input
          autoFocus
          value={name}
          onChange={e => setName(e.target.value)}
          maxLength={20}
          placeholder="输入主题名，如：注意力与睡眠"
          className="flex-1 min-w-0 text-sm font-semibold tracking-[-0.01em] bg-transparent outline-none placeholder:text-muted-foreground/50 placeholder:font-medium"
          onKeyDown={e => {
            if (e.key === 'Enter') void submit();
            if (e.key === 'Escape') onCancel();
          }}
          onBlur={() => setTimeout(() => { if (!name.trim()) onCancel(); }, 120)}
        />
        <SourceChip source="user" />
      </div>
      <p className={cn(
        'text-[11px] mt-2 pl-5',
        dup ? 'text-destructive font-medium' : 'text-muted-foreground/70',
      )}>
        {dup
          ? `已有同名主题「${trimmed}」，换个名字吧`
          : 'Enter 创建 · Esc 取消，新建主题由你手动管理，AI 不会解散或改名'}
      </p>
    </div>
  );
}
