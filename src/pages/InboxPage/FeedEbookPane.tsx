/**
 * FeedEbookPane — 订阅里「整本」条目（外刊的一期）的正文：直接是这本 epub，和主题里打开 epub 资料同一个阅读器。
 *
 * 条目链接是这一期 epub（没有 epub 时是 PDF）的下载地址。打开时先下到本地缓存（同一期只下一次，
 * 见 services/feed/remoteEbook），解析出目录，再喂给 ReaderPage 的「不在库里的书」模式：
 * 和主题里的 epub 同一套外壳（右上角目录 / 阅读设置、分页、底部进度条），但只看不留痕——
 * 不存进度、不弹选中操作条，也没有订阅正文那条「源名 · 时间 · 收录」文档头。收录在列表那一行上。
 *
 * 打开即已看，与订阅正文一致。下载或解析失败给原因、重试和「在浏览器里下载」。
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openUrl } from '@/platform';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import type { TransientBook } from '@/pages/ReaderPage/useReaderPage';
import { magazineIssueFormat } from '@/services/feed/magazineFeeds';
import { downloadRemoteEbook } from '@/services/feed/remoteEbook';
import { useInboxStore } from '@/stores/inboxStore';
import type { FeedItem } from '@/services/feed/types';

const NOOP = () => {};

// 阅读器拖着 epubjs / pdfjs 一整套：订阅正文的入口静态引它会把整条收件箱链路都绑上，用到时再载
const ReaderPage = lazy(() => import('@/pages/ReaderPage').then(m => ({ default: m.ReaderPage })));

type LoadState =
  | { phase: 'loading' }
  | { phase: 'ready'; transient: TransientBook }
  | { phase: 'error'; reason: string };

/** 下载并解析出阅读器要的那本临时书（`feed:` 前缀是它的身份证，绝不落库） */
async function loadIssue(item: FeedItem): Promise<TransientBook> {
  const format = magazineIssueFormat(item.link);
  if (!item.link || !format) throw new Error('Not an ebook');
  const path = await downloadRemoteEbook(item.link);
  const source = { type: 'path' as const, path };
  // 解析器拖着 pdfjs 等一整套，真要打开时才现取
  const { getParser } = await import('@/services/parsers');
  const parsed = await getParser(source).quickParse(source);
  return {
    source,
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
}

export function FeedEbookPane({ itemId, embedded, active = true, focus, listLabel, onOpenInbox }: {
  itemId: string;
  embedded: boolean;
  /** 是不是屏幕上当前这一页：不是时阅读器把 Esc 等快捷键让出去 */
  active?: boolean;
  focus?: { focused: boolean; onToggle: () => void };
  listLabel?: string;
  onOpenInbox: (feedId?: string) => void;
}) {
  const { t } = useTranslation('feeds');
  const item = useInboxStore(s => s.items.find(i => i.id === itemId));
  const markSeen = useInboxStore(s => s.markSeen);
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => { void markSeen(itemId); }, [itemId, markSeen]);

  const link = item?.link ?? null;
  useEffect(() => {
    if (!item) return;
    let cancelled = false;
    setState({ phase: 'loading' });
    loadIssue(item).then(
      transient => { if (!cancelled) setState({ phase: 'ready', transient }); },
      (e: unknown) => { if (!cancelled) setState({ phase: 'error', reason: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { cancelled = true; };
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

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      {!embedded && (
        <div data-tauri-drag-region="deep" className="flex h-14 shrink-0 items-center gap-2 border-b border-border pt-2 pr-4 pl-6">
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
        {state.phase === 'loading' && (
          <div className="flex h-full items-center justify-center">
            <p role="status" className="animate-pulse text-ui text-muted-foreground">{t('reader.ebookDownloading')}</p>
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
        {state.phase === 'ready' && (
          <Suspense fallback={null}>
            <ReaderPage
              key={state.transient.book.id}
              bookId={state.transient.book.id}
              transient={state.transient}
              active={active}
              embedded={{ focused: focus?.focused, onToggleFocus: focus?.onToggle ?? NOOP }}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
