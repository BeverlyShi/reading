/**
 * HighlightMenu — 点已有高亮出的浮条：五个色块（当前色里一个勾）· 笔记 · 复制 · 删除
 *
 * 照设计规范的浮条：白底、细边、shadow-float、圆角 xl，按钮 24 高、12 字、12 图标。
 * 色块就是正文上的那种淡底，选中只靠里面的勾，不加圈。
 */

import { useTranslation } from 'react-i18next';
import { Check, Copy, MessageSquareText, Trash2 } from '@/components/ui/icons';
import { HIGHLIGHT_TINT } from '@/lib/highlightStyles';
import { cn } from '@/lib/utils';
import { HIGHLIGHT_COLORS, type Highlight, type HighlightColor } from '@/services/wiki/highlights';

const ACTION = 'inline-flex h-6 items-center gap-1 rounded-sm px-2 text-xs text-fg-2 transition-colors duration-150 hover:bg-muted hover:text-foreground';

export function HighlightMenu({ highlight, onColor, onNote, onCopy, onDelete }: {
  highlight: Highlight;
  onColor: (color: HighlightColor) => void;
  onNote: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('reader');
  return (
    <div role="toolbar" aria-label={t('highlight.menu')} className="flex items-center gap-0.5 p-1">
      {HIGHLIGHT_COLORS.map(color => (
        <button
          key={color}
          type="button"
          aria-label={t(`highlight.colors.${color}`)}
          aria-pressed={highlight.color === color}
          title={t(`highlight.colors.${color}`)}
          className="flex size-6 items-center justify-center rounded-sm transition-colors duration-150 hover:bg-muted"
          onClick={() => onColor(color)}
        >
          <span className={cn('flex size-4 items-center justify-center rounded-full ring-1 ring-foreground/10 ring-inset text-foreground', HIGHLIGHT_TINT[color])}>
            {highlight.color === color && <Check className="size-2.5" />}
          </span>
        </button>
      ))}
      <span className="mx-1 h-4 w-px bg-border" />
      <button type="button" className={ACTION} onClick={onNote}>
        <MessageSquareText className="size-3" />{highlight.note ? t('highlight.editNote') : t('highlight.note')}
      </button>
      <button type="button" className={ACTION} onClick={onCopy}>
        <Copy className="size-3" />{t('actionBar.copy')}
      </button>
      <button type="button" className={cn(ACTION, 'hover:bg-destructive/10 hover:text-destructive')} onClick={onDelete}>
        <Trash2 className="size-3" />{t('highlight.delete')}
      </button>
    </div>
  );
}
