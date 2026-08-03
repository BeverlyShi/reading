/**
 * aiChatTraceBaseCorrelation.test.ts — BEV-368：日常对话 trace 关联键单测
 *
 * setTraceBaseCorrelation 落的是「这条记录属于哪个对话/哪次任务」，与评测的
 * setTraceCorrelation（按 runId/questionId 过滤）并存——覆盖两点：
 *  (a) 普通记录（无评测关联）合并进 conversationId/taskId；
 *  (b) 评测关联激活时，runId 仍按评测口径覆盖，conversationId/taskId 不受影响
 *      （BEV-360 的「评测关联优先级最高」不因本次改动而破坏）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  setTraceBaseCorrelation,
  setTraceCorrelation,
  setTraceObserver,
  sinkExit,
  type TraceRecord,
} from '../aiChatTraceSink';

describe('setTraceBaseCorrelation', () => {
  afterEach(() => {
    setTraceObserver(null);
    setTraceCorrelation(null);
    setTraceBaseCorrelation(null);
  });

  it('普通记录合并 conversationId/taskId/runId', async () => {
    const records: TraceRecord[] = [];
    setTraceBaseCorrelation({ conversationId: 'project:p1', taskId: 'task-1', runId: 'run-1' });
    setTraceObserver(record => records.push(record));

    await sinkExit('done');

    expect(records[0]).toMatchObject({
      conversationId: 'project:p1',
      taskId: 'task-1',
      runId: 'run-1',
    });
  });

  it('评测关联激活时 runId/questionId/agentVersion 覆盖基础关联，conversationId/taskId 不受影响', async () => {
    const records: TraceRecord[] = [];
    setTraceBaseCorrelation({ conversationId: 'project:p1', taskId: 'task-1', runId: 'internal-run' });
    setTraceCorrelation({ runId: 'eval-run', questionId: 'eval-question', agentVersion: 'v2' });
    setTraceObserver(record => records.push(record));

    await sinkExit('done');

    expect(records[0]).toMatchObject({
      conversationId: 'project:p1',
      taskId: 'task-1',
      runId: 'eval-run',
      questionId: 'eval-question',
      agentVersion: 'v2',
    });
  });

  it('无基础关联时行为与改动前一致（不带 conversationId/taskId）', async () => {
    const records: TraceRecord[] = [];
    setTraceObserver(record => records.push(record));

    await sinkExit('done');

    expect(records[0].conversationId).toBeUndefined();
    expect(records[0].taskId).toBeUndefined();
  });
});
