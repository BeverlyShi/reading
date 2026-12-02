/**
 * ReaderDocHead — 阅读器的头部件。
 *
 * 原文页（文章 / PDF / EPUB / 音视频 / 照片集，主题标签与未归类的阅读壳都算）正文上方不再有文档头横条：
 * 所在主题标签条上看得出来，⤢ 专注没必要。文章与 EPUB 只剩右上角浮着的目录 / 阅读设置（ReaderCornerTools）。
 *
 * 外壳（DocHeadBar）与右侧图标（DocHeadSettingsButton / DocHeadFocusButton）仍给订阅正文（FeedItemReaderPane）用：
 * 左边「源名 · 时间 · 时长 + 收录」。
 */

import type { ReactNode } from 'react';
import { List, Maximize2, MessageSquareText, SlidersHorizontal } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

const TOOL_TEXT = 'text-muted-foreground hover:text-foreground';
/** 右侧纯图标按钮 */
const ICON_BTN = `size-7 ${TOOL_TEXT}`;

/** 文档头外壳：一行、钉在阅读区顶上；左边元信息与归属动作，右边纯图标工具条 */
export function DocHeadBar({ left, tools, className }: { left: ReactNode; tools: ReactNode; className?: string }) {
  const { t } = useTranslation('reader');
  return (
    <header
      data-reader-doc-head=""
      className={cn('flex min-h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-6 py-1.5', className)}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{left}</div>
      <div role="toolbar" aria-label={t('docHead.toolbar')} className="flex shrink-0 items-center gap-0.5">{tools}</div>
    </header>
  );
}

/** 右侧纯图标：阅读设置 */
export function DocHeadSettingsButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('reader');
  return (
    <Button variant="ghost" size="icon" aria-label={t('docHead.settings')} title={t('docHead.settings')} className={ICON_BTN} onClick={onClick}>
      <SlidersHorizontal className="size-3" />
    </Button>
  );
}

/** 右侧纯图标：专注（整屏阅读），专注态里是按下态 */
export function DocHeadFocusButton({ focused, onToggle }: { focused?: boolean; onToggle: () => void }) {
  const { t } = useTranslation('reader');
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={focused ? t('docHead.exitFocus') : t('docHead.focus')}
      title={focused ? t('docHead.exitFocusWithKey') : t('docHead.focus')}
      aria-pressed={!!focused}
      className={cn(ICON_BTN, focused && 'bg-muted text-foreground')}
      onClick={onToggle}
    >
      <Maximize2 className="size-3" />
    </Button>
  );
}

/** 右侧纯图标按钮的样式（别处加图标时对齐用） */
export const DOC_HEAD_ICON_BTN = ICON_BTN;

/** 文章 / EPUB 正文右上角浮着的图标：笔记、目录（只有 EPUB 给）、阅读设置。不成一条横条，放在阅读区（relative）里 */
export function ReaderCornerTools({ notes, toc, onOpenSettings, extra }: {
  /** 排在最前面的额外控件（外刊一期的「收录 ⌄」，见 ReaderEmbedded.cornerTools） */
  extra?: ReactNode;
  /** 笔记浮层开关：这本书还没有高亮就不出 */
  notes?: { open: boolean; count: number; onToggle: () => void };
  /** 目录开关：只有 EPUB 给 */
  toc?: { open: boolean; onToggle: () => void };
  /** 打开阅读设置：没有设置面板的格式（PDF / 纯文本）不给 */
  onOpenSettings?: () => void;
}) {
  const { t } = useTranslation('reader');
  const showNotes = !!notes && notes.count > 0;
  if (!showNotes && !toc && !onOpenSettings && !extra) return null;
  return (
    <div
      role="toolbar"
      aria-label={t('docHead.toolbar')}
      data-reader-corner-tools=""
      className="absolute top-2 right-5 z-10 flex items-center gap-0.5 rounded-md bg-background/90"
    >
      {extra && <div className="mr-1.5 flex items-center">{extra}</div>}
      {showNotes && (
        <Button
          variant="ghost"
          aria-label={t('highlight.panelTitle')}
          title={t('highlight.panelTitle')}
          aria-pressed={notes.open}
          data-notes-trigger
          className={cn('h-7 gap-1 px-1.5 text-xs tabular-nums', TOOL_TEXT, notes.open && 'bg-muted text-foreground')}
          onClick={notes.onToggle}
        >
          <MessageSquareText className="size-3" />
          {notes.count}
        </Button>
      )}
      {toc && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('toc.title')}
          title={t('toc.title')}
          aria-pressed={toc.open}
          data-toc-trigger
          className={cn(ICON_BTN, toc.open && 'bg-muted text-foreground')}
          onClick={toc.onToggle}
        >
          <List className="size-3" />
        </Button>
      )}
      {onOpenSettings && <DocHeadSettingsButton onClick={onOpenSettings} />}
    </div>
  );
}
