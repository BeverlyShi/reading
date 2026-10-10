/**
 * FeedItemReaderPane — 收件箱条目的正文（技术方案 §5.2，批七改成右栏）。
 *
 * 它是收件箱那一屏的右栏内容，不是独立一页：左栏订阅源始终在旁边，外层壳（内边距、
 * 820px 宽度）由 InboxPage 统一给，这里只从面包屑行开始画。
 *
 * 正文用资料阅读器同一个 ArticleReader 渲染，但**这一条不在库里**：喂进去的是个临时 Book
 * （id 形如 `feed:<itemId>`），正文由 props 直接给，进度只落在内存里。只看不划就不留任何
 * 痕迹，「收录」的门槛靠这一条守住。
 *
 * 只给摘要的源（多数镜像源）在打开这一屏时现抓一次全文（ensureContent），抓到就落库并原地
 * 换成正文；抓不动才退回「标题 + 摘要 + 去浏览器看」那一屏。
 *
 * 「一划即收」：选中文字可以翻译（翻译不落库，不算留痕），一旦点了「摘录」——那是要留痕的
 * 动作——就先把这条收录到未归类拿到真 bookId，把当前段落写进 reading_progress，摘录落到这份
 * 资料的摘录页上，最后原地把这一屏换成资料阅读器。用户感知是面包屑从「订阅 › 来源 › 标题」
 * 变成资料阅读器的「标题」，位置不跳。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { Breadcrumb } from '@/components/Breadcrumb';
import { ArticleReader } from '@/components/ArticleReader';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import { TranslationBubble } from '@/components/TranslationBubble';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useInboxStore } from '@/stores/inboxStore';
import { useBookStore } from '@/stores/bookStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useSaveExcerpt } from '@/hooks/useSaveExcerpt';
import { translate } from '@/services/translationService';
import { isTauri } from '@/services/env';
import { getReaderHeight, getReaderWidth } from '@/pages/ReaderPage/helpers';
import { READER_SETTINGS_DEFAULTS, type Book } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import { CollectSplitButton, SavedTag, useCollectItem, useSavedTopicLabel } from './CollectControls';
import { deleteItems } from './feedActions';

/** 临时 Book：只为喂 ArticleReader，绝不落库（`feed:` 前缀是它的身份证）。 */
function toTempBook(itemId: string, title: string, link: string | null): Book {
  return {
    id: `feed:${itemId}`,
    filePath: '',
    title,
    author: '',
    language: 'zh',
    format: 'article',
    sourceUrl: link ?? undefined,
    createdAt: Date.now(),
  };
}

/** 发布时间：`2026 年 9 月 10 日 07:50`（元信息那一行的中间一段）。 */
export function formatPublishedAt(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 正文 HTML → 估算阅读分钟数：中文按 400 字/分钟、英文按 200 词/分钟，两者相加向上取整，
 * 不足一分钟也算一分钟。只是给个量感，不必精确。
 */
export function estimateReadingMinutes(html: string): number {
  const text = typeof DOMParser !== 'undefined'
    ? (new DOMParser().parseFromString(html, 'text/html').body?.textContent ?? '')
    : html.replace(/<[^>]*>/g, ' ');
  const cjk = text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g)?.length ?? 0;
  const words = text.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ').match(/[A-Za-z0-9'\u2019]+/g)?.length ?? 0;
  return Math.max(1, Math.ceil(cjk / 400 + words / 200));
}

/**
 * 正文头部：大标题 + 一行灰字元信息。它是文章的一部分——正文视图里当 ArticleReader 的
 * `header` 塞进 `<article>` 内部，跟着正文一起滚（不吸顶）；退化视图里由外层容器给同样的
 * 720px 宽和内边距，免得两种状态下标题的位置跳来跳去。宽度和内边距都由容器给，这里只排版。
 */
function ItemHeader({ title, sourceTitle, publishedAt, contentHtml }: {
  title: string;
  sourceTitle: string;
  publishedAt: number | null;
  /** 有正文才报阅读时长（退化视图手里只有摘要，估不出来）。 */
  contentHtml: string | null;
}) {
  const meta = [
    sourceTitle,
    publishedAt != null ? formatPublishedAt(publishedAt) : null,
    contentHtml ? `${estimateReadingMinutes(contentHtml)} 分钟` : null,
  ].filter(Boolean).join(' · ');

  return (
    <header className="mb-6">
      <h1 className="text-base font-semibold leading-[1.35]">{title}</h1>
      <p className="mt-2 text-xs text-muted-foreground">{meta}</p>
    </header>
  );
}

export function FeedItemReaderPane({ itemId, prevId, nextId, embedded = false, onOpenItem, onOpenInbox, onOpenBook, onOpenSavedBook }: {
  itemId: string;
  /**
   * 嵌在「动态」视图的原文标签里（信息速递 · 批 2）：不出面包屑与上一篇 / 下一篇（标签就是位置），
   * 顶上一行只剩源名与收录 / 删除；删掉之后 onOpenInbox 由调用方关掉这个标签。
   */
  embedded?: boolean;
  /** 上一篇 / 下一篇：列表里紧邻的两条，到头为 null（按钮禁用）。 */
  prevId: string | null;
  nextId: string | null;
  /** 换条目（横跳，不堆返回栈——见 App 的 openFeedItem）。 */
  onOpenItem: (itemId: string) => void;
  /** 回列表；带 feedId 时顺便把订阅源筛选换成只看那个源（面包屑中间那一段）。 */
  onOpenInbox: (feedId?: string) => void;
  /** 「已收录到 X」标签：整屏阅读这份资料。 */
  onOpenBook: (bookId: string) => void;
  /** 一划即收之后原地换成资料阅读器。 */
  onOpenSavedBook: (bookId: string) => void;
}) {
  const item = useInboxStore(s => s.items.find(i => i.id === itemId));
  const feed = useInboxStore(s => s.feeds.find(f => f.id === item?.feedId));
  const markSeen = useInboxStore(s => s.markSeen);
  const saveItem = useInboxStore(s => s.save);
  const ensureContent = useInboxStore(s => s.ensureContent);

  const bubble = useTranslationStore(s => s.bubble);
  const setBubble = useTranslationStore(s => s.setBubble);
  const closeBubble = useTranslationStore(s => s.closeBubble);
  const apiKey = useTranslationStore(s => s.apiKey);
  const loadApiKey = useTranslationStore(s => s.loadApiKey);

  const saveExcerpt = useSaveExcerpt();

  const paneRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // 当前段落只在内存里跟着走：这条还没进库，没有 reading_progress 可写（§5.2）。
  // 一划即收那一刻它就是「接着读」的锚点。
  const positionRef = useRef('para:0');
  const [saving, setSaving] = useState(false);
  const [fetchingContent, setFetchingContent] = useState(false);
  const { busyId, collect, collectTo, dialog, dialogOpen } = useCollectItem();
  const [collectMenuOpen, setCollectMenuOpen] = useState(false);
  // 收录菜单、放进主题弹窗开着时，方向键和空格是给它们用的：不翻篇，也不滚正文
  const shortcutsBlocked = collectMenuOpen || dialogOpen;
  const savedLabel = useSavedTopicLabel();

  // 打开即已看：不留痕的动作里只有这一个写库（红点靠它消）。
  useEffect(() => { void markSeen(itemId); }, [itemId, markSeen]);
  useEffect(() => { void loadApiKey(); }, [loadApiKey]);
  // 离开这一屏（含换条目）时收掉气泡，免得它飘在下一屏上
  useEffect(() => () => { closeBubble(); }, [itemId, closeBubble]);
  // 打开就把焦点落到右栏，不必先点一下正文才能用 j/k 翻篇
  useEffect(() => { paneRef.current?.focus({ preventScroll: true }); }, [itemId]);

  // 只给摘要的源：打开这一屏就现抓一次全文。抓到 store 里自己会补上 contentHtml，
  // 这个 effect 随之重跑并直接返回；抓不动就落回退化视图。
  const hasContent = !!item?.contentHtml;
  const hasLink = !!item?.link;
  useEffect(() => {
    if (hasContent || !hasLink) return;
    let cancelled = false;
    setFetchingContent(true);
    void ensureContent(itemId).finally(() => { if (!cancelled) setFetchingContent(false); });
    return () => { cancelled = true; };
  }, [itemId, hasContent, hasLink, ensureContent]);

  // j/→ 下一篇、k/← 上一篇；在输入框里打字不算翻篇，带修饰键的组合也让给系统。
  // 收录菜单或放进主题弹窗开着时一律不翻篇；落在正文上的空格也拦住，免得菜单开着时底下的正文在滚。
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (embedded || e.metaKey || e.ctrlKey || e.altKey) return;
    if (shortcutsBlocked) {
      const inOverlay = (e.target as HTMLElement | null)?.closest('[role="menu"], [role="dialog"]');
      if (!inOverlay && e.key === ' ') e.preventDefault();
      return;
    }
    if ((e.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"]')) return;
    const to = e.key === 'j' || e.key === 'ArrowRight' ? nextId
      : e.key === 'k' || e.key === 'ArrowLeft' ? prevId
        : null;
    if (!to) return;
    e.preventDefault();
    onOpenItem(to);
  }, [embedded, shortcutsBlocked, nextId, prevId, onOpenItem]);

  const book = useMemo(
    () => (item ? toTempBook(item.id, item.title, item.link) : null),
    [item],
  );

  const handleProgress = useCallback((position: string) => { positionRef.current = position; }, []);

  const handleSelected = useCallback((params: SelectionParams) => {
    setBubble({
      showActionBar: true,
      visible: false,
      x: params.x, y: params.y, yBottom: params.yBottom,
      selectedText: params.selectedText,
      cfiRange: params.cfiRange,
      contextSentence: params.contextSentence,
      result: null, loading: false, error: null, savedId: null,
    });
  }, [setBubble]);

  // 翻译本身不落库，所以在收件箱里可以随便用——只有摘录才算留痕。
  const runTranslate = useCallback(async () => {
    if (!apiKey) {
      setBubble({ showActionBar: false, visible: true, loading: false,
        error: '请先在右上角设置中填写 DeepSeek API Key' });
      return;
    }
    setBubble({ showActionBar: false, visible: true, loading: true, error: null });
    try {
      const result = await translate(bubble.selectedText, bubble.contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [apiKey, bubble.selectedText, bubble.contextSentence, setBubble]);

  const retryTranslate = useCallback(async () => {
    if (!bubble.selectedText || !apiKey) return;
    setBubble({ loading: true, error: null });
    try {
      const result = await translate(bubble.selectedText, bubble.contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [apiKey, bubble.selectedText, bubble.contextSentence, setBubble]);

  /**
   * 留痕动作的统一入口：收录 → 记住读到哪 → 把痕迹落到真书上 → 原地换成资料阅读器。
   * 落痕排在换屏之前，因为换屏这一组件就没了；选区参数在手，不必让用户重新选一遍。
   */
  const keepMark = useCallback(async (write: (bookId: string) => Promise<void>) => {
    if (!item || saving) return;
    setSaving(true);
    try {
      const bookId = await saveItem(item.id);
      const now = Date.now();
      await useBookStore.getState().saveProgress(bookId, {
        cfiPosition: positionRef.current,
        progressPercent: 1,
        lastReadAt: now,
      });
      await write(bookId);
      closeBubble();
      // 阅读器按 id 从 bookStore 里取书，新收的这本得先进内存才打得开
      await useBookStore.getState().loadBooks();
      useBookStore.getState().markOpened(bookId);
      onOpenSavedBook(bookId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '收录失败，请重试');
    } finally {
      setSaving(false);
    }
  }, [item, saving, saveItem, closeBubble, onOpenSavedBook]);

  const saveHighlight = useCallback(() => keepMark(async bookId => {
    await saveExcerpt({
      bookId,
      bookTitle: item?.title ?? '',
      text: bubble.selectedText,
      position: bubble.cfiRange || undefined,
    });
  }), [keepMark, saveExcerpt, item?.title, bubble.selectedText, bubble.cfiRange]);

  const saveTranslated = useCallback(() => {
    if (!bubble.result) return;
    const translation = bubble.result.translation;
    void keepMark(async bookId => {
      await saveExcerpt({
        bookId,
        bookTitle: item?.title ?? '',
        text: bubble.selectedText,
        translation,
        position: bubble.cfiRange || undefined,
      });
    });
  }, [keepMark, saveExcerpt, item?.title, bubble.result, bubble.selectedText, bubble.cfiRange]);

  if (!item || !book) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-[13px] text-muted-foreground">
        <p role="status">{embedded ? '这条已删除，或已不在订阅列表里。' : '这条内容已不在收件箱里。'}</p>
        <Button variant="outline" onClick={() => onOpenInbox()}>{embedded ? '关闭标签' : '返回收件箱'}</Button>
      </div>
    );
  }

  const openOriginal = () => { if (item.link && isTauri()) openUrl(item.link).catch(() => {}); };
  const saved = item.status === 'saved';
  const containerWidth = getReaderWidth(contentRef.current);
  const containerHeight = getReaderHeight(contentRef.current);

  return (
    // tabIndex 让点进正文的鼠标停在这块上（点不可聚焦的元素会聚焦最近的可聚焦祖先），
    // 翻篇快捷键才有地方接得住。放进主题弹窗摆在这块外面：弹窗里的方向键不该翻篇。
    <>
    <div ref={paneRef} tabIndex={-1} onKeyDown={handleKeyDown} className="flex min-h-0 flex-1 flex-col outline-none">
      <div data-tauri-drag-region={embedded ? undefined : 'deep'} className="mb-3 flex min-h-9 shrink-0 items-center gap-3">
        {embedded ? (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{feed?.title ?? '未知来源'}</span>
        ) : (
          <Breadcrumb
            className="flex-1"
            items={[
              { label: '订阅', onClick: () => onOpenInbox() },
              { label: feed?.title ?? '未知来源', onClick: () => onOpenInbox(item.feedId) },
              { label: item.title },
            ]}
          />
        )}
        {!embedded && <div className="flex shrink-0 items-center gap-1">
          <Button variant="outline" size="icon-sm" title="上一篇" aria-label="上一篇"
            disabled={!prevId} onClick={() => { if (prevId) onOpenItem(prevId); }}>
            <ChevronLeft />
          </Button>
          <Button variant="outline" size="icon-sm" title="下一篇" aria-label="下一篇"
            disabled={!nextId} onClick={() => { if (nextId) onOpenItem(nextId); }}>
            <ChevronRight />
          </Button>
        </div>}
        {/* 顶部收录：只收录，留在这一屏（按钮换成「已收录到 X」） */}
        {saved ? (
          <SavedTag
            label={savedLabel(item.savedBookId)}
            onOpen={item.savedBookId ? () => onOpenBook(item.savedBookId!) : undefined}
          />
        ) : (
          <CollectSplitButton
            variant="solid"
            busy={saving || busyId === item.id}
            onCollect={() => void collect(item.id)}
            onCollectTo={() => void collectTo(item.id)}
            onMenuOpenChange={setCollectMenuOpen}
          />
        )}
        {/* 删除 = 置 ignored（所有列表隐藏），toast 带撤销；删完回列表 */}
        <Button
          variant="outline"
          size="sm"
          onClick={() => { void deleteItems([item.id]).then(done => { if (done) onOpenInbox(); }); }}
        >
          删除
        </Button>
      </div>
      <Card className="min-h-0 flex-1 gap-0 overflow-hidden rounded-lg py-0 shadow-none ring-border/40">
        <div className="flex h-full min-h-0 flex-col">
          {item.contentHtml ? (
            <div
              ref={contentRef}
              className="relative min-h-0 flex-1"
              // 点空白收起工具栏，与整屏阅读器同一手（操作条与气泡自己 stopPropagation，
              // 点它们不会关）；按下即关旧的，松开新选区再弹
              onMouseDown={() => { if (bubble.visible || bubble.showActionBar) closeBubble(); }}
            >
              <ArticleReader
                key={item.id}
                book={book}
                html={item.contentHtml}
                settings={READER_SETTINGS_DEFAULTS}
                onProgress={handleProgress}
                onSelect={handleSelected}
                header={(
                  <ItemHeader
                    title={item.title}
                    sourceTitle={feed?.title ?? '未知来源'}
                    publishedAt={item.publishedAt}
                    contentHtml={item.contentHtml}
                  />
                )}
              />
              {/* 没有「复制」：条目是临时 Book（`feed:` 前缀，库里没有这一行），
                  带出处也跳不回来，不如照常复制（见 lib/readerCopy） */}
              {bubble.showActionBar && (
                <SelectionActionBar
                  x={bubble.x}
                  y={bubble.y}
                  yBottom={bubble.yBottom}
                  containerWidth={containerWidth}
                  containerHeight={containerHeight}
                  onTranslate={() => void runTranslate()}
                  onSave={() => void saveHighlight()}
                  hint="摘录后自动收录到未归类"
                />
              )}
              <TranslationBubble
                bubble={bubble}
                containerWidth={containerWidth}
                containerHeight={containerHeight}
                onSave={saveTranslated}
                onClose={closeBubble}
                onRetry={() => void retryTranslate()}
              />
            </div>
          ) : (
            // 没正文的两种状态：外层容器补上 ArticleReader 那一份 720px + 40/32 内边距，
            // 标题位置和正文视图分毫不差。
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-[720px] px-8 py-10">
                <ItemHeader
                  title={item.title}
                  sourceTitle={feed?.title ?? '未知来源'}
                  publishedAt={item.publishedAt}
                  contentHtml={item.contentHtml}
                />
                {fetchingContent ? (
                  <p className="text-[13px] text-muted-foreground" role="status">正在获取全文…</p>
                ) : (
                  <>
                    <p className="text-[13px] leading-relaxed text-muted-foreground">
                      {item.summary ?? '这个源只给了标题，正文要到原文去看。'}
                    </p>
                    {item.link && (
                      <Button variant="link" className="mt-4 px-0" onClick={openOriginal}>
                        <ExternalLink />在浏览器打开原文
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
    {dialog}
    </>
  );
}
