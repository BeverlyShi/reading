import { getDb } from './db';
import { isTauri } from './env';
import { getApiKey } from './translationService';
import { chatComplete } from './llm/llmClient';
import { buildPrompt } from './prompts/category';
import { currentUiLanguage } from '@/i18n';

export function stripHtml(html: string): string {
  // 用 DOMParser 代替 innerHTML：避免 img src 等发起网络请求的副作用
  return new DOMParser().parseFromString(html, 'text/html').body?.textContent ?? '';
}

// 模型选型见 llm/models.ts 任务 category（BEV-189：语义判断过松，flash 升 pro）
const TIMEOUT_MS = 30_000;
const MAX_TOKENS = 400;

export interface LightweightAiResult {
  aiSummary: string;
  tags: string[];
  topicId: string | null;
  /** 归类来源：被手动钉住（topic_source='user'）时 AI 不挪，回传 'user' + 原 topicId */
  topicSource: 'ai' | 'user';
  /** BEV-189 揭晓动效：AI 给出的主题名（null = 无法识别/钉住保留原归类） */
  topicName: string | null;
  /** BEV-189 揭晓动效：本次是否新建了主题（紫色 chip + 分组生长扫光） */
  topicIsNew: boolean;
}

type CompletionCallback = (bookId: string, result: LightweightAiResult) => void;

interface AiResponse {
  summary: string;
  /** AI 独立识别出的核心主题（强制输出字段，决策留痕，验收日志可审计） */
  coreTopic?: string;
  /** null = AI 无法识别主题，书籍归入未归类（BEV-189 规则4） */
  topic: string | null;
  isNew: boolean;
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
  // 照片集没有正文
  if (format === 'photos' || format === 'image' || format === 'file') return '';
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

  if (format === 'transcript') {
    // BEV-216：转写文本（优先清洗后的 clean_text）喂分类器，让视频/音频也能自动归主题
    const rows = await db.select<Array<{ t: string }>>(
      'SELECT COALESCE(clean_text, text) AS t FROM transcript_segments WHERE book_id = ? ORDER BY idx ASC LIMIT 200',
      [bookId],
    );
    return rows.map(r => r.t).join(' ').slice(0, 2000);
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
    console.warn('[lightweightAi] Skipped: no API key (book:', bookId, ')');
    return;
  }

  console.log(`[lightweightAi] ▶ Analyzing book=${bookId}, seed text ${seedText.length} chars`);

  try {
    const db = await getDb();

    const statusRows = await db.select<Array<{ lightweight_ai_done: number }>>(
      'SELECT lightweight_ai_done FROM mm_book_status WHERE book_id = ?',
      [bookId],
    );
    if (statusRows[0]?.lightweight_ai_done === 1) {
      console.log('[lightweightAi] Already analyzed; skipping (idempotent) book:', bookId);
      return;
    }

    const topicRows = await db.select<Array<{ name: string }>>(
      'SELECT name FROM topics ORDER BY name',
    );
    const topicNames = topicRows.map(r => r.name);
    console.log(`[lightweightAi] Existing topics (${topicNames.length}):`, topicNames.join(', ') || '(none)');

    console.log('[lightweightAi] → Calling DeepSeek API…');
    const t0 = Date.now();
    const raw = await callDeepSeek(buildPrompt(topicNames, seedText, currentUiLanguage()), apiKey);
    console.log(`[lightweightAi] ✓ API call succeeded (${Date.now() - t0}ms)`);

    const parsed = parseAiResponse(raw);
    if (!parsed) {
      console.error('[lightweightAi] ✗ JSON parse failed, raw response:', raw.slice(0, 300));
      return;
    }

    // BEV-189 验收日志：每本书一段完整的分析结果块，包含书名/种子/判定/归宿
    const titleRows = await db.select<Array<{ title: string }>>(
      'SELECT title FROM books WHERE id = ?',
      [bookId],
    );
    const bookTitle = titleRows[0]?.title ?? bookId;
    const decision = parsed.topic === null
      ? 'Unrecognized → left unsorted'
      : parsed.isNew
        ? `New topic "${parsed.topic}"`
        : `Reused existing topic "${parsed.topic}"`;
    console.log(
      [
        '┌──────── [lightweightAi] AI topic analysis (BEV-189 acceptance) ────────',
        `│ Title     : ${bookTitle}`,
        `│ Seed      : ${seedText.slice(0, 120).replace(/\n/g, ' ⏎ ')}${seedText.length > 120 ? '…' : ''} (${seedText.length} chars)`,
        `│ Existing  : ${topicNames.join(', ') || '(none)'}`,
        `│ Core topic: ${parsed.coreTopic ?? '(not returned)'}`,
        `│ Decision  : ${decision}`,
        `│ Summary   : ${parsed.summary}`,
        '└─────────────────────────────────────────────────────────',
      ].join('\n'),
    );

    // AC4 硬约束（BEV-159）：topic_source='user' 且已有主题的书被手动钉住（📌），
    // AI 不得挪动——只更新摘要。AI 只归类未归类书（topic_source='ai' 或 topic_id 为空）。
    const pinRows = await db.select<Array<{ topic_id: string | null; topic_source: string | null }>>(
      'SELECT topic_id, topic_source FROM books WHERE id = ?',
      [bookId],
    );
    const pinned = pinRows[0]?.topic_source === 'user' && pinRows[0]?.topic_id != null;

    // BEV-189 规则4：topic 为 null 表示 AI 无法识别——不建主题，书留在未归类
    const topicId = pinned
      ? pinRows[0].topic_id
      : parsed.topic !== null
        ? await upsertTopic(db, parsed.topic, topicNames)
        : null;
    console.log(`[lightweightAi] Topic written, topic_id=${topicId}${pinned ? ' (pinned; manual topic kept)' : ''}`);

    const now = Date.now();
    if (pinned) {
      await db.execute(
        'UPDATE books SET ai_summary = ? WHERE id = ?',
        [parsed.summary, bookId],
      );
    } else {
      await db.execute(
        "UPDATE books SET ai_summary = ?, topic_id = ?, topic_source = 'ai' WHERE id = ?",
        [parsed.summary, topicId, bookId],
      );
    }
    await db.execute(
      `INSERT INTO mm_book_status (book_id, created_at, updated_at, lightweight_ai_done)
       VALUES (?, ?, ?, 1)
       ON CONFLICT(book_id) DO UPDATE SET lightweight_ai_done = 1, updated_at = excluded.updated_at`,
      [bookId, now, now],
    );
    console.log('[lightweightAi] ✓ Saved to database, book:', bookId);

    // BEV-189 揭晓动效数据：主题名 + 是否新建（与 upsertTopic 的判断口径一致——名称大小写不敏感未命中即新建）
    const topicIsNew = !pinned && parsed.topic !== null
      && !topicNames.some(n => n.toLowerCase() === parsed.topic!.toLowerCase());

    onComplete?.(bookId, {
      aiSummary: parsed.summary,
      tags: [],
      topicId,
      topicSource: pinned ? 'user' : 'ai',
      topicName: pinned ? null : parsed.topic,
      topicIsNew,
    });
  } catch (err) {
    console.error('[lightweightAi] ✗ Pipeline error, book:', bookId, err);
  }
}

// ── Prompt 已集中到 prompts/category.ts（buildPrompt，BEV-189 四条硬规则）───────

// ── AI call ───────────────────────────────────────────────────────────────────

async function callDeepSeek(
  prompt: { system: string; user: string },
  apiKey: string,
): Promise<string> {
  // V4 系列默认开启思考模式，思考过程会吃掉 max_tokens 导致正文为空（JSON 解析失败）。
  // 主题分类是轻量任务，显式关闭思考——输出快且 token 全留给 JSON。
  const { content } = await chatComplete('category', [
    { role: 'system', content: prompt.system },
    { role: 'user', content: prompt.user },
  ], { maxTokens: MAX_TOKENS, temperature: 0.3, thinking: false, timeoutMs: TIMEOUT_MS, apiKey });
  return content;
}

// ── JSON parsing ──────────────────────────────────────────────────────────────

function parseAiResponse(raw: string): AiResponse | null {
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
    const obj = JSON.parse(cleaned);
    if (typeof obj.summary !== 'string') return null;
    // BEV-189 规则4：topic === null 是合法兜底（无法识别 → 未归类），不视为解析失败
    if (obj.topic !== null && (typeof obj.topic !== 'string' || !obj.topic.trim())) return null;
    return {
      summary: obj.summary,
      coreTopic: typeof obj.coreTopic === 'string' ? obj.coreTopic.trim() : undefined,
      topic: obj.topic === null ? null : obj.topic.trim(),
      isNew: Boolean(obj.isNew),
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
