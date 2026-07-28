import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentBlocked,
  type AgentFailure,
  type AgentTerminalKind,
} from './protocol';
import { emitRuntimeEvent } from './runtimeEvents';
import type { AgentWorkflowServices } from './services';

export interface PersistTerminalInput {
  taskId: string;
  terminalKind?: AgentTerminalKind;
  outputRef?: string;
  failure?: AgentFailure;
  blocked?: AgentBlocked;
}

export async function persistTerminalState(
  services: AgentWorkflowServices,
  input: PersistTerminalInput,
  now: () => string,
): Promise<AgentTerminalKind> {
  const task = await services.repository.loadTask(input.taskId);
  if (!task) throw new Error(`Agent task not found: ${input.taskId}`);
  const kind = input.terminalKind ?? 'failed';
  const terminalRecord = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId: task.taskId,
    runId: task.runId,
    kind,
    outputRef: input.outputRef,
    failure: input.failure,
    blocked: input.blocked,
    completedAt: now(),
  };
  // failed/cancelled：即使落库失败也不能让 UI 永久挂起——照常发终态事件，只是把落库失败
  // 如实计入 failure.message（重启后 recovery.ts 可能重新发现这个任务）。completed/partial/
  // blocked 保留原样抛错：那三种终态的 outputRef 是后续读取回答内容的唯一路标，落库失败必须
  // 硬失败让上层感知，不能假装成功交付一个读不到内容的终态。
  let persistFailed = false;
  if (kind === 'failed' || kind === 'cancelled') {
    try {
      await services.repository.saveTerminalState(terminalRecord);
    } catch (err) {
      persistFailed = true;
      console.warn(`[agentV2] persistTerminalState: saveTerminalState 失败（kind=${kind}, taskId=${task.taskId}）`, err);
    }
  } else {
    await services.repository.saveTerminalState(terminalRecord);
  }
  if (kind === 'failed') {
    const failure = input.failure ?? {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      code: 'phase_failed',
      message: 'Agent workflow failed',
      retryable: true,
    };
    emitRuntimeEvent(services.eventSink, task, {
      type: 'task_failed',
      failure: persistFailed
        ? { ...failure, message: `${failure.message}（终态落库失败，重启后此任务可能被重新发现）` }
        : failure,
    }, now);
  } else if (kind === 'blocked') {
    if (!input.blocked) throw new Error('Blocked terminal state requires a reason');
    emitRuntimeEvent(services.eventSink, task, {
      type: 'task_blocked',
      terminalKind: 'blocked',
      blocked: input.blocked,
    }, now);
  } else {
    const type = kind === 'completed'
      ? 'task_completed'
      : kind === 'partial'
        ? 'task_partial'
        : 'task_cancelled';
    emitRuntimeEvent(services.eventSink, task, { type, terminalKind: kind }, now);
  }
  return kind;
}
