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
 * 播客单集（正文里有 a.feed-audio）在正文上方放一个播放器、直接收听；YouTube 视频由 ArticleReader
 * 按 link 嵌入播放器，下面是视频简介。这两类都不现抓全文（对视频页、播客网页跑 Readability 只会抓到杂物），
 * 也不自动转写——收进主题后再手动转写。
 *
 * 只给摘要的源（多数镜像源）在打开这一屏时现抓一次全文（ensureContent），抓到就落库并原地
 * 换成正文；抓不动才退回「标题 + 摘要 + 去浏览器看」那一屏。
 *
 * 「一划即收」：选中文字可以翻译（翻译不落库，不算留痕），一旦点了「摘录」——那是要留痕的
 * 动作——就先把这条收录到未归类拿到真 bookId，把当前段落写进 reading_progress，摘录落到这份
 * 资料的摘录页上，最后原地把这一屏换成资料阅读器。用户感知是面包屑从「订阅 › 来源 › 标题」
 * 变成资料阅读器的「标题」，位置不跳。
 *
 * 长相与资料阅读器一致（阅读页统一）：不套卡片、整栏铺白，正文上方是同一只文档头（DocHeadBar）——
 * 左「源名 · 发布时间 · N 分钟」+ 收录（实心主色分裂按钮，订阅里这是每篇都要做的决定）/ 已收录到 X；
 * 右纯图标：删除、阅读设置、⤢ 专注（只在标签里有）。标题只在标签（或整页的面包屑）上，正文里不再写一遍。
 * 字体字号读资料阅读器同一份 settingsStore.reader，「阅读设置」改的也是它。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { openUrl } from '@/platform';
import { ChevronLeft, ChevronRight, ExternalLink, Trash2 } from '@/components/ui/icons';
import { toast } from 'sonner';
import { Breadcrumb } from '@/components/Breadcrumb';
import { ArticleReader } from '@/components/ArticleReader';
import { DOC, DOC_CARD, DOC_H1, DOC_WRAP } from '@/components/wiki/docLayout';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import { TranslationBubble } from '@/components/TranslationBubble';
import { Button } from '@/components/ui/button';
import i18n, { currentUiLanguage } from '@/i18n';
import { DocHeadBar, DocHeadFocusButton, DOC_HEAD_ICON_BTN } from '@/pages/ReaderPage/components/ReaderDocHead';
import { useInboxStore } from '@/stores/inboxStore';
import { useBookStore } from '@/stores/bookStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useSaveExcerpt } from '@/hooks/useSaveExcerpt';
import { translate } from '@/services/translationService';
import { isTauri } from '@/services/env';
import { feedAudioUrl, stripFeedAudio } from '@/services/feed/feedMedia';
import { getYouTubeVideoId } from '@/services/youtube';
import { getReaderHeight, getReaderWidth } from '@/pages/ReaderPage/helpers';
import type { Book } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import { CollectSplitButton, SavedTag, useCollectItem, useSavedTopicLabel } from './CollectControls';
import { deleteItems } from './feedActions';
import { feedItemShortId } from '@reading/core/tools';
import { aiCompanionAvailable, askAiAbout } from '@/services/aiCompanion';
import { magazineIssueFormat } from '@/services/feed/magazineFeeds';
import { FeedEbookPane } from './FeedEbookPane';

/**
 * 播客单集的播放器：原生音频控件，点了才开始加载（preload=none，打开条目不白拉一整集）。
 * 这里只是试听，不转写；收进主题后在音视频页里才有波形、倍速与转写。
 */
function FeedAudioPlayer({ src }: { src: string }) {
  const { t } = useTranslation('feeds');
  const [failed, setFailed] = useState(false);
  return (
    <div className="mb-6">
      <audio
        controls
        preload="none"
        src={src}
        aria-label={t('reader.audioPlayer')}
        className="w-full"
        onError={() => setFailed(true)}
      />
      {failed && <p role="status" className="mt-2 text-meta text-muted-foreground">{t('reader.audioFailed')}</p>}
    </div>
  );
}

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

/** 发布时间：zh `2026 年 9 月 10 日 07:50` / en `Sep 10, 2026 07:50`（元信息那一行的中间一段）。 */
export function formatPublishedAt(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = currentUiLanguage() === 'en'
    ? new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric' }).format(d)
    : '';
  return i18n.t('feeds:reader.publishedAt', {
    year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), date, time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  });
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
 * 条目正文的入口：外刊的一期（条目链接是这一期的 epub / PDF 文件）直接用阅读器打开这本书（FeedEbookPane），
 * 其余照旧是订阅正文（FeedArticlePane）。
 */
export function FeedItemReaderPane(props: FeedItemReaderPaneProps) {
  const isIssue = useInboxStore(s => magazineIssueFormat(s.items.find(i => i.id === props.itemId)?.link) != null);
  if (isIssue) {
    return (
      <FeedEbookPane
        itemId={props.itemId}
        embedded={props.embedded ?? false}
        focus={props.focus}
        listLabel={props.listLabel}
        onOpenInbox={props.onOpenInbox}
        onOpenBook={props.onOpenBook}
      />
    );
  }
  return <FeedArticlePane {...props} />;
}

type FeedItemReaderPaneProps = Parameters<typeof FeedArticlePane>[0];

function FeedArticlePane({
  itemId, listLabel, prevId, nextId, embedded = false, focus, onOpenItem, onOpenInbox, onOpenBook, onOpenSavedBook,
}: {
  itemId: string;
  /** 整页时面包屑第二格：从哪一层点开的（「全部条目」或分类名），点了回那一层 */
  listLabel?: string;
  /**
   * 嵌在原文标签里（每日速递、全部条目的标签工作区）：不出面包屑与上一篇 / 下一篇按钮（标签就是位置，
   * 条目工作区的 ‹ › 在页头），顶上一行只剩文档头；j / k 照旧按 prevId / nextId 换篇。删掉之后 onOpenInbox 由调用方关掉这个标签。
   */
  embedded?: boolean;
  /** 专注态（速递标签里才给）：文档头出 ⤢，专注时 Esc 退出 */
  focus?: { focused: boolean; onToggle: () => void };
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
  const { t } = useTranslation('feeds');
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
  const isVideo = !!getYouTubeVideoId(item?.link);
  useEffect(() => {
    if (hasContent || !hasLink || isVideo) return;
    let cancelled = false;
    setFetchingContent(true);
    void ensureContent(itemId).finally(() => { if (!cancelled) setFetchingContent(false); });
    return () => { cancelled = true; };
  }, [itemId, hasContent, hasLink, isVideo, ensureContent]);

  // 播客：正文最前面那个音频链接换成播放器，正文里不再显示它
  const audioUrl = useMemo(() => feedAudioUrl(item?.contentHtml), [item?.contentHtml]);
  const bodyHtml = useMemo(() => {
    if (!item?.contentHtml) return isVideo ? '<p></p>' : null;
    return audioUrl ? stripFeedAudio(item.contentHtml) || '<p></p>' : item.contentHtml;
  }, [item?.contentHtml, audioUrl, isVideo]);

  // j/→ 下一篇、k/← 上一篇；在输入框里打字不算翻篇，带修饰键的组合也让给系统。
  // 收录菜单或放进主题弹窗开着时一律不翻篇；落在正文上的空格也拦住，免得菜单开着时底下的正文在滚。
  const bubbleShown = bubble.visible || bubble.showActionBar;
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    // 专注态里 Esc 退出专注（选区工具栏 / 翻译气泡 / 菜单开着时先让它们收）
    if (e.key === 'Escape' && focus?.focused && !shortcutsBlocked && !bubbleShown) {
      e.preventDefault();
      focus.onToggle();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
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
  }, [focus, bubbleShown, shortcutsBlocked, nextId, prevId, onOpenItem]);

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
        error: t('reader.needApiKey') });
      return;
    }
    setBubble({ showActionBar: false, visible: true, loading: true, error: null });
    try {
      const result = await translate(bubble.selectedText, bubble.contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [apiKey, bubble.selectedText, bubble.contextSentence, setBubble, t]);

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
      toast.error(error instanceof Error ? error.message : t('collect.failed'));
    } finally {
      setSaving(false);
    }
  }, [item, saving, saveItem, closeBubble, onOpenSavedBook, t]);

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
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-ui text-muted-foreground">
        <p role="status">{embedded ? t('reader.goneEmbedded') : t('reader.gone')}</p>
        <Button variant="outline" onClick={() => onOpenInbox()}>{embedded ? t('reader.closeTab') : t('reader.backToFeeds')}</Button>
      </div>
    );
  }

  const openOriginal = () => { if (item.link && isTauri()) openUrl(item.link).catch(() => {}); };
  const saved = item.status === 'saved';
  const containerWidth = getReaderWidth(contentRef.current);
  const containerHeight = getReaderHeight(contentRef.current);

  const meta = [
    feed?.title ?? t('reader.unknownSource'),
    item.publishedAt != null ? formatPublishedAt(item.publishedAt) : null,
    item.contentHtml ? t('reader.minutes', { count: estimateReadingMinutes(item.contentHtml) }) : null,
  ].filter(Boolean).join(' · ');

  return (
    // tabIndex 让点进正文的鼠标停在这块上（点不可聚焦的元素会聚焦最近的可聚焦祖先），
    // 翻篇快捷键才有地方接得住。放进主题弹窗摆在这块外面：弹窗里的方向键不该翻篇。
    <>
    <div ref={paneRef} tabIndex={-1} onKeyDown={handleKeyDown} className="flex h-full min-h-0 flex-1 flex-col bg-background outline-none">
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
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="outline" size="icon-sm" title={t('reader.prev')} aria-label={t('reader.prev')}
              disabled={!prevId} onClick={() => { if (prevId) onOpenItem(prevId); }}>
              <ChevronLeft className="size-3" />
            </Button>
            <Button variant="outline" size="icon-sm" title={t('reader.next')} aria-label={t('reader.next')}
              disabled={!nextId} onClick={() => { if (nextId) onOpenItem(nextId); }}>
              <ChevronRight className="size-3" />
            </Button>
          </div>
        </div>
      )}
      <DocHeadBar
        left={(
          <>
            <span>{meta}</span>
            {/* 收录：只收录，留在这一屏（按钮换成「已收录到 X」） */}
            {saved ? (
              <>
                <span>·</span>
                <SavedTag
                  label={savedLabel(item.savedBookId)}
                  onOpen={item.savedBookId ? () => onOpenBook(item.savedBookId!) : undefined}
                />
              </>
            ) : (
              <CollectSplitButton
                variant="solid"
                className="ml-1"
                busy={saving || busyId === item.id}
                onCollect={() => void collect(item.id)}
                onCollectTo={() => void collectTo(item.id)}
                onMenuOpenChange={setCollectMenuOpen}
              />
            )}
          </>
        )}
        tools={(
          <>
            {/* 删除 = 置 ignored（所有列表隐藏），toast 带撤销；删完回列表 / 关标签 */}
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('bulk.delete')}
              title={t('bulk.delete')}
              className={DOC_HEAD_ICON_BTN}
              onClick={() => { void deleteItems([item.id]).then(done => { if (done) onOpenInbox(); }); }}
            >
              <Trash2 className="size-3" />
            </Button>
            {focus && <DocHeadFocusButton focused={focus.focused} onToggle={focus.onToggle} />}
          </>
        )}
      />
      {bodyHtml ? (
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
            html={bodyHtml}
            title={item.title}
            header={audioUrl ? <FeedAudioPlayer key={audioUrl} src={audioUrl} /> : undefined}
            onProgress={handleProgress}
            onSelect={handleSelected}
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
              hint={t('reader.excerptHint')}
              onAskAi={aiCompanionAvailable() && item ? () => {
                if (askAiAbout(bubble.selectedText ?? '', { kind: 'feed_item', title: item.title, short_id: feedItemShortId(item.id) })) closeBubble();
              } : undefined}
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
        // 没正文的两种状态：外壳与 ArticleReader 同一张页面（页面名 + 摘要与去浏览器看）
        <div className="min-h-0 flex-1">
          <div className={DOC_WRAP}><div className={DOC}><div className={DOC_CARD}>
            <h1 className={DOC_H1}>{item.title}</h1>
            {fetchingContent ? (
              <p className="text-ui text-muted-foreground" role="status">{t('reader.fetchingContent')}</p>
            ) : (
              <>
                <p className="text-ui leading-prose text-muted-foreground">
                  {item.summary ?? t('reader.titleOnly')}
                </p>
                {item.link && (
                  <Button variant="link" className="mt-4 px-0" onClick={openOriginal}>
                    <ExternalLink className="size-3" />{t('reader.openInBrowser')}
                  </Button>
                )}
              </>
            )}
          </div></div></div>
        </div>
      )}
    </div>
    {dialog}
    </>
  );
}
