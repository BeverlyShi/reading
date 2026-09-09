/** Rare UI Folder geometry, adapted to CSS motion. See RARE-UI-LICENSE.txt. */
import { useId, useState } from 'react';
import type { Book } from '@/types/book';
import './folder-visual.css';

const FLAP_PATH = 'M0 25C0 11.1929 11.1929 0 25 0H136.084C143.044 0 149.689 2.90139 154.42 8.00608L178.08 33.5343C182.811 38.639 189.456 41.5404 196.416 41.5404H296C309.807 41.5404 321 52.7333 321 66.5404V216C321 229.807 309.807 241 296 241H25C11.1929 241 0 229.807 0 216V25Z';

export function FolderVisual({ book, unread = false }: { book: Book; /** 未读红点：钉在翻盖左上角的标签舌上 */ unread?: boolean }) {
  const clipId = `folder-${useId().replace(/:/g, '')}`;
  const [failedCover, setFailedCover] = useState<string | null>(null);
  return (
    <span className="library-folder" aria-hidden="true">
      <span className="library-folder__frame">
        <span className="library-folder__back" />
        <span className="library-folder__paper library-folder__paper--right"><span className="library-folder__lines" /></span>
        <span className="library-folder__paper library-folder__paper--middle"><span className="library-folder__lines" /></span>
        <span className={`library-folder__paper library-folder__paper--cover library-folder__paper--${book.format}`}>
          {book.coverData && book.coverData !== failedCover ? (
            <img src={book.coverData} alt="" loading="lazy" onError={() => setFailedCover(book.coverData ?? null)} />
          ) : (
            <span className="library-folder__cover-title">{book.title || '未命名资料'}</span>
          )}
        </span>
        <span className="library-folder__flap">
          <span className="library-folder__glass" style={{ clipPath: `url(#${clipId})` }} />
          <svg viewBox="0 0 321 241" fill="none" className="library-folder__outline">
            <defs>
              <clipPath id={clipId} clipPathUnits="objectBoundingBox">
                <path d={FLAP_PATH} transform="scale(0.0031152648 0.0041493776)" />
              </clipPath>
            </defs>
            <path d={FLAP_PATH} className="library-folder__edge" />
          </svg>
        </span>
        {unread && <span className="library-folder__unread" />}
      </span>
    </span>
  );
}
