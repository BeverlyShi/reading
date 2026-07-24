import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentRuntimeEvent,
  type FrozenTask,
} from './protocol';
import type { AgentEventSink } from './services';

type RuntimeEventPayload = AgentRuntimeEvent extends infer Event
  ? Event extends AgentRuntimeEvent
    ? Omit<Event, 'schemaVersion' | 'runId' | 'taskId' | 'timestamp'>
    : never
  : never;

export function emitRuntimeEvent(
  sink: AgentEventSink,
  task: FrozenTask,
  event: RuntimeEventPayload,
  now: () => string,
): void {
  void sink.emit({
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    runId: task.runId,
    taskId: task.taskId,
    timestamp: now(),
    ...event,
  } as AgentRuntimeEvent);
}
