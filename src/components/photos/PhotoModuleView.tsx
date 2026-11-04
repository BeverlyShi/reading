/**
 * PhotoModuleView — 总结页里的照片模块（`reading-photos` 围栏 / photoModule 节点）。
 *
 * 照片不复制：模块只记照片集与照片 id，图从照片集读（photoStore）。外框是 ModuleFrame：
 * 标题行右边一行链接蓝的「引用自「照片集」↗」，点了开照片集标签；有「保留」标记时右侧出「删除不保留的」。
 * 体：有分组按组，没有按拍摄日分段；照片集里已经没有的 id 画成「照片已删除」占位格。
 * 编辑态单击格子切换保留（有任一保留时其余变淡）、双击看大图；只读时单击即大图。
 * 照片集里比 since 新、还没放进来的照片在体顶上提示「加进来」。所有改动经 onChange 回节点属性。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Check, ImageOff, LayoutGrid } from '@/components/ui/icons';
import type { PhotoModuleAttrs } from '@reading/core/wikiPhotoFence';
import { photoUrl, type Photo } from '@/services/photoService';
import { usePhotoStore } from '@/stores/photoStore';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { DANGER, DIALOG, FOOT, GHOST, SUB, TITLE } from '@/components/topics/TopicDialogs';
import { ModuleFrame } from '@/components/ui/module-frame';
import { PhotoLightbox } from './PhotoLightbox';
import { formatDateRange, formatDayLabel, formatDayYear, groupByDay, UNKNOWN_DAY } from './photoDays';

/**
 * 书库按需加载：bookStore 会连带 pdfjs 等解析器，编辑器扩展表静态引它会把这些拖进每个用到编辑器的地方
 * （同 WikiEditor 的 preloadBookStore）。
 */
let bookStoreModule: Promise<typeof import('@/stores/bookStore')> | null = null;
function loadBookStore() {
  return (bookStoreModule ??= import('@/stores/bookStore'));
}

/** 照片集那一行：undefined = 书库还没读到，null = 资料库里已经没有 */
function useAlbumBook(albumId: string): Book | null | undefined {
  const [book, setBook] = useState<Book | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    let unsubscribe = () => {};
    void loadBookStore().then(({ useBookStore }) => {
      if (!alive) return;
      // 书库还没读完时不下结论（undefined），读完了找不到才算照片集已删除（null）
      const pick = () => {
        const { books, loaded } = useBookStore.getState();
        setBook(books.find(b => b.id === albumId) ?? (loaded ? null : undefined));
      };
      pick();
      unsubscribe = useBookStore.subscribe(pick);
    }).catch(err => console.warn('[PhotoModuleView] load book store', err));
    return () => { alive = false; unsubscribe(); };
  }, [albumId]);
  return book;
}

const NO_PHOTOS: Photo[] = [];

/** 单击要等这么久确认不是双击（双击看大图，不该先切两次保留） */
const CLICK_DELAY = 200;

interface Section {
  key: string;
  name: string;
  meta: string;
  /** 照片 id；照片集里找不到的也在，画成占位格 */
  ids: string[];
}

export function PhotoModuleView({ attrs, readOnly = false, onChange, onOpenAlbum, onDropUnkept }: {
  attrs: PhotoModuleAttrs;
  readOnly?: boolean;
  onChange?: (next: PhotoModuleAttrs) => void;
  onOpenAlbum?: (bookId: string) => void;
  /** 删除没标保留的照片（真正删除由调用方做）；不给就不出「删除不保留的」 */
  onDropUnkept?: (photoIds: string[]) => void;
}) {
  const { t } = useTranslation('editor');
  const book = useAlbumBook(attrs.album);
  const cachedPhotos = usePhotoStore(s => s.photosByAlbum[attrs.album]) as Photo[] | undefined;
  // 照片集整个删掉了：内存里可能还留着它的照片列表（文件已删、图会裂），一律当照片已删除
  const albumPhotos = book === null ? NO_PHOTOS : cachedPhotos;
  const loadAlbum = usePhotoStore(s => s.loadAlbum);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [confirmDrop, setConfirmDrop] = useState(false);
  const clickTimer = useRef<number | undefined>(undefined);
  const editable = !readOnly && !!onChange;

  useEffect(() => {
    if (!attrs.album || albumPhotos || book === null) return;
    void loadAlbum(attrs.album).catch(err => console.warn('[PhotoModuleView] load album', err));
  }, [attrs.album, albumPhotos, book, loadAlbum]);
  useEffect(() => () => window.clearTimeout(clickTimer.current), []);

  const byId = useMemo(() => new Map((albumPhotos ?? []).map(p => [p.id, p])), [albumPhotos]);
  const present = useMemo(
    () => attrs.photos.map(id => byId.get(id)).filter((p): p is Photo => p !== undefined),
    [attrs.photos, byId],
  );
  const keep = useMemo(() => new Set(attrs.keep), [attrs.keep]);
  const anyKept = attrs.keep.length > 0;

  const sections = useMemo<Section[]>(() => {
    if (attrs.groups) {
      return attrs.groups.map((group, i) => ({
        key: `g${i}`,
        name: group.name,
        meta: formatDateRange(group.photos.map(id => byId.get(id)?.takenAt ?? null)) ?? '',
        ids: group.photos,
      }));
    }
    const days = groupByDay(present, []);
    const out: Section[] = days.map(day => {
      const unknown = day.key === UNKNOWN_DAY || day.at == null;
      return {
        key: day.key,
        name: unknown ? t('photoModule.unknownDate') : formatDayLabel(day.at!),
        meta: unknown ? '' : formatDayYear(day.at!),
        ids: day.photos.map(p => p.id),
      };
    });
    // 照片集里已经没有的：没有拍摄时间，归到「未知日期」那段
    const missing = albumPhotos ? attrs.photos.filter(id => !byId.has(id)) : [];
    if (missing.length > 0) {
      const unknown = out.find(s => s.key === UNKNOWN_DAY);
      if (unknown) unknown.ids = [...unknown.ids, ...missing];
      else out.push({ key: UNKNOWN_DAY, name: t('photoModule.unknownDate'), meta: '', ids: missing });
    }
    return out;
  }, [attrs.groups, attrs.photos, present, byId, albumPhotos, t]);

  /** 大图翻页顺序 = 模块里的显示顺序 */
  const ordered = useMemo(
    () => sections.flatMap(s => s.ids).map(id => byId.get(id)).filter((p): p is Photo => p !== undefined),
    [sections, byId],
  );
  const newPhotos = useMemo(() => {
    if (!albumPhotos) return [];
    const inModule = new Set(attrs.photos);
    return albumPhotos.filter(p => p.createdAt > attrs.since && !inModule.has(p.id));
  }, [albumPhotos, attrs.photos, attrs.since]);
  const range = useMemo(() => formatDateRange(present.map(p => p.takenAt)), [present]);

  const openPhoto = (id: string) => {
    const index = ordered.findIndex(p => p.id === id);
    if (index >= 0) setLightbox(index);
  };
  const toggleKeep = (id: string) => {
    if (!onChange) return;
    onChange({ ...attrs, keep: keep.has(id) ? attrs.keep.filter(k => k !== id) : [...attrs.keep, id] });
  };
  const onCellClick = (id: string, detail: number) => {
    if (!editable) { openPhoto(id); return; }
    if (detail > 1) return;
    window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(() => toggleKeep(id), CLICK_DELAY);
  };
  const onCellDoubleClick = (id: string) => {
    if (!editable) return;
    window.clearTimeout(clickTimer.current);
    openPhoto(id);
  };
  const addNew = () => onChange?.({ ...attrs, photos: [...attrs.photos, ...newPhotos.map(p => p.id)], since: Date.now() });
  const unkept = attrs.photos.filter(id => !keep.has(id));

  const source = book ? (
    <button
      type="button"
      onClick={() => onOpenAlbum?.(attrs.album)}
      className="inline-flex min-w-0 items-center gap-1 text-xs text-link hover:underline"
    >
      <span className="truncate">{t('photoModule.sourceFrom', { album: book.title })}</span>
      <ArrowUpRight aria-hidden="true" className="size-2.5 shrink-0" />
    </button>
  ) : book === null ? (
    <span className="truncate text-xs text-muted-foreground">{t('photoModule.albumDeleted')}</span>
  ) : null;

  return (
    <div data-photo-module-view="" className="not-prose my-3">
      <ModuleFrame
        icon={<LayoutGrid className="size-3" />}
        title={t('photoModule.title')}
        summary={range ?? undefined}
        headerExtra={source}
        actions={editable && anyKept && onDropUnkept && unkept.length > 0 ? (
          <Button variant="outline" onClick={() => setConfirmDrop(true)}>{t('photoModule.dropUnkept')}</Button>
        ) : undefined}
      >
        {editable && newPhotos.length > 0 && (
          <div className="mb-2 flex h-8 items-center justify-between rounded-md bg-hover px-3 text-xs text-muted-foreground">
            <span className="truncate">{t('photoModule.newPhotos')}</span>
            <Button variant="outline" size="sm" onClick={addNew}>{t('photoModule.addNew')}</Button>
          </div>
        )}
        {sections.map(section => (
          <section key={section.key} aria-label={section.name} className="pb-2">
            <div className="flex h-8 items-baseline gap-2 pt-2">
              <span className="text-ui font-semibold">{section.name}</span>
              {section.meta && <span className="text-meta text-muted-foreground tabular-nums">{section.meta}</span>}
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-1">
              {section.ids.map((id, i) => {
                const photo = byId.get(id);
                if (!photo) {
                  return albumPhotos ? (
                    <div key={`${id}:${i}`} data-photo-missing="" className="flex aspect-square flex-col items-center justify-center gap-1 rounded-sm bg-muted text-muted-foreground">
                      <ImageOff aria-hidden="true" className="size-3" />
                      <span className="text-meta">{t('photoModule.photoDeleted')}</span>
                    </div>
                  ) : <div key={`${id}:${i}`} aria-hidden="true" className="aspect-square rounded-sm bg-muted" />;
                }
                const kept = keep.has(id);
                return (
                  <button
                    key={`${id}:${i}`}
                    type="button"
                    data-photo-cell={id}
                    aria-pressed={editable ? kept : undefined}
                    aria-label={photo.fileName}
                    onClick={e => onCellClick(id, e.detail)}
                    onDoubleClick={() => onCellDoubleClick(id)}
                    className={cn(
                      'relative aspect-square overflow-hidden rounded-sm bg-muted transition-opacity focus-visible:outline-2 focus-visible:outline-ring',
                      anyKept && !kept && 'opacity-40',
                    )}
                  >
                    <img loading="lazy" src={photoUrl(photo.thumbPath ?? photo.filePath)} alt="" className="size-full object-cover" />
                    {kept && (
                      <span aria-label={t('photoModule.keep')} className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-foreground text-background">
                        <Check aria-hidden="true" className="size-2.5" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </ModuleFrame>
      {lightbox !== null && (
        <PhotoLightbox photos={ordered} index={lightbox} onIndexChange={setLightbox} onClose={() => setLightbox(null)} />
      )}
      <AlertDialog open={confirmDrop} onOpenChange={setConfirmDrop}>
        <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
          <AlertDialogTitle className={TITLE}>{t('photoModule.confirmDropTitle')}</AlertDialogTitle>
          <AlertDialogDescription className={SUB}>
            {t('photoModule.confirmDropBody', { album: book?.title ?? '' })}
          </AlertDialogDescription>
          <div className={FOOT}>
            <AlertDialogCancel variant="ghost" className={GHOST}>{t('photoModule.cancel')}</AlertDialogCancel>
            <Button
              variant="outline"
              className={DANGER}
              onClick={() => { setConfirmDrop(false); onDropUnkept?.(unkept); }}
            >
              {t('photoModule.confirmDropAction')}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
