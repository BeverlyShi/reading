/**
 * appEntryV2Assembly.ts — 生产环境 researcherLoop / answerV2 服务装配（BEV-375）
 *
 * appEntry.ts 只调用本文件导出的工厂，自身不再直接拼装这棵依赖树——registry/transcript
 * 持久层端口 + toolExecutor 的检索四件套（resolveResources/searchBooks/searchWeb/
 * readWebpage）+ Loop Guard，比 v1 probe/research/answer 三件套的装配复杂得多，独立成文件
 * 守 appEntry.ts 的可读性（appEntry.ts 头注释的职责边界只谈「组装生产 services」，具体怎么
 * 拼不该占满整个文件）。
 *
 * 生产默认资源绑定：resolveResources/searchBooks/searchWeb 走各自模块的真实实现，
 * readWebpage 走 webReadService，webAvailable 走 webSearchService.isWebSearchAvailable
 *（v1 固定阶段链实现曾有一份同款绑定，已随 BEV-375 该链下线删除；现在这是唯一的一份）。
 */

import { readWebpage } from '../webReadService';
import { isWebSearchAvailable } from '../webSearchService';
import { registryStore, transcriptStore } from './persistence';
import { resolveResources } from './research/resourceResolver';
import { searchBooks } from './research/tools/searchBooks';
import { searchWeb } from './research/tools/searchWeb';
import { createResearcherCallService } from './research/researcherCall';
import { createActionResolverService } from './research/actionResolver';
import { createSufficiencyGateService } from './research/sufficiencyGate';
import { createLoopGuard, DEFAULT_LOOP_LIMITS } from './research/loopGuard';
import { createResearcherLoopService, type ResearcherLoopService } from './research/loopDriver';
import type { ResearcherLoopRegistryDeps } from './research/loopTypes';
import type { ToolExecutorDeps } from './research/toolExecutor';
import { createReviewServiceV2 } from './answer/reviewServiceV2';
import { createRepairServiceV2 } from './answer/repairServiceV2';
import { createComposeServiceV2 } from './answer/composeServiceV2';
import type { AgentEventSink, AgentRepository, AnswerServiceV2 } from './services';

/** ResearcherLoopRegistryDeps 全量来自 persistence/registryStore.ts 的桶导出，字段名与函数名一一对应 */
function productionRegistry(): ResearcherLoopRegistryDeps {
  return {
    createResearchSessionV2: registryStore.createResearchSessionV2,
    loadResearchSessionV2: registryStore.loadResearchSessionV2,
    setSessionStatusV2: registryStore.setSessionStatusV2,
    addElapsedMs: registryStore.addElapsedMs,
    setSessionTermination: registryStore.setSessionTermination,
    markForcedClosure: registryStore.markForcedClosure,
    markAnswerPending: registryStore.markAnswerPending,
    insertAttempt: registryStore.insertAttempt,
    attemptById: registryStore.attemptById,
    rawResultOf: registryStore.rawResultOf,
    settleAttempt: registryStore.settleAttempt,
    registerCandidate: registryStore.registerCandidate,
    candidateByResultId: registryStore.candidateByResultId,
    candidatesByAction: registryStore.candidatesByAction,
    seenEffectiveFingerprints: registryStore.seenEffectiveFingerprints,
    // P1-1：evidence-gap 组合指纹判重，见 research/tools/toolGate.ts 第 7 道闸。
    consumedGapFingerprints: registryStore.consumedGapFingerprints,
    deriveBudgetState: registryStore.deriveBudgetState,
    completedSourceRefs: registryStore.completedSourceRefs,
    candidateByAlias: registryStore.candidateByAlias,
    completedReadPageAttemptByUrl: registryStore.completedReadPageAttemptByUrl,
    citableCandidatesForSession: registryStore.citableCandidatesForSession,
    // 阶段 2：Evidence Revision 的批次切分事实，见 research/evidenceRevision.ts。
    candidateAcquisitionTurns: registryStore.candidateAcquisitionTurns,
    // P0-3：Evidence Assessment supportingAliases 合法性校验 + all_required_supported 落库。
    knownAliasOrdinals: registryStore.knownAliasOrdinals,
    markSemanticSufficientClosure: registryStore.markSemanticSufficientClosure,
    // #16：assessment/gapId 结构必填的防死锁一次性豁免开关，见 research/tools/toolGate.ts 第 9 道闸。
    assessmentViolationOccurred: registryStore.assessmentViolationOccurred,
  };
}

export interface CreateProductionResearcherLoopInput {
  repository: AgentRepository;
  eventSink: AgentEventSink;
  now?: () => string;
}

export function createProductionResearcherLoop(
  input: CreateProductionResearcherLoopInput,
): ResearcherLoopService {
  const registry = productionRegistry();
  const toolExecutor: ToolExecutorDeps = {
    registry,
    resolveResources: params => resolveResources(params),
    webAvailable: isWebSearchAvailable,
    searchBooks: params => searchBooks(params),
    searchWeb: action => searchWeb(action),
    readWebpage,
  };
  return createResearcherLoopService({
    repository: input.repository,
    registry,
    transcript: {
      upsertTranscriptEntry: transcriptStore.upsertTranscriptEntry,
      loadTranscript: transcriptStore.loadTranscript,
    },
    toolExecutor,
    // WP-13（§五-阶段4 第 6 项的**批准偏离**）：方案要求本阶段就不再构造旧 Researcher 模型
    // 服务，但 Evidence Decision Policy 目前只覆盖 relevance + 目标资源语言唯一可判的会话；
    // coverage 任务与纯网页/多语言 scope 没有任何语义判官，切断即等于让这些会话在首轮空转
    // 收口。故仍装配它，但**只有 Gate 不可用的会话可达**（loopDriver.legacyResearcherChannel），
    // relevance + 可判语言的会话全程零 Researcher 调用。**阶段 5 复合 Gate 落地后，这一行与
    // research/researcherCall.ts、researcherPrompt.ts、研究/收口工具面一并删除。**
    call: createResearcherCallService(),
    sufficiencyGate: createSufficiencyGateService(),
    // WP-13（§3.6 第 3 条路径）：可选 Action Resolver——常规轮不触发，只在 Gate 意图无法确定性
    // 映射或首次 no-revision 换向时被问一次（全会话至多一次换向）。
    actionResolver: createActionResolverService(),
    eventSink: input.eventSink,
    guard: createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: registryStore.newCandidateCountsByTurn,
      loadTranscript: transcriptStore.loadTranscript,
      citableCandidatesForSession: registryStore.citableCandidatesForSession,
    }),
    now: input.now ?? (() => new Date().toISOString()),
  });
}

/** review/repair/compose 各自走 answer/ 下同名文件的默认 chatComplete 实现 */
export function createProductionAnswerV2(): AnswerServiceV2 {
  const reviewer = createReviewServiceV2();
  const repairer = createRepairServiceV2();
  const composer = createComposeServiceV2();
  return {
    review: (params, signal) => reviewer.review(params, signal),
    repair: (params, signal) => repairer.repair(params, signal),
    compose: (params, signal) => composer.compose(params, signal),
  };
}
