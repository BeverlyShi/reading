/**
 * FeedDirectoryDialog — 内置精选订阅目录（批五）。
 *
 * 从零开始的用户面对一个空的收件箱不知道订什么，所以随 app 带一份静态目录（7 个分类、128 个源），
 * 一键关注单个源或整个分类。目录不联网、不更新，活性由发版前的 `pnpm feeds:verify` 兜住。
 *
 * 关注走的是 OPML 导入那条路（重复跳过、新增立刻拉一轮），所以「已关注」判断只看 url 是否在库里。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useInboxStore } from '@/stores/inboxStore';
import { loadFeedDirectory, searchDirectory, type DirectoryFeed } from '@/services/feed/directory';
import { cn } from '@/lib/utils';

/** 窄到这个宽度以下，左栏分类改成顶部横向 chips——两栏挤在一起谁也读不了。 */
const NARROW_BREAKPOINT = 720;

function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${NARROW_BREAKPOINT - 1}px)`);
    const onChange = () => { setNarrow(window.innerWidth < NARROW_BREAKPOINT); };
    mql.addEventListener('change', onChange);
    onChange();
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

function LangTag({ lang }: { lang: DirectoryFeed['lang'] }) {
  return (
    <Badge variant="outline" className="h-4 shrink-0 px-1.5 font-normal text-muted-foreground">
      {lang === 'zh' ? '中' : 'EN'}
    </Badge>
  );
}

function DirectoryRow({ feed, categoryTitle, followed, busy, onFollow, rowRef }: {
  feed: DirectoryFeed;
  /** 搜索态下每行前面带一行分类名小字；分类视图里不带。 */
  categoryTitle?: string;
  followed: boolean;
  busy: boolean;
  onFollow: () => void;
  rowRef?: (el: HTMLDivElement | null) => void;
}) {
  return (
    <div ref={rowRef} className="flex items-start gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        {categoryTitle && (
          <p className="mb-0.5 text-[0.7rem] text-muted-foreground/70">{categoryTitle}</p>
        )}
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium" title={feed.title}>{feed.title}</span>
          <LangTag lang={feed.lang} />
        </div>
        <p className="mt-0.5 truncate text-xs text-muted-foreground" title={feed.url}>{feed.desc}</p>
      </div>
      {followed ? (
        <Button variant="ghost" size="sm" disabled className="shrink-0 text-muted-foreground">
          <Check />已关注
        </Button>
      ) : (
        <Button variant="outline" size="sm" className="shrink-0" disabled={busy} onClick={onFollow}>
          关注
        </Button>
      )}
    </div>
  );
}

export function FeedDirectoryDialog({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const followDirectoryFeeds = useInboxStore(s => s.followDirectoryFeeds);
  const narrow = useIsNarrow();

  const directory = useMemo(() => loadFeedDirectory(), []);
  const [keyword, setKeyword] = useState('');
  const [activeId, setActiveId] = useState(directory.categories[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  // 搜索态下点左栏分类＝把扁平结果滚到那一段，所以要记住每个分类的第一行。
  const anchors = useRef(new Map<string, HTMLDivElement>());

  const followedUrls = useMemo(() => new Set(feeds.map(f => f.url)), [feeds]);
  const searching = keyword.trim() !== '';
  const matched = useMemo(
    () => searchDirectory(directory.categories, keyword),
    [directory.categories, keyword],
  );

  // 关键字一变，高亮跟着落到第一个有命中的分类上（原来那个可能已经一条都不剩）。
  useEffect(() => {
    if (!matched.length) return;
    if (!matched.some(c => c.id === activeId)) setActiveId(matched[0].id);
  }, [matched, activeId]);

  const activeCategory = directory.categories.find(c => c.id === activeId) ?? directory.categories[0];
  const flatRows = matched.flatMap(category =>
    category.feeds.map((feed, index) => ({ feed, category, first: index === 0 })),
  );

  const follow = async (list: DirectoryFeed[], quiet: boolean) => {
    const pending = list.filter(feed => !followedUrls.has(feed.url));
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

  const selectCategory = (id: string) => {
    setActiveId(id);
    if (searching) anchors.current.get(id)?.scrollIntoView({ block: 'start' });
  };

  // 左栏（窄屏是顶部 chips）：分类名 + 「已关注 x / 总数」；搜索态下没命中的分类灰掉不可点。
  const categoryList = directory.categories.map(category => {
    const hits = matched.find(c => c.id === category.id)?.feeds.length ?? 0;
    const followedCount = category.feeds.filter(f => followedUrls.has(f.url)).length;
    const disabled = searching && hits === 0;
    return (
      <button
        key={category.id}
        type="button"
        disabled={disabled}
        onClick={() => selectCategory(category.id)}
        className={cn(
          'rounded-md px-2.5 py-1.5 text-left transition-colors disabled:opacity-40',
          narrow ? 'shrink-0 whitespace-nowrap' : 'w-full',
          category.id === activeId && !disabled ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
        )}
      >
        <span className="block truncate text-sm">{category.title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          已关注 {followedCount} / {category.feeds.length}
        </span>
      </button>
    );
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[640px] max-h-[85vh] w-full max-w-[880px] flex-col gap-3 sm:max-w-[880px]">
        <DialogHeader>
          <DialogTitle>精选目录</DialogTitle>
          <DialogDescription>
            随版本内置的 {directory.categories.reduce((n, c) => n + c.feeds.length, 0)} 个源，挑一个关注，或者整类一起关注。
          </DialogDescription>
        </DialogHeader>

        <div className="relative shrink-0">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
            placeholder="搜索名称或说明"
            aria-label="搜索精选目录"
            className="h-9 bg-background pl-8"
          />
        </div>

        <div className={cn('flex min-h-0 flex-1 gap-3', narrow && 'flex-col')}>
          {narrow ? (
            <ScrollArea className="shrink-0">
              <div className="flex gap-1.5 pb-1.5">{categoryList}</div>
            </ScrollArea>
          ) : (
            <ScrollArea className="min-h-0 w-[188px] shrink-0">
              <div className="flex flex-col gap-0.5 pr-2">{categoryList}</div>
            </ScrollArea>
          )}

          <div className="flex min-h-0 flex-1 flex-col rounded-lg ring-1 ring-border/40">
            <div className="flex shrink-0 items-center gap-2 border-b border-border/40 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {searching ? `搜索结果 ${flatRows.length} 个` : activeCategory?.title}
              </span>
              {!searching && activeCategory && (
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  disabled={busy || activeCategory.feeds.every(f => followedUrls.has(f.url))}
                  onClick={() => void follow(activeCategory.feeds, false)}
                >
                  关注全部
                </Button>
              )}
            </div>
            <ScrollArea className="min-h-0 flex-1">
              {searching ? (
                flatRows.length ? (
                  <div className="divide-y divide-border/40">
                    {flatRows.map(({ feed, category, first }) => (
                      <DirectoryRow
                        key={feed.url}
                        feed={feed}
                        categoryTitle={category.title}
                        followed={followedUrls.has(feed.url)}
                        busy={busy}
                        onFollow={() => void follow([feed], true)}
                        rowRef={first ? el => { if (el) anchors.current.set(category.id, el); } : undefined}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="px-3 py-10 text-sm text-muted-foreground">没有匹配的源，换个词试试。</p>
                )
              ) : (
                <div className="divide-y divide-border/40">
                  {activeCategory?.feeds.map(feed => (
                    <DirectoryRow
                      key={feed.url}
                      feed={feed}
                      followed={followedUrls.has(feed.url)}
                      busy={busy}
                      onFollow={() => void follow([feed], true)}
                    />
                  ))}
                </div>
              )}
            </ScrollArea>
          </div>
        </div>

        <p className="shrink-0 text-xs text-muted-foreground">
          目录随版本更新（{directory.updatedAt}），社区维护镜像指无官方 RSS 的站点由第三方抓取生成。
        </p>
      </DialogContent>
    </Dialog>
  );
}
