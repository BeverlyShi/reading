/**
 * useBookHighlights — 一本书的高亮与笔记（阅读页用）
 *
 * 数据就是这本书摘录页里带位置的条目（见 services/wiki/highlights）：索引一变（这里写完、或用户在摘录页里
 * 手改保存）就重读一遍。本地先乐观改上，界面不等写盘；写盘失败或那一条已经被手改掉了，提示并以磁盘为准。
 *
 * 新建也是先画后存：块 id 在这里先定好，高亮当场出现，写摘录页（连带刷文件树、索引，要好一会儿）在后台跑。
 * 写完之前对这一条的改动（马上写笔记、换色、删掉）排在写盘之后再落。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { newBlockId } from '@/services/wiki/blockIds';
import { splitExcerptParagraphs } from '@/services/wiki/excerpts';
import {
  normalizeNote, readBookHighlights, writeHighlightChange,
  type Highlight, type HighlightChange, type HighlightColor,
} from '@/services/wiki/highlights';
import { useSaveExcerpt } from '@/hooks/useSaveExcerpt';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';
import { usePageList } from '@/hooks/data';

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
  // 只跟这本书的摘录页：它们任何一页变了（含只改正文）才重读高亮；别的页保存不牵动阅读页
  const excerpts = usePageList({ type: 'excerpt', bookId: enabled ? book?.id : undefined });
  const saveExcerpt = useSaveExcerpt();
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const bookId = enabled ? book?.id : undefined;
  /** 还在写盘的新高亮：id → 写完落到哪一页（失败为 null） */
  const pendingRef = useRef(new Map<string, Promise<string | null>>());

  const reload = useCallback(async () => {
    if (!root || !bookId) {
      setHighlights([]);
      return;
    }
    try {
      const onDisk = await readBookHighlights(root, useWikiIndexStore.getState().index, bookId);
      // 还没写进去的那几条留着（连同写盘前的改动），不然重读一次它们会闪掉
      setHighlights(current => [
        ...onDisk,
        ...current.filter(h => pendingRef.current.has(h.id) && !onDisk.some(d => d.id === h.id)),
      ]);
    } catch { /* 摘录页读不到就当没有高亮，不打断阅读 */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- excerpts 是重读的触发条件，读的是现取的索引
  }, [root, excerpts, bookId]);

  useEffect(() => { void reload(); }, [reload]);

  /** 新加一处高亮（可带笔记）：当场画上，后台写进摘录页；返回它的 id，没法存（没有书 / 没有资料库）返回 null */
  const add = useCallback(({ text, position, color, note }: NewHighlight): string | null => {
    if (!book || !bookId || !root) return null;
    const id = newBlockId();
    setHighlights(list => [...list, {
      id, rel: '', position, color,
      paragraphs: splitExcerptParagraphs(text, position),
      note: note ? normalizeNote(note) : '',
    }]);
    const saved = saveExcerpt({ bookId, bookTitle: book.title, text, position, color, note, blockId: id }, { quiet: true })
      .then(result => {
        pendingRef.current.delete(id);
        if (result) setHighlights(list => list.map(h => (h.id === id ? { ...h, rel: result.rel } : h)));
        else setHighlights(list => list.filter(h => h.id !== id)); // useSaveExcerpt 已经提示过
        return result?.rel ?? null;
      });
    pendingRef.current.set(id, saved);
    return id;
  }, [book, bookId, root, saveExcerpt]);

  const change = useCallback(async (id: string, next: HighlightChange) => {
    const target = highlights.find(h => h.id === id);
    if (!root || !bookId || !target) return;
    setHighlights(list => applyLocally(list, id, next));
    const rel = target.rel || await pendingRef.current.get(id);
    if (!rel) return;
    try {
      const ok = await writeHighlightChange(root, { rel, id }, bookId, next);
      if (!ok) toast.error(t('highlight.gone'));
      useWikiStore.getState().noteExternalWrite(rel);
      void useWikiIndexStore.getState().syncPages([rel]);
      if (!ok) void reload();
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : t('highlight.failed'));
      void reload();
    }
  }, [highlights, root, bookId, reload, t]);

  return { highlights, add, change };
}
