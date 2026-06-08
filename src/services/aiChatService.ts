/**
 * aiChatService.ts — BEV-112 书籍问答 Agent
 *
 * 单轮 Tool Calling 流程：
 *   用户消息 → DeepSeek 第一次调用（非流式，携带 search_book_content tool）
 *     → 若 tool_calls：执行 RAG → DeepSeek 第二次调用（流式）
 *     → 若 stop：直接流式输出
 */

import { appFetch } from './httpClient';
import { getDb } from './db';
import { getApiKey } from './translationService';
import { searchSimilarChunks } from './semanticSearchService';
import type { SemanticSearchHit } from './semanticSearchService';
import { isTauri } from './env';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const MODEL = 'deepseek-v4-pro';
const HISTORY_ROUNDS = 10; // 每次携带最近 N 轮（user+assistant 各算1条）

// ── 对外类型 ────────────────────────────────────────────────────────────────

export interface AIChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface BookContext {
  bookId: string;
  title: string;
  author: string;
  currentChapter: string;
}

export interface SendMessageCallbacks {
  onToolCall: () => void;
  onToken: (token: string) => void;
  onDone: (fullContent: string) => void;
  onError: (err: Error) => void;
}

// ── Prompt 构建 ─────────────────────────────────────────────────────────────

export function buildSystemPrompt(ctx: BookContext): string {
  return `你是《${ctx.title}》的专属阅读助手。

## 当前阅读状态
- 书名：${ctx.title}
- 作者：${ctx.author || '未知'}
- 当前章节：${ctx.currentChapter || '未知'}

## 行为准则
1. 涉及书中具体内容（概念解释、情节、论点、人物等）时，必须先调用 search_book_content 检索原文，再基于原文回答。
2. 通用性问题（不需要查书）可直接回答。
3. 回答用中文，语言清晰简洁。
4. 如实引用书中内容，不要编造书中没有的内容。
5. 若检索结果与问题关联度低，请如实告知用户。`;
}

export function defineTools(bookTitle: string): object[] {
  return [
    {
      type: 'function',
      function: {
        name: 'search_book_content',
        description: `在《${bookTitle}》原文中进行语义检索，返回最相关的书中段落。当需要引用书中内容、解释书中概念、回答与书籍内容相关的问题时调用。`,
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                '用于语义检索的查询短语。请将用户问题改写为适合语义匹配的关键词短语。例如：用户问"这个概念是什么意思" → query 传概念名称；用户问"作者怎么看待这件事" → query 传"作者观点 + 事件名"',
            },
          },
          required: ['query'],
        },
      },
    },
  ];
}

export function formatToolResult(hits: SemanticSearchHit[], bookTitle: string): string {
  if (hits.length === 0) {
    return `未在《${bookTitle}》中检索到相关段落，请根据你的知识尽力回答，并告知用户书中未找到直接依据。`;
  }
  const segments = hits
    .map((h, i) => `[段落 ${i + 1}]\n${h.chunk.text}`)
    .join('\n\n');
  return `以下是从《${bookTitle}》原文中检索到的相关段落，请基于这些内容回答用户问题。若段落中没有足够信息，请如实告知。\n\n${segments}`;
}

// ── SQLite 持久化 ───────────────────────────────────────────────────────────

export async function loadHistory(bookId: string, limit = HISTORY_ROUNDS * 2): Promise<AIChatMessage[]> {
  if (!isTauri()) return [];
  try {
    const db = await getDb();
    const rows = await db.select<{ id: string; role: string; content: string; created_at: number }[]>(
      `SELECT id, role, content, created_at
         FROM ai_conversations
        WHERE book_id = ?
        ORDER BY created_at DESC
        LIMIT ?`,
      [bookId, limit],
    );
    return rows
      .reverse()
      .map(r => ({ id: r.id, role: r.role as 'user' | 'assistant', content: r.content, createdAt: r.created_at }));
  } catch (e) {
    console.warn('[aiChat] 读取历史失败:', e);
    return [];
  }
}

export async function saveMessage(
  bookId: string,
  role: 'user' | 'assistant',
  content: string,
  id: string = crypto.randomUUID(),
): Promise<void> {
  if (!isTauri()) return;
  try {
    const db = await getDb();
    await db.execute(
      'INSERT INTO ai_conversations (id, book_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
      [id, bookId, role, content, Date.now()],
    );
  } catch (e) {
    console.warn('[aiChat] 写入消息失败:', e);
  }
}

/**
 * BEV-141：删除本次对话记录与记忆。
 * 「记忆」即 ai_conversations 里的对话历史（loadHistory 每轮回灌给模型），
 * 删表即同时清空显示与记忆。仅清对话，画布提炼内容（canvas_*）不受影响。
 * 失败时抛出，让调用方据此决定是否清空 UI。
 */
export async function clearConversation(bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute('DELETE FROM ai_conversations WHERE book_id = ?', [bookId]);
}

// ── 流式 SSE 解析 ───────────────────────────────────────────────────────────

async function readStream(
  res: Response,
  onToken: (t: string) => void,
): Promise<string> {
  if (!res.body) {
    // 降级：非流式响应（Tauri 环境不支持 ReadableStream 时）
    const data = await res.json();
    const content: string = data.choices?.[0]?.message?.content ?? '';
    onToken(content);
    return content;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') return full;
      try {
        const token: string = JSON.parse(data).choices?.[0]?.delta?.content ?? '';
        if (token) { full += token; onToken(token); }
      } catch {
        // 忽略格式异常行
      }
    }
  }
  return full;
}

// ── Agent 主循环 ────────────────────────────────────────────────────────────

export async function sendMessage(
  ctx: BookContext,
  history: AIChatMessage[],
  userMsg: string,
  cb: SendMessageCallbacks,
): Promise<void> {
  const apiKey = await getApiKey();
  if (!apiKey) {
    cb.onError(new Error('未配置 DeepSeek API Key，请在设置中填写。'));
    return;
  }

  // 构建携带历史的 messages 数组（最近 HISTORY_ROUNDS*2 条）
  const recentHistory = history.slice(-(HISTORY_ROUNDS * 2));
  const messages: object[] = [
    ...recentHistory.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: userMsg },
  ];

  try {
    // ── 第一次调用：非流式，携带 tool 定义，让 LLM 决定是否查书 ──────────────
    const firstRes = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'system', content: buildSystemPrompt(ctx) }, ...messages],
        tools: defineTools(ctx.title),
        tool_choice: 'auto',
        parallel_tool_calls: false,
        max_tokens: 2000,
        temperature: 0.7,
      }),
    });

    if (!firstRes.ok) {
      const errText = await firstRes.text().catch(() => '');
      throw new Error(`DeepSeek ${firstRes.status}: ${errText.slice(0, 120)}`);
    }

    const firstData = await firstRes.json();
    const choice = firstData.choices?.[0];
    const finishReason: string = choice?.finish_reason ?? 'stop';

    if (finishReason === 'tool_calls') {
      // ── Tool calling 路径 ──────────────────────────────────────────────────
      cb.onToolCall();

      // 取第一个 search 调用的 query（parallel_tool_calls:false 保证只有一个）
      const toolCalls: { id: string; function: { name: string; arguments: string } }[] =
        choice.message.tool_calls ?? [];
      const primaryCall = toolCalls[0];
      let query = userMsg;
      try {
        query = JSON.parse(primaryCall?.function?.arguments ?? '{}').query ?? userMsg;
      } catch { /* 解析失败则直接用用户原文 */ }

      const hits = await searchSimilarChunks(ctx.bookId, query, 5);
      const toolResult = formatToolResult(hits, ctx.title);

      // 为每个 tool call 构造对应的 tool response（防止模型返回多个时 400）
      const toolResponseMessages = toolCalls.map(tc => ({
        role: 'tool' as const,
        tool_call_id: tc.id,
        content: toolResult,
      }));

      // ── 第二次调用：携带 tool result，流式输出 ─────────────────────────────
      const secondRes = await appFetch(DEEPSEEK_API_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          messages: [
            { role: 'system', content: buildSystemPrompt(ctx) },
            ...messages,
            { role: 'assistant', content: null, tool_calls: choice.message.tool_calls },
            ...toolResponseMessages,
          ],
          max_tokens: 2000,
          temperature: 0.7,
          stream: true,
        }),
      });

      if (!secondRes.ok) {
        const errText = await secondRes.text().catch(() => '');
        throw new Error(`DeepSeek ${secondRes.status}: ${errText.slice(0, 120)}`);
      }

      const full = await readStream(secondRes, cb.onToken);
      cb.onDone(full);
    } else {
      // ── 直接回答路径：用第一次响应内容流式模拟 ────────────────────────────
      const content: string = choice?.message?.content ?? '';
      // 将完整内容分批 yield，模拟打字效果（每次约20字）
      const chunkSize = 20;
      for (let i = 0; i < content.length; i += chunkSize) {
        cb.onToken(content.slice(i, i + chunkSize));
        await new Promise(r => setTimeout(r, 16));
      }
      cb.onDone(content);
    }
  } catch (e) {
    cb.onError(e instanceof Error ? e : new Error(String(e)));
  }
}
