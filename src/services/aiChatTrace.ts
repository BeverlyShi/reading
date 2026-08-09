/**
 * aiChatTrace.ts — 对话 Agent 的开发态内部 Trace（P0 可观测性）
 *
 * 目的：agent 答得差时能看出「为什么」——没检索到？分数低？模型无视结果？只转一圈就停？
 * 还是撞了 MAX_TOOL_ROUNDS 上限报错？给两段式 RAG 主循环装一个纯内部（devtools console）
 * 的仪表盘，作为議題 A（要不要上 ReAct）的 go/no-go 数据依据。
 *
 * 设计约束：
 *  - 纯内部，不面向用户；不改主循环任何行为（只在关键节点插薄调用）。
 *  - 开关 ENABLED 挂 import.meta.env.DEV——开发自动开、`pnpm build` 生产自动关（死代码）；
 *    可 `window.__chatTrace = false` 一键运行时全关。
 *  - 两档详细度在【调用时】读 `window.__chatTraceDetail`（默认 summary），免重编译即时切。
 *  - 每个函数首行 enabled 短路，字符串格式化重活都在 guard 之内——生产零开销、零内容泄漏
 *    （本 app 读的是用户的书）。
 *  - 全部用 import type（BookContext / ChatResult / SemanticSearchHit）——type-only 擦除，
 *    无运行时循环依赖（aiChatService 反向 import 本模块是运行时依赖，故本模块不可反向运行时依赖它）。
 */

import type { BookContext } from './aiChatService';
import type { ChatResult, LlmMessage, LlmUsage } from './llm/types';
import type { SemanticSearchHit } from './semanticSearchService';
import type { RetrievalPipelineTrace } from './retrieval/ports';
import type { GateSignals } from './answerGate';
import {
  isTraceCaptureActive,
  sinkAction,
  sinkAnswerSummary,
  sinkContext,
  sinkDecision,
  sinkEscalation,
  sinkEvidenceSummary,
  sinkExit,
  sinkExitBounce,
  sinkFinal,
  sinkGate,
  sinkLlmOutput,
  sinkPlan,
  sinkResearchRound,
  sinkRetrieval,
  sinkRetrievalPipeline,
  sinkRoute,
  sinkTiming,
  sinkTurnStart,
  sinkUsage,
  sinkVerify,
  sinkWebRead,
  sinkWebSearch,
  type TracePhase,
} from './aiChatTraceSink';

declare global {
  interface Window {
    /** 强制关闭 trace（即便 DEV）：控制台敲 `window.__chatTrace = false` 一键全关 */
    __chatTrace?: boolean;
    /** 上下文详细度：'full' = 完整不截断；缺省 = summary（前若干字）。即时生效免重编译 */
    __chatTraceDetail?: 'summary' | 'full';
  }
}

/** 总开关：DEV 且未被运行时强制关闭。生产构建下 import.meta.env.DEV 为 false → 恒 false。 */
function enabled(): boolean {
  return import.meta.env.DEV
    && (isTraceCaptureActive() || typeof window === 'undefined' || window.__chatTrace !== false);
}

function phaseForLabel(label: string): TracePhase {
  if (label === 'Probe' || label.includes('探测') || label.includes('打回')) return 'probe';
  if (label === '证据充分性判定') return 'research';
  if (label === 'Research' || label.includes('研究') || label.includes('登记')) return 'research';
  if (label === 'Review' || label.includes('校验')) return 'review';
  if (label === 'Answer' || label.includes('作答') || label.includes('总耗时')) return 'answer';
  return null;
}

/** 当前详细度（调用时读，支持运行时即时切）。 */
function isFull(): boolean {
  return typeof window !== 'undefined' && window.__chatTraceDetail === 'full';
}

/** 归一空白后取前 max 字；超长标「（共 X 字，省略 Y 字）」。 */
function preview(text: string, max: number): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max)}…（共 ${t.length} 字，省略 ${t.length - max} 字）`;
}

/** 一组 toolCalls 是否为 DSML 泄漏抢救而来（id 恒为 dsml-salvaged-N，见 dsmlGuard）。 */
function salvagedFromCalls(toolCalls: ChatResult['toolCalls']): boolean {
  return !!toolCalls?.some(tc => tc.id?.startsWith('dsml-salvaged-'));
}

/** 该轮 ChatResult 的 toolCalls 是否为抢救而来：优先显式字段（T3），回退 id 前缀启发（T1）。 */
function isSalvaged(round: ChatResult): boolean {
  return round.salvaged ?? salvagedFromCalls(round.toolCalls);
}

/** 由 targetBookId 取书名（scope 成员书里找，回退 ctx.title）。 */
function titleOf(ctx: BookContext, bookId: string): string {
  return ctx.scope?.books.find(b => b.id === bookId)?.title ?? ctx.title;
}

// ── 打点函数（统一标签前缀，便于 console 过滤：[上下文][模型决策][工具返回][路由][检索]…）──

/** 一次提问开始：分隔符 + 提问原文 + 单书/多书镜头。 */
export function traceTurnStart(userMsg: string, multiBook: boolean, turnType?: 'first' | 'followup'): void {
  if (!enabled()) return;
  console.log(`\n════════ 对话 Agent Trace · ${multiBook ? '多书主题' : '单书'}镜头 ════════`);
  console.log(`[提问] ${preview(userMsg, 200)}`);
  // fire-and-forget sink（不阻塞主循环；turnType 供 BEV-326 分轮报表计总轮次）
  void sinkTurnStart(userMsg, turnType);
}

/**
 * 完整上下文 messages 逐条：role + 字数 + 前 80 字（summary）/ 完整（full）。
 * BEV-317 D1：探测轮上下文体积打点；BEV-368：全文模式下（sinkContext 内部判定
 * fullTraceEnabled()）对任意调用点补落全文（含增量去重），不再局限于探测轮。
 * streamKey：研究环等有稳定会话标识的调用点透传下去，供增量去重按流归并
 * （见 withLlmTrace/aiChatTraceSink.ts sinkContext 头注释）。
 */
export function traceContext(label: string, messages: LlmMessage[], turnType?: 'first' | 'followup', streamKey?: string): void {
  if (!enabled()) return;
  const full = isFull();
  console.log(`[上下文] ${label} · 共 ${messages.length} 条`);
  messages.forEach((m, i) => {
    if (m.tool_calls?.length) {
      const names = m.tool_calls.map(tc => tc.function?.name).join(', ');
      const extra = m.content ? ` + 正文「${preview(m.content, 40)}」` : '';
      console.log(`[上下文]   ${i + 1}. ${m.role} → tool_calls: ${names}${salvagedFromCalls(m.tool_calls) ? ' [抢救]' : ''}${extra}`);
      return;
    }
    const c = m.content ?? '';
    const tag = m.tool_call_id ? `tool(id=${m.tool_call_id})` : m.role;
    console.log(`[上下文]   ${i + 1}. ${tag} · ${c.length}字 · ${full ? c : preview(c, 80)}`);
  });

  void sinkContext(label, messages, turnType, streamKey);
}

/** 模型这一步的决策：调工具（名+参数，含抢救标记）/ 结束直接作答。 */
export function traceModelDecision(round: ChatResult): void {
  if (!enabled()) return;
  const toolNames = round.toolCalls?.map(call => call.function?.name ?? 'unknown') ?? [];
  void sinkDecision(
    toolNames.some(name => ['search_books', 'read_section', 'web_search', 'read_webpage'].includes(name))
      ? 'research'
      : 'probe',
    round.finishReason || 'unknown',
    toolNames,
  );
  if (round.finishReason === 'tool_calls' && round.toolCalls?.length) {
    if (isSalvaged(round)) {
      console.log(`[抢救] 检测到 DSML 泄漏已被抢救为工具调用（id=dsml-salvaged-*）——模型本想调工具却写成了乱码标记`);
    }
    round.toolCalls.forEach(tc => {
      console.log(`[模型决策] 调用 ${tc.function?.name} · 参数 ${preview(tc.function?.arguments ?? '', isFull() ? 400 : 120)}`);
    });
  } else {
    console.log(`[模型决策] 结束（finishReason=${round.finishReason || '空'}）→ 输出正文，不调工具`);
  }
}

/** routeSearch 判定 + 为什么（把 crossBook/target 与判据 multiBook/focus/book参数一起亮出来）。 */
export function traceRoute(
  ctx: BookContext,
  bookIds: string[] | undefined,
  route: { crossBook: boolean; targetBookIds: string[] },
): void {
  if (!enabled()) return;
  const scope = ctx.scope;
  const multiBook = !!scope && scope.books.length > 1;
  let why: string;
  if (route.crossBook) why = '多书主题且无 focus / 全部 book_ids 无效 → 跨全主题检索';
  else if (multiBook && bookIds && bookIds.length > 0) why = `多书 + 指定 book_ids → 检索这些书`;
  else if (multiBook && scope!.focusBookId) why = '多书 + 有 focus → 锚定在读那本';
  else if (multiBook) why = '多书但无 book_ids → 落锚点书';
  else why = '单书 / 无 scope → 锚点书';
  const targetNames = route.targetBookIds.map(id => `《${titleOf(ctx, id)}》`).join(' + ');
  console.log(`[路由] ${route.crossBook ? '跨书检索' : '单书检索'} → targets=${targetNames}`);
  console.log(`[路由]   因为：${why}｜判据 multiBook=${multiBook} · focusBookId=${scope?.focusBookId ?? 'null'} · book_ids=${bookIds?.length ?? 0}项`);
  // fire-and-forget sink（不阻塞主循环）
  void sinkRoute(route.crossBook, route.targetBookIds[0]);
}

/** 一次检索的 query / 命中数 / 每段相似度分数 + chunk + 来源书。BEV-328：支持精排分数和语言检测。零命中显式警示。BEV-317 D2-②：支持 round 参数 */
export function traceRetrieval(query: string, hits: SemanticSearchHit[], crossBook: boolean, round?: number, queryLang?: string, rerankDegraded?: boolean, filteredCount?: number): void {
  if (!enabled()) return;
  const scoreLabel = hits.some(h => h.rerankScore !== undefined) ? '精排' : '相似度';
  const filterStr = filteredCount !== undefined && filteredCount > 0 ? ` · 低分过滤 ${filteredCount} 段` : '';
  console.log(`[检索] query「${preview(query, 120)}」· ${crossBook ? '跨书' : '单书'} · 命中 ${hits.length} 段${filterStr}`);
  if (hits.length === 0) {
    console.log('[检索]   ⚠ 零命中——没检索到 / 书未建向量索引 / 无 siliconflow key（此时 agent 只能空答）');
    // fire-and-forget sink（即使零命中也记录）
    void sinkRetrieval(query, hits, crossBook, round, queryLang, rerankDegraded, filteredCount);
    return;
  }
  const textLen = isFull() ? 200 : 50;
  hits.forEach((h, i) => {
    const score = h.rerankScore !== undefined ? h.rerankScore : h.score;
    console.log(`[检索]   #${i + 1} ${scoreLabel}=${score.toFixed(4)} · chunk=${h.chunk.id} · book=${h.chunk.bookId} · ${preview(h.chunk.text, textLen)}`);
  });
  // fire-and-forget sink（不阻塞主循环）
  void sinkRetrieval(query, hits, crossBook, round, queryLang, rerankDegraded, filteredCount);
}

/**
 * P1-3b：检索管线紧凑候选谱系落盘——挂在 pipeline.ts 的 onPipelineTrace 回调上，
 * 与 traceRetrieval（kind='retrieval'，有 preview 正文）互补，产出 kind='retrieval_pipeline'
 * 事件（无正文，只有 vectorRank/bm25Rank/rrfScore/fusedRank/rerankScore/matchedBy 等数字归因，
 * 降级/异常/空结果也会触发）。console 侧不重复刷屏，只在降级时提示一行，正文诊断走文件落盘。
 */
export function traceRetrievalPipeline(trace: RetrievalPipelineTrace): void {
  if (!enabled()) return;
  if (trace.degraded) {
    console.log(`[检索管线] ⚠ 降级（${trace.degradedReason ?? '未知原因'}）· 候选池 ${trace.pool.length}/${trace.poolTotal}`);
  }
  void sinkRetrievalPipeline(trace);
}

/** 工具返回给模型的内容（前 200 字）。 */
export function traceToolReturn(name: string, text: string): void {
  if (!enabled()) return;
  console.log(`[工具返回] ${name || '未知工具'} → ${preview(text, 200)}`);
}

/** 工具环第 n 圈分隔符。 */
export function traceRoundSep(n: number): void {
  if (!enabled()) return;
  console.log(`──────── 工具环 · 第 ${n} 圈 ────────`);
  void sinkResearchRound(n);
}

/** 循环退出原因（答完满意 / 已上屏正文 / 撞上限报错 / 无工具直接作答）——诊断「浅答」最直接的信号。 */
export function traceExit(reason: string): void {
  if (!enabled()) return;
  console.log(`[退出] ${reason}`);
  // fire-and-forget sink（不阻塞主循环）
  void sinkExit(reason);
}

/** 最终输出（前 120 字 / full 完整）。 */
export function traceFinalOutput(content: string): void {
  if (!enabled()) return;
  console.log(`[最终输出] ${isFull() ? content : preview(content, 120)}`);
  // fire-and-forget sink（不阻塞主循环）
  void sinkFinal(content);
}

/**
 * token 用量（provider 返回的 usage；流式需 stream_options.include_usage 支持，缺省不打）。
 * model（可选，BEV-378）：调用实际所用模型名（TASK_MODELS 解析结果），供仪表盘按 label 分
 * model 对比提档前后指标；console 人读通道不展示，只落盘。
 */
export function traceUsage(label: string, usage: LlmUsage | undefined, model?: string): void {
  if (!enabled() || !usage) return;
  console.log(`[token] ${label}: prompt=${usage.promptTokens} · completion=${usage.completionTokens} · total=${usage.totalTokens}`);
  void sinkUsage(phaseForLabel(label), label, usage, model);
}

/** 某阶段耗时（毫秒）。 */
export function traceTiming(label: string, ms: number): void {
  if (!enabled()) return;
  console.log(`[耗时] ${label}: ${Math.round(ms)}ms`);
  void sinkTiming(phaseForLabel(label), label, ms);
}

/**
 * BEV-368：模型调用输出侧打点（正文 + toolCalls），与 traceContext 的输入侧对称——
 * traceContext 只打了"喂给模型什么"，这里补"模型吐回了什么"，V2 研究环/作答链每次
 * withLlmTrace 包裹的调用都会经过，不限于某一个 phase。
 */
export function traceLlmOutput(label: string, result: ChatResult): void {
  if (!enabled()) return;
  const bodySegment = result.content
    ? `正文 ${result.content.length}字「${preview(result.content, 300)}」`
    : '无正文';
  const toolsSegment = result.toolCalls && result.toolCalls.length > 0
    ? ` · toolCalls: ${result.toolCalls.map(tc => `${tc.function.name}(${preview(tc.function.arguments, 120)})`).join(', ')}`
    : '';
  console.log(`[模型输出] ${label} · ${bodySegment}${toolsSegment}`);
  void sinkLlmOutput(
    phaseForLabel(label),
    label,
    result.content,
    result.toolCalls?.map(tc => ({ name: tc.function.name, arguments: tc.function.arguments })),
    result.finishReason,
  );
}

/** BEV-304 引用逐字校验门：验真结果统计（已验证/未验证/无效编号）。 */
export function traceCitationVerification(verified: number, unverified: number, invalid: number): void {
  if (!enabled()) return;
  const total = verified + unverified + invalid;
  if (total === 0) return; // 无引用不刷屏
  const stats = [
    verified > 0 ? `✓ 已验证 ${verified} 条` : null,
    unverified > 0 ? `✗ 未验证 ${unverified} 条（编造/改写）` : null,
    invalid > 0 ? `⊘ 无效 ${invalid} 条（越界/残缺）` : null,
  ].filter(Boolean).join(' · ');
  console.log(`[引用校验] 共 ${total} 处标记 · ${stats}`);
}

/** BEV-324 S6-③ / BEV-326 S8：守门信号全量记录（结构判据），增加首轮/追问分类。 */
export function traceGate(signals: GateSignals, where: 'direct' | 'answer', turnType: 'first' | 'followup'): void {
  if (!enabled()) return;
  const status = signals.wouldIntercept ? '🚫 拦截' : '✓ 放行';
  const reason = signals.invalidEIds.length > 0
    ? `编造编号[${signals.invalidEIds.join(',')}]`
    : signals.validEIds.length > 0
    ? `有效E背书[${signals.validEIds.join(',')}]`
    : signals.searchedThisTurn
    ? '本轮检索'
    : signals.hasJudgment
    ? '四类声明'
    : '裸答/无背书';
  console.log(`[守门] ${status} · 位置=${where} · ${reason} · 搜索=${signals.searchedThisTurn} · ${turnType}`);
  // fire-and-forget sink（不阻塞主循环）
  void sinkGate(
    where,
    signals.wouldIntercept,
    turnType,
    signals.validEIds.length,
    signals.wouldIntercept,
    signals.searchedThisTurn,
  );
}

/** BEV-326 S8：段校验事件——每段蕴含校验后落。 */
export function traceVerify(
  turnType: 'first' | 'followup',
  segKey: string,
  supported: number,
  partial: number,
  unsupported: number,
  action: 'pass' | 'rewrite' | 'delete' | 'fallback',
): void {
  if (!enabled()) return;
  const total = supported + partial + unsupported;
  const failedRate = total > 0 ? (((partial + unsupported) / total) * 100).toFixed(0) : '0';
  console.log(`[校验] ${turnType} · 段${segKey} · ${supported}✓ ${partial}⚠ ${unsupported}✗ (失败率${failedRate}%) → ${action}`);
  void sinkVerify(turnType, segKey, supported, partial, unsupported, action);
}

/** BEV-326 S8：作答汇总——answerPhase 结束落。 */
export function traceAnswerSummary(
  turnType: 'first' | 'followup',
  totalClaims: number,
  deletedClaims: number,
  rewrittenSegs: number,
  segmentCount: number,
): void {
  if (!enabled()) return;
  const deleteRate = totalClaims > 0 ? (((deletedClaims / totalClaims) * 100).toFixed(1)) : '0.0';
  console.log(`[作答汇总] ${turnType} · ${segmentCount}段 · ${totalClaims}claim · 删除${deletedClaims}(${deleteRate}%) · 重写${rewrittenSegs}段`);
  void sinkAnswerSummary(turnType, totalClaims, deletedClaims, rewrittenSegs, segmentCount);
}

/** BEV-326 S8：研究环退出闸门打回。 */
export function traceExitBounce(turnType: 'first' | 'followup', openQIds: string[]): void {
  if (!enabled()) return;
  console.log(`[研究退出闸门] ${turnType} · 未闭合问题：${openQIds.join(',')}`);
  void sinkExitBounce(turnType, openQIds);
}

/** BEV-322 S5-④：登记调用结果统计（accepted/duplicates/rejected/demoted）。BEV-317 D2-②：支持 questions 参数 */
export function traceRegister(
  round: number,
  accepted: number,
  duplicates: number,
  rejected: number,
  demoted: string[],
  questions?: Array<{ id: string; text: string; status: string; missing?: string }>,
): void {
  if (!enabled()) return;
  const parts = [
    accepted > 0 ? `✓ 接受 ${accepted} 条` : null,
    duplicates > 0 ? `〜 重复 ${duplicates} 条` : null,
    rejected > 0 ? `✗ 拒绝 ${rejected} 条` : null,
    demoted.length > 0 ? `↓ 降级 ${demoted.length} 个 Q (${demoted.join(',')})` : null,
  ].filter(Boolean);
  console.log(`[登记第 ${round} 圈] ${parts.join(' · ')}`);
  if (questions && questions.length > 0) {
    void tracePlan(round, questions);
  }
}

/** BEV-322 S5-④：研究环出口记录（终止原因/轮数/token/证据数/充分性）。 */
export function traceLedgerExit(
  reason: string,
  rounds: number,
  usedTokens: number,
  evidenceCount: number,
  sufficiencyLevel: string,
): void {
  if (!enabled()) return;
  console.log(
    `[账本出口] 原因=${reason} · 研究轮=${rounds} · token=${usedTokens} · 证据数=${evidenceCount} · 充分性=${sufficiencyLevel}`,
  );
  void sinkEvidenceSummary(reason, rounds, usedTokens, evidenceCount, sufficiencyLevel);
}

/** BEV-317 D2-②：拆解清单落盘 */
export function tracePlan(
  round: number,
  questions: Array<{ id: string; text: string; status: string; missing?: string }>,
): void {
  if (!enabled()) return;
  const parts = questions.map((q) => `${q.id}[${q.status}] ${preview(q.text, 50)}`);
  console.log(`[拆解第 ${round} 圈] ${parts.join(' | ')}`);
  void sinkPlan(round, questions);
}

/** BEV-317 D2-②：read_section 工具行动落盘 */
export function traceAction(tool: string, round: number, argsSummary: string, resultText: string): void {
  if (!enabled()) return;
  console.log(`[行动第 ${round} 圈] ${tool} · 参数=${argsSummary} · 结果 ${resultText.length} 字`);
  void sinkAction(tool, round, argsSummary, resultText);
}

/** BEV-329：联网搜索 trace */
export function traceWebSearch(opts: {
  query: string;
  provider: 'tavily' | 'bocha' | 'unavailable';
  fallbackTriggered: boolean;
  preRerankCount: number;
  afterRerankCount: number;
  filteredCount: number;
  isWeakHit: boolean;
  unavailable?: boolean;
  freshness?: string;
  retriedWithoutFreshness?: boolean;
  round?: number;
}): void {
  if (!enabled()) return;
  const fallbackLabel = opts.fallbackTriggered ? '(含fallback)' : '';
  const weakLabel = opts.isWeakHit ? '⚠弱命中' : '';
  const filterStr = opts.filteredCount > 0 ? ` · 低分过滤${opts.filteredCount}条` : '';
  const freshLabel = opts.freshness ? ` · freshness=${opts.freshness}${opts.retriedWithoutFreshness ? '(已降级重试)' : ''}` : '';
  const unavailLabel = opts.unavailable ? ' · ❌不可用(两家均空)' : '';
  console.log(
    `[联网第${opts.round ?? '?'}] ${opts.provider}${fallbackLabel} · query「${preview(opts.query, 80)}」` +
    ` · 命中${opts.afterRerankCount}条${filterStr}${freshLabel}${unavailLabel} ${weakLabel}`,
  );
  // 落盘到 sink
  void sinkWebSearch(opts.query, opts.provider, opts.afterRerankCount, opts.isWeakHit, opts.round);
}

/** BEV-329：网页读取 trace */
export function traceWebRead(opts: { url: string; contentLength: number; truncated: boolean; round?: number }): void {
  if (!enabled()) return;
  const truncLabel = opts.truncated ? '(已截断)' : '';
  console.log(`[网页第${opts.round ?? '?'}] ${preview(opts.url, 80)} · ${opts.contentLength}字${truncLabel}`);
  // 落盘到 sink
  void sinkWebRead(opts.url, opts.contentLength, opts.truncated, opts.round);
}

/** BEV-329：升级链 trace */
export function traceEscalation(opts: {
  trigger: 'book_weak_escalate' | 'web_unavailable' | 'web_weak_exhausted';
  qIds?: string[];
  round?: number;
}): void {
  if (!enabled()) return;
  const triggerLabel =
    opts.trigger === 'book_weak_escalate'
      ? '📚→🌐'
      : opts.trigger === 'web_unavailable'
        ? '⚠️web不可用'
        : '🌐连续无结果';
  const qLabel = opts.qIds?.length ? ` · q_ids=${opts.qIds.join(',')}` : '';
  console.log(`[升级${opts.round ?? '?'}] ${triggerLabel}${qLabel}`);
  // 落盘到 sink
  void sinkEscalation(opts.trigger, opts.qIds, opts.round);
}
