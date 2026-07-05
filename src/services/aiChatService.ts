/**
 * aiChatService.ts — BEV-112 书籍问答 Agent
 *
 * Tool Calling 流程（支持一次提问多次查书 + DSML 泄漏抢救）：
 *   用户消息 → DeepSeek 第一次调用（非流式，parallel_tool_calls 开启，模型可一次
 *   发起多个 search_book_content）→ 逐个执行、段落全局编号 → 流式回答（toolChoice
 *   'none'）。若流式轮仍泄漏工具意图（llmClient 的 dsmlGuard 拦下乱码并抢救出
 *   toolCalls），补执行检索再重试，工具轮总数封顶 MAX_TOOL_ROUNDS。
 *   若 stop：直接流式模拟输出。
 */

import { chatComplete, chatStream } from './llm/llmClient';
import type { ChatResult, LlmMessage, LlmToolCall } from './llm/types';
import {
  buildSystemPrompt, defineTools, formatToolResult, CITATION_PROMPT_SUFFIX,
} from './prompts/chat';
import { getDb } from './db';
import { getApiKey } from './translationService';
import { searchSimilarChunks } from './semanticSearchService';
import { isTauri } from './env';

// 模型选型见 llm/models.ts 任务 chat（对话 Agent 用 flash；提取到画布才用 v4-pro）
const HISTORY_ROUNDS = 10; // 每次携带最近 N 轮（user+assistant 各算1条）
const MAX_TOOL_ROUNDS = 3;      // 一次提问最多执行 3 轮工具（含 DSML 泄漏抢救轮）
const MAX_CALLS_PER_ROUND = 5;  // 单轮最多执行 5 个工具调用（防模型失控扫库）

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

/**
 * 研究范围（工作区情境）：让对话 Agent 知道自己身处哪个主题、主题下有哪些书、
 * 用户此刻正打开哪本——解决「多书主题只认第一本 / 无情境感知」。
 * 一期检索仍锁定单本书（= BookContext.bookId 锚点书），scope 只喂给 prompt 做情境感知；
 * 跨书检索留二期。缺省（单书镜头/项目未就位）不传，走单书旧行为。
 */
export interface ResearchScope {
  /** 当前研究主题名（散书兜底为书名） */
  topicName: string;
  /** 主题下全部成员书 */
  books: { id: string; title: string; author: string }[];
  /** 用户此刻打开在读的书 id；null = 纯画布、未打开任何书 */
  focusBookId: string | null;
}

export interface BookContext {
  bookId: string;
  title: string;
  author: string;
  currentChapter: string;
  /** 研究范围（多书主题情境）。缺省 = 单书旧行为，prompt 不渲染 scope 段。 */
  scope?: ResearchScope;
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

  // ── 工具执行（跨轮共享状态：段落全局编号、chunk 去重、summarize 只执行一次）──
  const sources: CitationCandidate[] = [];
  const seenChunkIds = new Set<string>();
  let withCitation = false;
  let summarizeResult: string | null = null;

  const executeToolCalls = async (toolCalls: LlmToolCall[]): Promise<LlmMessage[]> => {
    const toolMsgs: LlmMessage[] = [];
    const capped = toolCalls.slice(0, MAX_CALLS_PER_ROUND);
    // 多查并行时每查取 3 段、单查取 5 段：控制回灌 token 总量
    const kPerQuery = capped.length > 1 ? 3 : 5;
    for (const tc of capped) {
      let resultText: string;
      if (tc.function?.name === 'summarize_to_canvas') {
        // 总结到画布：交回 ChatPanel/useCanvasExtract.runSummarize 执行真正的多卡提炼
        //（内部用 v4-pro）；同轮多次调用只执行一次，其余复用结果
        if (summarizeResult == null) {
          let scope: 'since_last' | 'all' = 'since_last';
          try {
            if (JSON.parse(tc.function?.arguments ?? '{}').scope === 'all') scope = 'all';
          } catch { /* 默认 since_last */ }
          const r = await cb.onSummarize?.({ scope });
          summarizeResult = r && r.count > 0
            ? `已把讨论整理成 ${r.count} 张结论卡放到画布${r.titles.length ? `（主题：${r.titles.join('、')}）` : ''}。请用一句话向用户确认这件事，并提示可在画布查看。`
            : '没有可总结的新讨论内容，请如实告知用户。';
        }
        resultText = summarizeResult;
      } else {
        // search_book_content（默认）：RAG 检索；段落编号全局递增，与 sources.index 对齐
        let query = userMsg;
        try {
          query = JSON.parse(tc.function?.arguments ?? '{}').query ?? userMsg;
        } catch { /* 解析失败则直接用用户原文 */ }
        const hits = await searchSimilarChunks(ctx.bookId, query, kPerQuery);
        const fresh = hits.filter(h => !seenChunkIds.has(h.chunk.id));
        fresh.forEach(h => seenChunkIds.add(h.chunk.id));
        withCitation = true;
        if (hits.length > 0 && fresh.length === 0) {
          resultText = '本次检索命中的段落已在前面的检索结果中给出，请直接引用对应的 [段落 N]。';
        } else {
          const startIndex = sources.length;
          resultText = formatToolResult(fresh, ctx.title, startIndex);
          fresh.forEach((h, i) => sources.push({
            index: startIndex + i + 1,
            chunkId: h.chunk.id,
            text: h.chunk.text,
            cfiStart: h.chunk.cfiStart ?? '',
            cfiEnd: h.chunk.cfiEnd ?? '',
          }));
        }
      }
      toolMsgs.push({ role: 'tool', tool_call_id: tc.id, content: resultText });
    }
    // 超上限的调用也要有 tool response（缺失会 400），一律回「已达上限」
    for (const tc of toolCalls.slice(MAX_CALLS_PER_ROUND)) {
      toolMsgs.push({ role: 'tool', tool_call_id: tc.id, content: '本轮检索次数已达上限，请基于已有结果回答。' });
    }
    // BEV-155：交出累计候选段落（替换语义，index 与 [段落 N] 全局对齐）
    if (sources.length > 0) cb.onSources?.(sources.slice());
    return toolMsgs;
  };

  try {
    // ── 第一次调用：非流式，携带 tool 定义，让 LLM 决定是否查书；开 parallel_tool_calls
    // 让「第 1~8 周分别讲什么」这类跨度问题一次发起多个检索（也从源头减少 DSML 走样诱因）。
    // 非流式响应头在生成完毕后才到达，超时须覆盖整段生成（重试由 llmClient 兜底）
    const convo: LlmMessage[] = [...messages];
    let round: ChatResult = await chatComplete('chat', [
      { role: 'system', content: buildSystemPrompt(ctx) },
      ...convo,
    ], {
      tools: defineTools(ctx.title),
      toolChoice: 'auto',
      parallelToolCalls: true,
      // 对话恒关思考（对齐 models.ts 选型：flash 套格式够用且更快）。v4-flash 服务端
      // 默认开思考——开着时 tool 回路必须把 reasoning_content 传回否则 400。
      thinking: false,
      maxTokens: 2000,
      temperature: 0.7,
      timeoutMs: 90_000,
      apiKey,
    });

    if (round.finishReason !== 'tool_calls' || !round.toolCalls?.length) {
      // ── 直接回答路径：用第一次响应内容流式模拟（llmClient 已保证无 DSML 乱码）──
      const content = round.content;
      if (!content.trim()) throw new Error('模型返回了空内容，请重试。');
      // 将完整内容分批 yield，模拟打字效果（每次约20字）
      const chunkSize = 20;
      for (let i = 0; i < content.length; i += chunkSize) {
        cb.onToken(content.slice(i, i + chunkSize));
        await new Promise(r => setTimeout(r, 16));
      }
      cb.onDone(content);
      return;
    }

    // ── Tool calling 路径：执行工具 → 流式回答；流式轮若仍泄漏工具意图
    //（dsmlGuard 抢救出 toolCalls 且无正文），补执行后重试，工具轮封顶 ──
    let toolRounds = 0;
    for (;;) {
      const isToolRound = round.finishReason === 'tool_calls' && !!round.toolCalls?.length;
      if (!isToolRound) break;                       // 拿到正文回答
      if (toolRounds > 0 && round.content.trim()) break; // 流式轮已上屏部分正文 → 直接收尾
      if (toolRounds >= MAX_TOOL_ROUNDS) {
        throw new Error('模型反复请求检索仍未产出回答，请重试或换个问法。');
      }
      toolRounds++;
      cb.onToolCall();
      const toolCalls = round.toolCalls!;
      const toolMsgs = await executeToolCalls(toolCalls);
      convo.push({
        role: 'assistant',
        content: round.content || null,
        tool_calls: toolCalls,
        // thinking 模式下（如未来重新开启）思考过程必须原样传回，否则 DeepSeek 400
        ...(round.reasoningContent ? { reasoning_content: round.reasoningContent } : {}),
      }, ...toolMsgs);

      // 流式回答轮：携带 tool 结果。仍须声明 tools + toolChoice 'none'——不声明时模型
      // 若想再查书，DeepSeek 不解析 DSML 标记；即便如此模型仍可能把标记写进正文，
      // 由 llmClient 的 dsmlGuard 截留并抢救（本循环即抢救回路）。
      round = await chatStream('chat', [
        // BEV-155：仅检索路径注入引用标注规则，让回答带 [段落 N] 角标
        { role: 'system', content: buildSystemPrompt(ctx) + (withCitation ? CITATION_PROMPT_SUFFIX : '') },
        ...convo,
      ], {
        onDelta: token => cb.onToken(token),
      }, {
        maxTokens: 2000,
        temperature: 0.7,
        thinking: false, // 同首轮：对话恒关思考
        tools: defineTools(ctx.title),
        toolChoice: 'none',
        apiKey,
      });
    }

    if (!round.content.trim()) {
      // 泄漏被拦截但抢救不出可执行调用（或模型只回了空白）：不给用户看乱码，明确报错
      throw new Error('模型本次输出异常（已拦截乱码），请重试。');
    }
    cb.onDone(round.content);
  } catch (e) {
    cb.onError(e instanceof Error ? e : new Error(String(e)));
  }
}
