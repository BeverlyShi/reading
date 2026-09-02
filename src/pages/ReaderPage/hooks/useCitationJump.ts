import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Book } from '@/types/book';
import type { Citation } from '@/services/aiChatService';
import type { ReaderHandle } from '@/types/reader';
import { useAgentShellStore } from '@/stores/agentShellStore';

/**
 * BEV-155：回答原文引用跳转（方案 2：高亮匹配到的句子，可跨多句），并把该能力注册进
 * agentShellStore——助手浮层挂在页面栈外面，ChatPanel 的引用点击只能靠这条回调线找回原文。
 * （原先同文件里 BEV-244「消费工作台/画布发来的跳转信号」那半已随画布退役连同 citationJumpStore 删除。）
 * 依赖 useEpub 产出的 displayToCfi/addHighlight/removeHighlight——须在 useEpub **之后**调用。
 */
export function useCitationJump(params: {
  book: Book | undefined;
  displayToCfi: (cfiRange: string) => Promise<void>;
  addHighlight: (cfiRange: string, id: string) => void;
  removeHighlight: (cfiRange: string) => void;
  nonEpubReaderRef: RefObject<ReaderHandle | null>;
}) {
  const { book, displayToCfi, addHighlight, removeHighlight, nonEpubReaderRef } = params;

  // 当前引用高亮的句子 CFI 列表（含 3s 自动淡出计时器）。再次跳转/超时会先清掉上一处。
  const citationHlRef = useRef<{ cfis: string[]; timer: ReturnType<typeof setTimeout> } | null>(null);
  // 跳转进行中守卫：避免重复点击时 display() 互相打断（epubjs「正在显示」会 reject）
  const citationJumpingRef = useRef(false);
  const clearCitationHighlight = useCallback(() => {
    const prev = citationHlRef.current;
    if (prev) { clearTimeout(prev.timer); prev.cfis.forEach(removeHighlight); citationHlRef.current = null; }
  }, [removeHighlight]);
  const handleCitationJump = useCallback(async (citation: Citation) => {
    const { jumpCfi, highlightCfis } = citation;
    if (!jumpCfi || citationJumpingRef.current) return;
    citationJumpingRef.current = true;
    try {
      if (book?.format === 'epub') {
        clearCitationHighlight();
        await displayToCfi(jumpCfi);
        requestAnimationFrame(() => {
          highlightCfis.forEach((cfi, i) => addHighlight(cfi, `citation-jump-${i}`));
          const timer = setTimeout(() => {
            highlightCfis.forEach(removeHighlight);
            if (citationHlRef.current?.timer === timer) citationHlRef.current = null;
          }, 3000);
          citationHlRef.current = { cfis: highlightCfis, timer };
        });
      } else {
        // 文章 / 纯文本：jumpTo 内部已含临时高亮
        nonEpubReaderRef.current?.removeHighlight();
        await nonEpubReaderRef.current?.jumpTo(jumpCfi);
      }
    } finally {
      citationJumpingRef.current = false;
    }
  }, [book?.format, displayToCfi, addHighlight, removeHighlight, clearCitationHighlight, nonEpubReaderRef]);

  // 把跳转能力挂到全局助手外壳上：注册返回的注销函数直接当 cleanup（注销是幂等的，
  // 新页面已注册时旧页面的注销不会把它顶掉，见 agentShellStore.registerCitationJump）。
  const registerCitationJump = useAgentShellStore(s => s.registerCitationJump);
  useEffect(() => registerCitationJump(handleCitationJump), [registerCitationJump, handleCitationJump]);

  return { handleCitationJump };
}
