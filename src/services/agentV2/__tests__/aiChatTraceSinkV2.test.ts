/**
 * aiChatTraceSinkV2.test.ts — BEV-368：新增 sink 函数（llm_output/research_transcript/
 * research_tool_gate/answer_gate_io/answer_review_io/answer_repair_io/answer_finalize）
 * 各自遵守既有 sinkEnabled() 约定：非 Tauri 环境（本仓库 vitest 恒如此，见 env.ts
 * isTauri()）下调用直接短路，appendLine 从不被触达——用 setTraceObserver 直接观测
 * appendLine 是否被调用（它在 sinkEnabled() 判定之后才执行），比 mock 文件系统更贴近
 * 「这个函数是否真的走到落盘那一步」这件事本身。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  sinkAnswerFinalize,
  sinkAnswerGateIO,
  sinkAnswerRepairIO,
  sinkAnswerReviewIO,
  sinkLlmOutput,
  sinkPromptEstimate,
  sinkResearchPromptBudget,
  sinkResearchToolGate,
  sinkResearchTranscript,
  sinkSummaryMaintenance,
  sinkUsage,
  setTraceObserver,
} from '../../aiChatTraceSink';

describe('新增 sink 函数：非 Tauri 环境下零落盘', () => {
  afterEach(() => {
    setTraceObserver(null);
  });

  it('sinkLlmOutput 不触发 traceObserver', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkLlmOutput(null, '研究循环', '正文', undefined, 'stop');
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

  it('sinkAnswerGateIO/sinkAnswerReviewIO/sinkAnswerRepairIO/sinkAnswerFinalize 均不触发 traceObserver', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkAnswerGateIO('sess-1', { verdict: 'low_risk' });
    await sinkAnswerReviewIO('sess-1', { checks: [] });
    await sinkAnswerRepairIO('sess-1', { trigger: 'gate_mechanical_fail' });
    await sinkAnswerFinalize('sess-1', { destination: 'finalize' });
    expect(observer).not.toHaveBeenCalled();
  });

  it('C1-c：sinkPromptEstimate / sinkResearchPromptBudget 同样不触发 traceObserver', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    await sinkPromptEstimate('研究循环', { estimatedPromptTokens: 100, messageCount: 3 });
    await sinkResearchPromptBudget('sess-1', 2, {
      totalTokens: 100, systemTokens: 40, contractTokens: 10, transcriptTokens: 50, messageCount: 3,
    });
    expect(observer).not.toHaveBeenCalled();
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
