/**
 * aiChatService.ts — BEV-112 书籍问答 Agent
 *
 * 单轮 Tool Calling 流程：
 *   用户消息 → DeepSeek 第一次调用（非流式，携带 search_book_content tool）
 *     → 若 tool_calls：执行 RAG → DeepSeek 第二次调用（流式）
 *     → 若 stop：直接流式输出
 */

import { aiFetch, readChunkIdleGuarded } from './aiHttp';
import { getDb } from './db';
import { getApiKey } from './translationService';
import { searchSimilarChunks } from './semanticSearchService';
import type { SemanticSearchHit } from './semanticSearchService';
import { isTauri } from './env';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const MODEL = 'deepseek-v4-flash'; // 对话 Agent 用 flash；提取到画布才用 v4-pro
const HISTORY_ROUNDS = 10; // 每次携带最近 N 轮（user+assistant 各算1条）

// ── 对外类型 ────────────────────────────────────────────────────────────────

/**
 * BEV-155 原文引用（方案 2：片段级归因）。
 * 一条 AI 回复里的一处引用：模型给出它依据的逐字原文片段 quote，前端在该段落的
 * 句子序列里定位到对应句子，highlightCfis 即需高亮的句子 CFI（可跨多句）。
 */
export interface Citation {
  /** 展示序号（按出现顺序 1..K）；同段不同片段 = 不同序号 */
  no: number;
  /** 来源段落编号（[段落 N] 的 N），用于把行内角标映射回本条引用 */
  chunkIndex: number;
  /** 模型标注里的逐字原文片段（空=未给片段，按整段兜底） */
  quote: string;
  /** 底部列表展示文本（quote 优先，缺省回退段落前缀） */
  text: string;
  /** 跳转目标 CFI（首个高亮句的范围 / 段落起点兜底）；为空则不可跳 */
  jumpCfi: string;
  /** 需高亮的句子 CFI 列表（精确匹配的句子；定位失败时为整段各句） */
  highlightCfis: string[];
}

/** RAG 候选段落：供引用定位（quote → 句级 CFI）使用，仅在内存中流转，不入库 */
export interface CitationCandidate {
  index: number;     // 与 formatToolResult 的「段落 N」对齐
  chunkId: string;   // paragraph_chunks.id，用于按 chunk 取句子
  text: string;      // 段落全文（兜底展示）
  cfiStart: string;  // 段落起点（无句子数据时的兜底跳转/高亮）
  cfiEnd: string;    // 段落终点
}

/** 从回答正文里抽出的引用标记（含逐字片段），按出现顺序去重后用于定位 */
export interface CitationMarker {
  chunkIndex: number;
  quote: string;     // 可能为空（模型未给片段 → 兜底整段）
}

export interface AIChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  /** BEV-155：仅 assistant 消息可能有；基于原文的回答携带引用来源 */
  citations?: Citation[];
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
  /**
   * BEV-155：RAG 检索完成后回调，交出本轮可被引用的候选段落。
   * 仅 tool 路径触发；纯通用问答不触发 → 不出现引用 UI。
   */
  onSources?: (sources: CitationCandidate[]) => void;
  /**
   * BEV-285 阶段4：模型调用 summarize_to_canvas 时触发，由 ChatPanel/useCanvasExtract.runSummarize 执行真正的多卡提炼并落画布。
   * 返回 {count, titles} 供模型给出自然确认；返回 null / count=0 表示无可总结内容。
   */
  onSummarize?: (args: { scope: 'since_last' | 'all' }) => Promise<{ count: number; titles: string[] } | null>;
}

// ── Prompt 构建 ─────────────────────────────────────────────────────────────

export function buildSystemPrompt(ctx: BookContext): string {
  return `你是《${ctx.title}》的专属阅读助手。

## 当前阅读状态
- 书名：${ctx.title}
- 作者：${ctx.author || '未知'}
- 当前章节：${ctx.currentChapter || '未知'}

## 行为准则（grounding 优先级，严格遵守）
1. 涉及书中具体内容（概念解释、情节、论点、人物等）时，必须先调用 search_book_content 检索原文，再【基于原文】回答，并按要求标注 [段落 N] 出处。
2. 书中检索不到、但属于通用常识或背景知识时，可用你自己的知识回答，但必须【明确标注】这不是书里的内容（例如句末注明「（这是我的理解，书中未直接提及）」）。
3. 既不在书中、你也无把握时，【直接说不知道】，不要编造或臆测。
4. 当用户要求「总结 / 提炼 / 整理」已讨论的内容并呈现到画布时，调用 summarize_to_canvas。
5. 回答用中文，语言清晰简洁。`;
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
    {
      type: 'function',
      function: {
        name: 'summarize_to_canvas',
        description: '当用户要求「总结 / 提炼 / 整理」已经讨论过的内容、并把结论呈现到画布（知识画布）时调用。它会把讨论按话题整理成结论卡放到画布。仅在用户明确表达这类意图时调用；普通问答不要调用。',
        parameters: {
          type: 'object',
          properties: {
            scope: {
              type: 'string',
              enum: ['since_last', 'all'],
              description: '总结范围：默认 since_last（只总结自上次总结以来的新讨论）。仅当用户明确表达「全部 / 所有 / 整段对话 / 重新总结所有内容」等意图时用 all——用户的显式要求优先于默认。',
            },
          },
          required: [],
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

/**
 * BEV-155：检索路径下追加到 system prompt 的引用标注规则（方案 2：片段级）。
 * 让模型在引用某段时给出它依据的逐字原文片段，前端据此定位到具体句子并高亮。
 */
export const CITATION_PROMPT_SUFFIX = `

## 原文引用标注（重要）
- 当你某句回答基于上面检索到的某个段落时，请在该句末尾、标点之后标注来源，格式为：[段落 N："逐字原文片段"]。
- 其中"逐字原文片段"必须从该段落里**原样复制**一小段你所依据的文字（一句话或关键短语即可），不得改写、翻译或加省略号，需保留原文的大小写和标点。
- 同一段落的不同内容，请分别引用各自对应的原文片段（标注不同的片段），不要都笼统指向整段。
- 一句话可引用多处，连续标注即可，如 [段落 1："..."][段落 3："..."]。
- 正文请用你自己的话转述，只有方括号内的片段是逐字原文。
- 只在确实引用了原文时标注；通用常识或书中无依据的内容不要标注。`;

/** BEV-155：引用标记正则。匹配 [段落 N] 或 [段落 N："片段"]（中英文引号/冒号均可）。 */
export function citationMarkerRegExp(): RegExp {
  return /\[段落\s*(\d+)(?:\s*[:：]\s*["“]([^"”\n]*)["”])?\s*\]/g;
}

/** BEV-155：(段落编号, 片段) 的归一化键，用于把行内角标映射回具体引用。 */
export function citationKey(chunkIndex: number, quote: string): string {
  return `${chunkIndex} ${quote.trim().replace(/\s+/g, ' ').toLowerCase()}`;
}

/**
 * BEV-155：从回答正文里抽取引用标记（含逐字片段），按出现顺序、以 (段落,片段) 去重。
 * 编号是否有效（越界/幻觉）留到 resolveCitations 据候选过滤。
 */
export function parseCitationMarkers(content: string): CitationMarker[] {
  if (!content) return [];
  const seen = new Set<string>();
  const result: CitationMarker[] = [];
  const re = citationMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const chunkIndex = parseInt(m[1], 10);
    const quote = (m[2] ?? '').trim();
    const key = citationKey(chunkIndex, quote);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ chunkIndex, quote });
  }
  return result;
}

// ── SQLite 持久化 ───────────────────────────────────────────────────────────

/** BEV-155：宽松解析 citations 列（损坏/旧行 NULL → undefined，不影响历史加载） */
function parseCitationsColumn(raw: string | null): Citation[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as Citation[]) : undefined;
  } catch {
    return undefined;
  }
}

export async function loadHistory(bookId: string, limit = HISTORY_ROUNDS * 2): Promise<AIChatMessage[]> {
  if (!isTauri()) return [];
  try {
    const db = await getDb();
    const rows = await db.select<{ id: string; role: string; content: string; citations: string | null; created_at: number }[]>(
      `SELECT id, role, content, citations, created_at
         FROM ai_conversations
        WHERE book_id = ?
        ORDER BY created_at DESC
        LIMIT ?`,
      [bookId, limit],
    );
    return rows
      .reverse()
      .map(r => ({
        id: r.id,
        role: r.role as 'user' | 'assistant',
        content: r.content,
        citations: parseCitationsColumn(r.citations),
        createdAt: r.created_at,
      }));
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
  citations?: Citation[],
): Promise<void> {
  if (!isTauri()) return;
  try {
    const db = await getDb();
    const citationsJson = citations && citations.length > 0 ? JSON.stringify(citations) : null;
    await db.execute(
      'INSERT INTO ai_conversations (id, book_id, role, content, citations, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, bookId, role, content, citationsJson, Date.now()],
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
    // BEV-298 P1：空闲超时兜底——服务器不回 [DONE]/连接半死时不再永久等待
    const { done, value } = await readChunkIdleGuarded(reader);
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
    // BEV-298 P1：走 aiFetch（超时 + 429/5xx/网络错重试）；非流式响应头在生成完毕后
    // 才到达，超时须覆盖整段生成
    const firstRes = await aiFetch(DEEPSEEK_API_URL, {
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
    }, { timeoutMs: 90_000 });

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

      const toolCalls: { id: string; function: { name: string; arguments: string } }[] =
        choice.message.tool_calls ?? [];
      const primaryCall = toolCalls[0];
      const toolName = primaryCall?.function?.name;

      let toolResult: string;
      let withCitation = false;

      if (toolName === 'summarize_to_canvas') {
        // ── 总结到画布：交回 ChatPanel/useCanvasExtract.runSummarize 执行真正的多卡提炼（内部用 v4-pro），再让模型给自然确认 ──
        let scope: 'since_last' | 'all' = 'since_last';
        try {
          if (JSON.parse(primaryCall?.function?.arguments ?? '{}').scope === 'all') scope = 'all';
        } catch { /* 默认 since_last */ }
        const r = await cb.onSummarize?.({ scope });
        toolResult = r && r.count > 0
          ? `已把讨论整理成 ${r.count} 张结论卡放到画布${r.titles.length ? `（主题：${r.titles.join('、')}）` : ''}。请用一句话向用户确认这件事，并提示可在画布查看。`
          : '没有可总结的新讨论内容，请如实告知用户。';
      } else {
        // ── search_book_content（默认）：RAG 检索 ──
        let query = userMsg;
        try {
          query = JSON.parse(primaryCall?.function?.arguments ?? '{}').query ?? userMsg;
        } catch { /* 解析失败则直接用用户原文 */ }

        const hits = await searchSimilarChunks(ctx.bookId, query, 5);
        toolResult = formatToolResult(hits, ctx.title);
        withCitation = true;

        // BEV-155：交出可被引用的候选段落（index 与 formatToolResult 的「段落 N」对齐）
        if (hits.length > 0) {
          cb.onSources?.(hits.map((h, i) => ({
            index: i + 1,
            chunkId: h.chunk.id,
            text: h.chunk.text,
            cfiStart: h.chunk.cfiStart ?? '',
            cfiEnd: h.chunk.cfiEnd ?? '',
          })));
        }
      }

      // 为每个 tool call 构造对应的 tool response（防止模型返回多个时 400）
      const toolResponseMessages = toolCalls.map(tc => ({
        role: 'tool' as const,
        tool_call_id: tc.id,
        content: toolResult,
      }));

      // ── 第二次调用：携带 tool result，流式输出 ─────────────────────────────
      // BEV-298 P1：流式响应头先到（60s 足够），正文挂起由 readStream 的空闲超时兜底
      const secondRes = await aiFetch(DEEPSEEK_API_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          messages: [
            // BEV-155：仅检索路径注入引用标注规则，让回答带 [段落 N] 角标
            { role: 'system', content: buildSystemPrompt(ctx) + (withCitation ? CITATION_PROMPT_SUFFIX : '') },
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
