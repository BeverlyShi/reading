/**
 * FeedManagerPane — 订阅源管理，收件箱右栏的另一种内容（批六）。
 *
 * 与列表视图共用左栏和右栏容器：点「管理订阅源」只换右边这一块，左栏那份源清单始终在。
 * 一行标签把两拨源摆平：「我的导入」是自己贴进来的，后面 7 个是内置精选目录的分类；
 * 已关注的行不论出身，右边都是同一套控件（频率、开关、删除），未关注的只有一个「关注」。
 *
 * 加源的三条入口收进「添加来源」弹窗（见 AddSourceDialog），这里只留导出 OPML。
 */
import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Switch } from '@/components/ui/switch';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useInboxStore } from '@/stores/inboxStore';
import { exportOpml } from '@/services/feed/opml';
import {
  loadFeedDirectory, searchDirectory, splitFeedsByDirectory, type DirectoryFeed,
} from '@/services/feed/directory';
import { isTauri } from '@/services/env';
import { cn } from '@/lib/utils';
import type { Feed } from '@/services/feed/types';
import { AddSourceDialog } from './AddSourceDialog';
import { FeedAvatar } from './InboxItemRow';

/** 频率的四档（技术方案 §六）：值是 interval_min，直接落库。 */
const INTERVALS: Array<{ value: string; label: string }> = [
  { value: '15', label: '15 分钟' },
  { value: '60', label: '1 小时' },
  { value: '360', label: '6 小时' },
  { value: '1440', label: '1 天' },
];

/** 第一个标签的 id：内置目录的分类 id 都是英文短语，不会撞上。 */
const IMPORTED_ID = 'imported';

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['day', 24 * 60 * 60 * 1000],
  ['hour', 60 * 60 * 1000],
  ['minute', 60 * 1000],
];

/** 「3 小时前」这种；不满一分钟当刚刚，没拉过就说没拉过。 */
export function formatLastFetched(ts: number | null, now: number = Date.now()): string {
  if (ts == null) return '还没拉过';
  const diff = ts - now;
  const abs = Math.abs(diff);
  if (abs < 60 * 1000) return '刚刚';
  const fmt = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
  for (const [unit, ms] of UNITS) {
    if (abs >= ms) return fmt.format(Math.round(diff / ms), unit);
  }
  return '刚刚';
}

/** 自己加的源按名字和地址过滤，与目录那边的 searchDirectory 同一套判定（大小写不敏感）。 */
function searchFeeds(feeds: Feed[], keyword: string): Feed[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return feeds;
  return feeds.filter(feed =>
    feed.title.toLowerCase().includes(needle) || feed.url.toLowerCase().includes(needle));
}

/** 名字就地改：输入时只动本地草稿，失焦（或回车）才落库，免得每敲一个字打一次库。 */
function FeedTitleInput({ feed, onRename }: { feed: Feed; onRename: (title: string) => void }) {
  const [draft, setDraft] = useState(feed.title);
  useEffect(() => { setDraft(feed.title); }, [feed.title]);

  const commit = () => {
    const next = draft.trim();
    if (!next || next === feed.title) { setDraft(feed.title); return; }
    onRename(next);
  };

  return (
    <Input
      value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      aria-label={`订阅源名称：${feed.title}`}
      className="h-7 border-transparent bg-transparent px-1.5 text-sm font-medium shadow-none hover:border-input focus-visible:border-ring"
    />
  );
}

/** 目录里还没关注的源没进库，也就没有图标，只能拿标题首字撑住——与 FeedAvatar 的占位同款。 */
function SourceAvatar({ feed, title }: { feed?: Feed; title: string }) {
  if (feed) return <FeedAvatar feed={feed} className="mt-1" />;
  return (
    <span
      aria-hidden="true"
      className="mt-1 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-medium text-muted-foreground"
    >
      {title.trim().charAt(0) || '?'}
    </span>
  );
}

/**
 * 一行一个源，两种形态：
 * - 已关注（`feed` 有值）：频率、开关、删除都就地做完；目录里的行删掉就等于取消关注。
 * - 未关注（只可能是目录里的）：语言小标签 + 一个「关注」。
 * 标题只有「我的导入」里可改（`editableTitle`）——目录源的名字改了对不上目录，白费。
 */
function SourceRow({ feed, entry, editableTitle, busy, onFollow, onDelete }: {
  feed?: Feed;
  /** 目录条目；「我的导入」里没有。 */
  entry?: DirectoryFeed;
  editableTitle?: boolean;
  busy?: boolean;
  onFollow?: () => void;
  onDelete?: (feed: Feed) => void;
}) {
  const updateFeed = useInboxStore(s => s.updateFeed);
  const title = feed?.title ?? entry?.title ?? '';
  // 目录源的说明比 url 有用；自己加的源只有 url 可看。
  const subtitle = entry?.desc ?? feed?.url ?? '';

  return (
    <div className="flex items-start gap-3 px-3 py-3">
      <SourceAvatar feed={feed} title={title} />
      <div className="min-w-0 flex-1">
        {feed && editableTitle ? (
          <FeedTitleInput feed={feed} onRename={next => void updateFeed(feed.id, { title: next })} />
        ) : (
          <p className="truncate px-1.5 py-1 text-sm font-medium" title={title}>{title}</p>
        )}
        <p className="truncate px-1.5 text-xs text-muted-foreground" title={subtitle}>{subtitle}</p>
        {feed && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 px-1.5">
            <span className="text-xs text-muted-foreground">{formatLastFetched(feed.lastFetchedAt)}</span>
            {feed.failCount >= 3 && (
              <Badge variant="outline" className="gap-1 border-destructive/50 font-normal text-destructive">
                连续失败 {feed.failCount} 次
                {feed.lastError && <span className="max-w-[220px] truncate opacity-70">· {feed.lastError}</span>}
              </Badge>
            )}
          </div>
        )}
      </div>
      {feed ? (
        <>
          <Select
            value={String(feed.intervalMin)}
            onValueChange={value => { if (typeof value === 'string') void updateFeed(feed.id, { intervalMin: Number(value) }); }}
          >
            <SelectTrigger size="sm" className="w-[104px] shrink-0" aria-label={`拉取频率：${feed.title}`}>
              <SelectValue>
                {(value: string | null) => INTERVALS.find(i => i.value === value)?.label ?? '1 小时'}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {INTERVALS.map(interval => (
                <SelectItem key={interval.value} value={interval.value}>{interval.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Switch
            checked={feed.enabled}
            onCheckedChange={enabled => void updateFeed(feed.id, { enabled })}
            aria-label={`启用：${feed.title}`}
            className="mt-1.5 shrink-0"
          />
          <Button
            variant="ghost"
            size="icon"
            className="mt-0.5 size-7 shrink-0 text-muted-foreground hover:text-destructive"
            title="删除订阅源"
            aria-label={`删除：${feed.title}`}
            onClick={() => onDelete?.(feed)}
          >
            <Trash2 className="size-4" />
          </Button>
        </>
      ) : (
        <>
          <Badge variant="outline" className="mt-1 h-5 shrink-0 px-1.5 font-normal text-muted-foreground">
            {entry?.lang === 'zh' ? '中' : 'EN'}
          </Badge>
          <Button variant="outline" size="sm" className="shrink-0" disabled={busy} onClick={onFollow}>
            关注
          </Button>
        </>
      )}
    </div>
  );
}

export function FeedManagerPane({ onOpenInbox }: {
  /** 回收件箱列表（面包屑第一段）。 */
  onOpenInbox: () => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const deleteFeed = useInboxStore(s => s.deleteFeed);
  const followDirectoryFeeds = useInboxStore(s => s.followDirectoryFeeds);

  const directory = useMemo(() => loadFeedDirectory(), []);
  const [keyword, setKeyword] = useState('');
  const [activeId, setActiveId] = useState<string>(IMPORTED_ID);
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Feed | null>(null);

  const { imported } = useMemo(() => splitFeedsByDirectory(feeds, directory), [feeds, directory]);
  const followedFeeds = useMemo(() => new Map(feeds.map(f => [f.url, f])), [feeds]);
  const searching = keyword.trim() !== '';
  const matched = useMemo(() => searchDirectory(directory.categories, keyword), [directory.categories, keyword]);
  const matchedImported = useMemo(() => searchFeeds(imported, keyword), [imported, keyword]);

  // 关键字一变，高亮跟着落到第一个有命中的标签上（原来那个可能已经一条都不剩）。
  useEffect(() => {
    if (!searching) return;
    const hit = matchedImported.length ? IMPORTED_ID : matched[0]?.id;
    if (!hit) return;
    const stillHit = activeId === IMPORTED_ID ? matchedImported.length > 0 : matched.some(c => c.id === activeId);
    if (!stillHit) setActiveId(hit);
  }, [searching, matched, matchedImported, activeId]);

  const activeCategory = activeId === IMPORTED_ID
    ? undefined
    : directory.categories.find(c => c.id === activeId) ?? directory.categories[0];
  // 列表永远只显示当前标签：不搜索时是它的全部源，搜索时是它命中的那几条。
  const importedRows = searching ? matchedImported : imported;
  const directoryRows = activeCategory
    ? (searching ? matched.find(c => c.id === activeCategory.id)?.feeds ?? [] : activeCategory.feeds)
    : [];
  const rowCount = activeCategory ? directoryRows.length : importedRows.length;
  const allFollowed = directoryRows.length > 0 && directoryRows.every(f => followedFeeds.has(f.url));

  const follow = async (list: DirectoryFeed[], quiet: boolean) => {
    const pending = list.filter(feed => !followedFeeds.has(feed.url));
    if (!pending.length || busy) return;
    setBusy(true);
    try {
      const added = await followDirectoryFeeds(pending);
      if (!quiet || added !== 1) toast.success(`已关注 ${added} 个源`);
      else toast.success(`已关注《${pending[0].title}》`);
    } catch (error) {
      toast.error(error instanceof Error ? `关注失败：${error.message}` : '关注失败');
    } finally {
      setBusy(false);
    }
  };

  const exportToFile = async () => {
    if (!isTauri()) return;
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const target = await save({ defaultPath: '闻记订阅源.opml', filters: [{ name: 'OPML', extensions: ['opml'] }] });
      if (!target) return;
      const { writeTextFile } = await import('@tauri-apps/plugin-fs');
      await writeTextFile(target, exportOpml(feeds));
      toast.success('已导出订阅清单');
    } catch (error) {
      toast.error(error instanceof Error ? `导出失败：${error.message}` : '导出失败');
    }
  };

  const confirmDelete = async () => {
    const feed = pendingDelete;
    setPendingDelete(null);
    if (!feed) return;
    await deleteFeed(feed.id);
    toast.success(`已删除《${feed.title}》`);
  };

  return (
    <>
      <div className="mb-3 flex min-h-10 shrink-0 items-center gap-3 py-1">
        <Breadcrumb
          className="flex-1"
          items={[{ label: '收件箱', onClick: onOpenInbox }, { label: '订阅源' }]}
        />
        <Button size="sm" onClick={() => setAddOpen(true)}>添加来源</Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
            OPML<ChevronDown className="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => void exportToFile()}>导出订阅清单</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* 标签行：第一个是自己加的，后面是目录的 7 个分类；搜索时没命中的整个灰掉不可点。 */}
      <div className="mb-3 flex shrink-0 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
          {[
            { id: IMPORTED_ID, label: `我的导入 · ${imported.length}`, disabled: searching && !matchedImported.length },
            ...directory.categories.map(category => ({
              id: category.id,
              label: `${category.title} · ${category.feeds.filter(f => followedFeeds.has(f.url)).length}/${category.feeds.length}`,
              disabled: searching && !(matched.find(c => c.id === category.id)?.feeds.length ?? 0),
            })),
          ].map(chip => (
            <button
              key={chip.id}
              type="button"
              disabled={chip.disabled}
              onClick={() => setActiveId(chip.id)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-40',
                chip.id === activeId && !chip.disabled
                  ? 'border-transparent bg-accent text-accent-foreground'
                  : 'border-border text-muted-foreground hover:bg-accent/50',
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>
        <div className="relative w-[200px] shrink-0">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
            placeholder="搜索名称或说明"
            aria-label="搜索订阅源"
            className="h-8 bg-background pl-8"
          />
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="pr-1 pb-1">
          <div className="mb-2 flex items-center gap-3">
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="shrink-0 text-sm font-medium">{activeCategory?.title ?? '我的导入'}</span>
              <span className="truncate text-xs text-muted-foreground">
                {searching ? `命中 ${rowCount} 个源` : `${rowCount} 个源`}
              </span>
            </div>
            {activeCategory && (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={busy || allFollowed || !directoryRows.length}
                onClick={() => void follow(directoryRows, false)}
              >
                {allFollowed ? '已全部关注' : '关注全部'}
              </Button>
            )}
          </div>

          <Card className="gap-0 overflow-hidden rounded-lg py-0 shadow-none ring-border/40">
            {rowCount ? (
              <div className="divide-y divide-border/40 py-1">
                {activeCategory
                  ? directoryRows.map(entry => (
                    <SourceRow
                      key={entry.url}
                      feed={followedFeeds.get(entry.url)}
                      entry={entry}
                      busy={busy}
                      onFollow={() => void follow([entry], true)}
                      onDelete={setPendingDelete}
                    />
                  ))
                  : importedRows.map(feed => (
                    <SourceRow key={feed.id} feed={feed} editableTitle onDelete={setPendingDelete} />
                  ))}
              </div>
            ) : (
              <p className="px-6 py-10 text-sm text-muted-foreground">
                {searching
                  ? '没有匹配的源，换个词试试。'
                  : '还没有自己导入的源。点右上角「添加来源」粘贴网址或导入 OPML。'}
              </p>
            )}
          </Card>

          {activeCategory && (
            <p className="mt-2 text-xs text-muted-foreground">
              目录随版本更新（{directory.updatedAt}）。「社区维护镜像」指无官方 RSS 的站点由第三方抓取生成。
            </p>
          )}
        </div>
      </ScrollArea>

      <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} />

      <AlertDialog open={!!pendingDelete} onOpenChange={open => { if (!open) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除《{pendingDelete?.title}》？</AlertDialogTitle>
            <AlertDialogDescription>
              同时删除它的所有条目。已经收进资料库的那些不受影响。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void confirmDelete()}>删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
