/**
 * appResume.ts — 应用启动断点恢复编排（P2-7 最小可用）
 *
 * 背景：`controller.ts` 的 `resumeAgentTask` 与 `recovery.ts` 的 `deriveRecoveryPlan` 此前只有
 * 测试在调——应用重启后进行中任务静默消失、未 resolve 的挂起决策不再弹卡。本文件在应用启动时
 * 扫一遍未落终态的任务，逐个恢复。
 *
 * 落库成功后经 resumeDelivery 分流上屏（P1-5）：开着的面板原地上屏（answer/notice 都要，
 * 保持面板与库一致）；面板没开时，真实答案（answer）弹 toast，说明文案（notice）不弹——
 * 假流式回放/逐字重播、恢复期间的「进行中」占位气泡不在本期范围内。
 *
 * 收窄（第一期刻意不做的事）：
 *  - 恢复编排是应用层关注，不进 `AgentRepository` 协议接口（该接口是状态机/actor 的依赖面，
 *    `listUnfinishedTasks` 只服务本文件，见 taskStore.ts/sqlAgentRepository.ts 头注释）。
 *
 * DB 可用性：`listUnfinishedTasks` 走 persistence 层同款读降级语义（agentDb 不可用 → 返回空数组，
 * 见 persistence/agentDb.ts 头注释），本文件不重复判断；外层再套一层 try/catch 兜底任何残余异常——
 * 断点恢复失败绝不能拖累应用启动。
 *
 * eval 任务（BEV-378 评测 Runner 标记，见 protocol/shared.ts AgentRequest.origin）：评测批跑
 * 被中断后残留的未终结任务不续跑——复活只会白耗模型预算，且评测结果本就无人在应用内消费。
 * 扫描到即直接落 cancelled 终态（见 cancelEvalTask），不组装 services、不写 assistant turn。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentRuntimeEvent,
  type AgentTerminalState,
  type FinalAnswer,
  type FrozenTask,
} from './protocol';
import { SqlAgentRepository } from './persistence';
import { GLOBAL_CONVERSATION_KEY } from '../conversationKey';
import { saveMessage as saveAgentTurn } from './persistence/conversationStore';
import { saveRollingSummary } from './persistence/summaryStore';
import { publishResumeDelivery } from './resumeDelivery';
import { resumeAgentTask, type AgentController } from './controller';
import { AgentV2TraceEventSink } from './traceAdapter';
import { attachTerminalFallback } from './terminalFallback';
import {
  buildProductionServices,
  blockedMessage,
  failedMessage,
  CANCELLED_MESSAGE,
  TERMINAL_FALLBACK_FAILED_MESSAGE,
  triggerSummaryMaintenance,
} from './appEntry';
import type { AgentEventSink, AgentRepository, AgentWorkflowServices } from './services';
import { useAgentDecisionStore } from '@/stores/agentDecisionStore';
import { recordTrustedPriorAnswer } from './summary';

/** 陈年任务不复活消耗模型预算：超过此阈值直接落 cancelled 终态，不再组装 services 续跑 */
const RESUME_MAX_AGE_MS = 72 * 60 * 60 * 1000;

const EXPIRED_MESSAGE = '该任务因应用长时间未运行已自动取消。';

/** SqlAgentRepository/InMemoryAgentRepository 都额外提供了这个查询（结构类型，非协议接口） */
export interface ResumableAgentRepository extends AgentRepository {
  listUnfinishedTasks(opts?: { createdAfter?: string }): Promise<FrozenTask[]>;
}

export interface ResumeUnfinishedAgentTasksOverrides {
  repository?: ResumableAgentRepository;
  buildServices?: (repository: AgentRepository, eventSink: AgentEventSink) => AgentWorkflowServices;
  now?: () => string;
}

export interface ResumeUnfinishedAgentTasksResult {
  resumed: number;
  expired: number;
  failed: number;
  cancelledEval: number;
}

// HMR/重复挂载防护：整个应用生命周期只跑一次。
let hasResumed = false;

/**
 * 应用启动时调用一次（见 App.tsx 接线）。绝不抛出——任何整体失败 console.warn 后返回零计数，
 * 不阻塞启动。
 */
export async function resumeUnfinishedAgentTasks(
  overrides: ResumeUnfinishedAgentTasksOverrides = {},
): Promise<ResumeUnfinishedAgentTasksResult> {
  const zero: ResumeUnfinishedAgentTasksResult = { resumed: 0, expired: 0, failed: 0, cancelledEval: 0 };
  if (hasResumed) return zero;
  hasResumed = true;

  const repository = overrides.repository ?? new SqlAgentRepository();
  const buildServices = overrides.buildServices ?? buildProductionServices;
  const now = overrides.now ?? (() => new Date().toISOString());

  try {
    const tasks = await repository.listUnfinishedTasks();
    const cutoffMs = Date.parse(now()) - RESUME_MAX_AGE_MS;
    const result: ResumeUnfinishedAgentTasksResult = { resumed: 0, expired: 0, failed: 0, cancelledEval: 0 };

    // 决策卡单卡位止损（发现4）：agentDecisionStore 全局只有一张卡位，多个 awaiting 任务
    // 同时 bind+present 会互相顶掉——只让本轮恢复扫描到的第一个 awaiting 任务弹卡，其余
    // 保持后台运行、不 bind 不 present（留库，下次应用启动再被扫到时重新尝试弹出）。
    let decisionPresented = false;
    for (const task of tasks) {
      // 迁移 v68 配套：会话键收敛成全局唯一键之前留下的未终态任务放弃续跑。它的
      // FrozenTask.request 里冻结的是旧分片键（project:/book:），迁移只重挂了库里的行、
      // 改不了这份冻结 JSON——续跑的回答会落到一条谁也读不到的会话上。留库不动，
      // 每次启动扫到就跳过（不落终态：这批任务本就没人在等它的结果）。
      if (task.request.conversationId !== GLOBAL_CONVERSATION_KEY) {
        console.warn(`[agentV2] resumeUnfinishedAgentTasks: 迁移前的旧会话任务不续跑（taskId=${task.taskId}）`);
        continue;
      }
      if (task.request.origin === 'eval') {
        await cancelEvalTask(repository, task, now);
        result.cancelledEval += 1;
        continue;
      }
      const createdMs = Date.parse(task.createdAt);
      if (Number.isFinite(createdMs) && createdMs < cutoffMs) {
        await expireTask(repository, task, now);
        result.expired += 1;
        continue;
      }
      try {
        const presented = await resumeOneTask(repository, buildServices, task, !decisionPresented);
        if (presented) decisionPresented = true;
        result.resumed += 1;
      } catch (error) {
        console.warn(`[agentV2] resumeUnfinishedAgentTasks: 恢复任务失败（taskId=${task.taskId}）`, error);
        result.failed += 1;
      }
    }
    return result;
  } catch (error) {
    console.warn('[agentV2] resumeUnfinishedAgentTasks 整体失败，本次跳过启动恢复', error);
    return zero;
  }
}

/** 超龄任务：不组装 services，直接落 cancelled 终态 + 与 appEntry 同口径写一条 assistant turn */
async function expireTask(
  repository: AgentRepository,
  task: FrozenTask,
  now: () => string,
): Promise<void> {
  const terminal: AgentTerminalState = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId: task.taskId,
    runId: task.runId,
    kind: 'cancelled',
    completedAt: now(),
  };
  await repository.saveTerminalState(terminal).catch(error => {
    console.warn(`[agentV2] resumeUnfinishedAgentTasks: 过期任务终态落库失败（taskId=${task.taskId}）`, error);
  });
  const conversationId = task.request.conversationId;
  const messageId = await saveAgentTurn(conversationId, 'assistant', EXPIRED_MESSAGE).catch(error => {
    console.warn(`[agentV2] resumeUnfinishedAgentTasks: 过期任务说明文案落库失败（taskId=${task.taskId}）`, error);
    return null;
  });
  if (messageId) {
    publishResumeDelivery({ conversationId, messageId, content: EXPIRED_MESSAGE, kind: 'notice' });
  }
}

/**
 * eval 任务：不组装 services，直接落 cancelled 终态。与 expireTask 的区别是**不写**
 * assistant turn——评测任务 `persistTurns: false`，会话里本来就没有这轮问答，写一条说明
 * 文案反而凭空污染一段不存在的会话。
 */
async function cancelEvalTask(
  repository: AgentRepository,
  task: FrozenTask,
  now: () => string,
): Promise<void> {
  const terminal: AgentTerminalState = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId: task.taskId,
    runId: task.runId,
    kind: 'cancelled',
    completedAt: now(),
  };
  await repository.saveTerminalState(terminal).catch(error => {
    console.warn(`[agentV2] resumeUnfinishedAgentTasks: eval 任务终态落库失败（taskId=${task.taskId}）`, error);
  });
}

/**
 * 组装与 sendMessageV2 同款生产 services + eventSink，续跑一个未终结任务：
 *  - awaiting_clarification/awaiting_restricted：`allowPresentDecision` 为 true 时重新弹出
 *    决策卡（decisionStore 单卡位——见 agentDecisionStore.ts，present/bind 各自只覆盖当前
 *    一张，不销毁任务，只是不再阻塞本轮编排，允许下一个任务立即处理）；为 false 时跳过
 *    bind/present（发现4止损，见调用方 resumeUnfinishedAgentTasks 的 decisionPresented），
 *    controller 仍保持运行，等下次应用启动的恢复扫描重新捞到它。
 *  - 其余进行中状态：串行等到终态事件落库 + 摘要维护触发后才返回（避免并发模型调用洪峰）。
 *
 * @returns 本次是否弹出了决策卡（供调用方追踪单卡位占用状态）
 */
async function resumeOneTask(
  repository: AgentRepository,
  buildServices: (repository: AgentRepository, eventSink: AgentEventSink) => AgentWorkflowServices,
  task: FrozenTask,
  allowPresentDecision: boolean,
): Promise<boolean> {
  let controller: AgentController | null = null;
  let settled = false;
  let onSettled: (() => void) | null = null;
  const terminalPromise = new Promise<void>(resolve => {
    onSettled = resolve;
  });

  const settle = () => {
    if (settled) return;
    settled = true;
    // stop() 放到微任务：终止事件仍在 actor 回调栈上，同步 stop 会打断 xstate 收尾（同 appEntry.ts）
    queueMicrotask(() => controller?.stop());
    onSettled?.();
  };

  const deliverFinal = async () => {
    try {
      const terminal = await repository.loadTerminalState(task.taskId);
      const operation = terminal?.outputRef ? await repository.loadOperation(terminal.outputRef) : null;
      const final = operation?.result as FinalAnswer | undefined;
      if (final?.body) {
        const conversationId = task.request.conversationId;
        const messageId = await saveAgentTurn(conversationId, 'assistant', final.body).catch(error => {
          console.warn(`[agentV2] resumeUnfinishedAgentTasks: 恢复任务 assistant turn 落库失败（taskId=${task.taskId}）`, error);
          return null;
        });
        if (messageId) {
          const finalizedTask = await repository.loadTask(task.taskId);
          if (finalizedTask && terminal && operation) {
            await recordTrustedPriorAnswer({
              store: {
                loadRollingSummary: id => repository.loadRollingSummary(id),
                saveRollingSummary,
              },
              task: finalizedTask,
              terminal,
              operation,
              assistantMessageId: messageId,
            }).catch(error => {
              console.warn('[agentV2] 恢复任务可信 prior answer 写入失败，降级为不复用:', error);
            });
          }
          triggerSummaryMaintenance(conversationId, {
            conversationId,
            taskId: task.taskId,
            runId: task.runId,
          });
          publishResumeDelivery({ conversationId, messageId, content: final.body, kind: 'answer' });
        }
      } else {
        console.warn(`[agentV2] resumeUnfinishedAgentTasks: 终态缺少最终回答（taskId=${task.taskId}）`);
      }
    } catch (error) {
      console.warn(`[agentV2] resumeUnfinishedAgentTasks: 交付终态失败（taskId=${task.taskId}）`, error);
    } finally {
      settle();
    }
  };

  const persistThenSettle = (content: string) => {
    void (async () => {
      const conversationId = task.request.conversationId;
      const messageId = await saveAgentTurn(conversationId, 'assistant', content).catch(error => {
        console.warn(`[agentV2] resumeUnfinishedAgentTasks: 终态说明落库失败（taskId=${task.taskId}）`, error);
        return null;
      });
      if (messageId) {
        publishResumeDelivery({ conversationId, messageId, content, kind: 'notice' });
      }
      settle();
    })();
  };

  const terminalSink: AgentEventSink = {
    emit: (event: AgentRuntimeEvent) => {
      if (settled) return;
      switch (event.type) {
        case 'task_completed':
        case 'task_partial':
          void deliverFinal();
          break;
        case 'task_blocked':
          persistThenSettle(blockedMessage(event));
          break;
        case 'task_failed':
          persistThenSettle(failedMessage(event));
          break;
        case 'task_cancelled':
          persistThenSettle(CANCELLED_MESSAGE);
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
      terminalSink.emit(event);
    },
  };

  const services = buildServices(repository, eventSink);
  controller = await resumeAgentTask(services, task.taskId);
  const initialState = controller.getState();
  if (initialState === 'awaiting_clarification' || initialState === 'awaiting_restricted') {
    if (!allowPresentDecision) {
      // 单卡位已被本轮先发现的任务占用（发现4）：不 bind、不 present，任务保持后台运行、
      // 留库，等下次应用启动重新扫描到它再弹卡——不静默丢弃、不取消。
      console.warn(`[agentV2] resumeUnfinishedAgentTasks: 决策卡单卡位已占用，跳过弹出（taskId=${task.taskId}），下次启动再尝试`);
      return false;
    }
    // bind() 必须先于 present()：bind 会把 pending 复位为 null（换任务时连同旧卡片一起换掉，
    // 见 agentDecisionStore.ts），反过来调用会让刚 present 的卡片被立即清空。
    useAgentDecisionStore.getState().bind(controller);
    const pending = await repository.loadPendingDecision(task.taskId);
    if (pending) useAgentDecisionStore.getState().present(pending);
    return true;
  }
  // 终态事件缺失兜底（发现1/3/6，见 terminalFallback.ts 头注释）：没有这条，命中残余错误
  // 路径的任务会让 terminalPromise 永久不 resolve——resumeUnfinishedAgentTasks 是串行
  // for...of，会拖死整批恢复队列。落库口径与本文件其余终态一致（persistThenSettle）。
  attachTerminalFallback(controller, {
    isSettled: () => settled,
    onFailed: () => persistThenSettle(TERMINAL_FALLBACK_FAILED_MESSAGE),
    onCancelled: () => persistThenSettle(CANCELLED_MESSAGE),
  });
  await terminalPromise;
  return false;
}
