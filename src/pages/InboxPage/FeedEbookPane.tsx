/**
 * FeedEbookPane — 订阅里「整本」条目（外刊的一期）的正文：直接是这本 epub，和主题里打开 epub 资料同一个阅读器。
 *
 * 条目链接是这一期 epub（没有 epub 时是 PDF）的下载地址。打开时先下到本地缓存（同一期只下一次，
 * 见 services/feed/remoteEbook），解析出目录，再喂给 ReaderPage 的「不在库里的书」模式：
 * 和主题里的 epub 同一套外壳（右上角目录 / 阅读设置、分页、底部进度条），但只看不留痕——
 * 不存进度、不弹选中操作条，也没有订阅正文那条「源名 · 时间」文档头。
 * 收录按钮（收录 ⌄ / 已收录到 X）挂在阅读器右上角那一组图标的最前面，收录后的提示与订阅正文同一套。
 * 已收录的一期改读库里那一本（和主题里打开一样：选中文字有操作条、划线和进度都记在那本上）；
 * 正读着点了收录，阅读器换成库里那本、接着刚才的位置读。
 *
 * 杂志模式：epub 先到「本期目录」首页（MagazineIssueHome：封面、按栏目分组的文章），点哪篇从那篇进阅读器；
 * 阅读器里每章换成统一的杂志版式（hooks/epub/magazineContent），右上角多一枚「本期目录」回到首页。
 * 目录取不出来（不是栏目 → 文章的结构）就直接进阅读器。PDF 没有这些，直接读。
 *
 * 下载中画进度条（主进程推进度，见 services/feed/remoteEbook）；下完解析时显示「正在打开」。
 * 打开即已看，与订阅正文一致。下载或解析失败给原因、重试和「在浏览器里下载」。
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { LayoutGrid } from '@/components/ui/icons';
import { DOC_HEAD_ICON_BTN } from '@/pages/ReaderPage/components/ReaderDocHead';
import type { IssueContents } from '@/services/feed/magazineIssue';
import { MagazineIssueHome } from './MagazineIssueHome';
import { useTranslation } from 'react-i18next';
import { openUrl } from '@/platform';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { TransientBook } from '@/pages/ReaderPage/useReaderPage';
import { magazineIssueFormat } from '@/services/feed/magazineFeeds';
import { downloadRemoteEbook } from '@/services/feed/remoteEbook';
import { formatBytes } from '@/services/feed/magazineFeeds';
import { watchRemoteEbookProgress, type RemoteEbookProgress } from '@/services/feed/remoteEbook';
import { useInboxStore } from '@/stores/inboxStore';
import type { FeedItem } from '@/services/feed/types';
import { CollectSplitButton, SavedTag, useCollectItem, useSavedTopicLabel } from './CollectControls';
import { useBook } from '@/hooks/data';

const NOOP = () => {};

// 阅读器拖着 epubjs / pdfjs 一整套：订阅正文的入口静态引它会把整条收件箱链路都绑上，用到时再载
const ReaderPage = lazy(() => import('@/pages/ReaderPage').then(m => ({ default: m.ReaderPage })));

type LoadState =
  | { phase: 'downloading'; progress: RemoteEbookProgress | null }
  | { phase: 'opening' }
  | { phase: 'ready'; transient: TransientBook; contents: IssueContents | null }
  | { phase: 'error'; reason: string };

/** 下载并解析出阅读器要的那本临时书（`feed:` 前缀是它的身份证，绝不落库） */
async function loadIssue(item: FeedItem, onDownloaded: () => void): Promise<{ transient: TransientBook; contents: IssueContents | null }> {
  const format = magazineIssueFormat(item.link);
  if (!item.link || !format) throw new Error('Not an ebook');
  const path = await downloadRemoteEbook(item.link);
  onDownloaded();
  const source = { type: 'path' as const, path };
  // 解析器拖着 pdfjs 等一整套，真要打开时才现取
  const { getParser } = await import('@/services/parsers');
  const parsed = await getParser(source).quickParse(source);
  const transient: TransientBook = {
    source,
    magazine: format === 'epub',
    book: {
      id: `feed:${item.id}`,
      filePath: path,
      title: item.title,
      author: parsed.author,
      language: parsed.language,
      coverData: parsed.coverData ?? undefined,
      format,
      toc: parsed.toc,
      createdAt: Date.now(),
    },
  };
  let contents: IssueContents | null = null;
  if (format === 'epub') {
    try {
      const { loadIssueContents } = await import('@/services/feed/magazineIssue');
      contents = await loadIssueContents(source, parsed.toc);
      if (contents.articleCount === 0) {
        contents.dispose();
        contents = null;
      }
    } catch (e) {
      console.warn('[feed] issue contents failed', e);
    }
  }
  return { transient, contents };
}

/** 下载进度：知道总大小画进度条和百分比，不知道就只报已下多少 */
function DownloadProgress({ progress }: { progress: RemoteEbookProgress | null }) {
  const { t } = useTranslation('feeds');
  const pct = progress?.total ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : null;
  let detail: string | null = null;
  if (progress?.total) detail = t('reader.ebookProgress', { received: formatBytes(progress.received), total: formatBytes(progress.total), pct });
  else if (progress && progress.received > 0) detail = t('reader.ebookReceived', { received: formatBytes(progress.received) });
  return (
    <div role="status" className="flex w-56 flex-col items-center gap-2.5">
      <p className="text-ui text-muted-foreground">{t('reader.ebookDownloading')}</p>
      <div
        role="progressbar"
        aria-label={t('reader.ebookDownloading')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        className="h-1 w-full overflow-hidden rounded-full bg-muted"
      >
        {pct != null
          // 进度用 translateX 推（轨道 overflow-hidden 裁掉），不逐帧改 width
          ? <div className="h-full w-full rounded-full bg-foreground/60 transition-transform duration-200" style={{ transform: `translateX(${pct - 100}%)` }} />
          : <div className="h-full w-1/3 animate-pulse rounded-full bg-foreground/30" />}
      </div>
      <p className="h-4 text-meta tabular-nums text-fg-4">{detail}</p>
    </div>
  );
}

export function FeedEbookPane({ itemId, embedded, active = true, focus, listLabel, onOpenInbox, onOpenBook }: {
  itemId: string;
  embedded: boolean;
  /** 是不是屏幕上当前这一页：不是时阅读器把 Esc 等快捷键让出去 */
  active?: boolean;
  focus?: { focused: boolean; onToggle: () => void };
  listLabel?: string;
  onOpenInbox: (feedId?: string) => void;
  /** 已收录：点「已收录到 X」打开那份资料 */
  onOpenBook?: (bookId: string) => void;
}) {
  const { t } = useTranslation('feeds');
  const item = useInboxStore(s => s.items.find(i => i.id === itemId));
  const markSeen = useInboxStore(s => s.markSeen);
  const { busyId, collect, collectTo, dialog } = useCollectItem();
  const savedLabel = useSavedTopicLabel();
  const [state, setState] = useState<LoadState>({ phase: 'downloading', progress: null });
  const [attempt, setAttempt] = useState(0);
  /** null = 本期目录首页；有值 = 在阅读器里（href 不给就从头读，nonce 让同一篇再点也重新定位） */
  const [reading, setReading] = useState<{ href?: string; nonce: number } | null>(null);
  const [lastRead, setLastRead] = useState<{ title: string; href: string } | null>(null);
  // 已收录：阅读器换成库里那一本（选中文字有操作条、划线和进度都记在那本上），不再是只看不留痕的临时书
  const savedBook = useBook(item?.savedBookId);
  /** 阅读器当前读到的位置；收录那一刻换成库里那本时接着这里读（点某篇时清掉，改从那篇开头） */
  const positionRef = useRef<string | null>(null);

  useEffect(() => { void markSeen(itemId); }, [itemId, markSeen]);

  const link = item?.link ?? null;
  useEffect(() => {
    if (!item) return;
    let cancelled = false;
    setState({ phase: 'downloading', progress: null });
    const stopWatching = item.link
      ? watchRemoteEbookProgress(item.link, progress => {
        if (!cancelled) setState(prev => (prev.phase === 'downloading' ? { phase: 'downloading', progress } : prev));
      })
      : () => {};
    let loaded: IssueContents | null = null;
    setReading(null);
    setLastRead(null);
    loadIssue(item, () => { stopWatching(); if (!cancelled) setState({ phase: 'opening' }); }).then(
      ({ transient, contents }) => {
        if (cancelled) { contents?.dispose(); return; }
        loaded = contents;
        setState({ phase: 'ready', transient, contents });
      },
      (e: unknown) => { if (!cancelled) setState({ phase: 'error', reason: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { cancelled = true; stopWatching(); loaded?.dispose(); };
    // 只认条目与链接：store 里这一条的状态（已看 / 已收录）变了不必重下重解析
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId, link, attempt]);

  if (!item) {
    return (
      <div className="flex h-full items-center justify-center text-ui text-muted-foreground">
        <p role="status">{embedded ? t('reader.goneEmbedded') : t('reader.gone')}</p>
      </div>
    );
  }

  // 收录 / 已收录到 X：挂在阅读器右上角那组图标最前面（同订阅正文文档头里的那一只）
  const collectControl = item.status === 'saved' ? (
    <SavedTag
      label={savedLabel(item.savedBookId)}
      onOpen={item.savedBookId && onOpenBook ? () => onOpenBook(item.savedBookId!) : undefined}
    />
  ) : (
    <CollectSplitButton
      variant="solid"
      busy={busyId === item.id}
      onCollect={() => void collect(item.id)}
      onCollectTo={() => void collectTo(item.id)}
    />
  );

  const contents = state.phase === 'ready' ? state.contents : null;
  const openArticle = (href?: string) => {
    positionRef.current = null;
    setReading(prev => ({ href, nonce: (prev?.nonce ?? 0) + 1 }));
    const hit = href ? contents?.sections.flatMap(s => s.articles).find(a => a.href === href) : undefined;
    if (hit) setLastRead({ title: hit.title, href: hit.href });
  };
  const readerCornerTools = contents ? (
    <>
      {collectControl}
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('magazine.backToIssue')}
        title={t('magazine.backToIssue')}
        className={cn(DOC_HEAD_ICON_BTN, 'ml-1.5')}
        onClick={() => setReading(null)}
      >
        <LayoutGrid className="size-3" />
      </Button>
    </>
  ) : collectControl;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      {!embedded && (
        <div data-drag-region="deep" className="flex h-14 shrink-0 items-center gap-2 border-b border-border pt-2 pr-4 pl-6">
          <Breadcrumb
            className="min-w-0 flex-1"
            onBack={() => onOpenInbox()}
            backTitle={t('page.backToList')}
            items={[
              { label: t('nav.feeds') },
              { label: listLabel ?? t('views.stream'), onClick: () => onOpenInbox() },
              { label: item.title },
            ]}
          />
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {state.phase === 'downloading' && (
          <div className="flex h-full items-center justify-center">
            <DownloadProgress progress={state.progress} />
          </div>
        )}
        {state.phase === 'opening' && (
          <div className="flex h-full items-center justify-center">
            <p role="status" className="animate-pulse text-ui text-muted-foreground">{t('reader.ebookOpening')}</p>
          </div>
        )}
        {state.phase === 'error' && (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <p role="alert" className="text-ui text-muted-foreground">{t('reader.ebookFailed', { reason: state.reason })}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setAttempt(n => n + 1)}>{t('reader.ebookRetry')}</Button>
              {item.link && (
                <Button variant="ghost" size="sm" onClick={() => { openUrl(item.link!).catch(() => {}); }}>
                  {t('reader.ebookOpenInBrowser')}
                </Button>
              )}
            </div>
          </div>
        )}
        {state.phase === 'ready' && state.contents && !reading && (
          <MagazineIssueHome
            title={item.title}
            cover={state.transient.book.coverData}
            contents={state.contents}
            lastRead={lastRead}
            cornerTools={collectControl}
            onOpen={openArticle}
          />
        )}
        {state.phase === 'ready' && (!state.contents || reading) && (
          <Suspense fallback={null}>
            {savedBook ? (
              <ReaderPage
                key={`${savedBook.id}#${reading?.nonce ?? 0}`}
                bookId={savedBook.id}
                // 刚收录：接着刚才读到的地方；点某篇：从那篇开头；「从头读」：本期第一篇（不给就会回到库里存的进度）
                startAt={positionRef.current ?? reading?.href ?? contents?.sections[0]?.articles[0]?.href}
                onPositionChange={cfi => { positionRef.current = cfi; }}
                active={active}
                embedded={{ focused: focus?.focused, onToggleFocus: focus?.onToggle ?? NOOP, cornerTools: readerCornerTools }}
              />
            ) : (
              <ReaderPage
                key={`${state.transient.book.id}#${reading?.nonce ?? 0}`}
                bookId={state.transient.book.id}
                transient={reading?.href ? { ...state.transient, startHref: reading.href } : state.transient}
                onPositionChange={cfi => { positionRef.current = cfi; }}
                active={active}
                embedded={{ focused: focus?.focused, onToggleFocus: focus?.onToggle ?? NOOP, cornerTools: readerCornerTools }}
              />
            )}
          </Suspense>
        )}
      </div>
      {dialog}
    </div>
  );
}
