/**
 * appEntry.ts — Agent V2 的应用侧入口（BEV-366 默认链路切换）
 *
 * 对外提供与 V1 `sendMessage` 同形的 `sendMessageV2`：useChatStream 按开关二选一，
 * UI 的流式回调 / 停止 / 重新回答 / 落库逻辑零改动。
 *
 * 职责边界：
 *  - 组装生产 services（SqlAgentRepository + agent driver + trace sink）；
 *  - 把用户消息冻结成 FrozenTask（焦点在发送时冻结，见 protocol/shared.ts AgentRequest.focus）；
 *  - 把 AgentRuntimeEvent 翻译成 V1 回调（onToolCall/onToken/onDone/onError）；
 *
 * BEV-379：V1 链路已退役删除，V2 是唯一生产链路；原 localStorage['agent.chain'] /
 * window.__agentChain 开发开关一并移除。
 *
 * 流式（agent 硬切后）：终局轮答案由 agent 循环经 answer_stream 事件逐段外流，onToken 边收边渲染；
 * deliverFinal 交付的是同一份正文的落库版。
 *
 * 引用交付（BEV-366）：FinalAnswer.evidence（按角标顺序的已用证据）在 deliverFinal 里
 * 翻译成 V1 Citation / WebCitation，经 callbacks.onCitations 交给 UI——正文 [C n] 角标、
 * 底部 CitationList、CFI 跳转全部复用 V1 渲染链路。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  bookRef,
  chapterRef,
  parseRef,
  topicRef,
  type AgentRuntimeEvent,
  type Evidence,
  type FinalAnswer,
  type FrozenTask,
  type AgentExtraction,
  type AgentFocus,
} from './protocol';
import { SqlAgentRepository, agentDb } from './persistence';
import {
  createConversation,
  deleteConversation,
  loadMessageScopes,
  loadRecentTurns,
  saveMessage as saveAgentTurn,
} from './persistence/conversationStore';
import { stampAssistantScope } from './assistantScope';
import {
  loadRollingSummary,
  markSummaryFailed,
  saveRollingSummary,
} from './persistence/summaryStore';
import { createProductionAgentDriver } from './appEntryV2Assembly';
import { startAgentTask, type AgentController } from './controller';
import {
  createDefaultGenerator,
  maintainRollingSummary,
  recordTrustedPriorAnswer,
  recordSummaryFailureDetail,
  recordSummaryMaintenanceResult,
} from './summary';
import {
  AgentV2TraceEventSink,
  traceV2TurnStart,
  withV2SummaryTraceCorrelation,
  type TurnCorrelation,
} from './traceAdapter';
import { attachTerminalFallback } from './terminalFallback';
import type { AgentEventSink, AgentRepository, AgentWorkflowServices } from './services';
import type { AgentProgressEvent, BookContext, Citation, SendMessageCallbacks } from '../aiChatService';
import type { WebCitation } from '../citationLocator';
import { activeConversationKey } from '../conversationKey';
import { touchSession } from './persistence/sessionStore';
import { environmentTagOf } from './conversationEnv';
import { taskContractFor } from './agent/taskContract';
import {
  FETCH_URL,
  FIND_BOOKS,
  IMPORT_TO_BOOKSHELF,
  READ_CONVERSATION,
  READ_EVIDENCE,
  READ_OUTLINE,
  SEARCH_BOOK,
  SEARCH_WEB,
  SUBMIT_CANVAS_CHANGE_PLAN,
  WRITE_ARTICLE,
} from './agent/tools';

// ── FrozenTask 组装 ──────────────────────────────────────────────────────────

function focusFor(bookCtx: BookContext, quotedText: string | null): AgentFocus {
  const focus: AgentFocus = {};
  // 主题工作台入口（有 scope）下，bookCtx.bookId 是代码兜底选出的锚点书（chatBook =
  // openBookId ?? memberBooks[0]），不代表用户真的在读这本书——不冻结 currentBook/
  // currentChapter，让模型如实看到「本轮没有当前书」，需要时走 clarify 问用户。
  // 单书阅读器入口（无 scope）下这本书是真信号，照旧冻结。
  // 书架页入口（全局助手浮层）：无 scope 也无锚点书，bookId 是空串——此时不得造出
  // 'book:' 这样的脏 ref 冻结进焦点，否则模型会拿着一个不存在的资源去检索。
  if (!bookCtx.scope && bookCtx.bookId) {
    focus.currentBook = { ref: bookRef(bookCtx.bookId), label: `《${bookCtx.title}》` };
    if (bookCtx.currentChapter) {
      focus.currentChapter = {
        ref: chapterRef(bookCtx.bookId, bookCtx.currentChapter),
        label: bookCtx.currentChapter,
      };
    }
  }
  if (bookCtx.scope) {
    // ref 带稳定 id、label 带展示名（仓库既有约定）。这里的 id 是**研究主题**（projects.id，
    // 画布工作台的那一行），不是书架分类标签 topics.id——两张表同名不同物，别按名字联想。
    // 曾经 ref 里塞的是 topicName，下游拿它去取值域（id 集合）里比恒不命中，
    // 环境指代的主题分支永远走不到，主题范围解析在生产上从没生效过。
    focus.currentTopic = {
      ref: topicRef(bookCtx.scope.projectId),
      label: bookCtx.scope.topicName,
    };
    focus.mentionedResources = bookCtx.scope.books.map(book => ({
      ref: bookRef(book.id),
      label: `《${book.title}》`,
    }));
    // 画布上正打开的那本书：只作环境线索（「用户在哪」），不冻结成 currentBook——
    // 后者会被任务契约当作 current_book，等于替模型把范围定死。
    const openBook = bookCtx.scope.focusBookId
      ? bookCtx.scope.books.find(book => book.id === bookCtx.scope!.focusBookId)
      : undefined;
    if (openBook) {
      focus.openBook = { ref: bookRef(openBook.id), label: `《${openBook.title}》` };
    }
  }
  if (quotedText) {
    // 选区焦点：preview 存全量正文，供 agent 理解本轮引用对象。
    // sourceBook 用 bookCtx.bookId：选区产生的前提是 readerOpen && openBookId 指向这本书，
    // 当前唯一能产出 quotedText 的入口（单书阅读器）里 bookCtx.bookId 本就是那本书。
    focus.selection = {
      ref: `selection:${crypto.randomUUID()}`,
      label: '引用选区',
      preview: quotedText,
      sourceBook: { ref: bookRef(bookCtx.bookId), label: `《${bookCtx.title}》` },
    };
  }
  return focus;
}

/** V1 入口把 [引用] 前缀拼进 userContent；这里拆回「选区 + 问题」供焦点冻结 */
function splitQuoted(userContent: string): { question: string; quoted: string | null } {
  const match = /^\[引用\] ([\s\S]*?)\n\n([\s\S]*)$/.exec(userContent);
  if (!match) return { question: userContent, quoted: null };
  return { question: match[2], quoted: match[1] };
}

function buildFrozenTask(
  bookCtx: BookContext,
  userContent: string,
  userMessageId: string,
  origin?: 'eval',
  // 点击「提炼到画布」冻结的载荷（大纲 2.0 · PRD 13.3）：目标主题与消息范围在这一刻定死，
  // 随 request 落库，后续轮次与崩溃重放读回来的都是同一份
  extraction?: AgentExtraction,
): FrozenTask {
  const taskId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const { question, quoted } = splitQuoted(userContent);
  const focus = focusFor(bookCtx, quoted);
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId,
    runId,
    createdAt,
    request: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      requestId: crypto.randomUUID(),
      // BEV-368：会话键与 ChatPanel 历史层（ai_conversations）共用同一份，两入口
      // （深入研究 / 单书卡片）看到同一份会话；多 Session 后它是当前选中的 Session id。
      conversationId: activeConversationKey(),
      userMessage: question,
      runId,
      createdAt,
      focus,
      userMessageId,
      origin,
      ...(extraction ? { extraction } : {}),
    },
    contract: taskContractFor(question, focus),
  };
}

// ── 事件 → V1 回调翻译 ───────────────────────────────────────────────────────

/**
 * FinalAnswer.evidence → V1 引用对象。编号 = 数组下标 + 1，与正文 [C n] 角标对齐
 * （renderAnswer 按同一顺序编号）。书籍证据的 CFI 直接来自检索命中，恒 trusted；
 * 网页证据进 WebCitation（点击开外链）。
 *
 * 导出供 Agent Lab 的三态面板复用：Lab 要展示「UI 层再剥一层之后还剩几个角标」，剥法必须
 * 是用户那条路上的真转换，另写一份近似的就失去了对拍的意义。纯函数，无 IO。
 */
export function buildV1Citations(evidence: Evidence[]): { citations: Citation[]; webCitations: WebCitation[] } {
  const citations: Citation[] = [];
  const webCitations: WebCitation[] = [];
  evidence.forEach((item, index) => {
    const no = index + 1;
    if (item.sourceType === 'book') {
      citations.push({
        no,
        chunkIndex: no,
        quote: item.quote,
        text: item.quote,
        jumpCfi: item.locator.cfiStart,
        // 句级高亮需要句子表数据（V1 由 citationLocator 归因）；V2 先只跳不亮，避免无效 CFI 高亮报错
        highlightCfis: [],
        bookId: parseRef(item.bookRef)?.id,
        bookTitle: item.bookTitle,
        trust: 'trusted',
      });
    } else {
      webCitations.push({
        id: no,
        url: item.url,
        pageTitle: item.title,
        publishedAt: item.publishedAt,
        fetchedAt: item.accessedAt,
        quote: item.excerpt ?? '',
      });
    }
  });
  return { citations, webCitations };
}

/** 供 appResume.ts（P2-7 断点恢复编排）复用，落库文案须与交付给 UI 的同源，不重复定义 */
export function blockedMessage(event: Extract<AgentRuntimeEvent, { type: 'task_blocked' }>): string {
  const retry = event.blocked.retryable ? '\n\n可点击「重新回答」重试。' : '';
  return `本次研究受阻，无法交付可靠回答。\n\n原因：${event.blocked.message}${retry}`;
}

export function failedMessage(event: Extract<AgentRuntimeEvent, { type: 'task_failed' }>): string {
  return `本次回答失败：${event.failure.message}`;
}

export const CANCELLED_MESSAGE = '本次任务已取消。';

/**
 * research_* 事件里 tool 字段的中文展示名；未知 tool 原样透传（BEV-P0-1）。
 *
 * 键必须是**模型工具名**（tools.ts 的常量），不是登记簿里的名字：事件的 tool 字段一路来自
 * `onToolStarted(name)` 与驱动器的 tool_result，两处给的都是模型面那套名字。曾经这里写的是
 * 登记簿名（search_books / read_page），结果除「联网搜索」外全部漏成英文原名上屏。
 */
const TOOL_LABELS: Record<string, string> = {
  [SEARCH_BOOK]: '检索书内',
  [FIND_BOOKS]: '查找书架',
  [SEARCH_WEB]: '联网搜索',
  [FETCH_URL]: '读取网页',
  [READ_CONVERSATION]: '回查对话记录',
  [READ_EVIDENCE]: '回看检索原文',
  [IMPORT_TO_BOOKSHELF]: '正在导入',
  [READ_OUTLINE]: '正在整理大纲',
  [SUBMIT_CANVAS_CHANGE_PLAN]: '正在提交大纲变更',
  [WRITE_ARTICLE]: '生成文章',
};

/**
 * 大纲三件工具：同属「在用户的大纲上干活」，过程卡把它们归成同一类措辞。
 * 生成文章一并归此——它同样不产证据，按「命中 N 条」去说等于每次都报「未获结果」。
 */
const OUTLINE_TOOLS: ReadonlySet<string> = new Set([READ_OUTLINE, SUBMIT_CANVAS_CHANGE_PLAN, WRITE_ARTICLE]);

/**
 * 工具的语义类别：过程卡靠它选措辞（检索类说「N 次」，导入类说「N 项」，大纲类说「整理大纲」）。
 * 会话回查 / 原文回读归入 retrieval——它们同属「取材料」，与导入、写大纲这类写动作不是一回事。
 */
function toolKindOf(tool: string): 'retrieval' | 'import' | 'outline' {
  if (tool === IMPORT_TO_BOOKSHELF) return 'import';
  if (OUTLINE_TOOLS.has(tool)) return 'outline';
  return 'retrieval';
}

/**
 * BEV-P0-1：把研究环发射的展示级 research_* 事件翻译成用户可读的中文进展文案。纯函数，
 * 不产生副作用，供 uiSink 转发给 callbacks.onProgress，也便于单测。非 research_* 事件
 * （以及 research_turn_violation 等非本次要展示的事件）一律返回 null。
 */
export function progressEventFrom(event: AgentRuntimeEvent): AgentProgressEvent | null {
  switch (event.type) {
    case 'research_loop_started':
      return { kind: 'loop_started', text: `开始研究：${event.scopeSummary}` };
    case 'research_scope_decided':
      return { kind: 'scope_decided', text: `本轮范围：${event.scopeSummary}` };
    case 'research_turn_started':
      return { kind: 'turn_started', text: `研究第 ${event.turnIndex + 1} 轮` };
    case 'research_tool_started': {
      const label = TOOL_LABELS[event.tool] ?? event.tool;
      const text = event.summary ? `${label}「${event.summary}」` : label;
      return { kind: 'tool_started', text, toolKind: toolKindOf(event.tool) };
    }
    case 'research_tool_finished': {
      // 导入不产证据，按「命中 N 条」的口径去说等于每次都报「未获结果」——它的结果由紧随其后的
      // books_imported 事件与模型的汇总承担，这里只报一句「跑完了」
      if (event.tool === IMPORT_TO_BOOKSHELF) {
        return { kind: 'tool_finished', text: '导入处理完成', toolKind: 'import' };
      }
      // 大纲三件同理：读大纲、提交计划、生成文章都不产证据，「命中 N 条」对它们没有意义。
      // 提交那一句只说「处理完成」——写没写进去要看回执（可能整批驳回或转待确认），
      // 过程卡在这里替它说成「已写入」就是一句用户看得见的谎
      if (OUTLINE_TOOLS.has(event.tool)) {
        const text = event.tool === READ_OUTLINE
          ? '大纲结构已读取'
          : event.tool === WRITE_ARTICLE ? '文章已生成' : '大纲变更处理完成';
        return { kind: 'tool_finished', text, toolKind: 'outline' };
      }
      const ok = (event.status === 'ok' || event.status === 'empty') && !!event.hits;
      const text = event.summary
        ? (ok ? `「${event.summary}」命中 ${event.hits} 条` : `「${event.summary}」未获结果`)
        : (ok ? `命中 ${event.hits} 条` : '未获结果');
      return { kind: 'tool_finished', text, toolKind: toolKindOf(event.tool) };
    }
    case 'books_imported':
      return {
        kind: 'books_imported',
        text: `已处理 ${event.processed} 项`,
        books: event.books,
        processed: event.processed,
      };
    case 'outline_changed':
      // 文案只报「有没有等确认的」这一件事：改了什么由结果卡自己说，措辞不在这里重复一遍
      return {
        kind: 'outline_changed',
        text: event.change.status === 'awaiting_confirm'
          ? `${event.change.items.length} 项变更等待确认`
          : `已更新大纲 ${event.change.items.length} 项`,
        outlineChange: event.change,
      };
    case 'research_forced_closure':
      return { kind: 'forced_closure', text: '整理已有材料，准备作答' };
    case 'research_answer_pending':
      return { kind: 'answer_pending', text: '撰写回答中' };
    default:
      return null;
  }
}

/**
 * 终态事件缺失兜底（发现1/3/6）专用文案：这条路径触发时事件本身从未到达，拿不到真实
 * 失败原因，但仍要给 UI 与记忆一个明确的终态说明——避免下一轮看到悬空对话。
 * 与 CANCELLED_MESSAGE 同款处理：appResume.ts 复用同一份文案，两条兜底路径措辞一致。
 */
export const TERMINAL_FALLBACK_FAILED_MESSAGE = '任务已失败（终态事件缺失）';

/**
 * fire-and-forget 触发一次滚动摘要维护（P1-6）：只在 assistant turn 真正落库成功后调用——
 * 落库失败时近期原文未包含本轮回答，此时维护没有意义。绝不 await：`maintainRollingSummary`
 * 内部已捕获全部失败并落 failed 状态，不会抛出，但仍保留摘要维护绝不阻塞交付的底线。
 * blocked/failed/cancelled 三个终态不触发——失败轮不值得再花一次模型调用去摘要。
 * 供 appResume.ts 复用——恢复路径同样在 completed/partial 落库后触发摘要维护。
 * 维护结果上报 summaryHealth（P1-4 降级信号）。
 */
export function triggerSummaryMaintenance(conversationId: string, correlation: TurnCorrelation): void {
  void withV2SummaryTraceCorrelation(correlation, () => maintainRollingSummary(conversationId, {
    loadRecentTurns,
    loadRollingSummary,
    saveRollingSummary,
    // 新条目的范围盖章（§4.2）：范围挂在消息上，按 sourceMessageId 回查
    loadMessageScopes,
    // UPSERT 版（A3-c）：新会话首次维护就失败时也能落下 failed 行，不再是空操作
    markSummaryFailed,
    generate: createDefaultGenerator(),
    onFailure: (e) => recordSummaryFailureDetail(conversationId, e),
  })).then(result => recordSummaryMaintenanceResult(conversationId, result));
}

/**
 * UI「删除对话」的 agent 侧入口（A2 删除口径统一）：连删 agent 侧全部派生数据
 * （agent_messages + 滚动摘要 + 证据 / 研究会话 / task 侧终态等，见 conversationStore.deleteConversation）。
 *
 * 存在的理由：V1 的 `clearConversation` 只清 `ai_conversations`，agent 侧记忆原样保留并
 * 继续注入 agent——用户「删了对话」，下一轮模型却还记得，这是删除口径不一致。
 *
 * 守卫口径：agentDb 不可用（非 Tauri 环境）时静默 no-op，与 V1 clearConversation 的
 * isTauri 守卫对齐——此时本就无库可删，不该把浏览器预览环境的正常状态报成删除失败。
 * 不可直连 conversationStore.deleteConversation：其内部 requireAgentDb 在非 Tauri 环境会抛错。
 * DB 可用但删除失败时抛出，调用方据此不清 UI（与 clearConversation 同口径）。
 */
export async function deleteAgentConversation(conversationId: string): Promise<void> {
  const db = await agentDb();
  if (!db) return;
  await deleteConversation(conversationId);
}

/**
 * 生产 services 装配（硬切阶段 4：investigate 分支的研究 + 作答收窄为单个 agentDriver）。
 * 抽成独立函数供 appResume.ts（P2-7 断点恢复编排）复用——恢复路径与 sendMessageV2 需要
 * 同款生产装配，两处各写一份会漂移。
 *
 * 生产链路只装配一段 agent loop；用户问题和发送时焦点由 FrozenTask 直接冻结。
 */
export function buildProductionServices(
  repository: AgentRepository,
  eventSink: AgentEventSink,
): AgentWorkflowServices {
  return {
    repository,
    eventSink,
    agentDriver: createProductionAgentDriver(),
  };
}

export interface SendMessageV2Options {
  signal?: AbortSignal;
  /** 评测隔离：不写入用户会话记忆（agent_messages）。缺省写入。 */
  persistTurns?: boolean;
  /**
   * 本轮问答落 `agent_messages` 时使用的 id 对。缺省各自随机生成一次性 id；
   * useChatStream「重新回答」传上一轮的同一对 id——user 内容覆盖为同值（幂等），
   * assistant 覆盖为新回答，避免 saveMessage 的按 id upsert 之外重复累积消息。
   */
  turnIds?: { user: string; assistant: string };
  /**
   * 任务来源标记。评测 Runner 传入,标记任务来源,使启动断点恢复跳过续跑（见 appResume.ts）。
   */
  origin?: 'eval';
  /**
   * 点击「提炼到画布」入口冻结的提炼载荷（大纲 2.0）：目标主题 + 消息范围 + 用户补充要求。
   * 对话入口不给——那条路上范围由模型在循环内自己圈（PRD 13.3）。
   */
  extraction?: AgentExtraction;
}

/**
 * 与 V1 `sendMessage(bookCtx, history, userContent, callbacks, opts)` 同形。
 * history 参数保留签名兼容但不使用——V2 的会话记忆由仓库层（agent_messages +
 * 滚动摘要）在探测环内部加载，不吃调用方拼的明文历史。
 */
export async function sendMessageV2(
  bookCtx: BookContext,
  _history: unknown[],
  userContent: string,
  callbacks: SendMessageCallbacks,
  opts: SendMessageV2Options = {},
): Promise<void> {
  const persistTurns = opts.persistTurns !== false;
  const turnIds = opts.turnIds ?? { user: crypto.randomUUID(), assistant: crypto.randomUUID() };
  const task = buildFrozenTask(bookCtx, userContent, turnIds.user, opts.origin, opts.extraction);
  // console 横幅 + turn_start 落盘（推进 turn 计数，后续事件都归属本 turn）；BEV-368：
  // 顺带落基础关联（conversationId/taskId/runId），供平台按对话查询日常对话 trace。
  traceV2TurnStart(task.request.userMessage, {
    conversationId: task.request.conversationId,
    taskId: task.taskId,
    runId: task.runId,
  });
  const repository = new SqlAgentRepository();

  let controller: AgentController | null = null;
  let settled = false;

  await new Promise<void>((resolve) => {
    const settle = (fn?: () => void) => {
      if (settled) return;
      settled = true;
      fn?.();
      // stop() 放到微任务：终止事件仍在 actor 回调栈上，同步 stop 会打断 xstate 收尾
      queueMicrotask(() => controller?.stop());
      resolve();
    };

    const deliverFinal = async () => {
      try {
        // 终止事件由 persistTerminalState 在 saveTerminalState 之后发出，此时 outputRef 已落库
        const terminal = await repository.loadTerminalState(task.taskId);
        const operation = terminal?.outputRef
          ? await repository.loadOperation(terminal.outputRef)
          : null;
        const final = operation?.result as FinalAnswer | undefined;
        if (!final?.body) {
          settle(() => callbacks.onError(new Error('任务已完成但未找到最终回答（terminal.outputRef 缺失）')));
          return;
        }
        if (persistTurns) {
          let assistantSaved = true;
          await saveAgentTurn(
            task.request.conversationId,
            'assistant',
            final.body,
            turnIds.assistant,
            undefined,
            environmentTagOf(task.request.focus),
          ).catch(() => {
            // 记忆落库失败不阻断交付；探测环把「无记忆」当合法状态
            assistantSaved = false;
          });
          // 本轮范围盖到 assistant 消息上，并让可信旧答案继承同一份（P0-2）
          const scope = assistantSaved ? await stampAssistantScope(task, turnIds.assistant) : undefined;
          if (assistantSaved && terminal && operation) {
            const finalizedTask = await repository.loadTask(task.taskId);
            if (finalizedTask) {
              await recordTrustedPriorAnswer({
                store: { loadRollingSummary, saveRollingSummary },
                task: finalizedTask,
                terminal,
                operation,
                assistantMessageId: turnIds.assistant,
                ...(scope ? { scope } : {}),
              }).catch(error => {
                console.warn('[agentV2] 可信 prior answer 写入失败，降级为不复用:', error);
              });
            }
          }
          // assistant turn 真正落库成功后才触发摘要维护（P1-6）；落库失败时近期原文
          // 未含本轮回答，此时维护没有意义。blocked/failed/cancelled 终态不触发——见下方 persistThenSettle。
          if (assistantSaved) triggerSummaryMaintenance(task.request.conversationId, {
            conversationId: task.request.conversationId,
            taskId: task.taskId,
            runId: task.runId,
          });
        }
        const { citations, webCitations } = buildV1Citations(final.evidence ?? []);
        settle(() => {
          // 引用先于 onDone 交付：onDone 一到 UI 就装配消息，引用晚到会掉在装配之后
          if (citations.length > 0 || webCitations.length > 0) {
            callbacks.onCitations?.(citations, webCitations);
          }
          callbacks.onDone(final.body);
        });
      } catch (error) {
        // deliverFinal 由 `void deliverFinal()` 触发，任何未捕获的 rejection 都会变成孤儿
        // Promise（UI 收不到、也不会 resolve）——必须在这里兜住，否则任务永久挂起。
        settle(() => callbacks.onError(error instanceof Error ? error : new Error(String(error))));
      }
    };

    /**
     * blocked/cancelled/failed 三个终态：交付给 UI 的文案与落库的 assistant turn 同源
     * （问题4）——否则下一轮 agent 看到「用户问了、没有任何回应」的悬空对话。
     * 落库失败不阻断交付（同 deliverFinal 的 catch 口径）；assistant id 复用 turnIds.assistant，
     * 与 deliverFinal 的写入位置一致，「重新回答」重出时按 id upsert 覆盖。
     */
    const persistThenSettle = (assistantContent: string, after: () => void) => {
      void (async () => {
        if (persistTurns) {
          let saved = true;
          await saveAgentTurn(
            task.request.conversationId,
            'assistant',
            assistantContent,
            turnIds.assistant,
            undefined,
            environmentTagOf(task.request.focus),
          ).catch(() => {
            // 记忆落库失败不阻断交付
            saved = false;
          });
          // 终态说明同样盖本轮范围：它也是一条 assistant 消息，摘要照样可能引它
          if (saved) await stampAssistantScope(task, turnIds.assistant);
        }
        settle(after);
      })();
    };

    const uiSink: AgentEventSink = {
      emit: (event: AgentRuntimeEvent) => {
        if (settled) return;
        const progress = progressEventFrom(event);
        if (progress) callbacks.onProgress?.(progress);
        switch (event.type) {
          case 'phase_started':
            if (event.phase === 'research') callbacks.onToolCall();
            break;
          case 'research_progress':
            callbacks.onToolCall();
            break;
          case 'answer_stream':
            callbacks.onToken(event.chunk);
            break;
          case 'task_completed':
          case 'task_partial':
            void deliverFinal();
            break;
          case 'task_blocked': {
            const message = blockedMessage(event);
            persistThenSettle(message, () => callbacks.onDone(message));
            break;
          }
          case 'task_failed':
            persistThenSettle(failedMessage(event), () => callbacks.onError(new Error(event.failure.message)));
            break;
          case 'task_cancelled':
            // 用户主动取消。停止按钮路径：useChatStream 的 stop 闭包已置 stopped，
            // onDone 会被丢弃、占位由闭包清理；决策卡「暂不处理」路径：stopped 未置位，
            // 交付一句明确终态（需求 P2：不允许无交付的静默结束）。
            persistThenSettle(CANCELLED_MESSAGE, () => callbacks.onDone(CANCELLED_MESSAGE));
            break;
          default:
            break;
        }
      },
    };

    const traceSink = new AgentV2TraceEventSink();
    const eventSink: AgentEventSink = {
      emit: event => {
        traceSink.emit(event);
        uiSink.emit(event);
      },
    };
    const services: AgentWorkflowServices = buildProductionServices(repository, eventSink);

    void (async () => {
      try {
        await createConversation({
          id: task.request.conversationId,
          scopeKind: bookCtx.scope ? 'project' : 'book',
          scopeId: bookCtx.scope ? bookCtx.scope.projectId : bookCtx.bookId,
        });
        // Session 的「最近活跃」跟真实使用走（会话列表据此排序）。纯展示元数据，落库失败
        // 不该拖累提问——外层 catch 会把异常翻成 onError，等于一次排序时间戳写坏就答不了题。
        // 但不能无声吞：吞掉之后「会话列表顺序不对」将查无可查。
        await touchSession(task.request.conversationId).catch((error: unknown) => {
          console.warn('[agentV2] touchSession 失败，会话「最近活跃」本轮未更新', error);
        });
        if (persistTurns) {
          // env：本轮发问时用户所在的环境（主题 / 单书 / 书架）。会话键全局唯一之后，
          // 这一列是回灌层唯一能看出「用户换了主题」的信号（见 conversationEnv.ts）
          await saveAgentTurn(
            task.request.conversationId,
            'user',
            userContent,
            turnIds.user,
            undefined,
            environmentTagOf(task.request.focus),
          );
        }
        controller = await startAgentTask(services, task);
        // 终态事件缺失兜底（发现1/3/6，见 terminalFallback.ts 头注释）：兜底触发时与正常
        // task_failed/task_cancelled 事件路径同口径——先落一条 assistant 说明再 settle，
        // 避免下一轮看到「用户问了、无人应答」的悬空对话。
        attachTerminalFallback(controller, {
          isSettled: () => settled,
          onFailed: () => persistThenSettle(
            TERMINAL_FALLBACK_FAILED_MESSAGE,
            () => callbacks.onError(new Error(TERMINAL_FALLBACK_FAILED_MESSAGE)),
          ),
          onCancelled: () => persistThenSettle(CANCELLED_MESSAGE, () => callbacks.onDone(CANCELLED_MESSAGE)),
        });
        if (opts.signal) {
          if (opts.signal.aborted) controller.cancel();
          else opts.signal.addEventListener('abort', () => controller?.cancel(), { once: true });
        }
      } catch (error) {
        settle(() => callbacks.onError(error instanceof Error ? error : new Error(String(error))));
      }
    })();
  });
}
