import { getDb } from './db';
import { isTauri } from './env';
import { getApiKey } from './translationService';
import { appFetch } from './httpClient';

export function stripHtml(html: string): string {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.textContent ?? '';
}

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
// BEV-189 验收反馈：deepseek-chat 对「语义相近」判断过松（AI 新闻被归入脑科学），升级为 v4-pro
const DEEPSEEK_MODEL = 'deepseek-v4-pro';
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

    // BEV-189 验收日志：每本书一段完整的分析结果块，包含书名/种子/判定/归宿
    const titleRows = await db.select<Array<{ title: string }>>(
      'SELECT title FROM books WHERE id = ?',
      [bookId],
    );
    const bookTitle = titleRows[0]?.title ?? bookId;
    const decision = parsed.topic === null
      ? '无法识别 → 归入未归类'
      : parsed.isNew
        ? `新建主题「${parsed.topic}」`
        : `复用已有主题「${parsed.topic}」`;
    console.log(
      [
        '┌──────── [lightweightAi] AI 主题分析结果（BEV-189 验收）────────',
        `│ 书名    : ${bookTitle}`,
        `│ 种子预览: ${seedText.slice(0, 120).replace(/\n/g, ' ⏎ ')}${seedText.length > 120 ? '…' : ''}（共 ${seedText.length} 字）`,
        `│ 现有主题: ${topicNames.join('、') || '（空）'}`,
        `│ 独立识别: ${parsed.coreTopic ?? '（未输出）'}`,
        `│ AI 判定 : ${decision}`,
        `│ 摘要    : ${parsed.summary}`,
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
    console.log(`[lightweightAi] 主题写入完成，topic_id=${topicId}${pinned ? '（已钉住，保留手动归类）' : ''}`);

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
    console.log('[lightweightAi] ✓ 写库完成，book:', bookId);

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
    console.error('[lightweightAi] ✗ Pipeline 异常 book:', bookId, err);
  }
}

// ── Prompt ────────────────────────────────────────────────────────────────────

// BEV-189：四条硬规则——先识别后比对、语义近必复用原始名、无关才新建、无法识别返回 null
function buildPrompt(existingTopics: string[], seedText: string): { system: string; user: string } {
  const topicLine = existingTopics.length > 0
    ? `现有主题列表：${JSON.stringify(existingTopics)}`
    : '现有主题列表：（空）';

  return {
    system: '你是一个内容分类助手。根据书籍的元数据和正文片段，将书籍归入最合适的主题。只返回 JSON，不要包含其他内容或代码块标记。',
    user: [
      topicLine,
      '',
      '分类分两步，按顺序执行：',
      '',
      '第一步 — 独立识别（coreTopic 字段）：完全忽略现有主题列表，只根据内容本身，提炼这本书/这篇文章最核心的领域主题，写入 coreTopic。摘要（summary）也必须只基于内容本身撰写，禁止向任何现有主题的方向靠拢或改写。',
      '',
      '第二步 — 决定归属（topic 字段）：拿第一步的 coreTopic 与现有列表逐一比对：',
      '· coreTopic 与某主题是同一领域（图书馆员会把它们放在同一个书架）→ 复用该主题的原始名称，一字不差，isNew = false。例：coreTopic「个人成长」，列表有「自我提升」→ 复用「自我提升」。',
      '· coreTopic 与所有主题都不属于同一领域 → topic 填 coreTopic（或更合适的简洁名称），isNew = true。',
      '',
      '严禁强行搭桥：如果需要绕一层联想才能扯上关系，就是不同领域，必须新建。',
      '反例1：AI 模型发布的科技新闻 vs「脑科学」——都涉及"智能"，但领域不同 → 新建「人工智能」。',
      '反例2：AI 模型发布的科技新闻 vs「压力管理」——"新技术让人焦虑"是强行搭桥 → 新建「人工智能」。',
      '现有主题列表很短时尤其注意：列表里没有合适的主题是常态，新建是正确行为，不是失败。',
      '',
      '无法识别时诚实回答：内容极少、无意义字符、纯图片等无法判断时，不要猜测，topic 输出 null，summary 说明原因。',
      '',
      `待分类书籍：\n${seedText}`,
      '',
      '严格按 JSON 输出：',
      '{"coreTopic": "你独立识别的主题", "topic": "最终主题名", "summary": "1-2句中文摘要", "isNew": true|false}',
      '（无法识别时：{"coreTopic": null, "topic": null, "summary": "说明原因", "isNew": false}）',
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
        model: DEEPSEEK_MODEL,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        max_tokens: MAX_TOKENS,
        temperature: 0.3,
        // V4 系列默认开启思考模式，思考过程会吃掉 max_tokens 导致正文为空（JSON 解析失败）。
        // 主题分类是轻量任务，显式关闭思考——输出快且 token 全留给 JSON。
        thinking: { type: 'disabled' },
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
