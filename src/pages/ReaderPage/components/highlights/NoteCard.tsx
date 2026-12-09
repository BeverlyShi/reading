/**
 * NoteCard — 写笔记的卡片：顶上一行原文（左边一道高亮色的竖线），下面直接写，右下取消 / 保存。
 *
 * 照翻译气泡的弹层：白底、细边、shadow-float、圆角 xl。输入区不带框，随内容长高。
 * 不在卡片上写快捷键提示：⌘↵ 保存、Esc 取消只放在按钮的 title 里。
 * 已有笔记时左下一个删除图标（清空笔记，高亮留着）。
 */

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { HIGHLIGHT_LINE } from '@/lib/highlightStyles';
import { cn } from '@/lib/utils';
import type { Highlight } from '@/services/wiki/highlights';

/** 输入区最高多少，再长就在框里滚 */
const MAX_INPUT_PX = 220;

export function NoteCard({ highlight, onSave, onCancel, registerFlush }: {
  highlight: Highlight;
  onSave: (note: string) => void;
  onCancel: () => void;
  /** 交出「按当前草稿保存」：点到卡片外面时外壳调它 */
  registerFlush: (flush: () => void) => void;
}) {
  const { t } = useTranslation('reader');
  const [draft, setDraft] = useState(highlight.note);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { registerFlush(() => onSave(draft)); }, [registerFlush, onSave, draft]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, []);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(MAX_INPUT_PX, input.scrollHeight)}px`;
  }, [draft]);

  return (
    <div className="flex flex-col">
      <p className={cn('mx-4 mt-3 truncate border-l-2 pl-2 text-meta text-muted-foreground', HIGHLIGHT_LINE[highlight.color])}>
        {highlight.paragraphs.join(' ')}
      </p>
      <textarea
        ref={inputRef}
        value={draft}
        rows={2}
        placeholder={t('highlight.notePlaceholder')}
        className="block w-full resize-none bg-transparent px-4 pt-2 text-ui leading-prose text-foreground outline-none placeholder:text-fg-4"
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSave(draft); }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
        }}
      />
      <div className="flex items-center gap-2 px-3 pt-1 pb-3">
        {/* 有了笔记才出现的删除钮：淡入 150ms，不突然冒出来 */}
        {highlight.note && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('highlight.deleteNote')}
            title={t('highlight.deleteNote')}
            className="motion-enter text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            onClick={() => onSave('')}
          >
            <Trash2 className="size-3" />
          </Button>
        )}
        <span className="flex-1" />
        <Button variant="ghost" size="sm" className="text-muted-foreground" title="Esc" onClick={onCancel}>
          {t('highlight.cancel')}
        </Button>
        <Button size="sm" title="⌘↵" onClick={() => onSave(draft)}>
          {t('highlight.save')}
        </Button>
      </div>
    </div>
  );
}
