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

import { citationMarkerRegExp, evidenceMarkerRegExp, webEvidenceMarkerRegExp } from './aiChatHistory';
import type { WebCitation } from './citationLocator';
import { isAbortError } from './llm/types';
import * as trace from './aiChatTrace';
// BEV-320：相位模块
import { buildTurnContext } from './aiChatPhases/turnContext';
import { runProbePhase } from './aiChatPhases/probePhase';
import { runGatePhase } from './aiChatPhases/gatePhase';
import { runResearchPhase } from './aiChatPhases/researchPhase';
import { runAnswerPhase } from './aiChatPhases/answerPhase';

// 持久化搬到 aiChatStore、工具执行搬到 aiChatTools（本文件只留 Agent 主循环 + 对外类型）；
// 既有导入面经下方 re-export 保持不变（loadHistory/saveMessage/clearConversation 仍可从本模块取）。
export { loadHistory, saveMessage, clearConversation } from './aiChatStore';

// 模型选型见 llm/models.ts：chat 任务用 flash（探测轮）；research 任务用 v4-pro（研究环）

// BEV-312 Evals runner：仅开发态动态挂载 window.__runReactEvals（生产 tree-shake、零开销、零泄漏）。
// BEV-319 structSpike runner：结构化状态输出 spike（双通道、多轮、指标统计）。
if (import.meta.env.DEV) {
  void import('./__evals__/runReactEvals').then(m => m.registerEvalRunner()).catch(() => { /* dev-only，忽略 */ });
  void import('./__evals__/structSpike/runStructSpike').then(m => m.registerStructSpike()).catch(() => { /* dev-only，忽略 */ });
  void import('./__evals__/runInvestmentCoverageEvals').then(m => m.registerInvestmentCoverageEvalRunner()).catch(() => { /* dev-only，忽略 */ });
  // BEV 评测平台指令通道：轮询平台写入的指令文件（跑评测/停止/切分支），并上报心跳。
  void import('./__evals__/evalCommandWatcher').then(m => m.registerEvalCommandWatcher()).catch(() => { /* dev-only，忽略 */ });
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
  /** BEV-322 S5-③：E 编号路径标记；存在则此条引用来自 [En]，角标/列表显示 E id 而非序号 */
  evidenceId?: number;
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
  /** BEV-321：所属章节标题（后续账本化做出处补充） */
  chapterTitle?: string;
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
  /** BEV-329 PR2：网页引用（不持久化，当轮有效） */
  webCitations?: WebCitation[];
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
  /** BEV-368：所属研究项目 id——会话键（conversationKeyFor）派生的唯一事实来源 */
  projectId: string;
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
   * BEV-322 S5-③：证据账本回调（可选）。研究环交出本轮的证据账本状态。
   * 模型侧 E 编号渲染链路使用。（import type 无运行时循环）
   */
  onLedger?: (evidence: import('./aiChatLedger').EvidenceEntry[]) => void;
  /**
   * BEV-366：Agent V2 交付结构化引用（书内 Citation + 网页 WebCitation），在 onDone 前触发。
   * V2 的引用由代码从证据账本直译（编号与正文 [C n] 对齐），不走 V1 的标记解析/定位链路。
   */
  onCitations?: (citations: Citation[], webCitations: import('./citationLocator').WebCitation[]) => void;
  /**
   * BEV-285 阶段4：模型调用 summarize_to_canvas 时触发，由 ChatPanel/useCanvasExtract.runSummarize 执行真正的多卡提炼并落画布。
   * 返回 {count, titles} 供模型给出自然确认；返回 null / count=0 表示无可总结内容。
   */
  onSummarize?: (args: { scope: 'since_last' | 'all' }) => Promise<{ count: number; titles: string[] } | null>;
  /**
   * BEV-325 S7-①：作答环蕴含校验启动时触发（可选）。前端可在此显示「正在核对引用…」的等待提示。
   */
  onVerifying?: () => void;
}

// ── Prompt（已集中到 prompts/chat.ts；re-export 保持既有导入面：测试等仍从本模块取）──

export { buildSystemPrompt, defineTools, formatToolResult, formatCrossBookResult, E_CITATION_PROMPT_SUFFIX, NO_EVIDENCE_PROMPT_SUFFIX, PROBE_PROMPT_SUFFIX, RESEARCH_PROMPT_SUFFIX } from './prompts/chat';

// BEV-155 引用标记正则已随「历史清洗」搬到 aiChatHistory.ts（单一事实源：历史剥离与
// 正文解析必须认同一形态）；re-export 保持既有导入面（ChatPanel/测试仍从本模块取）。
// BEV-322：E 编号标记正则同样 re-export
export { citationMarkerRegExp, evidenceMarkerRegExp } from './aiChatHistory';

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

/**
 * BEV-322 S5-③：从回答正文里抽取 E 编号标记，按出现顺序去重返回。
 * E 编号是账本派生的全局唯一编号；片段和出处在账本 EvidenceEntry 里，此处不需。
 */
export function parseEvidenceMarkers(content: string): number[] {
  if (!content) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  const re = evidenceMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const eId = parseInt(m[1], 10);
    if (seen.has(eId)) continue;
    seen.add(eId);
    result.push(eId);
  }
  return result;
}

/** BEV-329 PR2：从回答正文提取 [W n] 标记（网页证据编号），去重按出现顺序。 */
export function parseWebMarkers(content: string): number[] {
  if (!content) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  const re = webEvidenceMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const wId = parseInt(m[1], 10);
    if (seen.has(wId)) continue;
    seen.add(wId);
    result.push(wId);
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
  opts?: { signal?: AbortSignal; persistLedger?: boolean },
): Promise<void> {
  try {
    // 构建轮次上下文（吸收阶段①②：工具状态初始化等）
    const { context: tc } = await buildTurnContext(
      ctx,
      history,
      userMsg,
      cb,
      opts?.signal ?? new AbortController().signal,
      opts?.persistLedger ?? true,
    );

    trace.traceTurnStart(userMsg, tc.multiBook, tc.turnType);

    // 阶段③：探测轮（非流式）
    const probeStarted = performance.now();
    await runProbePhase(tc);
    trace.traceTiming('Probe', performance.now() - probeStarted);

    // 阶段④：守门打回 + 直接作答（返回 true 表示已完毕）
    const gateStarted = performance.now();
    const directAnswer = await runGatePhase(tc);
    trace.traceTiming(directAnswer ? 'Answer' : 'Probe', performance.now() - gateStarted);
    if (directAnswer) {
      return;
    }

    // 阶段⑤：研究环（多轮循环）
    const researchStarted = performance.now();
    await runResearchPhase(tc);
    trace.traceTiming('Research', performance.now() - researchStarted);

    // 阶段⑥：作答环（真流式）
    const answerStarted = performance.now();
    await runAnswerPhase(tc);
    trace.traceTiming('Answer', performance.now() - answerStarted);
  } catch (e) {
    // BEV-343：用户中止（以 signal 状态为准）静默结束，不触发 onError
    if (opts?.signal?.aborted || isAbortError(e)) {
      trace.traceExit('[中止] 用户取消，轮次终止');
      return;
    }
    cb.onError(e instanceof Error ? e : new Error(String(e)));
  }
}
