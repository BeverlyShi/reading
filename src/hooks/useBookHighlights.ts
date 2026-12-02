/**
 * useBookHighlights — 一本书的高亮与笔记（阅读页用）
 *
 * 数据就是这本书摘录页里带位置的条目（见 services/wiki/highlights）：索引一变（这里写完、或用户在摘录页里
 * 手改保存）就重读一遍。本地先乐观改上，界面不等写盘；写盘失败或那一条已经被手改掉了，提示并以磁盘为准。
 */

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { splitExcerptParagraphs } from '@/services/wiki/excerpts';
import {
  normalizeNote, readBookHighlights, writeHighlightChange,
  type Highlight, type HighlightChange, type HighlightColor,
} from '@/services/wiki/highlights';
import { useSaveExcerpt } from '@/hooks/useSaveExcerpt';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';

export interface NewHighlight {
  text: string;
  position: string;
  color: HighlightColor;
  note?: string;
}

function applyLocally(list: Highlight[], id: string, change: HighlightChange): Highlight[] {
  if (change.kind === 'delete') return list.filter(h => h.id !== id);
  return list.map(h => {
    if (h.id !== id) return h;
    return change.kind === 'color' ? { ...h, color: change.color } : { ...h, note: normalizeNote(change.note) };
  });
}

export function useBookHighlights(book: Pick<Book, 'id' | 'title'> | undefined, enabled = true) {
  const { t } = useTranslation('reader');
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const saveExcerpt = useSaveExcerpt();
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const bookId = enabled ? book?.id : undefined;

  const reload = useCallback(async () => {
    if (!root || !bookId) {
      setHighlights([]);
      return;
    }
    try {
      setHighlights(await readBookHighlights(root, index, bookId));
    } catch { /* 摘录页读不到就当没有高亮，不打断阅读 */ }
  }, [root, index, bookId]);

  useEffect(() => { void reload(); }, [reload]);

  /** 新加一处高亮（可带笔记），写进摘录页；返回它的 id，失败返回 null（useSaveExcerpt 已经提示过） */
  const add = useCallback(async ({ text, position, color, note }: NewHighlight): Promise<string | null> => {
    if (!book || !bookId) return null;
    const saved = await saveExcerpt({ bookId, bookTitle: book.title, text, position, color, note }, { quiet: true });
    if (!saved) return null;
    const created: Highlight = {
      id: saved.blockId, rel: saved.rel, position, color,
      paragraphs: splitExcerptParagraphs(text, position),
      note: note ? normalizeNote(note) : '',
    };
    setHighlights(list => (list.some(h => h.id === created.id) ? list : [...list, created]));
    return created.id;
  }, [book, bookId, saveExcerpt]);

  const change = useCallback(async (id: string, next: HighlightChange) => {
    const target = highlights.find(h => h.id === id);
    if (!root || !bookId || !target) return;
    setHighlights(list => applyLocally(list, id, next));
    try {
      const ok = await writeHighlightChange(root, target, bookId, next);
      if (!ok) toast.error(t('highlight.gone'));
      useWikiStore.getState().noteExternalWrite(target.rel);
      useWikiIndexStore.getState().updatePageSoon(target.rel);
      if (!ok) void reload();
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : t('highlight.failed'));
      void reload();
    }
  }, [highlights, root, bookId, reload, t]);

  return { highlights, add, change };
}
