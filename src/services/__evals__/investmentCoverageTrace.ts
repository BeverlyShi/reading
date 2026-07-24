import {
  setTraceCorrelation,
  setTraceObserver,
  type TracePhase,
  type TraceRecord,
} from '../aiChatTraceSink';

export interface InvestmentTraceMetrics {
  phaseElapsedMs: Record<Exclude<TracePhase, null>, number>;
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
    phaseElapsedMs: { probe: 0, research: 0, answer: 0, review: 0 },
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
      && ['Probe', 'Research', 'Answer', 'Review'].includes(record.label ?? '')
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
