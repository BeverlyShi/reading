/**
 * FeedManagerPane — 「发现」页，订阅档右栏的另一种内容；入口是全局侧栏订阅子树末尾的「发现更多源」。
 *
 * 订阅页已没有自己的左栏，所以加源和管源都在这一屏：一行标签打头是「已订阅」，后面是内置精选目录的 7 个分类，
 * 默认打开第一个分类。分类下是卡片网格，只管「订阅 / 取消订阅」；已有源的频率、启用、文件夹、改名都在
 * 「已订阅」那张表里做，自己加的源（不在目录里）在表里标「自行添加」。
 *
 * 表格的列宽由表头与行共用一份常量钉死。加源的三条入口收进「添加来源」弹窗（见 AddSourceDialog），这里只留导出 OPML。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronDown, MoreHorizontal, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Switch } from '@/components/ui/switch';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useInboxStore } from '@/stores/inboxStore';
import { exportOpml } from '@/services/feed/opml';
import { loadFeedDirectory, searchDirectory, type DirectoryFeed } from '@/services/feed/directory';
import { formatFetchedAt } from '@/services/feed/formatTime';
import { isTauri } from '@/services/env';
import { cn } from '@/lib/utils';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { AddSourceDialog } from './AddSourceDialog';
import { DeleteFeedDialog } from './DeleteFeedDialog';
import { FeedAvatar } from './InboxItemRow';

/** 频率的四档（技术方案 §六）：值是 interval_min，直接落库；「已订阅」表格的频率下拉用这份。 */
export const INTERVALS: Array<{ value: string; label: string }> = [
  { value: '15', label: '15 分钟' },
  { value: '60', label: '1 小时' },
  { value: '360', label: '6 小时' },
  { value: '1440', label: '1 天' },
];

/** 第一个标签「已订阅」的 id：内置目录的分类 id 都是英文短语，不会撞上。 */
const FOLLOWED_ID = 'followed';

/** 文件夹下拉里「未归类」的值：Select 的值得是字符串，落库时换回 null。 */
const UNFILED = '__unfiled__';

/** 表格各列的宽度，表头与行共用一份，免得对不齐。 */
const COL_FOLDER = 'w-[128px]';
const COL_INTERVAL = 'w-[104px]';
const COL_FETCHED = 'w-[120px]';
const COL_SWITCH = 'w-10';
const COL_MENU = 'w-7';

/** 已订阅的源按名称、说明和地址过滤，与目录那边的 searchDirectory 同一套判定（大小写不敏感）。 */
function searchFeeds(feeds: Feed[], keyword: string, descOf: (url: string) => string | undefined): Feed[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return feeds;
  return feeds.filter(feed =>
    feed.title.toLowerCase().includes(needle) ||
    (descOf(feed.url) ?? '').toLowerCase().includes(needle) ||
    feed.url.toLowerCase().includes(needle));
}

/** 目录里还没订阅的源没进库，也就没有图标，只能拿标题首字撑住——与 FeedAvatar 的占位同款。 */
function SourceAvatar({ feed, title, className }: { feed?: Feed; title: string; className?: string }) {
  const shape = cn('size-7 rounded-lg', className);
  if (feed) return <FeedAvatar feed={feed} className={shape} />;
  return (
    <span
      aria-hidden="true"
      className={cn(shape, 'flex shrink-0 items-center justify-center bg-muted text-[11px] font-medium text-muted-foreground')}
    >
      {title.trim().charAt(0) || '?'}
    </span>
  );
}

/** 「已订阅」表格的表头。 */
function TableHeader() {
  return (
    <div className="flex items-center gap-4 border-b bg-muted/40 px-4 py-2.5 text-[11px] font-medium text-muted-foreground">
      <span className="min-w-0 flex-1">源</span>
      <span className={COL_FOLDER}>文件夹</span>
      <span className={COL_INTERVAL}>拉取频率</span>
      <span className={COL_FETCHED}>最近拉取</span>
      <span className={cn(COL_SWITCH, 'text-right')}>启用</span>
      <span className={COL_MENU} />
    </div>
  );
}

/** 名字就地改：菜单点「重命名」才把标题换成输入框，回车或失焦落库，Esc 原样退回。 */
function RenameInput({ feed, onDone }: { feed: Feed; onDone: () => void }) {
  const updateFeed = useInboxStore(s => s.updateFeed);
  const [draft, setDraft] = useState(feed.title);
  const cancelled = useRef(false);

  const commit = () => {
    if (cancelled.current) return;
    const next = draft.trim();
    if (next && next !== feed.title) void updateFeed(feed.id, { title: next });
    onDone();
  };

  return (
    <Input
      autoFocus
      value={draft}
      onChange={e => setDraft(e.target.value)}
      onFocus={e => e.currentTarget.select()}
      onBlur={commit}
      onKeyDown={e => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') { cancelled.current = true; onDone(); }
      }}
      aria-label={`订阅源名称：${feed.title}`}
      className="h-7 bg-background px-1.5 text-sm font-medium"
    />
  );
}

/** 已订阅的一行：文件夹、频率、开关、⋯ 都就地做完；origin 是第二行小字（目录分类名或「自行添加」）。 */
function FollowedRow({ feed, origin, folders, onDelete }: {
  feed: Feed;
  origin: string;
  folders: FeedFolder[];
  onDelete: (feed: Feed) => void;
}) {
  const updateFeed = useInboxStore(s => s.updateFeed);
  const markFeedSeen = useInboxStore(s => s.markFeedSeen);
  const moveFeedToFolder = useInboxStore(s => s.moveFeedToFolder);
  const [renaming, setRenaming] = useState(false);
  const failed = feed.failCount > 0;
  // 指向已删文件夹的按未归类显示，与侧栏同一口径。
  const folderValue = feed.folderId && folders.some(f => f.id === feed.folderId) ? feed.folderId : UNFILED;

  return (
    <div
      className={cn(
        'flex items-center gap-4 border-b px-4 py-3 last:border-b-0',
        failed && 'bg-destructive/5',
        !feed.enabled && 'opacity-60',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <SourceAvatar feed={feed} title={feed.title} />
        <div className="min-w-0 flex-1">
          {renaming ? (
            <RenameInput feed={feed} onDone={() => setRenaming(false)} />
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <p className="truncate text-sm font-medium" title={feed.title}>{feed.title}</p>
              {failed && (
                <span className="flex h-[18px] shrink-0 items-center gap-1 rounded-full bg-destructive/10 px-1.5 text-[11px] font-medium text-destructive">
                  <AlertCircle className="size-3" />
                  连续失败 {feed.failCount} 次
                </span>
              )}
            </div>
          )}
          <p className="truncate text-xs text-muted-foreground" title={feed.url}>
            {origin}{feed.lastError && ` · ${feed.lastError}`}
          </p>
        </div>
      </div>

      <Select
        value={folderValue}
        onValueChange={value => {
          if (typeof value !== 'string' || value === folderValue) return;
          void moveFeedToFolder(feed.id, value === UNFILED ? null : value);
        }}
      >
        <SelectTrigger size="sm" className={cn(COL_FOLDER, 'shrink-0')} aria-label={`文件夹：${feed.title}`}>
          <SelectValue>
            {(value: string | null) => folders.find(f => f.id === value)?.name ?? '未归类'}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={UNFILED}>未归类</SelectItem>
          {folders.map(folder => (
            <SelectItem key={folder.id} value={folder.id}>{folder.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={String(feed.intervalMin)}
        onValueChange={value => { if (typeof value === 'string') void updateFeed(feed.id, { intervalMin: Number(value) }); }}
      >
        <SelectTrigger size="sm" className={cn(COL_INTERVAL, 'shrink-0')} aria-label={`拉取频率：${feed.title}`}>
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

      <span
        className={cn(
          COL_FETCHED, 'shrink-0 truncate text-[13px]',
          feed.lastError ? 'font-medium text-destructive' : 'text-muted-foreground',
        )}
      >
        {formatFetchedAt(feed.lastFetchedAt)}{feed.lastError && ' 失败'}
      </span>

      <div className={cn(COL_SWITCH, 'flex shrink-0 justify-end')}>
        <Switch
          checked={feed.enabled}
          onCheckedChange={enabled => void updateFeed(feed.id, { enabled })}
          aria-label={`启用：${feed.title}`}
        />
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger
          render={(
            <Button
              variant="ghost"
              size="icon"
              className={cn(COL_MENU, 'size-7 shrink-0 text-muted-foreground')}
              title="更多操作"
              aria-label={`更多操作：${feed.title}`}
            />
          )}
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setRenaming(true)}>重命名</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void markFeedSeen(feed.id)}>全部标记已看</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => onDelete(feed)}>取消订阅</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** 目录分类下的一张卡：未订阅给「+ 订阅」，已订阅给「✓ 已订阅」，点它走取消订阅确认。 */
function DirectoryCard({ entry, feed, busy, onFollow, onUnfollow }: {
  entry: DirectoryFeed;
  feed?: Feed;
  busy?: boolean;
  onFollow: () => void;
  onUnfollow: (feed: Feed) => void;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-card p-3.5">
      <SourceAvatar feed={feed} title={entry.title} className="size-9" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={entry.title}>{entry.title}</p>
        <p className="line-clamp-2 text-xs text-muted-foreground" title={entry.desc}>{entry.desc}</p>
      </div>
      {feed ? (
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          aria-label={`已订阅：${entry.title}`}
          onClick={() => onUnfollow(feed)}
        >
          <Check />已订阅
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={busy}
          aria-label={`订阅：${entry.title}`}
          onClick={onFollow}
        >
          <Plus />订阅
        </Button>
      )}
    </div>
  );
}

export function FeedManagerPane({ onOpenInbox }: {
  /** 回订阅列表（面包屑第一段）。 */
  onOpenInbox: () => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const folders = useInboxStore(s => s.folders);
  const followDirectoryFeeds = useInboxStore(s => s.followDirectoryFeeds);

  const directory = useMemo(() => loadFeedDirectory(), []);
  const [keyword, setKeyword] = useState('');
  const [activeId, setActiveId] = useState<string>(() => directory.categories[0]?.id ?? FOLLOWED_ID);
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Feed | null>(null);

  /** 目录地址 → 所属分类名与说明：表格第二行小字、已订阅的搜索都查它。同一地址出现在多个分类时取第一个。 */
  const directoryByUrl = useMemo(() => {
    const map = new Map<string, { category: string; desc: string }>();
    for (const category of directory.categories) {
      for (const entry of category.feeds) {
        if (!map.has(entry.url)) map.set(entry.url, { category: category.title, desc: entry.desc });
      }
    }
    return map;
  }, [directory]);
  const followedFeeds = useMemo(() => new Map(feeds.map(f => [f.url, f])), [feeds]);
  const enabledCount = feeds.filter(f => f.enabled).length;
  const searching = keyword.trim() !== '';
  const matched = useMemo(() => searchDirectory(directory.categories, keyword), [directory.categories, keyword]);
  const matchedFollowed = useMemo(
    () => searchFeeds(feeds, keyword, url => directoryByUrl.get(url)?.desc),
    [feeds, keyword, directoryByUrl],
  );

  // 关键字一变，高亮跟着落到第一个有命中的标签上（原来那个可能已经一条都不剩）。
  useEffect(() => {
    if (!searching) return;
    const hit = matchedFollowed.length ? FOLLOWED_ID : matched[0]?.id;
    if (!hit) return;
    const stillHit = activeId === FOLLOWED_ID ? matchedFollowed.length > 0 : matched.some(c => c.id === activeId);
    if (!stillHit) setActiveId(hit);
  }, [searching, matched, matchedFollowed, activeId]);

  const activeCategory = activeId === FOLLOWED_ID
    ? undefined
    : directory.categories.find(c => c.id === activeId) ?? directory.categories[0];
  // 列表永远只显示当前标签：不搜索时是它的全部源，搜索时是它命中的那几条。
  const followedRows = searching ? matchedFollowed : feeds;
  const directoryRows = activeCategory
    ? (searching ? matched.find(c => c.id === activeCategory.id)?.feeds ?? [] : activeCategory.feeds)
    : [];
  const allFollowed = directoryRows.length > 0 && directoryRows.every(f => followedFeeds.has(f.url));
  const followedEnabled = followedRows.filter(f => f.enabled).length;

  const follow = async (list: DirectoryFeed[], quiet: boolean) => {
    const pending = list.filter(feed => !followedFeeds.has(feed.url));
    if (!pending.length || busy) return;
    setBusy(true);
    try {
      const added = await followDirectoryFeeds(pending);
      if (!quiet || added !== 1) toast.success(`已订阅 ${added} 个源`);
      else toast.success(`已订阅《${pending[0].title}》`);
    } catch (error) {
      toast.error(error instanceof Error ? `订阅失败：${error.message}` : '订阅失败');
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
      await writeTextFile(target, exportOpml(feeds, useInboxStore.getState().folders));
      toast.success('已导出订阅清单');
    } catch (error) {
      toast.error(error instanceof Error ? `导出失败：${error.message}` : '导出失败');
    }
  };

  const chipClass = (active: boolean) => cn(
    'flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-40',
    active
      ? 'border-transparent bg-accent text-accent-foreground'
      : 'border-border text-muted-foreground hover:bg-accent/50',
  );
  const followedDisabled = searching && !matchedFollowed.length;

  return (
    <>
      <div data-tauri-drag-region className="flex min-h-9 shrink-0 items-center gap-3">
        <Breadcrumb
          className="flex-1"
          items={[{ label: '订阅', onClick: onOpenInbox }, { label: '发现' }]}
          suffix={(
            <Badge variant="secondary" className="ml-1 shrink-0 font-normal text-muted-foreground">
              已订阅 {feeds.length} 个源 · {enabledCount} 个启用
            </Badge>
          )}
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
      <p className="mt-1 mb-3 shrink-0 text-[13px] text-muted-foreground">
        从精选目录里挑，或点「添加来源」粘贴网站地址，自动识别 RSS / Atom / JSON Feed；需要登录态的平台可走 rsshub:// 路由。
      </p>

      {/* 标签行：第一个是全部已订阅，竖线后是目录的 7 个分类；搜索时没命中的整个灰掉不可点。 */}
      <div className="mb-3 flex shrink-0 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={followedDisabled}
            onClick={() => setActiveId(FOLLOWED_ID)}
            className={chipClass(activeId === FOLLOWED_ID && !followedDisabled)}
          >
            <Check className="size-3" />
            已订阅 · {feeds.length}
          </button>
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
          {directory.categories.map(category => {
            const disabled = searching && !(matched.find(c => c.id === category.id)?.feeds.length ?? 0);
            return (
              <button
                key={category.id}
                type="button"
                disabled={disabled}
                onClick={() => setActiveId(category.id)}
                className={chipClass(category.id === activeId && !disabled)}
              >
                {category.title} · {category.feeds.filter(f => followedFeeds.has(f.url)).length}/{category.feeds.length}
              </button>
            );
          })}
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
          {activeCategory ? (
            <>
              <div className="mb-2 flex items-center gap-3">
                <div className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="shrink-0 text-sm font-medium">{activeCategory.title}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {searching
                      ? `命中 ${directoryRows.length} 个源`
                      : `已订阅 ${activeCategory.feeds.filter(f => followedFeeds.has(f.url)).length} / ${activeCategory.feeds.length}`}
                  </span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  disabled={busy || allFollowed || !directoryRows.length}
                  onClick={() => void follow(directoryRows, false)}
                >
                  {allFollowed ? '已全部订阅' : '全部订阅'}
                </Button>
              </div>

              {directoryRows.length ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
                  {directoryRows.map(entry => (
                    <DirectoryCard
                      key={entry.url}
                      entry={entry}
                      feed={followedFeeds.get(entry.url)}
                      busy={busy}
                      onFollow={() => void follow([entry], true)}
                      onUnfollow={setPendingDelete}
                    />
                  ))}
                </div>
              ) : (
                <p className="rounded-xl border bg-card px-6 py-10 text-sm text-muted-foreground">没有匹配的源，换个词试试。</p>
              )}

              <p className="mt-2 text-xs text-muted-foreground">
                目录随版本更新（{directory.updatedAt}）。「社区维护镜像」指无官方 RSS 的站点由第三方抓取生成。
              </p>
            </>
          ) : (
            <>
              <div className="mb-2 flex items-baseline gap-3">
                <div className="flex shrink-0 items-baseline gap-2">
                  <span className="text-sm font-medium">已订阅</span>
                  <span className="text-xs text-muted-foreground">
                    {searching ? `命中 ${followedRows.length} 个源` : `${followedRows.length} 个源 · ${followedEnabled} 个启用`}
                  </span>
                </div>
                <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">
                  改「文件夹」左侧栏立刻跟着变；停用的源不再拉取，也不出现在侧栏。
                </span>
              </div>

              <div className="overflow-hidden rounded-xl border bg-card">
                <TableHeader />
                {followedRows.length ? (
                  followedRows.map(feed => (
                    <FollowedRow
                      key={feed.id}
                      feed={feed}
                      origin={directoryByUrl.get(feed.url)?.category ?? '自行添加'}
                      folders={folders}
                      onDelete={setPendingDelete}
                    />
                  ))
                ) : (
                  <p className="px-6 py-10 text-sm text-muted-foreground">
                    {searching
                      ? '没有匹配的源，换个词试试。'
                      : '还没有订阅任何源。从精选分类里挑，或点右上角「添加来源」。'}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </ScrollArea>

      <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} />

      <DeleteFeedDialog feed={pendingDelete} onClose={() => setPendingDelete(null)} />
    </>
  );
}
