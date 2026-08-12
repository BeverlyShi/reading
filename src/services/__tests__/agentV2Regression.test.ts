import { describe, expect, it } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  AgentV2TraceEventSink,
} from '../agentV2';
import {
  setTraceCorrelation,
  setTraceObserver,
  sinkExit,
  type TraceRecord,
} from '../aiChatTraceSink';

describe('Agent V2 review regressions', () => {
  it('tags V2 events with their own identity when no trace correlation is active', async () => {
    const records: TraceRecord[] = [];
    setTraceObserver(record => records.push(record));
    try {
      new AgentV2TraceEventSink().emit({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        type: 'task_started',
        runId: 'v2-run',
        taskId: 'v2-task',
        timestamp: '2026-07-24T00:00:00.000Z',
      });

      expect(records[0]).toMatchObject({
        runId: 'v2-run',
        questionId: 'v2-task',
        agentVersion: 'v2',
      });
    } finally {
      setTraceObserver(null);
      setTraceCorrelation(null);
    }
  });

  // BEV-360：评测采集器（__evals__/investmentCoverageTrace.ts）靠 setTraceCorrelation 把
  // 「这一题的评测 runId/questionId」注入进来，再按 record.runId/questionId 过滤事件——agent
  // 内部的 taskId/runId 是每次调用随机生成的（appEntry.ts buildFrozenTask），与评测的 runId/
  // questionId 天然对不上。若 V2 事件坚持用自己的随机 id 覆盖掉激活中的评测关联，观察者的过滤
  // 永远匹配不上，v2 的 research_turn_started/research_tool_started 等事件对评测采集器全程
  // 不可见（验收报告里 researchRounds 恒 0、toolCalls 恒 1 的根因）。有活跃关联时必须让它生效。
  it('lets an active trace correlation win over a V2 event\'s own internal id', async () => {
    const records: TraceRecord[] = [];
    setTraceCorrelation({ runId: 'eval-run', questionId: 'eval-question', agentVersion: 'v2' });
    setTraceObserver(record => records.push(record));
    try {
      new AgentV2TraceEventSink().emit({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        type: 'task_started',
        runId: 'internal-random-run',
        taskId: 'internal-random-task',
        timestamp: '2026-07-24T00:00:00.000Z',
      });
      await sinkExit('after-v2');

      expect(records[0]).toMatchObject({
        runId: 'eval-run',
        questionId: 'eval-question',
        agentVersion: 'v2',
      });
      expect(records[1]).toMatchObject({
        runId: 'eval-run',
        questionId: 'eval-question',
        agentVersion: 'v2',
      });
    } finally {
      setTraceObserver(null);
      setTraceCorrelation(null);
    }
  });
});
