import { useEffect } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { parsePosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { RefObject } from 'react';
import { useLatest } from '@/hooks/useLatest';

/** 跳不成时的重试节奏：正文（文章 html / PDF 页占位）还在渲染，等它出来 */
const RETRY_DELAY = 120;
const MAX_TRIES = 25;

/**
 * 待跳转位置（摘录页的「原文位置」、正文里的书角标）：阅读器就绪后跳一次，跳完（或确定跳不了）回调让调用方清掉待办。
 *
 * 正文不在屏幕上时先按住不跳（active=false）：标签页把没激活的那一栏 `hidden` 掉，
 * 滚动落在 display:none 的子树里等于没滚，jumpTo 却会照样报成功——位置就这么被吃掉了。
 * 等外面把正文切出来（阅读屏恢复完标签、焦点回到正文）再开跳。
 *
 * 三种位置各走各的路：`para:N` / `page:N` 交给非 EPUB 阅读器的 jumpTo，`epubcfi(…)` 走 EPUB 的
 * Range CFI 跳转。非 EPUB 没有「就绪」信号，改看 jumpTo 跳成没有：正文还没渲染出来就隔一会儿再试，
 * 试满 3 秒还找不到目标段就当它没了——提示一句并照样回调，待办不留在那儿反复触发。
 */
export function useReaderLocate({ locate, onLocated, isEpub, ready, nonEpubReaderRef, displayToCfi, active = true }: {
  locate?: string;
  onLocated?: () => void;
  isEpub: boolean;
  /** 正文是不是屏幕上当前这一页；false 时先不跳 */
  active?: boolean;
  /** EPUB rendition 是否已 display 过；非 EPUB 不看它 */
  ready: boolean;
  nonEpubReaderRef: RefObject<ReaderHandle | null>;
  displayToCfi: (cfiRange: string) => Promise<void>;
}) {
  const onLocatedRef = useLatest(onLocated);

  useEffect(() => {
    if (!locate || !active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const notFound = i18n.t('reader:locate.notFound');
    const done = (failure?: string) => {
      if (cancelled) return;
      if (failure) toast.error(failure);
      onLocatedRef.current?.();
    };

    const parsed = parsePosition(locate);
    if (parsed.type === 'unknown') {
      done(notFound);
      return;
    }
    if (parsed.type === 'cfi') {
      // EPUB 的位置落在非 EPUB 阅读器上（或反过来）不该乱跳，格式对不上就当没这个位置
      if (!isEpub) { done(notFound); return; }
      if (!ready) return; // rendition 还没就绪，等 ready 那一轮再来
      displayToCfi(locate).catch(() => {}).finally(() => done());
      return;
    }
    if (isEpub) { done(notFound); return; }

    let tries = 0;
    const attempt = () => {
      if (cancelled) return;
      void (nonEpubReaderRef.current?.jumpTo(locate) ?? Promise.resolve(false)).then(ok => {
        if (cancelled) return;
        if (ok) { done(); return; }
        if (++tries >= MAX_TRIES) { done(notFound); return; }
        timer = setTimeout(attempt, RETRY_DELAY);
      });
    };
    attempt();

    return () => { cancelled = true; clearTimeout(timer); };
  }, [locate, active, isEpub, ready, nonEpubReaderRef, displayToCfi]);
}
