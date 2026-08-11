/**
 * answer/finalizeAgentAnswer.ts — agent 循环的出口收口（纯计算 + 注入式登记簿依赖）
 *
 * 从接线层（agentAnswerActor.ts）抽出来的一段：驱动器给出的答案文本 → 判定 coverage →
 * 归一化引用标记 → 引用即晋升（软校验）→ 渲染 FinalAnswer。这一段完全不碰 runtime 事件、
 * trace 与幂等 operation，那三件仍是接线层的职责——所以它可以带着内存登记簿单跑，供 Lab
 * 与对拍测试复用同一条收口链，而不是各写一份必然漂移的近似实现。
 */

import { normalizeCitationMarkers } from './citations';
import { renderFinalAnswerV2 } from './renderAnswerV2';
import type { AgentGuardEvent } from '../agent/guards';
import type { InsertEvidenceV2Input } from '../persistence/registryEvidenceStore';
import type { EvidenceV2Record, FinalAnswer, SearchCandidateRecord, TaskContract } from '../protocol';
import { validateAndPromoteCitations, type PromotionOutcome } from '../research/citationPromotion';
import type { ChunkSentence } from '../../citationLocator';

/** 护栏收口（区别于 dedup 拦截）：命中即本次交付按 partial 计，并在正文末尾附一行说明 */
export const CLOSURE_GUARD_KINDS: ReadonlySet<AgentGuardEvent['kind']> = new Set([
  'budget_exhausted',
  'round_exhausted',
  'page_reads_exhausted',
  'token_cap',
]);

/**
 * 触顶说明（方案 §2.6）：不区分是轮数、检索次数还是 token 触顶——那是内部实现细节；
 * 用户需要的只是「资料可能不完整」这个信号，所以统一一句轻量说明，不做醒目警告。
 */
export const CLOSURE_NOTE = '（本次检索达到上限，以上基于已获取的资料作答。）';

export interface FinalizeAgentAnswerInput {
  researchSessionId: string;
  conversationId: string;
  contract: Pick<TaskContract, 'sourceConstraint'>;
  /** 驱动器交出的答案正文（未归一化引用标记） */
  answerText: string;
  guardEvents: readonly AgentGuardEvent[];
}

export interface FinalizeAgentAnswerDeps {
  candidateByAlias: (
    researchSessionId: string,
    aliasOrdinal: number,
  ) => Promise<SearchCandidateRecord | null>;
  /** 完整记录（不只是 { id }）：渲染层要读 payload 才拼得出 evidence 展示项 */
  evidenceByCandidateRef: (
    researchSessionId: string,
    candidateRef: string,
  ) => Promise<EvidenceV2Record | null>;
  insertEvidenceV2: (input: InsertEvidenceV2Input) => Promise<void>;
  chunkSentences: (chunkId: string) => Promise<ChunkSentence[]>;
}

export interface FinalizeAgentAnswerOutcome {
  finalAnswer: FinalAnswer;
  promotion: PromotionOutcome;
  coverage: 'complete' | 'partial';
  /** 归一化并（触顶时）附过说明的正文，晋升与渲染读的都是它 */
  answerDraft: string;
}

export async function finalizeAgentAnswer(
  input: FinalizeAgentAnswerInput,
  deps: FinalizeAgentAnswerDeps,
): Promise<FinalizeAgentAnswerOutcome> {
  const forced = input.guardEvents.some(event => CLOSURE_GUARD_KINDS.has(event.kind));
  const coverage = forced ? 'partial' : 'complete';
  const answerDraft = normalizeCitationMarkers(input.answerText)
    + (forced ? `\n\n${CLOSURE_NOTE}` : '');
  const promotion = await validateAndPromoteCitations(
    {
      sessionId: input.researchSessionId,
      conversationId: input.conversationId,
      contract: input.contract,
      answerDraft,
    },
    {
      candidateByAlias: deps.candidateByAlias,
      evidenceByCandidateRef: deps.evidenceByCandidateRef,
      insertEvidenceV2: deps.insertEvidenceV2,
      chunkSentences: deps.chunkSentences,
    },
    // 出口软校验（方案 §2.5）：引用问题只打标不拦截，能晋升的照常晋升——
    // 引用对不上绝不该让用户拿不到答案。
    { soft: true },
  );
  const evidenceByCandidateRef = new Map<string, EvidenceV2Record>();
  for (const citation of promotion.citations) {
    const evidence = await deps.evidenceByCandidateRef(
      input.researchSessionId,
      citation.candidateRef,
    );
    if (evidence) evidenceByCandidateRef.set(citation.candidateRef, evidence);
  }
  const finalAnswer = renderFinalAnswerV2({
    answerDraft,
    coverage,
    citations: promotion.citations,
    evidenceByCandidateRef,
  });
  return { finalAnswer, promotion, coverage, answerDraft };
}
