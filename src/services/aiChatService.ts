/**
 * aiChatService.ts — BEV-112 书籍问答 Agent
 *
 * 单轮 Tool Calling 流程：
 *   用户消息 → DeepSeek 第一次调用（非流式，携带 search_book_content tool）
 *     → 若 tool_calls：执行 RAG → DeepSeek 第二次调用（流式）
 *     → 若 stop：直接流式输出
 */

import { chatComplete, chatStream } from './llm/llmClient';
import type { LlmMessage } from './llm/types';
import {
  buildSystemPrompt, defineTools, formatToolResult, CITATION_PROMPT_SUFFIX,
} from './prompts/chat';
import { getDb } from './db';
import { getApiKey } from './translationService';
import { searchSimilarChunks } from './semanticSearchService';
import { isTauri } from './env';

// 模型选型见 llm/models.ts 任务 chat（对话 Agent 用 flash；提取到画布才用 v4-pro）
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

// ── Prompt（已集中到 prompts/chat.ts；re-export 保持既有导入面：测试等仍从本模块取）──

export { buildSystemPrompt, defineTools, formatToolResult, CITATION_PROMPT_SUFFIX } from './prompts/chat';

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

// ── Agent 主循环 ────────────────────────────────────────────────────────────
// 流式 SSE 解析已统一收口到 llm/sse.ts（llmClient.chatStream），含空闲超时兜底与
// 非流式降级（Tauri 环境拿不到 ReadableStream 时一次性回吐全文）。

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
  const messages: LlmMessage[] = [
    ...recentHistory.map(m => ({ role: m.role, content: m.content })),
    { role: 'user' as const, content: userMsg },
  ];

  try {
    // ── 第一次调用：非流式，携带 tool 定义，让 LLM 决定是否查书 ──────────────
    // 非流式响应头在生成完毕后才到达，超时须覆盖整段生成（重试由 llmClient 兜底）
    const first = await chatComplete('chat', [
      { role: 'system', content: buildSystemPrompt(ctx) },
      ...messages,
    ], {
      tools: defineTools(ctx.title),
      toolChoice: 'auto',
      parallelToolCalls: false,
      maxTokens: 2000,
      temperature: 0.7,
      timeoutMs: 90_000,
      apiKey,
    });

    if (first.finishReason === 'tool_calls') {
      // ── Tool calling 路径 ──────────────────────────────────────────────────
      cb.onToolCall();

      const toolCalls = first.toolCalls ?? [];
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
      // 流式响应头先到（60s 足够），正文挂起由 llm/sse 的空闲超时兜底
      const second = await chatStream('chat', [
        // BEV-155：仅检索路径注入引用标注规则，让回答带 [段落 N] 角标
        { role: 'system', content: buildSystemPrompt(ctx) + (withCitation ? CITATION_PROMPT_SUFFIX : '') },
        ...messages,
        { role: 'assistant', content: null, tool_calls: toolCalls },
        ...toolResponseMessages,
      ], {
        onDelta: token => cb.onToken(token),
      }, {
        maxTokens: 2000,
        temperature: 0.7,
        // 第二轮仍须声明 tools：不声明时模型若想再次查书，DeepSeek 不会把
        // DSML 工具标记解析成 tool_calls，原始标记会当正文流给用户（线上已复现）。
        // 本链路只支持一轮检索，故 toolChoice 'none' 强制本轮产出文字回答。
        tools: defineTools(ctx.title),
        toolChoice: 'none',
        apiKey,
      });

      cb.onDone(second.content);
    } else {
      // ── 直接回答路径：用第一次响应内容流式模拟 ────────────────────────────
      const content = first.content;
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
