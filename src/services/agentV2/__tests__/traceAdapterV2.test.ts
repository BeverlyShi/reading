/**
 * traceAdapterV2.test.ts — BEV-368：researcher loop 逐轮 trace 补盲的新增打点单测
 *
 * aiChatTraceSink 的具体 sink 函数按其自身约定（`if (!sinkEnabled()) return`）只在
 * dev+Tauri 环境下真正落盘，本文件不重复验证那套开关（见 aiChatTraceSinkV2.test.ts），
 * 而是 mock 掉 sink 层，专注验证 traceAdapter.ts 各打点函数：
 *  (a) console guard（window.__chatTrace）关闭时不打印任何 console；
 *  (b) 转发给 sink 的 payload 形状与 console 摘要内容正确。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sinkSpies = vi.hoisted(() => ({
  sinkResearchTranscript: vi.fn(async () => {}),
  sinkResearchToolGate: vi.fn(async () => {}),
  sinkAnswerGateIO: vi.fn(async () => {}),
  sinkAnswerReviewIO: vi.fn(async () => {}),
  sinkAnswerRepairIO: vi.fn(async () => {}),
  sinkAnswerFinalize: vi.fn(async () => {}),
  sinkResearchPromptBudget: vi.fn(async () => {}),
  sinkSufficiencyGateIO: vi.fn(async () => {}),
  sinkSummaryMaintenance: vi.fn(async () => {}),
}));

vi.mock('../../aiChatTraceSink', async (orig) => {
  const actual = await orig<typeof import('../../aiChatTraceSink')>();
  return { ...actual, ...sinkSpies };
});

import {
  AgentV2TraceEventSink,
  traceV2AnswerFinalize,
  traceV2AnswerGate,
  traceV2AnswerRepair,
  traceV2AnswerReview,
  traceV2ResearchPromptBudget,
  traceV2SufficiencyGate,
  traceV2SummaryMaintenance,
  traceV2ToolGate,
  traceV2Transcript,
} from '../traceAdapter';
import type { AgentRuntimeEvent, TranscriptEntry } from '../protocol';
import type { AnswerGateOutcome } from '../answer/answerGate';
import type { SemanticReviewResult } from '../protocol';

function resetSpies(): void {
  Object.values(sinkSpies).forEach(fn => fn.mockClear());
}

describe('traceAdapter.ts — BEV-368 新增打点', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    resetSpies();
    window.__chatTrace = true;
  });

  afterEach(() => {
    logSpy.mockRestore();
    delete window.__chatTrace;
  });

  describe('traceV2Transcript', () => {
    it('guard 关闭时不打印 console', () => {
      window.__chatTrace = false;
      const entry: TranscriptEntry = { kind: 'assistant', turnIndex: 1, ordinal: 0, text: 'hi', toolCalls: [] };
      traceV2Transcript('sess-1', entry);
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('assistant entry：console 摘要 + sink payload 形状正确', () => {
      const entry: TranscriptEntry = {
        kind: 'assistant',
        turnIndex: 2,
        ordinal: 0,
        text: '继续研究这本书',
        toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: { query: 'x' } }],
      };
      traceV2Transcript('sess-1', entry);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('第2轮 assistant'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('search_books'));
      expect(sinkSpies.sinkResearchTranscript).toHaveBeenCalledWith('sess-1', 2, 0, entry, undefined);
    });

    it('assistant entry 无正文时打「无正文」', () => {
      const entry: TranscriptEntry = { kind: 'assistant', turnIndex: 1, ordinal: 0, toolCalls: [] };
      traceV2Transcript('sess-1', entry);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('无正文'));
    });

    it('tool_result entry：console 摘要 + sink payload 含 rawResultRef', () => {
      const entry: TranscriptEntry = {
        kind: 'tool_result',
        turnIndex: 3,
        ordinal: 1,
        toolUseId: 'tu-abcdef123456',
        content: 'status: ok',
        rawResultRef: 'raw-1',
      };
      traceV2Transcript('sess-1', entry);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('结果#1'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('123456'));
      expect(sinkSpies.sinkResearchTranscript).toHaveBeenCalledWith('sess-1', 3, 1, entry, 'raw-1');
    });

    it('tool_result entry 的 errorCode/isError 会在 console 中体现', () => {
      const entry: TranscriptEntry = {
        kind: 'tool_result',
        turnIndex: 1,
        ordinal: 2,
        toolUseId: 'tu-xyz',
        content: 'status: rejected',
        isError: true,
        errorCode: 'budget_exhausted',
      };
      traceV2Transcript('sess-1', entry);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('errorCode=budget_exhausted'));
    });
  });

  describe('traceV2ResearchPromptBudget（C1-c）', () => {
    const info = {
      totalTokens: 1200,
      systemTokens: 400,
      contractTokens: 100,
      transcriptTokens: 700,
      messageCount: 9,
    };

    it('guard 关闭时不打印 console', () => {
      window.__chatTrace = false;
      traceV2ResearchPromptBudget('sess-1', 3, info);
      expect(logSpy).not.toHaveBeenCalled();
      expect(sinkSpies.sinkResearchPromptBudget).toHaveBeenCalledWith('sess-1', 3, info);
    });

    it('console 含三分区摘要，sink payload 形状原样透传', () => {
      traceV2ResearchPromptBudget('sess-1', 3, info);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('第3轮'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('system=400'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('transcript=700'));
      expect(sinkSpies.sinkResearchPromptBudget).toHaveBeenCalledWith('sess-1', 3, info);
    });
  });

  describe('traceV2SufficiencyGate', () => {
    it('console 摘要包含 verdict/action，sink 原样接收结构化结果', () => {
      const info = {
        operationId: 'sufficiency_gate:research:task-1:rev_a:hash_a',
        evidenceRevisionId: 'rev_a',
        verdict: 'insufficient' as const,
        decisionReason: '缺少机制证据。',
        dimensions: [
          { id: 'pattern', status: 'supported' as const, supportingAliases: ['src_1'], analysis: '已覆盖。' },
          { id: 'mechanism', status: 'missing' as const, supportingAliases: [], analysis: '未覆盖。' },
        ],
        nextAcquisitions: [{
          kind: 'search' as const,
          gapId: 'mechanism', query: 'physiological mechanism', queryLanguage: 'en' as const, rationale: '补查。',
        }],
        action: 'auto_search' as const,
      };

      traceV2SufficiencyGate('research:task-1', info);

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('insufficient → auto_search'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('supported=1 / missing=1'));
      expect(sinkSpies.sinkSufficiencyGateIO).toHaveBeenCalledWith('research:task-1', info);
    });
  });

  describe('traceV2ToolGate', () => {
    it('guard 关闭时不打印 console', () => {
      window.__chatTrace = false;
      traceV2ToolGate('sess-1', 1, { tool: 'search_books', query: 'q', verdict: 'pass', budgetConsumed: true });
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('放行：console 含"放行"，sink payload 形状正确', () => {
      const info = {
        tool: 'search_books',
        query: '深度工作',
        verdict: 'pass' as const,
        budgetConsumed: true,
        remainingBudget: { searchCalls: 5, pageReads: 3 },
        actionId: 'act-1',
      };
      traceV2ToolGate('sess-1', 2, info);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('放行'));
      expect(sinkSpies.sinkResearchToolGate).toHaveBeenCalledWith('sess-1', 2, info);
    });

    it('拒绝：console 含拒绝码与"不扣预算"', () => {
      const info = {
        tool: 'search_books',
        query: '深度工作',
        verdict: 'duplicate_query' as const,
        budgetConsumed: false,
      };
      traceV2ToolGate('sess-1', 2, info);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('拒绝(duplicate_query)'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('不扣预算'));
    });
  });

  describe('traceV2AnswerGate', () => {
    it('guard 关闭时不打印 console', () => {
      window.__chatTrace = false;
      const outcome: AnswerGateOutcome = { verdict: 'no_evidence_blocked', message: 'no evidence' };
      traceV2AnswerGate('sess-1', outcome);
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('low_risk：console 含引用数，sink payload 全量转发', () => {
      const outcome: AnswerGateOutcome = {
        verdict: 'low_risk',
        promotion: { ok: true, citations: [{ alias: 'src_1', candidateRef: 'cand-1', evidenceId: 'ev-1' }], issues: [] },
      };
      traceV2AnswerGate('sess-1', outcome);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('引用 1 条'));
      expect(sinkSpies.sinkAnswerGateIO).toHaveBeenCalledWith('sess-1', outcome);
    });

    it('mechanical_fail：console 含问题数', () => {
      const outcome: AnswerGateOutcome = {
        verdict: 'mechanical_fail',
        issues: [{ code: 'no_citations', message: '零引用' }],
      };
      traceV2AnswerGate('sess-1', outcome);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('机械问题 1 个'));
    });
  });

  describe('traceV2AnswerReview', () => {
    it('guard 关闭时不打印 console', () => {
      window.__chatTrace = false;
      const result: SemanticReviewResult = { schemaVersion: 1, checks: [] };
      traceV2AnswerReview('sess-1', result);
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('含违规项：console 列出违规码，sink payload 全量转发', () => {
      const result: SemanticReviewResult = {
        schemaVersion: 1,
        checks: [
          { code: 'citation_mismatch', severity: 'material', analysis: '无支撑' },
        ],
      };
      traceV2AnswerReview('sess-1', result);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('违规 1 项'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('citation_mismatch'));
      expect(sinkSpies.sinkAnswerReviewIO).toHaveBeenCalledWith('sess-1', result);
    });

    it('degraded:true：console 提示审查器降级，不列违规码', () => {
      const result: SemanticReviewResult = { schemaVersion: 1, checks: [], degraded: true };
      traceV2AnswerReview('sess-1', result);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('降级'));
      expect(sinkSpies.sinkAnswerReviewIO).toHaveBeenCalledWith('sess-1', result);
    });
  });

  describe('traceV2AnswerRepair', () => {
    it('guard 关闭时不打印 console', () => {
      window.__chatTrace = false;
      traceV2AnswerRepair('sess-1', { trigger: 'gate_mechanical_fail', repairCount: 0, issueCount: 1 });
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('console 含触发原因与 repairCount，sink payload 转发', () => {
      const info = { trigger: 'review_blocking' as const, repairCount: 0, issueCount: 2 };
      traceV2AnswerRepair('sess-1', info);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('review_blocking'));
      expect(sinkSpies.sinkAnswerRepairIO).toHaveBeenCalledWith('sess-1', info);
    });
  });

  describe('traceV2AnswerFinalize', () => {
    it('guard 关闭时不打印 console', () => {
      window.__chatTrace = false;
      traceV2AnswerFinalize('sess-1', { destination: 'finalize', coverage: 'complete' });
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('console 含归宿与 coverage，sink payload 转发', () => {
      const info = { destination: 'fallback' as const, coverage: 'partial' as const };
      traceV2AnswerFinalize('sess-1', info);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('fallback'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('coverage=partial'));
      expect(sinkSpies.sinkAnswerFinalize).toHaveBeenCalledWith('sess-1', info);
    });

    it('no_evidence_blocked 无 coverage 字段时不打印 coverage 段', () => {
      traceV2AnswerFinalize('sess-1', { destination: 'no_evidence_blocked' });
      const calls = logSpy.mock.calls.map((c: unknown[]) => c[0] as string);
      expect(calls.some((line: string) => line.includes('no_evidence_blocked'))).toBe(true);
      expect(calls.some((line: string) => line.includes('coverage='))).toBe(false);
    });
  });

  describe('traceV2SummaryMaintenance（A3-d）', () => {
    it('guard 关闭时不打印 console，但照常落盘', () => {
      window.__chatTrace = false;
      traceV2SummaryMaintenance('conv-1', { result: 'skipped', batches: 0 });
      expect(logSpy).not.toHaveBeenCalled();
      expect(sinkSpies.sinkSummaryMaintenance).toHaveBeenCalledTimes(1);
    });

    it('console 摘要含结论与计数，sink payload 原样转发', () => {
      const info = {
        result: 'updated' as const,
        batches: 2,
        fieldCounts: { constraints: 3, referents: 1 },
        rejectedByShape: 2,
        rejectedByRef: 1,
        stateTokens: 640,
      };
      traceV2SummaryMaintenance('conv-1', info);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('updated'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('批数=2'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('外形拒收=2'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('ref拒收=1'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('state≈640token'));
      expect(sinkSpies.sinkSummaryMaintenance).toHaveBeenCalledWith('conv-1', info);
    });

    it('零拒收时 console 不打印拒收段（skipped 也照常落一条）', () => {
      traceV2SummaryMaintenance('conv-1', { result: 'skipped', batches: 0 });
      const calls = logSpy.mock.calls.map((c: unknown[]) => c[0] as string);
      expect(calls.some((line: string) => line.includes('skipped'))).toBe(true);
      expect(calls.some((line: string) => line.includes('拒收'))).toBe(false);
      expect(sinkSpies.sinkSummaryMaintenance).toHaveBeenCalledTimes(1);
    });
  });

  describe('describe() 循环事件翻译（AgentV2TraceEventSink）', () => {
    const base = { schemaVersion: 1 as const, runId: 'run-1', taskId: 'task-1', timestamp: '2026-01-01T00:00:00Z' };

    it('research_loop_started/research_turn_started/research_tool_started 均有 console 翻译', () => {
      const sink = new AgentV2TraceEventSink();
      const events: AgentRuntimeEvent[] = [
        { ...base, type: 'research_loop_started', scopeSummary: '《深度工作》' },
        { ...base, type: 'research_turn_started', turnIndex: 1 },
        { ...base, type: 'research_tool_started', tool: 'search_books', summary: 'q' },
        { ...base, type: 'research_tool_finished', tool: 'search_books', status: 'ok', summary: 'q' },
        { ...base, type: 'research_forced_closure', reason: 'max_turns', turnIndex: 3 },
        { ...base, type: 'research_answer_pending', coverage: 'complete' },
        { ...base, type: 'research_turn_violation', violation: 'unknown_tool', dropped: 1 },
      ];
      events.forEach(e => sink.emit(e));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('《深度工作》'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('第 1 轮开始'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('search_books 开始'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('search_books ok'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('强制收口'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('reason=max_turns'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('coverage=complete'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('丢弃 1 个调用'));
    });

    it('Trace v2 相位事件有 console 翻译（结构化字段，不含模型文本）', () => {
      const sink = new AgentV2TraceEventSink();
      sink.emit({
        ...base,
        type: 'research_agent_phase_started',
        traceSchemaVersion: 2,
        phase: 'assessing',
        acquisitionIndex: 2,
        evidenceRevisionId: 'rev_a',
      });
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[研究相位] assessing'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('取证#2'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('revision=rev_a'));
    });
  });
});
