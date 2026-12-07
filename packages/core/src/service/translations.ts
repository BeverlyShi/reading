/**
 * 划词翻译的存档（契约 1.8 translations.*，架构 v2 任务 B4）：原界面 translationService 的裸 SQL 原样搬来。
 * 浏览器安全：服务进程用，没有服务进程时（测试、浏览器预览）界面进程内跑同一份。没有订阅方，不发变更。
 */
import type { PartialHandlers } from '../api/client.js';
import type { SqlExecutor } from '../db/types.js';

interface TranslationRow {
  id: string;
  book_id: string;
  source_text: string;
  target_text: string;
  context_sentence: string | null;
  cfi_position: string | null;
  highlight_type: string;
  provider: string;
  created_at: number;
  is_flashcard: number;
}

/** 目前只有一家翻译服务，存档照旧记它的名字 */
const PROVIDER = 'deepseek';

function toTranslation(row: TranslationRow) {
  return {
    id: row.id,
    bookId: row.book_id,
    sourceText: row.source_text,
    targetText: row.target_text,
    ...(row.context_sentence != null ? { contextSentence: row.context_sentence } : {}),
    ...(row.cfi_position != null ? { cfiPosition: row.cfi_position } : {}),
    highlightType: row.highlight_type === 'sentence' ? ('sentence' as const) : ('word' as const),
    provider: row.provider,
    createdAt: row.created_at,
    isFlashcard: row.is_flashcard === 1,
  };
}

export function createTranslationHandlers(db: SqlExecutor): PartialHandlers {
  return {
    'translations.list': async ({ bookId }) => {
      const rows = await db.select<TranslationRow[]>(
        'SELECT * FROM translations WHERE book_id = ? ORDER BY created_at DESC',
        [bookId],
      );
      return rows.map(toTranslation);
    },
    'translations.save': async p => {
      const row: TranslationRow = {
        id: globalThis.crypto.randomUUID(),
        book_id: p.bookId,
        source_text: p.sourceText,
        target_text: p.targetText,
        context_sentence: p.contextSentence ?? null,
        cfi_position: p.cfiPosition ?? null,
        highlight_type: p.highlightType,
        provider: PROVIDER,
        created_at: Date.now(),
        is_flashcard: p.isFlashcard ? 1 : 0,
      };
      await db.execute(
        `INSERT INTO translations
           (id, book_id, source_text, target_text, context_sentence,
            cfi_position, highlight_type, provider, created_at, is_flashcard)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.id, row.book_id, row.source_text, row.target_text, row.context_sentence,
          row.cfi_position, row.highlight_type, row.provider, row.created_at, row.is_flashcard],
      );
      return toTranslation(row);
    },
    'translations.delete': async ({ id }) => {
      await db.execute('DELETE FROM translations WHERE id = ?', [id]);
      return null;
    },
  };
}
