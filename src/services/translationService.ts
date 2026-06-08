import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import { getDb } from './db';
import { appFetch } from './httpClient';
import type { Translation, TranslationResult } from '@/types/translation';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

// 译文 token 额度按所选文本长度动态计算：选得越长，给 AI 越大的回答空间，
// 避免长段译文被固定上限（曾写死为 200）截断成残缺 JSON 而解析报错。
const MAX_TOKENS_FLOOR = 256;    // 短词短句的下限，够装译文 + 词性 + 释义
const MAX_TOKENS_CEIL  = 4096;   // deepseek-chat 安全上限，防止极端长选区请求过大
function calcMaxTokens(text: string): number {
  // 中文译文 token 数与原文长度大致成正比，乘以余量系数并预留 JSON 包裹开销
  const estimated = Math.ceil(text.length * 1.2) + 120;
  return Math.min(Math.max(estimated, MAX_TOKENS_FLOOR), MAX_TOKENS_CEIL);
}

// 兜底：当译文仍被截断、返回的是残缺 JSON 时，尽量从中抢救出已翻好的前半部分，
// 而不是直接抛错让用户看到一条冷冰冰的报错。
function salvagePartialTranslation(raw: string): TranslationResult | null {
  // 截断的内容通常形如 {"translation":"已翻译的部分……（缺失结尾引号与括号）
  const m = raw.match(/"translation"\s*:\s*"((?:[^"\\]|\\.)*)/);
  if (!m) return null;
  let text = m[1];
  // 尝试反转义抓到的片段；末尾若有残缺转义符则退回原始片段
  try { text = JSON.parse(`"${text}"`); } catch { /* keep raw fragment */ }
  if (!text.trim()) return null;
  return { translation: text, truncated: true };
}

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
      max_tokens: calcMaxTokens(selectedText),
      temperature: 0.3,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`DeepSeek ${res.status}: ${text.slice(0, 120)}`);
  }

  const data = await res.json();
  const choice = data.choices?.[0];
  const content = choice?.message?.content;
  if (!content) throw new Error('Empty response');

  // finish_reason === 'length' 表示译文触达 token 上限被截断
  const truncated = choice?.finish_reason === 'length';

  let result: TranslationResult;
  try {
    result = JSON.parse(content) as TranslationResult;
  } catch {
    // 完整 JSON 解析失败 → 多半是被截断的残缺 JSON，尝试抢救前半部分
    const salvaged = salvagePartialTranslation(content);
    if (!salvaged) throw new Error('翻译解析失败，请重试');
    return salvaged;
  }

  if (truncated) result.truncated = true;
  return result;
}

// ── API key helpers ────────────────────────────────────────────────────────
// 双重存储策略：
//   主：macOS Keychain（安全，但 dev 模式下偶发权限问题）
//   备：SQLite settings 表（始终可靠）
// 读取优先 Keychain，失败时自动降级到 SQLite。

const SETTINGS_KEY_DEEPSEEK = 'deepseek_api_key';

export async function getApiKey(): Promise<string> {
  if (!isTauri()) return '';

  // 1. 优先从 Keychain 读取
  try {
    const key = await invoke<string>('get_api_key', { provider: 'deepseek' });
    if (key) return key;
  } catch (e) {
    console.warn('[apiKey] Keychain 读取失败，降级到 SQLite:', e);
  }

  // 2. Keychain 为空或失败，从 SQLite settings 读取
  try {
    const db = await getDb();
    const rows = await db.select<{ value: string }[]>(
      'SELECT value FROM settings WHERE key = ?',
      [SETTINGS_KEY_DEEPSEEK],
    );
    return rows[0]?.value ?? '';
  } catch {
    return '';
  }
}

export async function saveApiKey(key: string): Promise<void> {
  if (!isTauri()) return;

  // 1. 写入 Keychain（尽力而为）
  try {
    await invoke('set_api_key', { provider: 'deepseek', key });
  } catch (e) {
    console.warn('[apiKey] Keychain 写入失败:', e);
  }

  // 2. 始终同步写入 SQLite（确保持久化）
  try {
    const db = await getDb();
    if (key) {
      await db.execute(
        'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
        [SETTINGS_KEY_DEEPSEEK, key],
      );
    } else {
      await db.execute('DELETE FROM settings WHERE key = ?', [SETTINGS_KEY_DEEPSEEK]);
    }
  } catch (e) {
    console.error('[apiKey] SQLite 写入失败:', e);
  }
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
    createdAt: row.created_at,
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
    createdAt: now,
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
