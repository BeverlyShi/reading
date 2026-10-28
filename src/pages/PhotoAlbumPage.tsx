/**
 * PhotoAlbumPage — 照片集（books 里 format='photos' 的一行）的页面：主题工作区的原文标签与未归类的阅读壳都装它。
 *
 * 顶上是阅读器同一只文档头（照片集 · 所在主题 + ⤢ 专注），下面一页可滚动：照片集名、元信息行（照片集 · 日期范围），
 * 一个「照片网格」模块外框——右上「添加 ▾ → 导入照片」，里面按拍摄日分段（日期行吸顶、可收起），
 * 每段先列同一天的视频卡片（点开去那条音视频原文），再铺缩略图网格；点缩略图开大图（PhotoLightbox）。
 * 数据在 photoStore：挂载与换照片集时读一次，导入结束 store 自己重读。
 *
 * 多选：缩略图 / 视频卡左上角的圆圈、日期行的圆圈（整天）、Shift 区间、Cmd 单项、空白处拖框；有选中时点格子 = 切换，
 * 底部出 PhotoSelectionBar（复制 / 放进总结页 / 删除）；Esc 清空（大图开着时 Esc 归大图）。
 */

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Aperture, CalendarDays, Check, ChevronDown, ChevronRight, Images, LayoutGrid, Loader2, Minus, Play, Plus } from 'lucide-react';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import { pickImportPaths } from '@/services/fileService';
import { photoUrl, scanImportPaths, type AlbumVideo, type Photo } from '@/services/photoService';
import { usePhotoStore } from '@/stores/photoStore';
import { useBookStore } from '@/stores/bookStore';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { DOC_H1 } from '@/components/wiki/DocCard';
import { PhotoLightbox } from '@/components/photos/PhotoLightbox';
import { ModuleFrame } from '@/components/ui/module-frame';
import { PhotoSelectionBar } from '@/components/photos/PhotoSelectionBar';
import { usePhotoSelection, videoKey, type PickModifiers } from '@/components/photos/usePhotoSelection';
import { useMarqueeSelect } from '@/components/photos/useMarqueeSelect';
import { formatDateRange, formatDayLabel, formatDayYear, groupByDay, UNKNOWN_DAY, type PhotoDay } from '@/components/photos/photoDays';
import { ReaderDocHead } from '@/pages/ReaderPage/components/ReaderDocHead';
import type { ReaderEmbedded } from '@/types/reader';

const EMPTY_PHOTOS: Photo[] = [];
const EMPTY_VIDEOS: AlbumVideo[] = [];

/** 一天里能选的项，按页面顺序：视频卡在前、照片在后 */
const dayKeys = (day: PhotoDay) => [...day.videos.map(v => videoKey(v.bookId)), ...day.photos.map(p => p.id)];

/** 选择圆圈：缩略图上白边半透明黑底，选中实黑 + 白勾 */
const CIRCLE = 'grid size-5 place-items-center rounded-full border-[1.5px] transition-opacity duration-150 focus-visible:opacity-100';

/** 选照片或文件夹 → 清点 → 导进这个照片集；跳过的、没有照片的用 toast 说一声（跳过的全是导入过的照片就直说已在照片集里） */
async function importPhotosInto(albumId: string): Promise<void> {
  // 文件和文件夹都能选：选文件夹时 Live Photo 的 mov 才配得上
  const paths = await pickImportPaths();
  if (paths.length === 0) return;
  try {
    const scanned = await scanImportPaths(paths);
    if (!scanned) return;
    const { plan } = scanned;
    const files = plan.categories.find(c => c.kind === 'photo')?.files ?? [];
    const skipped = plan.skips.reduce((sum, s) => sum + s.count, 0)
      + plan.categories.filter(c => c.kind !== 'photo').reduce((sum, c) => sum + c.count, 0);
    const duplicates = plan.skips.find(s => s.reason === 'duplicate')?.count ?? 0;
    const onlyDuplicates = duplicates > 0 && duplicates === skipped;
    if (files.length === 0) {
      toast(i18n.t(onlyDuplicates ? 'photos:import.allDuplicates' : 'photos:import.noPhotos'));
      return;
    }
    if (onlyDuplicates) toast(i18n.t('photos:import.duplicatesSkipped', { count: duplicates }));
    else if (skipped > 0) toast(i18n.t('photos:import.skipped', { count: skipped }));
    await usePhotoStore.getState().runImport({ albumId, files, livePairs: plan.livePairs });
  } catch (err) {
    console.warn('[PhotoAlbumPage] import photos', err);
    toast.error(i18n.t('photos:import.failed'));
  }
}

export function PhotoAlbumPage({ bookId, embedded, onOpenBook, onOpenPage, tabElementFor }: {
  bookId: string;
  embedded: ReaderEmbedded;
  /** 视频卡片：打开那条音视频原文 */
  onOpenBook?: (bookId: string) => void;
  /** 放进总结页后开 / 切到那篇（主题工作区给；整屏阅读不给） */
  onOpenPage?: (rel: string) => void;
  /** 总结页 rel 对应的标签元素：飞入动效的落点 */
  tabElementFor?: (rel: string) => Element | null;
}) {
  const { t } = useTranslation('photos');
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const photos = usePhotoStore(s => s.photosByAlbum[bookId] ?? EMPTY_PHOTOS);
  const videos = usePhotoStore(s => s.videosByAlbum[bookId] ?? EMPTY_VIDEOS);
  const loadAlbum = usePhotoStore(s => s.loadAlbum);
  const job = usePhotoStore(s => Object.values(s.importing).find(j => j.albumId === bookId));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [lightbox, setLightbox] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);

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

  /** Shift 区间按页面上看得见的顺序数（收起的日子不算） */
  const visibleOrder = useMemo(() => days.filter(d => !collapsed.has(d.key)).flatMap(dayKeys), [days, collapsed]);
  const allKeys = useMemo<ReadonlySet<string>>(() => new Set(days.flatMap(dayKeys)), [days]);
  const { selected, pick, toggleMany, replace, clear } = usePhotoSelection(visibleOrder, allKeys);
  const selecting = selected.size > 0;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const box = useMarqueeSelect({
    container: gridEl,
    scrollerRef,
    enabled: lightbox === null,
    getSelected: () => selectedRef.current,
    onChange: replace,
    onBlankClick: clear,
  });
  const selectedPhotos = useMemo(() => ordered.filter(p => selected.has(p.id)), [ordered, selected]);
  const selectedVideos = useMemo(
    () => days.flatMap(d => d.videos).filter(v => selected.has(videoKey(v.bookId))).map(v => v.bookId),
    [days, selected],
  );

  // Esc 清空选择；大图、确认框、菜单开着时 Esc 归它们，藏起来的标签不响应
  useEffect(() => {
    if (!selecting || lightbox !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], input, textarea, [contenteditable="true"]')) return;
      if (rootRef.current?.closest('[hidden], [inert]')) return;
      e.stopPropagation();
      clear();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [selecting, lightbox, clear]);

  /** 点格子 / 视频卡：带修饰键或已在多选 = 选择，否则照常打开 */
  const clickItem = (key: string, e: ReactMouseEvent, open: () => void) => {
    if (e.shiftKey || e.metaKey || e.ctrlKey || selecting) {
      pick(key, e);
      return;
    }
    open();
  };

  const toggleDay = (key: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const runImport = () => void importPhotosInto(bookId);

  if (!book) return null;

  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 flex-col bg-background">
      <ReaderDocHead book={book} embedded={embedded} />
      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto" data-photo-album-scroller="">
        {/* 版心和音视频原文页一致：860 居中。原先 1180 在常见窗口宽度下等于没封顶，整页贴左 */}
        <div className="mx-auto max-w-[860px] px-10 py-9">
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

          <ModuleFrame
            className="mt-6"
            icon={<LayoutGrid />}
            title={t('album.gridTitle')}
            summary={range ?? undefined}
            actions={(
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
            )}
          >
            <div ref={setGridEl} className="relative select-none">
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
                    selected={selected}
                    selecting={selecting}
                    onPick={pick}
                    onToggleDaySelection={toggleMany}
                    onItemClick={clickItem}
                  />
                ))
              )}
              {box && (
                <div
                  aria-hidden="true"
                  data-marquee=""
                  className="pointer-events-none absolute z-[3] rounded-[2px] border border-foreground/40 bg-foreground/5"
                  style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
                />
              )}
            </div>
          </ModuleFrame>
        </div>
      </div>
      {selecting && (
        <PhotoSelectionBar
          albumId={bookId}
          photos={selectedPhotos}
          videoBookIds={selectedVideos}
          topicRel={embedded.topicRel}
          onOpenPage={onOpenPage}
          tabElementFor={tabElementFor}
          onClear={clear}
        />
      )}
      {lightbox !== null && (
        <PhotoLightbox photos={ordered} index={lightbox} onIndexChange={setLightbox} onClose={() => setLightbox(null)} />
      )}
    </div>
  );
}

/** 一天：吸顶日期行（可收起）+ 同一天的视频卡片 + 缩略图网格 */
/** 每天的视频卡与缩略图的左缩进 = 日期行里日期文字前面那段宽度（圆圈槽 20 + 4 + 箭头 20 + 4） */
const DAY_INDENT = 'pl-12';

function PhotoDaySection({ day, collapsed, onToggle, onOpenPhoto, onOpenBook, selected, selecting, onPick, onToggleDaySelection, onItemClick }: {
  day: PhotoDay;
  collapsed: boolean;
  onToggle: () => void;
  onOpenPhoto: (photo: Photo) => void;
  onOpenBook?: (bookId: string) => void;
  selected: ReadonlySet<string>;
  /** 有任何选中：圆圈常显 */
  selecting: boolean;
  /** 点圆圈：Shift = 区间，否则切换 */
  onPick: (key: string, mods: PickModifiers) => void;
  onToggleDaySelection: (keys: string[]) => void;
  onItemClick: (key: string, e: ReactMouseEvent, open: () => void) => void;
}) {
  const { t } = useTranslation('photos');
  const unknown = day.key === UNKNOWN_DAY || day.at == null;
  const label = unknown ? t('album.unknownDate') : formatDayLabel(day.at!);
  const year = unknown ? '' : formatDayYear(day.at!);
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const keys = dayKeys(day);
  const picked = keys.filter(key => selected.has(key)).length;
  const all = keys.length > 0 && picked === keys.length;
  const part = picked > 0 && !all;

  return (
    <div data-photo-day={day.key}>
      {/* 日期行 = 选择圆圈的 20px 槽 + 4 + 收起箭头 20 + 4，日期文字从 48px 起；下面的视频卡与缩略图左缩进同样的 48（DAY_INDENT），
          第一张照片的左缘与日期文字对齐。圆圈只改透明度，槽位始终占着，出没出现都不影响对齐 */}
      <div data-day-row="" className="group/day sticky top-0 z-[2] flex h-10 items-center gap-1 bg-background">
        <span className="grid w-5 shrink-0 place-items-center">
          <button
            type="button"
            data-select-circle=""
            aria-label={t('select.selectDay')}
            aria-pressed={all ? true : part ? 'mixed' : false}
            onClick={() => onToggleDaySelection(keys)}
            className={cn(
              'grid size-[18px] shrink-0 place-items-center rounded-full border-[1.5px] text-background transition-opacity duration-150 focus-visible:opacity-100',
              all || part
                ? 'border-foreground bg-foreground opacity-100'
                : cn('border-border hover:border-muted-foreground', selecting ? 'opacity-100' : 'opacity-0 group-hover/day:opacity-100'),
            )}
          >
            {all && <Check aria-hidden="true" className="size-2.5" />}
            {part && <Minus aria-hidden="true" className="size-2.5" />}
          </button>
        </span>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('album.expandDay') : t('album.collapseDay')}
          onClick={onToggle}
          className="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Chevron aria-hidden="true" className="size-3" />
        </button>
        <span className="text-[13px] font-semibold">{label}</span>
        {year && <span className="text-[11px] text-muted-foreground tabular-nums">{year}</span>}
      </div>
      {!collapsed && (
        <div className={cn('pb-2', DAY_INDENT)}>
          {day.videos.length > 0 && (
            <div className="mb-1 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1">
              {day.videos.map(video => (
                <AlbumVideoCard
                  key={video.bookId}
                  video={video}
                  onOpenBook={onOpenBook}
                  on={selected.has(videoKey(video.bookId))}
                  selecting={selecting}
                  onPick={onPick}
                  onItemClick={onItemClick}
                />
              ))}
            </div>
          )}
          {day.photos.length > 0 && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-1">
              {day.photos.map(photo => {
                const on = selected.has(photo.id);
                return (
                  <div
                    key={photo.id}
                    data-photo-cell=""
                    data-select-key={photo.id}
                    className={cn(
                      'group/cell relative aspect-square overflow-hidden rounded-sm bg-muted',
                      // design-token-exception: 选中描边（2px 实黑内描边）
                      on && 'shadow-[inset_0_0_0_2px_var(--foreground)]',
                    )}
                  >
                    <button
                      type="button"
                      onClick={e => onItemClick(photo.id, e, () => onOpenPhoto(photo))}
                      className="block size-full focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <img
                        loading="lazy"
                        draggable={false}
                        src={photoUrl(photo.thumbPath ?? photo.filePath)}
                        alt={photo.fileName}
                        className={cn('size-full object-cover transition-[transform,border-radius] duration-150', on && 'scale-[.88] rounded-[3px]')}
                      />
                    </button>
                    <button
                      type="button"
                      data-select-circle=""
                      aria-label={t('select.selectPhoto')}
                      aria-pressed={on}
                      onClick={e => onPick(photo.id, e)}
                      className={cn(
                        CIRCLE,
                        'absolute top-1.5 left-1.5 z-[1] text-white',
                        on
                          ? 'border-foreground bg-foreground opacity-100'
                          : cn('border-white/95 bg-black/20 hover:bg-black/40', selecting ? 'opacity-100' : 'opacity-0 group-hover/cell:opacity-100'),
                      )}
                    >
                      {on && <Check aria-hidden="true" className="size-2.5" />}
                    </button>
                    {photo.liveVideoPath && (
                      <span
                        aria-label={t('album.livePhoto')}
                        className="pointer-events-none absolute top-1.5 right-1.5 grid size-4 place-items-center rounded-full bg-white/70 text-foreground"
                      >
                        <Aperture aria-hidden="true" className="size-2.5" />
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 同一天的视频：点开那条音视频原文；原文已删就灰掉不可点（多选时照样能选） */
function AlbumVideoCard({ video, onOpenBook, on, selecting, onPick, onItemClick }: {
  video: AlbumVideo;
  onOpenBook?: (bookId: string) => void;
  on: boolean;
  selecting: boolean;
  onPick: (key: string, mods: PickModifiers) => void;
  onItemClick: (key: string, e: ReactMouseEvent, open: () => void) => void;
}) {
  const { t } = useTranslation('photos');
  const book = useBookStore(s => s.books.find(b => b.id === video.bookId));
  const key = videoKey(video.bookId);
  const base = cn(
    'flex h-14 w-full items-center gap-2 rounded-lg border border-border pr-3 pl-9 text-left',
    // design-token-exception: 选中描边（2px 实黑内描边）
    on && 'border-foreground shadow-[inset_0_0_0_1px_var(--foreground)]',
  );
  const circle = (
    <button
      type="button"
      data-select-circle=""
      aria-label={t('select.selectPhoto')}
      aria-pressed={on}
      onClick={e => onPick(key, e)}
      className={cn(
        CIRCLE,
        'absolute top-1/2 left-2.5 z-[1] -translate-y-1/2 text-background',
        on
          ? 'border-foreground bg-foreground opacity-100'
          : cn('border-border hover:border-muted-foreground', selecting ? 'opacity-100' : 'opacity-0 group-hover/cell:opacity-100'),
      )}
    >
      {on && <Check aria-hidden="true" className="size-2.5" />}
    </button>
  );
  if (!book) {
    return (
      <div data-select-key={key} className="group/cell relative">
        <div
          data-album-video={video.bookId}
          onClick={e => { if (selecting || e.shiftKey || e.metaKey || e.ctrlKey) onPick(key, e); }}
          className={cn(base, 'text-[13px] text-muted-foreground')}
        >
          <Play aria-hidden="true" className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t('album.videoDeleted')}</span>
        </div>
        {circle}
      </div>
    );
  }
  return (
    <div data-select-key={key} className="group/cell relative">
      <button
        type="button"
        data-album-video={video.bookId}
        onClick={e => onItemClick(key, e, () => onOpenBook?.(book.id))}
        className={cn(base, 'hover:bg-muted')}
      >
        <Play aria-hidden="true" className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[13px]">{book.title}</span>
        <span className="shrink-0 text-[11px] text-muted-foreground">{t('album.video')}</span>
      </button>
      {circle}
    </div>
  );
}
