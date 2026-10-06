/**
 * FeedManagerPane — 订阅源管理，订阅档右栏的另一种内容（批六）。
 *
 * 与列表视图共用左栏和右栏容器：点「管理订阅源」只换右边这一块，左栏那份源清单始终在。
 * 一行标签把两拨源摆平：「我的导入」是自己贴进来的，后面 7 个是内置精选目录的分类；
 * 已关注的行不论出身，右边都是同一套控件（频率、最近拉取、开关、⋯），未关注的只有一个「关注」。
 *
 * 列表是一张表：表头钉死四列的宽度，所有标签共用同一张卡片，所以来回切标签时列不会跳。
 * 加源的三条入口收进「添加来源」弹窗（见 AddSourceDialog），这里只留导出 OPML。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, MoreHorizontal, Search } from 'lucide-react';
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
import {
  loadFeedDirectory, searchDirectory, splitFeedsByDirectory, type DirectoryFeed,
} from '@/services/feed/directory';
import { formatFetchedAt } from '@/services/feed/formatTime';
import { isTauri } from '@/services/env';
import { cn } from '@/lib/utils';
import type { Feed } from '@/services/feed/types';
import { AddSourceDialog } from './AddSourceDialog';
import { DeleteFeedDialog } from './DeleteFeedDialog';
import { FeedAvatar } from './InboxItemRow';

/** 频率的四档（技术方案 §六）：值是 interval_min，直接落库；左栏那个设置面板也用这份。 */
export const INTERVALS: Array<{ value: string; label: string }> = [
  { value: '15', label: '15 分钟' },
  { value: '60', label: '1 小时' },
  { value: '360', label: '6 小时' },
  { value: '1440', label: '1 天' },
];

/** 第一个标签的 id：内置目录的分类 id 都是英文短语，不会撞上。 */
const IMPORTED_ID = 'imported';

/** 表格四列的宽度，表头与两种行形态共用一份，免得对不齐。 */
const COL_INTERVAL = 'w-[116px]';
const COL_FETCHED = 'w-[148px]';
const COL_SWITCH = 'w-14';
const COL_MENU = 'w-7';
/** 未关注行把「频率 + 最近拉取」并成一格（116 + gap 16 + 148），把「开关 + ⋯」并成一格（56 + 16 + 28）。 */
const COL_MERGED_MIDDLE = 'w-[280px]';
const COL_MERGED_ACTION = 'w-[100px]';

/** 自己加的源按名字和地址过滤，与目录那边的 searchDirectory 同一套判定（大小写不敏感）。 */
function searchFeeds(feeds: Feed[], keyword: string): Feed[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return feeds;
  return feeds.filter(feed =>
    feed.title.toLowerCase().includes(needle) || feed.url.toLowerCase().includes(needle));
}

/** 目录里还没关注的源没进库，也就没有图标，只能拿标题首字撑住——与 FeedAvatar 的占位同款。 */
function SourceAvatar({ feed, title }: { feed?: Feed; title: string }) {
  const shape = 'size-7 rounded-lg';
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

/** 表头：目录分类下就算整列都是未关注的行，表头照旧摆着，切标签时列不动。 */
function TableHeader() {
  return (
    <div className="flex items-center gap-4 border-b bg-muted/40 px-4 py-2.5 text-[11px] font-medium text-muted-foreground">
      <span className="min-w-0 flex-1">源</span>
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

/** 已关注的一行：频率、开关、⋯ 都就地做完；目录里的行删掉就等于取消关注。 */
function FollowedRow({ feed, onDelete }: { feed: Feed; onDelete: (feed: Feed) => void }) {
  const updateFeed = useInboxStore(s => s.updateFeed);
  const markFeedSeen = useInboxStore(s => s.markFeedSeen);
  const [renaming, setRenaming] = useState(false);
  const failed = feed.failCount > 0;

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
            {feed.url}{feed.lastError && ` · ${feed.lastError}`}
          </p>
        </div>
      </div>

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
          <DropdownMenuItem variant="destructive" onClick={() => onDelete(feed)}>移除关注</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** 目录里还没关注的一行：中间两列并成一格摆语言，右边只有一个「关注」。 */
function UnfollowedRow({ entry, busy, onFollow }: {
  entry: DirectoryFeed;
  busy?: boolean;
  onFollow: () => void;
}) {
  return (
    <div className="flex items-center gap-4 border-b px-4 py-3 last:border-b-0">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <SourceAvatar title={entry.title} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={entry.title}>{entry.title}</p>
          <p className="truncate text-xs text-muted-foreground" title={entry.desc}>{entry.desc}</p>
        </div>
      </div>
      <div className={cn(COL_MERGED_MIDDLE, 'flex shrink-0 justify-end')}>
        <Badge variant="outline" className="px-1.5 font-normal text-muted-foreground">
          {entry.lang === 'zh' ? '中' : 'EN'}
        </Badge>
      </div>
      <div className={cn(COL_MERGED_ACTION, 'flex shrink-0 justify-end')}>
        <Button variant="outline" size="sm" disabled={busy} onClick={onFollow}>关注</Button>
      </div>
    </div>
  );
}

export function FeedManagerPane({ onOpenInbox }: {
  /** 回订阅列表（面包屑第一段）。 */
  onOpenInbox: () => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const followDirectoryFeeds = useInboxStore(s => s.followDirectoryFeeds);

  const directory = useMemo(() => loadFeedDirectory(), []);
  const [keyword, setKeyword] = useState('');
  const [activeId, setActiveId] = useState<string>(IMPORTED_ID);
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Feed | null>(null);

  const { imported } = useMemo(() => splitFeedsByDirectory(feeds, directory), [feeds, directory]);
  const followedFeeds = useMemo(() => new Map(feeds.map(f => [f.url, f])), [feeds]);
  const enabledCount = feeds.filter(f => f.enabled).length;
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
  const importedEnabled = importedRows.filter(f => f.enabled).length;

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
      await writeTextFile(target, exportOpml(feeds, useInboxStore.getState().folders));
      toast.success('已导出订阅清单');
    } catch (error) {
      toast.error(error instanceof Error ? `导出失败：${error.message}` : '导出失败');
    }
  };

  return (
    <>
      <div data-tauri-drag-region className="flex min-h-9 shrink-0 items-center gap-3">
        <Breadcrumb
          className="flex-1"
          items={[{ label: '订阅', onClick: onOpenInbox }, { label: '订阅源' }]}
          suffix={(
            <Badge variant="secondary" className="ml-1 shrink-0 font-normal text-muted-foreground">
              {feeds.length} 个源 · {enabledCount} 个启用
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
        支持源站自带的 RSS / Atom / JSON Feed，贴网站首页会自动发现；需要登录态的平台可走 rsshub:// 路由。
      </p>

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
                {!activeCategory && ` · ${importedEnabled} 个启用`}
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

          <div className="overflow-hidden rounded-xl border bg-card">
            <TableHeader />
            {rowCount ? (
              activeCategory
                ? directoryRows.map(entry => {
                  const feed = followedFeeds.get(entry.url);
                  return feed
                    ? <FollowedRow key={entry.url} feed={feed} onDelete={setPendingDelete} />
                    : (
                      <UnfollowedRow
                        key={entry.url}
                        entry={entry}
                        busy={busy}
                        onFollow={() => void follow([entry], true)}
                      />
                    );
                })
                : importedRows.map(feed => (
                  <FollowedRow key={feed.id} feed={feed} onDelete={setPendingDelete} />
                ))
            ) : (
              <p className="px-6 py-10 text-sm text-muted-foreground">
                {searching
                  ? '没有匹配的源，换个词试试。'
                  : '还没有自己导入的源。点右上角「添加来源」粘贴网址或导入 OPML。'}
              </p>
            )}
          </div>

          {activeCategory && (
            <p className="mt-2 text-xs text-muted-foreground">
              目录随版本更新（{directory.updatedAt}）。「社区维护镜像」指无官方 RSS 的站点由第三方抓取生成。
            </p>
          )}
        </div>
      </ScrollArea>

      <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} />

      <DeleteFeedDialog feed={pendingDelete} onClose={() => setPendingDelete(null)} />
    </>
  );
}
