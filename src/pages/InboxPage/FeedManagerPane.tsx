/**
 * FeedManagerPane — 「发现」页，订阅档右栏的另一种内容；入口是全局侧栏订阅子树末尾的「发现更多源」。
 *
 * 只管「找源、加源」：一行标签是内置精选目录的 7 个分类，默认打开第一个；分类下是卡片网格，只管「订阅 / 取消订阅」。
 * 已订阅的源怎么管（频率、暂停、所在主题、改名、取消订阅）都在订阅表格里（订阅页表格化方案 §11），这里不再有「已订阅」表。
 *
 * 加源的三条入口收进「添加来源」弹窗（见 AddSourceDialog），这里只留导出 OPML。
 */
import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useInboxStore } from '@/stores/inboxStore';
import { exportOpml } from '@/services/feed/opml';
import { loadFeedDirectory, searchDirectory, type DirectoryFeed } from '@/services/feed/directory';
import { isTauri } from '@/services/env';
import { cn } from '@/lib/utils';
import type { Feed } from '@/services/feed/types';
import { AddSourceDialog } from './AddSourceDialog';
import { DeleteFeedDialog } from './DeleteFeedDialog';
import { FeedAvatar } from './FeedAvatar';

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
  const followDirectoryFeeds = useInboxStore(s => s.followDirectoryFeeds);

  const directory = useMemo(() => loadFeedDirectory(), []);
  const [keyword, setKeyword] = useState('');
  const [activeId, setActiveId] = useState<string | undefined>(() => directory.categories[0]?.id);
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Feed | null>(null);

  const followedFeeds = useMemo(() => new Map(feeds.map(f => [f.url, f])), [feeds]);
  const searching = keyword.trim() !== '';
  const matched = useMemo(() => searchDirectory(directory.categories, keyword), [directory.categories, keyword]);

  // 关键字一变，高亮跟着落到第一个有命中的分类上（原来那个可能已经一条都不剩）。
  useEffect(() => {
    if (!searching) return;
    const hit = matched[0]?.id;
    if (hit && !matched.some(c => c.id === activeId)) setActiveId(hit);
  }, [searching, matched, activeId]);

  const activeCategory = directory.categories.find(c => c.id === activeId) ?? directory.categories[0];
  // 列表永远只显示当前分类：不搜索时是它的全部源，搜索时是它命中的那几条。
  const directoryRows = activeCategory
    ? (searching ? matched.find(c => c.id === activeCategory.id)?.feeds ?? [] : activeCategory.feeds)
    : [];
  const allFollowed = directoryRows.length > 0 && directoryRows.every(f => followedFeeds.has(f.url));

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

  return (
    <>
      <div data-tauri-drag-region className="flex min-h-9 shrink-0 items-center gap-3">
        <Breadcrumb
          className="flex-1"
          items={[{ label: '订阅', onClick: onOpenInbox }, { label: '发现' }]}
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

      {/* 分类标签行：搜索时没命中的整个灰掉不可点。 */}
      <div className="mt-3 mb-3 flex shrink-0 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {directory.categories.map(category => {
            const disabled = searching && !(matched.find(c => c.id === category.id)?.feeds.length ?? 0);
            return (
              <button
                key={category.id}
                type="button"
                disabled={disabled}
                onClick={() => setActiveId(category.id)}
                className={chipClass(category.id === activeCategory?.id && !disabled)}
              >
                {category.title}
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
          {activeCategory && (
            <>
              <div className="mb-2 flex items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{activeCategory.title}</span>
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
            </>
          )}
        </div>
      </ScrollArea>

      <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} />

      <DeleteFeedDialog feeds={pendingDelete ? [pendingDelete] : []} onClose={() => setPendingDelete(null)} />
    </>
  );
}
