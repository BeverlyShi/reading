/**
 * FeedManagerPane — 「发现」页，订阅档右栏的另一种内容；入口是全局侧栏订阅子树末尾的「发现更多源」。
 *
 * 只管「找源、加源」：一行标签是内置精选目录的各个分类，默认打开第一个；分类下是卡片网格，只管「订阅 / 取消订阅」。
 * 搜索框旁可按语言（全部 / 中文 / 英文）和标记（隐藏付费墙 / 高频 / 公众号）过滤；卡片上低调地标出源的标记。
 * 已订阅的源怎么管（频率、暂停、所在主题、改名、取消订阅）都在订阅表格里（订阅页表格化方案 §11），这里不再有「已订阅」表。
 *
 * 加源的三条入口收进「添加来源」弹窗（见 AddSourceDialog），这里只留导出 OPML。
 */
import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ListFilter, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useInboxStore } from '@/stores/inboxStore';
import { exportOpml } from '@/services/feed/opml';
import {
  filterDirectory, loadFeedDirectory,
  type DirectoryFeed, type DirectoryFeedTag, type HideableFeedTag,
} from '@/services/feed/directory';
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

const TAG_INFO: Record<DirectoryFeedTag, { label: string; hint: string }> = {
  paywall: { label: '付费墙', hint: '全文需要订阅该媒体' },
  frequent: { label: '高频', hint: '每周超过 50 篇，会占满收件箱' },
  wechat: { label: '公众号', hint: '经第三方服务转成 RSS，服务停了会失效' },
  guarded: { label: '可能拉不到', hint: '站点开着人机验证，部分网络下拉取会失败' },
  unverified: { label: '未验证', hint: '收录时没能连上，现状未确认' },
};

const LANG_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英文' },
] as const;
type LangFilter = typeof LANG_OPTIONS[number]['value'];

const HIDE_OPTIONS: { tag: HideableFeedTag; label: string }[] = [
  { tag: 'paywall', label: '隐藏付费墙' },
  { tag: 'frequent', label: '隐藏高频' },
  { tag: 'wechat', label: '隐藏公众号' },
];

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
        {entry.tags?.length ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {entry.tags.map(tag => (
              <span
                key={tag}
                title={TAG_INFO[tag].hint}
                className="rounded border px-1 text-[10px] leading-4 text-muted-foreground"
              >
                {TAG_INFO[tag].label}
              </span>
            ))}
          </div>
        ) : null}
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
  const [lang, setLang] = useState<LangFilter>('all');
  const [hidden, setHidden] = useState<ReadonlySet<HideableFeedTag>>(() => new Set());
  const [activeId, setActiveId] = useState<string | undefined>(() => directory.categories[0]?.id);
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Feed | null>(null);

  const followedFeeds = useMemo(() => new Map(feeds.map(f => [f.url, f])), [feeds]);
  const filtering = keyword.trim() !== '' || lang !== 'all' || hidden.size > 0;
  const matched = useMemo(
    () => filterDirectory(directory.categories, { keyword, lang, hide: hidden }),
    [directory.categories, keyword, lang, hidden],
  );

  // 过滤条件一变，高亮跟着落到第一个有结果的分类上（原来那个可能已经一条都不剩）。
  useEffect(() => {
    if (!filtering) return;
    const hit = matched[0]?.id;
    if (hit && !matched.some(c => c.id === activeId)) setActiveId(hit);
  }, [filtering, matched, activeId]);

  const toggleHidden = (tag: HideableFeedTag, checked: boolean) => setHidden(prev => {
    const next = new Set(prev);
    if (checked) next.add(tag);
    else next.delete(tag);
    return next;
  });

  const activeCategory = directory.categories.find(c => c.id === activeId) ?? directory.categories[0];
  // 列表永远只显示当前分类：不过滤时是它的全部源，过滤时是它剩下的那几条。
  const directoryRows = activeCategory
    ? (filtering ? matched.find(c => c.id === activeCategory.id)?.feeds ?? [] : activeCategory.feeds)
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

      {/* 分类标签行：过滤后一条不剩的整个灰掉不可点。 */}
      <div className="mt-3 mb-3 flex shrink-0 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {directory.categories.map(category => {
            const disabled = filtering && !(matched.find(c => c.id === category.id)?.feeds.length ?? 0);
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
        <div className="flex shrink-0 items-center gap-0.5 rounded-full border p-0.5" role="group" aria-label="语言">
          {LANG_OPTIONS.map(option => (
            <button
              key={option.value}
              type="button"
              aria-pressed={lang === option.value}
              onClick={() => setLang(option.value)}
              className={cn(
                'rounded-full px-2.5 py-0.5 text-xs transition-colors',
                lang === option.value ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<button type="button" className={cn(chipClass(hidden.size > 0), 'shrink-0')} />}
          >
            <ListFilter className="size-3.5" />筛选
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-[144px]">
            {HIDE_OPTIONS.map(option => (
              <DropdownMenuCheckboxItem
                key={option.tag}
                checked={hidden.has(option.tag)}
                onCheckedChange={checked => toggleHidden(option.tag, checked)}
              >
                {option.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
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
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{activeCategory.title}</p>
                  {activeCategory.desc && (
                    <p className="truncate text-xs text-muted-foreground">{activeCategory.desc}</p>
                  )}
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
                <p className="rounded-xl border bg-card px-6 py-10 text-sm text-muted-foreground">没有符合条件的源，换个条件试试。</p>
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
