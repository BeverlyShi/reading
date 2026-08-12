import {
  setTraceCorrelation,
  setTraceObserver,
  type TraceRecord,
} from '../aiChatTraceSink';

type InvestmentPhase = 'research' | 'answer' | 'review';

export interface InvestmentTraceMetrics {
  phaseElapsedMs: Record<InvestmentPhase, number>;
  researchRounds: number;
  toolCalls: number;
  tokenUsage: {
    prompt: number;
    completion: number;
    total: number;
  };
  exitReason: string;
  evidenceCount: number;
  sufficiencyLevel: string;
  traceEventCount: number;
}

export function createInvestmentTraceCollector(
  runId: string,
  questionId: string,
  agentVersion: string,
) {
  const metrics: InvestmentTraceMetrics = {
    phaseElapsedMs: { research: 0, answer: 0, review: 0 },
    researchRounds: 0,
    toolCalls: 0,
    tokenUsage: { prompt: 0, completion: 0, total: 0 },
    exitReason: '',
    evidenceCount: 0,
    sufficiencyLevel: '',
    traceEventCount: 0,
  };

  const observe = (record: TraceRecord) => {
    if (record.runId !== runId || record.questionId !== questionId) return;
    metrics.traceEventCount++;

    if (
      record.kind === 'timing'
      && record.phase
      && record.phase !== 'probe'
      && ['Research', 'Answer', 'Review'].includes(record.label ?? '')
    ) {
      metrics.phaseElapsedMs[record.phase] += record.elapsedMs ?? 0;
    }
    if (record.kind === 'usage') {
      metrics.tokenUsage.prompt += record.promptTokens ?? 0;
      metrics.tokenUsage.completion += record.completionTokens ?? 0;
      metrics.tokenUsage.total += record.totalTokens ?? 0;
    }
    if (record.kind === 'decision') {
      metrics.toolCalls += record.toolNames?.length ?? 0;
    }
    if (record.kind === 'research_round') {
      metrics.researchRounds = Math.max(metrics.researchRounds, record.round ?? 0);
    }
    // BEV-360 修复：v1 走 sinkDecision/sinkResearchRound（kind='decision'/'research_round'），
    // v2 走 sinkAgentRuntimeEvent（kind='agent_runtime'，见 aiChatTraceSink.ts）——两条链路
    // 从不重叠，v2 的真实工具调用/研究轮次只能从 runtimeEvent.type 里取。research_tool_started
    // 每条真实执行的检索/读页调用发一次（research/loopLand.ts），research_turn_started 每轮
    // 发一次（research/loopDriver.ts mainLoop）——turnIndex 从 0 起，取 max+1 即"跑了几轮"。
    if (record.kind === 'agent_runtime' && record.runtimeEvent) {
      const event = record.runtimeEvent;
      if (event.type === 'research_tool_started') {
        metrics.toolCalls += 1;
      }
      if (event.type === 'research_turn_started') {
        metrics.researchRounds = Math.max(metrics.researchRounds, event.turnIndex + 1);
      }
    }
    if (record.kind === 'exit') {
      metrics.exitReason = record.reason ?? metrics.exitReason;
    }
    if (record.kind === 'evidence_summary') {
      metrics.evidenceCount = record.evidenceCount ?? metrics.evidenceCount;
      metrics.sufficiencyLevel = record.sufficiencyLevel ?? metrics.sufficiencyLevel;
      metrics.exitReason = record.reason ?? metrics.exitReason;
    }
  };

  return {
    start() {
      setTraceCorrelation({ runId, questionId, agentVersion });
      setTraceObserver(observe);
    },
    stop(): InvestmentTraceMetrics {
      setTraceObserver(null);
      setTraceCorrelation(null);
      const phaseElapsedMs = {
        ...metrics.phaseElapsedMs,
        answer: Math.max(0, metrics.phaseElapsedMs.answer - metrics.phaseElapsedMs.review),
      };
      return {
        ...metrics,
        phaseElapsedMs,
        tokenUsage: { ...metrics.tokenUsage },
      };
    },
  };
}
