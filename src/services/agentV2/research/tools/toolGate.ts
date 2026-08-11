/**
 * research/tools/toolGate.ts — 检索工具边界硬闸（BEV-371）
 *
 * 纯函数，不查库：GateContext 的每一个字段都由调用方（research/toolExecutor.ts）显式
 * 组装好再传入，本文件只负责按序判定。十一道闸依次是 arguments → scope → source constraint →
 * capability → query language（P0-2）→ dedupe query → dedupe evidence gap（P1-1，#10 起按
 * 研究轮计数，特斯拉方案 4b 起额度用满后允许换措辞再放一轮）→ budget → canonical
 * ResearchProgress gap 校验。旧 operation 若仍携带完整
 * assessment，则额外执行原有结构与单调性兼容校验。第一道失败即短路返回，不再往下判——
 * 即便预算已耗尽，scope 违规也只报 scope_violation，不会把两种拒因混在一起让模型误判该往哪个
 * 方向改。
 *
 * 阶段4起新 search schema 不再携带 assessment；requireAssessment 仅是历史调用方的显式兼容位，
 * 生产 Researcher 路径恒 false。旧 transcript 的 assessment 仍可被校验和 reducer 归约。
 *
 * 拒绝码的中文措辞面向模型：说明拒因，并尽量给出可调整的出路（换范围/换工具/换问法）。
 */

import {
  checkInitialAssessment,
  parseRef,
  type EvidenceAssessment,
  type InitialAssessmentIssue,
  type ResearchProgress,
  type ResourceDescriptor,
  type SourceConstraint,
  type TaskContract,
} from '../../protocol';
import type { RejectionCode } from '../../protocol';
import {
  assessmentStructureMatches,
  checkAssessmentForSearchCall,
  parseEvidenceAssessment,
} from '../evidenceAssessment';
import {
  applyProgressProposal,
  checkProgressGap,
  progressFromEntrance,
} from '../researchProgress';
import { attemptFingerprint, gapFingerprint, isQuerySubstantiallyDifferent } from '../queryFingerprint';
import { isQueryLanguageMismatch, type QueryTargetLanguage } from './queryLanguage';

export interface GateContext {
  /** 冻结契约：resolvedScope/sourceConstraint 全程不变，取自 session.contract */
  contract: Pick<TaskContract, 'resolvedScope' | 'sourceConstraint' | 'resourceLanguages'>;
  /** resourceResolver 对冻结 scope 的解析结果（每轮解析一次，轮内共享） */
  resources: ResourceDescriptor[];
  /** 可实际投入检索的书 id 全集（searchableBookIds(resources)） */
  searchableIds: string[];
  webAvailable: boolean;
  /** 排除 rejected/failed 后的有效指纹集合（registryStore.seenEffectiveFingerprints） */
  seenFingerprints: Set<string>;
  /**
   * P1-1（BEV-368 §8.7）→ #10 改为轮级：排除 rejected/failed 后，本会话已有效消耗过的
   * evidence-gap 组合指纹 → **当前轮之外**占用过它的不同研究轮数。调用方
   * （research/toolExecutor.ts）从 registryStore.consumedGapFingerprints 的 turn_index 集合
   * 里剔除本轮后传入——同一轮的多条不同 query 因此天然共用一次配额，崩溃重放也不会把同一轮
   * 误算成多轮。只在调用携带非空 gapId 时才参与判定；缺省按空集处理。
   */
  consumedGapFingerprints?: Map<string, number>;
  /**
   * 特斯拉方案 4b（换措辞重试）：evidence-gap 组合指纹 → **当前轮之外**该组合下已经真正试过的
   * query 原文。第 7 道闸在配额用满时靠它判「这条 query 是不是真的换了措辞」——换了才放行。
   * 与 consumedGapFingerprints 同源（同一批 attempt 行、同样排除 rejected/failed、同样由调用方
   * 剔除本轮，见 persistence/registryAttemptStore.ts consumedGapQueries）。缺省或对应指纹取不到
   * 历史时按「无从判断」处理，退回原来的无条件拒绝——宁可少放一次改写，也不要因为比不了就把
   * 硬闸变成摆设。
   */
  consumedGapQueries?: Map<string, string[]>;
  /** 本批已扣除前序 claim 后的剩余预算 */
  budgetRemaining: { searchCalls: number; pageReads: number };
  /** 已完整读取的来源；再次搜索应在预算 claim 前拒绝。 */
  exhaustedSourceRefs?: Set<string>;
  /** LLM function arguments 无法解析；必须优先拒绝，不能把空对象当作合法 bootstrap。 */
  argumentError?: 'invalid_json';
  /** 仅 coverage bootstrap 的 turn 0 允许 search_books 用空 query 触发结构/全文读取。 */
  allowEmptyCoverageQuery?: boolean;
  /**
   * 阶段 5（§3.7）：本次调用是 Coverage Policy 按未覆盖遍历单元合成的检索
   * （TranscriptToolCall.acquisition.origin === 'coverage_policy'）。它服务整个 scope、不带
   * canonical gap，因此与 turn 0 的 bootstrap 一样豁免第 11 道闸的 gap 校验——否则「语义已足
   * 但覆盖未完」这一格会被 all_required_supported 直接拒死，复合判定的第二象限根本走不通。
   * 其余各闸（scope / 来源约束 / 能力 / 语言 / 去重 / 预算）一条不少。
   */
  coverageTraversal?: boolean;
  /**
   * P0-3：本会话已登记候选覆盖的全部别名序号（persistence/registryAttemptStore.ts
   * knownAliasOrdinals），供 Evidence Assessment 的 supportingAliases 合法性校验。缺省按
   * 空集处理——本次调用若携带了 assessment 且引用了任何别名，会被判非法（保守：宁可拒绝
   * 一次没有真实登记来源的引用，也不放行编造的别名）。
   */
  knownAliasOrdinals?: Set<number>;
  /**
   * 历史 presence 闸兼容开关。新 Researcher 搜索路径恒 false，gapId 由 canonical progress 校验。
   */
  requireAssessment?: boolean;
  /**
   * 本次调用属于旧 operation 恢复出的 Turn 0 种子检索——此时一条材料都还没返回，assessment 必须是纯粹的
   * 初始检查表（全 missing / aliases 为空 / verdict=insufficient），见
   * protocol/researchAssessment.ts checkInitialAssessment。缺省 false/undefined 不做这层校验。
   */
  initialAssessmentTurn?: boolean;
  /** Probe 建立的入口清单；存在时 Researcher 只能更新状态与别名。 */
  entranceAssessment?: EvidenceAssessment;
  /** 从入口 definition + 已落 transcript/attempt 事实归约出的权威进展。 */
  researchProgress?: ResearchProgress;
  /** 生产研究环恒 true；显式要求时 canonical prior 缺失必须拒绝。 */
  requireCanonicalProgress?: boolean;
  /** transition proposal 所属轮次，写入 lastUpdatedTurn。 */
  turnIndex?: number;
  /**
   * #16：本会话内是否已发生过至少一次 assessment_required 拒绝（防死锁的一次性豁免开关）。
   * 由调用方在批内本地维护——同 seenFingerprintsLocal 的取舍：先查持久化基线，批内命中
   * 一次拒绝后立即在本地置位，保证同批后续调用也能看到，不依赖两次落库之间的时间差。
   */
  priorAssessmentViolation?: boolean;
}

export type GateVerdict =
  | {
      ok: true;
      resolvedTargetIds: string[];
      resolvedTargetRefs: string[];
      fingerprint: string;
      /** P1-1：本次调用若携带非空 gapId 才有值，供调用方落库/更新 consumedGapFingerprints */
      gapFingerprint?: string;
      /** 历史 presence 闸因防死锁而放行；新搜索路径不会产生。 */
      assessmentViolation?: boolean;
    }
  | { ok: false; code: RejectionCode; message: string };

function reject(code: RejectionCode, message: string): GateVerdict {
  return { ok: false, code, message };
}

/**
 * #16：assessment_required 拒绝文案——凝练给出一个可直接照抄的最小示例（一个 required 维度
 * + verdict），降低模型的服从成本。
 */
const ASSESSMENT_REQUIRED_MESSAGE =
  '从本轮起，search_books/search_web 必须同时携带 assessment 与 gapId 才能执行：assessment 是'
  + '当前证据充分性自评，gapId 必须等于其中一个 necessity=required 且 status=missing 的维度 '
  + 'id。最小示例（可照抄后按需修改）：{"assessment":{"answerDimensions":[{"id":"d1","label":'
  + '"待补的证据维度","necessity":"required","status":"missing","supportingAliases":[]}],'
  + '"verdict":"insufficient"},"gapId":"d1"}';

/**
 * #10：同一 gap 组合（gapId + 工具 + 目标范围）最多占用两个不同研究轮——同轮多条不同 query
 * 共用一次，第三个研究轮再检索同一 gap 才拒。这是对 P1-1「每个指纹只许一次」的有意放宽
 * （多部分枚举题需要同轮多角度取证），跨轮重试预算翻倍由既有总搜索预算兜底，不另设新预算。
 */
const MAX_GAP_TURNS = 2;

/**
 * 特斯拉方案 4b：换措辞重试的**绝对上限**。占满 MAX_GAP_TURNS 后不再无条件拒绝——若这条 query
 * 相对该 gap 已试过的检索词实质不同（研究侧同一把尺子：queryFingerprint.ts
 * isQuerySubstantiallyDifferent），再放一轮。依据是 trace 实证：8/10 收盘数据当时确实在库，
 * 只差一次加 "historical data" 的改写就能命中，预算却在改写发生前被这道闸耗尽。
 *
 * 但「换个说法」不能变成无限重试：到第 4 轮一律拒。总检索预算之外还得有这道本地硬顶，否则单个
 * gap 就能把整轮研究吃掉——放宽的是「一次有理由的改写」，不是这道闸本身。
 */
const MAX_GAP_TURNS_WITH_REPHRASE = 3;

/**
 * 特斯拉方案 4b：duplicate_evidence_gap 的两种面向模型文案。旧文案只给了「用已有材料作答」和
 * 「换范围/换工具」两条路，唯独没提「换个明显不同的措辞还能再搜一次」——而 trace 里恰恰是这条
 * 路能救活答案。所以拆成两句：还有改写额度时把改写这条出路写明白，额度用尽了才收敛到直接作答，
 * 不给模型开一张兑现不了的支票。
 */
function duplicateGapMessage(
  gapId: string,
  priorTurns: number,
  reason: 'substantially_same' | 'rephrase_cap',
): string {
  const prefix = `证据缺口 "${gapId}" 已在 ${priorTurns} 个研究轮用相同工具和范围检索过。`;
  if (reason === 'rephrase_cap') {
    return prefix
      + '换措辞重试的额度也已用完，这个方向已经试尽。请直接使用已有材料作答；'
      + '确有必要才明确说明理由后换范围/换工具，否则应直接提交答案。';
  }
  return prefix
    + '你这条 query 与此前试过的检索词实质相同，再搜一次不会有新证据。要么换一个明显不同的检索'
    + '角度或措辞（补充限定词、换主题词、改用另一种表述都算）再试一次，要么直接使用已有材料作答；'
    + '也可以明确说明理由后换范围/换工具。';
}

/** #10：Turn 0 初始 assessment 违规的面向模型措辞——指出违规点并给出唯一合法形态 */
function initialAssessmentMessage(issue: InitialAssessmentIssue): string {
  const detail = issue.kind === 'status_not_missing'
    ? `维度 "${issue.dimensionId}" 的 status 不是 missing`
    : issue.kind === 'aliases_not_empty'
      ? `维度 "${issue.dimensionId}" 的 supportingAliases 不为空`
      : `verdict 是 ${issue.verdict}`;
  return `本轮是研究的第一轮，还没有任何材料返回，assessment 只能是「回答需要哪些证据」的初始`
    + `清单：全部维度 status=missing、supportingAliases=[]、verdict=insufficient。`
    + `当前${detail}——请改成初始状态后重新发起检索。`;
}

/** resources 展开出的合法 book id 集合（章节归到所属书）——scope 判定的唯一依据 */
function legalBookIds(resources: ResourceDescriptor[]): Set<string> {
  const ids = new Set<string>();
  for (const resource of resources) {
    const parsed = parseRef(resource.ref);
    if (parsed && (parsed.kind === 'book' || parsed.kind === 'chapter')) ids.add(parsed.id);
  }
  return ids;
}

function stringArrayOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * 冻结契约 scope 展开出的书内目标 ref 全集（book/chapter）。只有 resolvedScope 已冻结
 * （status='resolved'）且全部目标都是书内引用时才返回非空数组；scope 为 none/ambiguous，
 * 或含书籍之外的目标（选区/历史消息/话题引用）时返回 null——「全部为书内目标」判不准就
 * 不判定，供 allSourcesExhausted 保守使用。
 */
function frozenBookOnlyScopeRefs(contract: Pick<TaskContract, 'resolvedScope'>): string[] | null {
  if (contract.resolvedScope.status !== 'resolved') return null;
  const targets = contract.resolvedScope.targets;
  if (targets.length === 0) return null;
  const refs: string[] = [];
  for (const target of targets) {
    const parsed = parseRef(target.ref);
    if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) return null;
    refs.push(target.ref);
  }
  return refs;
}

/**
 * BEV-386「动作空间坍缩」的同源判定函数：与本文件第 4 道闸「resolvedTargetRefs 过滤
 * exhaustedSourceRefs 后为空 → source_exhausted」共享同一套「ref 是否已耗尽」口径
 * （Set.has），只是把判定范围从「本次调用实际命中的 targetRefs」换成「契约冻结的全部书内
 * 目标」——全部耗尽即代表任何以该 scope 为目标的 search_books 调用都必然被拒
 * source_exhausted。
 *
 * 只在 sourceConstraint.mode === 'book_only'（search_web 恒被第 2 道闸 source_forbidden
 * 挡死，不必再问）且 scope 全部为书内目标时才可能返回 true；其余情况一律 false——不做任何
 * 概率性推断，拿不准就不触发。research/loopDriver.ts 的坍缩检测（mainLoop 每轮）与 turn 0
 * 全文直读收口共用本函数，不是两条独立逻辑；research/toolExecutor.ts 用它渲染
 * SearchToolResult.sourcesExhausted（层 2 availability）。
 */
export function allSourcesExhausted(
  contract: Pick<TaskContract, 'resolvedScope' | 'sourceConstraint'>,
  exhaustedSourceRefs: Set<string>,
): boolean {
  if (contract.sourceConstraint.mode !== 'book_only') return false;
  const refs = frozenBookOnlyScopeRefs(contract);
  return refs !== null && refs.length > 0 && refs.every(ref => exhaustedSourceRefs.has(ref));
}

/**
 * 第 1 道闸：scope。只对 search_books 生效——search_web 没有 scope 概念。
 * targetRefs 缺省或 scope 为 {status:'none'} 时不限定，直接取 searchableIds
 * （已解析的可检索全集）；否则每个 ref 必须落在 resources 展开出的合法 id 集内。
 */
function checkScope(
  tool: 'search_books' | 'search_web',
  input: Record<string, unknown>,
  ctx: GateContext,
): { ok: true; resolvedTargetIds: string[]; resolvedTargetRefs: string[] } | { ok: false; verdict: GateVerdict } {
  if (tool === 'search_web') return { ok: true, resolvedTargetIds: [], resolvedTargetRefs: [] };

  const rawTargetRefs = stringArrayOf(input.targetRefs);
  if (ctx.contract.resolvedScope.status === 'none' || rawTargetRefs.length === 0) {
    const frozenRefs = ctx.contract.resolvedScope.status === 'resolved'
      ? ctx.contract.resolvedScope.targets
          .map(target => target.ref)
          .filter(ref => {
            const parsed = parseRef(ref);
            return parsed?.kind === 'book' || parsed?.kind === 'chapter';
          })
      : [];
    const refs = frozenRefs.length > 0
      ? frozenRefs
      : ctx.searchableIds.map(id => `book:${id}`);
    return { ok: true, resolvedTargetIds: [...ctx.searchableIds], resolvedTargetRefs: refs };
  }

  const legal = legalBookIds(ctx.resources);
  const ids = new Set<string>();
  for (const ref of rawTargetRefs) {
    const parsed = parseRef(ref);
    if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter') || !legal.has(parsed.id)) {
      return {
        ok: false,
        verdict: reject(
          'scope_violation',
          `"${ref}" 不在本次研究已冻结的范围内，只能检索范围内的资源。`,
        ),
      };
    }
    ids.add(parsed.id);
  }
  return { ok: true, resolvedTargetIds: [...ids], resolvedTargetRefs: rawTargetRefs };
}

/** 第 2 道闸：来源约束。book_only 挡 search_web；no_retrieval 理论上进不来，兜底仍挡两者 */
function checkSourceConstraint(
  tool: 'search_books' | 'search_web',
  sourceConstraint: SourceConstraint,
): GateVerdict | null {
  if (sourceConstraint.mode === 'no_retrieval') {
    return reject('source_forbidden', '本次研究要求不检索，不能调用检索工具。');
  }
  if (sourceConstraint.mode === 'book_only' && tool === 'search_web') {
    return reject('source_forbidden', '本次研究限定只用书内内容，不能联网检索。');
  }
  return null;
}

/**
 * 第 3 道闸：capability。search_books 收窄到可检索交集（部分未索引则继续用交集，
 * 不静默换源）；全不可检索 / search_web 不可用则拒绝。
 */
function checkCapability(
  tool: 'search_books' | 'search_web',
  resolvedTargetIds: string[],
  ctx: GateContext,
): { ok: true; resolvedTargetIds: string[] } | { ok: false; verdict: GateVerdict } {
  if (tool === 'search_web') {
    if (!ctx.webAvailable) {
      return { ok: false, verdict: reject('source_unavailable', '联网检索当前不可用。') };
    }
    return { ok: true, resolvedTargetIds };
  }
  const searchable = new Set(ctx.searchableIds);
  const intersection = resolvedTargetIds.filter(id => searchable.has(id));
  if (intersection.length === 0) {
    return {
      ok: false,
      verdict: reject(
        'source_unavailable',
        '目标书籍尚未建好检索索引或不可用，暂时无法在其中查证。',
      ),
    };
  }
  return { ok: true, resolvedTargetIds: intersection };
}

/**
 * 第 5 道闸（P0-2）：query 语言。只在能从 resourceLanguages 唯一确定本次调用目标书语言时
 * 才判定——多本目标书语言不一致、或目标书语言未回填/判不准，一律放行（宁可漏拦不可误拦，
 * 见 research/tools/queryLanguage.ts 头注释）。只对 search_books 生效：search_web 没有单一
 * 目标书语言概念，联网内容天然跨语言。
 */
function checkQueryLanguage(
  tool: 'search_books' | 'search_web',
  query: string,
  activeTargetIds: string[],
  resourceLanguages: Record<string, QueryTargetLanguage> | undefined,
): GateVerdict | null {
  if (tool !== 'search_books' || !resourceLanguages) return null;
  const languages = new Set<QueryTargetLanguage>();
  for (const id of activeTargetIds) {
    const language = resourceLanguages[id];
    if (language) languages.add(language);
  }
  if (languages.size !== 1) return null;
  const [targetLanguage] = languages;
  if (!isQueryLanguageMismatch(query, targetLanguage)) return null;
  const label = targetLanguage === 'zh' ? '中文' : '英文';
  return reject(
    'query_language_mismatch',
    `query 与目标书正文语言（${label}）明显不符，请改用${label} query 重新发起检索。`,
  );
}

/**
 * 按序执行十一道闸。tool/input 是模型的原始调用；只在 search_books 分支读 targetRefs，
 * search_web 分支读 freshness 之外的字段一律忽略（freshness 不参与判定，执行时才用）。
 */
export function gateSearchCall(
  tool: 'search_books' | 'search_web',
  input: Record<string, unknown>,
  ctx: GateContext,
): GateVerdict {
  // 1) arguments：必须先于 scope/dedupe/budget，坏 JSON 与空 query 都不可成为可执行调用
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  const allowsEmptyQuery = tool === 'search_books' && ctx.allowEmptyCoverageQuery === true;
  if (ctx.argumentError || (query.length === 0 && !allowsEmptyQuery)) {
    return reject('invalid_arguments', '检索参数无效：query 必须是非空字符串。请修正参数后重试。');
  }

  // 2) scope
  const scoped = checkScope(tool, input, ctx);
  if (!scoped.ok) return scoped.verdict;

  // 3) source constraint
  const sourceVerdict = checkSourceConstraint(tool, ctx.contract.sourceConstraint);
  if (sourceVerdict) return sourceVerdict;

  // 4) capability
  const capable = checkCapability(tool, scoped.resolvedTargetIds, ctx);
  if (!capable.ok) return capable.verdict;

  const capableIds = new Set(capable.resolvedTargetIds);
  const activeTargetRefs = tool === 'search_books'
    ? scoped.resolvedTargetRefs.filter(ref => {
        const parsed = parseRef(ref);
        return !ctx.exhaustedSourceRefs?.has(ref)
          && Boolean(parsed && capableIds.has(parsed.id));
      })
    : scoped.resolvedTargetRefs;
  if (tool === 'search_books' && scoped.resolvedTargetRefs.length > 0 && activeTargetRefs.length === 0) {
    return reject('source_exhausted', '这些来源已经完整读取；重复搜索不会产生新证据。');
  }
  const activeTargetIds = tool === 'search_books'
    ? capable.resolvedTargetIds.filter(id => activeTargetRefs.some(ref => parseRef(ref)?.id === id))
    : capable.resolvedTargetIds;

  // 5) query language（P0-2）
  const languageVerdict = checkQueryLanguage(tool, query, activeTargetIds, ctx.contract.resourceLanguages);
  if (languageVerdict) return languageVerdict;

  // 6) dedupe — query 原文指纹
  const fingerprint = attemptFingerprint(tool, query, activeTargetRefs);
  if (ctx.seenFingerprints.has(fingerprint)) {
    return reject('duplicate_query', '这个方向已经搜索过，换一个角度或缩小/扩大范围再试。');
  }

  // 7) dedupe — evidence gap 组合指纹（P1-1，BEV-368 §8.7；#10 改为轮级计数）：只在调用携带
  // 非空 gapId 时才判定，不带 gapId 的调用（老会话/降级）完全不受影响，继续只走上面的 query
  // 指纹。同一 gap 组合最多占用 MAX_GAP_TURNS 个不同研究轮——同轮多条不同 query 共用一次
  // （调用方已把本轮从计数里剔除）。换 tool 或换 targetRefs 属实质变化，指纹天然区分，不会被
  // 这道闸拦下（跨工具/跨范围的逃逸面由总搜索预算兜底）。
  //
  // 特斯拉方案 4b：配额占满后不再无条件拒——先问「这条 query 相对该 gap 已试过的检索词是不是
  // 真的换了措辞」，换了就再放一轮（上限 MAX_GAP_TURNS_WITH_REPHRASE），没换才拒。拿不到历史
  // query（老会话/未接线）时按无从判断处理，维持原来的无条件拒绝。
  const gapIdRaw = typeof input.gapId === 'string' ? input.gapId.trim() : '';
  let gapFp: string | undefined;
  if (gapIdRaw) {
    gapFp = gapFingerprint(gapIdRaw, tool, activeTargetRefs);
    const priorTurns = ctx.consumedGapFingerprints?.get(gapFp) ?? 0;
    if (priorTurns >= MAX_GAP_TURNS) {
      const priorQueries = ctx.consumedGapQueries?.get(gapFp) ?? [];
      const rephrased = priorQueries.length > 0 && isQuerySubstantiallyDifferent(query, priorQueries);
      if (!rephrased) {
        return reject('duplicate_evidence_gap', duplicateGapMessage(gapIdRaw, priorTurns, 'substantially_same'));
      }
      if (priorTurns >= MAX_GAP_TURNS_WITH_REPHRASE) {
        return reject('duplicate_evidence_gap', duplicateGapMessage(gapIdRaw, priorTurns, 'rephrase_cap'));
      }
    }
  }

  // 8) budget
  if (ctx.budgetRemaining.searchCalls <= 0) {
    return reject('budget_exhausted', '检索预算已用完，无法再发起新的检索。');
  }

  const assessment = parseEvidenceAssessment(input.assessment);

  // 历史兼容分支：只有旧调用方显式 requireAssessment 时才执行 presence 闸。assessment 未解析成功，或
  // gapId 缺失/空白，二者任一即视为未满足——首次判定直接拒绝；本会话已因此拒绝过一次
  // （priorAssessmentViolation）则防死锁放行，跳过第 10 道语义校验（无 assessment 可校验），
  // 打 assessmentViolation 标记供 trace 观测。
  if (ctx.requireAssessment) {
    const gapIdPresent = typeof input.gapId === 'string' && input.gapId.trim().length > 0;
    if (!assessment || !gapIdPresent) {
      if (!ctx.priorAssessmentViolation) {
        return reject('assessment_required', ASSESSMENT_REQUIRED_MESSAGE);
      }
      return {
        ok: true,
        resolvedTargetIds: activeTargetIds,
        resolvedTargetRefs: activeTargetRefs,
        fingerprint,
        ...(gapFp ? { gapFingerprint: gapFp } : {}),
        assessmentViolation: true,
      };
    }
  }

  // 10) Turn 0 初始状态校验：旧 operation 的种子检索 assessment 只能是「回答需要哪些证据」的初始
  // 清单。违规按普通协议错误拒绝——Turn 0 的调用来自 Probe、任务已冻结，走不了 Probe 协议
  // 修复，拒绝结果进研究 transcript 由 Researcher 在 Turn 1 补救；刻意不套用 assessment_required
  // 的一次性防死锁豁免（方案 10.5-3）。Turn 0 全被拒也不死锁：guard 的连续无进展判定至少要
  // 两轮才触发，Turn 1 模型能正常重发检索。
  if (ctx.initialAssessmentTurn && assessment) {
    const issue = checkInitialAssessment(assessment);
    if (issue) return reject('invalid_initial_assessment', initialAssessmentMessage(issue));
  }

  if (assessment && ctx.entranceAssessment && !assessmentStructureMatches(ctx.entranceAssessment, assessment)) {
    return reject(
      'assessment_structure_changed',
      'assessment 改写了 Probe 建立的研究清单。只能更新 status 与 supportingAliases，'
      + '不得新增、删除、重排、重命名维度或改变 necessity。',
    );
  }

  const priorProgress = ctx.researchProgress
    ?? (ctx.entranceAssessment ? progressFromEntrance(ctx.entranceAssessment) : undefined);
  if (ctx.requireCanonicalProgress && !priorProgress && !ctx.allowEmptyCoverageQuery) {
    return reject(
      'assessment_required',
      '无法从 begin_research transcript 重建 canonical ResearchProgress；本次 transition proposal 未执行。',
    );
  }

  let proposedProgress = priorProgress;
  if (assessment && priorProgress) {
    const transition = applyProgressProposal(
      priorProgress,
      assessment,
      ctx.knownAliasOrdinals ?? new Set(),
      ctx.turnIndex ?? 0,
    );
    if (!transition.ok) {
      if (transition.issue.kind === 'invalid_alias' || transition.issue.kind === 'supported_without_alias') {
        const alias = transition.issue.kind === 'invalid_alias' ? ` "${transition.issue.alias}"` : '';
        return reject(
          'invalid_assessment_alias',
          `assessment transition 含无效证据别名${alias}；supported 状态必须由已登记 alias 支撑。`,
        );
      }
      return reject(
        'assessment_structure_changed',
        'assessment transition 违反 canonical ResearchProgress 单调性：不得改变入口结构、'
        + '删除既有 alias，或把 supported 回退为 missing。',
      );
    }
    proposedProgress = transition.progress;
  }

  // 11) evidence assessment 语义校验（P0-3）：未携带 assessment 的调用直接放行（向后兼容，
  // 见 research/evidenceAssessment.ts 头注释；coverage bootstrap 豁免路径与老会话/降级场景
  // 都会走到这里且 assessment 可能为 undefined）。携带了才判定 gapId 合法性与 supportingAliases
  // 真实性——三种拒因互斥，判定顺序见 checkAssessmentForSearchCall。
  const progressGap = proposedProgress && !ctx.allowEmptyCoverageQuery && !ctx.coverageTraversal
    ? checkProgressGap(proposedProgress, input.gapId)
    : null;
  const gapCheck = progressGap
    ? null
    : checkAssessmentForSearchCall(assessment, input.gapId, ctx.knownAliasOrdinals ?? new Set());
  if (progressGap === 'all_required_supported' || gapCheck?.kind === 'all_required_supported') {
    return reject(
      'all_required_supported',
      '当前 Evidence Assessment 显示全部 required 维度均已 supported，应直接调用 submit_answer 提交答案，不应再发起检索。',
    );
  }
  if (progressGap === 'gap_not_open' || gapCheck?.kind === 'gap_not_open') {
    return reject(
      'gap_not_open',
      'gapId 未指向本次 assessment 中一个仍是 necessity=required 且 status=missing 的维度，请先更新 answerDimensions 或直接提交答案。',
    );
  }
  if (gapCheck?.kind === 'invalid_alias') {
    return reject(
      'invalid_assessment_alias',
      `supportingAliases 中的 "${gapCheck.alias}" 不是本次研究已登记的合法别名。`,
    );
  }

  return {
    ok: true,
    resolvedTargetIds: activeTargetIds,
    resolvedTargetRefs: activeTargetRefs,
    fingerprint,
    ...(gapFp ? { gapFingerprint: gapFp } : {}),
  };
}

/**
 * 拒绝码 → 通用中文说明。gate 现场生成的拒绝消息更具体（带哪本书/哪个 ref）；这里是
 * toolExecutor 在崩溃恢复重放一条已终态的 rejected/failed attempt 时的兜底文案——
 * 具体细节（哪个 ref、哪本书）只在现场判定时才知道，不落库、也就无法在重放时还原。
 */
export const GENERIC_REJECTION_MESSAGES: Record<RejectionCode, string> = {
  invalid_arguments: '检索参数无效：query 必须是非空字符串。',
  scope_violation: '检索范围超出本次研究已冻结的范围。',
  source_forbidden: '来源约束不允许使用该检索工具。',
  source_unavailable: '所选来源当前不可检索。',
  duplicate_query: '这个方向已经搜索过，换一个角度再试。',
  // P0-2：query 语言与目标书正文语言明显不符（保守 script 级判定，见 research/tools/queryLanguage.ts）。
  query_language_mismatch: 'query 语言与目标书正文语言明显不符，请改用同语言 query 重新发起检索。',
  source_exhausted: '该来源已经完整读取，重复搜索不会产生新证据。',
  budget_exhausted: '检索预算已用完。',
  concurrency_limit: '本轮并发检索数量已达上限，请在下一轮再发起。',
  research_not_started: '研究尚未开始，无法执行检索。',
  timeout: '检索超时。',
  search_failed: '检索执行失败。',
  // BEV-372：这两个由 research/loopDriver.ts 在写结构化拒绝 tool_result 时直接引用，
  // 不经过 gateSearchCall（不属于检索边界闸的判定结果）。
  unknown_tool: '未识别的工具调用，本次调用未执行。',
  research_ended: '本轮已通过 submit_answer 结束研究，本次调用未执行。',
  // BEV-373：read_page 专属，由 research/tools/readPage.ts 产出。
  // BEV-378：门禁不再看 citable，改按「书内片段/已经读页产出」拒绝，文案同步更新。
  not_readable: '该别名不可读取——只有尚未读取过正文的网页检索摘要才能调用 read_page（书内片段与已读页产出的别名无需、也不能再读）。',
  duplicate_url: '这个网页已经读取过，以下是已提取的既有段落。',
  fetch_failed: '网页读取失败。',
  empty_content: '网页正文为空，无法提取。',
  no_relevant_passage: '页面正文中没有找到与研究问题相关的段落。',
  // BEV-368：强制收口轮里 submit_answer 之外的调用一律以此码拒绝，由 research/loopLand.ts 直接引用。
  // P0-4b（BEV-368 §8.5）：文案改为中性表述——预算耗尽只禁止继续检索，不预设 coverage 必须
  // partial，模型如实自判 complete/partial 均可能被接受。证据边界收口修复：即便本轮仍不配合
  // 走到系统代提交，coverage 也不再被闸门机械否决为 partial（见 answerGate.ts）。
  research_closure_only: '研究已结束，本轮只能调用 submit_answer 提交答案。本轮为强制收口：检索预算已耗尽，请如实自判 coverage——证据已完整覆盖问题选 complete，仍有真实缺口选 partial 并填写 limitations，不得为了图省事虚报覆盖度。',
  // BEV-378：read_page 抓到的正文未通过质量闸（疑似导航/壳页），不产出候选。
  extraction_junk: '页面正文抽取失败（疑似导航/壳页），该来源只能引用其检索摘要。',
  // P0-3：Evidence Assessment 机械校验（research/tools/toolGate.ts 第 11 道闸）。
  gap_not_open: 'gapId 未指向一个仍是 required 且 missing 的证据维度。',
  all_required_supported: '全部 required 维度均已 supported，应直接提交答案，不应再检索。',
  invalid_assessment_alias: 'supportingAliases 引用了不存在的别名。',
  // P1-1：evidence-gap 组合指纹判重（research/tools/toolGate.ts 第 7 道闸）。
  // 特斯拉方案 4b：配额占满后仍允许换措辞再搜一轮，重放文案同步给出这条出路——具体是「措辞
  // 实质相同」还是「换措辞额度用尽」只有现场判定时才知道，这里按前者（更常见、且给的出路更多）写。
  duplicate_evidence_gap: '这个证据缺口已在多个研究轮用相同工具和范围检索过，而这条 query 与'
    + '此前试过的检索词实质相同。请换一个明显不同的检索角度或措辞再试，或直接使用已有材料作答；'
    + '也可以明确说明理由后换范围/换工具，否则应直接提交答案。',
  // 历史 presence 闸重放文案；新 search schema 不再要求 assessment。
  assessment_required: ASSESSMENT_REQUIRED_MESSAGE,
  // #10：Turn 0 初始 assessment 必须是全 missing 的证据清单（第 10 道闸）。
  invalid_initial_assessment: '研究第一轮的 assessment 必须全部维度 status=missing、'
    + 'supportingAliases=[]、verdict=insufficient。',
  // 旧 transcript/operation 同轮 assessment 必须一致；新 search schema 不携带该字段
  // （批级校验在 research/toolExecutor.ts，不在本文件的逐调用纯函数里）。
  assessment_mismatch: '同一轮并发的检索调用携带了互不相同的 assessment，本轮全部调用未执行。'
    + '请让本轮所有 search_books/search_web 携带完全相同的 assessment 后重试。',
  assessment_structure_changed: 'assessment 改写了 Probe 建立的研究清单。只能更新 status 与 '
    + 'supportingAliases，不得改变维度结构或 necessity。',
  invalid_progress_update: '研究进展更新无效：只能更新入口定义的维度，并使用已登记证据别名。',
  multiple_progress_updates: '每轮最多调用一次 update_research_progress。',
  progress_search_required: 'update_research_progress 只能在继续研究时使用，并且同轮必须检索至少一个更新后仍开放的 required gap。',
  progress_submit_required: '这次进度更新会使全部 required 维度均已 supported；不要单独更新进度，应立即调用 submit_answer，并在 assessment 中提交终态清单。',
};
