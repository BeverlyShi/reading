/**
 * PhotoLightbox — 照片集的大图层：整屏纯黑底、居中看正片，左右翻、Esc 或点照片外的空白处关。
 *
 * 挂到 body 上（盖住侧栏与标签条）。打开时拿走焦点、锁住背后滚动；键盘 ← → Esc 在这里用掉并截断传播，
 * Esc 只关大图，不连带关标签或退出专注态。关掉后焦点还给打开前的元素。
 */

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, X } from '@/components/ui/icons';
import { photoUrl, type Photo } from '@/services/photoService';

const ARROW = 'absolute top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white/75 hover:bg-white/15 hover:text-white disabled:pointer-events-none disabled:opacity-25';

export function PhotoLightbox({ photos, index, onIndexChange, onClose }: {
  photos: Photo[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('photos');
  const rootRef = useRef<HTMLDivElement>(null);
  // 按下时是否落在空白处：从照片上拖出去松手不算点空白
  const downOnBackdropRef = useRef(false);
  const photo = photos[index];
  const hasPrev = index > 0;
  const hasNext = index < photos.length - 1;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, []);

  if (!photo) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowLeft') { if (hasPrev) onIndexChange(index - 1); }
    else if (e.key === 'ArrowRight') { if (hasNext) onIndexChange(index + 1); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // 照片、按钮之外都算空白（包括底下的「5 / 5 文件名」）
  const isBackdrop = (target: EventTarget) =>
    target instanceof Element && !target.closest('img, button');
  const onPointerDown = (e: React.PointerEvent) => { downOnBackdropRef.current = isBackdrop(e.target); };
  const onClick = (e: React.MouseEvent) => {
    if (downOnBackdropRef.current && isBackdrop(e.target)) onClose();
    downOnBackdropRef.current = false;
  };

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('lightbox.label')}
      tabIndex={-1}
      data-photo-lightbox=""
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onClick={onClick}
      // design-token-exception: 看图的纯黑底
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center overscroll-contain bg-[#0b0b0b] px-18 pt-14 pb-3 outline-none"
    >
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        <img src={photoUrl(photo.filePath)} alt={photo.fileName} className="max-h-full max-w-full object-contain" />
      </div>
      <div className="mt-3 flex max-w-full items-center gap-2 text-meta text-white/60 tabular-nums">
        <span>{t('lightbox.position', { index: index + 1, total: photos.length })}</span>
        <span className="min-w-0 truncate">{photo.fileName}</span>
      </div>
      <button type="button" aria-label={t('lightbox.prev')} disabled={!hasPrev} onClick={() => onIndexChange(index - 1)} className={`${ARROW} left-4`}>
        <ChevronLeft className="size-3.5" />
      </button>
      <button type="button" aria-label={t('lightbox.next')} disabled={!hasNext} onClick={() => onIndexChange(index + 1)} className={`${ARROW} right-4`}>
        <ChevronRight className="size-3.5" />
      </button>
      <button
        type="button"
        aria-label={t('lightbox.close')}
        onClick={onClose}
        className="absolute top-3.5 right-4 grid size-7 place-items-center rounded-md text-white/75 hover:bg-white/10 hover:text-white"
      >
        <X className="size-3.5" />
      </button>
    </div>,
    document.body,
  );
}
