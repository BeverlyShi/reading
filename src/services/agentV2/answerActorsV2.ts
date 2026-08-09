/**
 * answerActorsV2.ts — v2 终端作答闸门 actor：validateAnswer/reviewAnswer/repairAnswer/
 * finalizeAnswer/fallbackAnswerV2（BEV-376）
 *
 * 只在 services.researcherLoop 装配时被状态机触达（workflowMachine.ts 新增的
 * validating_answer/reviewing_answer/repairing_answer/finalizing_answer/
 * summarizing_evidence_v2 五个状态）。answerActors.ts 的 answerDirect 链路完全不动、
 * 不受影响（v1 的 answering/reviewing/repairing/finalizing/summarizing_evidence 均已下线）。
 *
 * 每个 actor 都先从「research」operation 结果（services.researcherLoop 装配时它落的是
 * ResearcherLoopOutcome）重建 answer_submitted 语义，需要修复稿时再叠一层「answer_repair」
 * operation 结果——同 v1 answerActors.ts 按 repairCount 决定读 compose 还是 repair 草稿的
 * 手法。registry 侧数据（会话/候选/证据）直接读 persistence/registryStore.ts，不经过
 * AgentWorkflowServices 的可选端口（ResearchRegistryPort 目前只服务 loopDriver 自己，
 * 且未接线；这里直接对接持久层是与 loopDriver.ts 一致的现实选择，见 BEV-376 实现报告）。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  assertAnswerRepairOutput,
  assertFinalAnswer,
  assertResearcherLoopOutcome,
  assertSemanticReviewResult,
  aliasFor,
  type AnswerRepairOutput,
  type CitationQuote,
  type EvidenceV2Record,
  type FrozenTask,
  type ResearchOutcome,
  type ResearchSessionV2,
  type ResearcherLoopOutcome,
  type SearchCandidateRecord,
  type SemanticReviewCheck,
  type SemanticReviewResult,
  type SubmissionOrigin,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import { registryStore, transcriptStore } from './persistence';
import { inferSubmissionOriginFromTranscript, SYSTEM_FORCED_SUBMIT_LIMITATION } from './research/loopDriver';
import type { AgentWorkflowServices } from './services';
import {
  assertAnswerGateOutcome,
  runAnswerGate,
  type AnswerGateOutcome,
  type AnswerGateRegistryDeps,
} from './answer/answerGate';
import { blockingChecksV2 } from './answer/issueSeverity';
import { createReviewServiceV2 } from './answer/reviewServiceV2';
import type { ReviewV2PriorViolation } from './answer/reviewPayloadV2';
import {
  createRepairServiceV2,
  repairExcerptCharsFor,
  type RepairAllowlistEntry,
  type RepairV2Issue,
} from './answer/repairServiceV2';
import { applyOutcomeDecision, createComposeServiceV2, type ComposeV2Input } from './answer/composeServiceV2';
import { researchOutcomeFromSession } from './research/researchOutcome';
import { salvageDraftByExcerpts } from './answer/salvageDraftV2';
import { validateAndPromoteCitations } from './research/citationPromotion';
import { buildFallbackSummaryV2, buildFallbackSummaryV2FromCandidates, NoFallbackEvidenceError } from './answer/fallbackSummaryV2';
import { renderFinalAnswerV2 } from './answer/renderAnswerV2';
import { filterCitationQuotesToDraft, normalizeCitationMarkers, replaceCitationMarkers } from './answer/citations';
import { fetchChunkSentences } from '../citationLocator';
import {
  traceV2AnswerFinalize, traceV2AnswerGate, traceV2AnswerRepair, traceV2AnswerReview,
} from './traceAdapter';
import { completed, taskFor, withPhaseEvents, type WorkflowActorInput } from './workflowActorShared';

interface SubmissionV2 {
  coverage: 'complete' | 'partial';
  answerDraft: string;
  limitations?: string[];
  /** BEV-378 P0：与 answerDraft 同源的逐字引文依据，随基准文本一起流经 gate/review/repair */
  citationQuotes?: CitationQuote[];
}

/**
 * BEV-368 事故修复（E1）：这里是 gate/review/repair/finalize/fallback 每个 actor 重建
 * submission 的唯一共同上游，归一化 [cite:src_N] 等常见变体后再往下传，保证「解析出来
 * 判定的引用」与「终稿正文里实际展示的标记」是同一份文本——不是只在校验时临时改一下。
 *
 * BEV-360：优先级 repaired > composed > 研究环原始草稿——净室 compose（validateAnswer
 * 内一次性执行）产物取代环内草稿作为整条作答链的基准文本，repair 修的也是它。
 */
function submissionFrom(
  outcome: Extract<ResearcherLoopOutcome, { kind: 'answer_submitted' }>,
  composed?: AnswerRepairOutput,
  repaired?: AnswerRepairOutput,
): SubmissionV2 {
  const source = repaired ?? composed ?? outcome;
  return {
    coverage: source.coverage,
    answerDraft: normalizeCitationMarkers(source.answerDraft),
    ...(source.limitations ? { limitations: source.limitations } : {}),
    // BEV-378 P0：引文依据必须与 answerDraft 取自同一个 source——混用（如拿 composed 的正文
    // 配 outcome 的引文）会让验真对着另一份文本做，既误判又掩盖真问题。
    ...(source.citationQuotes ? { citationQuotes: source.citationQuotes } : {}),
  };
}

/**
 * BEV-368 R4：审查（含复审）降级后走到这里时，limitations 需注明"降级交付"，让用户知道
 * 这不是普通的证据不足兜底，而是审查器本身没能完成判定——按 repairCount 对应审查
 * operation 一次性回查是否命中降级标记（不需要全量重扫，attempt 与 review actor 写入时一致）。
 */
const REVIEW_DEGRADED_LIMITATION = '语义审查未能完成，降级交付证据要点';

async function reviewDegradedLimitation(
  services: AgentWorkflowServices,
  taskId: string,
  repairCount: number,
): Promise<string | undefined> {
  const op = await services.repository.loadOperation(operationId(taskId, 'answer_review', repairCount));
  const degraded = op?.status === 'completed' && (op.result as { degraded?: boolean } | undefined)?.degraded === true;
  return degraded ? REVIEW_DEGRADED_LIMITATION : undefined;
}

function summaryOfCandidate(candidate: SearchCandidateRecord): string {
  const facts = candidate.sourceFacts as {
    bookTitle?: string;
    chapterTitle?: string;
    title?: string;
    url?: string;
  };
  if (candidate.sourceType === 'book') {
    return facts.chapterTitle ? `${facts.bookTitle ?? ''} · ${facts.chapterTitle}` : (facts.bookTitle ?? '');
  }
  return facts.title ?? facts.url ?? '';
}

export function createAnswerActorsV2(services: AgentWorkflowServices) {
  const now = services.now ?? (() => new Date().toISOString());
  const gateDeps: AnswerGateRegistryDeps = {
    candidateByAlias: registryStore.candidateByAlias,
    insertEvidenceV2: registryStore.insertEvidenceV2,
    evidenceByCandidateRef: registryStore.evidenceByCandidateRef,
    // 来源类型判定的第一手真值（见 answerGate.ts AnswerGateRegistryDeps.candidateByRef）
    candidateByRef: registryStore.candidateByRef,
    evidenceForSession: registryStore.evidenceForSession,
    citableCandidatesForSession: registryStore.citableCandidatesForSession,
    // BEV-378 P0：引文验真的句级定位数据源。非 Tauri 环境天然返回空数组 → 降级为
    // 「验真通过、无句级定位」，不影响放行判定（见 research/quoteVerification.ts）。
    chunkSentences: fetchChunkSentences,
  };
  // services.answerV2 是测试/未来生产的注入点；缺省时各自走 chatComplete(...) 默认实现
  // （同 createAnswerService 之于 v1 answerActors.ts 的取舍）。
  const reviewer = services.answerV2 ?? createReviewServiceV2();
  const repairer = services.answerV2 ?? createRepairServiceV2();
  // BEV-360 净室 compose：注入了 answerV2 但没给 compose（既有测试桩）→ undefined，
  // validateAnswer 跳过净室成文（旧行为）；未注入 answerV2 → 默认 chatComplete 实现。
  const injectedCompose = services.answerV2?.compose?.bind(services.answerV2);
  const composeFn: ((input: ComposeV2Input, signal: AbortSignal) => Promise<AnswerRepairOutput>) | undefined =
    services.answerV2
      ? injectedCompose
      : (input, signal) => createComposeServiceV2().compose(input, signal);

  async function loadOutcome(
    task: FrozenTask,
    probeAttempt: number,
  ): Promise<Extract<ResearcherLoopOutcome, { kind: 'answer_submitted' }>> {
    const outcome = await completed(
      services,
      operationId(task.taskId, 'research', probeAttempt),
      assertResearcherLoopOutcome,
    );
    if (outcome.kind !== 'answer_submitted') {
      throw new Error(`answerActorsV2: research operation is not answer_submitted (got ${outcome.kind})`);
    }
    return outcome;
  }

  async function requireSession(researchSessionId: string): Promise<ResearchSessionV2> {
    const session = await registryStore.loadResearchSessionV2(researchSessionId);
    if (!session) throw new Error(`answerActorsV2: 找不到研究会话 ${researchSessionId}`);
    return session;
  }

  /**
   * P0-4b（BEV-368 §8.5）：「最后由谁提交」的唯一来源。优先信任 P0-4a 起原子写入的持久化列
   * session.submissionOrigin；老会话（该列恒 NULL）兜底扫描 transcript
   * （research/loopDriver.ts inferSubmissionOriginFromTranscript）——查不到 submit_answer
   * 调用时保守视为 system_fallback，不得乐观放行（同文档「老会话按保守兼容规则映射」）。
   *
   * WP-12：它只回答「谁提交的」；「为什么退出研究」由正交的 packageTrigger 回答，两者一起
   * 构成 Risk Gate 的路由信号（见 answer/answerGate.ts riskGateVerdict 的规则表）。
   */
  async function submissionOriginOf(session: ResearchSessionV2): Promise<SubmissionOrigin> {
    if (session.submissionOrigin) return session.submissionOrigin;
    const transcript = await transcriptStore.loadTranscript(session.researchSessionId);
    return inferSubmissionOriginFromTranscript(transcript) ?? 'system_fallback';
  }

  /**
   * WP-12（§3.8）：答案链读到的结构化研究结果。新运行由 research/loopLand.ts 在收口时组装、
   * 随 research operation 一起落库，这里原样取用；WP-12 之前落库的 operation 没有这一段
   * （恢复/重放老任务），从会话列 + transcript 确定性兼容派生，不猜、不迁移数据。
   */
  async function researchOutcomeOf(
    outcome: Extract<ResearcherLoopOutcome, { kind: 'answer_submitted' }>,
    session: ResearchSessionV2,
  ): Promise<ResearchOutcome> {
    if (outcome.researchOutcome) return outcome.researchOutcome;
    const transcript = await transcriptStore.loadTranscript(session.researchSessionId);
    return researchOutcomeFromSession({
      session,
      transcript,
      submissionOrigin: await submissionOriginOf(session),
      args: {
        coverage: outcome.coverage,
        ...(outcome.limitations ? { limitations: outcome.limitations } : {}),
        ...(outcome.citationQuotes ? { citationQuotes: outcome.citationQuotes } : {}),
      },
    });
  }

  /**
   * BEV-360：repair 额度提到 2 次后，repair operation 按 repairCount 分 key（第 N 次修复
   * 落 'answer_repair':N-1，与 gate/review 按 repairCount 分 key 的既有约定对齐；probeAttempt=0
   * 的常规任务上第一次修复的 id 与旧 keying 相同，旧数据恢复不受影响）。
   * 当前生效的修复稿 = 最近一次，即 attempt = repairCount - 1。
   */
  async function loadRepairedIfAny(
    task: FrozenTask,
    repairCount: number,
  ): Promise<AnswerRepairOutput | undefined> {
    if (repairCount === 0) return undefined;
    return completed(
      services,
      operationId(task.taskId, 'answer_repair', repairCount - 1),
      assertAnswerRepairOutput,
    );
  }

  /** BEV-360：净室 compose 产物（validateAnswer 内一次性生成）；未生成过 → undefined */
  async function loadComposedIfAny(
    task: FrozenTask,
    probeAttempt: number,
  ): Promise<AnswerRepairOutput | undefined> {
    const op = await services.repository.loadOperation(operationId(task.taskId, 'answer_compose', probeAttempt));
    if (op?.status !== 'completed') return undefined;
    assertAnswerRepairOutput(op.result);
    return op.result;
  }

  /** 从 fromAttempt 向 0 回溯，取最近一次已完成的语义审查结果；一次都没有 → undefined */
  async function latestReviewResult(
    taskId: string,
    fromAttempt: number,
  ): Promise<SemanticReviewResult | undefined> {
    for (let attempt = fromAttempt; attempt >= 0; attempt -= 1) {
      const op = await services.repository.loadOperation(operationId(taskId, 'answer_review', attempt));
      if (op?.status === 'completed') {
        assertSemanticReviewResult(op.result);
        return op.result;
      }
    }
    return undefined;
  }

  /**
   * BEV-360 复测修复：封闭复审（提示词已要求、但模型可能仍漏）不回带 claimExcerpt 时，
   * 从更早的审查记录里按 code 借用——封闭复审只能重判 priorViolations 里的旧问题，
   * 每个"仍未解决"项都对应某条带 excerpt 的原始 violation，借用在语义上是成立的。
   * 借不到的项保持无 excerpt，由 salvage 的严格规则兜底（定位不全则不抢救）。
   */
  async function enrichChecksWithPriorExcerpts(
    taskId: string,
    fromAttempt: number,
    checks: SemanticReviewCheck[],
  ): Promise<SemanticReviewCheck[]> {
    if (checks.every(check => check.claimExcerpt)) return checks;
    const pool: SemanticReviewCheck[] = [];
    for (let attempt = fromAttempt; attempt >= 0; attempt -= 1) {
      const op = await services.repository.loadOperation(operationId(taskId, 'answer_review', attempt));
      if (op?.status !== 'completed') continue;
      assertSemanticReviewResult(op.result);
      pool.push(...blockingChecksV2(op.result.checks).filter(check => check.claimExcerpt));
    }
    const used = new Set<string>();
    return checks.map(check => {
      if (check.claimExcerpt) return check;
      const donor = pool.find(c => c.code === check.code && c.claimExcerpt && !used.has(c.claimExcerpt));
      if (!donor?.claimExcerpt) return check;
      used.add(donor.claimExcerpt);
      return { ...check, claimExcerpt: donor.claimExcerpt };
    });
  }

  /** citable 候选 → compose 的证据输入（别名 + 来源摘要 + 引文原文，与 Reviewer 的 quote 同源） */
  function composeEvidenceOf(candidates: SearchCandidateRecord[]): ComposeV2Input['evidence'] {
    return [...candidates]
      .sort((a, b) => a.aliasOrdinal - b.aliasOrdinal)
      .map(candidate => ({
        alias: aliasFor(candidate.aliasOrdinal),
        sourceType: candidate.sourceType,
        summary: summaryOfCandidate(candidate),
        quote: candidate.snippet,
      }));
  }

  /**
   * BEV-360 复测发现：compose 会从笔记原文里把非法（not_citable）的 [[cite:src_N]] 标记
   * 原样抄进终稿——"非法别名不在 evidence 清单里"挡不住"藏在笔记正文里"。进 compose 前
   * 把笔记里的引用标记净化：合法别名保留（正确的锚点没必要丢），非法别名从标记中剔除，
   * 整个标记只剩非法别名时连标记一起删。
   */
  function sanitizeNotesCitations(text: string, legalAliases: ReadonlySet<string>): string {
    return replaceCitationMarkers(text, marker => {
      const kept = marker.aliases.filter(alias => legalAliases.has(alias));
      return kept.length > 0 ? `[[cite:${kept.join(',')}]]` : '';
    });
  }

  /**
   * 证据边界收口修复：systemForcedSubmit（research/loopDriver.ts）为满足 answerGate 机械层
   * "partial 必须非空 limitations" 而塞进研究环草稿的样板 limitation 是纯过程叙事
   * （"强制收口未获模型配合""未经模型综合"），不是内容性缺口。compose 是唯一负责成文的
   * 环节，这句话一旦留在 outcome.limitations 里就会被系统原样附加进用户可见的终稿——
   * 进 compose 前过滤掉，不让生产流程内部状态泄漏。滤空后仍是 partial 时由
   * composeServiceV2.ts 的 COMPOSE_PARTIAL_FALLBACK_LIMITATION 补一句内容性说明。
   */
  function filterSystemForcedLimitation(limitations: string[] | undefined): string[] | undefined {
    if (!limitations) return undefined;
    const filtered = limitations.filter(l => l !== SYSTEM_FORCED_SUBMIT_LIMITATION);
    return filtered.length > 0 ? filtered : undefined;
  }

  return {
    validateAnswer: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerGateOutcome> => {
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const session = await requireSession(outcome.researchSessionId);
      const composedPrior = await loadComposedIfAny(task, input.probeAttempt);
      const repaired = await loadRepairedIfAny(task, input.repairCount);

      const id = operationId(task.taskId, 'answer_gate', input.repairCount);
      const gateOutcome = await withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.repairCount,
        recover: input.recover,
        now,
        validate: assertAnswerGateOutcome,
        execute: async () => {
          const [budget, rejectedCallCount, researchOutcome] = await Promise.all([
            registryStore.deriveBudgetState(session.researchSessionId),
            registryStore.rejectedAttemptCount(session.researchSessionId),
            researchOutcomeOf(outcome, session),
          ]);
          // WP-12：两个正交信号一起进 Risk Gate——谁提交的（submissionOrigin）与为何退出研究
          // （packageTrigger）。evidence_agent + gate_sufficient 是常规路径，不该被加码复核。
          const stats = {
            turnCount: budget.turnCount,
            rejectedCallCount,
            submissionOrigin: researchOutcome.submissionOrigin,
            packageTrigger: researchOutcome.packageTrigger,
          };
          // 研究环 submit_answer 已收窄为要点大纲（toolDefinitions.ts SUBMIT_ANSWER_DESCRIPTION，
          // 阅读 agent 延迟优化专项），不再是可直接发布的成文——净室 compose 是唯一负责成文的
          // 环节。首次过闸（repairCount=0 且尚未 compose 过）必须无条件先成文，再对成文结果
          // 跑 Gate；不得先用要点大纲跑 Gate 判定 low_risk 后跳过 compose 直接终审——那样会把
          // 要点大纲原样发布给用户（原「dry 预判 + low_risk 跳过 compose」快速路径已随此次
          // 收紧一并移除：research 草稿收窄后已不存在"足够安全可以跳过成文"的输出形态）。
          const composeEligible = composeFn !== undefined
            && input.repairCount === 0
            && composedPrior === undefined;

          let submission = submissionFrom(outcome, composedPrior, repaired);

          if (composeEligible) {
            // BEV-360 净室 compose：用「冻结契约 + 环内草稿笔记 + 仅 citable 证据引文」
            // 一次性重构终稿——非法别名不在 compose 输入里，not_citable/unknown_alias 类
            // 机械失败在构造上不可能复发；引文摆在眼前也从源头压低编造/错配率。
            // 嵌套幂等 op：崩溃重放时 compose 结果从 operations 表回放，不重复调模型。
            const notes = submission;
            try {
              const composed = await runIdempotentOperation({
                repository: services.repository,
                task,
                phase: 'answer',
                operationId: operationId(task.taskId, 'answer_compose', input.probeAttempt),
                attempt: input.probeAttempt,
                recover: input.recover,
                now,
                validate: assertAnswerRepairOutput,
                execute: async () => {
                  const citable = await registryStore.citableCandidatesForSession(session.researchSessionId);
                  const legalAliases = new Set(citable.map(c => aliasFor(c.aliasOrdinal)));
                  // WP-12：进 compose 的 outcome 先滤掉系统代提交的样板 limitation（纯过程叙事，
                  // 见 filterSystemForcedLimitation）——它既不进提示词，也不会被附加到终稿；
                  // 滤空后仍是 partial 时由 applyOutcomeDecision 给一句内容性兜底说明。
                  const composeOutcome: ResearchOutcome = {
                    ...researchOutcome,
                    limitations: filterSystemForcedLimitation(researchOutcome.limitations) ?? [],
                  };
                  const composed = await composeFn({
                    contract: session.contract,
                    outcome: composeOutcome,
                    // WP-13：evidence_agent 出口不产要点大纲（研究环不再写 draft，
                    // research/loopTypes.ts EVIDENCE_AGENT_DRAFT_PLACEHOLDER），notes 缺省——
                    // 把占位句当成"研究阶段留下的提纲"喂给成文模型只会是噪声。
                    ...(researchOutcome.submissionOrigin === 'evidence_agent'
                      ? {}
                      : { notes: { answerDraft: sanitizeNotesCitations(notes.answerDraft, legalAliases) } }),
                    evidence: composeEvidenceOf(citable),
                  }, signal);
                  // coverage/limitations 的唯一写入点：注入的 compose 替身即使回带自己的判定，
                  // 也一律被 outcome 的既定事实覆盖（§3.11「Compose 不得重新判定」）。
                  return applyOutcomeDecision(composed, composeOutcome);
                },
              });
              submission = submissionFrom(outcome, composed);
            } catch (error) {
              if (signal.aborted) throw error;
              // 净室成文失败：研究环 submit_answer 草稿已收窄为「要点大纲」（不是可发布成文），
              // 不得像旧行为那样把大纲原文当合法终稿沿用继续走 Gate——那正是本次收紧要堵的洞。
              // 视同 compose 不可用，直接判 fallback，交给既有的 summarizing_evidence_v2
              // 兜底摘要通道收口（与 R4 审查器两次不可用后的降级出口同构，见 workflowMachine.ts
              // `verdict === 'fallback'` 守卫）；不落库任何 answer_compose 结果，也不再对着
              // 大纲跑 runAnswerGate/晋升引用——避免污染 Evidence 表或被后续 repair/finalize 复用。
              console.warn('[agentV2] 净室终稿撰写失败，降级为证据摘要兜底（不沿用研究环大纲）:', error);
              return { verdict: 'fallback' as const, reason: 'compose_unavailable' };
            }
          }

          // Gate 只在成文（或已 composed/repaired 的产物）上跑一次，不再需要 dry 预判——
          // low_risk 判定天然作用于 composed 之后的正文，晋升写库一步到位。
          return runAnswerGate({
            session, submission, stats, repairCount: input.repairCount,
          }, gateDeps);
        },
      }));
      traceV2AnswerGate(session.researchSessionId, gateOutcome);
      return gateOutcome;
    },

    reviewAnswer: async (input: WorkflowActorInput, signal: AbortSignal): Promise<SemanticReviewResult> => {
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const session = await requireSession(outcome.researchSessionId);
      const composed = await loadComposedIfAny(task, input.probeAttempt);
      const repaired = await loadRepairedIfAny(task, input.repairCount);
      const submission = submissionFrom(outcome, composed, repaired);
      const gate = await completed(
        services,
        operationId(task.taskId, 'answer_gate', input.repairCount),
        assertAnswerGateOutcome,
      );
      if (gate.verdict !== 'needs_review') {
        throw new Error(`answerActorsV2: review requires needs_review gate verdict, got ${gate.verdict}`);
      }

      const citations = await Promise.all(gate.promotion.citations.map(async citation => {
        const evidence = await registryStore.evidenceByCandidateRef(
          session.researchSessionId,
          citation.candidateRef,
        );
        if (!evidence) {
          throw new Error(`answerActorsV2: evidence missing for candidate ${citation.candidateRef}`);
        }
        // BEV-378 P0：验真上线后 payload.quote 从整段 snippet 收窄成 1~3 句，只送 quote 会让
        // 「由同一材料其它句子支撑的论断」被误判成 fabricated_fact——审查压根看不到那些句子。
        // 补上整段材料（candidate.snippet），quote 与 material 各回答一个问题：模型自称依据
        // 什么 / 这条材料到底写了什么。候选查不到（理论上不会）时退化为只给 quote，行为同旧版。
        const candidate = await registryStore.candidateByRef(
          session.researchSessionId,
          citation.candidateRef,
        );
        return {
          alias: citation.alias,
          sourceType: evidence.sourceType,
          quote: evidence.payload.quote,
          ...(candidate ? { material: candidate.snippet } : {}),
          sourceFacts: evidence.payload.sourceFacts,
        };
      }));

      // BEV-368 R3：repairCount>=1 且此前记录过 blocking codes → 封闭复审，携带原
      // material violation 的完整记录（code + analysis/claimExcerpt），不只是 code 清单，
      // 任务收窄为逐条判断"是否已修复"（reviewServiceV2.ts / REVIEW_SYSTEM_PROMPT_V2）。
      // BEV-360：repair 额度提到 2 次后，priorViolations 取「触发本次修复的那次审查」
      // （attempt = repairCount - 1），不再硬编码首审。
      const isClosedReReview = input.repairCount >= 1
        && !!input.reviewBlockingCodes && input.reviewBlockingCodes.length > 0;
      let priorViolations: ReviewV2PriorViolation[] | undefined;
      if (isClosedReReview) {
        // 混合路径（语义修复之后又发生机械修复）下 repairCount-1 位置可能没有审查记录，
        // 从 repairCount-1 向 0 回溯取最近一次已完成的审查作为 prior。
        const priorReview = await latestReviewResult(task.taskId, input.repairCount - 1);
        priorViolations = priorReview
          ? blockingChecksV2(priorReview.checks).map(check => ({
              code: check.code,
              analysis: check.analysis,
              ...(check.claimExcerpt ? { claimExcerpt: check.claimExcerpt } : {}),
            }))
          : undefined;
      }

      const id = operationId(task.taskId, 'answer_review', input.repairCount);
      const result = await withPhaseEvents(services, task, 'review', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'review',
        operationId: id,
        attempt: input.repairCount,
        recover: input.recover,
        now,
        validate: assertSemanticReviewResult,
        execute: () => reviewer.review({
          contract: session.contract,
          answerDraft: submission.answerDraft,
          coverage: submission.coverage,
          limitations: submission.limitations,
          citations,
          ...(priorViolations && priorViolations.length > 0 ? { priorViolations } : {}),
        }, signal),
      }));
      traceV2AnswerReview(session.researchSessionId, result);
      return result;
    },

    repairAnswer: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerRepairOutput> => {
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const session = await requireSession(outcome.researchSessionId);
      // BEV-360：修复基线 = 上一次修复稿 > 净室 compose 产物 > 环内草稿——第二次修复
      // 修的是第一次的产物，不是从头再修原稿。
      const composed = await loadComposedIfAny(task, input.probeAttempt);
      const priorRepaired = await loadRepairedIfAny(task, input.repairCount);
      const submission = submissionFrom(outcome, composed, priorRepaired);

      // 触发本次修复的裁决在 attempt = 当前 repairCount 上（gate/review 均按 repairCount 分 key）
      const gate = await completed(
        services,
        operationId(task.taskId, 'answer_gate', input.repairCount),
        assertAnswerGateOutcome,
      );
      let issues: RepairV2Issue[];
      let trigger: 'gate_mechanical_fail' | 'review_blocking';
      if (gate.verdict === 'mechanical_fail') {
        trigger = 'gate_mechanical_fail';
        issues = gate.issues.map(issue => ({ code: issue.code, message: issue.message }));
      } else {
        trigger = 'review_blocking';
        const review = await completed(
          services,
          operationId(task.taskId, 'answer_review', input.repairCount),
          assertSemanticReviewResult,
        );
        issues = blockingChecksV2(review.checks).map(check => ({ code: check.code, message: check.analysis }));
      }
      traceV2AnswerRepair(session.researchSessionId, { trigger, repairCount: input.repairCount, issueCount: issues.length });

      const citableCandidates = await registryStore.citableCandidatesForSession(session.researchSessionId);
      // BEV-378 P0：节选长度按候选条数摊分（条数不裁——少列一个别名，repair 就只能删掉引用它
      // 的论断）。长会话能攒到 40+ 条候选，固定 600 字符会把 repair 上下文顶爆。
      const excerptChars = repairExcerptCharsFor(citableCandidates.length);
      const allowlist: RepairAllowlistEntry[] = citableCandidates.map(candidate => ({
        alias: aliasFor(candidate.aliasOrdinal),
        sourceType: candidate.sourceType,
        summary: summaryOfCandidate(candidate),
        // BEV-377 P1-3：供模型判断这条材料是否支持某个论断，从而把非法引用改挂到合法
        // 别名，而不是只能删除（见 repairServiceV2.ts RepairAllowlistEntry 头注释）。
        // BEV-378 P0：修复稿的 citationQuotes 也只能从这段节选里逐字取。
        excerpt: candidate.snippet.slice(0, excerptChars),
      }));

      // 第 N 次修复（N = 当前 repairCount，0 起）落 'answer_repair':N——probeAttempt=0 的
      // 常规任务上首次修复与旧 keying（probeAttempt）同 id，旧数据恢复不受影响。
      const id = operationId(task.taskId, 'answer_repair', input.repairCount);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.repairCount,
        recover: input.recover,
        now,
        validate: assertAnswerRepairOutput,
        execute: async () => {
          try {
            return await repairer.repair({
              answerDraft: submission.answerDraft,
              coverage: submission.coverage,
              limitations: submission.limitations,
              contract: session.contract,
              issues,
              allowlist,
            }, signal);
          } catch (error) {
            if (signal.aborted || !(error instanceof ProtocolValidationError)) throw error;
            // BEV-360：修复模型输出非法（截断/坏 JSON，重试后仍失败）不再杀死整个任务——
            // repair 是辅助改进步骤，它自身故障的正确归宿是"视同未修复"：原稿原样返回，
            // 链路照常走 re-gate / targeted re-review，最终落 salvage/兜底交付（与 BEV-368 R4
            // 审查器降级→fallback 同一哲学）。此前这里直接抛错 → failing → task_failed，
            // 一次修复失手就没有任何交付（基线与最终验收轮的 Q08 均死于此）。
            console.warn('[agentV2] 作答定向修复输出非法，降级为原稿原样返回:', error);
            return {
              schemaVersion: AGENT_V2_SCHEMA_VERSION,
              answerDraft: submission.answerDraft,
              coverage: submission.coverage,
              ...(submission.limitations ? { limitations: submission.limitations } : {}),
              // BEV-378 P0：引文依据必须跟着原稿一起回来。丢掉它，下一轮 re-gate 会把一份
              // 本来引文合法的稿子判成 quote_missing——修复模型的故障被误报成引用问题。
              ...(submission.citationQuotes ? { citationQuotes: submission.citationQuotes } : {}),
            };
          }
        },
      }));
    },

    finalizeAnswer: async (input: WorkflowActorInput, signal: AbortSignal) => {
      void signal;
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const composed = await loadComposedIfAny(task, input.probeAttempt);
      const repaired = await loadRepairedIfAny(task, input.repairCount);
      const submission = submissionFrom(outcome, composed, repaired);
      const gate = await completed(
        services,
        operationId(task.taskId, 'answer_gate', input.repairCount),
        assertAnswerGateOutcome,
      );
      if (gate.verdict !== 'low_risk' && gate.verdict !== 'needs_review') {
        throw new Error(`answerActorsV2: finalize requires a passing gate verdict, got ${gate.verdict}`);
      }

      const evidenceByCandidateRef = new Map<string, EvidenceV2Record>();
      for (const citation of gate.promotion.citations) {
        const evidence = await registryStore.evidenceByCandidateRef(
          outcome.researchSessionId,
          citation.candidateRef,
        );
        if (evidence) evidenceByCandidateRef.set(citation.candidateRef, evidence);
      }

      const id = operationId(task.taskId, 'finalize', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: async () => {
          const finalAnswer = renderFinalAnswerV2({
            answerDraft: submission.answerDraft,
            coverage: submission.coverage,
            limitations: submission.limitations,
            citations: gate.promotion.citations,
            evidenceByCandidateRef,
          });
          traceV2AnswerFinalize(outcome.researchSessionId, { destination: 'finalize', coverage: finalAnswer.coverage });
          return finalAnswer;
        },
      }));
    },

    fallbackAnswerV2: async (input: WorkflowActorInput, signal: AbortSignal) => {
      void signal;
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const composed = await loadComposedIfAny(task, input.probeAttempt);
      const repaired = await loadRepairedIfAny(task, input.repairCount);
      const submission = submissionFrom(outcome, composed, repaired);
      const evidence = await registryStore.evidenceForSession(outcome.researchSessionId);
      const session = await requireSession(outcome.researchSessionId);

      const id = operationId(task.taskId, 'fallback', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: async () => {
          const degradedNote = await reviewDegradedLimitation(services, task.taskId, input.repairCount);
          const limitations = degradedNote
            ? [...(submission.limitations ?? []), degradedNote]
            : submission.limitations;

          // BEV-360 草稿抢救：兜底若由语义审查 blocking 触发（material violation 撑过全部
          // repair 额度），先尝试按 claimExcerpt 删掉争议句、其余部分降级 partial 交付——
          // 一句有争议的论断不再毁掉整份成形的框架/时间线。任何一步条件不满足（审查器
          // degraded、excerpt 定位不到、删后引用归零等）→ 落回原证据罗列，行为不变。
          if (!degradedNote) {
            const lastReview = await latestReviewResult(task.taskId, input.repairCount);
            const materialChecks = lastReview && lastReview.degraded !== true
              ? await enrichChecksWithPriorExcerpts(
                  task.taskId,
                  input.repairCount,
                  blockingChecksV2(lastReview.checks),
                )
              : [];
            if (materialChecks.length > 0) {
              const salvaged = salvageDraftByExcerpts({
                answerDraft: submission.answerDraft,
                limitations,
                materialChecks,
              });
              if (salvaged) {
                const promotion = await validateAndPromoteCitations({
                  sessionId: session.researchSessionId,
                  conversationId: session.conversationId,
                  contract: session.contract,
                  answerDraft: salvaged.answerDraft,
                  // BEV-378 P0：抢救稿删掉了争议句，引文依据必须同步裁到仍在正文里的别名，
                  // 否则被删句子的引文会被判 quote_orphan，整条抢救路径失效。
                  ...(() => {
                    const quotes = filterCitationQuotesToDraft(
                      submission.citationQuotes,
                      salvaged.answerDraft,
                    );
                    return quotes ? { citationQuotes: quotes } : {};
                  })(),
                }, gateDeps);
                if (promotion.ok && promotion.citations.length > 0) {
                  const evidenceByCandidateRef = new Map<string, EvidenceV2Record>();
                  for (const citation of promotion.citations) {
                    const record = await registryStore.evidenceByCandidateRef(
                      session.researchSessionId,
                      citation.candidateRef,
                    );
                    if (record) evidenceByCandidateRef.set(citation.candidateRef, record);
                  }
                  const salvagedFinal = renderFinalAnswerV2({
                    answerDraft: salvaged.answerDraft,
                    coverage: 'partial',
                    limitations: salvaged.limitations,
                    citations: promotion.citations,
                    evidenceByCandidateRef,
                  });
                  traceV2AnswerFinalize(outcome.researchSessionId, { destination: 'salvage', coverage: 'partial' });
                  return salvagedFinal;
                }
              }
            }
          }

          const summary = buildFallbackSummaryV2({ evidence, limitations });
          if (summary) {
            traceV2AnswerFinalize(outcome.researchSessionId, { destination: 'fallback', coverage: summary.coverage });
            return summary;
          }
          // BEV-368 E3：Evidence 表为空不代表没有可摘材料——退查登记簿 citable 候选
          // （见 answer/answerGate.ts 同一层判断、answer/fallbackSummaryV2.ts 头注释）。
          const citableCandidates = await registryStore.citableCandidatesForSession(outcome.researchSessionId);
          const candidateSummary = buildFallbackSummaryV2FromCandidates({ candidates: citableCandidates, limitations });
          if (candidateSummary) {
            traceV2AnswerFinalize(
              outcome.researchSessionId,
              { destination: 'fallback', coverage: candidateSummary.coverage },
            );
            return candidateSummary;
          }
          traceV2AnswerFinalize(outcome.researchSessionId, { destination: 'no_evidence_blocked' });
          throw new NoFallbackEvidenceError(task.taskId);
        },
      }));
    },
  };
}
