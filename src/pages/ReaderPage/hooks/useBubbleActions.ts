import { useCallback } from 'react';
import i18n from '@/i18n';
import { translate } from '@/services/translationService';
import type { Book } from '@/types/book';
import type { BubbleState } from '@/types/translation';
import { copySelectionAsBookRef } from '@/lib/readerCopy';
import { useSaveExcerpt } from '@/hooks/useSaveExcerpt';
import { useTranslationStore } from '@/stores/translationStore';

/**
 * 选区气泡的「动作层」：翻译 / 摘录 / 复制 / 重试 / 存译文为摘录。
 * 摘录落到这份资料的摘录页（见 useSaveExcerpt），老的 translations 表不再写入。
 * 带位置的摘录就是阅读页的高亮：摘录页一更新，useReaderHighlights 读回来画上，这里不再自己画。
 * 注意：handleSelected（仅需 setBubble）须在 useEpub **之前**定义，故不在此 hook 内。
 */
export function useBubbleActions(params: {
  book: Book | undefined;
  bubble: BubbleState;
  apiKey: string;
}) {
  const { book, bubble, apiKey } = params;
  const setBubble    = useTranslationStore(s => s.setBubble);
  const saveExcerpt  = useSaveExcerpt();
  const closeBubble  = useTranslationStore(s => s.closeBubble);

  // Step 2 (translate): user clicks translate on action bar
  const handleActionBarTranslate = useCallback(async () => {
    if (!apiKey) {
      setBubble({ showActionBar: false, visible: true, loading: false,
        error: i18n.t('reader:translation.noApiKeyTopRight') });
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

  // Step 2 (excerpt): 直接摘录，不翻译（画不了高亮的 PDF / 纯文本用；文章与 EPUB 走「高亮」）
  const handleActionBarSave = useCallback(async () => {
    if (!book || !bubble.selectedText) return;
    await saveExcerpt({
      bookId: book.id,
      bookTitle: book.title,
      text: bubble.selectedText,
      position: bubble.cfiRange || undefined,
    });
    closeBubble();
  }, [bubble.selectedText, bubble.cfiRange, book, saveExcerpt, closeBubble]);

  // Step 2 (copy): 复制原文，剪贴板顺带记住「出自这本书的哪里」。
  // EPUB 的 Cmd+C 在桌面 app 里不触发任何监听（沙箱 iframe，见 lib/readerCopy），这个按钮是它唯一的路
  const handleActionBarCopy = useCallback(async () => {
    if (!book || !bubble.selectedText) return;
    await copySelectionAsBookRef({ selectedText: bubble.selectedText, cfiRange: bubble.cfiRange }, book.id);
    closeBubble();
  }, [book, bubble.selectedText, bubble.cfiRange, closeBubble]);

  const handleSaveTranslation = useCallback(async () => {
    if (!bubble.result || !book) return;
    const saved = await saveExcerpt({
      bookId: book.id,
      bookTitle: book.title,
      text: bubble.selectedText,
      translation: bubble.result.translation,
      position: bubble.cfiRange || undefined,
    });
    if (!saved) return;
    setBubble({ savedId: saved.blockId });
  }, [bubble, book, saveExcerpt, setBubble]);

  const handleRetryTranslation = useCallback(async () => {
    if (!bubble.selectedText || !apiKey) return;
    setBubble({ loading: true, error: null });
    try {
      const result = await translate(bubble.selectedText, bubble.contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [bubble.selectedText, bubble.contextSentence, apiKey, setBubble]);

  return { handleActionBarTranslate, handleActionBarSave, handleActionBarCopy, handleSaveTranslation, handleRetryTranslation };
}
