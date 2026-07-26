/**
 * appEntry.ts — Agent V2 的应用侧入口（BEV-366 默认链路切换）
 *
 * 对外提供与 V1 `sendMessage` 同形的 `sendMessageV2`：useChatStream 按开关二选一，
 * UI 的流式回调 / 停止 / 重新回答 / 落库逻辑零改动。
 *
 * 职责边界：
 *  - 组装生产 services（SqlAgentRepository + 三个默认 Service + trace sink）；
 *  - 把用户消息冻结成 FrozenTask（焦点在发送时冻结，见 protocol/shared.ts AgentRequest.focus）；
 *  - 把 AgentRuntimeEvent 翻译成 V1 回调（onToolCall/onToken/onDone/onError）；
 *  - clarify / restricted 决策卡：绑定 agentDecisionStore（卡片 UI 已在 ChatPanel 就位）。
 *
 * 开关（BEV-366「切换过程保留明确的 V1/V2 开发开关」）：
 *  - localStorage['agent.chain'] = 'v1' 回退旧链路；缺省即 V2（验收目标：V2 为默认）。
 *  - window.__agentChain = 'v1' | 'v2' 运行时临时覆盖（开发调试用，优先级最高）。
 *
 * 已知差距（记录在 BEV-366，不在本文件内解决）：
 *  - Composer 尚无逐 token 流式（协议已留 answer_stream 事件），最终答案一次性交付；
 *  - FinalAnswer 的引用是渲染后的「引用来源」文本区块，暂不产出 V1 Citation 对象，
 *    书籍引用跳转（CFI 点击定位）待接。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  bookRef,
  chapterRef,
  topicRef,
  type AgentRuntimeEvent,
  type FinalAnswer,
  type FrozenTask,
  type ProbeContextFocus,
} from './protocol';
import { SqlAgentRepository } from './persistence';
import { createConversation, saveMessage as saveAgentTurn } from './persistence/conversationStore';
import { createProbeService } from './probe';
import { createResearchService } from './research';
import { createAnswerService } from './answer/answerService';
import { startAgentTask, type AgentController } from './controller';
import { AgentV2TraceEventSink, traceV2TurnStart } from './traceAdapter';
import type { AgentEventSink, AgentWorkflowServices } from './services';
import { useAgentDecisionStore } from '@/stores/agentDecisionStore';
import type { BookContext, SendMessageCallbacks } from '../aiChatService';

// ── V1 / V2 开发开关 ─────────────────────────────────────────────────────────

export type AgentChain = 'v1' | 'v2';

declare global {
  interface Window {
    __agentChain?: AgentChain;
  }
}

/** 当前生效链路。默认 V2；回退：localStorage['agent.chain']='v1' 或 window.__agentChain='v1' */
export function activeAgentChain(): AgentChain {
  if (typeof window !== 'undefined' && window.__agentChain) return window.__agentChain;
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('agent.chain') === 'v1') {
      return 'v1';
    }
  } catch {
    // localStorage 不可用（隐私模式等）→ 走默认
  }
  return 'v2';
}

// ── FrozenTask 组装 ──────────────────────────────────────────────────────────

function conversationIdFor(bookCtx: BookContext): string {
  // 主题情境按主题聚会话（跨书记忆共享），单书情境按书聚——与 V1 history 按 book.id 的
  // 粒度对齐（scope 缺省时二者等价）。
  return bookCtx.scope ? `topic:${bookCtx.scope.topicName}` : `book:${bookCtx.bookId}`;
}

function focusFor(bookCtx: BookContext, quotedText: string | null): ProbeContextFocus {
  const focus: ProbeContextFocus = {
    currentBook: { ref: bookRef(bookCtx.bookId), label: `《${bookCtx.title}》` },
  };
  if (bookCtx.currentChapter) {
    focus.currentChapter = {
      ref: chapterRef(bookCtx.bookId, bookCtx.currentChapter),
      label: bookCtx.currentChapter,
    };
  }
  if (bookCtx.scope) {
    focus.currentTopic = {
      ref: topicRef(bookCtx.scope.topicName),
      label: bookCtx.scope.topicName,
    };
    focus.mentionedResources = bookCtx.scope.books.map(book => ({
      ref: bookRef(book.id),
      label: `《${book.title}》`,
    }));
  }
  if (quotedText) {
    // 选区焦点：preview 存全量正文，裁剪发生在探测 payload 组装（protocol/shared.ts）
    focus.selection = { ref: `selection:${crypto.randomUUID()}`, label: '引用选区', preview: quotedText };
  }
  return focus;
}

/** V1 入口把 [引用] 前缀拼进 userContent；这里拆回「选区 + 问题」供焦点冻结 */
function splitQuoted(userContent: string): { question: string; quoted: string | null } {
  const match = /^\[引用\] ([\s\S]*?)\n\n([\s\S]*)$/.exec(userContent);
  if (!match) return { question: userContent, quoted: null };
  return { question: match[2], quoted: match[1] };
}

function buildFrozenTask(bookCtx: BookContext, userContent: string): FrozenTask {
  const taskId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const { question, quoted } = splitQuoted(userContent);
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId,
    runId,
    createdAt,
    request: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      requestId: crypto.randomUUID(),
      conversationId: conversationIdFor(bookCtx),
      userMessage: question,
      runId,
      createdAt,
      focus: focusFor(bookCtx, quoted),
    },
    contract: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      resolvedQuestion: null,
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      answerRequirements: [],
    },
  };
}

// ── 事件 → V1 回调翻译 ───────────────────────────────────────────────────────

function blockedMessage(event: Extract<AgentRuntimeEvent, { type: 'task_blocked' }>): string {
  const retry = event.blocked.retryable ? '\n\n可点击「重新回答」重试。' : '';
  return `本次研究受阻，无法交付可靠回答。\n\n原因：${event.blocked.message}${retry}`;
}

export interface SendMessageV2Options {
  signal?: AbortSignal;
  /** 评测隔离：不写入用户会话记忆（agent_messages）。缺省写入。 */
  persistTurns?: boolean;
  /**
   * clarify / restricted 决策的处理方式。缺省 'present'（弹 DecisionCard 等用户）；
   * 评测 Runner 传 'cancel'——无人值守批跑不能挂在等待用户上，取消并按失败计。
   */
  decisionMode?: 'present' | 'cancel';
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
  const task = buildFrozenTask(bookCtx, userContent);
  // console 横幅 + turn_start 落盘（推进 turn 计数，后续事件都归属本 turn）
  traceV2TurnStart(task.request.userMessage);
  const repository = new SqlAgentRepository();
  const decisionStore = useAgentDecisionStore.getState();

  let controller: AgentController | null = null;
  let settled = false;

  await new Promise<void>((resolve) => {
    const settle = (fn?: () => void) => {
      if (settled) return;
      settled = true;
      fn?.();
      decisionStore.bind(null);
      // stop() 放到微任务：终止事件仍在 actor 回调栈上，同步 stop 会打断 xstate 收尾
      queueMicrotask(() => controller?.stop());
      resolve();
    };

    const deliverFinal = async () => {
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
        await saveAgentTurn(task.request.conversationId, 'assistant', final.body).catch(() => {
          // 记忆落库失败不阻断交付；探测环把「无记忆」当合法状态
        });
      }
      settle(() => callbacks.onDone(final.body));
    };

    const uiSink: AgentEventSink = {
      emit: (event: AgentRuntimeEvent) => {
        if (settled) return;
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
          case 'decision_required':
            if (opts.decisionMode === 'cancel') {
              // 不走 settle 的 stop：让状态机自己走完 cancelling → cancelled 落库终态
              // （到达顶层 final 后 actor 自行完成），过早 stop 会打断取消态持久化
              settled = true;
              decisionStore.bind(null);
              controller?.cancel();
              callbacks.onError(new Error(`任务需要用户决策（${event.decisionKind}），无人值守模式下已取消`));
              resolve();
              break;
            }
            // 卡片数据从库里读（事件只带 id）：present 需要完整 PendingDecision
            void repository.loadPendingDecision(task.taskId).then(pending => {
              if (pending && !settled) decisionStore.present(pending);
            });
            break;
          case 'task_completed':
          case 'task_partial':
            void deliverFinal();
            break;
          case 'task_blocked':
            settle(() => callbacks.onDone(blockedMessage(event)));
            break;
          case 'task_failed':
            settle(() => callbacks.onError(new Error(event.failure.message)));
            break;
          case 'task_cancelled':
            // 用户主动取消。停止按钮路径：useChatStream 的 stop 闭包已置 stopped，
            // onDone 会被丢弃、占位由闭包清理；决策卡「暂不处理」路径：stopped 未置位，
            // 交付一句明确终态（需求 P2：不允许无交付的静默结束）。
            settle(() => callbacks.onDone('本次任务已取消。'));
            break;
          default:
            break;
        }
      },
    };

    const traceSink = new AgentV2TraceEventSink();
    const services: AgentWorkflowServices = {
      probe: createProbeService(),
      research: createResearchService(),
      answer: createAnswerService(),
      repository,
      eventSink: {
        emit: event => {
          traceSink.emit(event);
          uiSink.emit(event);
        },
      },
    };

    void (async () => {
      try {
        await createConversation({
          id: task.request.conversationId,
          scopeKind: bookCtx.scope ? 'topic' : 'book',
          scopeId: bookCtx.scope ? bookCtx.scope.topicName : bookCtx.bookId,
        });
        if (persistTurns) {
          await saveAgentTurn(task.request.conversationId, 'user', userContent);
        }
        controller = await startAgentTask(services, task);
        decisionStore.bind(controller);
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
