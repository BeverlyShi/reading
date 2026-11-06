/**
 * FileMaterialTabs — `book:<id>` 标签里的图片和通用文件。
 *
 * 图片（format 'image'）：居中显示，点图在「适应窗口」和「实际大小」之间切，左右键看同一文件夹里的上一张、下一张。
 * 这个预览只在打开时显示，不在文件夹里生成文件。
 * 通用文件（format 'file'）：只存放不解析，显示文件信息和「用系统应用打开」。
 * 还有一条 BookOtherTopicsNote：文件也在别的主题时，标签顶上一行提示，主题名可以点。
 */

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { File, Image as ImageIcon, LoaderCircle } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { convertFileSrc } from '@/platform';
import { otherTopicDirsOfBook } from '@/services/sources/bookRefs';
import { resolveBookPath } from '@/services/sources/bookFolders';
import { fileInfo, imagePreview, openFileExternally, type FileInfo } from '@/services/sources/fileAccess';
import { TOPIC_FILE } from '@/services/wiki/wikiLayout';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { bookTabRel } from './DocCard';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function useBookFile(book: Book) {
  const root = useWikiStore(s => s.root);
  const path = resolveBookPath(book, root);
  const [info, setInfo] = useState<FileInfo | null>(null);
  useEffect(() => {
    let alive = true;
    void fileInfo(path).then(next => { if (alive) setInfo(next); });
    return () => { alive = false; };
  }, [path]);
  // 打开过就消掉左栏的未读点；这两种格式不进阅读器，没人替它记
  useEffect(() => { useBookStore.getState().markOpened(book.id); }, [book.id]);
  return { path, info };
}

function OpenExternallyButton({ path }: { path: string }) {
  const { t } = useTranslation('page');
  const open = () => {
    openFileExternally(path).catch(() => toast.error(t('fileTab.openFailed')));
  };
  return <Button variant="outline" className="h-7 rounded-md px-2.5 text-xs" onClick={open}>{t('fileTab.openExternally')}</Button>;
}

export function ImageFileTab({ book, active, onFocusIn, onStep }: {
  book: Book;
  /** 聚焦栏的当前标签就是它：只有这时左右键归它 */
  active: boolean;
  onFocusIn: () => void;
  /** 左右键：-1 上一张，1 下一张 */
  onStep?: (delta: -1 | 1) => void;
}) {
  const { t } = useTranslation('page');
  const { path, info } = useBookFile(book);
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const [actual, setActual] = useState(false);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    let alive = true;
    setSrc(undefined);
    setActual(false);
    setDimensions(null);
    void imagePreview(path).then(next => { if (alive) setSrc(next ? convertFileSrc(next) : null); });
    return () => { alive = false; };
  }, [path]);

  useEffect(() => {
    if (!active || !onStep) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      event.preventDefault();
      onStep(event.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onStep]);

  const meta = [
    dimensions && `${dimensions.width} × ${dimensions.height}`,
    info && formatBytes(info.size),
  ].filter(Boolean).join(' · ');

  return (
    <article
      aria-label={t('shell.source')}
      data-peek={bookTabRel(book.id)}
      onMouseDownCapture={onFocusIn}
      onFocusCapture={onFocusIn}
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <div className={cn('min-h-0 flex-1', actual ? 'overflow-auto' : 'flex items-center justify-center overflow-hidden p-6')}>
        {src === undefined && <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin text-muted-foreground" />}
        {src === null && (
          <div className="flex flex-col items-center gap-3 text-center">
            <ImageIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">{t('fileTab.imageUnavailable')}</p>
            <OpenExternallyButton path={path} />
          </div>
        )}
        {src && (
          <img
            src={src}
            alt={book.title}
            draggable={false}
            onClick={() => setActual(value => !value)}
            onLoad={event => setDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onError={() => setSrc(null)}
            title={actual ? t('fileTab.fit') : t('fileTab.actualSize')}
            className={cn(actual ? 'max-w-none cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in object-contain')}
          />
        )}
      </div>
      <footer className="flex h-10 shrink-0 items-center gap-3 px-4">
        <span className="min-w-0 flex-1 truncate text-xs text-fg-2" title={book.title}>{book.title}</span>
        {meta && <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{meta}</span>}
        <OpenExternallyButton path={path} />
      </footer>
    </article>
  );
}

export function PlainFileTab({ book, onFocusIn }: { book: Book; onFocusIn: () => void }) {
  const { t } = useTranslation('page');
  const { path, info } = useBookFile(book);
  const meta = [
    info && formatBytes(info.size),
    info && new Date(info.mtimeMs).toLocaleString(),
  ].filter(Boolean).join(' · ');
  return (
    <article
      aria-label={t('shell.source')}
      data-peek={bookTabRel(book.id)}
      onMouseDownCapture={onFocusIn}
      onFocusCapture={onFocusIn}
      className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-background px-6 text-center"
    >
      <File aria-hidden="true" className="size-4 text-muted-foreground" />
      <div className="flex max-w-full flex-col gap-1">
        <p className="truncate text-ui text-foreground" title={book.title}>{book.title}</p>
        {meta && <p className="text-meta text-muted-foreground tabular-nums">{meta}</p>}
      </div>
      <p className="text-xs text-muted-foreground">{t('fileTab.noPreview')}</p>
      <OpenExternallyButton path={path} />
    </article>
  );
}

/** 文件也在别的主题时，标签顶上的一行提示。别的主题都删了这个文件就不出 */
export function BookOtherTopicsNote({ bookId, topicRel, onOpenTopic }: {
  bookId: string;
  /** 所在主题工作区的主题 rel；不在主题工作区不给，也就不提示 */
  topicRel?: string;
  onOpenTopic: (rel: string) => void;
}) {
  const { t } = useTranslation('page');
  const book = useBookStore(s => s.books.find(item => item.id === bookId));
  const index = useWikiIndexStore(s => s.index);
  if (!book || !topicRel) return null;
  const dirs = otherTopicDirsOfBook(book, index, topicRel.split('/')[0]);
  if (dirs.length === 0) return null;
  return (
    <p className="flex h-7 shrink-0 items-center gap-1 overflow-hidden px-4 text-meta whitespace-nowrap text-muted-foreground">
      <span>{t('fileTab.alsoInPrefix')}</span>
      {dirs.map((dir, i) => (
        <span key={dir} className="flex min-w-0 items-center">
          {i > 0 && <span>{t('fileTab.alsoInSep')}</span>}
          <button type="button" onClick={() => onOpenTopic(`${dir}/${TOPIC_FILE}`)} className="truncate text-link hover:underline">{dir}</button>
        </span>
      ))}
      <span>{t('fileTab.alsoInSuffix')}</span>
    </p>
  );
}
