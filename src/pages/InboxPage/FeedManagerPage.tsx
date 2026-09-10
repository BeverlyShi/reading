/**
 * FeedManagerPage — 订阅源管理（技术方案 §六）。
 *
 * 一屏一张表：加源在顶上，每行一个源，改名、频率、开关、删除都就地做完，不再往下钻一层。
 * 颜色克制到底——整页中性灰白，钴蓝只在「添加」这一个主按钮上，红色只留给「连续失败」。
 *
 * 这里是收件箱唯一的「设置」入口，所以 OPML 的搬进搬出也挂在这一屏的右上角。
 */
import { useEffect, useState } from 'react';
import { ChevronDown, Trash2 } from 'lucide-react';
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
import { exportOpml, importOpml } from '@/services/feed/opml';
import { DEFAULT_RSSHUB_INSTANCE, getRssHubInstance, setRssHubInstance } from '@/services/feed/rsshub';
import { isTauri } from '@/services/env';
import type { Feed } from '@/services/feed/types';
import { FeedDirectoryDialog } from './FeedDirectoryDialog';
import { FeedAvatar } from './InboxItemRow';

/** 频率的四档（技术方案 §六）：值是 interval_min，直接落库。 */
const INTERVALS: Array<{ value: string; label: string }> = [
  { value: '15', label: '15 分钟' },
  { value: '60', label: '1 小时' },
  { value: '360', label: '6 小时' },
  { value: '1440', label: '1 天' },
];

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

function FeedRow({ feed, onDelete }: { feed: Feed; onDelete: (feed: Feed) => void }) {
  const updateFeed = useInboxStore(s => s.updateFeed);

  return (
    <div className="flex items-start gap-3 px-3 py-3">
      <FeedAvatar feed={feed} className="mt-1" />
      <div className="min-w-0 flex-1">
        <FeedTitleInput feed={feed} onRename={title => void updateFeed(feed.id, { title })} />
        <p className="truncate px-1.5 text-xs text-muted-foreground" title={feed.url}>{feed.url}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 px-1.5">
          <span className="text-xs text-muted-foreground">{formatLastFetched(feed.lastFetchedAt)}</span>
          {feed.failCount >= 3 && (
            <Badge variant="outline" className="gap-1 border-destructive/50 font-normal text-destructive">
              连续失败 {feed.failCount} 次
              {feed.lastError && <span className="max-w-[220px] truncate opacity-70">· {feed.lastError}</span>}
            </Badge>
          )}
        </div>
      </div>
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
        onClick={() => onDelete(feed)}
      >
        <Trash2 className="size-4" />
      </Button>
    </div>
  );
}

/**
 * RSSHub 实例设置：库里存的是 rsshub:// 路由，换实例只改这一行，订阅源一条都不用动。
 * 值落 localStorage（见 services/feed/rsshub.ts），所以这里只管草稿与保存。
 */
function RssHubInstanceSetting() {
  const [draft, setDraft] = useState(() => getRssHubInstance());

  const save = () => {
    setDraft(setRssHubInstance(draft));
    toast.success('已保存');
  };

  return (
    <div className="mb-3 shrink-0">
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">RSSHub 实例</p>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); }}
          placeholder={DEFAULT_RSSHUB_INSTANCE}
          aria-label="RSSHub 实例"
          className="h-9 bg-background"
        />
        <Button variant="outline" className="shrink-0" onClick={save}>保存</Button>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        rsshub:// 开头的订阅会通过这个实例拉取。公共实例限流较严，部分路由需要自建实例。
      </p>
    </div>
  );
}

export function FeedManagerPage({ onOpenInbox }: {
  /** 回收件箱列表（面包屑第一段）。 */
  onOpenInbox: () => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const addFeed = useInboxStore(s => s.addFeed);
  const deleteFeed = useInboxStore(s => s.deleteFeed);
  const importFeeds = useInboxStore(s => s.importFeeds);

  const [draftUrl, setDraftUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Feed | null>(null);
  const [directoryOpen, setDirectoryOpen] = useState(false);

  const add = async () => {
    const url = draftUrl.trim();
    if (!url || adding) return;
    setAdding(true);
    try {
      const feed = await addFeed(url);
      setDraftUrl('');
      toast.success(`已订阅《${feed.title}》`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '订阅失败，请重试');
    } finally {
      setAdding(false);
    }
  };

  // OPML 导入：读文件 → 拍平成源清单 → 逐条登记（重复的跳过）→ 拉一轮
  const importFromFile = async () => {
    if (!isTauri()) return;
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({ multiple: false, filters: [{ name: 'OPML', extensions: ['opml', 'xml'] }] });
      if (!picked || Array.isArray(picked)) return;
      const { readFile } = await import('@tauri-apps/plugin-fs');
      const text = new TextDecoder().decode(await readFile(picked));
      const parsed = importOpml(text);
      if (!parsed.length) { toast.error('这份 OPML 里没有订阅源'); return; }
      const added = await importFeeds(parsed);
      toast.success(added ? `已导入 ${added} 个订阅源` : '这些订阅源都已经订过了');
    } catch (error) {
      toast.error(error instanceof Error ? `导入失败：${error.message}` : '导入失败');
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
    <div className="flex h-full min-h-0 flex-col p-4 lg:p-6">
      <div className="mx-auto flex min-h-0 w-full max-w-[820px] flex-1 flex-col">
        <div className="mb-3 flex min-h-10 shrink-0 items-center gap-3 py-1">
          <Breadcrumb
            className="flex-1"
            items={[{ label: '收件箱', onClick: onOpenInbox }, { label: '订阅源' }]}
          />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
              OPML<ChevronDown className="text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void importFromFile()}>导入订阅清单</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void exportToFile()}>导出订阅清单</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="mb-3 flex shrink-0 gap-2">
          <Input
            value={draftUrl}
            onChange={e => setDraftUrl(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void add(); }}
            placeholder="粘贴网址、feed 地址或 rsshub:// 路由"
            aria-label="添加订阅源"
            className="h-9 bg-background"
          />
          <Button className="shrink-0" disabled={adding || !draftUrl.trim()} onClick={() => void add()}>
            {adding ? '添加中…' : '添加'}
          </Button>
          <Button variant="outline" className="shrink-0" onClick={() => setDirectoryOpen(true)}>
            精选目录
          </Button>
        </div>

        <RssHubInstanceSetting />

        <Card className="min-h-0 flex-1 gap-0 overflow-hidden rounded-lg py-0 shadow-none ring-border/40">
          {feeds.length ? (
            <ScrollArea className="h-full min-h-0 flex-1">
              <div className="divide-y divide-border/40 py-1">
                {feeds.map(feed => (
                  <FeedRow key={feed.id} feed={feed} onDelete={setPendingDelete} />
                ))}
              </div>
            </ScrollArea>
          ) : (
            <p className="px-6 py-10 text-sm text-muted-foreground">
              还没有订阅源。贴一个网站首页或 feed 地址，上面那个框会自己找到订阅地址。
            </p>
          )}
        </Card>
      </div>

      <FeedDirectoryDialog open={directoryOpen} onOpenChange={setDirectoryOpen} />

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
    </div>
  );
}
