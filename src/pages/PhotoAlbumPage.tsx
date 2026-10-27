/**
 * PhotoAlbumPage — 照片集（books 里 format='photos' 的一行）的页面：主题工作区的原文标签与未归类的阅读壳都装它。
 *
 * 顶上是阅读器同一只文档头（照片集 · 所在主题 + ⤢ 专注），下面一页可滚动：照片集名、元信息行（照片集 · 日期范围），
 * 一个「照片网格」模块外框——右上「添加 ▾ → 导入照片」，里面按拍摄日分段（日期行吸顶、可收起），
 * 每段先列同一天的视频卡片（点开去那条音视频原文），再铺缩略图网格；点缩略图开大图（PhotoLightbox）。
 * 数据在 photoStore：挂载与换照片集时读一次，导入结束 store 自己重读。
 */

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Aperture, CalendarDays, ChevronDown, ChevronRight, Images, LayoutGrid, Loader2, Play, Plus } from 'lucide-react';
import { openDialog } from '@/platform';
import { PHOTO_EXTS, RAW_EXTS } from '@reading/core/photos/scanPlan';
import i18n from '@/i18n';
import { photoUrl, scanImportPaths, type AlbumVideo, type Photo } from '@/services/photoService';
import { usePhotoStore } from '@/stores/photoStore';
import { useBookStore } from '@/stores/bookStore';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { DOC_H1 } from '@/components/wiki/DocCard';
import { PhotoLightbox } from '@/components/photos/PhotoLightbox';
import { formatDateRange, formatDayLabel, formatDayYear, groupByDay, UNKNOWN_DAY, type PhotoDay } from '@/components/photos/photoDays';
import { ReaderDocHead } from '@/pages/ReaderPage/components/ReaderDocHead';
import type { ReaderEmbedded } from '@/types/reader';

const EMPTY_PHOTOS: Photo[] = [];
const EMPTY_VIDEOS: AlbumVideo[] = [];

/** 选照片 → 清点 → 导进这个照片集；跳过的、没有照片的用 toast 说一声 */
async function importPhotosInto(albumId: string): Promise<void> {
  const picked = await openDialog({
    multiple: true,
    filters: [{ name: i18n.t('photos:import.dialogFilter'), extensions: [...PHOTO_EXTS, ...RAW_EXTS] }],
  });
  const paths = picked == null ? [] : Array.isArray(picked) ? picked : [picked];
  if (paths.length === 0) return;
  try {
    const scanned = await scanImportPaths(paths);
    if (!scanned) return;
    const { plan } = scanned;
    const files = plan.categories.find(c => c.kind === 'photo')?.files ?? [];
    const skipped = plan.skips.reduce((sum, s) => sum + s.count, 0)
      + plan.categories.filter(c => c.kind !== 'photo').reduce((sum, c) => sum + c.count, 0);
    if (files.length === 0) {
      toast(i18n.t('photos:import.noPhotos'));
      return;
    }
    if (skipped > 0) toast(i18n.t('photos:import.skipped', { count: skipped }));
    await usePhotoStore.getState().runImport({ albumId, files, livePairs: plan.livePairs });
  } catch (err) {
    console.warn('[PhotoAlbumPage] import photos', err);
    toast.error(i18n.t('photos:import.failed'));
  }
}

export function PhotoAlbumPage({ bookId, embedded, onOpenBook }: {
  bookId: string;
  embedded: ReaderEmbedded;
  /** 视频卡片：打开那条音视频原文 */
  onOpenBook?: (bookId: string) => void;
}) {
  const { t } = useTranslation('photos');
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const photos = usePhotoStore(s => s.photosByAlbum[bookId] ?? EMPTY_PHOTOS);
  const videos = usePhotoStore(s => s.videosByAlbum[bookId] ?? EMPTY_VIDEOS);
  const loadAlbum = usePhotoStore(s => s.loadAlbum);
  const job = usePhotoStore(s => Object.values(s.importing).find(j => j.albumId === bookId));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [lightbox, setLightbox] = useState<number | null>(null);

  useEffect(() => {
    void loadAlbum(bookId).catch(err => console.warn('[PhotoAlbumPage] load album', err));
  }, [bookId, loadAlbum]);

  const days = useMemo(() => groupByDay(photos, videos), [photos, videos]);
  /** 大图翻页的顺序 = 页面上的顺序 */
  const ordered = useMemo(() => days.flatMap(d => d.photos), [days]);
  const indexById = useMemo(() => new Map(ordered.map((p, i) => [p.id, i])), [ordered]);
  const range = useMemo(
    () => formatDateRange([...photos.map(p => p.takenAt), ...videos.map(v => v.takenAt)]),
    [photos, videos],
  );
  const empty = photos.length === 0 && videos.length === 0 && !job;

  const toggleDay = (key: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const runImport = () => void importPhotosInto(bookId);

  if (!book) return null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <ReaderDocHead book={book} embedded={embedded} />
      <div className="min-h-0 flex-1 overflow-y-auto" data-photo-album-scroller="">
        <div className="mx-auto max-w-[1180px] px-8 py-9">
          <h1 className={DOC_H1}>{book.title}</h1>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>{t('album.kind')}</span>
            {range && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <CalendarDays aria-hidden="true" className="size-3" />
                  {range}
                </span>
              </>
            )}
            {/* TODO 地点：本批只存了经纬度，反查地名待做 */}
          </div>

          <section aria-label={t('album.gridTitle')} className="mt-6 rounded-xl border border-border bg-background">
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <LayoutGrid aria-hidden="true" className="size-3" />
                {t('album.gridTitle')}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="outline" />}>
                  <Plus aria-hidden="true" className="size-3" />
                  {t('album.add')}
                  <ChevronDown aria-hidden="true" className="size-2.5" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto min-w-[140px]">
                  <DropdownMenuItem onClick={runImport}>{t('album.importPhotos')}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <div className="px-4 pb-4">
              {job && (
                <div role="status" className="flex h-8 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                  {t('album.importing', { done: job.done, total: job.total })}
                </div>
              )}
              {empty ? (
                <div className="flex flex-col items-center gap-3 py-12">
                  <div className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
                    <Images aria-hidden="true" className="size-4" />
                  </div>
                  <p className="text-[13px]">{t('album.empty')}</p>
                  <Button onClick={runImport}>{t('album.importPhotos')}</Button>
                </div>
              ) : (
                days.map(day => (
                  <PhotoDaySection
                    key={day.key}
                    day={day}
                    collapsed={collapsed.has(day.key)}
                    onToggle={() => toggleDay(day.key)}
                    onOpenPhoto={photo => setLightbox(indexById.get(photo.id) ?? null)}
                    onOpenBook={onOpenBook}
                  />
                ))
              )}
            </div>
          </section>
        </div>
      </div>
      {lightbox !== null && (
        <PhotoLightbox photos={ordered} index={lightbox} onIndexChange={setLightbox} onClose={() => setLightbox(null)} />
      )}
    </div>
  );
}

/** 一天：吸顶日期行（可收起）+ 同一天的视频卡片 + 缩略图网格 */
function PhotoDaySection({ day, collapsed, onToggle, onOpenPhoto, onOpenBook }: {
  day: PhotoDay;
  collapsed: boolean;
  onToggle: () => void;
  onOpenPhoto: (photo: Photo) => void;
  onOpenBook?: (bookId: string) => void;
}) {
  const { t } = useTranslation('photos');
  const unknown = day.key === UNKNOWN_DAY || day.at == null;
  const label = unknown ? t('album.unknownDate') : formatDayLabel(day.at!);
  const year = unknown ? '' : formatDayYear(day.at!);
  const Chevron = collapsed ? ChevronRight : ChevronDown;

  return (
    <div data-photo-day={day.key}>
      <div className="sticky top-0 z-[2] flex h-10 items-center gap-1.5 bg-background">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('album.expandDay') : t('album.collapseDay')}
          onClick={onToggle}
          className="grid size-5 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Chevron aria-hidden="true" className="size-3" />
        </button>
        <span className="text-[13px] font-semibold">{label}</span>
        {year && <span className="text-[11px] text-muted-foreground tabular-nums">{year}</span>}
      </div>
      {!collapsed && (
        <div className="pb-2">
          {day.videos.length > 0 && (
            <div className="mb-1 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1">
              {day.videos.map(video => (
                <AlbumVideoCard key={video.bookId} video={video} onOpenBook={onOpenBook} />
              ))}
            </div>
          )}
          {day.photos.length > 0 && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-1">
              {day.photos.map(photo => (
                <button
                  key={photo.id}
                  type="button"
                  data-photo-cell=""
                  onClick={() => onOpenPhoto(photo)}
                  className="relative aspect-square overflow-hidden rounded-sm bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <img loading="lazy" src={photoUrl(photo.thumbPath ?? photo.filePath)} alt={photo.fileName} className="size-full object-cover" />
                  {photo.liveVideoPath && (
                    <span
                      aria-label={t('album.livePhoto')}
                      className="absolute top-1 left-1 grid size-4 place-items-center rounded-full bg-white/70 text-foreground"
                    >
                      <Aperture aria-hidden="true" className="size-2.5" />
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 同一天的视频：点开那条音视频原文；原文已删就灰掉不可点 */
function AlbumVideoCard({ video, onOpenBook }: { video: AlbumVideo; onOpenBook?: (bookId: string) => void }) {
  const { t } = useTranslation('photos');
  const book = useBookStore(s => s.books.find(b => b.id === video.bookId));
  const base = 'flex h-14 w-full items-center gap-2 rounded-lg border border-border px-3 text-left';
  if (!book) {
    return (
      <div data-album-video={video.bookId} className={`${base} text-[13px] text-muted-foreground`}>
        <Play aria-hidden="true" className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t('album.videoDeleted')}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      data-album-video={video.bookId}
      onClick={() => onOpenBook?.(book.id)}
      className={`${base} hover:bg-muted`}
    >
      <Play aria-hidden="true" className="size-3 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-[13px]">{book.title}</span>
      <span className="shrink-0 text-[11px] text-muted-foreground">{t('album.video')}</span>
    </button>
  );
}
