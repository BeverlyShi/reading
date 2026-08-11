/**
 * research/researchProgress.ts — canonical ResearchProgress 纯归约器（阶段 3）
 *
 * begin_research assessment 只定义一次维度结构；当前进展始终从 transcript + 已登记 alias 真值
 * 重算，不落新表，因此 fresh/resume 共享同一结果。
 *
 * 阶段 3（方案 §3.5「Canonical Progress 的唯一写入者」）：checklist 状态的**唯一**写入通道是
 * 受校验的 Gate assessment（transcript 上的 GateAssessmentRecord，由 Runtime 写入）。
 * Researcher 的两条历史通道——`update_research_progress` 与检索调用携带的 assessment 提案——
 * 只为**旧 transcript 恢复**保留归约能力（新运行的工具面已不再暴露它们：update 工具整个删掉，
 * 检索 schema 的 additionalProperties=false 且 required 不含 assessment，见 toolDefinitions.ts），
 * 语义与阶段 2 逐字不变；两类事实同时存在的旧会话按 transcript 轮次顺序合并，且都受同一条
 * 单调规则约束（missing→supported 单向、alias 只做并集），所以先后顺序不影响终态。
 * 残余风险只剩「越界 provider 在新运行里硬塞 assessment」，那也只能沿同一条单调规则推进、
 * 不能改结构或伪造 alias；阶段 4 删掉这两个兼容分支后归零。
 */
import {
  parseAlias,
  type EvidenceAssessment,
  type GateAssessmentRecord,
  type ResearchProgress,
  type ResearchProgressDimension,
  type ResearchProgressUpdate,
  type TranscriptEntry,
} from '../protocol';
import { assessmentStructureMatches, deriveEntranceAssessment, parseEvidenceAssessment } from './evidenceAssessment';
import type { ResearchStopReason } from './researchStopReason';

/** 被这些拒绝码挡下的 assessment 提案不进入归约；重放归约的一方（research/loopGuard.ts）必须用同一份判据 */
export const TRANSITION_REJECTION_CODES: ReadonlySet<string> = new Set([
  'invalid_assessment_alias',
  'assessment_required',
  'invalid_initial_assessment',
  'assessment_mismatch',
  'assessment_structure_changed',
]);

export type ProgressTransitionIssue =
  | { kind: 'structure_changed' }
  | { kind: 'status_regression'; dimensionId: string }
  | { kind: 'alias_removed'; dimensionId: string; alias: string }
  | { kind: 'invalid_alias'; dimensionId: string; alias: string }
  | { kind: 'supported_without_alias'; dimensionId: string };

export type ProgressTransitionResult =
  | { ok: true; progress: ResearchProgress }
  | { ok: false; issue: ProgressTransitionIssue };

export type ProgressUpdateIssue =
  | { kind: 'invalid_shape' }
  | { kind: 'unknown_dimension'; dimensionId: string }
  | { kind: 'invalid_alias'; dimensionId: string; alias: string };

export type ProgressUpdateResult =
  | { ok: true; progress: ResearchProgress }
  | { ok: false; issue: ProgressUpdateIssue };

export function parseResearchProgressUpdate(raw: unknown): ResearchProgressUpdate | undefined {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { patches?: unknown }).patches)) return undefined;
  const patches = (raw as { patches: unknown[] }).patches;
  if (patches.length === 0) return undefined;
  const parsed = patches.flatMap(patch => {
    if (!patch || typeof patch !== 'object') return [];
    const { dimensionId, supportingAliases } = patch as Record<string, unknown>;
    if (typeof dimensionId !== 'string' || !dimensionId.trim() || !Array.isArray(supportingAliases)
      || supportingAliases.length === 0 || supportingAliases.some(alias => typeof alias !== 'string')) return [];
    return [{ dimensionId: dimensionId.trim(), supportingAliases: [...new Set(supportingAliases as string[])] }];
  });
  return parsed.length === patches.length ? { patches: parsed } : undefined;
}

/** 增量 patch 只能把既有维度推进到 supported，并把已验证 alias 并入集合。 */
export function applyResearchProgressUpdate(
  prior: ResearchProgress,
  update: ResearchProgressUpdate,
  knownAliasOrdinals: Set<number>,
  turnIndex: number,
): ProgressUpdateResult {
  let progress = prior;
  for (const patch of update.patches) {
    const index = progress.answerDimensions.findIndex(dimension => dimension.id === patch.dimensionId);
    if (index < 0) return { ok: false, issue: { kind: 'unknown_dimension', dimensionId: patch.dimensionId } };
    for (const alias of patch.supportingAliases) {
      const ordinal = parseAlias(alias);
      if (ordinal === null || !knownAliasOrdinals.has(ordinal)) {
        return { ok: false, issue: { kind: 'invalid_alias', dimensionId: patch.dimensionId, alias } };
      }
    }
    progress = {
      answerDimensions: progress.answerDimensions.map((dimension, dimensionIndex) => dimensionIndex === index
        ? {
            ...dimension,
            status: 'supported' as const,
            supportingAliases: [...new Set([...dimension.supportingAliases, ...patch.supportingAliases])],
            lastUpdatedTurn: turnIndex,
          }
        : dimension),
    };
  }
  return { ok: true, progress };
}

export function progressFromEntrance(
  entrance: EvidenceAssessment,
  turnIndex = 0,
): ResearchProgress {
  return {
    answerDimensions: entrance.answerDimensions.map(dimension => ({
      id: dimension.id,
      label: dimension.label,
      necessity: dimension.necessity,
      status: dimension.status,
      supportingAliases: [...new Set(dimension.supportingAliases)],
      attempts: 0,
      lastUpdatedTurn: turnIndex,
    })),
  };
}

function asAssessment(progress: ResearchProgress): EvidenceAssessment {
  return {
    answerDimensions: progress.answerDimensions.map(dimension => ({
      id: dimension.id,
      label: dimension.label,
      necessity: dimension.necessity,
      status: dimension.status === 'supported' ? 'supported' : 'missing',
      supportingAliases: dimension.supportingAliases,
    })),
    verdict: 'insufficient',
  };
}

/** 校验并应用单调跃迁；失败时原 progress 保持不变。 */
export function applyProgressProposal(
  prior: ResearchProgress,
  proposal: EvidenceAssessment,
  knownAliasOrdinals: Set<number>,
  turnIndex: number,
): ProgressTransitionResult {
  if (!assessmentStructureMatches(asAssessment(prior), proposal)) {
    return { ok: false, issue: { kind: 'structure_changed' } };
  }

  for (let index = 0; index < prior.answerDimensions.length; index += 1) {
    const previous = prior.answerDimensions[index];
    const next = proposal.answerDimensions[index];
    if (previous.status === 'supported' && next.status !== 'supported') {
      return { ok: false, issue: { kind: 'status_regression', dimensionId: previous.id } };
    }
    for (const alias of previous.supportingAliases) {
      if (!next.supportingAliases.includes(alias)) {
        return { ok: false, issue: { kind: 'alias_removed', dimensionId: previous.id, alias } };
      }
    }
    for (const alias of next.supportingAliases) {
      const ordinal = parseAlias(alias);
      if (ordinal === null || !knownAliasOrdinals.has(ordinal)) {
        return { ok: false, issue: { kind: 'invalid_alias', dimensionId: previous.id, alias } };
      }
    }
    if (next.status === 'supported' && next.supportingAliases.length === 0) {
      return { ok: false, issue: { kind: 'supported_without_alias', dimensionId: previous.id } };
    }
  }

  return {
    ok: true,
    progress: {
      answerDimensions: prior.answerDimensions.map((previous, index): ResearchProgressDimension => {
        const next = proposal.answerDimensions[index];
        const aliases = [...new Set(next.supportingAliases)];
        const status = next.status === 'supported'
          ? 'supported' as const
          : previous.status;
        const changed = status !== previous.status
          || aliases.length !== previous.supportingAliases.length
          || aliases.some((alias, aliasIndex) => alias !== previous.supportingAliases[aliasIndex]);
        return {
          ...previous,
          status,
          supportingAliases: aliases,
          lastUpdatedTurn: changed ? turnIndex : previous.lastUpdatedTurn,
        };
      }),
    },
  };
}

/**
 * 阶段 3（§3.5）：受校验 Gate assessment → canonical progress 的单调合并。**永不失败**——
 * 结构与语义校验已经在 §3.4 的两道关口做完（sufficiencyGate.parseSufficiencyGateResult 拒掉
 * 伪造 alias / 遗漏 dimension / 与 verdict 矛盾的输出，被拒的判定根本不会写进 transcript），
 * 这里只负责「已经合法的判定如何并入既有状态」，规则四条：
 *
 *  1. required/optional 维度只能 missing → supported，已 supported 不因后续判定回退；
 *  2. supportingAliases 做去重并集，不覆盖（后一次判定漏列的旧 alias 不会丢）；
 *  3. checklist 的 id/label/necessity 一律沿用 Probe 的固定定义——判定里没出现的维度保持原状，
 *     出现了 canonical 不认识的 id 直接忽略，模型无法增删改结构；
 *  4. alias 必须是本会话已登记的（knownAliasOrdinals），否则单条丢弃；丢弃后没有任何合法
 *     alias 支撑时不允许提升为 supported。
 *
 * 第 4 条与 §3.4 校验重复是有意的：归约器也用于**重放旧 transcript**，那时的 alias 全集与
 * 当初判定时不一定相同，宁可少认一条支撑，也不让 canonical 里出现无来源的 supported。
 */
export function applyGateAssessment(
  prior: ResearchProgress,
  assessment: GateAssessmentRecord,
  knownAliasOrdinals: Set<number>,
  turnIndex: number,
): ResearchProgress {
  const gateById = new Map(assessment.dimensions.map(dimension => [dimension.id, dimension]));
  return {
    answerDimensions: prior.answerDimensions.map((dimension): ResearchProgressDimension => {
      const gate = gateById.get(dimension.id);
      if (!gate) return dimension;
      const aliases = [...new Set([
        ...dimension.supportingAliases,
        ...gate.supportingAliases.filter(alias => {
          const ordinal = parseAlias(alias);
          return ordinal !== null && knownAliasOrdinals.has(ordinal);
        }),
      ])];
      // 主线 B：状态优先级 supported > confirmed_absent > missing，单调不回退。
      //  - supported 一旦成立永不撤销（既有口径：跨轮累积，后续判定不得让已支撑的维度倒退）；
      //  - confirmed_absent 可以被后续 supported 覆盖——「先确认书里没有、后来在别处找到了」
      //    是真实的推进，不是回退；反之 supported 不会退回 confirmed_absent。
      //  - missing → confirmed_absent 是正常晋升，同样要求判官给了非空别名（缺席证明），
      //    与 supported 要求非空别名同理：没有凭据就不改状态，避免空口终止一个缺口。
      const status = dimension.status === 'supported' || (gate.status === 'supported' && aliases.length > 0)
        ? 'supported' as const
        : dimension.status === 'confirmed_absent'
          || (gate.status === 'confirmed_absent' && aliases.length > 0)
          ? 'confirmed_absent' as const
          : dimension.status;
      const changed = status !== dimension.status || aliases.length !== dimension.supportingAliases.length;
      return {
        ...dimension,
        status,
        supportingAliases: aliases,
        lastUpdatedTurn: changed ? turnIndex : dimension.lastUpdatedTurn,
      };
    }),
  };
}

/**
 * §3.5 的 CanonicalProgressSnapshot：Runtime 每轮从同一个归约器生成、喂给 Gate、Researcher
 * 上下文（阶段 4 起还有 Action Resolver 与 Compose/Packager）的结构化状态。
 *
 * 比 §3.5 多带 label/necessity 两个字段：Gate 输入的 checklist 就是从这里出的（§五-阶段3
 * 第 4 项要求两者同源），另建一份就等于又多一个 checklist 真值。
 */
export interface CanonicalProgressDimensionSnapshot {
  id: string;
  label: string;
  necessity: 'required' | 'optional';
  /** 主线 B：confirmed_absent = 判官凭证据确认内容不在可及来源中（终止态，不进 openRequiredGapIds） */
  status: 'missing' | 'supported' | 'blocked' | 'confirmed_absent';
  supportingAliases: string[];
  attempts: number;
  blockedReason?: ResearchStopReason;
}

export interface CanonicalProgressSnapshot {
  dimensions: CanonicalProgressDimensionSnapshot[];
  /** 仍可取证的 required 缺口：既没 supported 也没 blocked。Gate 意图只能指向它们。 */
  openRequiredGapIds: string[];
}

/**
 * 单 gap 取证上限（§3.5 `gap_attempt_limit` 的事实来源），单位是**研究轮**不是工具调用：
 * 同一轮里针对同一缺口的多条并行 query 属于同一次取证尝试（§3.6「一轮一次结果归类」，也是
 * tools/toolGate.ts 第 7 道闸的口径），按调用计数会让「一轮两条 query」白白烧掉两次额度。
 *
 * 取 3 不是新预算：第 7 道闸已经把「同 gapId + 同工具 + 同范围」限制在 MAX_GAP_TURNS(2) 个
 * 研究轮，换工具或换范围还能继续；总上限取 3 等于在那道闸之上再给一次换工具/换范围的机会，
 * 超过即认定这个缺口在当前 scope 内取不到证据。
 */
export const MAX_GAP_ACQUISITION_TURNS = 3;

/**
 * canonical progress + 结构化执行事实 → 快照（§3.5）。
 *
 * `blocked` 只来自执行事实，绝不来自 Gate 的语义判定：Gate 判 missing 只说明证据还不够
 * （§3.5 末段）。现状接通两类事实：
 *  - `source_exhausted`：目标来源已全部读完（tools/toolGate.allSourcesExhausted，会话级事实，
 *    命中时对每个仍开放的 gap 都成立）；
 *  - `gap_attempt_limit`：该 gap 已发起过 MAX_GAP_ACQUISITION_ATTEMPTS 次已结算的取证动作却
 *    仍是 missing。
 * 「工具政策禁止」（§3.5 的 tool_forbidden）没有接：现状 toolGate 的 source_forbidden 只拒当次
 * 调用，被拒之后该 gap 换工具/换范围仍可继续取证，没有「这个 gap 的取证途径已被政策彻底封死」
 * 的结构化事实——伪造它会把还能继续的缺口判死。
 */
export function canonicalProgressSnapshotOf(
  progress: ResearchProgress,
  facts: {
    allSourcesExhausted?: boolean;
    /** 逐 gap 已发起取证的研究轮数（gapAcquisitionTurnsOf），缺省视作 0 轮 */
    acquisitionTurnsByGap?: ReadonlyMap<string, number>;
  } = {},
): CanonicalProgressSnapshot {
  const dimensions = progress.answerDimensions.map((dimension): CanonicalProgressDimensionSnapshot => {
    if (dimension.status === 'supported') {
      return {
        id: dimension.id,
        label: dimension.label,
        necessity: dimension.necessity,
        status: 'supported',
        supportingAliases: dimension.supportingAliases,
        attempts: dimension.attempts,
      };
    }
    // 主线 B：confirmed_absent 与 supported 一样是终止态，直接原样带出——不进
    // openRequiredGapIds（不再被建议检索）、也不参与 blocked 归约（它不是「Runtime 判定
    // 走不下去」，而是「判官看着证据确认内容不在这里」，两者的收口文案与记账语义不同）。
    if (dimension.status === 'confirmed_absent') {
      return {
        id: dimension.id,
        label: dimension.label,
        necessity: dimension.necessity,
        status: 'confirmed_absent',
        supportingAliases: dimension.supportingAliases,
        attempts: dimension.attempts,
      };
    }
    const blockedReason: ResearchStopReason | undefined = facts.allSourcesExhausted
      ? { kind: 'source_exhausted', gapId: dimension.id }
      : (facts.acquisitionTurnsByGap?.get(dimension.id) ?? 0) >= MAX_GAP_ACQUISITION_TURNS
        ? { kind: 'gap_attempt_limit', gapId: dimension.id }
        : undefined;
    return {
      id: dimension.id,
      label: dimension.label,
      necessity: dimension.necessity,
      status: blockedReason ? 'blocked' : 'missing',
      supportingAliases: dimension.supportingAliases,
      attempts: dimension.attempts,
      ...(blockedReason ? { blockedReason } : {}),
    };
  });
  return {
    dimensions,
    openRequiredGapIds: dimensions
      .filter(dimension => dimension.necessity === 'required' && dimension.status === 'missing')
      .map(dimension => dimension.id),
  };
}

/** 全部 required 缺口都已 supported 或 blocked，且至少一个是 blocked（§3.5 all_remaining_gaps_blocked）。 */
export function allRemainingGapsBlocked(snapshot: CanonicalProgressSnapshot): ResearchStopReason | undefined {
  const required = snapshot.dimensions.filter(dimension => dimension.necessity === 'required');
  if (required.length === 0 || required.some(dimension => dimension.status === 'missing')) return undefined;
  return required.find(dimension => dimension.status === 'blocked')?.blockedReason;
}

function toolResults(transcript: TranscriptEntry[]): Map<string, Extract<TranscriptEntry, { kind: 'tool_result' }>> {
  const results = new Map<string, Extract<TranscriptEntry, { kind: 'tool_result' }>>();
  for (const entry of transcript) {
    if (entry.kind === 'tool_result') results.set(`${entry.turnIndex}:${entry.toolUseId}`, entry);
  }
  return results;
}

/** 取证工具集：单 gap 尝试计数与 attempts 记账都按这三个工具算（read_page 也是一次取证动作）。 */
const ACQUISITION_TOOLS: ReadonlySet<string> = new Set(['search_books', 'search_web', 'read_page']);

/**
 * 一次取证动作服务的 canonical gap。WP-10 起 Runtime 合成动作把归属结构化落在
 * `acquisition.gapId` 上（read_page 的参数里本来就没有 gapId，只能从这里读）；模型自主调用与
 * 旧 transcript 仍从 `input.gapId` 读。两条来源同一语义，不并列成两套计数。
 */
function acquisitionGapIdOf(call: { input: Record<string, unknown>; acquisition?: { gapId?: string } }): string {
  const fromMeta = call.acquisition?.gapId?.trim();
  if (fromMeta) return fromMeta;
  return typeof call.input.gapId === 'string' ? call.input.gapId.trim() : '';
}

/**
 * 逐 gap 已经发起过取证的**研究轮**数（§3.5 blocked 事实之一）。只数已结算（有 tool_result）
 * 的取证调用：尚未落结果的崩溃缝不算一次尝试，恢复补齐后自然计入。被拒的调用同样计入——
 * 对这个缺口而言，一轮拿不回证据就是一次没成的尝试，拒因如何不改变这件事。
 */
export function gapAcquisitionTurnsOf(transcript: TranscriptEntry[]): Map<string, number> {
  const results = toolResults(transcript);
  const turnsByGap = new Map<string, Set<number>>();
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    for (const call of entry.toolCalls) {
      if (!ACQUISITION_TOOLS.has(call.tool)) continue;
      if (!results.has(`${entry.turnIndex}:${call.toolUseId}`)) continue;
      const gapId = acquisitionGapIdOf(call);
      if (!gapId) continue;
      const turns = turnsByGap.get(gapId) ?? new Set<number>();
      turns.add(entry.turnIndex);
      turnsByGap.set(gapId, turns);
    }
  }
  return new Map([...turnsByGap].map(([gapId, turns]) => [gapId, turns.size]));
}

/**
 * transcript 顺序归约。只有已有 tool_result 的调用才算 attempt；当前尚待过闸的 assistant
 * proposal 不会提前污染 prior，恢复补齐结果后再自然进入下一次归约。
 *
 * 阶段 3 起状态跃迁按轮次顺序合并三类事实：本轮 assistant 记录上的 Gate 判定（新运行的唯一
 * 写入者）、旧 transcript 的 update_research_progress、旧检索调用携带的 assessment 提案。
 * 同一个 evidenceRevisionId 的 Gate 判定只归约一次——无新 revision 时同一份判定会被幂等复用
 * 并写进多轮，重复归约本身是无害的（合并单调），去重只是让 lastUpdatedTurn 保持确定。
 */
export function deriveResearchProgress(
  transcript: TranscriptEntry[],
  knownAliasOrdinals: Set<number>,
): ResearchProgress | undefined {
  const entrance = deriveEntranceAssessment(transcript);
  if (!entrance) return undefined;
  const begin = transcript.find(entry => entry.kind === 'assistant'
    && entry.toolCalls.some(call => call.tool === 'begin_research'));
  let progress = progressFromEntrance(entrance, begin?.turnIndex ?? 0);
  const results = toolResults(transcript);
  // 阶段 5：去重键是 `{revision, batch}` 而不是单个 revision——coverage 分批判定时同一
  // revision 会产生多份判定，各批必须**各自并入一次**（单调合并，§3.7 第 5 条）；只按
  // revision 去重会把第二批之后的 supported 结论整个丢掉。relevance 恒无 batchId，
  // 键退化成 `revision#`，与阶段 3 的行为逐字相同。
  const mergedAssessments = new Set<string>();

  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    for (const call of entry.toolCalls) {
      if (call.tool === 'update_research_progress') {
        const result = results.get(`${entry.turnIndex}:${call.toolUseId}`);
        const update = parseResearchProgressUpdate(call.input);
        if (result && !result.isError && update) {
          const transition = applyResearchProgressUpdate(progress, update, knownAliasOrdinals, entry.turnIndex);
          if (transition.ok) progress = transition.progress;
        }
        continue;
      }
      if (!ACQUISITION_TOOLS.has(call.tool)) continue;
      const result = results.get(`${entry.turnIndex}:${call.toolUseId}`);
      if (!result) continue;

      const gapId = acquisitionGapIdOf(call);
      const gapIndex = progress.answerDimensions.findIndex(dimension => dimension.id === gapId);
      if (gapIndex >= 0) {
        const dimensions = progress.answerDimensions.map((dimension, index) => index === gapIndex
          ? { ...dimension, attempts: dimension.attempts + 1, lastUpdatedTurn: entry.turnIndex }
          : dimension);
        progress = { answerDimensions: dimensions };
      }

      // 阶段 6：Runtime 合成的检索动作不带 assessment（见 sufficiencyCheckpoint 的动作构造），
      // 这条分支自此**只服务历史 transcript**——旧数据的读取兼容永久保留，不随决策面一起删。
      const proposal = parseEvidenceAssessment(call.input.assessment);
      if (proposal && !TRANSITION_REJECTION_CODES.has(result.errorCode ?? '')) {
        const transition = applyProgressProposal(progress, proposal, knownAliasOrdinals, entry.turnIndex);
        if (transition.ok) progress = transition.progress;
      }

    }
    if (entry.gateAssessment) {
      const key = `${entry.gateAssessment.evidenceRevisionId}#${entry.gateAssessment.batchId ?? ''}`;
      if (!mergedAssessments.has(key)) {
        mergedAssessments.add(key);
        progress = applyGateAssessment(progress, entry.gateAssessment, knownAliasOrdinals, entry.turnIndex);
      }
    }
  }
  return progress;
}

export function allRequiredProgressSupported(progress: ResearchProgress): boolean {
  const required = progress.answerDimensions.filter(dimension => dimension.necessity === 'required');
  return required.length > 0 && required.every(dimension => dimension.status === 'supported');
}

export function checkProgressGap(
  progress: ResearchProgress,
  rawGapId: unknown,
): 'ok' | 'all_required_supported' | 'gap_not_open' {
  if (allRequiredProgressSupported(progress)) return 'all_required_supported';
  const gapId = typeof rawGapId === 'string' ? rawGapId.trim() : '';
  const dimension = progress.answerDimensions.find(item => item.id === gapId);
  return dimension?.necessity === 'required' && dimension.status === 'missing'
    ? 'ok'
    : 'gap_not_open';
}
