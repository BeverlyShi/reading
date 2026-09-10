/**
 * FeedDirectorySection — 内置精选订阅目录（批五），铺在订阅源页已订阅列表下方。
 *
 * 从零开始的用户面对一个空的收件箱不知道订什么，所以随 app 带一份静态目录（7 个分类、128 个源），
 * 一键关注单个源或整个分类。目录不联网、不更新，活性由发版前的 `pnpm feeds:verify` 兜住。
 *
 * 关注走的是 OPML 导入那条路（重复跳过、新增立刻拉一轮），所以「已关注」判断只看 url 是否在库里。
 */
import { useEffect, useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useInboxStore } from '@/stores/inboxStore';
import { loadFeedDirectory, searchDirectory, type DirectoryFeed } from '@/services/feed/directory';
import { cn } from '@/lib/utils';

/** 目录里的源还没进库，没有图标可用，只能拿标题首字撑住——样式跟已订阅那行的占位一致。 */
function DirectoryAvatar({ title }: { title: string }) {
  return (
    <span
      aria-hidden="true"
      className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-medium text-muted-foreground"
    >
      {title.trim().charAt(0) || '?'}
    </span>
  );
}

function DirectoryRow({ feed, followed, busy, onFollow }: {
  feed: DirectoryFeed;
  followed: boolean;
  busy: boolean;
  onFollow: () => void;
}) {
  return (
    <div className="flex items-start gap-3 px-3 py-3">
      <DirectoryAvatar title={feed.title} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={feed.title}>{feed.title}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground" title={feed.url}>{feed.desc}</p>
      </div>
      <Badge variant="outline" className="mt-1 h-5 shrink-0 px-1.5 font-normal text-muted-foreground">
        {feed.lang === 'zh' ? '中' : 'EN'}
      </Badge>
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

export function FeedDirectorySection({ className }: { className?: string }) {
  const feeds = useInboxStore(s => s.feeds);
  const followDirectoryFeeds = useInboxStore(s => s.followDirectoryFeeds);

  const directory = useMemo(() => loadFeedDirectory(), []);
  const [keyword, setKeyword] = useState('');
  const [activeId, setActiveId] = useState(directory.categories[0]?.id ?? '');
  const [busy, setBusy] = useState(false);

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
  // 列表永远只显示当前分类：不搜索时是它的全部源，搜索时是它命中的那几条。
  const rows = searching
    ? matched.find(c => c.id === activeId)?.feeds ?? []
    : activeCategory?.feeds ?? [];
  const allFollowed = rows.length > 0 && rows.every(f => followedUrls.has(f.url));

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

  return (
    <section className={cn('shrink-0', className)}>
      <div className="mb-2.5 flex items-center gap-3">
        <h2 className="min-w-0 flex-1 text-sm font-medium">精选目录</h2>
        <div className="relative w-[240px] shrink-0">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
            placeholder="搜索名称或说明"
            aria-label="搜索精选目录"
            className="h-8 bg-background pl-8"
          />
        </div>
      </div>

      {/* 分类 chips：搜索时没命中的整个灰掉不可点。 */}
      <div className="flex flex-wrap gap-1.5">
        {directory.categories.map(category => {
          const hits = matched.find(c => c.id === category.id)?.feeds.length ?? 0;
          const followedCount = category.feeds.filter(f => followedUrls.has(f.url)).length;
          const disabled = searching && hits === 0;
          return (
            <button
              key={category.id}
              type="button"
              disabled={disabled}
              onClick={() => setActiveId(category.id)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-40',
                category.id === activeId && !disabled
                  ? 'border-transparent bg-accent text-accent-foreground'
                  : 'border-border text-muted-foreground hover:bg-accent/50',
              )}
            >
              {category.title} · {followedCount}/{category.feeds.length}
            </button>
          );
        })}
      </div>

      <div className="mt-3 mb-2 flex items-center gap-3">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="shrink-0 text-sm font-medium">{activeCategory?.title}</span>
          <span className="truncate text-xs text-muted-foreground">
            {searching ? `命中 ${rows.length} 个源` : `${rows.length} 个源`}
          </span>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={busy || allFollowed || !rows.length}
          onClick={() => void follow(rows, false)}
        >
          {allFollowed ? '已全部关注' : '关注全部'}
        </Button>
      </div>

      <Card className="gap-0 overflow-hidden rounded-lg py-0 shadow-none ring-border/40">
        {rows.length ? (
          <div className="divide-y divide-border/40 py-1">
            {rows.map(feed => (
              <DirectoryRow
                key={feed.url}
                feed={feed}
                followed={followedUrls.has(feed.url)}
                busy={busy}
                onFollow={() => void follow([feed], true)}
              />
            ))}
          </div>
        ) : (
          <p className="px-6 py-10 text-sm text-muted-foreground">没有匹配的源，换个词试试。</p>
        )}
      </Card>

      <p className="mt-2 text-xs text-muted-foreground">
        目录随版本更新（{directory.updatedAt}）。「社区维护镜像」指无官方 RSS 的站点由第三方抓取生成。
      </p>
    </section>
  );
}
