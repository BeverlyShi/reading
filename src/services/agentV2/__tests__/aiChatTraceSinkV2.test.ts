/**
 * aiChatTraceSinkV2.test.ts — BEV-368：新增 sink 函数（llm_output/research_transcript/
 * research_tool_gate/answer_finalize）既有函数遵守 sinkEnabled() 约定：非 Tauri 环境
 * （本仓库 vitest 恒如此，见 env.ts isTauri()）下调用直接短路，appendLine 从不被触达——
 * 用 setTraceObserver 直接观测 appendLine 是否被调用（它在 sinkEnabled() 判定之后才执行），
 * 比 mock 文件系统更贴近「这个函数是否真的走到落盘那一步」这件事本身。
 *
 * 硬切阶段 4：四个 Gate 专属 kind（sufficiency_gate_io / sufficiency_gate_skipped /
 * answer_gate_io / answer_review_io / answer_repair_io）随管线拆除，对应用例同步下线。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  sinkAgentRuntimeEvent,
  sinkAnswerFinalize,
  sinkLlmOutput,
  sinkPromptEstimate,
  sinkResearchToolGate,
  sinkResearchTranscript,
  sinkSummaryMaintenance,
  sinkUsage,
  setTraceBaseCorrelation,
  setTraceCorrelation,
  setTraceObserver,
} from '../../aiChatTraceSink';

describe('新增 sink 函数：非 Tauri 环境下零落盘', () => {
  afterEach(() => {
    setTraceObserver(null);
    setTraceBaseCorrelation(null);
    setTraceCorrelation(null);
  });

  it('sinkLlmOutput 不触发 traceObserver', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkLlmOutput(null, 'Agent 循环', '正文', undefined, 'stop');
    expect(observer).not.toHaveBeenCalled();
  });

  it('sinkResearchTranscript 不触发 traceObserver', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkResearchTranscript('sess-1', 1, 0, { kind: 'assistant' });
    expect(observer).not.toHaveBeenCalled();
  });

  it('sinkResearchToolGate 不触发 traceObserver', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkResearchToolGate('sess-1', 1, { tool: 'search_books', verdict: 'pass' });
    expect(observer).not.toHaveBeenCalled();
  });

  it('sinkSummaryMaintenance 不触发 traceObserver（A3-d）', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkSummaryMaintenance('conv-1', { result: 'updated', batches: 2 });
    expect(observer).not.toHaveBeenCalled();
  });

  it('sinkAnswerFinalize 不触发 traceObserver', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkAnswerFinalize('sess-1', { destination: 'finalize' });
    expect(observer).not.toHaveBeenCalled();
  });

  it('C1-c：sinkPromptEstimate 同样不触发 traceObserver', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkPromptEstimate('Agent 循环', { estimatedPromptTokens: 100, messageCount: 3 });
    expect(observer).not.toHaveBeenCalled();
  });
});

describe('sinkAgentRuntimeEvent：Trace v2 相位事件的顶层 phase 列', () => {
  afterEach(() => {
    setTraceObserver(null);
    setTraceBaseCorrelation(null);
    setTraceCorrelation(null);
  });

  it('相位事件落 kind=agent_runtime / phase=research，事件体原样保留', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    const event = {
      schemaVersion: 1 as const,
      runId: 'run-1',
      taskId: 'task-1',
      timestamp: '2026-01-01T00:00:00Z',
      type: 'research_agent_phase_started' as const,
      traceSchemaVersion: 2 as const,
      phase: 'acquiring' as const,
      acquisitionIndex: 1,
      evidenceRevisionId: 'rev_a',
    };

    await sinkAgentRuntimeEvent(event);

    // Research Agent 的相位不是顶层 TracePhase 的取值，不能直接落进 phase 列
    expect(observer).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'agent_runtime',
      phase: 'research',
      runtimeEvent: event,
    }));
  });

  it('phase_started 的 AgentPhase 仍照旧落顶层 phase 列', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkAgentRuntimeEvent({
      schemaVersion: 1,
      runId: 'run-1',
      taskId: 'task-1',
      timestamp: '2026-01-01T00:00:00Z',
      type: 'phase_started',
      phase: 'research',
    });
    expect(observer).toHaveBeenCalledWith(expect.objectContaining({ kind: 'agent_runtime', phase: 'research' }));
  });
});

describe('sinkUsage：BEV-378 model 字段埋点', () => {
  afterEach(() => {
    setTraceObserver(null);
  });

  it('传入 model 时记录携带该字段', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkUsage('research', '研究循环', { promptTokens: 10, completionTokens: 5, totalTokens: 15 }, 'deepseek-v4-flash');
    expect(observer).toHaveBeenCalledWith(expect.objectContaining({ kind: 'usage', label: '研究循环', model: 'deepseek-v4-flash' }));
  });

  it('不传 model（历史调用点/存量数据）时记录不含该字段', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkUsage('research', '研究循环', { promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    const record = observer.mock.calls[0][0];
    expect(record).not.toHaveProperty('model');
  });
});
