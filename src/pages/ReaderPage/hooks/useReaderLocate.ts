import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { parsePosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { RefObject } from 'react';

/** 跳不成时的重试节奏：正文（文章 html / PDF 页占位）还在渲染，等它出来 */
const RETRY_DELAY = 120;
const MAX_TRIES = 25;

/**
 * 待跳转位置（摘录页的「原文位置」）：阅读器就绪后跳一次，跳完（或确定跳不了）回调让调用方清掉待办。
 *
 * 三种位置各走各的路：`para:N` / `page:N` 交给非 EPUB 阅读器的 jumpTo，`epubcfi(…)` 走 EPUB 的
 * Range CFI 跳转。非 EPUB 没有「就绪」信号，改看 jumpTo 跳成没有：正文还没渲染出来就隔一会儿再试，
 * 试满 3 秒还找不到目标段就当它没了——提示一句并照样回调，待办不留在那儿反复触发。
 */
export function useReaderLocate({ locate, onLocated, isEpub, ready, nonEpubReaderRef, displayToCfi }: {
  locate?: string;
  onLocated?: () => void;
  isEpub: boolean;
  /** EPUB rendition 是否已 display 过；非 EPUB 不看它 */
  ready: boolean;
  nonEpubReaderRef: RefObject<ReaderHandle | null>;
  displayToCfi: (cfiRange: string) => Promise<void>;
}) {
  const onLocatedRef = useRef(onLocated);
  onLocatedRef.current = onLocated;

  useEffect(() => {
    if (!locate) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (failure?: string) => {
      if (cancelled) return;
      if (failure) toast.error(failure);
      onLocatedRef.current?.();
    };

    const parsed = parsePosition(locate);
    if (parsed.type === 'unknown') {
      done('没找到摘录对应的原文位置');
      return;
    }
    if (parsed.type === 'cfi') {
      // EPUB 的位置落在非 EPUB 阅读器上（或反过来）不该乱跳，格式对不上就当没这个位置
      if (!isEpub) { done('没找到摘录对应的原文位置'); return; }
      if (!ready) return; // rendition 还没就绪，等 ready 那一轮再来
      displayToCfi(locate).catch(() => {}).finally(() => done());
      return;
    }
    if (isEpub) { done('没找到摘录对应的原文位置'); return; }

    let tries = 0;
    const attempt = () => {
      if (cancelled) return;
      void (nonEpubReaderRef.current?.jumpTo(locate) ?? Promise.resolve(false)).then(ok => {
        if (cancelled) return;
        if (ok) { done(); return; }
        if (++tries >= MAX_TRIES) { done('没找到摘录对应的原文位置'); return; }
        timer = setTimeout(attempt, RETRY_DELAY);
      });
    };
    attempt();

    return () => { cancelled = true; clearTimeout(timer); };
  }, [locate, isEpub, ready, nonEpubReaderRef, displayToCfi]);
}
