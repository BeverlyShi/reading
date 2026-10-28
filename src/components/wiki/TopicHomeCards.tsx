/**
 * TopicHomeCards — 主题首页地图下方的「资料」：标题行（全部资料 / 新建 ▾ / 添加资料 / 导入）+ 五张分类卡。
 *
 * 分类口径与资料表格共用（topicMaterials）：总结 → 文档 → 音视频 → 照片集 → 摘录 · 概念 · 实体，顺序固定。
 * 总结、照片集、摘录 · 概念 · 实体占整行，列表两列按列从上往下排、最多 8 条；文档、音视频各占半行、最多 5 条。
 * 照片集卡就是 AlbumFolders（立体文件夹 + 新建卡）。某类为空整张卡不出；五类都空只剩标题行和一句提示。
 * 每张卡右上「查看全部」、标题行「全部资料」都交给 onViewAll，打开主题内的资料表格并筛到对应类别。
 * freshIds 里的原文（刚导入）那一行底色闪一下，照片集卡播落入动效。不显示任何数量。
 */

import { useMemo, type ReactNode } from 'react';
import { ChevronRight, Download, List, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { RelationMap } from '@/services/wiki/relationMapTypes';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { Book } from '@/types/book';
import type { NewPageActions } from '@/components/topics/NewPageMenu';
import { AlbumFolders } from '@/components/photos/AlbumFolders';
import { useTranscriptStatus } from '@/components/transcript/TranscriptStatus';
import { useBookStore } from '@/stores/bookStore';
import { HOME_ACTION, NewPageButton } from './TopicMapDrawer';
import { groupTopicMaterials, topicMaterialItems, type TopicMaterialCategory, type TopicMaterialItem } from './topicMaterials';
import { mapCategoryOf } from './wikiVisuals';
import './topicHomeCards.css';

/** 整行卡（列表两列）与半行卡各自最多列几条 */
const WIDE_LIMIT = 8;
const HALF_LIMIT = 5;
/** 首页照片集卡最多铺几个文件夹（另有一张新建卡） */
const ALBUM_LIMIT = 4;
const WIDE: ReadonlySet<TopicMaterialCategory> = new Set(['photos', 'parts']);
const LIST_CATEGORIES: TopicMaterialCategory[] = ['summary', 'doc', 'media', 'parts'];

const CARD = 'min-w-0 rounded-xl border border-border px-2 pt-2 pb-2.5';
const VIEW_ALL = 'inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-2 text-xs text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
const ROW = 'flex h-[34px] w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';
/** 行首小圆点：与地图图例一致的三档（原文实心圆 / 总结小方块 / 摘录概念实体空心圆） */
const DOT_BOOK = 'size-2 rounded-full bg-foreground';
const DOT_SUMMARY = 'size-2 rounded-[2px] bg-foreground/80';
const DOT_PART = 'size-2 rounded-full border-[1.5px] border-muted-foreground';

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 今天 / 昨天 / M 月 D 日；拿不到时间为 null */
function shortDate(ms: number, labels: { today: string; yesterday: string }, now = Date.now()): string | null {
  if (!ms) return null;
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY_MS);
  if (days === 0) return labels.today;
  if (days === 1) return labels.yesterday;
  return formatMonthDayFromMs(ms);
}

function dotOf(item: TopicMaterialItem): string {
  if (item.type === 'book') return DOT_BOOK;
  if (item.type === 'output') return DOT_SUMMARY;
  return DOT_PART;
}

export function TopicHomeCards({
  topic, graph, books, freshIds, disabled = false,
  onOpen, onViewAll, onAddExisting, onImport, newPage,
  onCreateAlbum, onRenameAlbum, onDeleteAlbum,
}: {
  topic: Pick<WikiPage, 'rel'>;
  /** 地图那张全库关系图（与地图、抽屉清单同源） */
  graph: RelationMap;
  books: Book[];
  /** 刚导入 / 刚新建的原文：行底色闪一下，照片集播落入动效 */
  freshIds?: Set<string>;
  disabled?: boolean;
  /** 点行：原文开 `book:<id>` 标签，页面开它的 rel（由调用方决定） */
  onOpen: (item: TopicMaterialItem) => void;
  /** 「全部资料」/「查看全部」：打开本主题资料表格，筛到这一类 */
  onViewAll: (category: TopicMaterialCategory | 'all') => void;
  onAddExisting?: () => void;
  onImport?: () => void;
  /** 「新建 ▾」：新建总结 / 概念 / 实体 */
  newPage?: NewPageActions;
  onCreateAlbum?: () => Promise<string | null>;
  onRenameAlbum: (bookId: string, title: string) => Promise<void>;
  onDeleteAlbum?: (bookId: string) => void;
}) {
  const { t } = useTranslation('map');
  const topicId = `page:${topic.rel}`;
  const groups = useMemo(
    () => groupTopicMaterials(topicMaterialItems({ graph, topicId, books })),
    [graph, topicId, books],
  );
  // 照片集按导入先后排，新建的在前
  const albums = useMemo(
    () => groups.photos.flatMap(item => (item.book ? [item.book] : [])).sort((a, b) => b.createdAt - a.createdAt),
    [groups.photos],
  );
  const albumItems = useMemo(() => new Map(groups.photos.map(item => [item.bookId, item])), [groups.photos]);
  const empty = LIST_CATEGORIES.every(category => groups[category].length === 0) && albums.length === 0;
  const dateLabels = { today: t('homeCards.today'), yesterday: t('homeCards.yesterday') };

  const meta = (item: TopicMaterialItem) => {
    const date = shortDate(item.editedAt, dateLabels);
    if (item.category !== 'parts') return date ?? '';
    const label = mapCategoryOf(item.type).label;
    return date ? `${label} · ${date}` : label;
  };

  const listCard = (category: TopicMaterialCategory) => {
    const items = groups[category];
    if (items.length === 0) return null;
    const wide = WIDE.has(category);
    const name = t(`homeCards.categories.${category}`);
    return (
      <section key={category} aria-label={name} data-home-card={category} className={cn(CARD, wide && 'col-span-full')}>
        <CardHead name={name} onViewAll={() => onViewAll(category)} />
        <div className={wide
          ? 'grid grid-flow-col grid-cols-2 grid-rows-[repeat(4,auto)] gap-x-4 @max-[640px]:grid-flow-row @max-[640px]:grid-cols-1 @max-[640px]:grid-rows-none'
          : 'flex flex-col'}
        >
          {items.slice(0, wide ? WIDE_LIMIT : HALF_LIMIT).map(item => (
            <button
              key={item.id}
              type="button"
              title={item.title}
              onClick={() => onOpen(item)}
              className={cn(ROW, item.bookId && freshIds?.has(item.bookId) && 'topic-home-flash')}
            >
              <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center"><span className={dotOf(item)} /></span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{item.title}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                {item.category === 'media' && item.book ? <MediaMeta book={item.book}>{meta(item)}</MediaMeta> : meta(item)}
              </span>
            </button>
          ))}
        </div>
      </section>
    );
  };

  return (
    <section aria-label={t('homeCards.title')} data-topic-home-cards="" className="@container mt-7">
      <div className="flex flex-wrap items-center justify-between gap-2 px-2">
        <h3 className="text-[13px] font-semibold text-foreground">{t('homeCards.title')}</h3>
        <div className="flex gap-1">
          <button type="button" onClick={() => onViewAll('all')} className={HOME_ACTION}>
            <List aria-hidden="true" className="size-3" />{t('homeCards.viewAllMaterials')}
          </button>
          <NewPageButton disabled={disabled} actions={newPage} />
          <button type="button" disabled={disabled || !onAddExisting} onClick={onAddExisting} className={HOME_ACTION}>
            <Plus aria-hidden="true" className="size-3" />{t('drawer.addSources')}
          </button>
          <button type="button" disabled={disabled || !onImport} onClick={onImport} className={HOME_ACTION}>
            <Download aria-hidden="true" className="size-3" />{t('drawer.import')}
          </button>
        </div>
      </div>
      {empty ? (
        <p className="px-2 py-3 text-xs text-muted-foreground">{t('homeCards.empty')}</p>
      ) : (
        <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(min(400px,100%),1fr))] gap-4">
          {listCard('summary')}
          {listCard('doc')}
          {listCard('media')}
          <AlbumFolders
            albums={albums}
            limit={ALBUM_LIMIT}
            className="col-span-full"
            freshIds={freshIds}
            disabled={disabled}
            onOpen={bookId => { const item = albumItems.get(bookId); if (item) onOpen(item); }}
            onCreate={onCreateAlbum}
            onRename={onRenameAlbum}
            onDelete={onDeleteAlbum}
            onViewAll={() => onViewAll('photos')}
          />
          {listCard('parts')}
        </div>
      )}
    </section>
  );
}

/**
 * 音视频行尾：日期后面跟提取文字的状态（未转写 / 转写中 35% / 已转写 / 转写失败），和地图抽屉同一口径。
 * 提取在后台跑，离开原文页也看得到进到哪了。
 */
function MediaMeta({ book, children }: { book: Book; children: ReactNode }) {
  const { t } = useTranslation('reader');
  const status = useTranscriptStatus(book);
  const percent = useBookStore(s => s.transcribeProgress?.[book.id]?.percent);
  if (!status) return <>{children}</>;
  const label = status === 'running' && percent != null
    ? `${t('transcript.status.running')} ${Math.round(percent)}%`
    : t(`transcript.status.${status}`);
  return (
    <>
      {children}
      {children ? ' · ' : ''}
      <span data-transcript-status={status}>{label}</span>
    </>
  );
}

function CardHead({ name, onViewAll }: { name: string; onViewAll: () => void }) {
  const { t } = useTranslation('map');
  return (
    <div className="flex h-8 items-center justify-between gap-2 pl-2">
      <h4 className="min-w-0 truncate text-[13px] font-semibold text-foreground">{name}</h4>
      <button type="button" onClick={onViewAll} className={VIEW_ALL}>
        {t('homeCards.viewAll')}
        <ChevronRight aria-hidden="true" className="size-2.5" />
      </button>
    </div>
  );
}
