import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import { getDb } from './db';
import { appFetch } from './httpClient';
import type { Translation, TranslationResult } from '@/types/translation';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

export async function translate(
  selectedText: string,
  contextSentence: string,
  apiKey: string,
): Promise<TranslationResult> {
  const isShort = selectedText.trim().split(/\s+/).length <= 4;

  const systemPrompt =
    'You are an English reading assistant. Respond ONLY with valid JSON, no markdown.';

  const userPrompt = isShort
    ? `Word/phrase: "${selectedText}"\nContext: "${contextSentence.slice(0, 200)}"\n` +
      `JSON format: {"translation":"中文","partOfSpeech":"noun/verb/adj/adv/phrase","explanation":"简短释义"}`
    : `Sentence: "${selectedText}"\n` +
      `JSON format: {"translation":"中文翻译","partOfSpeech":"","explanation":""}`;

  const res = await appFetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user',   content: userPrompt },
      ],
      response_format: { type: 'json_object' },
      max_tokens: 200,
      temperature: 0.3,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`DeepSeek ${res.status}: ${text.slice(0, 120)}`);
  }

  const data = await res.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty response');

  return JSON.parse(content) as TranslationResult;
}

// ── API key helpers (stored in OS Keychain via Tauri command) ─────────────

export async function getApiKey(): Promise<string> {
  if (!isTauri()) return '';
  return invoke<string>('get_api_key', { provider: 'deepseek' });
}

export async function saveApiKey(key: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_api_key', { provider: 'deepseek', key });
}

// ── Legacy SQLite key helpers (used only during one-time migration) ────────

export async function getLegacyApiKey(): Promise<string> {
  if (!isTauri()) return '';
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM settings WHERE key = 'deepseek_api_key' LIMIT 1"
  );
  return rows[0]?.value ?? '';
}

export async function clearLegacyApiKey(): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute("DELETE FROM settings WHERE key = 'deepseek_api_key'");
}

// ── DB CRUD ────────────────────────────────────────────────────────────────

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

function toTranslation(row: TranslationRow): Translation {
  return {
    id: row.id,
    bookId: row.book_id,
    sourceText: row.source_text,
    targetText: row.target_text,
    contextSentence: row.context_sentence ?? undefined,
    cfiPosition: row.cfi_position ?? undefined,
    highlightType: row.highlight_type as 'word' | 'sentence',
    provider: row.provider,
    createdAt: new Date(row.created_at),
    isFlashcard: row.is_flashcard === 1,
  };
}

export async function saveTranslation(params: {
  bookId: string;
  sourceText: string;
  targetText: string;
  contextSentence?: string;
  cfiPosition?: string;
  highlightType: 'word' | 'sentence';
  isFlashcard: boolean;
}): Promise<Translation> {
  const id = crypto.randomUUID();
  const now = Date.now();

  if (isTauri()) {
    const db = await getDb();
    await db.execute(
      `INSERT INTO translations
         (id, book_id, source_text, target_text, context_sentence,
          cfi_position, highlight_type, provider, created_at, is_flashcard)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'deepseek', ?, ?)`,
      [
        id, params.bookId, params.sourceText, params.targetText,
        params.contextSentence ?? null, params.cfiPosition ?? null,
        params.highlightType, now, params.isFlashcard ? 1 : 0,
      ],
    );
  }

  return {
    id,
    bookId: params.bookId,
    sourceText: params.sourceText,
    targetText: params.targetText,
    contextSentence: params.contextSentence,
    cfiPosition: params.cfiPosition,
    highlightType: params.highlightType,
    provider: 'deepseek',
    createdAt: new Date(now),
    isFlashcard: params.isFlashcard,
  };
}

export async function getBookTranslations(bookId: string): Promise<Translation[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<TranslationRow[]>(
    'SELECT * FROM translations WHERE book_id = ? ORDER BY created_at DESC',
    [bookId],
  );
  return rows.map(toTranslation);
}

export async function getAllTranslations(): Promise<Translation[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<TranslationRow[]>(
    'SELECT * FROM translations ORDER BY created_at DESC'
  );
  return rows.map(toTranslation);
}

export async function deleteTranslation(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute('DELETE FROM translations WHERE id = ?', [id]);
}
