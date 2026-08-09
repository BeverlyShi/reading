/** 从持久化研究事实组装 Gate 输入，并把不足判定映射回既有搜索工具。 */
import {
  aliasFor,
  parseRef,
  type EvidenceAssessment,
  type ResearchProgress,
  type ResearchSessionV2,
  type SearchCandidateRecord,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../protocol';
import { fnv1a } from './actionId';
import { deriveResearchProgress } from './researchProgress';
import type { ResearcherLoopRegistryDeps } from './loopTypes';
import type { SufficiencyGateInput, SufficiencyGateResult } from './sufficiencyGate';

const MAX_CANDIDATES = 18;
const SEARCH_TOOLS = new Set(['search_books', 'search_web']);
const ALIAS_PATTERN = /\bsrc_(\d+)\b/g;

interface SearchTemplate {
  tool: 'search_books' | 'search_web';
  input: Record<string, unknown>;
}

export interface SufficiencyCheckpoint {
  sourceTurn: number;
  input: SufficiencyGateInput;
  /** Gate 自动搜索只能指向这些 canonical 仍开放的 required gap。 */
  openRequiredGapIds: string[];
  /** 生成 submit handoff 时保留既有 supported 状态与 aliases，满足单调跃迁。 */
  canonicalProgress: ResearchProgress;
  currentQueriesByGap: Record<string, string>;
  searchTemplatesByGap: Record<string, SearchTemplate>;
}

type AssistantEntry = Extract<TranscriptEntry, { kind: 'assistant' }>;
type ToolResultEntry = Extract<TranscriptEntry, { kind: 'tool_result' }>;

function aliasesFrom(content: string): string[] {
  const aliases: string[] = [];
  for (const match of content.matchAll(ALIAS_PATTERN)) aliases.push(`src_${match[1]}`);
  return [...new Set(aliases)];
}

export function latestCompletedSearchTurn(transcript: TranscriptEntry[]): number | undefined {
  const results = new Map<string, ToolResultEntry>();
  for (const entry of transcript) {
    if (entry.kind === 'tool_result') results.set(`${entry.turnIndex}:${entry.toolUseId}`, entry);
  }
  const assistants = transcript.filter((entry): entry is AssistantEntry => entry.kind === 'assistant')
    .sort((a, b) => b.turnIndex - a.turnIndex);
  for (const assistant of assistants) {
    const calls = assistant.toolCalls.filter(call => SEARCH_TOOLS.has(call.tool));
    if (calls.length === 0) continue;
    const completed = calls.map(call => results.get(`${assistant.turnIndex}:${call.toolUseId}`));
    if (completed.some(result => result && !result.isError && aliasesFrom(result.content).length > 0)) {
      return assistant.turnIndex;
    }
  }
  return undefined;
}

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

function candidateLine(candidate: SearchCandidateRecord): string {
  return `- ${aliasFor(candidate.aliasOrdinal)} [${candidate.sourceType}] ${candidate.snippet}`;
}

function orderedAliases(progress: ResearchProgress, recentAliases: string[], citable: SearchCandidateRecord[]): string[] {
  const aliases = [
    ...progress.answerDimensions.flatMap(item => item.supportingAliases),
    ...recentAliases,
    ...citable.map(candidate => aliasFor(candidate.aliasOrdinal)),
  ];
  return [...new Set(aliases)].slice(0, MAX_CANDIDATES);
}

export async function deriveSufficiencyCheckpoint(input: {
  session: ResearchSessionV2;
  transcript: TranscriptEntry[];
  sourceTurn: number;
  registry: ResearcherLoopRegistryDeps;
}): Promise<SufficiencyCheckpoint | undefined> {
  const { session, transcript, sourceTurn, registry } = input;
  if ((session.contract.evidenceGoal ?? 'relevance') !== 'relevance') return undefined;
  const question = session.contract.resolvedQuestion?.trim();
  const resourceLanguage = uniqueResourceLanguage(session);
  if (!question || !resourceLanguage) return undefined;
  const knownAliases = await registry.knownAliasOrdinals?.(session.researchSessionId) ?? new Set<number>();
  const progress = deriveResearchProgress(transcript, knownAliases);
  if (!progress) return undefined;

  const assistant = transcript.find(
    (entry): entry is AssistantEntry => entry.kind === 'assistant' && entry.turnIndex === sourceTurn,
  );
  if (!assistant) return undefined;
  const resultByUseId = new Map(transcript.filter(
    (entry): entry is ToolResultEntry => entry.kind === 'tool_result' && entry.turnIndex === sourceTurn,
  ).map(entry => [entry.toolUseId, entry]));
  const recentAliases = assistant.toolCalls.filter(call => SEARCH_TOOLS.has(call.tool))
    .flatMap(call => {
      const result = resultByUseId.get(call.toolUseId);
      return result && !result.isError ? aliasesFrom(result.content) : [];
    });
  if (recentAliases.length === 0) return undefined;

  const citable = await registry.citableCandidatesForSession(session.researchSessionId);
  const citableByAlias = new Map(citable.map(candidate => [aliasFor(candidate.aliasOrdinal), candidate]));
  const selected = orderedAliases(progress, recentAliases, citable)
    .map(alias => citableByAlias.get(alias))
    .filter((candidate): candidate is SearchCandidateRecord => Boolean(candidate));
  if (!recentAliases.some(alias => citableByAlias.has(alias)) || selected.length === 0) return undefined;

  const history = searchHistory(transcript);
  const openRequired = progress.answerDimensions.find(item => item.necessity === 'required' && item.status !== 'supported');
  const priorQueries = Object.values(history.currentQueriesByGap);
  const currentQuery = (openRequired && history.currentQueriesByGap[openRequired.id])
    ?? priorQueries[priorQueries.length - 1];
  if (!currentQuery) return undefined;

  return {
    sourceTurn,
    input: {
      question,
      currentQuery,
      resourceLanguage,
      checklist: progress.answerDimensions.map(item => ({
        id: item.id,
        label: item.label,
        necessity: item.necessity,
      })),
      candidates: selected.map(candidateLine).join('\n\n'),
    },
    openRequiredGapIds: progress.answerDimensions
      .filter(item => item.necessity === 'required' && item.status !== 'supported')
      .map(item => item.id),
    canonicalProgress: progress,
    ...history,
  };
}

export function searchCallsFromNextQueries(
  checkpoint: SufficiencyCheckpoint,
  result: SufficiencyGateResult,
): TranscriptToolCall[] | undefined {
  const calls: TranscriptToolCall[] = [];
  for (let index = 0; index < result.nextQueries.length; index += 1) {
    const next = result.nextQueries[index];
    if (!checkpoint.openRequiredGapIds.includes(next.gapId)) return undefined;
    const template = checkpoint.searchTemplatesByGap[next.gapId];
    if (!template) return undefined;
    const input: Record<string, unknown> = {
      gapId: next.gapId,
      query: next.query,
      queryLanguage: next.queryLanguage,
    };
    if (template.tool === 'search_books') {
      if (!Array.isArray(template.input.targetRefs)) return undefined;
      input.targetRefs = [...template.input.targetRefs];
    } else {
      if (typeof template.input.freshness === 'string') input.freshness = template.input.freshness;
      if (typeof template.input.topic === 'string') input.topic = template.input.topic;
    }
    calls.push({
      toolUseId: `sufficiency-${checkpoint.sourceTurn}-${index + 1}-${fnv1a(JSON.stringify(input))}`,
      tool: template.tool,
      input,
    });
  }
  return calls.length > 0 ? calls : undefined;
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
