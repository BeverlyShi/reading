import { getDb } from './db';
import { isTauri } from './env';
import { getApiKey } from './translationService';
import { appFetch } from './httpClient';

function stripHtml(html: string): string {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.textContent ?? '';
}

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const TIMEOUT_MS = 30_000;
const MAX_TOKENS = 400;

export interface LightweightAiResult {
  aiSummary: string;
  tags: string[];
  topicId: string | null;
  /** 归类来源：被手动钉住（topic_source='user'）时 AI 不挪，回传 'user' + 原 topicId */
  topicSource: 'ai' | 'user';
}

type CompletionCallback = (bookId: string, result: LightweightAiResult) => void;

interface AiResponse {
  summary: string;
  tags: string[];
  topic: string;
  topic_is_new: boolean;
}

// ── Global serial queue ───────────────────────────────────────────────────────
// Ensures at most one AI call runs at a time, preventing duplicate topic creation
// during batch imports where concurrent requests would see stale topic lists.

let queue: Promise<void> = Promise.resolve();

export function enqueueLightweightAi(
  bookId: string,
  seedText: string,
  onComplete?: CompletionCallback,
): void {
  queue = queue
    .then(() => runLightweightAi(bookId, seedText, onComplete))
    .catch(() => {});
}

// ── Reanalysis (for "重新分析" button) ──────────────────────────────────────

export async function getSeedTextForBook(
  bookId: string,
  format: string,
): Promise<string> {
  if (!isTauri()) return '';
  const db = await getDb();

  if (format === 'article' || format === 'pdf') {
    const rows = await db.select<Array<{ raw_text: string }>>(
      'SELECT raw_text FROM content_raw WHERE book_id = ? LIMIT 1',
      [bookId],
    );
    const raw = rows[0]?.raw_text ?? '';
    // Article stores HTML — strip tags so AI receives clean text
    const text = raw.startsWith('<') ? stripHtml(raw) : raw;
    return format === 'pdf' ? text.slice(0, 1500) : text;
  }

  // EPUB: read first chapter's sentences
  const rows = await db.select<Array<{ text: string }>>(
    `SELECT text FROM sentences WHERE book_id = ? ORDER BY ordinal ASC LIMIT 80`,
    [bookId],
  );
  return rows.map(r => r.text).join(' ').slice(0, 2000);
}

// ── Core pipeline ─────────────────────────────────────────────────────────────

async function runLightweightAi(
  bookId: string,
  seedText: string,
  onComplete?: CompletionCallback,
): Promise<void> {
  if (!isTauri() || !seedText.trim()) return;

  const apiKey = await getApiKey().catch(() => '');
  if (!apiKey) {
    console.warn('[lightweightAi] 跳过：未配置 API Key（book:', bookId, ')');
    return;
  }

  console.log(`[lightweightAi] ▶ 开始分析 book=${bookId}，种子文本 ${seedText.length} 字`);

  try {
    const db = await getDb();

    const statusRows = await db.select<Array<{ lightweight_ai_done: number }>>(
      'SELECT lightweight_ai_done FROM mm_book_status WHERE book_id = ?',
      [bookId],
    );
    if (statusRows[0]?.lightweight_ai_done === 1) {
      console.log('[lightweightAi] 已分析过，跳过（幂等）book:', bookId);
      return;
    }

    const topicRows = await db.select<Array<{ name: string }>>(
      'SELECT name FROM topics ORDER BY name',
    );
    const topicNames = topicRows.map(r => r.name);
    console.log(`[lightweightAi] 现有主题（${topicNames.length} 个）:`, topicNames.join('、') || '（空）');

    console.log('[lightweightAi] → 调用 DeepSeek API…');
    const t0 = Date.now();
    const raw = await callDeepSeek(buildPrompt(topicNames, seedText), apiKey);
    console.log(`[lightweightAi] ✓ API 调用成功（耗时 ${Date.now() - t0}ms）`);

    const parsed = parseAiResponse(raw);
    if (!parsed) {
      console.error('[lightweightAi] ✗ JSON 解析失败，原始响应:', raw.slice(0, 300));
      return;
    }

    console.log('[lightweightAi] AI 分析结果：');
    console.log('  摘要  :', parsed.summary);
    console.log('  标签  :', parsed.tags.join('、'));
    console.log('  主题  :', parsed.topic, parsed.topic_is_new ? '（新建）' : '（已有）');

    // AC4 硬约束（BEV-159）：topic_source='user' 且已有主题的书被手动钉住（📌），
    // AI 不得挪动——只更新摘要/标签。AI 只归类未归类书（topic_source='ai' 或 topic_id 为空）。
    const pinRows = await db.select<Array<{ topic_id: string | null; topic_source: string | null }>>(
      'SELECT topic_id, topic_source FROM books WHERE id = ?',
      [bookId],
    );
    const pinned = pinRows[0]?.topic_source === 'user' && pinRows[0]?.topic_id != null;

    const topicId = pinned
      ? pinRows[0].topic_id
      : await upsertTopic(db, parsed.topic, topicNames);
    console.log(`[lightweightAi] 主题写入完成，topic_id=${topicId}${pinned ? '（已钉住，保留手动归类）' : ''}`);

    const now = Date.now();
    if (pinned) {
      await db.execute(
        'UPDATE books SET ai_summary = ?, tags = ? WHERE id = ?',
        [parsed.summary, JSON.stringify(parsed.tags), bookId],
      );
    } else {
      await db.execute(
        "UPDATE books SET ai_summary = ?, tags = ?, topic_id = ?, topic_source = 'ai' WHERE id = ?",
        [parsed.summary, JSON.stringify(parsed.tags), topicId, bookId],
      );
    }
    await db.execute(
      `INSERT INTO mm_book_status (book_id, created_at, updated_at, lightweight_ai_done)
       VALUES (?, ?, ?, 1)
       ON CONFLICT(book_id) DO UPDATE SET lightweight_ai_done = 1, updated_at = excluded.updated_at`,
      [bookId, now, now],
    );
    console.log('[lightweightAi] ✓ 写库完成，book:', bookId);

    onComplete?.(bookId, {
      aiSummary: parsed.summary,
      tags: parsed.tags,
      topicId,
      topicSource: pinned ? 'user' : 'ai',
    });
  } catch (err) {
    console.error('[lightweightAi] ✗ Pipeline 异常 book:', bookId, err);
  }
}

// ── Prompt ────────────────────────────────────────────────────────────────────

function buildPrompt(existingTopics: string[], seedText: string): { system: string; user: string } {
  const topicLine = existingTopics.length > 0
    ? `现有主题列表：${existingTopics.join('、')}`
    : '现有主题列表：（空）';

  return {
    system: '你是一个内容分析助手。根据提供的文本返回结构化 JSON，只返回 JSON，不要包含其他内容或代码块标记。',
    user: [
      topicLine,
      '',
      `文本：\n${seedText}`,
      '',
      '返回格式：',
      '{',
      '  "summary": "2-3 句话概括内容核心价值",',
      '  "tags": ["标签1", "标签2", "标签3"],',
      '  "topic": "从现有列表中选最匹配的主题名，或新主题名（若无匹配）",',
      '  "topic_is_new": true 或 false',
      '}',
    ].join('\n'),
  };
}

// ── AI call ───────────────────────────────────────────────────────────────────

async function callDeepSeek(
  prompt: { system: string; user: string },
  apiKey: string,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        max_tokens: MAX_TOKENS,
        temperature: 0.3,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`DeepSeek ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content ?? '';
  } finally {
    clearTimeout(timer);
  }
}

// ── JSON parsing ──────────────────────────────────────────────────────────────

function parseAiResponse(raw: string): AiResponse | null {
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
    const obj = JSON.parse(cleaned);
    if (typeof obj.summary !== 'string') return null;
    if (!Array.isArray(obj.tags)) return null;
    if (typeof obj.topic !== 'string' || !obj.topic.trim()) return null;
    return {
      summary: obj.summary,
      tags: (obj.tags as unknown[]).filter((t): t is string => typeof t === 'string'),
      topic: obj.topic.trim(),
      topic_is_new: Boolean(obj.topic_is_new),
    };
  } catch {
    return null;
  }
}

// ── Topic upsert ──────────────────────────────────────────────────────────────

async function upsertTopic(
  db: Awaited<ReturnType<typeof getDb>>,
  topicName: string,
  existingNames: string[],
): Promise<string | null> {
  const normalized = topicName.trim();
  if (!normalized) return null;

  // Case-insensitive match against existing topics
  // AC4 硬约束（BEV-159）：命中已有主题时只复用 id，绝不改名——source='user' 的主题更不可动
  const matched = existingNames.find(n => n.toLowerCase() === normalized.toLowerCase());
  if (matched) {
    const rows = await db.select<Array<{ id: string }>>(
      'SELECT id FROM topics WHERE name = ? LIMIT 1',
      [matched],
    );
    return rows[0]?.id ?? null;
  }

  // Create new topic — AI 长出的新主题标 source='ai'（用户改名/新建才置 'user'）
  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await db.execute(
      "INSERT INTO topics (id, name, source, created_at, updated_at) VALUES (?, ?, 'ai', ?, ?)",
      [id, normalized, now, now],
    );
    return id;
  } catch {
    // UNIQUE constraint hit by concurrent insert — fall back to existing
    const rows = await db.select<Array<{ id: string }>>(
      'SELECT id FROM topics WHERE name = ? COLLATE NOCASE LIMIT 1',
      [normalized],
    );
    return rows[0]?.id ?? null;
  }
}

// ── Test-only exports ─────────────────────────────────────────────────────────
// These are exported solely for unit testing and should not be used in production code.

export { parseAiResponse as _parseAiResponse, buildPrompt as _buildPrompt };

export function _resetQueue(): void {
  queue = Promise.resolve();
}
