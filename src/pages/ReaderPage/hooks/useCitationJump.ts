import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { Book } from '@/types/book';
import type { Citation } from '@/services/aiChatService';
import type { ReaderHandle } from '@/types/reader';
import { useCanvasStore } from '@/stores/canvasStore';

/**
 * BEV-155：回答原文引用跳转（方案 2：高亮匹配到的句子，可跨多句）。
 * BEV-244：消费工作台/画布发来的「进原书这一处」引用跳转信号。
 * 依赖 useEpub 产出的 displayToCfi/addHighlight/removeHighlight——须在 useEpub **之后**调用。
 */
export function useCitationJump(params: {
  book: Book | undefined;
  ready: boolean;
  displayToCfi: (cfiRange: string) => Promise<void>;
  addHighlight: (cfiRange: string, id: string) => void;
  removeHighlight: (cfiRange: string) => void;
  nonEpubReaderRef: RefObject<ReaderHandle | null>;
  setLeftPanelOpen: Dispatch<SetStateAction<boolean>>;
}) {
  const { book, ready, displayToCfi, addHighlight, removeHighlight, nonEpubReaderRef, setLeftPanelOpen } = params;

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
    setLeftPanelOpen(true); // 保持对话面板可见 ——「返回对话」无需额外操作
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
  }, [book?.format, displayToCfi, addHighlight, removeHighlight, clearCitationHighlight, nonEpubReaderRef, setLeftPanelOpen]);

  // BEV-244：消费工作台/画布发来的「进原书这一处」引用跳转信号。
  // ReaderPage 重挂后再消费 → 切书/召回阅读面板的时序天然对齐（epub 等 rendition ready）；消费即清空，避免重复触发。
  const pendingCitationJump = useCanvasStore(s => s.pendingCitationJump);
  const consumeCitationJump = useCanvasStore(s => s.consumeCitationJump);
  useEffect(() => {
    if (!pendingCitationJump) return;
    if (book?.format === 'epub' && !ready) return; // epub 需等渲染就绪再跳
    void handleCitationJump(pendingCitationJump);
    consumeCitationJump();
  }, [ready, pendingCitationJump, book?.format, handleCitationJump, consumeCitationJump]);

  return { handleCitationJump };
}
