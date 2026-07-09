/**
 * aiChatService.ts — BEV-112 书籍问答 Agent（BEV-307/308/309/310 ReAct 研究环）
 *
 * 两相位流程（支持多轮查书 + 软停判定 + 研究笔记交接）：
 *   1. 探测轮（flash）：用户消息 → 非流式 chatComplete，判定是否需查书（toolChoice auto）。
 *   2. 直接作答路径：若无工具调用，流式模拟输出后返回。
 *   3. 研究环（v4-pro，round≥1）：多轮 chatComplete（非流式，toolChoice auto）→ 执行工具 →
 *      重复，直至模型判定信息充分或撞上限。convo 末尾积累工具结果（研究笔记）。
 *   4. 作答环（flash，真流式）：单轮 chatStream（toolChoice none）→ 注入研究笔记到 system →
 *      流式输出最终回答。
 */

import { chatComplete, chatStream } from './llm/llmClient';
import type { ChatResult, LlmMessage } from './llm/types';
import { buildSystemPrompt, defineTools, CITATION_PROMPT_SUFFIX, CITATION_PROMPT_SUFFIX_NO_SOURCES, RESEARCH_PROMPT_SUFFIX, CONCEDE_PROMPT_SUFFIX, PROBE_PROMPT_SUFFIX, EVIDENCE_EXTRACT_PROMPT } from './prompts/chat';
import { getApiKey } from './translationService';
import { HISTORY_ROUNDS } from './aiChatStore';
import { executeToolCalls, newToolRunState } from './aiChatTools';
import { sanitizeHistoryForLlm, citationMarkerRegExp } from './aiChatHistory';
import { detectGateSignals, parseEvidenceExtracts, buildGateBounceFeedback, stripUnverifiedQuotes, stripEmptySourceShells, stripTruncationLeak } from './answerGate';
import * as trace from './aiChatTrace';

// 持久化搬到 aiChatStore、工具执行搬到 aiChatTools（本文件只留 Agent 主循环 + 对外类型）；
// 既有导入面经下方 re-export 保持不变（loadHistory/saveMessage/clearConversation 仍可从本模块取）。
export { loadHistory, saveMessage, clearConversation } from './aiChatStore';

// 模型选型见 llm/models.ts：chat 任务用 flash（探测轮）；research 任务用 v4-pro（研究环）

// BEV-312 Evals runner：仅开发态动态挂载 window.__runReactEvals（生产 tree-shake、零开销、零泄漏）。
// BEV-319 structSpike runner：结构化状态输出 spike（双通道、多轮、指标统计）。
if (import.meta.env.DEV) {
  void import('./__evals__/runReactEvals').then(m => m.registerEvalRunner()).catch(() => { /* dev-only，忽略 */ });
  void import('./__evals__/structSpike/runStructSpike').then(m => m.registerStructSpike()).catch(() => { /* dev-only，忽略 */ });
}

// ── 对外类型 ────────────────────────────────────────────────────────────────

/**
 * BEV-155 原文引用（方案 2：片段级归因）。
 * 一条 AI 回复里的一处引用：模型给出它依据的逐字原文片段 quote，前端在该段落的
 * 句子序列里定位到对应句子，highlightCfis 即需高亮的句子 CFI（可跨多句）。
 *
 * BEV-304 引用逐字校验门：增加 trust 分档，区分真引用、段落级（无片段）、编造/改写、无效。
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
  /** 二期跨书：该引用出自哪本书——跨书检索时用于点击跳回【正确】的书；单书场景可省。 */
  bookId?: string;
  /** 二期跨书：出处书名（供 UI 展示「出自《X》」）。 */
  bookTitle?: string;
  /**
   * BEV-304 引用信任等级：
   * - 'trusted'：编号有效 + 片段是原文规范化子串 → 完全可信，高亮、可跳、进引用列表
   * - 'paragraph'：编号有效 + 无片段（[段落 N]）→ 段落级，高亮整段、可跳、进列表（无逐字声称）
   * - 'unverified'：编号有效 + 片段不是子串（编造/改写）→ 未验真，从正文删除 [...]、排除列表
   * - 'invalid'：编号越界/残缺 → 无效，从正文删除 [...] 、排除列表
   */
  trust: 'trusted' | 'paragraph' | 'unverified' | 'invalid';
}

/** RAG 候选段落：供引用定位（quote → 句级 CFI）使用，仅在内存中流转，不入库 */
export interface CitationCandidate {
  index: number;     // 与 formatToolResult 的「段落 N」对齐
  chunkId: string;   // paragraph_chunks.id，用于按 chunk 取句子
  text: string;      // 段落全文（兜底展示）
  cfiStart: string;  // 段落起点（无句子数据时的兜底跳转/高亮）
  cfiEnd: string;    // 段落终点
  /** 二期跨书：该候选段落出自哪本书（跨书检索时用于溯源/跳转；单书可省） */
  bookId?: string;
  bookTitle?: string;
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

export { buildSystemPrompt, defineTools, formatToolResult, formatCrossBookResult, CITATION_PROMPT_SUFFIX, PROBE_PROMPT_SUFFIX, RESEARCH_PROMPT_SUFFIX } from './prompts/chat';

// BEV-155 引用标记正则已随「历史清洗」搬到 aiChatHistory.ts（单一事实源：历史剥离与
// 正文解析必须认同一形态）；re-export 保持既有导入面（ChatPanel/测试仍从本模块取）。
export { citationMarkerRegExp } from './aiChatHistory';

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

// SQLite 持久化（loadHistory / saveMessage / clearConversation）已搬到 aiChatStore.ts（见上方 re-export）。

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

  // 构建携带历史的 messages 数组（最近 HISTORY_ROUNDS*2 条）。
  // 历史污染第 0 步：assistant 旧回答先剥引用标记、再截长（见 aiChatHistory.ts），user 原样——
  // 只影响送模型的记忆，DB 存储与 UI 展示不动；探测轮/作答轮共用这份 convo，一处清洗全程生效。
  const recentHistory = history.slice(-(HISTORY_ROUNDS * 2));
  const { messages: historyMessages, stats: sanitizeStats } = sanitizeHistoryForLlm(recentHistory);
  const messages: LlmMessage[] = [
    ...historyMessages,
    { role: 'user' as const, content: userMsg },
  ];

  // 跨轮共享的工具状态（段落全局编号、chunk 去重、summarize 只执行一次）；执行逻辑见 aiChatTools。
  const toolState = newToolRunState();

  // 二期：多书主题（scope 有 >1 本书）时，工具描述改为「跨全部成员书」并放出 book 参数。
  const multiBook = !!ctx.scope && ctx.scope.books.length > 1;

  try {
    const t0 = performance.now(); // trace 计时基准（生产 trace 关闭时仅几次廉价取值）
    trace.traceTurnStart(userMsg, multiBook);
    trace.traceHistorySanitize(sanitizeStats);

    // ── 第一次调用：非流式，携带 tool 定义，让 LLM 决定是否查书；开 parallel_tool_calls
    // 让「第 1~8 周分别讲什么」这类跨度问题一次发起多个检索（也从源头减少 DSML 走样诱因）。
    // 非流式响应头在生成完毕后才到达，超时须覆盖整段生成（重试由 llmClient 兜底）
    const convo: LlmMessage[] = [...messages];
    const probeMessages: LlmMessage[] = [
      { role: 'system', content: buildSystemPrompt(ctx) + PROBE_PROMPT_SUFFIX },
      ...convo,
    ];
    trace.traceContext('探测轮·上下文', probeMessages);
    let round: ChatResult = await chatComplete('chat', probeMessages, {
      tools: defineTools(ctx.title, multiBook),
      toolChoice: 'auto',
      parallelToolCalls: true,
      // 对话恒关思考（对齐 models.ts 选型：flash 套格式够用且更快）。v4-flash 服务端
      // 默认开思考——开着时 tool 回路必须把 reasoning_content 传回否则 400。
      thinking: false,
      maxTokens: 2000,
      temperature: 0.2, // BEV-313 件⑤：终审定案，探测轮降温以降噪
      timeoutMs: 90_000,
      apiKey,
    });
    trace.traceModelDecision(round);
    trace.traceUsage('探测轮', round.usage);
    trace.traceTiming('探测轮', performance.now() - t0);

    if (round.finishReason !== 'tool_calls' || !round.toolCalls?.length) {
      // ── 直接回答路径：用第一次响应内容流式模拟（llmClient 已保证无 DSML 乱码）──
      let content = round.content;
      if (!content.trim()) throw new Error('模型返回了空内容，请重试。');

      // BEV-313 件③：剥离〔检索判断：...〕标记，落 trace
      const judgmentRegex = /^\s*〔检索判断[:：][^〕]*〕\s*/;
      let judgment = '';
      const match = judgmentRegex.exec(content);
      if (match) {
        judgment = match[0].replace(/^[\s〔]*检索判断[:：]\s*/, '').replace(/\s*〕\s*$/, '');
        content = content.replace(judgmentRegex, '');
      }

      // BEV-313 D3：守门打回（真拦截升级）
      const gateSignals = detectGateSignals(content, toolState.didSearch, 0);
      trace.traceGate(gateSignals, 'direct');
      if (gateSignals.wouldIntercept && !toolState.bounced) {
        trace.traceExit(`[守门打回] 检测到「声称书背书但无引用且未检索」→ 强制重新检索`);
        cb.onToolCall(); // UI 显示「正在查阅」标签

        // 追加原 assistant 消息到 convo
        convo.push({
          role: 'assistant',
          content: content || null,
        });
        // 追加用户系统反馈
        convo.push({
          role: 'user',
          content: buildGateBounceFeedback(userMsg),
        });
        toolState.bounced = true;

        // 用 toolChoice: 'required' 重发探测调用
        let bounceRound: ChatResult | null = null;
        try {
          const bounceMessages: LlmMessage[] = [
            { role: 'system', content: buildSystemPrompt(ctx) + PROBE_PROMPT_SUFFIX },
            ...convo,
          ];
          trace.traceContext('打回轮·上下文（toolChoice:required）', bounceMessages);
          bounceRound = await chatComplete('chat', bounceMessages, {
            tools: defineTools(ctx.title, multiBook),
            toolChoice: 'required', // 强制调用工具
            parallelToolCalls: true,
            thinking: false,
            maxTokens: 2000,
            temperature: 0.2,
            timeoutMs: 90_000,
            apiKey,
          });
          trace.traceModelDecision(bounceRound);
          trace.traceUsage('打回轮', bounceRound.usage);
        } catch (bounceErr) {
          // 回退：toolChoice:'required' 失败，改用 'auto'
          if (bounceErr instanceof Error && bounceErr.message.includes('tool_choice')) {
            trace.traceExit(`[守门打回] toolChoice:required 失败（400/tool_choice） → 回退用 auto`);
            try {
              const fallbackMessages: LlmMessage[] = [
                {
                  role: 'system',
                  content: buildSystemPrompt(ctx) + PROBE_PROMPT_SUFFIX,
                },
                ...convo,
              ];
              trace.traceContext('打回轮·回退（toolChoice:auto）', fallbackMessages);
              bounceRound = await chatComplete('chat', fallbackMessages, {
                tools: defineTools(ctx.title, multiBook),
                toolChoice: 'auto',
                parallelToolCalls: true,
                thinking: false,
                maxTokens: 2000,
                temperature: 0.2,
                timeoutMs: 90_000,
                apiKey,
              });
              trace.traceModelDecision(bounceRound);
              trace.traceUsage('打回轮·回退', bounceRound.usage);
            } catch (fallbackErr) {
              trace.traceExit(`[守门打回] 回退失败 → 放行原答案`);
              bounceRound = null;
            }
          } else {
            trace.traceExit(`[守门打回] 调用失败 → 放行原答案`);
            bounceRound = null;
          }
        }

        // 判断打回结果
        if (bounceRound && bounceRound.finishReason === 'tool_calls' && bounceRound.toolCalls?.length) {
          // 打回成功，进研究环
          trace.traceExit(`[守门打回] 成功拿到工具调用 → 进研究环`);
          round = bounceRound;
          // 继续到研究环逻辑，不返回
        } else {
          // 打回失败或模型不调工具，放行原始内容
          trace.traceExit(`[守门打回] 放行原答案（未拿到工具调用）`);

          // BEV-313 D4：流完轻量清理（直接作答路径、无检索、白名单含用户提问）
          let cleanedContent = content;
          const cleanupEvents: string[] = [];
          const q1 = stripUnverifiedQuotes(cleanedContent, [userMsg]);
          if (q1.removedCount > 0) {
            cleanedContent = q1.cleaned;
            cleanupEvents.push(`伪引号删壳 ${q1.removedCount} 处`);
          }
          const q2 = stripEmptySourceShells(cleanedContent);
          if (q2.removedCount > 0) {
            cleanedContent = q2.cleaned;
            cleanupEvents.push(`空壳 ${q2.removedCount} 处`);
          }
          const q3 = stripTruncationLeak(cleanedContent);
          if (q3.removedCount > 0) {
            cleanedContent = q3.cleaned;
            cleanupEvents.push(`截断泄漏 ${q3.removedCount} 处`);
          }
          if (cleanupEvents.length > 0) {
            trace.traceExit(`[流完清理] ${cleanupEvents.join(' / ')}`);
          }

          trace.traceFinalOutput(cleanedContent);

          const chunkSize = 20;
          for (let i = 0; i < cleanedContent.length; i += chunkSize) {
            cb.onToken(cleanedContent.slice(i, i + chunkSize));
            await new Promise(r => setTimeout(r, 16));
          }
          cb.onDone(cleanedContent);
          trace.traceTiming('总耗时（直接作答）', performance.now() - t0);
          return;
        }
      } else if (!gateSignals.wouldIntercept) {
        // 合法直答，无需打回
        const exitMsg = judgment
          ? `无工具调用 → 直接作答（检索判断：${judgment}）`
          : '无工具调用 → 直接作答（⚠ 模型未输出检索判断标记）';
        trace.traceExit(exitMsg);

        // BEV-313 D4：流完轻量清理（直接作答路径、无检索、白名单含用户提问）
        let cleanedContent = content;
        const cleanupEvents: string[] = [];
        const q1 = stripUnverifiedQuotes(cleanedContent, [userMsg]);
        if (q1.removedCount > 0) {
          cleanedContent = q1.cleaned;
          cleanupEvents.push(`伪引号删壳 ${q1.removedCount} 处`);
        }
        const q2 = stripEmptySourceShells(cleanedContent);
        if (q2.removedCount > 0) {
          cleanedContent = q2.cleaned;
          cleanupEvents.push(`空壳 ${q2.removedCount} 处`);
        }
        const q3 = stripTruncationLeak(cleanedContent);
        if (q3.removedCount > 0) {
          cleanedContent = q3.cleaned;
          cleanupEvents.push(`截断泄漏 ${q3.removedCount} 处`);
        }
        if (cleanupEvents.length > 0) {
          trace.traceExit(`[流完清理] ${cleanupEvents.join(' / ')}`);
        }

        trace.traceFinalOutput(cleanedContent);

        const chunkSize = 20;
        for (let i = 0; i < cleanedContent.length; i += chunkSize) {
          cb.onToken(cleanedContent.slice(i, i + chunkSize));
          await new Promise(r => setTimeout(r, 16));
        }
        cb.onDone(cleanedContent);
        trace.traceTiming('总耗时（直接作答）', performance.now() - t0);
        return;
      }
    }

    // ── 研究环（BEV-307）：多轮自主检索，直至模型判定信息充分或撞上限 ──
    const MAX_RESEARCH_ROUNDS = 4; // 研究轮封顶（不同于旧工具轮概念）
    let researchRounds = 0;
    let researchNotes = '';
    let weakExit = false; // BEV-313 D2：连续弱命中认怂出口标志
    for (;;) {
      const hasToolCalls = round.finishReason === 'tool_calls' && !!round.toolCalls?.length;
      if (!hasToolCalls) {
        // 模型判定信息充分，不再请求工具 → 其正文当作研究笔记（BEV-310 交接）
        researchNotes = round.content.trim();
        trace.traceExit('模型判定研究充分 → 进作答环');
        break;
      }
      if (researchRounds >= MAX_RESEARCH_ROUNDS) {
        // BEV-309 D2：撞上限不再抛错，用已有材料强制进作答环
        trace.traceExit(`撞 MAX_RESEARCH_ROUNDS=${MAX_RESEARCH_ROUNDS} → 用已有材料强制作答`);
        break;
      }
      researchRounds++;
      trace.traceRoundSep(researchRounds);
      cb.onToolCall(); // D3：ChatPanel 据此显示「正在查阅…」步骤标签
      const tRound = performance.now();
      const toolCalls = round.toolCalls!;
      const toolMsgs = await executeToolCalls(toolCalls, ctx, userMsg, cb, toolState);
      convo.push(
        {
          role: 'assistant',
          content: round.content || null,
          tool_calls: toolCalls,
          ...(round.reasoningContent ? { reasoning_content: round.reasoningContent } : {}),
        },
        ...toolMsgs,
      );
      // BEV-313 D2：检查连续弱命中，≥2 轮触发认怂出口
      if (toolState.consecutiveWeakRounds >= 2) {
        weakExit = true;
        trace.traceExit(`连续 2 轮弱命中 → 认怂出口`);
        break;
      }
      // 下一轮研究决策：继续用 chatComplete（非流式），toolChoice auto（给模型合法的再次检索机会）
      // BEV-308 D1：研究轮≥1 用 research 任务（v4-pro）以支持多跳判断
      const researchMessages: LlmMessage[] = [
        { role: 'system', content: buildSystemPrompt(ctx) + RESEARCH_PROMPT_SUFFIX },
        ...convo,
      ];
      trace.traceContext(`研究轮·上下文（第 ${researchRounds} 圈）`, researchMessages);
      round = await chatComplete('research', researchMessages, {
        tools: defineTools(ctx.title, multiBook),
        toolChoice: 'auto',
        parallelToolCalls: true,
        thinking: false,
        maxTokens: 2000,
        temperature: 0.7, // BEV-313 件⑤：终审定案，研究环保持 0.7（多跳探索需要多样性）
        timeoutMs: 90_000,
        apiKey,
      });
      trace.traceModelDecision(round);
      trace.traceUsage(`研究第 ${researchRounds} 圈`, round.usage);
      trace.traceTiming(`研究第 ${researchRounds} 圈`, performance.now() - tRound);
    }

    // ── BEV-313 D3：证据摘录步（研究路径专属、非流式；需要候选段落）──
    if (researchRounds > 0 && toolState.withCitation && toolState.sources.length > 0) {
      try {
        cb.onToolCall?.(); // 若有回调，触发「正在核查」标签（onVerifying）
        // 不改 onToolCall，而是加新回调让前端显示不同标签，这里先用 onToolCall 兼容
        const tExtract = performance.now();

        // 构造摘录文本：用户原问题 + 本轮全部检索段落
        const sourcesText = toolState.sources
          .map(s => `[段落 ${s.index}]\n${s.text}`)
          .join('\n\n');
        const extractionUserMsg = `用户问题：${userMsg}\n\n本轮检索到的原文段落：\n${sourcesText}`;

        const extractMessages: LlmMessage[] = [
          { role: 'system', content: EVIDENCE_EXTRACT_PROMPT },
          { role: 'user', content: extractionUserMsg },
        ];
        trace.traceContext('证据摘录轮·上下文', extractMessages);

        const extractionResult = await chatComplete('chat', extractMessages, {
          thinking: false,
          temperature: 0.2,
          maxTokens: 800,
          timeoutMs: 30_000,
          apiKey,
        });
        trace.traceModelDecision(extractionResult);
        trace.traceUsage('证据摘录轮', extractionResult.usage);

        // 解析摘录结果并逐字校验
        const evidenceQuotes = parseEvidenceExtracts(
          extractionResult.content,
          toolState.sources.map(s => ({ index: s.index, text: s.text })),
        );
        toolState.evidenceQuotes = evidenceQuotes;

        if (evidenceQuotes.length === 0) {
          trace.traceExit(`证据摘录为空（已检索路径）`);
        } else {
          trace.traceExit(`证据摘录完成：${evidenceQuotes.length} 条通过逐字校验`);
        }
        trace.traceTiming('证据摘录轮', performance.now() - tExtract);
      } catch (extractErr) {
        // 摘录失败不阻断作答
        trace.traceExit(`证据摘录调用失败 → 继续作答（${extractErr instanceof Error ? extractErr.message : '未知错误'}）`);
      }
    }

    // ── 作答环（真流式、toolChoice none、注入研究笔记）──
    const notesBlock = researchNotes
      ? `\n\n【你在研究阶段记下的要点，据此作答，不要推翻重来】\n${researchNotes}`
      : '';
    // BEV-313 D2：连续弱命中时追加认怂模板指令
    const concedeBlock = weakExit ? CONCEDE_PROMPT_SUFFIX : '';
    // BEV-313 D3：摘录块追加到 system prompt（作答环使用证据白名单）
    const evidenceBlock = toolState.evidenceQuotes && toolState.evidenceQuotes.length > 0
      ? `\n\n【证据摘录（逐字，引用时从中选取）】\n${toolState.evidenceQuotes.map(eq => `[段落 ${eq.index}]｜${eq.quote}`).join('\n')}`
      : '';
    const answerMessages: LlmMessage[] = [
      {
        role: 'system',
        content: buildSystemPrompt(ctx) + (toolState.withCitation ? CITATION_PROMPT_SUFFIX : CITATION_PROMPT_SUFFIX_NO_SOURCES) + concedeBlock + evidenceBlock + notesBlock,
      },
      ...convo,
    ];
    trace.traceContext('作答轮·上下文', answerMessages);
    const answer = await chatStream('chat', answerMessages, {
      onDelta: token => cb.onToken(token),
    }, {
      maxTokens: 2000,
      temperature: 0.2, // BEV-313 件⑤：终审定案，作答轮降温以降噪
      thinking: false,
      tools: defineTools(ctx.title, multiBook),
      toolChoice: 'none',
      apiKey,
    });
    trace.traceModelDecision(answer);
    trace.traceUsage('作答轮', answer.usage);
    let finalContent = answer.content;
    if (!finalContent.trim()) {
      throw new Error('模型本次输出异常（已拦截乱码），请重试。');
    }
    // BEV-313 件③ 防御性剥离：作答环若也漏出检索判断标记，静默删除（不影响流式显示，仅影响落库）
    const judgmentRegex = /^\s*〔检索判断[:：][^〕]*〕\s*/;
    finalContent = finalContent.replace(judgmentRegex, '');

    // BEV-313 D4：流完轻量清理（作答环出口、含有检索路径时用 whitelist）
    let cleanedContent = finalContent;
    const cleanupEvents: string[] = [];
    // 构造 whitelist：证据摘录的 quote + 检索段落的文本 + 用户提问原文
    const whitelist: string[] = [userMsg];
    if (toolState.evidenceQuotes && toolState.evidenceQuotes.length > 0) {
      whitelist.push(...toolState.evidenceQuotes.map(eq => eq.quote));
    }
    if (toolState.sources && toolState.sources.length > 0) {
      whitelist.push(...toolState.sources.map(s => s.text));
    }

    const q1 = stripUnverifiedQuotes(cleanedContent, whitelist);
    if (q1.removedCount > 0) {
      cleanedContent = q1.cleaned;
      cleanupEvents.push(`伪引号删壳 ${q1.removedCount} 处`);
    }
    const q2 = stripEmptySourceShells(cleanedContent);
    if (q2.removedCount > 0) {
      cleanedContent = q2.cleaned;
      cleanupEvents.push(`空壳 ${q2.removedCount} 处`);
    }
    const q3 = stripTruncationLeak(cleanedContent);
    if (q3.removedCount > 0) {
      cleanedContent = q3.cleaned;
      cleanupEvents.push(`截断泄漏 ${q3.removedCount} 处`);
    }
    if (cleanupEvents.length > 0) {
      trace.traceExit(`[流完清理] ${cleanupEvents.join(' / ')}`);
    }

    trace.traceFinalOutput(cleanedContent);
    // BEV-313 D2：守门观察（纯 trace，不拦截）— 作用在【剥离后】的内容上
    const gateSignals = detectGateSignals(cleanedContent, toolState.didSearch, researchRounds);
    trace.traceGate(gateSignals, 'answer');
    if (gateSignals.wouldIntercept) {
      trace.traceExit(`[守门观察] 检测到「声称书背书但无引用且未检索」的编造风险`);
    }
    trace.traceTiming('总耗时', performance.now() - t0);
    cb.onDone(cleanedContent);
  } catch (e) {
    cb.onError(e instanceof Error ? e : new Error(String(e)));
  }
}
