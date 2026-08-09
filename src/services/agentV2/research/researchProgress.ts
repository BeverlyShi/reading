/**
 * research/researchProgress.ts — canonical ResearchProgress 纯归约器（阶段 3）
 *
 * begin_research assessment 只定义一次维度结构；后续 assessment 是 transition proposal。
 * 当前进展始终从 transcript + 已登记 alias 真值重算，不落新表，因此 fresh/resume 共享同一结果。
 */
import {
  parseAlias,
  type EvidenceAssessment,
  type ResearchProgress,
  type ResearchProgressDimension,
  type ResearchProgressUpdate,
  type TranscriptEntry,
} from '../protocol';
import { assessmentStructureMatches, deriveEntranceAssessment, parseEvidenceAssessment } from './evidenceAssessment';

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

function toolResults(transcript: TranscriptEntry[]): Map<string, Extract<TranscriptEntry, { kind: 'tool_result' }>> {
  const results = new Map<string, Extract<TranscriptEntry, { kind: 'tool_result' }>>();
  for (const entry of transcript) {
    if (entry.kind === 'tool_result') results.set(`${entry.turnIndex}:${entry.toolUseId}`, entry);
  }
  return results;
}

/**
 * transcript 顺序归约。只有已有 tool_result 的调用才算 attempt；当前尚待过闸的 assistant
 * proposal 不会提前污染 prior，恢复补齐结果后再自然进入下一次归约。
 */
export function deriveResearchProgress(
  transcript: TranscriptEntry[],
  knownAliasOrdinals: Set<number>,
  blockedGapIds: Set<string> = new Set(),
): ResearchProgress | undefined {
  const entrance = deriveEntranceAssessment(transcript);
  if (!entrance) return undefined;
  const begin = transcript.find(entry => entry.kind === 'assistant'
    && entry.toolCalls.some(call => call.tool === 'begin_research'));
  let progress = progressFromEntrance(entrance, begin?.turnIndex ?? 0);
  const results = toolResults(transcript);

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
      if (call.tool !== 'search_books' && call.tool !== 'search_web') continue;
      const result = results.get(`${entry.turnIndex}:${call.toolUseId}`);
      if (!result) continue;

      const gapId = typeof call.input.gapId === 'string' ? call.input.gapId.trim() : '';
      const gapIndex = progress.answerDimensions.findIndex(dimension => dimension.id === gapId);
      if (gapIndex >= 0) {
        const dimensions = progress.answerDimensions.map((dimension, index) => index === gapIndex
          ? { ...dimension, attempts: dimension.attempts + 1, lastUpdatedTurn: entry.turnIndex }
          : dimension);
        progress = { answerDimensions: dimensions };
      }

      const proposal = parseEvidenceAssessment(call.input.assessment);
      if (proposal && !TRANSITION_REJECTION_CODES.has(result.errorCode ?? '')) {
        const transition = applyProgressProposal(progress, proposal, knownAliasOrdinals, entry.turnIndex);
        if (transition.ok) progress = transition.progress;
      }

    }
  }
  progress = {
    answerDimensions: progress.answerDimensions.map(dimension => blockedGapIds.has(dimension.id)
      && dimension.status !== 'supported'
      ? { ...dimension, status: 'blocked' as const }
      : dimension),
  };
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
