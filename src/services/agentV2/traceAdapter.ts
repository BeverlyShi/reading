import type { AgentRuntimeEvent } from './protocol';
import type { AgentEventSink } from './services';
import { sinkAgentRuntimeEvent } from '../aiChatTraceSink';

export class AgentV2TraceEventSink implements AgentEventSink {
  emit(event: AgentRuntimeEvent): void {
    void sinkAgentRuntimeEvent(event);
  }
}
