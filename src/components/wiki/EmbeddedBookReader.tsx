/**
 * EmbeddedBookReader — 主题工作区「原文」标签里直接读（article / pdf / epub）；专注态（整屏阅读）也是它，
 * 未归类原文的阅读壳（ReaderFocusPage）同样装它。
 *
 * 装的是 ReaderPage：不沉浸、Esc 不离开、一行文档头（作者 · 格式 · 所在主题 + 目录 / 设置 / 专注）在阅读器自己顶上，
 * 进度卸载即存、首次挂载标记已读——这些都归阅读器，这里只管外壳：
 * - 铺满标签内容区，不套 DOC_WRAP 滚动与文档卡片，滚动与版心由阅读器自己管；
 * - 沿用原文卡片的标记（article「原文」、data-peek）与焦点上报：鼠标按下 / 焦点进来就让所在栏获得焦点；
 * - EPUB 正文在 iframe 里，按下事件冒不到外层文档，另把 iframe 文档里的 pointerdown 转成焦点上报。
 * transcript 不在这里（装音视频原文页），照片集同理，分发见 WikiPageShell 的 BookTabCard。
 */

import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ReaderPage } from '@/pages/ReaderPage';
import type { Book } from '@/types/book';
import type { ReaderEmbedded } from '@/types/reader';
import { bookTabRel } from './DocCard';

/** 装阅读器读的格式；transcript / photos 各有自己的页面 */
const EMBEDDED_FORMATS: ReadonlySet<Book['format']> = new Set(['article', 'pdf', 'epub']);

export function canReadInTab(format: Book['format']): boolean {
  return EMBEDDED_FORMATS.has(format);
}

/**
 * iframe 里的按下事件转成焦点上报：iframe 是阅读器翻章时换的，盯住子树里新挂的 iframe，
 * 每次 load 后重新绑到它的文档上。跨域 iframe（文章里嵌的视频）读不到文档，靠父窗口失焦兜底——
 * 点进 iframe 时父窗口先 blur，activeElement 落在那个 iframe 上。
 */
function useIframeFocusRelay(rootRef: RefObject<HTMLElement | null>, onFocusIn: () => void) {
  const onFocusInRef = useRef(onFocusIn);
  onFocusInRef.current = onFocusIn;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const relay = () => onFocusInRef.current();
    const bound = new Map<HTMLIFrameElement, Document | null>();

    const bindDoc = (frame: HTMLIFrameElement) => {
      let doc: Document | null = null;
      try { doc = frame.contentDocument; } catch { doc = null; }
      const prev = bound.get(frame);
      if (prev === doc) return;
      prev?.removeEventListener('pointerdown', relay, true);
      doc?.addEventListener('pointerdown', relay, true);
      bound.set(frame, doc);
    };
    const onLoad = (e: Event) => bindDoc(e.currentTarget as HTMLIFrameElement);
    const track = (frame: HTMLIFrameElement) => {
      if (!bound.has(frame)) frame.addEventListener('load', onLoad);
      bindDoc(frame);
    };

    root.querySelectorAll('iframe').forEach(track);
    // 只看新挂上的节点里有没有 iframe：PDF 文字层、文章图片的变动都不必整树重扫
    const observer = new MutationObserver(records => {
      for (const record of records) {
        record.addedNodes.forEach(node => {
          if (node instanceof HTMLIFrameElement) track(node);
          else if (node instanceof Element) node.querySelectorAll('iframe').forEach(track);
        });
      }
    });
    observer.observe(root, { childList: true, subtree: true });

    let blurTimer: ReturnType<typeof setTimeout> | undefined;
    const onWindowBlur = () => {
      clearTimeout(blurTimer);
      // activeElement 在 blur 之后才换到 iframe 上，等一拍再看
      blurTimer = setTimeout(() => {
        const active = document.activeElement;
        if (active instanceof HTMLIFrameElement && root.contains(active)) relay();
      }, 0);
    };
    window.addEventListener('blur', onWindowBlur);

    return () => {
      observer.disconnect();
      window.removeEventListener('blur', onWindowBlur);
      clearTimeout(blurTimer);
      bound.forEach((doc, frame) => {
        frame.removeEventListener('load', onLoad);
        doc?.removeEventListener('pointerdown', relay, true);
      });
    };
  }, [rootRef]);
}

export function EmbeddedBookReader({ bookId, active, onFocusIn, focused, onToggleFocus, onOpenTopic, topicRel, locate, onLocated }: {
  bookId: string;
  /** 聚焦栏的当前标签就是它：只有这时键盘翻页、Esc 才归阅读器 */
  active: boolean;
  /** 阅读器里有鼠标按下或焦点进来：让所在栏获得焦点 */
  onFocusIn: () => void;
  /** 正处于专注态（整屏阅读）：文档头的 ⤢ 是按下态，Esc 退出专注 */
  focused?: boolean;
  /** 文档头的 ⤢：进 / 出专注态 */
  onToggleFocus: () => void;
  /** 文档头里的所在主题 chip */
  onOpenTopic?: (rel: string) => void;
  /** 所在主题工作区的主题 rel：书不属于它时文档头出「放进「主题」」；不在主题工作区就不给 */
  topicRel?: string;
  /** 待跳转位置（摘录页的「原文位置」）：阅读器就绪后跳过去 */
  locate?: string;
  /** 跳完（或确定跳不了）：调用方把待跳转位置清掉 */
  onLocated?: () => void;
}) {
  const { t } = useTranslation('editor');
  const rootRef = useRef<HTMLElement>(null);
  const onToggleFocusRef = useRef(onToggleFocus);
  onToggleFocusRef.current = onToggleFocus;
  const onOpenTopicRef = useRef(onOpenTopic);
  onOpenTopicRef.current = onOpenTopic;
  const canOpenTopic = !!onOpenTopic;
  // 调用方每次渲染都给新的回调；阅读器拿到的对象保持同一个引用，免得跟着重新初始化
  const embedded = useMemo<ReaderEmbedded>(() => ({
    focused,
    onToggleFocus: () => onToggleFocusRef.current(),
    topicRel,
    onOpenTopic: canOpenTopic ? (rel: string) => onOpenTopicRef.current?.(rel) : undefined,
  }), [focused, topicRel, canOpenTopic]);
  useIframeFocusRelay(rootRef, onFocusIn);

  return (
    <article
      ref={rootRef}
      aria-label={t('bookCitation.source')}
      data-peek={bookTabRel(bookId)}
      data-embedded-reader=""
      onMouseDownCapture={onFocusIn}
      onFocusCapture={onFocusIn}
      className="h-full min-h-0 overflow-hidden bg-background"
    >
      <ReaderPage key={bookId} bookId={bookId} active={active} embedded={embedded} locate={locate} onLocated={onLocated} />
    </article>
  );
}
