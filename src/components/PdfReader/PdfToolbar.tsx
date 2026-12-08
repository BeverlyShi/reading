/**
 * PdfToolbar — PDF 顶上一行：缩略图开关、页码跳转、缩放、适应宽度 / 整页、文档内查找。
 */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Maximize2, MessageSquare, Minus, MoveHorizontal, PanelLeft, Plus, Search, X } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { PdfZoom } from './pdfZoom';

const ICON_BTN = 'size-7 text-muted-foreground hover:text-foreground';

export interface PdfFindState {
  query: string;
  /** 有命中的页（页码升序）；null = 还在找 */
  pages: number[] | null;
  /** 当前停在 pages 的第几个 */
  at: number;
}

export function PdfToolbar({
  notes, numPages, currentPage, scale, zoom, thumbs, find, findFocusSeq,
  onToggleThumbs, onJump, onZoomStep, onSetZoom, onFind, onFindStep, onCloseFind,
}: {
  /** 「笔记 N」：这本书还没有高亮就不出 */
  notes?: { open: boolean; count: number; onToggle: () => void };
  numPages: number;
  currentPage: number;
  scale: number;
  zoom: PdfZoom;
  thumbs: boolean;
  /** null = 查找框没开 */
  find: PdfFindState | null;
  /** 每次 ⌘F 加一：查找框已经开着也要把光标放回去 */
  findFocusSeq: number;
  onToggleThumbs: () => void;
  onJump: (page: number) => void;
  onZoomStep: (direction: 1 | -1) => void;
  onSetZoom: (zoom: PdfZoom) => void;
  onFind: (query: string) => void;
  onFindStep: (direction: 1 | -1) => void;
  onCloseFind: () => void;
}) {
  const { t } = useTranslation('reader');
  const [pageText, setPageText] = useState<string | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const findOpen = !!find;

  useEffect(() => {
    if (findOpen) { findRef.current?.focus(); findRef.current?.select(); }
  }, [findOpen, findFocusSeq]);

  const commitPage = () => {
    if (pageText === null) return;
    const page = Number.parseInt(pageText, 10);
    if (Number.isFinite(page)) onJump(Math.min(numPages, Math.max(1, page)));
    setPageText(null);
  };
  const onPageKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') { setPageText(null); event.currentTarget.blur(); }
  };
  const onFindKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') { event.preventDefault(); onFindStep(event.shiftKey ? -1 : 1); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCloseFind(); }
  };

  const findStatus = !find?.query.trim()
    ? ''
    : find.pages === null
      ? t('pdf.finding')
      : find.pages.length === 0
        ? t('pdf.noMatches')
        : t('pdf.matchPage', { page: find.pages[find.at] });

  return (
    <div role="toolbar" aria-label={t('docHead.toolbar')} className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border bg-background px-2">
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('pdf.thumbnails')}
        title={t('pdf.thumbnails')}
        aria-pressed={thumbs}
        className={cn(ICON_BTN, thumbs && 'bg-muted text-foreground')}
        onClick={onToggleThumbs}
      >
        <PanelLeft className="size-3" />
      </Button>
      <label className="ml-1 flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
        <span className="sr-only">{t('pdf.pageInput')}</span>
        <input
          inputMode="numeric"
          value={pageText ?? String(currentPage)}
          onChange={event => setPageText(event.target.value.replace(/\D/g, ''))}
          onFocus={event => event.currentTarget.select()}
          onBlur={commitPage}
          onKeyDown={onPageKey}
          className="h-6 w-10 rounded-sm bg-muted px-1 text-center text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
        />
        <span>/ {numPages}</span>
      </label>
      <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-border" />
      <Button variant="ghost" size="icon" aria-label={t('pdf.zoomOut')} title={t('pdf.zoomOut')} className={ICON_BTN} onClick={() => onZoomStep(-1)}>
        <Minus className="size-3" />
      </Button>
      <span className="w-10 text-center text-xs text-muted-foreground tabular-nums">{Math.round(scale * 100)}%</span>
      <Button variant="ghost" size="icon" aria-label={t('pdf.zoomIn')} title={t('pdf.zoomIn')} className={ICON_BTN} onClick={() => onZoomStep(1)}>
        <Plus className="size-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('pdf.fitWidth')}
        title={t('pdf.fitWidth')}
        aria-pressed={zoom === 'width'}
        className={cn(ICON_BTN, zoom === 'width' && 'bg-muted text-foreground')}
        onClick={() => onSetZoom('width')}
      >
        <MoveHorizontal className="size-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('pdf.fitPage')}
        title={t('pdf.fitPage')}
        aria-pressed={zoom === 'page'}
        className={cn(ICON_BTN, zoom === 'page' && 'bg-muted text-foreground')}
        onClick={() => onSetZoom('page')}
      >
        <Maximize2 className="size-3" />
      </Button>

      <div className="ml-auto flex items-center gap-0.5">
        {notes && notes.count > 0 && (
          <Button
            variant="ghost"
            aria-label={t('highlight.panelTitle')}
            title={t('highlight.panelTitle')}
            aria-pressed={notes.open}
            data-notes-trigger
            className={cn('h-7 gap-1 px-1.5 text-xs tabular-nums text-muted-foreground', notes.open && 'bg-muted text-foreground')}
            onClick={notes.onToggle}
          >
            <MessageSquare className="size-3" />
            {notes.count}
          </Button>
        )}
        {find ? (
          <>
            <span className="max-w-32 truncate pr-1 text-meta text-muted-foreground">{findStatus}</span>
            <input
              ref={findRef}
              type="search"
              value={find.query}
              aria-label={t('pdf.find')}
              placeholder={t('pdf.find')}
              onChange={event => onFind(event.target.value)}
              onKeyDown={onFindKey}
              className="h-6 w-40 rounded-sm bg-muted px-2 text-xs text-foreground outline-none placeholder:text-fg-4 focus:ring-2 focus:ring-ring"
            />
            <Button variant="ghost" size="icon" aria-label={t('pdf.findPrev')} title={t('pdf.findPrev')} className={ICON_BTN} onClick={() => onFindStep(-1)}>
              <ChevronUp className="size-3" />
            </Button>
            <Button variant="ghost" size="icon" aria-label={t('pdf.findNext')} title={t('pdf.findNext')} className={ICON_BTN} onClick={() => onFindStep(1)}>
              <ChevronDown className="size-3" />
            </Button>
            <Button variant="ghost" size="icon" aria-label={t('pdf.findClose')} title={t('pdf.findClose')} className={ICON_BTN} onClick={onCloseFind}>
              <X className="size-3" />
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="icon" aria-label={t('pdf.find')} title={t('pdf.find')} className={ICON_BTN} onClick={() => onFind('')}>
            <Search className="size-3" />
          </Button>
        )}
      </div>
    </div>
  );
}
