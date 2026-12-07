/**
 * AddSourcePanel — 「添加订阅源」面板（2026-10-22 取代原来的「发现」整页与「添加来源」弹窗，原型见对话里的 Design 画布）。
 *
 * 浮在管理源页面上方的模态面板，一个输入框两种用法：
 * - 粘贴网址（looksLikeFeedAddress 按格式猜）：停手约半秒自动识别（回车立刻识别），previewFeed 跑发现那四步，
 *   结果三种——识别到一个：预览卡（名称、网站、最近几篇标题）+「订阅」；页面声明了好几个：列出候选各自订阅；
 *   没找到：说明 + 「导入为资料」（文章页本来就能导进资料来读）。已经订过的显示「已订阅」+「去看看」。
 * - 打关键词：精选目录里匹配的源，下面再出一组苹果播客的搜索结果（停手约半秒再搜，同时搜中国区和美国区），
 *   一行一个节目：封面、节目名、作者 · 集数、「订阅」/「已订阅」，和目录卡片同一套按钮。搜不到或接口失败这一组就不出现。
 * - 打关键词或空着：精选目录。分类做成一排徽标（全部 + 各分类，单选），默认只露两行，多了点「更多」展开；
 *   选中的分类在收起时被藏住，按钮上带出它的名字。下面一张张卡片：名称、语言、标记（付费墙等）、一句话介绍
 *   （选「全部」时后面带分类名）、右边「订阅」（点开分类选择器，选完即订、带撤销）或「已订阅」（点了取消订阅、带撤销）。
 * - 底部：从 OPML 导入 / 导出 OPML / 高级选项（RSSHub 实例）。
 *
 * 管理源只在「全部」范围，新源默认不落分类（订阅时在分类选择器里挑）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Download, FileUp, LoaderCircle, Plus, Rss, Search, SearchX, X } from '@/components/ui/icons';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { isDesktop } from '@/services/env';
import { loadLocalizedFeedDirectory } from '@/services/feed/directory';
import { buildDiscoverRows, type DiscoverRow } from '@/services/feed/discoverTable';
import { formatAgo } from '@/services/feed/formatTime';
import { exportOpml, importOpml } from '@/services/feed/opml';
import { looksLikeFeedAddress, previewFeed, type FeedPreview } from '@/services/feed/previewFeed';
import { searchPodcasts, type PodcastSearchResult } from '@/services/feed/podcastSearch';
import { xFeedUrl, xHandleOf } from '@/services/feed/platformFeeds';
import { DEFAULT_RSSHUB_INSTANCE, getRssHubInstance, setRssHubInstance } from '@/services/feed/rsshub';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { useInboxStore } from '@/stores/inboxStore';
import { FeedAvatar } from './FeedAvatar';
import { TopicPicker } from './TopicPicker';
import { createTopicAndFollow, followToTopic, unsubscribeFeeds } from './feedActions';

/** 粘贴 / 打完网址后停手多久开始识别 */
const IDENTIFY_DELAY_MS = 500;
/** 分类徽标收起时露两行：徽标 24 高 ×2 + 行距 6 */
const TWO_ROWS_PX = 54;

const BADGE = 'h-6 shrink-0 rounded-full border px-2.5 text-xs whitespace-nowrap outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring';
/** 语言与标记跟在名称后面：不用小胶囊，11px 灰字（design-spec §2.2：元信息用 11px 灰字） */
const TAG = 'shrink-0 text-meta text-muted-foreground';

type PodcastSearch =
  | { status: 'idle' }
  | { status: 'loading'; q: string }
  | { status: 'done'; q: string; results: PodcastSearchResult[] };

/** 按网址订阅（识别卡片、播客搜索结果共用）：可顺手新建分类，成功 / 失败都弹一句 */
function useSubscribeUrl() {
  const { t } = useTranslation('feeds');
  const addFeed = useInboxStore(s => s.addFeed);
  const createFolder = useInboxStore(s => s.createFolder);
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const subscribe = async (feedUrl: string, folderId: string | null | { create: string }) => {
    setBusyUrl(feedUrl);
    try {
      const target = typeof folderId === 'object' && folderId !== null ? (await createFolder(folderId.create)).id : folderId;
      const feed = await addFeed(feedUrl, target);
      toast.success(t('addSource.subscribed', { title: feed.title }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('addSource.subscribeFailed'));
    } finally {
      setBusyUrl(null);
    }
  };
  return { busyUrl, subscribe };
}

type Identify =
  | { status: 'idle' }
  | { status: 'loading'; input: string }
  | { status: 'done'; input: string; result: FeedPreview };

/**
 * RSSHub 实例设置：库里存的是 rsshub:// 路由，换实例只改这一行，订阅源一条都不用动。
 * 值落 localStorage（见 services/feed/rsshub.ts），所以这里只管草稿与保存。
 */
function RssHubInstanceSetting() {
  const { t } = useTranslation('feeds');
  const [draft, setDraft] = useState(() => getRssHubInstance());
  const save = () => {
    setDraft(setRssHubInstance(draft));
    toast.success(t('addSource.saved'));
  };
  return (
    <div className="space-y-1.5">
      <label htmlFor="rsshub-instance" className="text-meta text-muted-foreground">{t('addSource.rssHubInstance')}</label>
      <div className="flex gap-2">
        <Input
          id="rsshub-instance"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); }}
          placeholder={DEFAULT_RSSHUB_INSTANCE}
          className="h-8 bg-background"
        />
        <Button variant="outline" className="shrink-0" onClick={save}>{t('addSource.save')}</Button>
      </div>
      <p className="text-meta text-muted-foreground">{t('addSource.rssHubHint')}</p>
    </div>
  );
}

/** 「订阅」：点开分类选择器，选一个（或新建）就订进去 */
function SubscribeButton({ title, folders, busy = false, onPick, onCreate }: {
  title: string;
  folders: FeedFolder[];
  busy?: boolean;
  onPick: (folderId: string | null) => void;
  onCreate: (name: string) => void;
}) {
  const { t } = useTranslation('feeds');
  const [open, setOpen] = useState(false);
  const trigger: ReactElement = (
    <Button variant="outline" size="sm" disabled={busy} aria-label={t('discover.subscribeAria', { title })} className="shrink-0">
      {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Plus className="size-3" />}{t('discover.subscribe')}
    </Button>
  );
  return (
    <TopicPicker
      folders={folders}
      current={undefined}
      hint={t('discover.pickFolder')}
      open={open}
      onOpenChange={setOpen}
      onPick={onPick}
      onCreate={onCreate}
      align="end"
      trigger={trigger}
    />
  );
}

/** 「已订阅」：点了取消订阅（立即生效、带撤销） */
function SubscribedButton({ feed }: { feed: Feed }) {
  const { t } = useTranslation('feeds');
  return (
    <Button
      variant="ghost"
      size="sm"
      title={t('addPanel.unsubscribeHint')}
      aria-label={t('discover.unsubscribeAria', { title: feed.title })}
      onClick={() => unsubscribeFeeds([feed])}
      className="shrink-0 bg-muted text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
    >
      <Check className="size-3" />{t('discover.filter.status.subscribed')}
    </Button>
  );
}

/** 目录里一个源：首字头像（订过的用库里的图标）、名称 + 语言 + 标记、介绍（「全部」时带分类名）、订阅 / 已订阅 */
function CatalogCard({ row, folders, showCategory }: { row: DiscoverRow; folders: FeedFolder[]; showCategory: boolean }) {
  const { t } = useTranslation('feeds');
  const { entry, feed } = row;
  return (
    <div className="flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-hover">
      {feed ? <FeedAvatar feed={feed} className="size-6 rounded-md text-tiny" /> : (
        <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-tiny text-muted-foreground">
          {entry.title.trim().charAt(0).toUpperCase() || '?'}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-ui font-semibold" title={entry.title}>{entry.title}</span>
          <span className={TAG}>{t(`discover.filter.lang.${entry.lang}`)}</span>
          {entry.tags?.map(tag => (
            <span key={tag} className={TAG} title={t(`discover.tags.${tag}.hint`)}>{t(`discover.tags.${tag}.label`)}</span>
          ))}
        </div>
        <div className="mt-0.5 truncate text-xs text-muted-foreground" title={entry.desc}>
          {entry.desc}
          {showCategory && <span className="text-fg-4"> · {row.categoryTitle}</span>}
        </div>
      </div>
      {feed ? <SubscribedButton feed={feed} /> : (
        <SubscribeButton
          title={entry.title}
          folders={folders}
          onPick={folderId => void followToTopic([entry], folderId)}
          onCreate={name => void createTopicAndFollow([entry], name)}
        />
      )}
    </div>
  );
}

/** 播客搜索结果一行：封面、节目名、作者 · 集数、订阅 / 已订阅（行样式同目录卡片） */
function PodcastRow({ result, feed, folders, busy, onSubscribe }: {
  result: PodcastSearchResult;
  feed: Feed | undefined;
  folders: FeedFolder[];
  busy: boolean;
  onSubscribe: (folderId: string | null | { create: string }) => void;
}) {
  const { t } = useTranslation('feeds');
  const [artFailed, setArtFailed] = useState(false);
  const meta = [
    result.author,
    result.episodeCount !== null ? t('addPanel.podcastEpisodes', { count: result.episodeCount }) : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-hover">
      {result.artworkUrl && !artFailed ? (
        <img
          src={result.artworkUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setArtFailed(true)}
          className="size-6 shrink-0 rounded-md bg-muted object-cover"
        />
      ) : (
        <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-tiny text-muted-foreground">
          {result.title.trim().charAt(0).toUpperCase() || '?'}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui font-semibold" title={result.title}>{result.title}</div>
        {meta && <div className="mt-0.5 truncate text-xs text-muted-foreground" title={meta}>{meta}</div>}
      </div>
      {feed ? <SubscribedButton feed={feed} /> : (
        <SubscribeButton
          title={result.title}
          folders={folders}
          busy={busy}
          onPick={folderId => onSubscribe(folderId)}
          onCreate={name => onSubscribe({ create: name })}
        />
      )}
    </div>
  );
}

/** 关键词搜到的播客那一组：搜着时一行灰字，搜到了列出来；没搜到 / 接口失败整组不出现 */
function PodcastResults({ search, folders, feedsByUrl }: {
  search: PodcastSearch;
  folders: FeedFolder[];
  feedsByUrl: Map<string, Feed>;
}) {
  const { t } = useTranslation('feeds');
  const { busyUrl, subscribe } = useSubscribeUrl();
  if (search.status === 'idle') return null;
  if (search.status === 'loading') {
    return (
      <div className="flex items-center gap-1.5 px-2 pt-3 pb-1 text-meta text-muted-foreground">
        <LoaderCircle className="size-3 animate-spin" />{t('addPanel.podcastSearching')}
      </div>
    );
  }
  if (!search.results.length) return null;
  return (
    <section aria-label={t('addPanel.podcasts')}>
      <p className="px-2 pt-3 pb-1 text-meta text-muted-foreground">{t('addPanel.podcasts')}</p>
      {search.results.map(result => (
        <PodcastRow
          key={result.feedUrl}
          result={result}
          feed={feedsByUrl.get(result.feedUrl)}
          folders={folders}
          busy={busyUrl === result.feedUrl}
          onSubscribe={folderId => void subscribe(result.feedUrl, folderId)}
        />
      ))}
    </section>
  );
}

/** 分类徽标：全部 + 各分类，单选；默认露两行，多了「更多」展开，选中的被藏住时按钮上带出它的名字 */
function CategoryBadges({ categories, current, onPick }: {
  categories: Array<{ id: string; title: string }>;
  current: string | null;
  onPick: (id: string | null) => void;
}) {
  const { t } = useTranslation('feeds');
  const boxRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [pickedHidden, setPickedHidden] = useState(false);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => {
      setOverflows(box.scrollHeight > TWO_ROWS_PX + 1);
      const picked = box.querySelector<HTMLElement>('[aria-pressed="true"]');
      setPickedHidden(!expanded && !!picked && picked.offsetTop >= TWO_ROWS_PX);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [expanded, current, categories]);

  const pickedTitle = categories.find(c => c.id === current)?.title;
  const badge = (id: string | null, label: string) => {
    const on = current === id;
    return (
      <button
        key={id ?? 'all'}
        type="button"
        aria-pressed={on}
        onClick={() => onPick(id)}
        className={cn(BADGE, on
          ? 'border-foreground bg-foreground text-background'
          : 'border-border bg-background text-fg-2 hover:bg-muted hover:text-foreground')}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="flex items-end gap-2">
      <div
        ref={boxRef}
        role="group"
        aria-label={t('addPanel.categories')}
        className={cn('relative flex min-w-0 flex-1 flex-wrap gap-1.5 overflow-hidden', !expanded && 'max-h-[54px]')}
      >
        {badge(null, t('addPanel.all'))}
        {categories.map(category => badge(category.id, category.title))}
      </div>
      {(overflows || expanded) && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(v => !v)}
          className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full px-2 text-xs whitespace-nowrap text-muted-foreground outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? t('addPanel.less') : pickedHidden && pickedTitle ? t('addPanel.moreWith', { name: pickedTitle }) : t('addPanel.more')}
          <ChevronDown aria-hidden="true" className={cn('size-2.5 transition-transform', expanded && 'rotate-180')} />
        </button>
      )}
    </div>
  );
}

/** 粘贴网址后的识别结果 */
function IdentifyResult({ identify, folders, feedsByUrl, onFocusFeed, onImportUrl }: {
  identify: Identify;
  folders: FeedFolder[];
  feedsByUrl: Map<string, Feed>;
  onFocusFeed: (feedId: string) => void;
  onImportUrl?: (url: string) => void;
}) {
  const { t } = useTranslation('feeds');
  const { busyUrl, subscribe } = useSubscribeUrl();

  if (identify.status === 'idle') return null;
  if (identify.status === 'loading') {
    return (
      <div className="flex items-center gap-2 px-2 py-6 text-xs text-muted-foreground">
        <LoaderCircle className="size-3 animate-spin" />{t('addPanel.identifying')}
      </div>
    );
  }

  /** 已订阅：「已订阅」+「去看看」；没订：「订阅」 */
  const action = (feedUrl: string, title: string) => {
    const existing = feedsByUrl.get(feedUrl);
    if (existing) {
      return (
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Check className="size-3 text-primary" />{t('discover.filter.status.subscribed')}</span>
          <Button variant="outline" size="sm" onClick={() => onFocusFeed(existing.id)}>{t('addPanel.viewFeed')}</Button>
        </div>
      );
    }
    return (
      <SubscribeButton
        title={title}
        folders={folders}
        busy={busyUrl === feedUrl}
        onPick={folderId => void subscribe(feedUrl, folderId)}
        onCreate={name => void subscribe(feedUrl, { create: name })}
      />
    );
  };

  const { result, input } = identify;

  if (result.kind === 'none' || result.kind === 'error') {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
        <SearchX aria-hidden="true" className="size-4 text-muted-foreground" />
        <p className="text-ui font-semibold">{t('addPanel.noneTitle')}</p>
        {/* 认出了平台但取不到：直接说原因（苹果独家、频道页找不到频道……） */}
        <p className="max-w-[420px] text-xs leading-prose text-muted-foreground">{result.kind === 'error' ? result.message : t('addPanel.noneHint')}</p>
        {onImportUrl && (
          <Button variant="outline" size="sm" className="mt-1" onClick={() => onImportUrl(input)}>
            <Download className="size-3" />{t('addPanel.importAsMaterial')}
          </Button>
        )}
      </div>
    );
  }

  if (result.kind === 'choices') {
    return (
      <div className="px-2 pt-2">
        <p className="pb-1 text-xs text-muted-foreground">{t('addPanel.choicesTitle')}</p>
        {result.candidates.map(candidate => (
          <div key={candidate.url} className="flex items-center gap-2.5 rounded-lg py-2">
            <Rss aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-ui font-semibold">{candidate.title || candidate.url}</div>
              {candidate.title && <div className="truncate text-xs text-muted-foreground">{candidate.url}</div>}
            </div>
            {action(candidate.url, candidate.title || candidate.url)}
          </div>
        ))}
      </div>
    );
  }

  const host = (() => {
    try { return new URL(result.siteUrl ?? result.feedUrl).hostname.replace(/^www\./, ''); } catch { return result.feedUrl; }
  })();
  const now = Date.now();
  return (
    <div className="mx-2 mt-2 rounded-xl border border-border p-4">
      <div className="flex items-center gap-3">
        {result.iconUrl ? (
          <img src={result.iconUrl} alt="" className="size-6 shrink-0 rounded-md object-cover" />
        ) : (
          <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-tiny text-muted-foreground">
            {result.title.trim().charAt(0).toUpperCase() || '?'}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui font-semibold">{result.title}</div>
          <div className="truncate text-xs text-muted-foreground">{host}</div>
        </div>
        {action(result.feedUrl, result.title)}
      </div>
      <div className="mt-3 border-t border-border-soft pt-3">
        <p className="mb-1.5 text-meta text-muted-foreground">{t('addPanel.latest')}</p>
        {result.items.length ? (
          <ul className="space-y-1.5">
            {result.items.map((item, i) => (
              <li key={i} className="flex items-baseline gap-3 text-xs">
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                {item.publishedAt !== null && <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{formatAgo(item.publishedAt, now)}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">{t('addPanel.noItemsYet')}</p>
        )}
      </div>
    </div>
  );
}

export function AddSourcePanel({ open, onOpenChange, onFocusFeed, onImportUrl }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 「去看看」：回动态、只看这个源 */
  onFocusFeed: (feedId: string) => void;
  /** 没找到订阅源时「导入为资料」：把这个网址交给资料导入 */
  onImportUrl?: (url: string) => void;
}) {
  const { t } = useTranslation('feeds');
  const feeds = useInboxStore(s => s.feeds);
  const folders = useInboxStore(s => s.folders);
  const importFeeds = useInboxStore(s => s.importFeeds);

  const directory = useMemo(() => loadLocalizedFeedDirectory(), []);
  const categories = useMemo(() => directory.categories.map(c => ({ id: c.id, title: c.title })), [directory]);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [identify, setIdentify] = useState<Identify>({ status: 'idle' });
  const [advanced, setAdvanced] = useState(() => getRssHubInstance() !== DEFAULT_RSSHUB_INSTANCE);
  const requestSeq = useRef(0);
  const [podcastSearch, setPodcastSearch] = useState<PodcastSearch>({ status: 'idle' });
  const podcastSeq = useRef(0);

  const isAddress = looksLikeFeedAddress(q);
  const feedsByUrl = useMemo(() => {
    const map = new Map(feeds.map(f => [f.url, f]));
    // X 账号不论存成哪种地址（显示转推、RSSHub 推特路由），识别出来的都是 x.com/<handle>：按 handle 认「已订阅」
    for (const f of feeds) {
      const handle = xHandleOf(f.url);
      if (handle && !map.has(xFeedUrl(handle))) map.set(xFeedUrl(handle), f);
    }
    return map;
  }, [feeds]);
  const rows = useMemo(() => buildDiscoverRows(directory.categories, feedsByUrl, {
    q: isAddress ? '' : q,
    categoryIds: category ? [category] : [],
    status: 'all',
    lang: 'all',
    hide: [],
  }), [directory.categories, feedsByUrl, q, isAddress, category]);

  // 关掉再打开从头来：输入、识别、分类都清空
  useEffect(() => {
    if (open) return;
    requestSeq.current += 1;
    setQ('');
    setCategory(null);
    setIdentify({ status: 'idle' });
    podcastSeq.current += 1;
    setPodcastSearch({ status: 'idle' });
  }, [open]);

  // 打的是关键词：停手半秒去搜苹果播客；新的一次开始就作废上一次（序号对不上的结果直接丢）
  useEffect(() => {
    const term = q.trim();
    const seq = ++podcastSeq.current;
    if (!term || looksLikeFeedAddress(q)) {
      setPodcastSearch({ status: 'idle' });
      return;
    }
    // 一改字就收掉上一次的结果（显示「正在搜」），停手半秒才真去请求
    setPodcastSearch({ status: 'loading', q: term });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchPodcasts(term, { signal: controller.signal })
        .catch(() => [] as PodcastSearchResult[])
        .then(results => {
          if (seq === podcastSeq.current) setPodcastSearch({ status: 'done', q: term, results });
        });
    }, IDENTIFY_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q]);

  const runIdentify = (input: string) => {
    const seq = ++requestSeq.current;
    setIdentify({ status: 'loading', input });
    void previewFeed(input).then(result => {
      if (seq === requestSeq.current) setIdentify({ status: 'done', input, result });
    });
  };

  // 像网址：停手半秒自动识别；不像了就收起识别结果
  useEffect(() => {
    if (!looksLikeFeedAddress(q)) {
      requestSeq.current += 1;
      setIdentify({ status: 'idle' });
      return;
    }
    const input = q.trim();
    const timer = setTimeout(() => runIdentify(input), IDENTIFY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || !isAddress) return;
    const input = q.trim();
    if (identify.status !== 'idle' && identify.input === input) return;
    runIdentify(input);
  };

  // OPML 导入：读文件 → 拍平成源清单 → 逐条登记（重复的跳过）→ 拉一轮
  const importFromFile = async () => {
    if (!isDesktop()) return;
    try {
      const { openDialog: openFile } = await import('@/platform');
      const picked = await openFile({ multiple: false, filters: [{ name: 'OPML', extensions: ['opml', 'xml'] }] });
      if (!picked || Array.isArray(picked)) return;
      const { readFile } = await import('@/platform');
      const text = new TextDecoder().decode(await readFile(picked));
      const parsed = importOpml(text);
      if (!parsed.length) { toast.error(t('addSource.opmlEmpty')); return; }
      const added = (await importFeeds(parsed, null)).length;
      toast.success(added ? t('addSource.imported', { count: added }) : t('addSource.allSubscribed'));
    } catch (e) {
      toast.error(e instanceof Error ? t('addSource.importFailedWithReason', { reason: e.message }) : t('addSource.importFailed'));
    }
  };

  const exportToFile = async () => {
    if (!isDesktop()) return;
    try {
      const { saveDialog: save } = await import('@/platform');
      // i18n-exception: 导出文件的默认文件名（与 OPML 里的标题一致）
      const target = await save({ defaultPath: t('exportFileName'), filters: [{ name: 'OPML', extensions: ['opml'] }] });
      if (!target) return;
      const { writeTextFile } = await import('@/platform');
      await writeTextFile(target, exportOpml(feeds, useInboxStore.getState().folders));
      toast.success(t('discover.exported'));
    } catch (error) {
      toast.error(error instanceof Error ? t('discover.exportFailedWithReason', { reason: error.message }) : t('discover.exportFailed'));
    }
  };

  const searching = !isAddress && q.trim().length > 0;
  const focusFeed = (feedId: string) => { onOpenChange(false); onFocusFeed(feedId); };
  const importUrl = onImportUrl ? (url: string) => { onOpenChange(false); onImportUrl(url); } : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(720px,calc(100vh-6rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[720px]">
        <div className="px-5 pt-4 pr-12">
          <DialogTitle>{t('addPanel.title')}</DialogTitle>
          <DialogDescription className="sr-only">{t('addPanel.inputPlaceholder')}</DialogDescription>
        </div>

        <div className="px-5 pt-3">
          <label className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 focus-within:border-ring">
            <Search aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              value={q}
              onChange={e => setQ(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={t('addPanel.inputPlaceholder')}
              aria-label={t('addPanel.inputAria')}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            />
            {q && (
              <button
                type="button"
                aria-label={t('addPanel.clear')}
                onClick={() => setQ('')}
                className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground hover:text-foreground"
              >
                <X className="size-2.5" />
              </button>
            )}
          </label>
        </div>

        {!isAddress && (
          <div className="border-b border-border-soft px-5 pt-3.5 pb-3">
            <CategoryBadges categories={categories} current={category} onPick={setCategory} />
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1.5 pb-3">
          {isAddress ? (
            <IdentifyResult
              identify={identify}
              folders={folders}
              feedsByUrl={feedsByUrl}
              onFocusFeed={focusFeed}
              onImportUrl={importUrl}
            />
          ) : (
            <>
              {searching && rows.length > 0 && (
                <p className="px-2 pt-2 pb-1 text-meta text-muted-foreground">{t('addPanel.matching', { q: q.trim() })}</p>
              )}
              {rows.map(row => (
                <CatalogCard key={row.entry.url} row={row} folders={folders} showCategory={category === null} />
              ))}
              {rows.length === 0 && (
                <div className="px-6 py-12 text-center">
                  <p className="text-xs">{t('addPanel.noMatch', { q: q.trim() })}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{t('addPanel.noMatchHint')}</p>
                </div>
              )}
              {/* 目录下面再出一组苹果播客的搜索结果（目录没匹配时也照样搜） */}
              {searching && <PodcastResults search={podcastSearch} folders={folders} feedsByUrl={feedsByUrl} />}
            </>
          )}
        </div>

        <div className="border-t border-border-soft px-5 py-2.5">
          <Collapsible open={advanced} onOpenChange={setAdvanced}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <button type="button" onClick={() => void importFromFile()} className="inline-flex h-7 items-center gap-1.5 text-xs text-fg-2 hover:text-foreground">
                <FileUp className="size-3" />{t('addPanel.importOpml')}
              </button>
              <button type="button" onClick={() => void exportToFile()} className="inline-flex h-7 items-center gap-1.5 text-xs text-fg-2 hover:text-foreground">
                <Download className="size-3" />{t('addPanel.exportOpml')}
              </button>
              <CollapsibleTrigger className="group inline-flex h-7 items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
                {t('addSource.advanced')}
                <ChevronDown className="size-3 transition-transform group-aria-expanded:rotate-180" />
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent className="pt-2 pb-1">
              <RssHubInstanceSetting />
            </CollapsibleContent>
          </Collapsible>
        </div>
      </DialogContent>
    </Dialog>
  );
}

