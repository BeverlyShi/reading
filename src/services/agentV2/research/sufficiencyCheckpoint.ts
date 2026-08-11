/**
 * 从持久化研究事实组装 Gate 输入，并把不足判定映射回既有搜索工具。
 *
 * 阶段 2（方案 §五-阶段2 第 4-5 项）：触发单位从 source turn 换成 Evidence Revision——
 * checkpoint 绑定 `{evidenceRevisionId, taskContractHash}`，候选一律取 revision 里的结构化
 * EvidenceCandidate，不再从工具结果展示文本里正则反解 src_N。
 *
 * WP-9（方案 §3.4 / §3.6）曾把输出契约升级成判别 union `nextAcquisitions`（search |
 * expand_page）；P2-1 收窄回纯 search 的 `nextQueries`——expand_page 精读快速路径仍在
 * acquisitionCallsFor 里保留（Action Resolver 换向时还会用到），只是不再由 Gate 触发。映射
 * 函数是 acquisitionCallsFromGate：只在能**唯一且安全**地确定动作时才映射，拿不准一律返回
 * undefined，由调用方交给可选 Action Resolver（WP-13）。
 *
 * WP-13（§五-阶段4 第 1-2 项）：映射实现下沉为 acquisitionCallsFor——Gate intent 与 Action
 * Resolver 建议共用同一套 gap/来源/预算/已消费校验，只有 origin 与 toolUseId 前缀不同。
 * 会话级的「Gate 是否适用」判据（sufficiencyGateApplicable）也从这里出：阶段 6 起它只用于
 * 决定本轮能不能问判官（史前会话没有已消解问题，判不了），不再有第二条通道可切。
 *
 * WP-10（方案 §3.6 / §五-阶段2 第 7-8 项）：合成动作一律带结构化 origin=gate_policy 与确定性
 * actionKey 落库（loopTypes.acquisitionToolCall），已消费的动作不再重放。
 *
 * 阶段 3（§3.5 / §五-阶段3 第 4 项）：checklist 与 openRequiredGapIds 一律从 canonical progress
 * 快照（researchProgress.canonicalProgressSnapshotOf）取，不再各自从 progress 现算——Gate、
 * Researcher 上下文消息（loopMessages.buildCanonicalProgressMessage）与 Runtime 的动作校验读的
 * 是同一份状态。blocked 的缺口不进 openRequiredGapIds：它们既不该被建议继续搜，也不该被算作
 * 「还能取证」。
 */
import {
  parseRef,
  type AnswerDimension,
  type EvidenceAssessment,
  type GateAssessmentRecord,
  type ResearchProgress,
  type ResearchSessionV2,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../protocol';
import { fnv1a } from './actionId';
import { coverageCandidateBatches } from './coveragePolicy';
import type { EvidenceCandidate, EvidenceRevision } from './evidenceRevision';
import {
  canonicalProgressSnapshotOf,
  deriveResearchProgress,
  gapAcquisitionTurnsOf,
  type CanonicalProgressSnapshot,
} from './researchProgress';
import {
  acquisitionActionOf,
  acquisitionToolCall,
  type ResearcherLoopRegistryDeps,
} from './loopTypes';
import type { SufficiencyGateInput, SufficiencyGateResult } from './sufficiencyGate';

const MAX_CANDIDATES = 18;
const SEARCH_TOOLS = new Set(['search_books', 'search_web']);

interface SearchTemplate {
  tool: 'search_books' | 'search_web';
  input: Record<string, unknown>;
}

/**
 * 阶段 5（§3.7 末段第 4 条）：Gate 因模式或前置条件被跳过时的结构化原因。Trace 记录它
 * （traceAdapter.traceV2SufficiencyGateSkipped），不把「这一轮为什么没问判官」压成沉默。
 */
export type SufficiencyGateSkipReason =
  /** Gate 服务未装配（只发生在没有接 Gate 的测试装配上） */
  | 'gate_not_configured'
  /** 登记簿里一条可引用证据都没有，没有可判的 revision */
  | 'no_evidence_revision'
  /** 本会话没有可判的证据目标/问题（契约层前置条件不成立） */
  | 'contract_not_supported'
  /** canonical progress 重建不出来（begin_research 记录缺失） */
  | 'no_canonical_progress'
  /** 有 revision，但按分层规则选不出任何语义候选（coverage 只有骨架时的常态） */
  | 'no_semantic_candidates'
  /** 本 revision 的全部确定性批次都已判过（幂等命中，不重复问） */
  | 'all_batches_assessed'
  /**
   * P2-4：judge() 本身已经重试过一次仍协议校验失败（区别于以上结构性/前置条件不满足的
   * 跳过原因，这条是「真的问了但输出不合法」）。复用 sufficiency_gate_skipped 这条既有
   * Trace 通道记录，不新开一个 kind——验收据 attempt/validationError 区分「预算耗尽」与
   * 「协议修复耗尽」（见 loopDriver.ts assessEvidence 的 ProtocolValidationError 分支）。
   */
  | 'protocol_validation_failed';

export interface SufficiencyCheckpoint {
  /** 本次判定绑定的 Evidence Revision（= Gate operation 幂等键的一半，另一半是契约哈希） */
  evidenceRevisionId: string;
  /**
   * 阶段 5：coverage 分批判定的批次号（幂等键的第三段）。relevance 恒缺省——单批判定的
   * operation id 因此与阶段 4 逐字相同，在途会话恢复不会因为多了一段键而重问判官。
   */
  batchId?: string;
  input: SufficiencyGateInput;
  /**
   * P2-1：Gate 契约收窄到纯 search 之后，可精读别名不再进 Gate 输入（模型看不到、也判不出
   * expand_page），但 Action Resolver 仍需要它（换向轮可能建议精读）——挪到 checkpoint 顶层，
   * 与 Gate 输入解耦。真值来源不变（expandablePageAliasesOf，登记簿派生）。
   */
  expandablePageAliases: string[];
  /** Gate 自动搜索只能指向这些 canonical 仍开放的 required gap（= snapshot.openRequiredGapIds）。 */
  openRequiredGapIds: string[];
  /** 生成 submit handoff 时保留既有 supported 状态与 aliases，满足单调跃迁。 */
  canonicalProgress: ResearchProgress;
  /**
   * 阶段 3：本次判定所依据的 canonical 快照（含逐 gap blocked 事实），与上面两项同源。
   * 可选而不是必填：阶段 3 之前落库的 Gate operation 输出里没有这个字段，恢复时会原样读回
   * 一个缺它的 checkpoint——类型上装作它一定存在，等于给恢复路径写假事实。新判定恒带。
   */
  canonicalSnapshot?: CanonicalProgressSnapshot;
  currentQueriesByGap: Record<string, string>;
  searchTemplatesByGap: Record<string, SearchTemplate>;
  /**
   * WP-13：契约派生的兜底检索模板（contractSearchTemplate）。Gate 常把意图指向一个**从未检索
   * 过**的缺口，那个缺口没有历史模板——阶段 3 之前这类意图一律 fail-open 交回模型，切断
   * 之后若仍判为不可映射，Resolver 就会变成常规轮的必经调用（与 §2.4「不参与常规轮次」相悖）。
   * 工具与范围本就由冻结契约唯一确定（与 loopDriver 合成首搜同一份派生），据此兜底仍是
   * 「唯一且安全」的确定性映射，不是模型判断。可选：WP-13 之前落库的 checkpoint 没有它。
   */
  defaultSearchTemplate?: SearchTemplate;
}

type AssistantEntry = Extract<TranscriptEntry, { kind: 'assistant' }>;

/**
 * 目标资源正文语言：范围内全部书/章节语言一致时才有值。Gate 的 query 语言约束、检索第 5 道闸
 * （tools/toolGate.ts checkQueryLanguage）与 Action Resolver 的输入都读它，只有这一份判据。
 */
export function resourceLanguageOf(session: ResearchSessionV2): 'zh' | 'en' | undefined {
  if (session.contract.resolvedScope.status !== 'resolved' || !session.contract.resourceLanguages) return undefined;
  const languages = new Set<'zh' | 'en'>();
  for (const target of session.contract.resolvedScope.targets) {
    const parsed = parseRef(target.ref);
    if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) continue;
    const language = session.contract.resourceLanguages[parsed.id];
    if (!language) return undefined;
    languages.add(language);
  }
  return languages.size === 1 ? [...languages][0] : undefined;
}

/**
 * 本会话的 Evidence Decision Policy 是否可用——即 deriveSufficiencyCheckpoint 的**会话级**
 * 前置条件。抽成独立判据只为让 loopDriver 能在轮次开始前判断走哪条通道，checkpoint 自己仍
 * 调用它，不存在第二份口径。
 *
 * 阶段 5（§3.7 / §五-阶段5）把原先的三条收窄成一条「有已消解问题」：
 *  - **证据目标**：coverage 不再被排除——语义判定按 `gap × coverageUnitRef` 分层送批
 *    （coveragePolicy.coverageCandidateBatches），来源遍历由不含模型的 Coverage Policy Gate
 *    独立判定，两者复合才允许 complete；
 *  - **资源语言**：从硬前置条件降级为「宽松模式」。语言判不出时 Gate 输入不带
 *    resourceLanguage，query 语言一致性校验相应放宽（见 sufficiencyGate.parseSufficiencyGateResult），
 *    执行侧本就已经是这个口径——检索第 5 道闸（tools/toolGate.checkQueryLanguage）在目标书
 *    语言无法唯一确定时一律放行。把「判不出语言」当成「没有语义判官」是过度保守：纯网页
 *    研究、多语言 scope、语言未回填的书因此整会话退回旧 Researcher，而它们本来就没有语言约束
 *    可违反。
 *
 * 于是判 false 只剩「契约里没有已消解问题」（探测环没给出可判的问题）。
 */
export function sufficiencyGateApplicable(session: ResearchSessionV2): boolean {
  return Boolean(session.contract.resolvedQuestion?.trim());
}

/**
 * 冻结契约派生的兜底检索模板：没有同 gap 历史模板时（首搜、Resolver 换向）用它确定工具与范围。
 * 书内目标存在即 search_books + 冻结 targetRefs；没有书内目标且来源约束允许联网时退到
 * search_web；book_only 且无书内目标（理论上不该出现）返回 undefined，不猜。
 */
export function contractSearchTemplate(session: ResearchSessionV2): SearchTemplate | undefined {
  const scope = session.contract.resolvedScope;
  const refs = scope.status === 'resolved'
    ? scope.targets.map(target => target.ref).filter(ref => {
        const parsed = parseRef(ref);
        return parsed?.kind === 'book' || parsed?.kind === 'chapter';
      })
    : [];
  if (refs.length > 0) return { tool: 'search_books', input: { targetRefs: refs } };
  if (session.contract.sourceConstraint.mode === 'book_only') return undefined;
  return { tool: 'search_web', input: {} };
}

function searchHistory(transcript: TranscriptEntry[]): {
  currentQueriesByGap: Record<string, string>;
  searchTemplatesByGap: Record<string, SearchTemplate>;
} {
  const currentQueriesByGap: Record<string, string> = {};
  const searchTemplatesByGap: Record<string, SearchTemplate> = {};
  const assistants = transcript.filter((entry): entry is AssistantEntry => entry.kind === 'assistant')
    .sort((a, b) => a.turnIndex - b.turnIndex);
  for (const assistant of assistants) {
    for (const call of assistant.toolCalls) {
      if (!SEARCH_TOOLS.has(call.tool)) continue;
      const gapId = typeof call.input.gapId === 'string' ? call.input.gapId.trim() : '';
      const query = typeof call.input.query === 'string' ? call.input.query.trim() : '';
      if (!gapId || !query) continue;
      currentQueriesByGap[gapId] = query;
      searchTemplatesByGap[gapId] = { tool: call.tool as SearchTemplate['tool'], input: { ...call.input } };
    }
  }
  return { currentQueriesByGap, searchTemplatesByGap };
}

/**
 * 可精读别名（§3.4 的 expand_page 校验真值，WP-9）：送进 Gate 的候选里 sourceType='web'、
 * 自身不是读页产物、且该页正文尚未成功读取过的那些。
 *
 * 「是否已读」用**整个 revision**（而不是截断后的 selected）里的读页产物 sourceRef 判定：
 * 读页候选可能已被 MAX_CANDIDATES 挤出 Gate 视野，用 selected 判会把读过的页当成没读过。
 * URL 规范化差异（登记摘要用原始 url、读页登记用 canonical url）可能让个别已读页漏判——
 * 那种情况下 read_page 自己的 duplicate_url 门禁会兜住（不扣预算、直接返回已登记段落），
 * 不需要在这里再造一套 URL 归一。
 *
 * book_only 任务恒为空：那条来源约束下 read_page 本就不在工具面里（toolDefinitions.ts），
 * 合成动作不能绕过它。
 */
function expandablePageAliasesOf(
  session: ResearchSessionV2,
  revision: EvidenceRevision,
  selected: EvidenceCandidate[],
): string[] {
  if (session.contract.sourceConstraint.mode === 'book_only') return [];
  const readPageRefs = new Set(revision.candidates
    .filter(candidate => candidate.producer === 'read_page')
    .map(candidate => candidate.sourceRef));
  return selected
    .filter(candidate => candidate.sourceType === 'web'
      && candidate.producer !== 'read_page'
      && candidate.sourceRef
      && !readPageRefs.has(candidate.sourceRef))
    .map(candidate => candidate.alias);
}

/**
 * 送进 Gate 的候选与顺序：canonical 已认定支持的别名 → 本 revision 新增的别名 → 其余按别名
 * 升序，去重后截断到 MAX_CANDIDATES。新证据必须排在截断线之前——否则长会话里最新一批候选会被
 * 早期候选挤掉，Gate 永远看不到刚取回来的东西。
 */
function orderedCandidates(progress: ResearchProgress, revision: EvidenceRevision): EvidenceCandidate[] {
  const byAlias = new Map(revision.candidates.map(candidate => [candidate.alias, candidate]));
  const aliases = [
    ...progress.answerDimensions.flatMap(item => item.supportingAliases),
    ...revision.newAliases,
    ...revision.candidates.map(candidate => candidate.alias),
  ];
  return [...new Set(aliases)]
    .slice(0, MAX_CANDIDATES)
    .map(alias => byAlias.get(alias))
    .filter((candidate): candidate is EvidenceCandidate => Boolean(candidate));
}

/**
 * 阶段 5：checkpoint 派生的结果。跳过时带结构化原因（§3.7 末段第 4 条）——调用方据此打
 * Trace，不再把「这一轮没问判官」压成一个 undefined。
 */
export type SufficiencyCheckpointOutcome =
  | { kind: 'ready'; checkpoint: SufficiencyCheckpoint }
  | { kind: 'skipped'; reason: SufficiencyGateSkipReason };

/**
 * 已 supported required 维度的代表别名（coverage 分层规则 1）：每个维度取第一个 canonical
 * alias，保证分批之后模型仍能看到「这个维度凭什么已经成立」。
 */
function pinnedAliasesOf(progress: ResearchProgress): string[] {
  return progress.answerDimensions
    .filter(dimension => dimension.necessity === 'required' && dimension.status === 'supported')
    .map(dimension => dimension.supportingAliases[0])
    .filter((alias): alias is string => Boolean(alias));
}

export async function deriveSufficiencyCheckpoint(input: {
  session: ResearchSessionV2;
  transcript: TranscriptEntry[];
  revision: EvidenceRevision;
  taskContractHash: string;
  registry: ResearcherLoopRegistryDeps;
  /** 阶段 3：会话级 blocked 事实（目标来源已耗尽），逐 gap 的尝试上限由快照自己从 attempts 判。 */
  allSourcesExhausted?: boolean;
  /**
   * 阶段 5（§3.7 第 4-5 条）：本 revision 已经判过的批次号（从 transcript 上的 gateAssessment
   * 记录重建）。coverage 分批时据此取「下一个未判批次」；全部判完即跳过，绝不重问。
   */
  assessedBatchIds?: readonly string[];
}): Promise<SufficiencyCheckpointOutcome> {
  const { session, transcript, revision, taskContractHash, registry } = input;
  if (!sufficiencyGateApplicable(session)) return { kind: 'skipped', reason: 'contract_not_supported' };
  // sufficiencyGateApplicable 已保证问题非空，这里只是把它取出来（不重复判定）。
  const question = session.contract.resolvedQuestion!.trim();
  // 宽松模式：语言判不出时不给 Gate 这个字段（见 sufficiencyGateApplicable 头注释）。
  const resourceLanguage = resourceLanguageOf(session);
  const knownAliases = await registry.knownAliasOrdinals?.(session.researchSessionId) ?? new Set<number>();
  const progress = deriveResearchProgress(transcript, knownAliases);
  if (!progress) return { kind: 'skipped', reason: 'no_canonical_progress' };
  const snapshot = canonicalProgressSnapshotOf(progress, {
    ...(input.allSourcesExhausted ? { allSourcesExhausted: true } : {}),
    acquisitionTurnsByGap: gapAcquisitionTurnsOf(transcript),
  });

  const coverage = (session.contract.evidenceGoal ?? 'relevance') === 'coverage';
  // coverage：按 `gap × coverageUnitRef` 分层切确定性批次；relevance：维持阶段 2 的单批口径
  // （canonical supported → 本 revision 新增 → 其余按别名序，截断到 MAX_CANDIDATES）。
  const batch = coverage
    ? coverageCandidateBatches({
        candidates: revision.candidates,
        newAliases: revision.newAliases,
        pinnedAliases: pinnedAliasesOf(progress),
        maxPerBatch: MAX_CANDIDATES,
      }).find(item => !(input.assessedBatchIds ?? []).includes(item.batchId))
    : undefined;
  if (coverage && !batch) {
    // 批次为空有两种可能：一条语义候选都没有（只有骨架），或本 revision 的批次已判完。
    const total = coverageCandidateBatches({
      candidates: revision.candidates,
      newAliases: revision.newAliases,
      pinnedAliases: pinnedAliasesOf(progress),
      maxPerBatch: MAX_CANDIDATES,
    }).length;
    return { kind: 'skipped', reason: total === 0 ? 'no_semantic_candidates' : 'all_batches_assessed' };
  }
  // revision 的候选恒非空（没有可引用别名就不会有 revision），这里只兜住截断/映射的意外空集。
  const selected = batch ? batch.candidates : orderedCandidates(progress, revision);
  if (selected.length === 0) return { kind: 'skipped', reason: 'no_semantic_candidates' };

  const history = searchHistory(transcript);
  const openRequired = snapshot.openRequiredGapIds[0];
  const priorQueries = Object.values(history.currentQueriesByGap);
  // 「上一条 query」缺席时退到冻结问题本身：coverage bootstrap 的检索是空 query、不带 gapId，
  // 历史里因此一条都取不出来，而 Gate 的 currentQuery 只是「新 query 不得与之相同」的比较基线，
  // 用冻结问题作基线既确定又不误伤（relevance 首搜恒带 query，走不到这条分支）。
  const currentQuery = (openRequired && history.currentQueriesByGap[openRequired])
    ?? priorQueries[priorQueries.length - 1]
    ?? question;

  return {
    kind: 'ready',
    checkpoint: {
      evidenceRevisionId: revision.id,
      ...(batch ? { batchId: batch.batchId } : {}),
      input: {
        question,
        currentQuery,
        ...(resourceLanguage ? { resourceLanguage } : {}),
        checklist: snapshot.dimensions.map(item => ({
          id: item.id,
          label: item.label,
          necessity: item.necessity,
        })),
        candidates: selected,
        evidenceRevisionId: revision.id,
        taskContractHash,
      },
      expandablePageAliases: expandablePageAliasesOf(session, revision, selected),
      openRequiredGapIds: snapshot.openRequiredGapIds,
      canonicalProgress: progress,
      canonicalSnapshot: snapshot,
      ...history,
      ...(contractSearchTemplate(session) ? { defaultSearchTemplate: contractSearchTemplate(session)! } : {}),
    },
  };
}

/**
 * Gate 的取证意图 → 本轮由代码直接落地的工具调用（§3.6 的两条快速路径）。任何一条意图不能被
 * 唯一且安全地映射时，整批放弃（返回 undefined），由调用方 fail-open 到 RESOLVE_NEXT_ACTION：
 * 半批执行会让「这一轮到底取了什么证」变得不可预测，也会把 Gate 的判断权和 Runtime 的执行权
 * 搅在一起。
 *
 * 校验链（两条路径共用第一条）：
 *  1. gapId 必须仍在 canonical 开放 required 缺口里（Gate 判定与 canonical progress 不一致时不执行）；
 *  2. search：该 gap 有过检索模板 → 复用其 tool/targetRefs/freshness/topic，只换 query；
 *  3. expand_page（P2-1 起只由 Action Resolver 产出，Gate 不再触发）：targetAlias 必须在
 *     checkpoint 声明的可精读集合里（来源=web、非读页产物、页面未读、非 book_only，见
 *     expandablePageAliasesOf），且 pageReads 预算够本批的读页条数。
 *
 * WP-10 增补的第 4 条（§3.1 迁移优先级 6）：actionKey 已经出现在 consumedActionKeys 里的动作
 * 直接**剔除**（不是整批放弃）——同一 revision 的 assessment 会被反复复用（无新 revision 时
 * 幂等命中同一份 Gate 结论），不剔除就会把同一条 query 一轮一轮地重发。剔除后整批为空即返回
 * undefined，交给 RESOLVE_NEXT_ACTION。剔除而非整批放弃，是为了不误伤同批里尚未消费的动作
 * （§五-阶段2 第 8 项：恢复同一个未消费 action，不重新生成也不跳过）。
 */
export function acquisitionCallsFromGate(
  checkpoint: SufficiencyCheckpoint,
  result: SufficiencyGateResult,
  runtime: { pageReadsRemaining: number; consumedActionKeys?: readonly string[] },
): TranscriptToolCall[] | undefined {
  // P2-1：Gate 只再产出 search 意图（nextQueries，无 kind 字段），这里补上判别标签，交给与
  // Action Resolver 共用的映射实现。
  const intents: SearchAcquisitionIntent[] = result.nextQueries.map(next => ({ kind: 'search', ...next }));
  return acquisitionCallsFor(
    {
      openRequiredGapIds: checkpoint.openRequiredGapIds,
      searchTemplatesByGap: checkpoint.searchTemplatesByGap,
      expandablePageAliases: checkpoint.expandablePageAliases,
      ...(checkpoint.defaultSearchTemplate ? { defaultSearchTemplate: checkpoint.defaultSearchTemplate } : {}),
      toolUseIdPrefix: `sufficiency-${checkpoint.evidenceRevisionId}`,
    },
    intents,
    runtime,
    'gate_policy',
  );
}

/**
 * WP-13（§3.6）：把取证意图映射成工具调用的**唯一**实现。Gate intent 与 Action Resolver 的
 * 建议共用它——「经与 Gate intent 同一套校验与门禁后执行」这条要求，靠共用函数而不是靠两处
 * 各写一遍来保证；两者只有 origin 与 toolUseId 前缀不同。
 *
 * `defaultSearchTemplate` 是 WP-13 新增的一格：首搜与 Resolver 换向时该 gap 可能还没有历史
 * 检索模板（模板只能从已发生的检索里派生），此时用冻结契约派生的兜底模板（contractSearchTemplate）
 * 确定工具与范围；仍拿不出模板才整批放弃。
 */
export interface AcquisitionMappingContext {
  openRequiredGapIds: readonly string[];
  searchTemplatesByGap: Record<string, SearchTemplate>;
  expandablePageAliases: readonly string[];
  defaultSearchTemplate?: SearchTemplate;
  /** toolUseId 的确定性前缀：同一批意图在任何一轮被映射都得到同一个 id（重放幂等） */
  toolUseIdPrefix: string;
}

/**
 * 该 gap 可用的检索模板：优先复用同 gap 的历史模板（保持工具与范围不变），历史模板本身不完整
 * （search_books 缺 targetRefs）时退到契约兜底模板。Gate 快速路径不传兜底模板——它只在能
 * **唯一且安全**复用历史模板时才映射；Resolver 换向与首搜才用得上兜底。
 */
function usableSearchTemplate(
  context: AcquisitionMappingContext,
  gapId: string,
): SearchTemplate | undefined {
  const historical = context.searchTemplatesByGap[gapId];
  if (historical && (historical.tool !== 'search_books' || Array.isArray(historical.input.targetRefs))) {
    return historical;
  }
  return context.defaultSearchTemplate;
}

/**
 * 阶段 5（§3.7 / §五-阶段5 第 6 项）：覆盖遍历意图。它**不是** Gate 的输出——判官的输出协议
 * 里没有这个 kind（sufficiencyGate.parseSufficiencyGateResult 永远解析不出它），它由
 * Coverage Policy 按「未覆盖 unit」确定性合成，走同一条映射与门禁通道只是为了不写第二份
 * 「意图 → 工具调用」的实现。
 *
 * 与 search 意图的两点不同：不带 gapId（覆盖动作服务整个 scope，与 turn 0 的 coverage
 * bootstrap 同构），targetRefs 由单元自己给出而不是复用历史检索模板。
 */
export interface CoverageUnitIntent {
  kind: 'coverage_unit';
  unitRef: string;
  targetRefs: string[];
  query: string;
  queryLanguage?: 'zh' | 'en';
}

/**
 * P2-1：Gate 契约收窄到纯 search 之后，判别 union 的两个分支不再由 Gate 的公共类型提供——
 * search 分支是 Gate 的 nextQueries 补上 kind 标签之后的形状（见 acquisitionCallsFromGate）。
 * expand_page 分支曾只由 Action Resolver 产出，P2-3 已把该服务整体删除——生产路径不再有任何
 * 写入点会合成这个分支，类型与映射代码仅为历史会话/Trace 回放保留。两者在这里独立声明，
 * 避免让这条共用的映射通道继续依赖 Gate 已经删除的 expand_page 契约。
 */
export interface SearchAcquisitionIntent {
  kind: 'search';
  gapId: string;
  query: string;
  queryLanguage: string;
  rationale: string;
}

export interface ExpandPageAcquisitionIntent {
  kind: 'expand_page';
  gapId: string;
  targetAlias: string;
  rationale: string;
}

export type AcquisitionIntent = SearchAcquisitionIntent | ExpandPageAcquisitionIntent | CoverageUnitIntent;

export function acquisitionCallsFor(
  context: AcquisitionMappingContext,
  intents: readonly AcquisitionIntent[],
  runtime: { pageReadsRemaining: number; consumedActionKeys?: readonly string[] },
  origin: 'gate_policy' | 'action_resolver' | 'coverage_policy',
): TranscriptToolCall[] | undefined {
  const expandable = new Set(context.expandablePageAliases);
  const consumed = new Set(runtime.consumedActionKeys ?? []);
  const calls: TranscriptToolCall[] = [];
  let pageReads = 0;
  for (let index = 0; index < intents.length; index += 1) {
    const next = intents[index];
    if (next.kind === 'coverage_unit') {
      // 覆盖动作的校验链：目标 ref 必须真实（可解析为书/章节）、query 非空。范围本身来自
      // 确定性展开的遍历单元（冻结契约 + 目录结构），不经模型，故不需要 gap 校验。
      if (next.targetRefs.length === 0 || !next.query.trim()) return undefined;
      if (next.targetRefs.some(ref => {
        const parsed = parseRef(ref);
        return parsed?.kind !== 'book' && parsed?.kind !== 'chapter';
      })) return undefined;
      const input: Record<string, unknown> = {
        query: next.query,
        targetRefs: [...next.targetRefs],
        ...(next.queryLanguage ? { queryLanguage: next.queryLanguage } : {}),
      };
      const action = acquisitionActionOf({ origin, tool: 'search_books', input });
      if (consumed.has(action.actionKey)) continue;
      calls.push(acquisitionToolCall(
        action,
        `${context.toolUseIdPrefix}-${index + 1}-${fnv1a(JSON.stringify(input))}`,
      ));
      continue;
    }
    if (!context.openRequiredGapIds.includes(next.gapId)) return undefined;
    let tool: 'search_books' | 'search_web' | 'read_page';
    const input: Record<string, unknown> = {};
    if (next.kind === 'expand_page') {
      if (!expandable.has(next.targetAlias)) return undefined;
      pageReads += 1;
      if (pageReads > runtime.pageReadsRemaining) return undefined;
      tool = 'read_page';
      // 参数形状与模型自己调用 read_page 时逐字相同（toolDefinitions.ts 只声明 alias）：
      // 多塞 gapId 会让 actionKey 的动作身份与模型轮不一致。动作出身由 acquisition 元信息
      // 结构化落库（acquisitionToolCall），不靠参数夹带。
      input.alias = next.targetAlias;
    } else {
      const template = usableSearchTemplate(context, next.gapId);
      if (!template) return undefined;
      tool = template.tool;
      input.gapId = next.gapId;
      input.query = next.query;
      input.queryLanguage = next.queryLanguage;
      if (template.tool === 'search_books') {
        if (!Array.isArray(template.input.targetRefs)) return undefined;
        input.targetRefs = [...template.input.targetRefs];
      } else {
        if (typeof template.input.freshness === 'string') input.freshness = template.input.freshness;
        if (typeof template.input.topic === 'string') input.topic = template.input.topic;
      }
    }
    const action = acquisitionActionOf({ origin, gapId: next.gapId, tool, input });
    if (consumed.has(action.actionKey)) continue;
    // toolUseId 随 revision（Gate）或轮次（Resolver）而不是随调用顺序确定：同一批意图无论在
    // 哪一轮被映射成动作，重放都得到同一个 id（actionId 另按 (session, turn, tool, args,
    // ordinal) 派生，不受影响）。
    calls.push(acquisitionToolCall(
      action,
      `${context.toolUseIdPrefix}-${index + 1}-${fnv1a(JSON.stringify(input))}`,
    ));
  }
  return calls.length > 0 ? calls : undefined;
}

/**
 * 阶段 3（§3.5）：受校验的 Gate 判定 → 落 transcript 的结构化事实。写入点只有一个
 * （loopDriver 把它交给 landTurn 写进本轮 assistant 记录），canonical progress 之后一律从
 * transcript 上的这批记录重算，不再有第二个写入者。
 *
 * result 是 parseSufficiencyGateResult 的产物，dimension id 与 checklist 一一对应、alias 真实
 * 存在、verdict 与 required 状态一致都已在那里校验过；校验没过的模型输出根本走不到这里，
 * 因此也就不会改变 canonical 状态。
 */
export function gateAssessmentRecordOf(
  checkpoint: SufficiencyCheckpoint,
  result: SufficiencyGateResult,
): GateAssessmentRecord {
  return {
    evidenceRevisionId: checkpoint.evidenceRevisionId,
    // 阶段 5：批次号随判定一起落库——canonical 合并按 `{revision, batch}` 去重，
    // 同一 revision 的多批判定才能各自并入一次（单调合并，见 researchProgress.ts）。
    ...(checkpoint.batchId ? { batchId: checkpoint.batchId } : {}),
    verdict: result.verdict,
    dimensions: result.dimensions.map(dimension => ({
      id: dimension.id,
      status: dimension.status,
      supportingAliases: [...dimension.supportingAliases],
    })),
  };
}

/**
 * 判足出口的最终 Evidence Assessment：canonical 既有 supported 状态与 Gate 判定合并（满足单调
 * 跃迁）。WP-13 起它不再是给模型看的 handoff 文本，而是 Runtime 直接组装的 submit_answer 参数
 * （loopDriver.packageCompleteDirect）——落库后既驱动 closureReason=semantic_sufficient，也是
 * 恢复路径重建 ResearchOutcome 的事实来源。
 */
export function buildSufficientAssessment(
  checkpoint: SufficiencyCheckpoint,
  result: SufficiencyGateResult,
): EvidenceAssessment {
  const gateById = new Map(result.dimensions.map(dimension => [dimension.id, dimension]));
  const dimensions = checkpoint.canonicalProgress.answerDimensions.map((canonical): AnswerDimension => {
    const gate = gateById.get(canonical.id);
    const supportingAliases = [...new Set([
      ...canonical.supportingAliases,
      ...(gate?.supportingAliases ?? []),
    ])];
    return {
      id: canonical.id,
      label: canonical.label,
      necessity: canonical.necessity,
      status: canonical.status === 'supported' ? 'supported' : (gate?.status ?? 'missing'),
      supportingAliases,
    };
  });
  return {
    answerDimensions: dimensions,
    // 主线 B：判足不再恒等于「答案完整」。全部 required 都 supported 才是 sufficient_complete；
    // 只要有一个 required 是 confirmed_absent（判官确认该内容不在可及来源中），取证虽然到此
    // 为止，答案本身是有缺的——记 sufficient_partial，让下游据实给 coverage=partial + 限制说明，
    // 不把「确认拿不到」粉饰成「已完整回答」。
    verdict: dimensions.some(d => d.necessity === 'required' && d.status === 'confirmed_absent')
      ? 'sufficient_partial'
      : 'sufficient_complete',
  };
}
