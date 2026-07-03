import { useCallback } from 'react';
import { translate } from '@/services/translationService';
import type { Book } from '@/types/book';
import type { BubbleState } from '@/types/translation';
import { useTranslationStore } from '@/stores/translationStore';

/**
 * 选区气泡的「动作层」：翻译 / 收藏（书签）/ 重试 / 保存译文。
 * 依赖 useEpub 产出的 addHighlight——必须在 useEpub **之后**调用（把 addHighlight 当入参传入）。
 * 注意：handleSelected（仅需 setBubble）须在 useEpub **之前**定义，故不在此 hook 内。
 */
export function useBubbleActions(params: {
  book: Book | undefined;
  bubble: BubbleState;
  apiKey: string;
  addHighlight: (cfiRange: string, id: string) => void;
}) {
  const { book, bubble, apiKey, addHighlight } = params;
  const setBubble    = useTranslationStore(s => s.setBubble);
  const saveTranslation = useTranslationStore(s => s.save);
  const closeBubble  = useTranslationStore(s => s.closeBubble);

  // Step 2 (translate): user clicks translate on action bar
  const handleActionBarTranslate = useCallback(async () => {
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

  // Step 2 (bookmark): save directly, no translation
  const handleActionBarSave = useCallback(async () => {
    if (!book || !bubble.selectedText) return;
    const isWord = bubble.selectedText.trim().split(/\s+/).length <= 4;
    try {
      const t = await saveTranslation({
        bookId: book.id,
        sourceText: bubble.selectedText,
        targetText: '',
        contextSentence: bubble.contextSentence,
        cfiPosition: bubble.cfiRange,
        highlightType: isWord ? 'word' : 'sentence',
        isFlashcard: true,
      });
      addHighlight(bubble.cfiRange, t.id);
    } catch {
      // Silent fail for bookmark
    }
    closeBubble();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bubble, book, saveTranslation, closeBubble]);

  const handleSaveTranslation = useCallback(async () => {
    if (!bubble.result || !book) return;
    const isWord = bubble.selectedText.trim().split(/\s+/).length <= 4;
    const t = await saveTranslation({
      bookId: book.id,
      sourceText: bubble.selectedText,
      targetText: bubble.result.translation,
      contextSentence: bubble.contextSentence,
      cfiPosition: bubble.cfiRange,
      highlightType: isWord ? 'word' : 'sentence',
      isFlashcard: isWord,
    });
    setBubble({ savedId: t.id });
    addHighlight(bubble.cfiRange, t.id);
  }, [bubble, book, saveTranslation, setBubble, addHighlight]);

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

  return { handleActionBarTranslate, handleActionBarSave, handleSaveTranslation, handleRetryTranslation };
}
