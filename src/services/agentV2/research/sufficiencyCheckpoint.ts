/**
 * 从持久化研究事实组装 Gate 输入，并把不足判定映射回既有搜索工具。
 *
 * 阶段 2（方案 §五-阶段2 第 4-5 项）：触发单位从 source turn 换成 Evidence Revision——
 * checkpoint 绑定 `{evidenceRevisionId, taskContractHash}`，候选一律取 revision 里的结构化
 * EvidenceCandidate，不再从工具结果展示文本里正则反解 src_N。
 *
 * WP-9（方案 §3.4 / §3.6）：输出契约升级成 `nextAcquisitions`（search | expand_page），映射
 * 函数相应变成 acquisitionCallsFromGate——search 走既有「按 gap 复用上一次检索模板」的搜索快速
 * 路径，expand_page 走精读快速路径（来源/已读状态/预算校验后合成 read_page）。两条路径都只在
 * 能**唯一且安全**地确定动作时才映射，拿不准一律返回 undefined 交回 Researcher 自主取证
 * （阶段 4 才有 Action Resolver 接手这条边）。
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
  type EvidenceAssessment,
  type GateAssessmentRecord,
  type ResearchProgress,
  type ResearchSessionV2,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../protocol';
import { fnv1a } from './actionId';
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

export interface SufficiencyCheckpoint {
  /** 本次判定绑定的 Evidence Revision（= Gate operation 幂等键的一半，另一半是契约哈希） */
  evidenceRevisionId: string;
  input: SufficiencyGateInput;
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
}

type AssistantEntry = Extract<TranscriptEntry, { kind: 'assistant' }>;

function uniqueResourceLanguage(session: ResearchSessionV2): 'zh' | 'en' | undefined {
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

export async function deriveSufficiencyCheckpoint(input: {
  session: ResearchSessionV2;
  transcript: TranscriptEntry[];
  revision: EvidenceRevision;
  taskContractHash: string;
  registry: ResearcherLoopRegistryDeps;
  /** 阶段 3：会话级 blocked 事实（目标来源已耗尽），逐 gap 的尝试上限由快照自己从 attempts 判。 */
  allSourcesExhausted?: boolean;
}): Promise<SufficiencyCheckpoint | undefined> {
  const { session, transcript, revision, taskContractHash, registry } = input;
  if ((session.contract.evidenceGoal ?? 'relevance') !== 'relevance') return undefined;
  const question = session.contract.resolvedQuestion?.trim();
  const resourceLanguage = uniqueResourceLanguage(session);
  if (!question || !resourceLanguage) return undefined;
  const knownAliases = await registry.knownAliasOrdinals?.(session.researchSessionId) ?? new Set<number>();
  const progress = deriveResearchProgress(transcript, knownAliases);
  if (!progress) return undefined;
  const snapshot = canonicalProgressSnapshotOf(progress, {
    ...(input.allSourcesExhausted ? { allSourcesExhausted: true } : {}),
    acquisitionTurnsByGap: gapAcquisitionTurnsOf(transcript),
  });

  // revision 的候选恒非空（没有可引用别名就不会有 revision），这里只兜住截断/映射的意外空集。
  const selected = orderedCandidates(progress, revision);
  if (selected.length === 0) return undefined;

  const history = searchHistory(transcript);
  const openRequired = snapshot.openRequiredGapIds[0];
  const priorQueries = Object.values(history.currentQueriesByGap);
  const currentQuery = (openRequired && history.currentQueriesByGap[openRequired])
    ?? priorQueries[priorQueries.length - 1];
  if (!currentQuery) return undefined;

  return {
    evidenceRevisionId: revision.id,
    input: {
      question,
      currentQuery,
      resourceLanguage,
      checklist: snapshot.dimensions.map(item => ({
        id: item.id,
        label: item.label,
        necessity: item.necessity,
      })),
      candidates: selected,
      expandablePageAliases: expandablePageAliasesOf(session, revision, selected),
      evidenceRevisionId: revision.id,
      taskContractHash,
    },
    openRequiredGapIds: snapshot.openRequiredGapIds,
    canonicalProgress: progress,
    canonicalSnapshot: snapshot,
    ...history,
  };
}

/**
 * Gate 的取证意图 → 本轮由代码直接落地的工具调用（§3.6 的两条快速路径）。任何一条意图不能被
 * 唯一且安全地映射时，整批放弃（返回 undefined），由调用方 fail-open 回 Researcher 自主取证：
 * 半批执行会让「这一轮到底取了什么证」变得不可预测，也会把 Gate 的判断权和 Runtime 的执行权
 * 搅在一起。
 *
 * 校验链（两条路径共用第一条）：
 *  1. gapId 必须仍在 canonical 开放 required 缺口里（Gate 判定与 canonical progress 不一致时不执行）；
 *  2. search：该 gap 有过检索模板 → 复用其 tool/targetRefs/freshness/topic，只换 query；
 *  3. expand_page：targetAlias 必须在 Gate 输入声明的可精读集合里（来源=web、非读页产物、
 *     页面未读、非 book_only，见 expandablePageAliasesOf），且 pageReads 预算够本批的读页条数。
 *
 * WP-10 增补的第 4 条（§3.1 迁移优先级 6）：actionKey 已经出现在 consumedActionKeys 里的动作
 * 直接**剔除**（不是整批放弃）——同一 revision 的 assessment 会被反复复用（无新 revision 时
 * 幂等命中同一份 Gate 结论），不剔除就会把同一条 query 一轮一轮地重发。剔除后整批为空即返回
 * undefined，回 Researcher 自主取证。剔除而非整批放弃，是为了不误伤同批里尚未消费的动作
 * （§五-阶段2 第 8 项：恢复同一个未消费 action，不重新生成也不跳过）。
 */
export function acquisitionCallsFromGate(
  checkpoint: SufficiencyCheckpoint,
  result: SufficiencyGateResult,
  runtime: { pageReadsRemaining: number; consumedActionKeys?: readonly string[] },
): TranscriptToolCall[] | undefined {
  const expandable = new Set(checkpoint.input.expandablePageAliases ?? []);
  const consumed = new Set(runtime.consumedActionKeys ?? []);
  const calls: TranscriptToolCall[] = [];
  let pageReads = 0;
  for (let index = 0; index < result.nextAcquisitions.length; index += 1) {
    const next = result.nextAcquisitions[index];
    if (!checkpoint.openRequiredGapIds.includes(next.gapId)) return undefined;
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
      const template = checkpoint.searchTemplatesByGap[next.gapId];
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
    const action = acquisitionActionOf({ origin: 'gate_policy', gapId: next.gapId, tool, input });
    if (consumed.has(action.actionKey)) continue;
    // toolUseId 随 revision 而不是随轮次确定：同一批证据无论在哪一轮被映射成动作，重放都
    // 得到同一个 id（actionId 另按 (session, turn, tool, args, ordinal) 派生，不受影响）。
    calls.push(acquisitionToolCall(
      action,
      `sufficiency-${checkpoint.evidenceRevisionId}-${index + 1}-${fnv1a(JSON.stringify(input))}`,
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
    verdict: result.verdict,
    dimensions: result.dimensions.map(dimension => ({
      id: dimension.id,
      status: dimension.status,
      supportingAliases: [...dimension.supportingAliases],
    })),
  };
}

export function buildSufficientAssessment(
  checkpoint: SufficiencyCheckpoint,
  result: SufficiencyGateResult,
): EvidenceAssessment {
  const gateById = new Map(result.dimensions.map(dimension => [dimension.id, dimension]));
  return {
    answerDimensions: checkpoint.canonicalProgress.answerDimensions.map(canonical => {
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
    }),
    verdict: 'sufficient_complete',
  };
}

export function buildSufficientGateMessage(
  checkpoint: SufficiencyCheckpoint,
  result: SufficiencyGateResult,
): string {
  const assessment = buildSufficientAssessment(checkpoint, result);
  return [
    'Evidence Sufficiency Gate 已判定现有证据充分。你本轮只能调用 submit_answer，不得继续检索。',
    'submit_answer.coverage 必须为 complete；submit_answer.assessment.verdict 必须为 sufficient_complete。',
    'submit_answer.assessment 必须完整复制以下结构（已有 canonical aliases 已与 Gate aliases 合并，不得删除）：',
    JSON.stringify(assessment),
  ].join('\n');
}
